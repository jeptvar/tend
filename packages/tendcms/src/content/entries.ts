import type { RunResult } from "better-sqlite3";
import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import { ApiError } from "../api/errors.ts";
import { foldForSearch, type Orm } from "../db/client.ts";
import type * as schema from "../db/schema.ts";
import { entries, refs, revisions, users } from "../db/schema.ts";
import { uuidv7 } from "../ids.ts";
import { entryPath, isReservedPageAddress, slugify } from "./address.ts";
import {
  type Doc,
  type EntryData,
  type FeaturedImage,
  firstImageId,
  linkedEntryIds,
  newEntryData,
  shownMediaIds,
  usedMediaIds,
} from "./doc.ts";
import { addRedirect, clearRedirectFrom } from "./redirects.ts";
import { leadText, renderDoc, summarize } from "./render-doc.ts";
import { syncLiveTags } from "./tags.ts";

export type EntryType = "post" | "page";
export type Entry = typeof entries.$inferSelect;
/** An entry without its words, which a list has no use for. */
export type EntryRow = Omit<Entry, "data">;
export type Revision = typeof revisions.$inferSelect;

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long the Trash and automatic history keep things (PLAN.md §6, §8). */
export const KEEP_DAYS = 30;
/** Automatic history keeps at most one version per this long. */
const AUTOSAVE_REVISION_MS = 10 * 60 * 1000;
const COPY_PREFIX = "Copy of ";
/** How far ahead something can be set to go on the site. */
const SCHEDULE_YEARS = 10;
const REF_BATCH = 500;
const TITLE_LIMIT = 200;

/** Either the database itself or a transaction on it. */
type Db = BaseSQLiteDatabase<"sync", RunResult, typeof schema>;

export interface EntryPatch {
  title?: string | undefined;
  slug?: string | undefined;
  doc?: Doc | undefined;
  summary?: string | null | undefined;
  featuredImage?: FeaturedImage | null | undefined;
  seo?: Partial<EntryData["seo"]> | undefined;
  tagIds?: string[] | undefined;
  /** Replacing someone else's version on purpose: it's kept as a revision first. */
  keepOtherVersion?: boolean | undefined;
  /** Which editor window this came from. Its own earlier saves are never a conflict. */
  editSession?: string | undefined;
  /** That window's count of what it's sent. Only something newer from it gets through. */
  editSeq?: number | undefined;
}

export type SaveResult = { saved: Entry } | { conflict: Entry };

/** The stored data, with anything a row from an older version lacks filled in. */
export function entryData(entry: Pick<Entry, "data">): EntryData {
  const stored = entry.data as Partial<EntryData>;
  const blank = newEntryData();
  return {
    ...blank,
    ...stored,
    doc: stored.doc ?? blank.doc,
    seo: { ...blank.seo, ...stored.seo },
    tagIds: Array.isArray(stored.tagIds) ? stored.tagIds : [],
    featuredImage: stored.featuredImage ?? null,
  };
}

function fetchEntry(db: Db, id: string): Entry | undefined {
  return db.select().from(entries).where(eq(entries.id, id)).get();
}

function requireEntry(db: Db, id: string): Entry {
  const entry = fetchEntry(db, id);
  if (!entry) {
    throw new ApiError(404, "not_found", "That's no longer here.", { fix: "Go back to the list." });
  }
  return entry;
}

function reservedAddress(slug: string): ApiError {
  return new ApiError(400, "address_reserved", `Tend uses the address /${slug} itself.`, {
    field: "slug",
    fix: `Try ${slug}-page.`,
  });
}

/**
 * Whether the newest version came from this same editor window, and this is newer still. A
 * window's requests can arrive out of order, so an older one held up on the way doesn't get
 * to undo what came after it.
 */
function isOwnLatest(
  entry: Entry,
  from: { editSession?: string | undefined; editSeq?: number | undefined },
): boolean {
  if (from.editSession === undefined || entry.editSession !== from.editSession) return false;
  return from.editSeq === undefined || entry.editSeq === null || from.editSeq > entry.editSeq;
}

/**
 * A request from the window that made the newest version, sent before the one that made it
 * and held up on the way. What it carries was replaced by that window's own newer words.
 */
function isOlderFromSameWindow(
  entry: Entry,
  from: { editSession?: string | undefined; editSeq?: number | undefined },
): boolean {
  if (from.editSession === undefined || entry.editSession !== from.editSession) return false;
  return from.editSeq !== undefined && entry.editSeq !== null && from.editSeq <= entry.editSeq;
}

/**
 * Anything acting on an entry has to have seen its newest version. The exception is the
 * editor window that made that version: it knows about it, and only lost the answer.
 */
function requireCurrentRev(
  entry: Entry,
  expectedRev: number,
  from: { editSession?: string | undefined; editSeq?: number | undefined } = {},
): void {
  if (entry.rev !== expectedRev && !isOwnLatest(entry, from)) {
    throw new ApiError(409, "edit_conflict", "This changed somewhere else while you had it open.", {
      fix: "Open it again to get the newest version.",
    });
  }
}

/** Records what this version links to and shows, for "used in" and for telling people what breaks. */
function syncEntryRefs(
  db: Db,
  entryId: string,
  scope: "working" | "live",
  data: Pick<EntryData, "doc" | "featuredImage" | "seo" | "tagIds"> | null,
): void {
  db.delete(refs)
    .where(and(eq(refs.entryId, entryId), eq(refs.scope, scope)))
    .run();
  // What visitors see tagged follows the published version, like everything else live.
  if (scope === "live") syncLiveTags(db, entryId, data?.tagIds ?? []);
  if (!data) return;
  const rows = [
    ...linkedEntryIds(data.doc).map((refId) => ({ entryId, scope, kind: "entry" as const, refId })),
    ...usedMediaIds(data).map((refId) => ({ entryId, scope, kind: "media" as const, refId })),
  ];
  // In batches, because one statement can only carry so many values, and a long index page
  // really can link to thousands of posts.
  for (let start = 0; start < rows.length; start += REF_BATCH) {
    db.insert(refs)
      .values(rows.slice(start, start + REF_BATCH))
      .run();
  }
}

/** Whether this working copy says exactly what visitors can see now. */
function matchesLive(
  db: Db,
  entry: Entry,
  content: Pick<Entry, "title" | "slug" | "data">,
): boolean {
  if (entry.publishedRevId === null) return false;
  const live = db.select().from(revisions).where(eq(revisions.id, entry.publishedRevId)).get();
  return (
    live !== undefined &&
    live.title === content.title &&
    live.slug === content.slug &&
    JSON.stringify(live.data) === JSON.stringify(content.data)
  );
}

function isDirty(db: Db, entry: Entry, content: Pick<Entry, "title" | "slug" | "data">): number {
  // Only something visitors can see can have changes that "aren't on the site yet".
  if (entry.liveSlug === null) return 0;
  return matchesLive(db, entry, content) ? 0 : 1;
}

function keepRevision(
  db: Db,
  input: {
    entry: Pick<Entry, "id">;
    kind: Revision["kind"];
    content: Pick<Entry, "title" | "slug" | "data">;
    authorId: string | null;
    now: number;
  },
): string {
  const id = uuidv7(input.now);
  db.insert(revisions)
    .values({
      id,
      entryId: input.entry.id,
      kind: input.kind,
      title: input.content.title,
      slug: input.content.slug,
      data: input.content.data,
      authorId: input.authorId,
      createdAt: input.now,
    })
    .run();
  return id;
}

/**
 * Keeps a version for History now and then while someone works. It's the version from just
 * before this save, because that one has stood for a while. What's being typed right now
 * hasn't, and it's only a keystroke away from the next.
 */
