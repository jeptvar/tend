import { describe, expect, test } from "vitest";
import { makeApp, setUp, signedInAs } from "./auth-helpers.ts";

// The Writer role (PLAN.md §6, v0.3): a Writer can't publish, so they ask for a review, and
// whoever can publish is told: Overview has it, and so does the count beside Posts.

const ENTRIES = "/api/admin/entries";
type Client = Awaited<ReturnType<typeof setUp>>;

function doc(text: string) {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}

/** A draft with words, as it is once the editor has saved it. */
async function draft(client: Client, fields: Record<string, unknown> = {}) {
  const entry = await (await client.post(ENTRIES, { type: "post" })).json();
  const saved = await client.patch(
    `${ENTRIES}/${entry.id}`,
    { title: "Rye, at last", doc: doc("Our first rye loaf."), ...fields },
    { "If-Match": "1" },
  );
  expect(saved.status).toBe(200);
  return saved.json();
}

function ask(client: Client, id: string) {
  return client.post(`${ENTRIES}/${id}/request-review`, {});
}

async function waiting(client: Client): Promise<number> {
  return (await (await client.get("/api/auth/me")).json()).waitingForReview;
}

describe("asking for a review", () => {
  test("a Writer asks, and whoever can publish is told, until it's published", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const { client: writer } = await signedInAs(made, "writer");
    const { client: editor } = await signedInAs(made, "editor");
    const post = await draft(writer);
    expect(await waiting(owner)).toBe(0);

    const asked = await ask(writer, post.id);
    expect(asked.status).toBe(200);
    expect(await asked.json()).toMatchObject({
      status: "draft",
      reviewRequestedAt: made.clock.time,
      // It isn't a change to the words, so whoever has it open carries on saving.
      rev: post.rev,
    });

    // The count beside Posts, for whoever can publish it. A Writer isn't asked.
    expect(await waiting(owner)).toBe(1);
    expect(await waiting(editor)).toBe(1);
    expect(await waiting(writer)).toBe(0);

    // Overview has it, for them and, as their own, for the Writer.
    for (const client of [owner, writer]) {
      const overview = await (await client.get("/api/admin/overview")).json();
      expect(overview.review).toMatchObject({ count: 1, entries: [{ id: post.id }] });
    }
    const listed = await (await owner.get(`${ENTRIES}?type=post&status=review`)).json();
    expect(listed.entries.map((entry: { id: string }) => entry.id)).toEqual([post.id]);
    // Waiting for review, rather than a draft being worked on, as a scheduled post is.
    expect(listed.counts).toMatchObject({ all: 1, drafts: 0, review: 1 });
    const drafts = await (await owner.get(`${ENTRIES}?type=post&status=draft`)).json();
    expect(drafts.entries).toEqual([]);

    // Asking again keeps its place.
    const askedAt = made.clock.time;
    made.clock.time += 60_000;
    expect((await (await ask(writer, post.id)).json()).reviewRequestedAt).toBe(askedAt);

    // Publishing is the answer.
    const published = await editor.post(
      `${ENTRIES}/${post.id}/publish`,
      {},
      { "If-Match": String(post.rev) },
    );
    expect(published.status).toBe(200);
    expect(await published.json()).toMatchObject({ status: "published", reviewRequestedAt: null });
    expect(await waiting(owner)).toBe(0);
  });

  test("the Writer can take it back, and moving it to the Trash or setting a time answers it", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const { client: writer } = await signedInAs(made, "writer");

    const first = await draft(writer);
    await ask(writer, first.id);
    const back = await writer.delete(`${ENTRIES}/${first.id}/request-review`);
    expect(back.status).toBe(200);
    expect(await back.json()).toMatchObject({ reviewRequestedAt: null });
    expect(await waiting(owner)).toBe(0);

    await ask(writer, first.id);
    expect((await owner.post(`${ENTRIES}/${first.id}/trash`, {})).status).toBe(200);
    expect(await waiting(owner)).toBe(0);

    const second = await draft(writer);
    await ask(writer, second.id);
    const at = made.clock.time + 60 * 60 * 1000;
    const scheduled = await owner.post(
      `${ENTRIES}/${second.id}/publish`,
      { at },
      { "If-Match": String(second.rev) },
    );
    expect(await scheduled.json()).toMatchObject({ status: "scheduled", reviewRequestedAt: null });
    expect(await waiting(owner)).toBe(0);
  });

  test("changes to a post that's on the site can be asked about too", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const { client: writer } = await signedInAs(made, "writer");
    const post = await draft(writer);
    const live = await (
      await owner.post(`${ENTRIES}/${post.id}/publish`, {}, { "If-Match": String(post.rev) })
    ).json();

    // On the site as it is: there's nothing to ask about.
    const nothing = await ask(writer, post.id);
    expect(nothing.status).toBe(409);
    expect((await nothing.json()).error.code).toBe("nothing_to_review");

    const changed = await (
      await writer.patch(
        `${ENTRIES}/${post.id}`,
        { doc: doc("Our first rye loaf, with caraway.") },
        { "If-Match": String(live.rev) },
      )
    ).json();
    expect((await ask(writer, post.id)).status).toBe(200);
    // Going back to what's on the site leaves nothing to ask about.
    const discarded = await owner.post(
      `${ENTRIES}/${post.id}/discard-changes`,
      {},
      { "If-Match": String(changed.rev) },
    );
    expect(await discarded.json()).toMatchObject({ dirty: false, reviewRequestedAt: null });
  });

  test("is checked as publishing is, so whoever looks can publish it as it is", async () => {
    const made = await makeApp();
    await setUp(made);
    const { client: writer } = await signedInAs(made, "writer");
    const untitled = await draft(writer, { title: "" });
    const reply = await ask(writer, untitled.id);
    expect(reply.status).toBe(400);
    expect((await reply.json()).error).toMatchObject({
      code: "needs_fixing",
      message: "Give this a title before asking for a review.",
      field: "title",
    });
  });

  test("is a Writer's, about their own posts", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const { client: writer } = await signedInAs(made, "writer");
    const theirs = await draft(owner);
    expect((await ask(writer, theirs.id)).status).toBe(403);
    // Someone who can publish does that instead.
    const own = await draft(owner);
    expect((await ask(owner, own.id)).status).toBe(403);
  });
});
