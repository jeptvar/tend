import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { dayIn } from "../../../scripts/check-release.mjs";
import { getSetting } from "../src/db/repo/settings.ts";
import {
  compareVersions,
  isRelease,
  LOOK_EVERY_MS,
  lookForUpdates,
  lookIsDue,
  parseReleases,
  updateFor,
} from "../src/updates.ts";
import { makeApp } from "./auth-helpers.ts";

// The update check (PLAN.md J9): which versions releases.json lists, and which one this Tend
// is offered.

describe("the versions releases.json lists", () => {
  test("are read newest first, without what isn't a release", () => {
    const releases = parseReleases({
      releases: [
        { version: "0.1.0", date: "2026-12-01" },
        { version: "0.2.0", date: "2027-01-10", security: true },
        { version: "0.3.0-rc.1", date: "2027-02-01" },
        { version: "v0.4.0" },
        { version: 4 },
        null,
        { version: "0.1.1", date: "1 January", security: "yes", notes: "<script>" },
      ],
    });
    expect(releases).toEqual([
      { version: "0.2.0", date: "2027-01-10", security: true },
      { version: "0.1.1", date: null, security: false },
      { version: "0.1.0", date: "2026-12-01", security: false },
    ]);
  });

  test("are all ones Tend can read, in the repository's own releases.json", () => {
    const root = join(import.meta.dirname, "..", "..", "..");
    const listed = JSON.parse(readFileSync(join(root, "releases.json"), "utf8"));
    const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    expect(parseReleases(listed)).toHaveLength(listed.releases.length);
    for (const { version, date } of listed.releases) {
      expect(dayIn(changelog, version), version).toBe(date);
    }
  });

  test.each([null, [], "releases", { releases: "0.1.0" }])("aren't in %j", (value) => {
    expect(() => parseReleases(value)).toThrow("its answer isn't a list of releases");
  });

  test("are in Semantic Versioning's order", () => {
    const versions = [
      "0.10.0",
      "1.0.0",
      "1.0.0-rc.1",
      "0.9.1",
      "1.0.0-beta.11",
      "1.0.0-beta.2",
      "1.0.0-beta",
      "1.0.0-alpha",
      "0.9.0",
    ];
    expect(versions.sort(compareVersions)).toEqual([
      "0.9.0",
      "0.9.1",
      "0.10.0",
      "1.0.0-alpha",
      "1.0.0-beta",
      "1.0.0-beta.2",
      "1.0.0-beta.11",
      "1.0.0-rc.1",
      "1.0.0",
    ]);
  });
});

describe("the update this Tend is offered", () => {
  const releases = parseReleases({
    releases: [
      { version: "0.2.0", date: "2027-01-10" },
      { version: "0.2.1", date: "2027-01-20", security: true },
      { version: "0.2.2", date: "2027-02-01" },
      { version: "1.0.0", date: "2028-01-01", security: true },
    ],
  });

  test("is the newest in its major version, which redeploying gets", () => {
    expect(updateFor("0.2.1", releases)).toEqual({
      version: "0.2.2",
      date: "2027-02-01",
      security: false,
    });
    expect(updateFor("0.2.2", releases)).toBeUndefined();
    expect(updateFor("0.3.0", releases)).toBeUndefined();
    expect(updateFor("1.0.0", releases)).toBeUndefined();
    expect(updateFor("0.2.2-rc.1", releases)?.version).toBe("0.2.2");
  });

  test("has security fixes if a version on the way to it has", () => {
    expect(updateFor("0.2.0", releases)).toEqual({
      version: "0.2.2",
      date: "2027-02-01",
      security: true,
    });
  });

  test("is never for a build of Tend's own source", () => {
    expect(updateFor("0.0.0", releases)).toBeUndefined();
    expect(isRelease("0.0.0")).toBe(false);
    expect(isRelease("test")).toBe(false);
    expect(isRelease(undefined)).toBe(false);
    expect(isRelease("0.2.0")).toBe(true);
  });
});

describe("looking for updates", () => {
  test("is due a week after the last look, or at once if the clock was wrong then", () => {
    expect(lookIsDue(undefined, 0)).toBe(true);
    const looked = { checked_at: 1_800_000_000_000, releases: [] };
    expect(lookIsDue(looked, looked.checked_at + LOOK_EVERY_MS - 1)).toBe(false);
    expect(lookIsDue(looked, looked.checked_at + LOOK_EVERY_MS)).toBe(true);
    expect(lookIsDue(looked, looked.checked_at - 1)).toBe(true);
  });

  test("keeps what it found, and what it knew while it can't find out more", async () => {
    const { orm, clock } = await makeApp();
    const start = clock.time;
    const week = LOOK_EVERY_MS;
    const listed = [{ version: "1.2.4", date: "2027-01-01", security: true }];
    await lookForUpdates(orm, start, async () => listed);
    expect(await getSetting(orm, "updates")).toEqual({ checked_at: start, releases: listed });

    const failing = (reason: string) => async () => {
      throw new Error(reason);
    };
    await lookForUpdates(orm, start + week, failing("tendcms.dev answered 503"));
    expect(await getSetting(orm, "updates")).toEqual({
      checked_at: start + week,
      failed: "tendcms.dev answered 503",
      failing_since: start + week,
      releases: listed,
    });
    await lookForUpdates(orm, start + 2 * week, failing("it took longer than 10 s"));
    expect(await getSetting(orm, "updates")).toMatchObject({
      failed: "it took longer than 10 s",
      failing_since: start + week,
      releases: listed,
    });

    await lookForUpdates(orm, start + 3 * week, async () => []);
    expect(await getSetting(orm, "updates")).toEqual({
      checked_at: start + 3 * week,
      releases: [],
    });
  });
});