function keepAutomaticVersion(
  db: Db,
  entry: Entry,
  input: { authorId: string; editSession: string | undefined; now: number },
): void {
  const { now } = input;
  const untouched = entry.rev === 1 && entry.firstPublishedAt === null;
  if (untouched) return;
  if (matchesLive(db, entry, entry)) return;
  // Someone or somewhere else saved this last. They may never get to save again, so their
  // words have to survive being replaced, however recently a version was kept.
  const takingOver =
    entry.updatedBy !== input.authorId ||
    (entry.editSession !== null && entry.editSession !== input.editSession);
  const latest = takingOver
    ? undefined
    : db
        .select({ createdAt: revisions.createdAt })
        .from(revisions)
        .where(and(eq(revisions.entryId, entry.id), eq(revisions.kind, "autosave")))
        .orderBy(desc(revisions.createdAt))
        .limit(1)
        .get();
  if (latest && now - latest.createdAt < AUTOSAVE_REVISION_MS) return;
  keepRevision(db, {
    entry,
    kind: "autosave",
    content: entry,
    authorId: entry.updatedBy ?? entry.authorId,
    now,
  });
}

export async function createEntry(
  orm: Orm,
  input: { type: EntryType; authorId: string; now: number },
): Promise<Entry> {
  const id = uuidv7(input.now);
  orm
    .insert(entries)
    .values({
      id,
      type: input.type,
      data: newEntryData(),
      authorId: input.authorId,
      createdAt: input.now,
      updatedAt: input.now,
    })
    .run();
  return requireEntry(orm, id);
}

export async function getEntry(orm: Orm, id: string): Promise<Entry | undefined> {
  return fetchEntry(orm, id);
}

/**
 * The parts of a list. "changes" is what's on the site with newer edits that aren't,
 * "scheduled" what's set to go on the site by itself later, and "review" what a Writer has
 * asked to have published.
 */
export type EntryView =
  | "all"
  | "drafts"
  | "scheduled"
  | "published"
  | "changes"
  | "review"
  | "trash";

export interface EntryFilter {
  /** Both kinds, when it isn't said. */
  type?: EntryType | undefined;
  view: EntryView;
  /** Only those with these words in their title. */
  query?: string | undefined;
  /** When set, only this person's entries. */
  authorId: string | undefined;
}

const { data: _words, ...rowColumns } = getTableColumns(entries);

/**
 * Pressing New post and going straight back shouldn't leave an Untitled row behind, so nothing
 * appears in any list until it's been saved once.
 */
function everSaved() {
  return or(gt(entries.rev, 1), isNotNull(entries.firstPublishedAt));
}

function inView(view: EntryView) {
  if (view === "trash") return isNotNull(entries.trashedAt);
  return and(
    isNull(entries.trashedAt),
    // What a Writer has asked about is waiting for review rather than being worked on.
    view === "drafts"
      ? and(eq(entries.status, "draft"), isNull(entries.reviewRequestedAt))
      : undefined,
    view === "scheduled" ? eq(entries.status, "scheduled") : undefined,
    view === "published" || view === "changes" ? eq(entries.status, "published") : undefined,
    view === "changes" ? eq(entries.dirty, 1) : undefined,
    view === "review" ? isNotNull(entries.reviewRequestedAt) : undefined,
  );
}

function matching({ type, view, query, authorId }: EntryFilter) {
  return and(
    type ? eq(entries.type, type) : undefined,
    inView(view),
    everSaved(),
    authorId ? eq(entries.authorId, authorId) : undefined,
    query ? sql`tend_fold(${entries.title}) LIKE ${containing(query)} ESCAPE '\\'` : undefined,
  );
}

