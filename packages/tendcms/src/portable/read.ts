import { createHash } from "node:crypto";
import {
  closeSync,
  createReadStream,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statfsSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Unzip, UnzipInflate } from "fflate";
import { z } from "zod";
import { ApiError } from "../api/errors.ts";
import type { BackupFile } from "../backups/format.ts";
import { slugify } from "../content/address.ts";
import {
  DocProblem,
  type EntryData,
  newEntryData,
  parseDoc,
  parseFeaturedImage,
} from "../content/doc.ts";
import { cleanFrom, cleanTo } from "../content/redirects.ts";
import { keptName } from "../media/library.ts";
import { checkPrepared, sniff, storedAs } from "../media/process.ts";
import { PlainError } from "../plain-error.ts";
import {
  CONTENT_FORMAT,
  CONTENT_KIND,
  type ContentManifest,
  contentFileOf,
  isContentEntry,
  LISTS,
  MANIFEST_ENTRY,
  MEDIA_ENTRY,
  mediaFileName,
  PEOPLE_ENTRY,
  type PersonJson,
  REDIRECTS_ENTRY,
  type RedirectJson,
  SITE_ENTRY,
  type SiteJson,
  TAGS_ENTRY,
} from "./format.ts";

/** Why a file can't be brought in, in words for whoever chose it. */
export class ContentFileError extends PlainError {}

/** A post's or page's version, checked. */
export interface CheckedVersion {
  title: string;
  slug: string;
  data: EntryData;
}

