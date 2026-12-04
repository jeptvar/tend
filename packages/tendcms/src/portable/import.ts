import { existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { z } from "zod";
import { entryPath, isReservedPageAddress } from "../content/address.ts";
import type { EntryData } from "../content/doc.ts";
import { deleteImportedEntry, insertImportedEntry } from "../content/entries.ts";
import { isTendsOwnAddress } from "../content/redirects.ts";
import { renderDoc } from "../content/render-doc.ts";
import {
  businessSchema,
  codeSchema,
  designSchema,
  menuSchema,
  type SettingKey,
  saveSettingIn,
  seoSchema,
  undoSetting,
} from "../content/settings.ts";
import type { Orm } from "../db/client.ts";
import { entries, entryTags, media, redirects, settings, tags, users } from "../db/schema.ts";
import { fsyncDir } from "../durable.ts";
import { mediaUsage } from "../media/library.ts";
import { widthsFor } from "../media/process.ts";
import { type MediaStore, shortHash } from "../media/store.ts";
import type { Themes } from "../site/themes.ts";
import { type CheckedEntry, type ContentFile, ContentFileError } from "./read.ts";

// Bringing in a content zip (PLAN.md §13, v0.3). It only adds: posts, pages, photos and files,
// tags and redirects this site doesn't have, matched by ID, come in as they were, and anything
// it has already stays as it is. So bringing in the same file twice adds nothing the second
// time, and a file made from this site brings back only what's gone. Settings come in only
// where this site has never set them. People never do: who wrote what is matched by email.

/** The settings a content zip can bring, by the names Settings uses. */
export type SettingName = "business" | "seo" | "design" | "menus" | "code";

/** Each, as a sentence names it. */
const SETTING_WORDS: Record<SettingName, string> = {
  business: "business details",
  seo: "search and sharing details",
  design: "design",
  menus: "site menus",
  code: "code for every page",
};

/** What bringing a file in does, or would do. */
export interface ImportPlan {
  /** What the file has. */
  file: {
    site: string;
    createdAt: string;
    posts: number;
    pages: number;
    media: number;
    tags: number;
    redirects: number;
  };
  /** What's added. */
  added: { posts: number; pages: number; media: number; tags: number; redirects: number };
  /** What this site has already, by the same ID, and keeps as it is. */
  kept: { posts: number; pages: number; media: number };
  /** On the site the file is from, but not on this one yet, and why. */
  asDrafts: {
    id: string;
    type: "post" | "page";
    title: string;
    path: string;
    why: "address" | "home";
  }[];
  /** Settings this site had never set, from the file. */
  settings: SettingName[];
  /** Posts and pages by people who aren't on this site, who are put down to nobody. */
  noAuthor: number;
}

/** What one import added, so Undo can take exactly that back out. */
export interface ImportRecord {
  at: number;
  entries: string[];
  /** With when each was last changed, and whether its file was put there by the import. */
  media: { id: string; hash: string; ext: string; updatedAt: number; placed: boolean }[];
  tags: string[];
  redirects: { from: string; to: string }[];
  settings: { key: SettingKey; undoId: string }[];
}

export interface ImportContext {
  themes: Pick<Themes, "has">;
  /** Who's bringing it in. */
  userId: string | null;
  now: number;
}

/** Rendered once, before the change itself, so that only writes while nothing else can. */
type Rendered = Map<string, { html: string; text: string }>;

type Tx = Parameters<Parameters<Orm["transaction"]>[0]>[0];

const BATCH = 500;

/** Which of these IDs a table has, a few hundred at a time. */
function present(
  orm: Pick<Orm, "select">,
  table: typeof entries | typeof media | typeof tags,
  ids: string[],
): Set<string> {
  const found = new Set<string>();
  for (let start = 0; start < ids.length; start += BATCH) {
    const rows = orm
      .select({ id: table.id })
      .from(table)
      .where(inArray(table.id, ids.slice(start, start + BATCH)))
      .all();
    for (const row of rows) found.add(row.id);
  }
  return found;
}

/** What the file would add, worked out from the site as it is now. */
interface Decided {
  plan: ImportPlan;
  tagIds: Map<string, string>;
  newTags: ContentFile["tags"];
  newMedia: ContentFile["media"];
  newEntries: { entry: CheckedEntry; onSite: boolean }[];
  newRedirects: ContentFile["redirects"];
  newSettings: { name: SettingName; key: SettingKey; value: unknown }[];
  people: Map<string, string>;
}

function decide(orm: Pick<Orm, "select">, file: ContentFile, context: ImportContext): Decided {
  const people = new Map(
    orm
      .select({ id: users.id, email: users.email })
      .from(users)
      .all()
      .map((person) => [person.email.toLowerCase(), person.id]),
  );

  // A tag here with the same address is the same tag, whatever its ID.
  const tagsHere = orm.select({ id: tags.id, slug: tags.slug }).from(tags).all();
  const tagById = new Set(tagsHere.map((tag) => tag.id));
  const tagBySlug = new Map(tagsHere.map((tag) => [tag.slug, tag.id]));
  const tagIds = new Map<string, string>();
  const newTags: ContentFile["tags"] = [];
  for (const tag of file.tags) {
    const here = tagById.has(tag.id) ? tag.id : tagBySlug.get(tag.slug);
    if (here) {
      tagIds.set(tag.id, here);
    } else {
      tagIds.set(tag.id, tag.id);
      newTags.push(tag);
    }
  }
  for (const id of tagById) tagIds.set(id, tagIds.get(id) ?? id);

  const mediaHere = present(
    orm,
    media,
    file.media.map((item) => item.id),
  );
  const newMedia = file.media.filter((item) => !mediaHere.has(item.id));

  const entriesHere = present(
    orm,
    entries,
    file.entries.map((entry) => entry.id),
  );
  const live = orm
    .select({ type: entries.type, liveSlug: entries.liveSlug, isHome: entries.isHome })
    .from(entries)
    .where(isNotNull(entries.liveSlug))
    .all();
  const addresses = new Set(live.map((row) => `${row.type}:${row.liveSlug}`));
  const paths = new Set(
    live.map((row) => entryPath({ type: row.type, isHome: row.isHome, slug: row.liveSlug ?? "" })),
  );
  let hasHome =
    orm.select({ id: entries.id }).from(entries).where(eq(entries.isHome, 1)).get() !== undefined;
  const newEntries: Decided["newEntries"] = [];
  const asDrafts: ImportPlan["asDrafts"] = [];
  // The homepage first, so it's the one that gets to be the homepage.
  const ordered = [...file.entries].sort((a, b) => Number(b.isHome) - Number(a.isHome));
  for (const entry of ordered) {
    if (entriesHere.has(entry.id)) continue;
    if (entry.status !== "published") {
      newEntries.push({ entry, onSite: false });
      continue;
    }
    const address = `${entry.type}:${entry.slug}`;
    const why =
      entry.isHome && hasHome
        ? "home"
        : addresses.has(address) || (entry.type === "page" && isReservedPageAddress(entry.slug))
          ? "address"
          : null;
    if (why) {
      newEntries.push({ entry, onSite: false });
      asDrafts.push({
        id: entry.id,
        type: entry.type,
        title: entry.title,
        path: entryPath({ type: entry.type, isHome: entry.isHome ? 1 : 0, slug: entry.slug }),
        why,
      });
      continue;
    }
    addresses.add(address);
    paths.add(entryPath({ type: entry.type, isHome: entry.isHome ? 1 : 0, slug: entry.slug }));
    if (entry.isHome) hasHome = true;
    newEntries.push({ entry, onSite: true });
  }

  const fromHere = new Set(
    orm
      .select({ from: redirects.fromPath })
      .from(redirects)
      .all()
      .map((row) => row.from),
  );
  // A redirect never takes the place of a page: publishing at an address removes the redirect
  // from it, so one from a page's address here would be one nobody follows.
  const newRedirects = file.redirects.filter(
    (redirect) =>
      !fromHere.has(redirect.from) &&
      !paths.has(redirect.from) &&
      !isTendsOwnAddress(redirect.from),
  );

  const setHere = new Set(
    orm
      .select({ key: settings.key })
      .from(settings)
      .all()
      .map((row) => row.key),
  );
  const newSettings: Decided["newSettings"] = [];
  const offered: [SettingName, SettingKey, unknown, z.ZodType<unknown>][] = [
    ["business", "business", file.site.business, businessSchema],
    ["seo", "seo", file.site.seo, seoSchema],
    ["design", "design", file.site.design, designSchema],
    ["menus", "menu:main", file.site.menus?.main, menuSchema],
    ["menus", "menu:footer", file.site.menus?.footer, menuSchema],
    ["code", "code_injection", file.site.code, codeSchema],
  ];
  for (const [name, key, value, schema] of offered) {
    if (value === undefined || setHere.has(key)) continue;
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new ContentFileError(
        `The ${SETTING_WORDS[name]} in this file's site.json ${name === "menus" ? "aren't" : "isn't"} in the form Tend writes it, so nothing was brought in.`,
      );
    }
    newSettings.push({ name, key, value: settled(key, parsed.data, tagIds, context) });
  }

  const count = (type: "post" | "page", list: { type: string }[]) =>
    list.filter((entry) => entry.type === type).length;
  const added = newEntries.map(({ entry }) => entry);
  const plan: ImportPlan = {
    file: {
      site: file.manifest.site,
      createdAt: file.manifest.createdAt,
      posts: count("post", file.entries),
      pages: count("page", file.entries),
      media: file.media.length,
      tags: file.tags.length,
      redirects: file.redirects.length,
    },
    added: {
      posts: count("post", added),
      pages: count("page", added),
      media: newMedia.length,
      tags: newTags.length,
      redirects: newRedirects.length,
    },
    kept: {
      posts: count(
        "post",
        file.entries.filter((entry) => entriesHere.has(entry.id)),
      ),
      pages: count(
        "page",
        file.entries.filter((entry) => entriesHere.has(entry.id)),
      ),
      media: file.media.length - newMedia.length,
    },
    asDrafts,
    settings: [...new Set(newSettings.map(({ name }) => name))],
    noAuthor: added.filter((entry) => entry.author !== null && !people.has(entry.author)).length,
  };
  return { plan, tagIds, newTags, newMedia, newEntries, newRedirects, newSettings, people };
}