/** A LIKE pattern for these words anywhere in something that's been folded. */
function containing(words: string): string {
  return `%${foldForSearch(words).replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

export async function listEntries(
  orm: Orm,
  input: EntryFilter & { offset: number; limit: number },
): Promise<EntryRow[]> {
  return orm
    .select(rowColumns)
    .from(entries)
    .where(matching(input))
    .orderBy(
      // What goes on the site first comes first, and what has waited longest.
      ...(input.view === "scheduled" ? [asc(entries.publishAt)] : []),
      ...(input.view === "review" ? [asc(entries.reviewRequestedAt)] : []),
      desc(entries.isHome),
      desc(entries.updatedAt),
      desc(entries.id),
    )
    .limit(input.limit)
    .offset(input.offset)
    .all();
}

/** What a list shows of something besides its title. */
export interface EntryGlance {
  /** Its picture: the one chosen, or else the first in its text, as on the site. */
  imageId: string | null;
  /** Its summary, or else its first words. */
  words: string;
}

/**
 * A glance at each of these, as they're being written. SQLite looks through each document and
 * gives back two short answers, so a list of long ones doesn't load all their text.
 */
export async function entryGlances(orm: Orm, ids: string[]): Promise<Map<string, EntryGlance>> {
  if (ids.length === 0) return new Map();
  const rows = orm.all<{ id: string; image: string | null; words: string | null }>(sql`
    SELECT ${entries.id} AS id,
      coalesce(
        json_extract(${entries.data}, '$.featuredImage.mediaId'),
        (
          SELECT json_extract(part.value, '$.mediaId')
          FROM json_tree(${entries.data}, '$.doc') AS part
          WHERE part.key = 'attrs' AND part.type = 'object'
            AND json_extract(part.value, '$.mediaId') IS NOT NULL
          LIMIT 1
        )
      ) AS image,
      coalesce(
        nullif(trim(json_extract(${entries.data}, '$.summary')), ''),
        (
          SELECT (
            SELECT group_concat(run.value, '') FROM json_tree(part.value) AS run
            WHERE run.key = 'text'
          )
          FROM json_tree(${entries.data}, '$.doc') AS part
          WHERE part.type = 'object' AND json_extract(part.value, '$.type') = 'paragraph'
            AND EXISTS (
              SELECT 1 FROM json_tree(part.value) AS run
              WHERE run.key = 'text' AND trim(run.value) <> ''
            )
          LIMIT 1
        )
      ) AS words
    FROM ${entries}
    WHERE ${inArray(entries.id, ids)}
  `);
  return new Map(
    rows.map(({ id, image, words }) => [id, { imageId: image, words: summarize(words ?? "") }]),
  );
}

export type EntryCounts = Record<EntryView, number>;

/** How many there are in each part of a list. */
export async function countEntries(
  orm: Orm,
  input: Pick<EntryFilter, "type" | "authorId">,
): Promise<EntryCounts> {
  const among = (view: EntryView) =>
    sql<number>`count(*) FILTER (WHERE ${inView(view)})`.mapWith(Number);
  const counts = orm
    .select({
      all: among("all"),
      drafts: among("drafts"),
      scheduled: among("scheduled"),
      published: among("published"),
      changes: among("changes"),
      review: among("review"),
      trash: among("trash"),
    })
    .from(entries)
    .where(
      and(
        input.type ? eq(entries.type, input.type) : undefined,
        everSaved(),
        input.authorId ? eq(entries.authorId, input.authorId) : undefined,
      ),
    )
    .get();
  return (
    counts ?? { all: 0, drafts: 0, scheduled: 0, published: 0, changes: 0, review: 0, trash: 0 }
  );
}

/** Someone following "Try /blog/same-2" may type all of it, not just the last part. */
function withoutPathPrefix(type: string, typed: string): string {
  const path = typed.trim().replace(/^\/+/, "");
  return type === "post" ? path.replace(/^blog\//, "") : path;
}

/**
 * Saves the working copy. If someone else saved first, nothing is overwritten and
 * the version that lost is kept as a revision, so it can't just vanish.
 */
export async function saveEntry(
  orm: Orm,
  input: {
    id: string;
    expectedRev: number;
    patch: EntryPatch;
    authorId: string;
    now: number;
  },
): Promise<SaveResult> {
  return orm.transaction(
    (tx): SaveResult => {
      const entry = requireEntry(tx, input.id);
      const { patch } = input;
      const data = entryData(entry);
      const nextData: EntryData = {
        ...data,
        doc: patch.doc ?? data.doc,
        summary: patch.summary === undefined ? data.summary : patch.summary,
        featuredImage: patch.featuredImage === undefined ? data.featuredImage : patch.featuredImage,
        seo: patch.seo === undefined ? data.seo : { ...data.seo, ...patch.seo },
        tagIds: patch.tagIds ?? data.tagIds,
      };
      const title = patch.title === undefined ? entry.title : patch.title.trim();
      const slug =
        patch.slug === undefined ? entry.slug : slugify(withoutPathPrefix(entry.type, patch.slug));

      // This window saved last, so it already knows about that version. It just never
      // heard back, because the connection dropped on the way.
      const ownEarlierSave = isOwnLatest(entry, patch);
      if (entry.rev !== input.expectedRev && !ownEarlierSave) {
        // The same words again: the answer to an earlier save was lost on the way back,
        // so there's no conflict to raise and nothing to keep.
        if (
          title === entry.title &&
          slug === entry.slug &&
          JSON.stringify(nextData) === JSON.stringify(data)
        ) {
          return { saved: entry };
        }
        // Still refused, so it can't undo what came after it. But it lost to nothing except
        // the same window's newer words, so it isn't a version anyone has to choose between.
        if (!isOlderFromSameWindow(entry, patch)) {
          tx.insert(revisions)
            .values({
              id: uuidv7(input.now),
              entryId: entry.id,
              kind: "conflict",
              title,
              slug,
              data: nextData,
              authorId: input.authorId,
              createdAt: input.now,
            })
            .run();
        }
        return { conflict: entry };
      }
      if (patch.keepOtherVersion) {
        keepRevision(tx, {
          entry,
          kind: "conflict",
          content: entry,
          authorId: entry.updatedBy ?? entry.authorId,
          now: input.now,
        });
      } else {
        keepAutomaticVersion(tx, entry, {
          authorId: input.authorId,
          editSession: patch.editSession,
          now: input.now,
        });
      }

      tx.update(entries)
        .set({
          title,
          slug,
          data: nextData,
          rev: entry.rev + 1,
          dirty: isDirty(tx, entry, { title, slug, data: nextData }),
          updatedBy: input.authorId,
          editSession: patch.editSession ?? null,
          editSeq: patch.editSeq ?? null,
          updatedAt: input.now,
        })
        .where(eq(entries.id, entry.id))
        .run();
      syncEntryRefs(tx, entry.id, "working", nextData);
      return { saved: requireEntry(tx, entry.id) };
    },
    { behavior: "immediate" },
  );
}

/** Non-Latin titles can leave nothing usable, and an address still has to exist. */
function publishSlug(entry: Entry): string {
  return entry.slug || slugify(entry.title) || `${entry.type}-${entry.id.slice(-8)}`;
}

/**
 * Why this couldn't be published at that address, if there's a reason. Saving doesn't check
 * this, because nothing should stop someone's words being saved while they're partway
 * through typing an address. The editor shows it, and publishing refuses.
 */
function addressProblem(db: Db, entry: Entry, slug: string): ApiError | undefined {
  if (entry.type === "page" && isReservedPageAddress(slug)) return reservedAddress(slug);
  const taken = db
    .select({ id: entries.id })
    .from(entries)
    .where(and(eq(entries.type, entry.type), eq(entries.liveSlug, slug), ne(entries.id, entry.id)))
    .get();
  if (!taken) return undefined;
  const path = entryPath({ type: entry.type, isHome: 0, slug });
  return new ApiError(409, "address_taken", `Another page already uses the address ${path}.`, {
    field: "slug",
    fix: `Try ${slug}-2.`,
  });
}

/** The address publishing would use and any problem with it, for the editor to show early. */
export async function checkAddress(
  orm: Orm,
  entry: Entry,
): Promise<{ path: string; problem: ApiError | undefined }> {
  const slug = publishSlug(entry);
  return {
    path: entryPath({ type: entry.type, isHome: entry.isHome, slug }),
    problem: entry.isHome === 1 ? undefined : addressProblem(orm, entry, slug),
  };
}

/** Why this can't go on the site as it is, if there's a reason. */
function publishProblem(db: Db, entry: Entry): ApiError | undefined {
  if (entry.title.trim() === "") {
    return new ApiError(400, "needs_fixing", "Give this a title before publishing.", {
      field: "title",
    });
  }
  return addressProblem(db, entry, publishSlug(entry));
}

/** Puts the working copy on the site. Runs inside a transaction: see publishEntry. */
function publishInTransaction(
  db: Db,
  entry: Entry,
  input: {
    authorId: string | null;
    editSession?: string | undefined;
    editSeq?: number | undefined;
    now: number;
    /**
     * Its time came, and nobody pressed anything. The words haven't changed, so it isn't a new
     * version: whoever has it open carries on saving without being told someone else changed it.
     */
    onTime?: boolean;
  },
): Entry {
  const problem = publishProblem(db, entry);
  if (problem) throw problem;
  const title = entry.title.trim();
  const slug = publishSlug(entry);

  const data = entryData(entry);
  const { html, text } = renderDoc(data.doc);
  const revisionId = uuidv7(input.now);
  // A published address that changes leaves a way from the old one to the new (PLAN.md §9).
  const path = entryPath({ type: entry.type, isHome: entry.isHome, slug });
  if (entry.liveSlug !== null) {
    const was = entryPath({ type: entry.type, isHome: entry.isHome, slug: entry.liveSlug });
    if (was !== path) addRedirect(db, { from: was, to: path, source: "auto", now: input.now });
  }
  clearRedirectFrom(db, path);
  db.insert(revisions)
    .values({
      id: revisionId,
      entryId: entry.id,
      kind: "publish",
      title,
      slug,
      data,
      html,
      text,
      authorId: input.authorId,
      createdAt: input.now,
    })
    .run();
  db.update(entries)
    .set({
      status: "published",
      title,
      slug,
      liveSlug: slug,
      publishedRevId: revisionId,
      dirty: 0,
      ...(input.onTime
        ? {}
        : {
            rev: entry.rev + 1,
            updatedBy: input.authorId,
            editSession: input.editSession ?? null,
            editSeq: input.editSeq ?? null,
          }),
      publishAt: null,
      scheduledBy: null,
      // Published is the answer to asking for a review.
      reviewRequestedAt: null,
      firstPublishedAt: entry.firstPublishedAt ?? input.now,
      updatedAt: input.now,
    })
    .where(eq(entries.id, entry.id))
    .run();
  syncEntryRefs(db, entry.id, "working", data);
  syncEntryRefs(db, entry.id, "live", data);
  return requireEntry(db, entry.id);
}

export async function publishEntry(
  orm: Orm,
  input: {
    id: string;
    expectedRev: number;
    editSession?: string | undefined;
    editSeq?: number | undefined;
    authorId: string;
    now: number;
  },
): Promise<Entry> {
  return orm.transaction(
    (tx) => {
      const entry = requireEntry(tx, input.id);
      requireCurrentRev(entry, input.expectedRev, input);
      if (entry.trashedAt !== null) {
        throw new ApiError(409, "in_trash", "This is in the Trash.", {
          fix: "Restore it before publishing.",
        });
      }
      return publishInTransaction(tx, entry, input);
    },
    { behavior: "immediate" },
  );
}

/**
 * A Writer asks for what they've written to be published (PLAN.md §6, v0.3). It's checked as
 * publishing checks it, so whoever looks at it can publish it as it is. It waits until someone
 * publishes it, sets a time for it, or moves it to the Trash, or the Writer takes it back.
 * Asking again keeps the time it was first asked, so it doesn't lose its place.
 */
export async function requestReview(orm: Orm, input: { id: string; now: number }): Promise<Entry> {
  return orm.transaction(
    (tx) => {
      const entry = requireEntry(tx, input.id);
      if (entry.trashedAt !== null) {
        throw new ApiError(409, "in_trash", "This is in the Trash.", {
          fix: "Restore it before asking for a review.",
        });
      }
      if (entry.status === "scheduled" || (entry.status === "published" && entry.dirty === 0)) {
        throw new ApiError(
          409,
          "nothing_to_review",
          entry.status === "scheduled"
            ? "This is set to go on your site already."
            : "This is on your site as it is, so there's nothing to review.",
          { fix: "Change something first, then ask again." },
        );
      }
      if (entry.title.trim() === "") {
        throw new ApiError(400, "needs_fixing", "Give this a title before asking for a review.", {
          field: "title",
        });
      }
      const problem = addressProblem(tx, entry, publishSlug(entry));
      if (problem) throw problem;
      if (entry.reviewRequestedAt === null) {
        tx.update(entries)
          .set({ reviewRequestedAt: input.now })
          .where(eq(entries.id, entry.id))
          .run();
      }
      return requireEntry(tx, entry.id);
    },
    { behavior: "immediate" },
  );
}

/** The Writer takes their request back. Asking twice changes nothing. */
export async function withdrawReview(orm: Orm, input: { id: string }): Promise<Entry> {
  return orm.transaction(
    (tx) => {
      tx.update(entries).set({ reviewRequestedAt: null }).where(eq(entries.id, input.id)).run();
      return requireEntry(tx, input.id);
    },
    { behavior: "immediate" },
  );
}

/**
 * Sets something that isn't on the site yet to go on it by itself at a time (PLAN.md §5). It's
 * checked as publishing would check it, so a problem shows now rather than at that time.
 */
export async function scheduleEntry(
  orm: Orm,
  input: {
    id: string;
    expectedRev: number;
    at: number;
    editSession?: string | undefined;
    editSeq?: number | undefined;
    authorId: string;
    now: number;
  },
): Promise<Entry> {
  if (input.at <= input.now) {
    throw new ApiError(400, "needs_fixing", "That time has passed.", {
      field: "at",
      fix: "Choose a time that's still to come, or publish it now.",
    });
  }
  if (input.at > input.now + SCHEDULE_YEARS * 365 * DAY_MS) {
    throw new ApiError(400, "needs_fixing", `Choose a time in the next ${SCHEDULE_YEARS} years.`, {
      field: "at",
    });
  }
  return orm.transaction(
    (tx) => {
      const entry = requireEntry(tx, input.id);
      requireCurrentRev(entry, input.expectedRev, input);
      if (entry.trashedAt !== null) {
        throw new ApiError(409, "in_trash", "This is in the Trash.", {
          fix: "Restore it before publishing.",
        });
      }
      // Changes to what's on the site go on it with Publish changes: only something that isn't
      // on it yet can wait for a time (PLAN.md §5).
      if (entry.publishedRevId !== null) {
        throw new ApiError(
          409,
          "on_site_now",
          "This is on your site now, so it can't wait for a time.",
          {
            fix: "Publish changes to put what you've changed on your site.",
          },
        );
      }
      const problem = publishProblem(tx, entry);
      if (problem) throw problem;
      tx.update(entries)
        .set({
          status: "scheduled",
          publishAt: input.at,
          scheduledBy: input.authorId,
          // A time to go on the site is an answer to asking for a review too.
          reviewRequestedAt: null,
          rev: entry.rev + 1,
          updatedBy: input.authorId,
          editSession: input.editSession ?? null,
          editSeq: input.editSeq ?? null,
          updatedAt: input.now,
        })
        .where(eq(entries.id, entry.id))
        .run();
      return requireEntry(tx, entry.id);
    },
    { behavior: "immediate" },
  );
}

/**
 * Keeps it a draft: it won't go on the site by itself. This also puts away the note about a
 * time that went by without it going on. Asking twice changes nothing.
 */
export async function unscheduleEntry(
  orm: Orm,
  input: {
    id: string;
    expectedRev: number;
    editSession?: string | undefined;
    editSeq?: number | undefined;
    authorId: string;
    now: number;
  },
): Promise<{ entry: Entry; wasAt: number | null }> {
  return orm.transaction(
    (tx) => {
      const entry = requireEntry(tx, input.id);
      // Gone on the site already, or kept a draft from another window: nothing to do.
      if (entry.status === "published" || entry.publishAt === null) {
        return { entry, wasAt: null };
      }
      requireCurrentRev(entry, input.expectedRev, input);
      tx.update(entries)
        .set({
          status: "draft",
          publishAt: null,
          scheduledBy: null,
          rev: entry.rev + 1,
          updatedBy: input.authorId,
          editSession: input.editSession ?? null,
          editSeq: input.editSeq ?? null,
          updatedAt: input.now,
        })
        .where(eq(entries.id, entry.id))
        .run();
      return {
        entry: requireEntry(tx, entry.id),
        // Only a time that's still to come can be set again.
        wasAt: entry.status === "scheduled" ? entry.publishAt : null,
      };
    },
    { behavior: "immediate" },
  );
}

/** When the next thing that's scheduled goes on the site, if anything is. */
export function nextScheduledAt(orm: Orm): number | null {
  const row = orm
    .select({ at: sql<number | null>`min(${entries.publishAt})` })
    .from(entries)
    .where(and(eq(entries.status, "scheduled"), isNull(entries.trashedAt)))
    .get();
  return row?.at ?? null;
}

export interface DueResult {
  published: Entry[];
  /** Back to being drafts, because something stopped them going on the site. */
  missed: { entry: Entry; problem: ApiError }[];
  /** The database was busy with something else, so the rest wait for the next look. */
  busy: boolean;
}

/** Not a new version of the words: whoever has it open carries on as they were. */
function backToDraft(db: Db, id: string, now: number): Entry {
  db.update(entries)
    .set({ status: "draft", scheduledBy: null, updatedAt: now })
    .where(and(eq(entries.id, id), eq(entries.status, "scheduled")))
    .run();
  return requireEntry(db, id);
}

/**
 * Puts on the site whatever was set to go on by now. One that can't go on as it is, because it
 * has no title or another page took its address, is a draft again. It keeps the time it was
 * meant for, so the editor can say it didn't go on.
 */
export function publishDue(orm: Orm, now: number): DueResult {
  const due = orm
    .select({ id: entries.id })
    .from(entries)
    .where(
      and(eq(entries.status, "scheduled"), lte(entries.publishAt, now), isNull(entries.trashedAt)),
    )
    .orderBy(asc(entries.publishAt), asc(entries.id))
    .all();
  const result: DueResult = { published: [], missed: [], busy: false };
  for (const { id } of due) {
    // One at a time, so one that can't go on doesn't hold back the rest.
    let outcome: { published: Entry } | { missed: Entry; problem: ApiError } | undefined;
    try {
      outcome = orm.transaction(
        (tx) => {
          const entry = fetchEntry(tx, id);
          // Changed since it was found: published, kept a draft, or moved to the Trash.
          if (entry?.status !== "scheduled" || entry.trashedAt !== null) return undefined;
          if (entry.publishAt === null || entry.publishAt > now) return undefined;
          const problem = publishProblem(tx, entry);
          if (problem) return { missed: backToDraft(tx, id, now), problem };
          return {
            published: publishInTransaction(tx, entry, {
              authorId: entry.scheduledBy,
              now,
              onTime: true,
            }),
          };
        },
        { behavior: "immediate" },
      );
    } catch (error) {
      // Busy with something else for longer than SQLite waits: the next look tries again.
      if ((error as { code?: unknown }).code === "SQLITE_BUSY") {
        result.busy = true;
        break;
      }
      // Something unexpected about this one. It mustn't hold back the rest, or be tried again
      // with every request, so it's a draft again, as one that can't go on is.
      outcome = {
        missed: orm.transaction((tx) => backToDraft(tx, id, now), { behavior: "immediate" }),
        problem: new ApiError(
          500,
          "unexpected",
          `Something went wrong: ${(error as Error).message}`,
          { fix: "Open it, then publish it again." },
        ),
      };
    }
    if (outcome && "published" in outcome) result.published.push(outcome.published);
    else if (outcome) result.missed.push({ entry: outcome.missed, problem: outcome.problem });
  }
  return result;
}

function offTheSite(
  input: {
    now: number;
    authorId: string;
    editSession?: string | undefined;
    editSeq?: number | undefined;
  },
  entry: Entry,
) {
  return {
    status: "draft" as const,
    liveSlug: null,
    publishedRevId: null,
    publishAt: null,
    scheduledBy: null,
    dirty: 0,
    rev: entry.rev + 1,
    updatedBy: input.authorId,
    editSession: input.editSession ?? null,
    editSeq: input.editSeq ?? null,
    updatedAt: input.now,
  };
}

function refuseForHome(entry: Entry, doing: string): void {
  if (entry.isHome === 1) {
    throw new ApiError(409, "is_homepage", `Your homepage can't be ${doing}.`, {
      fix: "Edit it instead.",
    });
  }
}

