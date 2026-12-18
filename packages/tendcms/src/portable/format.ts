import { type BackupFile, siteInFileName } from "../backups/format.ts";
import type { EntryData } from "../content/doc.ts";

// What Download your content makes (PLAN.md §13, v0.3): a site's posts and pages, photos and
// files, tags, redirects and settings, as JSON other programs can read, with the photos and
// files as they are. Nothing in it lets anyone sign in: people are their names, emails and
// roles, without passwords, and the site's key and sign-in details stay where they are.
//
//   manifest.json            what made it, and every other file with its size and SHA-256
//   site.json                the settings the site has set, by the names the admin uses
//   people.json              who can sign in, without passwords
//   tags.json, redirects.json, media.json
//   media/<id>.<ending>      each photo and file, as kept
//   content/<type>/<id>.json each post and page that isn't in the Trash
//
// Times are ISO 8601. A person is named by their email wherever content says who did
// something, so it means the same person on another site.

/** Raised when the layout changes, so an older Tend can say it can't read a newer file. */
export const CONTENT_FORMAT = 1;
/** Tells this from a backup, which is a zip with a manifest.json too. */
export const CONTENT_KIND = "tend-content";

export const MANIFEST_ENTRY = "manifest.json";
export const SITE_ENTRY = "site.json";
export const PEOPLE_ENTRY = "people.json";
export const TAGS_ENTRY = "tags.json";
export const REDIRECTS_ENTRY = "redirects.json";
export const MEDIA_ENTRY = "media.json";
export const MEDIA_PREFIX = "media/";
export const CONTENT_PREFIX = "content/";

/** The files every content zip has, apart from the photos, files, posts and pages. */
export const LISTS = [SITE_ENTRY, PEOPLE_ENTRY, TAGS_ENTRY, REDIRECTS_ENTRY, MEDIA_ENTRY] as const;

export interface ContentManifest {
  format: number;
  kind: typeof CONTENT_KIND;
  createdAt: string;
  /** The Tend that made it. */
  appVersion: string;
  /** The site's name, for messages about the file. */
  site: string;
  files: BackupFile[];
}

/** Settings by the names Settings uses. Only those the site has set are in it. */
export interface SiteJson {
  general?: { name: string; tagline: string; locale: string; timezone: string };
  business?: unknown;
  seo?: unknown;
  design?: unknown;
  menus?: { main?: unknown; footer?: unknown };
  code?: unknown;
}

export interface PersonJson {
  email: string;
  name: string;
  role: "admin" | "editor" | "writer";
  owner: boolean;
}

export interface TagJson {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  createdAt: string;
}

export interface RedirectJson {
  from: string;
  to: string;
  status: number;
  source: "auto" | "manual" | "import";
  createdAt: string;
}

export interface MediaJson {
  id: string;
  kind: "image" | "file";
  /** Where it is in the zip: media/<id>.<ending>. */
  file: string;
  originalName: string;
  mime: string;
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
  /** The email of whoever added it. */
  uploadedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VersionJson {
  title: string;
  slug: string;
  data: EntryData;
}

/**
 * A post or page. Its title, address and data are what visitors see, when it's on the site,
 * and `changes` its newer version that isn't yet. Otherwise they're the version being worked
 * on, and `changes` is null.
 */
export interface EntryJson extends VersionJson {
  id: string;
  type: "post" | "page";
  status: "draft" | "scheduled" | "published";
  isHome: boolean;
  /** Part of the example content a site starts with. */
  isExample: boolean;
  changes: VersionJson | null;
  /** When the version on the site was published. */
  publishedAt: string | null;
  firstPublishedAt: string | null;
  /** When it goes on the site by itself, while it's scheduled. */
  publishAt: string | null;
  scheduledBy: string | null;
  reviewRequestedAt: string | null;
  author: string | null;
  createdAt: string;
  updatedAt: string;
}

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const MEDIA_FILE = new RegExp(`^media/(${ID})\\.(jpg|png|webp|gif|avif|pdf)$`);
const CONTENT_FILE = new RegExp(`^content/(post|page)/(${ID})\\.json$`);

/** Whether a content zip may hold a file of this name. Bringing it in refuses any other. */
export function isContentEntry(name: string): boolean {
  return (
    name === MANIFEST_ENTRY ||
    (LISTS as readonly string[]).includes(name) ||
    MEDIA_FILE.test(name) ||
    CONTENT_FILE.test(name)
  );
}

/** A post's or page's file: its type and ID, from its name. */
export function contentFileOf(name: string): { type: "post" | "page"; id: string } | undefined {
  const found = CONTENT_FILE.exec(name);
  return found ? { type: found[1] as "post" | "page", id: found[2] as string } : undefined;
}

/** Where a photo or file is in the zip. */
export function mediaFileName(id: string, ext: string): string {
  return `${MEDIA_PREFIX}${id}.${ext}`;
}

export function contentFileName(type: string, id: string): string {
  return `${CONTENT_PREFIX}${type}/${id}.json`;
}

/** rise-bakery-content-2027-11-21.zip. Unlike a backup's, it isn't private. */
export function contentFileNameFor(site: string, at: Date): string {
  return `${siteInFileName(site)}-content-${at.toISOString().slice(0, 10)}.zip`;
}

export function isoTime(ms: number): string;
export function isoTime(ms: number | null): string | null;
export function isoTime(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}
