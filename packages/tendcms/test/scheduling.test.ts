import { afterEach, describe, expect, test, vi } from "vitest";
import { makeApp, setUp, signedInAs } from "./auth-helpers.ts";

// Posts and pages set to go on the site by themselves at a time (PLAN.md §5, v0.3).

const ENTRIES = "/api/admin/entries";
const HOUR = 60 * 60 * 1000;
type Made = Awaited<ReturnType<typeof makeApp>>;
type Client = Awaited<ReturnType<typeof setUp>>;

function doc(text: string) {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}

/** A draft with words, as it is once the editor has saved it. */
async function draft(owner: Client, type: "post" | "page", fields: Record<string, unknown>) {
  const entry = await (await owner.post(ENTRIES, { type })).json();
  const saved = await owner.patch(
    `${ENTRIES}/${entry.id}`,
    { doc: doc("Fresh out of the oven."), editSession: "window-1", editSeq: 1, ...fields },
    { "If-Match": "1" },
  );
  expect(saved.status).toBe(200);
  return saved.json();
}

function schedule(
  client: Client,
  entry: { id: string; rev: number },
  body: Record<string, unknown>,
) {
  return client.post(`${ENTRIES}/${entry.id}/publish`, body, { "If-Match": String(entry.rev) });
}

async function page(made: Made, path: string) {
  const reply = await made.app.request(path);
  return { status: reply.status, html: await reply.text() };
}

describe("publishing later", () => {
  test("a post goes on the site at its time, and not before", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const post = await draft(owner, "post", { title: "Sourdough on Saturdays" });
    const at = made.clock.time + 2 * HOUR;

    const reply = await schedule(owner, post, { at, editSession: "window-1", editSeq: 2 });
    expect(reply.status).toBe(200);
    const scheduled = await reply.json();
    expect(scheduled).toMatchObject({ status: "scheduled", publishAt: at, url: null });

    // Still a draft as far as visitors know, and in the list's Scheduled part.
    expect((await page(made, "/blog/sourdough-on-saturdays")).status).toBe(404);
    const listed = await (await owner.get(`${ENTRIES}?type=post&status=scheduled`)).json();
    expect(listed.entries.map((entry: { id: string }) => entry.id)).toEqual([post.id]);
    expect(listed.counts).toMatchObject({ all: 1, drafts: 0, scheduled: 1, published: 0 });
    const drafts = await (await owner.get(`${ENTRIES}?type=post&status=draft`)).json();
    expect(drafts.entries).toEqual([]);

    made.clock.time = at - 1;
    expect((await page(made, "/blog/sourdough-on-saturdays")).status).toBe(404);

    // The first visitor after its time gets it, whatever the timer is doing.
    made.clock.time = at + 5;
    const shown = await page(made, "/blog/sourdough-on-saturdays");
    expect(shown.status).toBe(200);
    expect(shown.html).toContain("Fresh out of the oven.");

    const now = await (await owner.get(`${ENTRIES}/${post.id}`)).json();
    expect(now).toMatchObject({
      status: "published",
      publishAt: null,
      url: "/blog/sourdough-on-saturdays",
      firstPublishedAt: at + 5,
      // It wasn't a new version of the words, so whoever has it open isn't overtaken.
      rev: scheduled.rev,
      dirty: false,
    });
    const versions = await (await owner.get(`${ENTRIES}/${post.id}/revisions`)).json();
    expect(versions.revisions[0]).toMatchObject({ kind: "publish", authorName: "Tom Baker" });
  });

  test("the window that saved last carries on saving after the post goes on the site", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const post = await draft(owner, "post", { title: "Rye" });
    const at = made.clock.time + HOUR;
    const scheduled = await (
      await schedule(owner, post, { at, editSession: "window-1", editSeq: 2 })
    ).json();
    made.clock.time = at;
    expect((await page(made, "/blog/rye")).status).toBe(200);

    // It had sent everything up to number 2, and knows the version from scheduling.
    const saved = await owner.patch(
      `${ENTRIES}/${post.id}`,
      { doc: doc("Fresh out of the oven, and dark."), editSession: "window-1", editSeq: 3 },
      { "If-Match": String(scheduled.rev) },
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ status: "published", dirty: true });
  });

  test("the blog's page that the site kept shows the post once its time comes", async () => {
    const made = await makeApp({ pageCacheBytes: 1_000_000 });
    const owner = await setUp(made);
    const post = await draft(owner, "post", { title: "Croissants" });
    const at = made.clock.time + HOUR;
    expect((await schedule(owner, post, { at })).status).toBe(200);
    await page(made, "/blog");
    const kept = await made.app.request("/blog");
    expect(kept.headers.get("server-timing")).toContain("hit");
    expect(await kept.text()).not.toContain("Croissants");

    made.clock.time = at;
    expect((await page(made, "/blog")).html).toContain("Croissants");
  });

  test("a time that's just gone by while the request was on its way publishes it now", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const post = await draft(owner, "post", { title: "Bagels" });
    const reply = await schedule(owner, post, { at: made.clock.time - 2_000 });
    expect(reply.status).toBe(200);
    expect(await reply.json()).toMatchObject({ status: "published", publishAt: null });
  });

  test.each([
    ["an hour ago", -HOUR, "That time has passed."],
    ["in eleven years", 11 * 365 * 24 * HOUR, "Choose a time in the next 10 years."],
  ])("a time %s is refused", async (_when, offset, message) => {
    const made = await makeApp();
    const owner = await setUp(made);
    const post = await draft(owner, "post", { title: "Scones" });
    const reply = await schedule(owner, post, { at: made.clock.time + offset });
    expect(reply.status).toBe(400);
    expect(await reply.json()).toMatchObject({
      error: { code: "needs_fixing", message, field: "at" },
    });
    expect((await (await owner.get(`${ENTRIES}/${post.id}`)).json()).status).toBe("draft");
  });

  test.each([["tomorrow"], [12.5], [null]])(
    "a time like %j is refused, never taken as now",
    async (at) => {
      const made = await makeApp();
      const owner = await setUp(made);
      const post = await draft(owner, "post", { title: "Muffins" });
      const reply = await schedule(owner, post, { at });
      expect(reply.status).toBe(400);
      expect(await reply.json()).toMatchObject({ error: { code: "needs_fixing", field: "at" } });
      expect((await page(made, "/blog/muffins")).status).toBe(404);
    },
  );

  test("what would stop it publishing stops it being scheduled, so it shows now", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const at = made.clock.time + HOUR;
    const untitled = await draft(owner, "post", { title: "" });
    const noTitle = await schedule(owner, untitled, { at });
    expect(noTitle.status).toBe(400);
    expect(await noTitle.json()).toMatchObject({ error: { field: "title" } });

    const menu = await draft(owner, "page", { title: "Menu", slug: "menu" });
    expect((await schedule(owner, menu, {})).status).toBe(200);
    const another = await draft(owner, "page", { title: "Our menu", slug: "menu" });
    const taken = await schedule(owner, another, { at });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ error: { code: "address_taken" } });
  });

  test("something on the site already can't wait for a time", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const post = await draft(owner, "post", { title: "Pretzels" });
    const live = await (await schedule(owner, post, {})).json();
    expect(live.status).toBe("published");
    const reply = await schedule(owner, live, { at: made.clock.time + HOUR });
    expect(reply.status).toBe(409);
    expect(await reply.json()).toMatchObject({ error: { code: "on_site_now" } });
  });

  test("a Writer can't set a time, as they can't publish", async () => {
    const made = await makeApp();
    await setUp(made);
    const { client: writer } = await signedInAs(made, "writer");
    const post = await draft(writer, "post", { title: "My first loaf" });
    const reply = await schedule(writer, post, { at: made.clock.time + HOUR });
    expect(reply.status).toBe(403);
  });
});