export async function unpublishEntry(
  orm: Orm,
  input: {
    id: string;
    expectedRev: number;
    editSession?: string | undefined;
    editSeq?: number | undefined;
    authorId: string;
    now: number;
  },
): Promise<{ entry: Entry; wasLiveRevisionId: string | null }> {
  return orm.transaction(
    (tx) => {
      const entry = requireEntry(tx, input.id);
      requireCurrentRev(entry, input.expectedRev, input);
      refuseForHome(entry, "unpublished");
      // Already off: this is a second try after the answer to the first got lost. It still
      // says which version was on the site, so Undo can put it back.
      if (entry.publishedRevId === null) {
        const lastLive = tx
          .select({ id: revisions.id })
          .from(revisions)
          .where(and(eq(revisions.entryId, entry.id), eq(revisions.kind, "publish")))
          .orderBy(desc(revisions.createdAt), desc(revisions.id))
          .limit(1)
          .get();
        return { entry, wasLiveRevisionId: lastLive?.id ?? null };
      }
      tx.update(entries).set(offTheSite(input, entry)).where(eq(entries.id, entry.id)).run();
      syncEntryRefs(tx, entry.id, "live", null);
      return { entry: requireEntry(tx, entry.id), wasLiveRevisionId: entry.publishedRevId };
    },
    { behavior: "immediate" },
  );
}

