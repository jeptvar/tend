import { describe, expect, test } from "vitest";
import { makeApp, setUp } from "./auth-helpers.ts";

// Private preview links (PLAN.md v0.3): whoever has one sees a post or page as it is, before
// it's on the site, for a week, without signing in, until it's taken back.

const ENTRIES = "/api/admin/entries";
const DAY = 24 * 60 * 60 * 1000;
type Made = Awaited<ReturnType<typeof makeApp>>;
type Client = Awaited<ReturnType<typeof setUp>>;

function doc(text: string) {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}

async function draft(client: Client, words: string) {
  const entry = await (await client.post(ENTRIES, { type: "post" })).json();
  const saved = await client.patch(
    `${ENTRIES}/${entry.id}`,
    { title: "Rye, at last", doc: doc(words) },
    { "If-Match": "1" },
  );
  expect(saved.status).toBe(200);
  return saved.json();
}

async function share(client: Client, id: string): Promise<{ id: string; token: string }> {
  const reply = await client.post(`${ENTRIES}/${id}/preview-links`, {});
  expect(reply.status).toBe(201);
  const { link, token } = await reply.json();
  return { id: link.id, token };
}

/** The page, as a visitor who isn't signed in gets it. */
async function open(made: Made, token: string) {
  const reply = await made.app.request(`/p/${token}`);
  return { status: reply.status, headers: reply.headers, html: await reply.text() };
}

describe("a preview link", () => {
  test("shows the post as it is, to anyone with it, without being kept or listed", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const post = await draft(owner, "Our first rye loaf.");
    const { id, token } = await share(owner, post.id);

    const shown = await open(made, token);
    expect(shown.status).toBe(200);
    expect(shown.html).toContain("Our first rye loaf.");
    expect(shown.html).toContain("A preview: this isn't on the site yet.");
    expect(shown.html).toContain('content="noindex');
    expect(shown.headers.get("cache-control")).toBe("no-store");
    expect(shown.headers.get("x-robots-tag")).toBe("noindex");
    // Visitors still can't find it on the site.
    expect((await made.app.request("/blog/rye-at-last")).status).toBe(404);

    // What's saved since shows too: it's the post as it is, not as it was.
    await owner.patch(
      `${ENTRIES}/${post.id}`,
      { doc: doc("Our first rye loaf, with caraway.") },
      { "If-Match": String(post.rev) },
    );
    expect((await open(made, token)).html).toContain("with caraway");

    // The list says who made it and until when, and never the link itself.
    const listed = await (await owner.get(`${ENTRIES}/${post.id}/preview-links`)).json();
    expect(listed.links).toEqual([
      { id, createdAt: made.clock.time, expiresAt: made.clock.time + 7 * DAY, madeBy: "Tom Baker" },
    ]);
    expect(JSON.stringify(listed)).not.toContain(token);
  });

  test("stops working when it's taken back, after a week, or when the post is in the Trash", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const post = await draft(owner, "Our first rye loaf.");

    const first = await share(owner, post.id);
    expect((await owner.delete(`/api/admin/preview-links/${first.id}`)).status).toBe(204);
    expect((await open(made, first.token)).status).toBe(404);
    expect((await (await owner.get(`${ENTRIES}/${post.id}/preview-links`)).json()).links).toEqual(
      [],
    );

    const second = await share(owner, post.id);
    made.clock.time += 7 * DAY - 1;
    expect((await open(made, second.token)).status).toBe(200);
    made.clock.time += 1;
    expect((await open(made, second.token)).status).toBe(404);

    const third = await share(owner, post.id);
    await owner.post(`${ENTRIES}/${post.id}/trash`, {});
    expect((await open(made, third.token)).status).toBe(404);
    // Deleted for good, it takes its links with it.
    expect((await owner.delete(`${ENTRIES}/${post.id}`)).status).toBe(204);
    const left = made.db
      .prepare("SELECT count(*) AS count FROM tokens WHERE kind = 'preview'")
      .get() as { count: number };
    expect(left.count).toBe(0);
    expect((await open(made, "made-up")).status).toBe(404);
  });

  test("works however hidden the site is, and says when it shows changes", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const post = await draft(owner, "Our first rye loaf.");
    const live = await (
      await owner.post(`${ENTRIES}/${post.id}/publish`, {}, { "If-Match": String(post.rev) })
    ).json();
    const { token } = await share(owner, post.id);
    expect((await open(made, token)).html).toContain("A preview: this is on the site as it is.");
    await owner.patch(
      `${ENTRIES}/${post.id}`,
      { doc: doc("Our first rye loaf, with caraway.") },
      { "If-Match": String(live.rev) },
    );

    for (const mode of ["private", "coming_soon"]) {
      expect((await owner.put("/api/admin/settings/visibility", { mode })).status).toBe(200);
      const shown = await open(made, token);
      expect(shown.status, mode).toBe(200);
      expect(shown.html).toContain("with caraway");
      expect(shown.html).toContain("A preview: these changes aren't on the site yet.");
      // The rest of the site is still hidden.
      expect((await made.app.request("/blog/rye-at-last")).status, mode).not.toBe(200);
    }
  });

  test("can't be made for something in the Trash", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const post = await draft(owner, "Our first rye loaf.");
    await owner.post(`${ENTRIES}/${post.id}/trash`, {});
    const reply = await owner.post(`${ENTRIES}/${post.id}/preview-links`, {});
    expect(reply.status).toBe(409);
    expect((await reply.json()).error.code).toBe("in_trash");
  });
});
