import type { Writable } from "node:stream";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import type { BackupFile } from "../backups/format.ts";
import { ZipWriter } from "../backups/zip-writer.ts";
import { entryData } from "../content/entries.ts";
import { DEFAULTS, type SettingKey } from "../content/settings.ts";
import { createOrm, type Orm, type SqliteDatabase } from "../db/client.ts";
import { entries, media, redirects, revisions, settings, tags, users } from "../db/schema.ts";
import { MediaStore, shortHash } from "../media/store.ts";
import {
  CONTENT_FORMAT,
  CONTENT_KIND,
  type ContentManifest,
  contentFileName,
  type EntryJson,
  isoTime,
  MANIFEST_ENTRY,
  MEDIA_ENTRY,
  type MediaJson,
  mediaFileName,
  PEOPLE_ENTRY,
  type PersonJson,
  REDIRECTS_ENTRY,
  type RedirectJson,
  SITE_ENTRY,
  type SiteJson,
  TAGS_ENTRY,
  type TagJson,
  type VersionJson,
} from "./format.ts";

export interface ContentSource {
  db: SqliteDatabase;
  uploadsDir: string;
  appVersion: string;
}

type Row = typeof entries.$inferSelect;
type Version = typeof revisions.$inferSelect;

/** JSON as people read it: two spaces in, and a line at the end. */
function asFile(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Writes a site's content to `out` as a zip (PLAN.md §13): see format.ts for what's in it.
 * It's read in one transaction, so every file is from the same moment while the site carries
 * on, and the same site always gives the same files: the same names, in the same order, with
 * the same words. Only the manifest's time differs (PLAN.md P14).
 */
export async function writeContent(
  source: ContentSource,
  out: Writable,
  now = new Date(),
): Promise<ContentManifest> {
  const orm = createOrm(source.db);
  const store = new MediaStore(source.uploadsDir);
  const zip = new ZipWriter(out);
  // Deferred, so it takes no lock: the first read fixes what the rest of them see.
  source.db.exec("BEGIN");
  try {
    const files: BackupFile[] = [];
    const add = async (name: string, value: unknown) => {
      files.push(await zip.addData(name, asFile(value)));
    };
    const people = orm
      .select()
      .from(users)
      .orderBy(desc(users.isOwner), asc(users.createdAt), asc(users.email))
      .all();
    const emails = new Map(people.map((person) => [person.id, person.email]));
    const emailOf = (id: string | null) => (id === null ? null : (emails.get(id) ?? null));

    await add(SITE_ENTRY, siteJson(orm));
    await add(
      PEOPLE_ENTRY,
      people.map(
        (person): PersonJson => ({
          email: person.email,
          name: person.name,
          role: person.role,
          owner: person.isOwner === 1,
        }),
      ),
    );
    await add(
      TAGS_ENTRY,
      orm
        .select()
        .from(tags)
        .orderBy(asc(tags.id))
        .all()
        .map(
          (tag): TagJson => ({
            id: tag.id,
            name: tag.name,
            slug: tag.slug,
            description: tag.description,
            createdAt: isoTime(tag.createdAt),
          }),
        ),
    );
    await add(
      REDIRECTS_ENTRY,
      orm
        .select()
        .from(redirects)
        .orderBy(asc(redirects.fromPath))
        .all()
        .map(
          (redirect): RedirectJson => ({
            from: redirect.fromPath,
            to: redirect.toPath,
            status: redirect.status,
            source: redirect.source,
            createdAt: isoTime(redirect.createdAt),
          }),
        ),
    );

    // Each file goes in before the list of them, which then leaves out any whose file has
    // gone missing from the disk, so the list never names a file the zip doesn't have.
    const listed: MediaJson[] = [];
    const items = orm
      .select()
      .from(media)
      .where(isNull(media.trashedAt))
      .orderBy(asc(media.id))
      .all();
    for (const item of items) {
      const path = store.originalPath(item.id, shortHash(item.sha256), item.ext);
      const file = await zip.addFile(mediaFileName(item.id, item.ext), path, 0);
      if (!file) continue;
      files.push(file);
      listed.push({
        id: item.id,
        kind: item.kind,
        file: file.path,
        originalName: item.originalName,
        mime: item.mime,
        sizeBytes: item.sizeBytes,
        width: item.width,
        height: item.height,
        sha256: item.sha256,
        alt: item.alt,
        decorative: item.decorative === 1,
        caption: item.caption,
        credit: item.credit,
        focalX: item.focalX,
        focalY: item.focalY,
        dominantColor: item.dominantColor,
        uploadedBy: emailOf(item.uploadedBy),
        createdAt: isoTime(item.createdAt),
        updatedAt: isoTime(item.updatedAt),
      });
    }
    await add(MEDIA_ENTRY, listed);

    // One at a time, so a site with thousands of them is never all in memory at once.
    const ids = orm
      .select({ id: entries.id })
      .from(entries)
      .where(isNull(entries.trashedAt))
      .orderBy(asc(entries.type), asc(entries.id))
      .all();
    for (const { id } of ids) {
      const row = orm.select().from(entries).where(eq(entries.id, id)).get();
      if (!row) continue;
      const live =
        row.publishedRevId === null
          ? undefined
          : orm
              .select()
              .from(revisions)
              .where(and(eq(revisions.id, row.publishedRevId), eq(revisions.entryId, row.id)))
              .get();
      await add(contentFileName(row.type, row.id), entryJson(row, live, emailOf));
    }

    const manifest: ContentManifest = {
      format: CONTENT_FORMAT,
      kind: CONTENT_KIND,
      createdAt: now.toISOString(),
      appVersion: source.appVersion,
      site: siteName(orm),
      files,
    };
    await zip.addData(MANIFEST_ENTRY, asFile(manifest));
    await zip.end();
    return manifest;
  } catch (error) {
    zip.abort(error as Error);
    throw error;
  } finally {
    source.db.exec("COMMIT");
  }
}

function siteName(orm: Orm): string {
  const row = orm.select().from(settings).where(eq(settings.key, "site")).get();
  return (row?.value as { name?: string } | undefined)?.name ?? "Tend";
}

/** What's stored, filled in as Tend reads it, or nothing if the site never set it. */
function stored(orm: Orm, key: Exclude<SettingKey, "site">): unknown {
  const row = orm.select().from(settings).where(eq(settings.key, key)).get();
  return row ? { ...(DEFAULTS[key] as object), ...(row.value as object) } : undefined;
}

/**
 * The settings the site has set, by the names Settings uses. Who can see the site, and the
 * service its visitor stats go to, belong to where it runs, and its address to how it's
 * reached, so they stay out, as does anything secret.
 */
function siteJson(orm: Orm): SiteJson {
  const site = orm.select().from(settings).where(eq(settings.key, "site")).get();
  const general = site?.value as
    | { name: string; tagline: string; locale: string; timezone: string }
    | undefined;
  const main = stored(orm, "menu:main");
  const footer = stored(orm, "menu:footer");
  const json: SiteJson = {
    ...(general
      ? {
          general: {
            name: general.name,
            tagline: general.tagline,
            locale: general.locale,
            timezone: general.timezone,
          },
        }
      : {}),
    business: stored(orm, "business"),
    seo: stored(orm, "seo"),
    design: stored(orm, "design"),
    menus: main || footer ? { main, footer } : undefined,
    code: stored(orm, "code_injection"),
  };
  // Settings never set aren't in it at all, rather than there as nothing.
  return JSON.parse(JSON.stringify(json));
}

function version(content: Pick<Row, "title" | "slug" | "data">): VersionJson {
  return { title: content.title, slug: content.slug, data: entryData(content) };
}

function sameVersion(a: VersionJson, b: VersionJson): boolean {
  return (
    a.title === b.title && a.slug === b.slug && JSON.stringify(a.data) === JSON.stringify(b.data)
  );
}

function entryJson(
  row: Row,
  live: Version | undefined,
  emailOf: (id: string | null) => string | null,
): EntryJson {
  const working = version(row);
  const onSite = row.liveSlug !== null && live !== undefined ? live : undefined;
  const shown = onSite ? version(onSite) : working;
  return {
    id: row.id,
    type: row.type as EntryJson["type"],
    status: onSite ? "published" : row.status === "scheduled" ? "scheduled" : "draft",
    isHome: row.isHome === 1,
    isExample: row.isExample === 1,
    ...shown,
    changes: onSite && !sameVersion(shown, working) ? working : null,
    publishedAt: onSite ? isoTime(onSite.createdAt) : null,
    firstPublishedAt: isoTime(row.firstPublishedAt),
    publishAt: isoTime(row.publishAt),
    scheduledBy: emailOf(row.scheduledBy),
    reviewRequestedAt: isoTime(row.reviewRequestedAt),
    author: emailOf(row.authorId),
    createdAt: isoTime(row.createdAt),
    updatedAt: isoTime(row.updatedAt),
  };
}