/**
 * Undoes Unpublish: the same version goes back on the site, at the same address. Publishing
 * again would be wrong, because the working copy may hold changes nobody has reviewed.
 */
export async function undoUnpublish(
  orm: Orm,
  input: {
    id: string;
    revisionId: string;
    expectedRev: number;
    editSession?: string | undefined;
    editSeq?: number | undefined;
    authorId: string;
    now: number;
  },
): Promise<Entry> {
  return orm.transaction(
    (tx) => {
      const entry = requireEntry(tx, input.id);
      requireCurrentRev(entry, input.expectedRev, input);
      // Something else has gone on the site since, and that isn't this Undo's to replace.
      if (entry.publishedRevId !== null) {
        throw new ApiError(409, "already_on_site", "This is already back on your site.", {
          fix: "Use History if you want an earlier version.",
        });
      }
      const live = tx.select().from(revisions).where(eq(revisions.id, input.revisionId)).get();
      if (!live || live.entryId !== entry.id || live.kind !== "publish") {
        throw new ApiError(404, "not_found", "That version is no longer here.", {
          fix: "Publish it again instead.",
        });
      }
      if (entry.trashedAt !== null) {
        throw new ApiError(409, "in_trash", "This is in the Trash.", {
          fix: "Restore it before publishing.",
        });
      }
      const problem = addressProblem(tx, entry, live.slug);
      if (problem) throw problem;
      const same =
        live.title === entry.title &&
        live.slug === entry.slug &&
        JSON.stringify(live.data) === JSON.stringify(entry.data);
      tx.update(entries)
        .set({
          status: "published",
          liveSlug: live.slug,
          publishedRevId: live.id,
          dirty: same ? 0 : 1,
          rev: entry.rev + 1,
          updatedBy: input.authorId,
          editSession: input.editSession ?? null,
          editSeq: input.editSeq ?? null,
          updatedAt: input.now,
        })
        .where(eq(entries.id, entry.id))
        .run();
      syncEntryRefs(tx, entry.id, "live", entryData(live));
      return requireEntry(tx, entry.id);
    },
    { behavior: "immediate" },
  );
}

/** Moving something to the Trash also takes it off the site, freeing its address. */
export async function trashEntry(
  orm: Orm,
  input: { id: string; authorId: string; now: number },
): Promise<Entry> {
  return orm.transaction(
    (tx) => {
      const entry = requireEntry(tx, input.id);
      // Already there, from another tab or person: binning it again mustn't restart the
      // 30 days it has left.
      if (entry.trashedAt !== null) return entry;
      refuseForHome(entry, "moved to the Trash");
      tx.update(entries)
        .set({ ...offTheSite(input, entry), reviewRequestedAt: null, trashedAt: input.now })
        .where(eq(entries.id, entry.id))
        .run();
      syncEntryRefs(tx, entry.id, "live", null);
      return requireEntry(tx, entry.id);
    },
    { behavior: "immediate" },
  );
}

/** Comes back as a draft: going back on the site should be a decision, not a side effect. */
export async function restoreEntry(
  orm: Orm,
  input: { id: string; authorId: string; now: number },
): Promise<Entry> {
  return orm.transaction(
    (tx) => {
      const entry = requireEntry(tx, input.id);
      // Someone else restored it first. Doing it again would change nothing but the version
      // number, and that would tell whoever's now editing it that they'd been overtaken.
      if (entry.trashedAt === null) return entry;
      tx.update(entries)
        .set({
          trashedAt: null,
          rev: entry.rev + 1,
          updatedBy: input.authorId,
          editSession: null,
          editSeq: null,
          updatedAt: input.now,
        })
        .where(eq(entries.id, entry.id))
        .run();
      return requireEntry(tx, entry.id);
    },
    { behavior: "immediate" },
  );
}

/** Goes back to what's on the site. What was being worked on is kept in History. */
export async function discardChanges(
  orm: Orm,
  input: {
    id: string;
    expectedRev: number;
    editSession?: string | undefined;
    editSeq?: number | undefined;
    authorId: string;
    now: number;
  },
): Promise<{ entry: Entry; keptRevisionId: string }> {
  return orm.transaction(
    (tx) => {
      const entry = requireEntry(tx, input.id);
      requireCurrentRev(entry, input.expectedRev, input);
      const live =
        entry.publishedRevId === null
          ? undefined
          : tx.select().from(revisions).where(eq(revisions.id, entry.publishedRevId)).get();
      if (!live) {
        throw new ApiError(
          409,
          "not_on_site",
          "This isn't on your site, so there's nothing to go back to.",
          { fix: "Use History if you want an earlier version." },
        );
      }
      const keptRevisionId = keepRevision(tx, {
        entry,
        kind: "before_discard",
        content: entry,
        authorId: input.authorId,
        now: input.now,
      });
      const data = entryData(live);
      tx.update(entries)
        .set({
          title: live.title,
          slug: live.slug,
          data,
          dirty: 0,
          // The changes someone asked to have looked at are gone.
          reviewRequestedAt: null,
          rev: entry.rev + 1,
          updatedBy: input.authorId,
          editSession: input.editSession ?? null,
          editSeq: input.editSeq ?? null,
          updatedAt: input.now,
        })
        .where(eq(entries.id, entry.id))
        .run();
      syncEntryRefs(tx, entry.id, "working", data);
      return { entry: requireEntry(tx, entry.id), keptRevisionId };
    },
    { behavior: "immediate" },
  );
}

