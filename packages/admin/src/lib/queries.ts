import { type InfiniteData, type QueryClient, useQuery } from "@tanstack/react-query";
import { ApiError, api } from "./api.ts";
import type { Doc } from "./doc.ts";

export interface SetupStatus {
  needsSetup: boolean;
  codeKind: "code" | "password";
}

export interface Me {
  user: { id: string; name: string; email: string; role: string; isOwner: boolean };
  site: {
    name: string;
    tagline: string;
    /** The site's own address, or null while it follows the one each page is asked for. */
    address: string | null;
    /** Who says so: where Tend runs, an Admin, or the hosting platform. */
    addressFrom: "set" | "confirmed" | "platform" | null;
    /** Whether people anywhere could reach it there. */
    addressIsPublic: boolean;
    visibility: "public" | "coming_soon" | "password" | "private";
    /** Whose clocks a time to publish at is on. */
    timezone: string;
  };
  starter: "blog" | "business" | "blank" | null;
  /** Where Tend runs. */
  platform: "railway" | "render" | "fly" | "docker" | "local";
  /** Whether pictures can be added, which needs a part of Tend that may not load. */
  picturesWork: boolean;
  /** For Admins: why this site could be lost with its container, if it could. */
  dataRisk: {
    why: "unmounted" | "unnamed";
    path: string;
    platform: "railway" | "render" | "fly" | "docker" | "local";
  } | null;
  /** For whoever can publish: how many posts Writers have asked to have published. */
  waitingForReview: number;
}

export type EntryType = "post" | "page";

export interface EntrySummary {
  id: string;
  type: EntryType;
  status: "draft" | "scheduled" | "published";
  title: string;
  slug: string;
  isHome: boolean;
  isExample: boolean;
  dirty: boolean;
  rev: number;
  /** Where visitors can see it right now, if they can. */
  url: string | null;
  /**
   * When it goes on the site by itself, while it's scheduled. On a draft, the time it was
   * meant to and couldn't, until someone does something about it.
   */
  publishAt: number | null;
  /** When its Writer asked for it to be published, until someone does or it's taken back. */
  reviewRequestedAt: number | null;
  firstPublishedAt: number | null;
  createdAt: number;
  updatedAt: number;
  trashedAt: number | null;
  /** In lists: its first words, and the smallest size of its picture. */
  words?: string;
  thumbUrl?: string | null;
}

export interface EntryFull extends EntrySummary {
  data: {
    doc: Doc;
    summary: string | null;
    featuredImage?: { mediaId: string; alt: string | null } | null;
    seo?: {
      title: string | null;
      description: string | null;
      imageId: string | null;
      noindex: boolean;
    };
    tagIds?: string[];
  };
  /** Who saved it last, so a conflict can say who changed it. */
  updatedBy: { id: string; name: string | null } | null;
  /** What the address would be if this were published now. */
  address: { path: string; problem: { message: string; fix: string | null } | null };
  /** Whether the site menu links to it, for "Show in site menu". */
  menu?: { automatic: boolean; inMenu: boolean; size: number };
}

export interface LinkTarget {
  id: string;
  type: EntryType;
  title: string;
  /** Where visitors reach it. Null when it isn't on the site right now. */
  url: string | null;
}

export type RevisionKind =
  | "autosave"
  | "publish"
  | "restore"
  | "before_discard"
  | "conflict"
  | "import";

export interface RevisionSummary {
  id: string;
  kind: RevisionKind;
  title: string;
  authorName: string | null;
  createdAt: number;
  isLive: boolean;
}

export interface RevisionDetail {
  id: string;
  kind: RevisionKind;
  title: string;
  slug: string;
  createdAt: number;
  /** Everything else it holds, as the server stores it: what Restore brings back. */
  data: {
    doc: Doc;
    summary: string | null;
    featuredImage: { mediaId: string } | null;
    seo: { title: string | null; description: string | null; noindex: boolean };
    tagIds: string[];
  };
  previewHtml: string;
}

export const SETUP_STATUS_KEY = ["setup-status"];
export const ME_KEY = ["me"];

/**
 * The parts of a list of posts or pages, each with its own tab. "review" is only there while
 * something is waiting for one.
 */
export const ENTRY_VIEWS = ["all", "drafts", "scheduled", "review", "published", "trash"] as const;
export type EntryView = (typeof ENTRY_VIEWS)[number];

/** Longer than this, and a list may as well wait for whoever looks at it next. */
const LOOK_AT_MOST_EVERY_MS = 60 * 60 * 1000;

/**
 * When a list showing these should ask again, because one of them is due to go on the site:
 * just after its time, or false if none is. The server's clock may be a moment behind.
 */
export function nextScheduledLook(entries: EntrySummary[] | undefined): number | false {
  const times = (entries ?? []).flatMap((entry) =>
    entry.status === "scheduled" && entry.publishAt !== null ? [entry.publishAt] : [],
  );
  if (times.length === 0) return false;
  const wait = Math.min(...times) - Date.now();
  // Long gone and still waiting: the server isn't putting it on, and asking won't help.
  if (wait < -LOOK_AT_MOST_EVERY_MS) return false;
  return Math.min(Math.max(wait, 0) + 2_000, LOOK_AT_MOST_EVERY_MS);
}

/** Every list of one kind, whichever part of it and whatever was searched for. */
export function entriesKey(type: EntryType) {
  return ["entries", type];
}

export function entryListKey(type: EntryType, view: EntryView, search: string) {
  return [...entriesKey(type), view, search];
}

export interface EntryPage {
  entries: EntrySummary[];
  nextCursor: string | null;
  counts: Record<EntryView, number>;
}

export function entryKey(id: string) {
  return ["entry", id];
}

export function useSetupStatus() {
  return useQuery({
    queryKey: SETUP_STATUS_KEY,
    queryFn: () => api<SetupStatus>("/auth/setup/status"),
  });
}

async function fetchMe(): Promise<Me | null> {
  try {
    return await api<Me>("/auth/me");
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

/** The signed-in person, or null when nobody is. */
export function useMe() {
  return useQuery({ queryKey: ME_KEY, queryFn: fetchMe });
}

/**
 * Checks that a sign-in actually stuck. A browser that refuses the cookie would
 * otherwise land back on an empty sign-in form with no hint why.
 */
export async function confirmSignedIn(
  queryClient: QueryClient,
  refusedText: string,
): Promise<void> {
  const me = await fetchMe();
  if (!me) throw new ApiError(0, "cookie_refused", refusedText);
  queryClient.setQueryData(ME_KEY, me);
}

/** Takes a row out of the list straight away, ahead of the list being fetched again. */
export function withoutEntry(
  data: InfiniteData<EntryPage> | undefined,
  id: string,
): InfiniteData<EntryPage> | undefined {
  return (
    data && {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        entries: page.entries.filter((row) => row.id !== id),
      })),
    }
  );
}
