import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, test } from "vitest";
import type { ContentManifest } from "../src/portable/format.ts";
import { GOOD_PASSWORD, makeApp, setUp, signedInAs } from "./auth-helpers.ts";
import { exitedWithin, runCli, tempDir } from "./helpers.ts";

// Your content as a file, and bringing one in (PLAN.md §13, v0.3). It only adds, matched by
// ID, so the same file twice adds nothing, and a site's own file brings back only what went.
// The same site always gives the same files (PLAN.md P14).

const ENTRIES = "/api/admin/entries";
const HOUR = 60 * 60 * 1000;
type Made = Awaited<ReturnType<typeof makeApp>>;
type Client = Awaited<ReturnType<typeof setUp>>;

function doc(...paragraphs: unknown[]) {
  return {
    type: "doc",
    content: paragraphs.map((text) =>
      typeof text === "string"
        ? { type: "paragraph", content: [{ type: "text", text }] }
        : (text as object),
    ),
  };
}

async function draft(client: Client, type: "post" | "page", fields: Record<string, unknown>) {
  const entry = await (await client.post(ENTRIES, { type })).json();
  const saved = await client.patch(`${ENTRIES}/${entry.id}`, fields, { "If-Match": "1" });
  expect(saved.status).toBe(200);
  return saved.json();
}

async function publish(client: Client, entry: { id: string; rev: number }, body = {}) {
  const reply = await client.post(`${ENTRIES}/${entry.id}/publish`, body, {
    "If-Match": String(entry.rev),
  });
  expect(reply.status).toBe(200);
  return reply.json();
}

/** A site with a bit of everything: posts on the site, with changes, a draft, one for later. */
async function bakery(made: Made) {
  const owner = await setUp(made);
  const tag = await (await owner.post("/api/admin/tags", { name: "Bread" })).json();
  const listed = await (await owner.get("/api/admin/media")).json();
  const picture = listed.media[0].id as string;
  const pdf = await owner.upload(
    "/api/admin/media",
    Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"),
    "Price list.pdf",
  );
  expect(pdf.status).toBe(201);

  const sourdough = await publish(
    owner,
    await draft(owner, "post", {
      title: "Sourdough on Saturdays",
      slug: "sourdough",
      doc: doc("Our starter is older than the shop.", {
        type: "image",
        attrs: { mediaId: picture, alt: null, decorative: false, caption: null, size: "normal" },
      }),
      tagIds: [tag.id],
      summary: "Bread that takes two days.",
    }),
  );
  // Changes that aren't on the site yet.
  const changed = await owner.patch(
    `${ENTRIES}/${sourdough.id}`,
    { title: "Sourdough on Saturdays and Sundays" },
    { "If-Match": String(sourdough.rev) },
  );
  expect(changed.status).toBe(200);
  await draft(owner, "post", { title: "Rye, one day", doc: doc("Still testing the recipe.") });
  const later = await draft(owner, "post", { title: "Hot cross buns", doc: doc("At Easter.") });
  await publish(owner, later, { at: made.clock.time + 2 * HOUR });

  expect(
    (await owner.post("/api/admin/redirects", { from: "/old-bread", to: "/blog/sourdough" }))
      .status,
  ).toBe(201);
  const business = await owner.put("/api/admin/settings/business", {
    address: "1 Mill Lane",
    phone: "+63 2 555 0100",
    email: null,
    mapUrl: null,
    hours: null,
    hoursNote: null,
  });
  expect(business.status).toBe(200);
  return { owner, tag, picture, pdf: (await pdf.json()).id as string, sourdough };
}

async function download(client: Client): Promise<Buffer> {
  const reply = await client.get("/api/admin/exports/download");
  expect(reply.status).toBe(200);
  expect(reply.headers.get("content-disposition")).toMatch(
    /^attachment; filename="[a-z0-9-]+-content-\d{4}-\d{2}-\d{2}\.zip"$/,
  );
  return reply.bytes();
}

function filesIn(zip: Buffer): Record<string, Uint8Array> {
  return unzipSync(new Uint8Array(zip));
}

function manifestOf(zip: Buffer): ContentManifest {
  return JSON.parse(strFromU8(filesIn(zip)["manifest.json"] as Uint8Array));
}

function json<T = unknown>(zip: Buffer, name: string): T {
  return JSON.parse(strFromU8(filesIn(zip)[name] as Uint8Array));
}