/** Makes a new draft with the same words. It starts with its own address and isn't on the site. */
export async function duplicateEntry(
  orm: Orm,
  input: { id: string; authorId: string; now: number },
): Promise<Entry> {
  return orm.transaction(
    (tx) => {
      const original = requireEntry(tx, input.id);
      const data = entryData(original);
      const id = uuidv7(input.now);
      tx.insert(entries)
        .values({
          id,
          type: original.type,
          title: `${COPY_PREFIX}${original.title}`.slice(0, TITLE_LIMIT).trim(),
          data,
          // Past the first version, so it shows up in lists straight away.
          rev: 2,
          authorId: input.authorId,
          updatedBy: input.authorId,
          createdAt: input.now,
          updatedAt: input.now,
        })
        .run();
      syncEntryRefs(tx, id, "working", data);
      return requireEntry(tx, id);
    },
    { behavior: "immediate" },
  );
}

/** Only from the Trash, so nothing on the site can disappear in one step. Can't be undone. */
export async function deleteEntryForever(orm: Orm, input: { id: string }): Promise<void> {
  orm.transaction(
    (tx) => {
      const entry = requireEntry(tx, input.id);
      if (entry.trashedAt === null) {
        throw new ApiError(
          409,
          "not_in_trash",
          "Only something in the Trash can be deleted forever.",
          {
            fix: "Move it to the Trash first.",
          },
        );
      }
      // Other versions and the record of what it links to go with it. What links to it
      // shows as plain text, the same as a page that's been unpublished.
      tx.delete(refs)
        .where(and(eq(refs.kind, "entry"), eq(refs.refId, entry.id)))
        .run();
      tx.delete(entries).where(eq(entries.id, entry.id)).run();
    },
    { behavior: "immediate" },
  );
}

export interface RevisionSummary {
  id: string;
  kind: Revision["kind"];
  title: string;
  authorName: string | null;
  createdAt: number;
  isLive: boolean;
}

/** The versions kept for History, newest first, without their contents. */
export async function listRevisions(
  orm: Orm,
  input: { entry: Entry; offset: number; limit: number },
): Promise<RevisionSummary[]> {
  return orm
    .select({
      id: revisions.id,
      kind: revisions.kind,
      title: revisions.title,
      authorName: users.name,
      createdAt: revisions.createdAt,
    })
    .from(revisions)
    .leftJoin(users, eq(users.id, revisions.authorId))
    .where(eq(revisions.entryId, input.entry.id))
    .orderBy(desc(revisions.createdAt), desc(revisions.id))
    .limit(input.limit)
    .offset(input.offset)
    .all()
    .map((row) => ({ ...row, isLive: row.id === input.entry.publishedRevId }));
}

export async function getRevision(orm: Orm, id: string): Promise<Revision | undefined> {
  return orm.select().from(revisions).where(eq(revisions.id, id)).get();
}

/**
 * Brings an old version back as new changes, so nothing on the site moves until it's
 * published, and what was there is kept. The address normally stays as it is: restoring
 * words shouldn't move a page people already link to. Undoing Discard is different,
 * because that's taking back the person's own changes, including any new address.
 */
export async function restoreRevision(
  orm: Orm,
  input: {
    revision: Revision;
    expectedRev: number;
    editSession?: string | undefined;
    editSeq?: number | undefined;
    includeAddress?: boolean | undefined;
    authorId: string;
    now: number;
  },
): Promise<Entry> {
  return orm.transaction(
    (tx) => {
      const entry = requireEntry(tx, input.revision.entryId);
      requireCurrentRev(entry, input.expectedRev, input);
      if (entry.trashedAt !== null) {
        throw new ApiError(409, "in_trash", "This is in the Trash.", {
          fix: "Restore it before bringing back an older version.",
        });
      }
      keepRevision(tx, {
        entry,
        kind: "restore",
        content: entry,
        authorId: input.authorId,
        now: input.now,
      });
      const data = entryData(input.revision);
      const title = input.revision.title;
      const slug = input.includeAddress ? input.revision.slug : entry.slug;
      tx.update(entries)
        .set({
          title,
          slug,
          data,
          dirty: isDirty(tx, entry, { title, slug, data }),
          rev: entry.rev + 1,
          updatedBy: input.authorId,
          editSession: input.editSession ?? null,
          editSeq: input.editSeq ?? null,
          updatedAt: input.now,
        })
        .where(eq(entries.id, entry.id))
        .run();
      syncEntryRefs(tx, entry.id, "working", data);
      return requireEntry(tx, entry.id);
    },
    { behavior: "immediate" },
  );
}

export async function userName(orm: Orm, id: string | null): Promise<string | null> {
  if (id === null) return null;
  return orm.select({ name: users.name }).from(users).where(eq(users.id, id)).get()?.name ?? null;
}

export interface LinkTarget {
  id: string;
  type: string;
  title: string;
  /** Where visitors reach it. Null when it isn't on the site right now. */
  url: string | null;
}

/**
 * Who sees what: someone who can see everything gets the working title. A writer gets their
 * own working titles, and for anyone else's page only what's on the site. A page that's live
 * can have a working title that nobody meant to share yet.
 */
function linkTargetRows(db: Db, where: ReturnType<typeof and>, limit: number) {
  return db
    .select({ entry: entries, liveTitle: revisions.title })
    .from(entries)
    .leftJoin(revisions, eq(revisions.id, entries.publishedRevId))
    .where(where)
    .orderBy(desc(entries.updatedAt))
    .limit(limit)
    .all();
}

function toLinkTarget(
  row: { entry: Entry; liveTitle: string | null },
  authorId: string | undefined,
): LinkTarget {
  const { entry } = row;
  const seesWorkingCopy = authorId === undefined || entry.authorId === authorId;
  const onSite = entry.liveSlug !== null && entry.trashedAt === null;
  return {
    id: entry.id,
    type: entry.type,
    title: seesWorkingCopy ? entry.title : (row.liveTitle ?? ""),
    url: onSite ? entryPath({ ...entry, slug: entry.liveSlug as string }) : null,
  };
}

/** Only what's on the site is public. A writer doesn't get to see other people's drafts. */
function visibleToLinker(authorId: string | undefined) {
  return authorId === undefined
    ? undefined
    : or(isNotNull(entries.liveSlug), eq(entries.authorId, authorId));
}

/** Pages and posts to link to, for the link search. An empty query means the most recent ones. */
export async function searchLinkTargets(
  orm: Orm,
  input: { query: string; authorId: string | undefined; limit: number },
): Promise<LinkTarget[]> {
  const { authorId } = input;
  const folded = foldForSearch(input.query);
  const anywhere = containing(input.query);
  // The title this person is allowed to see: a writer gets other people's as published.
  const title =
    authorId === undefined
      ? sql`${entries.title}`
      : sql`CASE WHEN ${entries.authorId} = ${authorId} THEN ${entries.title} ELSE ${revisions.title} END`;
  const where = and(
    isNull(entries.trashedAt),
    everSaved(),
    input.query ? sql`tend_fold(${title}) LIKE ${anywhere} ESCAPE '\\'` : undefined,
    visibleToLinker(authorId),
  );
  // A title that's exactly what was typed comes first, then ones that start with it, so a
  // short title is never crowded out by longer ones that merely contain it.
  const closeness = input.query
    ? [
        sql`tend_fold(${title}) = ${folded} DESC`,
        sql`tend_fold(${title}) LIKE ${anywhere.slice(1)} ESCAPE '\\' DESC`,
      ]
    : [];
  return orm
    .select({ entry: entries, liveTitle: revisions.title })
    .from(entries)
    .leftJoin(revisions, eq(revisions.id, entries.publishedRevId))
    .where(where)
    .orderBy(...closeness, desc(entries.updatedAt))
    .limit(input.limit)
    .all()
    .map((row) => toLinkTarget(row, authorId));
}

