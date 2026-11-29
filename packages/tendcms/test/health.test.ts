import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { makeApp, setUp, signedInAs } from "./auth-helpers.ts";

// What Settings → Site Health says about how Tend is doing (PLAN.md §6 and v0.3).

const DAY = 24 * 60 * 60 * 1000;

interface Finding {
  kind: "OK" | "LOOK" | "FIX";
  topic: string;
  text: string;
}

/** Each part of the page, which the admin has a heading for. */
const TOPICS = ["signin", "kept", "pictures", "disk", "backups", "theme", "version", "address"];

async function healthOf(client: Awaited<ReturnType<typeof setUp>>) {
  const reply = await client.get("/api/admin/health");
  expect(reply.status).toBe(200);
  return reply.json();
}

async function problems(client: Awaited<ReturnType<typeof setUp>>): Promise<string[]> {
  const { findings } = await healthOf(client);
  return findings
    .filter((finding: Finding) => finding.kind !== "OK")
    .map((finding: Finding) => `${finding.kind} ${finding.text}`);
}

/** What's said in one part, whatever it is. */
async function said(client: Awaited<ReturnType<typeof setUp>>, topic: string): Promise<string[]> {
  const { findings } = await healthOf(client);
  return findings
    .filter((finding: Finding) => finding.topic === topic)
    .map((finding: Finding) => `${finding.kind} ${finding.text}`);
}

/** What Tend found the last time it looked for updates. */
function looked(made: Awaited<ReturnType<typeof makeApp>>, found: object): void {
  made.db
    .prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('updates', ?, 0)")
    .run(JSON.stringify(found));
}

function downloaded(made: Awaited<ReturnType<typeof makeApp>>, at: number): void {
  made.db
    .prepare("INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('backups', ?, 0)")
    .run(JSON.stringify({ last_download_at: at }));
}