export interface CheckedEntry extends CheckedVersion {
  id: string;
  type: "post" | "page";
  status: "draft" | "scheduled" | "published";
  isHome: boolean;
  isExample: boolean;
  changes: CheckedVersion | null;
  publishedAt: number | null;
  firstPublishedAt: number | null;
  publishAt: number | null;
  /** Emails, matched to people on the site bringing it in. */
  scheduledBy: string | null;
  reviewRequestedAt: number | null;
  author: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CheckedMedia {
  id: string;
  kind: "image" | "file";
  /** Where it was unpacked. */
  path: string;
  originalName: string;
  /** From its contents, not from what the file says. */
  mime: string;
  ext: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  sha256: string;
  alt: string | null;
  decorative: boolean;
  caption: string | null;
  credit: string | null;
  focalX: number;
  focalY: number;
  dominantColor: string | null;
  uploadedBy: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CheckedTag {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  createdAt: number;
}

export interface CheckedRedirect {
  from: string;
  to: string;
  status: number;
  source: RedirectJson["source"];
  createdAt: number;
}

/** A content zip, every part of it checked, its photos and files unpacked in `folder`. */
export interface ContentFile {
  manifest: ContentManifest;
  site: SiteJson;
  people: PersonJson[];
  tags: CheckedTag[];
  redirects: CheckedRedirect[];
  media: CheckedMedia[];
  entries: CheckedEntry[];
}

/** More files than any site has: one holding more is refused before they fill the disk. */
const MAX_ENTRIES = 200_000;
/** One post or list. A page as long as the editor takes is a few megabytes of it. */
const MAX_JSON_BYTES = 32 * 1024 * 1024;
/** All of them together, which are read into memory. */
const MAX_ALL_JSON_BYTES = 512 * 1024 * 1024;
/** One photo or file: what an upload of 20 MB could become, with room to spare. */
const MAX_MEDIA_BYTES = 64 * 1024 * 1024;

const NOT_CONTENT =
  "This file isn't one that Download your content made, or it's damaged. Download the content again, and choose that file.";
const A_BACKUP =
  "This is a backup, not a file from Download your content. To put the site back as it was in a backup, choose it under Put the site back as it was.";
const NO_ROOM =
  "There isn't enough free space here to bring in this file. Free some space, then try again.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const SHA256 = /^[0-9a-f]{64}$/;
const COLOUR = /^#[0-9a-f]{6}$/i;

/**
 * Unpacks a content zip into `folder` and checks all of it, before anything on the site
 * changes: only the names such a file can hold, each one's SHA-256 against the manifest,
 * nothing missing or extra, every list and post in the form Tend writes them, and every photo
 * checked as an upload's header is. It never takes more than 90% of the free space.
 */
export async function readContentZip(zipPath: string, folder: string): Promise<ContentFile> {
  mkdirSync(folder, { recursive: true });
  const room = Math.floor(freeSpace(folder) * 0.9);
  const found = new Map<string, BackupFile>();
  const texts = new Map<string, Buffer>();
  const started = new Set<string>();
  const openFiles = new Set<number>();
  let unpacked = 0;
  let textBytes = 0;
  let problem: Error | undefined;
  const refuse = (message: string) => {
    problem ??= new ContentFileError(message);
  };

  const unzip = new Unzip((entry) => {
    if (problem) return;
    const name = entry.name;
    if (name === "tend.db" || name === "secret.key") {
      refuse(A_BACKUP);
      return;
    }
    if (!isContentEntry(name)) {
      refuse(
        `This file holds one Tend doesn't expect, ${JSON.stringify(name)}, so nothing was brought in.`,
      );
      return;
    }
    if (started.has(name)) {
      refuse(`This file holds ${name} twice, so nothing was brought in.`);
      return;
    }
    if (started.size >= MAX_ENTRIES) {
      refuse(NOT_CONTENT);
      return;
    }
    started.add(name);
    const isText = name.endsWith(".json");
    let fd: number | undefined;
    if (!isText) {
      const path = join(folder, name);
      mkdirSync(dirname(path), { recursive: true });
      fd = openSync(path, "wx", 0o600);
      openFiles.add(fd);
    }
    const parts: Buffer[] = [];
    const hash = createHash("sha256");
    let bytes = 0;
    entry.ondata = (error, chunk, final) => {
      if (problem) return;
      if (error) {
        refuse(NOT_CONTENT);
        return;
      }
      bytes += chunk.length;
      unpacked += chunk.length;
      if (unpacked > room) {
        refuse(NO_ROOM);
        return;
      }
      hash.update(chunk);
      try {
        if (fd === undefined) {
          textBytes += chunk.length;
          if (bytes > MAX_JSON_BYTES || textBytes > MAX_ALL_JSON_BYTES) {
            throw new ContentFileError(`${name} in this file is too big to be one Tend made.`);
          }
          parts.push(Buffer.from(chunk));
        } else {
          if (bytes > MAX_MEDIA_BYTES) {
            throw new ContentFileError(`${name} in this file is too big to be one Tend made.`);
          }
          writeSync(fd, chunk);
        }
        if (final) {
          if (fd === undefined) {
            texts.set(name, Buffer.concat(parts));
          } else {
            fsyncSync(fd);
            closeSync(fd);
            openFiles.delete(fd);
          }
          found.set(name, { path: name, bytes, sha256: hash.digest("hex") });
        }
      } catch (writeError) {
        problem ??= writeError as Error;
      }
    };
    entry.start();
  });
  unzip.register(UnzipInflate);

  try {
    for await (const chunk of createReadStream(zipPath, { highWaterMark: 64 * 1024 })) {
      unzip.push(chunk);
      if (problem) break;
    }
    if (!problem) unzip.push(new Uint8Array(0), true);
  } catch (error) {
    // fflate throws on bytes that aren't a zip; a full disk throws with a code of its own.
    problem ??= (error as NodeJS.ErrnoException).code
      ? (error as Error)
      : new ContentFileError(NOT_CONTENT);
  } finally {
    for (const fd of openFiles) closeSync(fd);
  }
  if (problem) throw problem;

  const manifest = readManifest(texts.get(MANIFEST_ENTRY), found);
  const lists = Object.fromEntries(
    LISTS.map((name) => [name, parseJson(name, texts.get(name) as Buffer)]),
  );
  const site = parseList(SITE_ENTRY, siteSchema, lists[SITE_ENTRY]);
  const people = parseList(PEOPLE_ENTRY, z.array(personSchema), lists[PEOPLE_ENTRY]);
  const tags = parseList(TAGS_ENTRY, z.array(tagSchema), lists[TAGS_ENTRY]);
  const redirects = parseList(REDIRECTS_ENTRY, z.array(redirectSchema), lists[REDIRECTS_ENTRY]);
  const media = await checkMedia(
    parseList(MEDIA_ENTRY, z.array(mediaSchema), lists[MEDIA_ENTRY]),
    found,
    folder,
  );
  const entries: CheckedEntry[] = [];
  for (const [name, text] of texts) {
    const file = contentFileOf(name);
    if (file) entries.push(readEntry(name, file, parseJson(name, text)));
  }
  unique(
    tags.map((tag) => tag.id),
    TAGS_ENTRY,
  );
  unique(
    tags.map((tag) => tag.slug),
    TAGS_ENTRY,
  );
  unique(
    redirects.map((redirect) => redirect.from),
    REDIRECTS_ENTRY,
  );
  unique(
    entries.map((entry) => entry.id),
    "content",
  );
  return {
    manifest,
    site,
    people: people.map((person) => ({ ...person, email: person.email.toLowerCase() })),
    tags,
    redirects,
    media,
    entries: entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
}

function readManifest(text: Buffer | undefined, found: Map<string, BackupFile>): ContentManifest {
  if (!text) throw new ContentFileError(NOT_CONTENT);
  let manifest: ContentManifest;
  try {
    manifest = JSON.parse(text.toString("utf8"));
  } catch {
    throw new ContentFileError(NOT_CONTENT);
  }
  if (manifest?.kind === CONTENT_KIND && typeof manifest.format === "number") {
    if (manifest.format > CONTENT_FORMAT) {
      throw new ContentFileError(
        `This file was made by a newer Tend (${String(manifest.appVersion)}). Update Tend, then bring it in.`,
      );
    }
  }
  if (
    manifest?.kind !== CONTENT_KIND ||
    manifest.format !== CONTENT_FORMAT ||
    !Array.isArray(manifest.files) ||
    typeof manifest.site !== "string" ||
    typeof manifest.createdAt !== "string"
  ) {
    throw new ContentFileError(NOT_CONTENT);
  }
  const listed = new Map(manifest.files.map((file) => [file?.path, file]));
  if (listed.size !== manifest.files.length) throw new ContentFileError(NOT_CONTENT);
  for (const [name, file] of found) {
    if (name === MANIFEST_ENTRY) continue;
    const said = listed.get(name);
    if (!said || said.bytes !== file.bytes || said.sha256 !== file.sha256) {
      throw new ContentFileError(
        `${name} in this file isn't the one that was saved: it was changed or damaged since. Nothing was brought in.`,
      );
    }
  }
  for (const name of listed.keys()) {
    if (!found.has(name)) {
      throw new ContentFileError(`This file is missing ${name}, so it may have been cut short.`);
    }
  }
  for (const name of LISTS) {
    if (!found.has(name)) throw new ContentFileError(NOT_CONTENT);
  }
  return manifest;
}

function parseJson(name: string, text: Buffer): unknown {
  try {
    return JSON.parse(text.toString("utf8"));
  } catch {
    throw new ContentFileError(`${name} in this file isn't JSON that Tend can read.`);
  }
}

function parseList<T>(name: string, schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const where = issue?.path.length ? ` (at ${issue.path.join(".")})` : "";
  throw new ContentFileError(`${name} in this file isn't in the form Tend writes it${where}.`);
}

function unique(values: string[], name: string): void {
  if (new Set(values).size !== values.length) {
    throw new ContentFileError(`${name} in this file names the same thing twice.`);
  }
}

const id = z.string().regex(UUID);
const time = z
  .string()
  .regex(ISO)
  .transform((value) => Date.parse(value))
  .refine((value) => Number.isFinite(value));
const email = z.string().min(3).max(320);
/** Words that may be missing, kept as they are when they're there. */
const words = (limit: number) => z.string().max(limit).nullable().default(null);
/** A picture's words, as Media keeps them: without space around them, and none as nothing. */
const description = z
  .string()
  .max(1000)
  .nullable()
  .default(null)
  .transform((value) => (value === null || value.trim() === "" ? null : value.trim()));

const siteSchema = z.object({
  general: z
    .object({
      name: z.string().max(100),
      tagline: z.string().max(200),
      locale: z.string().max(64),
      timezone: z.string().max(64),
    })
    .optional(),
  business: z.unknown().optional(),
  seo: z.unknown().optional(),
  design: z.unknown().optional(),
  menus: z.object({ main: z.unknown().optional(), footer: z.unknown().optional() }).optional(),
  code: z.unknown().optional(),
});

const personSchema = z.object({
  email,
  name: z.string().max(200),
  role: z.enum(["admin", "editor", "writer"]),
  owner: z.boolean(),
});

const tagSchema = z.object({
  id,
  name: z.string().trim().min(1).max(60),
  slug: z
    .string()
    .min(1)
    .max(200)
    .refine((slug) => slugify(slug) === slug),
  description: words(1000),
  createdAt: time,
});

const redirectSchema = z
  .object({
    from: z.string().max(2048),
    to: z.string().max(2048),
    status: z.union([z.literal(301), z.literal(302), z.literal(307), z.literal(308)]),
    source: z.enum(["auto", "manual", "import"]),
    createdAt: time,
  })
  .transform((redirect, context) => {
    try {
      return { ...redirect, from: cleanFrom(redirect.from), to: cleanTo(redirect.to) };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      context.addIssue({ code: "custom", message: error.message, path: ["from"] });
      return z.NEVER;
    }
  });

const mediaSchema = z.object({
  id,
  kind: z.enum(["image", "file"]),
  file: z.string().max(200),
  originalName: z.string().max(400).transform(keptName),
  mime: z.string().max(100),
  sizeBytes: z.number().int().nonnegative(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  sha256: z.string().regex(SHA256),
  alt: description,
  decorative: z.boolean().default(false),
  caption: description,
  credit: description,
  focalX: z.number().min(0).max(1).default(0.5),
  focalY: z.number().min(0).max(1).default(0.5),
  dominantColor: z.string().regex(COLOUR).nullable().default(null),
  uploadedBy: email.nullable().default(null),
  createdAt: time,
  updatedAt: time,
});

/** Every photo and file: its contents decide what it is, as an upload's do. */
async function checkMedia(
  items: z.output<typeof mediaSchema>[],
  found: Map<string, BackupFile>,
  folder: string,
): Promise<CheckedMedia[]> {
  unique(
    items.map((item) => item.id),
    MEDIA_ENTRY,
  );
  const listed = new Set(items.map((item) => item.file));
  for (const name of found.keys()) {
    if (name.startsWith("media/") && !listed.has(name)) {
      throw new ContentFileError(`${name} in this file isn't in ${MEDIA_ENTRY}.`);
    }
  }
  const checked: CheckedMedia[] = [];
  for (const item of items) {
    const file = found.get(item.file);
    const named = (what: string) =>
      new ContentFileError(
        `${item.originalName}, in this file, ${what}, so nothing was brought in.`,
      );
    if (!file) throw named("isn't there");
    if (file.sha256 !== item.sha256) throw named("isn't the file the list says it is");
    const path = join(folder, item.file);
    const said = sniff(head(path));
    if (said?.kind !== "image" && said?.kind !== "file") {
      throw named("isn't a kind of picture or file Tend can use");
    }
    const { mime, ext } = storedAs(said.format);
    if (item.file !== mediaFileName(item.id, ext) || item.kind !== said.kind) {
      throw named("isn't the kind of file its name says");
    }
    let size: { width: number; height: number } | null = null;
    if (said.kind === "image") {
      try {
        size = await checkPrepared(readFileSync(path), said.format);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        throw new ContentFileError(
          `${item.originalName}, in this file, can't be used: ${error.message}`,
        );
      }
    }
    checked.push({
      ...item,
      path,
      mime,
      ext,
      sizeBytes: file.bytes,
      width: size?.width ?? null,
      height: size?.height ?? null,
      uploadedBy: item.uploadedBy?.toLowerCase() ?? null,
    });
  }
  return checked;
}

/** Enough of a file to tell what it is. */
function head(path: string): Buffer {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(4096);
    return buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0));
  } finally {
    closeSync(fd);
  }
}

const seoSchema = z.object({
  title: words(200),
  description: words(400),
  imageId: id.nullable().default(null),
  noindex: z.boolean().default(false),
});

const dataSchema = z.object({
  doc: z.unknown(),
  summary: words(300),
  featuredImage: z.unknown().default(null),
  seo: seoSchema.default({ title: null, description: null, imageId: null, noindex: false }),
  tagIds: z.array(id).max(50).default([]),
  showInMenu: z.boolean().default(false),
});

const versionSchema = z.object({
  title: z.string().max(200),
  slug: z.string().max(200),
  data: z.unknown(),
});

const entrySchema = versionSchema.extend({
  id,
  type: z.enum(["post", "page"]),
  status: z.enum(["draft", "scheduled", "published"]),
  isHome: z.boolean().default(false),
  isExample: z.boolean().default(false),
  changes: versionSchema.nullable().default(null),
  publishedAt: time.nullable().default(null),
  firstPublishedAt: time.nullable().default(null),
  publishAt: time.nullable().default(null),
  scheduledBy: email.nullable().default(null),
  reviewRequestedAt: time.nullable().default(null),
  author: email.nullable().default(null),
  createdAt: time,
  updatedAt: time,
});

/** One post or page, in the form the editor saves it, or the file is refused. */
function readEntry(
  name: string,
  file: { type: "post" | "page"; id: string },
  value: unknown,
): CheckedEntry {
  const entry = parseList(name, entrySchema, value);
  const wrong = (what: string) =>
    new ContentFileError(`${name} in this file ${what}, so nothing was brought in.`);
  if (entry.id !== file.id || entry.type !== file.type) throw wrong("isn't where its ID says");
  const version = (from: z.output<typeof versionSchema>): CheckedVersion => {
    const slug = from.slug === "" ? "" : slugify(from.slug);
    if (slug !== from.slug) throw wrong("has an address Tend can't use");
    return { title: from.title, slug, data: readData(name, entry.type, from.data) };
  };
  const published = entry.status === "published";
  if (published && (entry.slug === "" || entry.publishedAt === null)) {
    throw wrong("is on the site without an address");
  }
  if (!published && entry.changes !== null) throw wrong("has changes without being on the site");
  if (entry.status === "scheduled" && entry.publishAt === null) {
    throw wrong("is scheduled without a time");
  }
  return {
    ...entry,
    ...version(entry),
    isHome: entry.type === "page" && entry.isHome,
    changes: entry.changes ? version(entry.changes) : null,
    publishedAt: published ? entry.publishedAt : null,
    publishAt: entry.status === "scheduled" ? entry.publishAt : null,
    scheduledBy: entry.status === "scheduled" ? (entry.scheduledBy?.toLowerCase() ?? null) : null,
    author: entry.author?.toLowerCase() ?? null,
  };
}

/** A version's data, checked as the editor's saves are. */
function readData(name: string, type: "post" | "page", value: unknown): EntryData {
  const data = parseList(name, dataSchema, value);
  let doc: EntryData["doc"];
  try {
    doc = parseDoc(data.doc, { allowSections: type === "page" });
  } catch (error) {
    if (!(error instanceof DocProblem)) throw error;
    throw new ContentFileError(`${name} in this file has words Tend can't read.`);
  }
  return {
    ...newEntryData(doc),
    summary: data.summary,
    featuredImage: parseFeaturedImage(data.featuredImage),
    seo: data.seo,
    tagIds: data.tagIds,
    showInMenu: data.showInMenu,
  };
}

function freeSpace(path: string): number {
  const stats = statfsSync(path);
  return stats.bavail * stats.bsize;
}