/**
 * A setting as it's kept here: a menu's links to tags lead to the same tags here, and a design
 * whose theme this site doesn't have uses the one Tend comes with.
 */
function settled(
  key: SettingKey,
  value: unknown,
  tagIds: Map<string, string>,
  context: ImportContext,
): unknown {
  if (key === "design") {
    const design = value as z.output<typeof designSchema>;
    return context.themes.has(design.themeId) ? design : { ...design, themeId: null };
  }
  if (key !== "menu:main" && key !== "menu:footer") return value;
  const menu = value as z.output<typeof menuSchema>;
  const target = <T extends { target: { type: string; id?: string } }>(item: T): T =>
    item.target.type === "tag" && item.target.id
      ? { ...item, target: { ...item.target, id: tagIds.get(item.target.id) ?? item.target.id } }
      : item;
  return {
    items: menu.items.map((item) => ({ ...target(item), children: item.children.map(target) })),
  };
}

/** What bringing the file in would do, changing nothing. */
export function planImport(orm: Orm, file: ContentFile, context: ImportContext): ImportPlan {
  return decide(orm, file, context).plan;
}

/** Yields to whatever else the server has to do, between pieces of slow work. */
function breathe(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Brings the file in. Its photos and files go into the media store first: they're named by
 * their content, so one there already is the same file. Everything else is one transaction,
 * worked out again inside it, so what changed since the plan was shown is taken into account.
 * If that fails, the files it placed go again. The pages are rendered before it, a few at a
 * time, so the site keeps answering meanwhile.
 */
export async function bringIn(
  orm: Orm,
  store: MediaStore,
  file: ContentFile,
  context: ImportContext,
): Promise<{ plan: ImportPlan; record: ImportRecord }> {
  const first = decide(orm, file, context);
  const rendered: Rendered = new Map();
  for (const [index, { entry }] of first.newEntries.entries()) {
    if (entry.status === "published") rendered.set(entry.id, renderDoc(entry.data.doc));
    if (index % 20 === 19) await breathe();
  }

  const placed = new Set<string>();
  const place = (item: ContentFile["media"][number]): void => {
    const to = store.originalPath(item.id, shortHash(item.sha256), item.ext);
    if (existsSync(to) || !existsSync(item.path)) return;
    mkdirSync(dirname(to), { recursive: true });
    renameSync(item.path, to);
    fsyncDir(dirname(to));
    placed.add(item.id);
  };
  try {
    for (const item of first.newMedia) place(item);
    return orm.transaction(
      (tx) => {
        const decided = decide(tx, file, context);
        // Any that's new since the plan, deleted forever meanwhile say, is placed now.
        for (const item of decided.newMedia) place(item);
        const record = apply(tx, decided, rendered, context, placed);
        return { plan: decided.plan, record };
      },
      { behavior: "immediate" },
    );
  } catch (error) {
    for (const item of file.media) {
      if (placed.has(item.id)) store.removeOriginal(item.id, shortHash(item.sha256), item.ext);
    }
    throw error;
  }
}

/** Tag IDs as they are here. A tag that's neither here nor in the file is left out. */
function withTags(data: EntryData, tagIds: Map<string, string>): EntryData {
  const ids = data.tagIds.flatMap((id) => {
    const here = tagIds.get(id);
    return here ? [here] : [];
  });
  return { ...data, tagIds: [...new Set(ids)] };
}

function apply(
  tx: Tx,
  decided: Decided,
  rendered: Rendered,
  context: ImportContext,
  placed: Set<string>,
): ImportRecord {
  const { people, tagIds } = decided;
  const personId = (email: string | null) => (email === null ? null : (people.get(email) ?? null));
  const record: ImportRecord = {
    at: context.now,
    entries: [],
    media: [],
    tags: [],
    redirects: [],
    settings: [],
  };

  for (const tag of decided.newTags) {
    tx.insert(tags)
      .values({
        id: tag.id,
        name: tag.name,
        slug: tag.slug,
        description: tag.description,
        createdAt: tag.createdAt,
      })
      .run();
    record.tags.push(tag.id);
  }

  for (const item of decided.newMedia) {
    tx.insert(media)
      .values({
        id: item.id,
        kind: item.kind,
        originalName: item.originalName,
        mime: item.mime,
        ext: item.ext,
        sizeBytes: item.sizeBytes,
        width: item.width,
        height: item.height,
        sha256: item.sha256,
        // Each size is made the first time it's asked for, as after a restore.
        variants: item.width && item.height ? widthsFor(item.width, item.height) : [],
        alt: item.alt,
        decorative: item.decorative ? 1 : 0,
        caption: item.caption,
        credit: item.credit,
        focalX: item.focalX,
        focalY: item.focalY,
        dominantColor: item.dominantColor,
        uploadedBy: personId(item.uploadedBy),
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      })
      .run();
    record.media.push({
      id: item.id,
      hash: shortHash(item.sha256),
      ext: item.ext,
      updatedAt: item.updatedAt,
      placed: placed.has(item.id),
    });
  }

  for (const { entry, onSite } of decided.newEntries) {
    const shown = { title: entry.title, slug: entry.slug, data: withTags(entry.data, tagIds) };
    const changes = entry.changes && {
      ...entry.changes,
      data: withTags(entry.changes.data, tagIds),
    };
    // One that wasn't new when the pages were rendered is rendered now.
    const page = onSite ? (rendered.get(entry.id) ?? renderDoc(entry.data.doc)) : undefined;
    insertImportedEntry(tx, {
      id: entry.id,
      type: entry.type,
      status: onSite ? "published" : entry.status === "scheduled" ? "scheduled" : "draft",
      isHome: onSite && entry.isHome,
      isExample: entry.isExample,
      working: changes ?? shown,
      live:
        onSite && page && entry.publishedAt !== null
          ? { ...shown, ...page, publishedAt: entry.publishedAt }
          : null,
      firstPublishedAt: entry.firstPublishedAt,
      publishAt: entry.publishAt,
      scheduledBy: personId(entry.scheduledBy),
      reviewRequestedAt: entry.reviewRequestedAt,
      authorId: personId(entry.author),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    });
    record.entries.push(entry.id);
  }

  for (const redirect of decided.newRedirects) {
    tx.insert(redirects)
      .values({
        fromPath: redirect.from,
        toPath: redirect.to,
        status: redirect.status,
        source: redirect.source,
        createdAt: redirect.createdAt,
      })
      .run();
    record.redirects.push({ from: redirect.from, to: redirect.to });
  }

  for (const { key, value } of decided.newSettings) {
    const undoId = saveSettingIn(tx, {
      key,
      value: value as never,
      userId: context.userId,
      now: context.now,
    });
    if (undoId) record.settings.push({ key, undoId });
  }
  return record;
}

/** What Undo couldn't take back out, because it was changed or used since. */
export interface UndoneImport {
  stayed: number;
}

/**
 * Takes back out what an import added, unless it's been changed since: a post or page that
 * was saved, a setting changed again, a picture now used by something else. Those stay.
 */
export async function undoImport(
  orm: Orm,
  store: MediaStore,
  record: ImportRecord,
  context: { userId: string | null; now: number },
): Promise<UndoneImport> {
  let stayed = 0;
  orm.transaction(
    (tx) => {
      for (const id of record.entries) {
        if (!deleteImportedEntry(tx, id)) stayed++;
      }
      for (const redirect of record.redirects) {
        const gone = tx
          .delete(redirects)
          .where(and(eq(redirects.fromPath, redirect.from), eq(redirects.toPath, redirect.to)))
          .run();
        if (gone.changes === 0) stayed++;
      }
      // A tag stays while anything is tagged with it, on the site or being worked on.
      for (const id of record.tags) {
        const used =
          tx
            .select({ id: entryTags.entryId })
            .from(entryTags)
            .where(eq(entryTags.tagId, id))
            .get() ??
          tx.get(
            sql`SELECT entries.id FROM entries, json_each(entries.data, '$.tagIds') AS tag WHERE tag.value = ${id} LIMIT 1`,
          );
        if (used) stayed++;
        else tx.delete(tags).where(eq(tags.id, id)).run();
      }
    },
    { behavior: "immediate" },
  );
  for (const { key, undoId } of record.settings) {
    try {
      await undoSetting(orm, { key, undoId, userId: context.userId, now: context.now });
    } catch {
      // Changed again since, so taking it back now would take back someone else's change.
      stayed++;
    }
  }
  // Last, once nothing that was brought in shows them any more.
  for (const item of record.media) {
    const row = orm.select().from(media).where(eq(media.id, item.id)).get();
    if (!row) continue;
    if (row.updatedAt !== item.updatedAt || (await mediaUsage(orm, item.id)).length > 0) {
      stayed++;
      continue;
    }
    orm.delete(media).where(eq(media.id, item.id)).run();
    // Only a file the import put there: one that was there already may be one a kept copy of
    // the site's data still shows.
    if (item.placed) store.removeOriginal(item.id, item.hash, item.ext);
    store.removeAllSizes(item.id);
  }
  return { stayed };
}
