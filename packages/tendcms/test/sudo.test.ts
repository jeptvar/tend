import { describe, expect, test } from "vitest";
import { createAdminRoutes } from "../src/api/admin/index.ts";
import { browser, GOOD_PASSWORD, makeApp, OWNER_EMAIL, setUp, signedInAs } from "./auth-helpers.ts";

// Sudo mode (PLAN.md §12): what could let someone else in, or take the site's secrets away,
// asks for the password again unless it was typed on this device in the last 10 minutes.

const MINUTE = 60_000;
const PEOPLE = "/api/admin/people";

/** What asks for the password again. Anything added to it, or taken off, shows here. */
const ASKS_AGAIN = [
  "POST /people/invites",
  "PATCH /people/:pid",
  "POST /people/:pid/reset-link",
  "DELETE /people/:pid",
  "GET /backups/download",
  "GET /backups/:bid/download",
  "GET /exports/download",
  "POST /imports",
];

test("only these ask for the password again", () => {
  const { policies } = createAdminRoutes({
    orm: undefined as never,
    store: undefined as never,
    address: undefined as never,
    themes: undefined as never,
    onSiteChanged: () => {},
  });
  const asking = policies.filter((policy) => policy.recentPassword);
  expect(asking.map(({ method, path }) => `${method} ${path}`).sort()).toEqual(
    [...ASKS_AGAIN].sort(),
  );
});

describe("the password again", () => {
  test("isn't asked for just after signing in, and is 10 minutes later", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const invite = () =>
      owner.post(`${PEOPLE}/invites`, { email: "sam@example.com", role: "editor" });
    expect((await invite()).status).toBe(201);

    made.clock.time += 10 * MINUTE + 1;
    const refused = await invite();
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      error: { code: "password_again", message: "Type your password to carry on." },
    });
    expect(await (await owner.get("/api/auth/confirm")).json()).toEqual({ recent: false });

    const wrong = await owner.post("/api/auth/confirm", { password: "not my password at all" });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({
      error: { code: "password_wrong", field: "password" },
    });
    expect((await invite()).status).toBe(403);

    expect((await owner.post("/api/auth/confirm", { password: GOOD_PASSWORD })).status).toBe(204);
    expect(await (await owner.get("/api/auth/confirm")).json()).toEqual({ recent: true });
    expect((await invite()).status).toBe(201);
    made.clock.time += 9 * MINUTE;
    expect((await invite()).status).toBe(201);
  });

  test("typed for something else counts, like a new email", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    made.clock.time += 30 * MINUTE;
    const changed = await owner.post("/api/auth/me/email", {
      email: "tom.baker@example.com",
      password: GOOD_PASSWORD,
    });
    expect(changed.status).toBe(200);
    expect(await (await owner.get("/api/auth/confirm")).json()).toEqual({ recent: true });
  });

  test("holds on the device it was typed on, not on others signed in as the same person", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    made.clock.time += 20 * MINUTE;
    const laptop = browser(made.app);
    expect(
      (await laptop.post("/api/auth/login", { email: OWNER_EMAIL, password: GOOD_PASSWORD }))
        .status,
    ).toBe(200);
    // Just signed in there, so the laptop can; the first device hasn't typed it for a while.
    expect(await (await laptop.get("/api/auth/confirm")).json()).toEqual({ recent: true });
    expect(await (await owner.get("/api/auth/confirm")).json()).toEqual({ recent: false });
    expect((await owner.get("/api/admin/backups/download")).status).toBe(403);
  });

  test("is asked only of someone who could do it at all", async () => {
    const made = await makeApp();
    await setUp(made);
    const editor = await signedInAs(made, "editor");
    made.clock.time += 30 * MINUTE;
    const refused = await editor.client.post(`${PEOPLE}/invites`, {
      email: "sam@example.com",
      role: "editor",
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: { code: "not_allowed" } });
  });

  test("isn't asked for to look, or to take an invite back", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const { invite } = await (
      await owner.post(`${PEOPLE}/invites`, { email: "sam@example.com", role: "editor" })
    ).json();
    made.clock.time += 30 * MINUTE;
    expect((await owner.get(PEOPLE)).status).toBe(200);
    expect((await owner.get("/api/admin/backups")).status).toBe(200);
    expect((await owner.delete(`${PEOPLE}/invites/${invite.id}`)).status).toBe(204);
  });

  test("needs someone signed in to be typed at all", async () => {
    const made = await makeApp();
    await setUp(made);
    const stranger = browser(made.app);
    expect((await stranger.post("/api/auth/confirm", { password: GOOD_PASSWORD })).status).toBe(
      401,
    );
    expect((await stranger.get("/api/auth/confirm")).status).toBe(401);
  });
});