describe("how Tend is doing", () => {
  test("says what's running, and that there's nothing to fix", async () => {
    const made = await makeApp({ platform: "docker" });
    const owner = await setUp(made);
    const health = await healthOf(owner);
    expect(health).toMatchObject({
      version: "1.2.3",
      node: process.versions.node,
      platform: "docker",
      system: `${process.platform} ${process.arch}`,
    });
    expect(health.memoryBytes).toBeGreaterThan(0);
    expect(health.databaseBytes).toBeGreaterThan(0);
    expect(health.runningForSeconds).toBeGreaterThanOrEqual(0);
    // How full this computer's disk is isn't up to Tend.
    expect((await problems(owner)).filter((text) => !/ disk /.test(text))).toEqual([]);
  });

  test("puts each thing it says in a part of Site Health", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const { findings } = await healthOf(owner);
    for (const finding of findings) expect(TOPICS, finding.text).toContain(finding.topic);
    const topics = new Set(findings.map((finding: Finding) => finding.topic));
    for (const topic of ["kept", "disk", "backups", "version"]) expect(topics).toContain(topic);
  });

  test("is for Admins", async () => {
    const made = await makeApp();
    await setUp(made);
    const { client: editor } = await signedInAs(made, "editor");
    expect((await editor.get("/api/admin/health")).status).toBe(403);
  });

  test("tells when there's been no daily copy for days", async () => {
    const made = await makeApp();
    await setUp(made);
    made.clock.time += 3 * DAY;
    const { client: admin } = await signedInAs(made, "admin");
    expect(await problems(admin)).toContainEqual(expect.stringContaining("there are none yet"));
    const stamp = new Date(made.clock.time - 3 * DAY).toISOString().replace(/[-:]/g, "");
    writeFileSync(join(made.root, "backups", `daily-${stamp}.db.gz`), "");
    expect(await problems(admin)).toContainEqual(expect.stringContaining("the newest is from"));
    const fresh = new Date(made.clock.time).toISOString().replace(/[-:]/g, "");
    writeFileSync(join(made.root, "backups", `daily-${fresh}.db.gz`), "");
    expect(await problems(admin)).not.toContainEqual(expect.stringContaining("copy of the site"));
  });

  test("tells when the site could be lost with its container", async () => {
    const made = await makeApp({
      dataRisk: { why: "unmounted", path: "/data", platform: "docker" },
    });
    const owner = await setUp(made);
    expect(await problems(owner)).toContainEqual(expect.stringMatching(/^FIX .*\/data/));
    expect(await said(owner, "kept")).toEqual([expect.stringMatching(/^FIX /)]);
  });

  test("says where the site is kept when nothing's wrong with it", async () => {
    const volume = await makeApp({ platform: "docker", onVolume: true });
    expect(await said(await setUp(volume), "kept")).toEqual([
      "OK The site is kept when its container is replaced: its data is on a volume.",
    ]);
    const computer = await makeApp();
    expect(await said(await setUp(computer), "kept")).toEqual([
      expect.stringMatching(/^OK The site's data is in .+, on this computer\.$/),
    ]);
    // A container whose mounts can't be read says nothing it doesn't know.
    const unknown = await makeApp({ platform: "docker" });
    expect(await said(await setUp(unknown), "kept")).toEqual([]);
  });

  test("tells when nobody has downloaded a backup for a month", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    expect((await said(owner, "backups")).join()).not.toContain("downloaded");
    made.clock.time += 31 * DAY;
    // Signed in again: a session nobody uses for 14 days ends.
    const { client: admin } = await signedInAs(made, "admin");
    expect(await problems(admin)).toContainEqual(
      expect.stringContaining("Nobody has downloaded a backup of the site yet"),
    );
    downloaded(made, made.clock.time - DAY);
    expect(await said(admin, "backups")).toContainEqual(
      expect.stringMatching(/^OK A backup of the site was last downloaded on /),
    );
    downloaded(made, made.clock.time - 31 * DAY);
    expect(await problems(admin)).toContainEqual(expect.stringContaining("Download a new one"));
  });

  test("tells when the chosen theme is gone", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const design = await (await owner.get("/api/admin/design")).json();
    made.db
      .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('design', ?, 0)")
      .run(JSON.stringify({ ...design.value, themeId: "gone" }));
    expect(await problems(owner)).toContainEqual(
      "FIX The theme this site uses, gone, isn't here any more.",
    );
  });

  test("tells when the site's address is plain http, or a proxy isn't accounted for", async () => {
    const http = await makeApp({ publicUrl: "http://rise.example.com" });
    expect(await problems(await setUp(http))).toContainEqual(expect.stringContaining("http:"));
    const proxy = await makeApp({ publicUrl: "https://rise.example.com" });
    expect(await problems(await setUp(proxy))).toContainEqual(
      expect.stringContaining("TEND_TRUST_PROXY"),
    );
  });

  test("says when what's typed into the site can't be read on the way", async () => {
    const made = await makeApp({ publicUrl: "https://rise.example.com", trustProxy: 1 });
    expect(await said(await setUp(made), "address")).toEqual([
      "OK The site's address starts with https:, so passwords can't be read on their way to it.",
    ]);
    // An address nobody else can reach says nothing either way.
    expect(await said(await setUp(await makeApp()), "address")).toEqual([]);
  });

  test("says when there's an update, and whether it has security fixes", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const node = expect.stringMatching(/^(OK|LOOK) Node\.js /);
    expect(await said(owner, "version")).toEqual([
      "OK Tend looks for updates once a week, and hasn't looked yet.",
      node,
    ]);
    expect((await healthOf(owner)).update).toBeNull();

    const at = made.clock.time;
    // This is 1.2.3. A new major version takes more than redeploying, so it isn't offered.
    looked(made, {
      checked_at: at,
      releases: [
        { version: "2.0.0", date: null, security: true },
        { version: "1.3.0", date: "2027-02-01", security: false },
        { version: "1.2.4", date: "2027-01-05", security: true },
      ],
    });
    expect((await healthOf(owner)).update).toEqual({
      version: "1.3.0",
      date: "2027-02-01",
      security: true,
    });
    expect(await said(owner, "version")).toEqual([
      "FIX Tend 1.3.0 is ready, with security fixes. Update soon.",
      node,
    ]);

    looked(made, { checked_at: at, releases: [{ version: "1.3.0", date: null, security: false }] });
    expect(await said(owner, "version")).toEqual(["LOOK Tend 1.3.0 is ready.", node]);

    looked(made, { checked_at: at, releases: [{ version: "1.2.3", date: null, security: false }] });
    const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" }).format(at);
    expect(await said(owner, "version")).toEqual([
      `OK No update is ready. Tend last looked on ${day}.`,
      node,
    ]);
  });

  test("says when it hasn't been able to look for a month", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const at = made.clock.time;
    const failed = "tendcms.dev answered 503";
    looked(made, { checked_at: at, failed, failing_since: at - 20 * DAY, releases: [] });
    expect(await said(owner, "version")).toContainEqual(
      expect.stringMatching(
        /^OK Tend couldn't look for updates on .+ \(tendcms\.dev answered 503\)\. It looks again in a week\.$/,
      ),
    );
    looked(made, { checked_at: at, failed, failing_since: at - 31 * DAY, releases: [] });
    expect(await problems(owner)).toContainEqual(
      expect.stringMatching(
        /^LOOK Tend hasn't been able to look for updates since .+: tendcms\.dev answered 503\. New versions are at https:\/\/github\.com\/tendcms\/tend\/releases\.$/,
      ),
    );
    // What it found before it couldn't look is still true.
    looked(made, {
      checked_at: at,
      failed,
      failing_since: at,
      releases: [{ version: "1.2.4", date: null, security: false }],
    });
    expect(await said(owner, "version")).toContainEqual("LOOK Tend 1.2.4 is ready.");
  });

  test("says when it doesn't look for updates, and why", async () => {
    const off = await makeApp({ updateCheck: false });
    const owner = await setUp(off);
    looked(off, { checked_at: off.clock.time, releases: [{ version: "9.9.9", security: true }] });
    expect(await said(owner, "version")).toContainEqual(
      "OK Tend doesn't look for updates, because TEND_UPDATE_CHECK is set to turn it off. New versions are at https://github.com/tendcms/tend/releases.",
    );
    expect((await healthOf(owner)).update).toBeNull();
    const source = await makeApp({ version: "0.0.0" });
    expect(await said(await setUp(source), "version")).toContainEqual(
      "OK This Tend was built from its source code, so it doesn't look for updates.",
    );
  });

  test("names nobody, and nobody's folder", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const text = JSON.stringify(await healthOf(owner));
    expect(text).not.toContain("tom@example.com");
    expect(text).not.toContain("Tom Baker");
    expect(text).not.toContain(JSON.stringify(homedir()).slice(1, -1));
  });
});