/** The pages behind links already in a document. Anything missing has been deleted. */
export async function findLinkTargets(
  orm: Orm,
  input: { ids: string[]; authorId: string | undefined },
): Promise<LinkTarget[]> {
  if (input.ids.length === 0) return [];
  const where = and(inArray(entries.id, input.ids), visibleToLinker(input.authorId));
  return linkTargetRows(orm, where, input.ids.length).map((row) =>
    toLinkTarget(row, input.authorId),
  );
}

/** Whose each of these is, and its title as published (null when it isn't on the site). */
export async function findAuthorsAndLiveTitles(
  orm: Orm,
  ids: string[],
): Promise<Map<string, { authorId: string | null; liveTitle: string | null }>> {
  const found = new Map<string, { authorId: string | null; liveTitle: string | null }>();
  const wanted = [...new Set(ids)];
  for (let start = 0; start < wanted.length; start += REF_BATCH) {
    const rows = orm
      .select({ id: entries.id, authorId: entries.authorId, liveTitle: revisions.title })
      .from(entries)
      .leftJoin(revisions, eq(revisions.id, entries.publishedRevId))
      .where(inArray(entries.id, wanted.slice(start, start + REF_BATCH)))
      .all();
    for (const row of rows) found.set(row.id, { authorId: row.authorId, liveTitle: row.liveTitle });
  }
  return found;
}

/**
 * Which of these show a picture in their published version, rather than only linking to its
 * address. Moving it to the Trash takes it off the first kind, but leaves the second with a
 * link that leads nowhere.
 */
export async function findLiveShowing(
  orm: Orm,
  input: { entryIds: string[]; mediaId: string },
): Promise<Set<string>> {
  const showing = new Set<string>();
  const wanted = [...new Set(input.entryIds)];
  for (let start = 0; start < wanted.length; start += REF_BATCH) {
    const rows = orm
      .select({ id: entries.id, data: revisions.data })
      .from(entries)
      .innerJoin(revisions, eq(revisions.id, entries.publishedRevId))
      .where(inArray(entries.id, wanted.slice(start, start + REF_BATCH)))
      .all();
    for (const row of rows) {
      if (shownMediaIds(entryData(row)).includes(input.mediaId)) showing.add(row.id);
    }
  }
  return showing;
}

/**
 * Removes what's been kept long enough: the Trash, automatic versions, and rows from
 * pressing New and never typing anything. Every published version stays.
 */
export function cleanUp(orm: Orm, now: number): void {
  const cutoff = now - KEEP_DAYS * DAY_MS;
  orm.transaction(
    (tx) => {
      const expired = or(
        lt(entries.trashedAt, cutoff),
        and(eq(entries.rev, 1), isNull(entries.firstPublishedAt), lt(entries.createdAt, cutoff)),
      );
      const gone = tx.select({ id: entries.id }).from(entries).where(expired).all();
      for (const { id } of gone) {
        tx.delete(refs)
          .where(and(eq(refs.kind, "entry"), eq(refs.refId, id)))
          .run();
      }
      tx.delete(entries).where(expired).run();
      tx.delete(revisions)
        .where(and(eq(revisions.kind, "autosave"), lt(revisions.createdAt, cutoff)))
        .run();
    },
    { behavior: "immediate" },
  );
}

/** What lists need to know about something published. */
export interface LiveSummary {
  id: string;
  type: string;
  title: string;
  slug: string;
  text: string;
  /** The first paragraph's words, for an automatic summary. */
  lead: string;
  summary: string | null;
  /** The one chosen, or else the first picture in the text: "automatic". */
  featuredImage: FeaturedImage | null;
  seo: EntryData["seo"];
  firstPublishedAt: number | null;
  /** When this version was published. */
  publishedAt: number;
}

/** What visitors see: the published version, never the working copy. */
export interface LiveEntry extends LiveSummary {
  isHome: number;
  html: string;
}

const SUMMARY_FIELDS = {
  id: entries.id,
  type: entries.type,
  title: revisions.title,
  slug: revisions.slug,
  text: revisions.text,
  data: revisions.data,
  firstPublishedAt: entries.firstPublishedAt,
  publishedAt: revisions.createdAt,
};

const ENTRY_FIELDS = { ...SUMMARY_FIELDS, isHome: entries.isHome, html: revisions.html };

function toSummary(row: {
  id: string;
  type: string;
  title: string;
  slug: string;
  text: string | null;
  data: unknown;
  firstPublishedAt: number | null;
  publishedAt: number;
}): LiveSummary {
  const data = entryData(row);
  const firstImage = firstImageId(data.doc);
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    slug: row.slug,
    text: row.text ?? "",
    lead: leadText(data.doc),
    summary: data.summary,
    featuredImage: data.featuredImage ?? (firstImage ? { mediaId: firstImage, alt: null } : null),
    seo: data.seo,
    firstPublishedAt: row.firstPublishedAt,
    publishedAt: row.publishedAt,
  };
}

/** Every published page and post, for the sitemap: the newest first. */
export async function listLiveForSitemap(orm: Orm): Promise<(LiveSummary & { isHome: number })[]> {
  return orm
    .select({ ...SUMMARY_FIELDS, isHome: entries.isHome })
    .from(entries)
    .innerJoin(revisions, eq(revisions.id, entries.publishedRevId))
    .where(isLive)
    .orderBy(desc(revisions.createdAt))
    .all()
    .map((row) => ({ ...toSummary(row), isHome: row.isHome }));
}

