import type { Orm } from "./db/client.ts";
import { getSetting, putSetting } from "./db/repo/settings.ts";
import { guardedGet } from "./guarded-fetch.ts";

// The update check (PLAN.md J9 and §12): once a week, an anonymous GET of a file listing
// Tend's versions, so the admin can say when there's one to update to. Nothing about the site
// goes with it, and only versions, days and whether there were security fixes come back:
// no words or links from it are ever shown, so whoever served it couldn't send anyone astray.

/** releases.json in the repository, served from Tend's own site. */
export const RELEASES_URL = "https://tendcms.dev/releases.json";
const DAY_MS = 24 * 60 * 60 * 1000;
export const LOOK_EVERY_MS = 7 * DAY_MS;
/** How long looking can fail before it's worth a look itself. */
export const FAILING_TOO_LONG_MS = 30 * DAY_MS;
/** The file is a few kilobytes. */
const MAX_BYTES = 1024 * 1024;
const MAX_KEPT = 100;

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface Release {
  version: string;
  /** When it came out, as YYYY-MM-DD. */
  date: string | null;
  security: boolean;
}

/** What Tend found when it last looked, kept in settings as `updates`. */
export interface UpdateSettings {
  /** When it last looked, whether or not it got an answer. */
  checked_at: number;
  /** What went wrong, when the last look didn't get an answer. */
  failed?: string;
  /** When looking started to fail, for as long as it does. */
  failing_since?: number;
  /** What the last answer listed, newest first. */
  releases: Release[];
}

/** An update this Tend can have, by redeploying or the commands in the guide. */
export interface Update {
  version: string;
  date: string | null;
  /** Whether it, or a version between this one and it, fixed something about security. */
  security: boolean;
}

function parts(version: string): { numbers: number[]; pre: string[] } | undefined {
  const match = VERSION.exec(version);
  if (!match) return undefined;
  return {
    numbers: [match[1], match[2], match[3]].map(Number),
    pre: match[4]?.split(".") ?? [],
  };
}

/** Semantic Versioning's order: below zero when a comes first, above when b does. */
export function compareVersions(a: string, b: string): number {
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) throw new Error(`${x ? b : a} isn't a version`);
  for (let i = 0; i < 3; i++) {
    const difference = (x.numbers[i] ?? 0) - (y.numbers[i] ?? 0);
    if (difference !== 0) return difference;
  }
  // A version to try out comes before the version itself.
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i] ?? "";
    const q = y.pre[i] ?? "";
    if (p === q) continue;
    const numeric = (part: string) => /^\d+$/.test(part);
    if (numeric(p) && numeric(q)) return Number(p) - Number(q);
    if (numeric(p) !== numeric(q)) return numeric(p) ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return x.pre.length - y.pre.length;
}

/** Whether this is a release, rather than a build of Tend's own source, which is 0.0.0. */
export function isRelease(version: string | undefined): version is string {
  return version !== undefined && VERSION.test(version) && version !== "0.0.0";
}

/** The releases in releases.json, newest first, leaving out anything that isn't one. */
export function parseReleases(value: unknown): Release[] {
  const list = (value as { releases?: unknown } | null)?.releases;
  if (!Array.isArray(list)) throw new Error("its answer isn't a list of releases");
  const releases: Release[] = [];
  for (const item of list as unknown[]) {
    const { version, date, security } = (item ?? {}) as Record<string, unknown>;
    // Versions to try out are never offered.
    if (typeof version !== "string" || !VERSION.test(version) || version.includes("-")) continue;
    releases.push({
      version,
      date: typeof date === "string" && DAY.test(date) ? date : null,
      security: security === true,
    });
  }
  return releases.sort((a, b) => compareVersions(b.version, a.version)).slice(0, MAX_KEPT);
}

/**
 * The newest version this one can update to. Only within the same major version, because
 * that's what redeploying gets: Railway's template and Docker's compose.yml use the image `:0`.
 */
export function updateFor(current: string, releases: Release[]): Update | undefined {
  if (!isRelease(current)) return undefined;
  const major = current.split(".")[0];
  const newer = releases.filter(
    ({ version }) => version.split(".")[0] === major && compareVersions(version, current) > 0,
  );
  const [newest] = [...newer].sort((a, b) => compareVersions(b.version, a.version));
  if (!newest) return undefined;
  return {
    version: newest.version,
    date: newest.date,
    security: newer.some(({ security }) => security),
  };
}

/** Whether it's been a week since Tend last looked, or a clock that was wrong has been put right. */
export function lookIsDue(found: UpdateSettings | undefined, now: number): boolean {
  return found === undefined || now - found.checked_at >= LOOK_EVERY_MS || now < found.checked_at;
}

async function fetchReleases(): Promise<Release[]> {
  const answer = await guardedGet(RELEASES_URL, {
    maxBytes: MAX_BYTES,
    // Only what every request has: nothing says which site this is, or which version.
    headers: { accept: "application/json", "user-agent": "Tend" },
  });
  if (answer.status !== 200) throw new Error(`tendcms.dev answered ${answer.status}`);
  try {
    return parseReleases(JSON.parse(answer.body.toString("utf8")));
  } catch (error) {
    throw new Error(`tendcms.dev's answer isn't one Tend can read (${(error as Error).message})`);
  }
}

/** Looks for updates now, and keeps what it found, or why it found nothing. */
export async function lookForUpdates(
  orm: Orm,
  now: number,
  fetch: () => Promise<Release[]> = fetchReleases,
): Promise<UpdateSettings> {
  const before = await getSetting(orm, "updates");
  let found: UpdateSettings;
  try {
    found = { checked_at: now, releases: await fetch() };
  } catch (error) {
    found = {
      checked_at: now,
      failed: (error as Error).message,
      failing_since: before?.failed !== undefined ? (before.failing_since ?? now) : now,
      // What it knew before is still true.
      releases: before?.releases ?? [],
    };
  }
  putSetting(orm, "updates", found, now, null);
  return found;
}