describe("changing your mind", () => {
  test("Keep it a draft takes the time away, says what it was, and asking twice is fine", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const post = await draft(owner, "post", { title: "Focaccia" });
    const at = made.clock.time + HOUR;
    const scheduled = await (await schedule(owner, post, { at })).json();

    const reply = await owner.post(
      `${ENTRIES}/${post.id}/unschedule`,
      {},
      {
        "If-Match": String(scheduled.rev),
      },
    );
    expect(reply.status).toBe(200);
    const kept = await reply.json();
    expect(kept).toMatchObject({ status: "draft", publishAt: null, wasAt: at });
    const again = await owner.post(
      `${ENTRIES}/${post.id}/unschedule`,
      {},
      {
        "If-Match": String(scheduled.rev),
      },
    );
    expect(await again.json()).toMatchObject({ status: "draft", rev: kept.rev, wasAt: null });

    made.clock.time = at + HOUR;
    expect((await page(made, "/blog/focaccia")).status).toBe(404);
    // Undo sets the same time again, while it's still to come.
    made.clock.time = at - HOUR;
    const undone = await schedule(owner, kept, { at });
    expect(await undone.json()).toMatchObject({ status: "scheduled", publishAt: at });
  });

  test("publishing now instead leaves nothing waiting", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const post = await draft(owner, "post", { title: "Brioche" });
    const at = made.clock.time + HOUR;
    const scheduled = await (await schedule(owner, post, { at })).json();
    const now = await (await schedule(owner, scheduled, {})).json();
    expect(now).toMatchObject({ status: "published", publishAt: null });
    const counts = (await (await owner.get(`${ENTRIES}?type=post`)).json()).counts;
    expect(counts).toMatchObject({ scheduled: 0, published: 1 });
  });

  test("the Trash takes the time away, and it comes back from there as a draft", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const post = await draft(owner, "post", { title: "Challah" });
    const at = made.clock.time + HOUR;
    await schedule(owner, post, { at });
    expect((await owner.post(`${ENTRIES}/${post.id}/trash`)).status).toBe(200);
    expect((await owner.post(`${ENTRIES}/${post.id}/restore`)).status).toBe(200);
    const back = await (await owner.get(`${ENTRIES}/${post.id}`)).json();
    expect(back).toMatchObject({ status: "draft", publishAt: null });
    made.clock.time = at;
    expect((await page(made, "/blog/challah")).status).toBe(404);
  });
});