/** The files and what's in each, which is everything but when it was made. */
function contentOf(zip: Buffer) {
  return manifestOf(zip).files;
}

/** A content zip with some files changed, and a manifest that says so, as if Tend made it. */
function remade(zip: Buffer, change: (files: Record<string, Uint8Array>) => void): Buffer {
  const files = filesIn(zip);
  const manifest = JSON.parse(strFromU8(files["manifest.json"] as Uint8Array));
  delete files["manifest.json"];
  change(files);
  manifest.files = Object.entries(files).map(([path, data]) => ({
    path,
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  }));
  files["manifest.json"] = strToU8(JSON.stringify(manifest));
  return Buffer.from(zipSync(files));
}

/** Sends a file the way the admin does, in one part, as it's small. */
async function send(made: Made, client: Client, data: Buffer) {
  const cookie = [...client.jar].map(([name, value]) => `${name}=${value}`).join("; ");
  const reply = await made.app.request("/api/admin/imports/part", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Offset": "0",
      "X-Backup-Bytes": String(data.length),
      Cookie: cookie,
    },
    body: new Uint8Array(data),
  });
  expect(reply.status).toBe(200);
}

/** Looks at a file, or brings it in, and waits until that's done. */
async function bringIn(made: Made, client: Client, data: Buffer, options: { dryRun?: boolean }) {
  await send(made, client, data);
  const started = await client.post(`/api/admin/imports${options.dryRun ? "?dryRun=1" : ""}`, {
    bytes: data.length,
  });
  expect(started.status).toBe(202);
  const { import: id } = await started.json();
  for (let tries = 0; tries < 1000; tries++) {
    const reply = await client.get(`/api/admin/imports/${id}`);
    const body = await reply.json();
    if (reply.status !== 200 || body.state !== "working") return { id, status: reply.status, body };
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("It never finished.");
}

async function deleteForever(client: Client, path: string, id: string) {
  const trashed = await client.post(`${path}/${id}/trash`, {});
  expect(trashed.status).toBe(200);
  expect((await client.delete(`${path}/${id}`)).status).toBe(204);
}

describe("your content as a file", () => {
  test("holds every post, page, photo and setting, the same each time, and nothing to sign in with", async () => {
    const made = await makeApp();
    const { owner, sourdough, pdf, tag } = await bakery(made);
    const first = await download(owner);
    made.clock.time += 60_000;
    const again = await download(owner);

    expect(contentOf(again)).toEqual(contentOf(first));
    expect(manifestOf(again).createdAt).not.toBe(manifestOf(first).createdAt);
    expect(manifestOf(first)).toMatchObject({
      format: 1,
      kind: "tend-content",
      appVersion: "1.2.3",
      site: "Rise Bakery",
    });

    const names = Object.keys(filesIn(first));
    expect(names).toEqual(
      expect.arrayContaining([
        "site.json",
        "people.json",
        "tags.json",
        "redirects.json",
        "media.json",
        `media/${pdf}.pdf`,
        `content/post/${sourdough.id}.json`,
      ]),
    );
    expect(names.filter((name) => name.startsWith("content/page/"))).toHaveLength(2);
    expect(names.filter((name) => name.startsWith("content/post/"))).toHaveLength(3);
    expect(names.at(-1)).toBe("manifest.json");

    const post = json<Record<string, unknown>>(first, `content/post/${sourdough.id}.json`);
    expect(post).toMatchObject({
      id: sourdough.id,
      type: "post",
      status: "published",
      // What visitors see, and what's changed since apart from it.
      title: "Sourdough on Saturdays",
      slug: "sourdough",
      changes: { title: "Sourdough on Saturdays and Sundays", slug: "sourdough" },
      author: "tom@example.com",
      data: { tagIds: [tag.id], summary: "Bread that takes two days." },
    });
    expect(json(first, "people.json")).toEqual([
      { email: "tom@example.com", name: "Tom Baker", role: "admin", owner: true },
    ]);
    expect(json(first, "site.json")).toMatchObject({
      general: { name: "Rise Bakery", tagline: "Fresh bread", timezone: "Asia/Manila" },
      business: { address: "1 Mill Lane" },
    });
    expect(json(first, "redirects.json")).toEqual([
      expect.objectContaining({ from: "/old-bread", to: "/blog/sourdough", source: "manual" }),
    ]);

    const everything = Object.values(filesIn(first))
      .map((data) => Buffer.from(data).toString("latin1"))
      .join("\n");
    expect(everything).not.toMatch(/argon2|password_?hash|hash-|secret|tend_session/i);
    expect(everything).not.toContain(made.secretKey.toString("hex"));
  });

  test("is only for Admins, from the admin itself", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const { client: editor } = await signedInAs(made, "editor");
    for (const reply of [
      await editor.get("/api/admin/exports/download"),
      await editor.post("/api/admin/imports", { bytes: 10 }),
      await editor.get("/api/admin/imports/anything"),
    ]) {
      expect(reply.status).toBe(403);
      expect((await reply.json()).error.code).toBe("not_allowed");
    }
    const foreign = await owner.get("/api/admin/exports/download", {
      "Sec-Fetch-Site": "cross-site",
    });
    expect(foreign.status).toBe(403);
    expect((await foreign.json()).error.code).toBe("foreign_request");
  });
});