/** Published posts by their IDs, in the order given. */
export async function findLivePosts(orm: Orm, ids: string[]): Promise<LiveSummary[]> {
  if (ids.length === 0) return [];
  const rows = orm
    .select(SUMMARY_FIELDS)
    .from(entries)
    .innerJoin(revisions, eq(revisions.id, entries.publishedRevId))
    .where(and(isLive, inArray(entries.id, ids)))
    .all()
    .map(toSummary);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

const isLive = and(eq(entries.status, "published"), isNull(entries.trashedAt));

export async function findLiveEntry(
  orm: Orm,
  type: EntryType,
  slug: string,
): Promise<LiveEntry | undefined> {
  const row = orm
    .select(ENTRY_FIELDS)
    .from(entries)
    .innerJoin(revisions, eq(revisions.id, entries.publishedRevId))
    .where(and(isLive, eq(entries.type, type), eq(entries.liveSlug, slug)))
    .get();
  return row && { ...toSummary(row), isHome: row.isHome, html: row.html ?? "" };
}

export async function findLiveHome(orm: Orm): Promise<LiveEntry | undefined> {
  const row = orm
    .select(ENTRY_FIELDS)
    .from(entries)
    .innerJoin(revisions, eq(revisions.id, entries.publishedRevId))
    .where(and(isLive, eq(entries.isHome, 1)))
    .get();
  return row && { ...toSummary(row), isHome: row.isHome, html: row.html ?? "" };
}

/** The addresses of whatever a page links to, in one lookup. Anything not on the site is missing. */
export async function findLivePaths(orm: Orm, ids: string[]): Promise<Map<string, string>> {
  const paths = new Map<string, string>();
  const BATCH = 500;
  for (let start = 0; start < ids.length; start += BATCH) {
    const rows = orm
      .select()
      .from(entries)
      .where(and(isLive, inArray(entries.id, ids.slice(start, start + BATCH))))
      .all();
    for (const row of rows) {
      if (row.liveSlug !== null) paths.set(row.id, entryPath({ ...row, slug: row.liveSlug }));
    }
  }
  return paths;
}

export async function findLiveHomeSlug(orm: Orm): Promise<string | undefined> {
  const row = orm
    .select({ liveSlug: entries.liveSlug })
    .from(entries)
    .where(and(isLive, eq(entries.isHome, 1)))
    .get();
  return row?.liveSlug ?? undefined;
}

export async function listLivePosts(
  orm: Orm,
  input: { offset: number; limit: number },
): Promise<LiveSummary[]> {
  return orm
    .select(SUMMARY_FIELDS)
    .from(entries)
    .innerJoin(revisions, eq(revisions.id, entries.publishedRevId))
    .where(and(isLive, eq(entries.type, "post")))
    .orderBy(desc(entries.firstPublishedAt), desc(entries.id))
    .limit(input.limit)
    .offset(input.offset)
    .all()
    .map(toSummary);
}

export async function countLivePosts(orm: Orm): Promise<number> {
  const row = orm
    .select({ total: count() })
    .from(entries)
    .where(and(isLive, eq(entries.type, "post")))
    .get();
  return row?.total ?? 0;
}

/** What a link to something live needs: its published title and address. */
export async function findLiveLinks(
  orm: Orm,
  ids: string[],
): Promise<Map<string, { title: string; path: string; type: string }>> {
  const links = new Map<string, { title: string; path: string; type: string }>();
  const wanted = [...new Set(ids)];
  for (let start = 0; start < wanted.length; start += 500) {
    const rows = orm
      .select({
        id: entries.id,
        type: entries.type,
        isHome: entries.isHome,
        liveSlug: entries.liveSlug,
        title: revisions.title,
      })
      .from(entries)
      .innerJoin(revisions, eq(revisions.id, entries.publishedRevId))
      .where(and(isLive, inArray(entries.id, wanted.slice(start, start + 500))))
      .all();
    for (const row of rows) {
      if (row.liveSlug === null) continue;
      links.set(row.id, {
        title: row.title,
        type: row.type,
        path: entryPath({ type: row.type, isHome: row.isHome, slug: row.liveSlug }),
      });
    }
  }
  return links;
}

/** Whether a published page or post is at this address now. */
export async function isLivePath(orm: Orm, path: string): Promise<boolean> {
  if (path === "/") return (await findLiveHome(orm)) !== undefined;
  const post = path.match(/^\/blog\/([^/]+)$/)?.[1];
  const page = path.match(/^\/([^/]+)$/)?.[1];
  const [type, slug] = post ? ["post", post] : page ? ["page", page] : [null, null];
  if (!type || !slug) return false;
  const row = orm
    .select({ id: entries.id })
    .from(entries)
    .where(and(isLive, eq(entries.type, type), eq(entries.liveSlug, slug)))
    .get();
  return row !== undefined;
}

/** Every published page but the homepage, for the automatic menu. */
export async function listMenuPages(
  orm: Orm,
): Promise<{ id: string; title: string; slug: string }[]> {
  return orm
    .select({ id: entries.id, title: revisions.title, slug: revisions.slug })
    .from(entries)
    .innerJoin(revisions, eq(revisions.id, entries.publishedRevId))
    .where(and(isLive, eq(entries.type, "page"), eq(entries.isHome, 0)))
    .orderBy(revisions.title)
    .all();
}

/** A post or page from another site's content, as it was there (portable/import.ts). */
export interface ImportedEntry {
  id: string;
  type: EntryType;
  status: "draft" | "scheduled" | "published";
  isHome: boolean;
  isExample: boolean;
  /** The version being worked on. */
  working: { title: string; slug: string; data: EntryData };
  /** What visitors see, rendered already, when it goes on the site. */
  live: {
    title: string;
    slug: string;
    data: EntryData;
    html: string;
    text: string;
    publishedAt: number;
  } | null;
  firstPublishedAt: number | null;
  publishAt: number | null;
  scheduledBy: string | null;
  reviewRequestedAt: number | null;
  authorId: string | null;
  createdAt: number;
  updatedAt: number;
}

/**
 * Adds a post or page brought in from another site's content (PLAN.md §13, v0.3), with its
 * own ID and times, on the site if it was there and the import found its address free. The
 * version visitors see is its only one in History. Part of the import's transaction.
 */
export function insertImportedEntry(db: Db, entry: ImportedEntry): void {
  const { working, live } = entry;
  const changed =
    live !== null &&
    (live.title !== working.title ||
      live.slug !== working.slug ||
      JSON.stringify(live.data) !== JSON.stringify(working.data));
  db.insert(entries)
    .values({
      id: entry.id,
      type: entry.type,
      status: live ? "published" : entry.status === "scheduled" ? "scheduled" : "draft",
      title: working.title,
      slug: working.slug,
      liveSlug: live?.slug ?? null,
      isHome: live && entry.isHome ? 1 : 0,
      isExample: entry.isExample ? 1 : 0,
      data: working.data,
      dirty: changed ? 1 : 0,
      publishAt: live ? null : entry.publishAt,
      scheduledBy: live ? null : entry.scheduledBy,
      firstPublishedAt: entry.firstPublishedAt,
      reviewRequestedAt: entry.reviewRequestedAt,
      authorId: entry.authorId,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    })
    .run();
  if (live) {
    const revisionId = uuidv7(live.publishedAt);
    db.insert(revisions)
      .values({
        id: revisionId,
        entryId: entry.id,
        kind: "publish",
        title: live.title,
        slug: live.slug,
        data: live.data,
        html: live.html,
        text: live.text,
        authorId: entry.authorId,
        createdAt: live.publishedAt,
      })
      .run();
    db.update(entries).set({ publishedRevId: revisionId }).where(eq(entries.id, entry.id)).run();
    syncEntryRefs(db, entry.id, "live", live.data);
  }
  syncEntryRefs(db, entry.id, "working", working.data);
}

/**
 * Takes a post or page an import added back out, for Undo, unless it's been changed since.
 * False if it stays. Like deleting it forever, what linked to it shows as plain text.
 */
export function deleteImportedEntry(db: Db, id: string): boolean {
  const entry = fetchEntry(db, id);
  if (!entry) return true;
  if (entry.rev !== 1) return false;
  db.delete(refs)
    .where(and(eq(refs.kind, "entry"), eq(refs.refId, id)))
    .run();
  db.delete(entries).where(eq(entries.id, id)).run();
  return true;
}

export interface StarterEntry {
  type: EntryType;
  title: string;
  slug: string;
  isHome?: boolean;
  /** What it says: plain words, or a document of its own, sections and all. */
  body?: string;
  doc?: Doc;
  featuredImage?: FeaturedImage;
  /** Ends with a Contact & hours section, showing the business details from Settings. */
  contact?: boolean;
}

/**
 * A page that ends with a Contact & hours section. It's on the page's own colour, because the
 * band the page's title is on, right above it, is the softer one. Until there are details in
 * Settings, the theme says that's where they come from.
 */
function withContactSection(doc: Doc, contact: boolean | undefined): Doc {
  if (!contact) return doc;
  return {
    type: "doc",
    content: [
      ...doc.content,
      {
        type: "section",
        attrs: { kind: "contact", preset: "1", tone: "none", align: "left" },
        content: [
          { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Visit us" }] },
        ],
      },
    ],
  };
}

/**
 * Creates a starting point's example content, already published. Part of setup's transaction.
 * Each is a millisecond older than the one listed before it, so its posts come in the order
 * they're listed in, newest first, on every site: the first is the one across the homepage.
 */
export function seedStarterEntries(
  db: Db,
  input: {
    entries: StarterEntry[];
    toDoc: (body: string) => Doc;
    authorId: string;
    now: number;
  },
): void {
  input.entries.forEach((starter, index) => {
    const at = input.now - index;
    const id = uuidv7(at);
    db.insert(entries)
      .values({
        id,
        type: starter.type,
        title: starter.title,
        slug: starter.slug,
        isHome: starter.isHome ? 1 : 0,
        isExample: 1,
        data: {
          ...newEntryData(
            withContactSection(starter.doc ?? input.toDoc(starter.body ?? ""), starter.contact),
          ),
          featuredImage: starter.featuredImage ?? null,
        },
        authorId: input.authorId,
        createdAt: at,
        updatedAt: at,
      })
      .run();
    publishInTransaction(db, requireEntry(db, id), { ...input, now: at });
  });
}