describe("when it can't go on at its time", () => {
  test("it's a draft again, and keeps the time, until someone does something about it", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const at = made.clock.time + HOUR;
    const opening = await draft(owner, "page", { title: "Opening day", slug: "opening" });
    const scheduled = await (await schedule(owner, opening, { at })).json();

    // Meanwhile, another page goes on the site at that address.
    const other = await draft(owner, "page", { title: "We are open", slug: "opening" });
    expect((await schedule(owner, other, {})).status).toBe(200);

    made.clock.time = at;
    expect((await page(made, "/opening")).html).toContain("We are open");
    const missed = await (await owner.get(`${ENTRIES}/${opening.id}`)).json();
    expect(missed).toMatchObject({
      status: "draft",
      publishAt: at,
      url: null,
      rev: scheduled.rev,
      address: { problem: { message: "Another page already uses the address /opening." } },
    });
    const pages = await (await owner.get(`${ENTRIES}?type=page&status=scheduled`)).json();
    expect(pages.entries).toEqual([]);

    // Keep it a draft puts the note away.
    const kept = await owner.post(
      `${ENTRIES}/${opening.id}/unschedule`,
      {},
      {
        "If-Match": String(missed.rev),
      },
    );
    expect(await kept.json()).toMatchObject({ status: "draft", publishAt: null, wasAt: null });
  });

  test("one that can't be drawn doesn't hold back the next, and isn't tried with every request", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const broken = await draft(owner, "post", { title: "Broken" });
    const fine = await draft(owner, "post", { title: "Fine" });
    const at = made.clock.time + HOUR;
    await schedule(owner, broken, { at });
    await schedule(owner, fine, { at: at + 1 });
    // A document no version of Tend would write.
    made.db
      .prepare("UPDATE entries SET data = json_set(data, '$.doc.content', 5) WHERE id = ?")
      .run(broken.id);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      made.clock.time = at + 2;
      expect((await page(made, "/blog/fine")).status).toBe(200);
      const missed = await (await owner.get(`${ENTRIES}/${broken.id}`)).json();
      expect(missed).toMatchObject({ status: "draft", publishAt: at, url: null });
      expect(warned).toHaveBeenCalledTimes(1);
      await page(made, "/blog");
      expect(warned).toHaveBeenCalledTimes(1);
    } finally {
      warned.mockRestore();
    }
  });

  test("whoever set the time can leave, and it still goes on", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const editor = await signedInAs(made, "editor");
    const post = await draft(owner, "post", { title: "Baguettes" });
    const at = made.clock.time + HOUR;
    expect((await schedule(editor.client, post, { at })).status).toBe(200);
    made.db.prepare("DELETE FROM users WHERE id = ?").run(editor.id);
    made.clock.time = at;
    expect((await page(made, "/blog/baguettes")).status).toBe(200);
  });
});

describe("what's scheduled, in order", () => {
  test("the soonest comes first, each goes on at its own time, and Overview has them", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const later = await draft(owner, "post", { title: "Later" });
    const sooner = await draft(owner, "post", { title: "Sooner" });
    await schedule(owner, later, { at: made.clock.time + 3 * HOUR });
    await schedule(owner, sooner, { at: made.clock.time + HOUR });

    const listed = await (await owner.get(`${ENTRIES}?type=post&status=scheduled`)).json();
    expect(listed.entries.map((entry: { title: string }) => entry.title)).toEqual([
      "Sooner",
      "Later",
    ]);
    const overview = await (await owner.get("/api/admin/overview")).json();
    expect(overview.scheduled.count).toBe(2);
    expect(overview.scheduled.entries[0]).toMatchObject({ title: "Sooner" });

    made.clock.time += 2 * HOUR;
    expect((await page(made, "/blog/sooner")).status).toBe(200);
    expect((await page(made, "/blog/later")).status).toBe(404);
    made.clock.time += 2 * HOUR;
    expect((await page(made, "/blog/later")).status).toBe(200);
  });

  test("the admin knows the site's time zone, which the times are on", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const me = await (await owner.get("/api/auth/me")).json();
    expect(me.site.timezone).toBe("Asia/Manila");
  });
});

describe("the timer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("puts it on the site at its time with nobody asking for anything", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const made = await makeApp({ scheduleTimer: true });
    const owner = await setUp(made);
    const post = await draft(owner, "post", { title: "Pain au chocolat" });
    const at = made.clock.time + 30_000;
    expect((await schedule(owner, post, { at })).status).toBe(200);
    const status = () =>
      made.db.prepare("SELECT status FROM entries WHERE id = ?").pluck().get(post.id);

    made.clock.time = at - 1_000;
    vi.advanceTimersByTime(29_000);
    expect(status()).toBe("scheduled");
    made.clock.time = at;
    vi.advanceTimersByTime(1_000);
    expect(status()).toBe("published");
  });
});