describe("bringing in content", () => {
  test("brings back what went, exactly as it was, and the same file again adds nothing", async () => {
    const made = await makeApp();
    const { owner, sourdough, pdf, tag } = await bakery(made);
    const before = await download(owner);

    await deleteForever(owner, ENTRIES, sourdough.id);
    await deleteForever(owner, "/api/admin/media", pdf);
    made.db.prepare("DELETE FROM tags WHERE id = ?").run(tag.id);
    made.db.prepare("DELETE FROM redirects WHERE from_path = ?").run("/old-bread");
    expect((await made.app.request("/blog/sourdough")).status).toBe(404);

    const looked = await bringIn(made, owner, before, { dryRun: true });
    expect(looked.body).toMatchObject({
      state: "checked",
      plan: {
        file: { site: "Rise Bakery", posts: 3, pages: 2, tags: 1, redirects: 1 },
        added: { posts: 1, pages: 0, media: 1, tags: 1, redirects: 1 },
        kept: { posts: 2, pages: 2 },
        asDrafts: [],
        settings: [],
        noAuthor: 0,
      },
    });
    // Looking changed nothing.
    expect((await made.app.request("/blog/sourdough")).status).toBe(404);

    const done = await bringIn(made, owner, before, {});
    expect(done.body).toMatchObject({ state: "done", plan: { added: { posts: 1, media: 1 } } });
    expect(contentOf(await download(owner))).toEqual(contentOf(before));

    // Visitors see the version that was on the site, at its address, and the old one leads there.
    const page = await made.app.request("/blog/sourdough");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Sourdough on Saturdays");
    expect(html).not.toContain("and Sundays");
    expect((await made.app.request("/old-bread")).headers.get("location")).toBe("/blog/sourdough");
    const opened = await (await owner.get(`${ENTRIES}/${sourdough.id}`)).json();
    expect(opened).toMatchObject({ title: "Sourdough on Saturdays and Sundays", dirty: true });

    const twice = await bringIn(made, owner, before, {});
    expect(twice.body.plan.added).toEqual({ posts: 0, pages: 0, media: 0, tags: 0, redirects: 0 });
    expect(contentOf(await download(owner))).toEqual(contentOf(before));
  });

  test("into another site: what it has stays, and only settings it never set come in", async () => {
    const from = await makeApp();
    const { owner: there } = await bakery(from);
    const file = await download(there);

    const made = await makeApp();
    const owner = await setUp(made, {
      starter: "blank",
      site: { name: "Mill Cafe", tagline: "", locale: "en", timezone: "UTC" },
      owner: { name: "Sam Lee", email: "sam@example.com", password: GOOD_PASSWORD },
    });
    const ours = await draft(owner, "page", { title: "Contact us", slug: "contact" });
    await publish(owner, ours);
    const empty = await download(owner);

    const done = await bringIn(made, owner, file, {});
    expect(done.body.plan).toMatchObject({
      added: { posts: 3, pages: 2, tags: 1, redirects: 1 },
      kept: { posts: 0, pages: 0, media: 0 },
      settings: ["business"],
      // Nobody here wrote them.
      noAuthor: 5,
    });
    // Its homepage is this site's, and /contact is the one that was here.
    expect(done.body.plan.asDrafts).toEqual([
      expect.objectContaining({ type: "page", path: "/", why: "home" }),
      expect.objectContaining({ type: "page", path: "/contact", why: "address" }),
    ]);
    const home = await (await made.app.request("/")).text();
    expect(home).toContain("Mill Cafe");
    expect(await (await made.app.request("/contact")).text()).toContain("Contact us");
    expect((await made.app.request("/blog/sourdough")).status).toBe(200);
    const business = await (await owner.get("/api/admin/settings/business")).json();
    expect(business.value).toMatchObject({ address: "1 Mill Lane" });
    const general = await (await owner.get("/api/admin/settings/general")).json();
    expect(general.value).toMatchObject({ name: "Mill Cafe" });

    // Undo takes all of it back out, and the site is as it was.
    const undone = await owner.post(`/api/admin/imports/${done.id}/undo`, {});
    expect(await undone.json()).toEqual({ stayed: 0 });
    expect(contentOf(await download(owner))).toEqual(contentOf(empty));
    expect((await made.app.request("/blog/sourdough")).status).toBe(404);
    expect((await owner.post(`/api/admin/imports/${done.id}/undo`, {})).status).toBe(409);
  });

  test("Undo leaves what was changed since", async () => {
    const from = await makeApp();
    const { owner: there, sourdough } = await bakery(from);
    const file = await download(there);
    const made = await makeApp();
    const owner = await setUp(made, { starter: "blank" });
    const done = await bringIn(made, owner, file, {});
    const opened = await (await owner.get(`${ENTRIES}/${sourdough.id}`)).json();
    const saved = await owner.patch(
      `${ENTRIES}/${sourdough.id}`,
      { title: "Ours now" },
      { "If-Match": String(opened.rev) },
    );
    expect(saved.status).toBe(200);
    const undone = await (await owner.post(`/api/admin/imports/${done.id}/undo`, {})).json();
    // The post, its tag and its picture.
    expect(undone.stayed).toBe(3);
    expect((await owner.get(`${ENTRIES}/${sourdough.id}`)).status).toBe(200);
    const posts = await (await owner.get(`${ENTRIES}?type=post`)).json();
    expect(posts.entries.map((item: { title: string }) => item.title)).toEqual(["Ours now"]);
  });

  test("refuses what isn't a content file, or was changed, before anything changes", async () => {
    const made = await makeApp();
    const { owner, sourdough, pdf } = await bakery(made);
    const file = await download(owner);
    const backup = await (await owner.get("/api/admin/backups/download")).bytes();

    const refused = async (data: Buffer, message: RegExp) => {
      const reply = await bringIn(made, owner, data, { dryRun: true });
      expect(reply.status).toBe(400);
      expect(reply.body.error).toMatchObject({ code: "content_refused" });
      expect(reply.body.error.message).toMatch(message);
    };
    await refused(backup, /This is a backup, not a file from Download your content/);
    await refused(Buffer.from("not a zip at all"), /isn't one that Download your content made/);

    const files = filesIn(file);
    files[`content/post/${sourdough.id}.json`] = strToU8("{}");
    await refused(Buffer.from(zipSync(files)), /isn't the one that was saved/);

    await refused(
      remade(file, (all) => {
        all["notes.txt"] = strToU8("hello");
      }),
      /holds one Tend doesn't expect, "notes.txt"/,
    );
    await refused(
      remade(file, (all) => {
        all["../../evil.json"] = strToU8("{}");
      }),
      /doesn't expect/,
    );
    const page = Buffer.from("<html><script>alert(1)</script></html>");
    await refused(
      remade(file, (all) => {
        all[`media/${pdf}.pdf`] = new Uint8Array(page);
        const list = JSON.parse(strFromU8(all["media.json"] as Uint8Array));
        for (const item of list) {
          if (item.id === pdf) item.sha256 = createHash("sha256").update(page).digest("hex");
        }
        all["media.json"] = strToU8(JSON.stringify(list));
      }),
      /isn't a kind of picture or file Tend can use/,
    );
    await refused(
      remade(file, (all) => {
        const post = JSON.parse(strFromU8(all[`content/post/${sourdough.id}.json`] as Uint8Array));
        post.data.doc = {
          type: "doc",
          content: [{ type: "section", attrs: { kind: "intro" }, content: [] }],
        };
        all[`content/post/${sourdough.id}.json`] = strToU8(JSON.stringify(post));
      }),
      /has words Tend can't read/,
    );
    const newer = filesIn(file);
    const manifest = JSON.parse(strFromU8(newer["manifest.json"] as Uint8Array));
    newer["manifest.json"] = strToU8(JSON.stringify({ ...manifest, format: 2 }));
    await refused(Buffer.from(zipSync(newer)), /made by a newer Tend/);

    // None of that changed the site.
    expect(contentOf(await download(owner))).toEqual(contentOf(file));
  });
});

describe("settings from a file", () => {
  test("a menu's tags are this site's own, and a theme it doesn't have is Meadow", async () => {
    const from = await makeApp();
    const { owner: there, tag } = await bakery(from);
    const menu = await there.put("/api/admin/menus/main", {
      items: [{ id: "bread", label: "Bread", target: { type: "tag", id: tag.id }, children: [] }],
    });
    expect(menu.status).toBe(200);
    const file = remade(await download(there), (all) => {
      const site = JSON.parse(strFromU8(all["site.json"] as Uint8Array));
      // A theme of someone's own that this site doesn't have.
      site.design = {
        logoId: null,
        iconId: null,
        footerText: "Baked fresh daily",
        social: [],
        customCss: null,
        themeId: "gone-away",
        theme: {},
      };
      all["site.json"] = strToU8(JSON.stringify(site));
    });

    const made = await makeApp();
    const owner = await setUp(made, { starter: "blank" });
    const ours = await (await owner.post("/api/admin/tags", { name: "Bread" })).json();
    const done = await bringIn(made, owner, file, {});
    expect(done.body, JSON.stringify(done.body)).toHaveProperty("plan");
    expect(done.body.plan).toMatchObject({
      added: { tags: 0 },
      settings: ["business", "design", "menus"],
    });
    const menus = await (await owner.get("/api/admin/menus")).json();
    expect(menus.main.items).toEqual([
      expect.objectContaining({ label: "Bread", target: { type: "tag", id: ours.id } }),
    ]);
    const design = await (await owner.get("/api/admin/design")).json();
    expect(design.value).toMatchObject({ themeId: null, footerText: "Baked fresh daily" });
  });
});

describe("from the command line", () => {
  test("tendcms export --zip saves beside the site, and tendcms import brings it into another", async () => {
    const from = await makeApp();
    const { owner, sourdough } = await bakery(from);
    const zip = join(tempDir(), "content.zip");
    const saved = runCli(["export", "--zip", zip], { TEND_DATA_DIR: from.root });
    expect(await exitedWithin(saved, 30_000)).toBe(0);
    expect(saved.output()).toContain(
      "Saved the content of Rise Bakery, 3 posts, 2 pages and 5 photos and files, to",
    );
    expect(existsSync(`${zip}.partial`)).toBe(false);
    expect(contentOf(readFileSync(zip))).toEqual(contentOf(await download(owner)));

    const made = await makeApp();
    const other = await setUp(made, { starter: "blank" });
    const looked = runCli(["import", "--dry-run", zip], { TEND_DATA_DIR: made.root });
    expect(await exitedWithin(looked, 30_000)).toBe(0);
    expect(looked.output()).toContain("From Rise Bakery, saved on");
    expect(looked.output()).toContain(
      "Adds 3 posts, 2 pages, 5 photos and files, 1 tag and 1 redirect.",
    );
    expect(looked.output()).toContain(
      "comes in as a draft, because this site has its own homepage.",
    );
    expect(looked.output()).toContain("Nothing was changed.");
    expect((await other.get(`${ENTRIES}/${sourdough.id}`)).status).toBe(404);

    const brought = runCli(["import", zip], { TEND_DATA_DIR: made.root });
    expect(await exitedWithin(brought, 30_000)).toBe(0);
    expect(brought.output()).toContain("Brought it in.");
    expect((await other.get(`${ENTRIES}/${sourdough.id}`)).status).toBe(200);

    const nothing = runCli(["import", "--dry-run", zip], { TEND_DATA_DIR: made.root });
    expect(await exitedWithin(nothing, 30_000)).toBe(0);
    expect(nothing.output()).toContain("so there's nothing to bring in.");

    const unsaid = runCli(["export"], { TEND_DATA_DIR: made.root });
    expect(await exitedWithin(unsaid)).toBe(1);
    expect(unsaid.output()).toContain("tendcms export --zip");
  });
});
