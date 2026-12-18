import { describe, expect, test } from "vitest";
import { resetPasswordAndSignOutEverywhere } from "../src/db/repo/users.ts";
import { browser, makeApp, setUp, signedInAs } from "./auth-helpers.ts";
import { SoftAuthenticator } from "./soft-authenticator.ts";

// Passkeys (PLAN.md §12, v0.3): added from Account once the password has been typed, and
// signing in by themselves, only at the address each was made at.

const MINUTE = 60_000;
const ORIGIN = "http://localhost:3000";
const HERE = { Origin: ORIGIN, Host: "localhost:3000" };
type Client = ReturnType<typeof browser>;
type Made = Awaited<ReturnType<typeof makeApp>>;

async function addPasskey(client: Client, device: SoftAuthenticator, at = HERE) {
  const asked = await client.post("/api/auth/passkeys/options", {}, at);
  expect(asked.status).toBe(200);
  const response = device.create(await asked.json(), at.Origin);
  return client.post("/api/auth/passkeys", { response }, at);
}

async function signInWith(
  made: Made,
  device: SoftAuthenticator,
  options: {
    at?: typeof HERE;
    client?: Client;
    choices?: Parameters<SoftAuthenticator["get"]>[2];
  } = {},
) {
  const at = options.at ?? HERE;
  const client = options.client ?? browser(made.app);
  const asked = await client.post("/api/auth/passkey/options", {}, at);
  expect(asked.status).toBe(200);
  const response = device.get(await asked.json(), at.Origin, options.choices);
  const reply = await client.post("/api/auth/passkey/login", { response }, at);
  return { client, reply, response };
}

describe("passkeys", () => {
  test("one is added after the password, and signs in by itself, as typing it would", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const device = new SoftAuthenticator();
    const added = await addPasskey(owner, device);
    expect(added.status).toBe(201);
    const { passkeys } = await added.json();
    expect(passkeys).toEqual([
      expect.objectContaining({ synced: false, lastUsedAt: null, address: "localhost" }),
    ]);

    const { client, reply } = await signInWith(made, device);
    expect(reply.status).toBe(200);
    expect(await reply.json()).toMatchObject({ user: { email: "tom@example.com", role: "admin" } });
    expect((await client.get("/api/auth/me")).status).toBe(200);
    // As good as the password, for what asks for it again.
    expect(await (await client.get("/api/auth/confirm")).json()).toEqual({ recent: true });
    const listed = await (await client.get("/api/auth/passkeys", HERE)).json();
    expect(listed.passkeys[0].lastUsedAt).toBe(made.clock.time);
  });

  test("adding one asks for the password again, taking one away doesn't, and Undo puts it back", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const device = new SoftAuthenticator();
    expect((await addPasskey(owner, device)).status).toBe(201);
    made.clock.time += 10 * MINUTE + 1;
    const asked = await owner.post("/api/auth/passkeys/options", {}, HERE);
    expect(asked.status).toBe(403);
    expect((await asked.json()).error.code).toBe("password_again");

    const { passkeys } = await (await owner.get("/api/auth/passkeys", HERE)).json();
    const removed = await owner.delete(`/api/auth/passkeys/${passkeys[0].id}`, HERE);
    expect(removed.status).toBe(200);
    const { undoId } = await removed.json();
    const gone = await signInWith(made, device);
    expect(gone.reply.status).toBe(401);
    expect((await gone.reply.json()).error.code).toBe("passkey_unknown");

    expect((await owner.post("/api/auth/passkeys/undo", { undoId }, HERE)).status).toBe(204);
    expect((await signInWith(made, device)).reply.status).toBe(200);
    expect((await owner.post("/api/auth/passkeys/undo", { undoId }, HERE)).status).toBe(409);
  });

  test("one works only at the address it was made at, which needs https and a name", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const device = new SoftAuthenticator();
    expect((await addPasskey(owner, device)).status).toBe(201);
    const SITE = { Origin: "https://rise.example", Host: "rise.example" };

    // Even signing for the other address, as a page there would have to, it isn't this one's.
    for (const rpId of [undefined, "rise.example"]) {
      const { reply } = await signInWith(made, device, { at: SITE, choices: { rpId } });
      expect(reply.status).toBe(401);
      expect((await reply.json()).error.code).toBe("passkey_unknown");
    }
    const listed = await (await owner.get("/api/auth/passkeys", SITE)).json();
    expect(listed.passkeys[0].address).toBe("localhost");

    for (const [at, message] of [
      [{ Origin: "http://127.0.0.1:3000", Host: "127.0.0.1:3000" }, /made of numbers/],
      [{ Origin: "http://rise.example", Host: "rise.example" }, /https/],
    ] as const) {
      const asked = await owner.post("/api/auth/passkeys/options", {}, at);
      expect(asked.status).toBe(400);
      expect((await asked.json()).error).toMatchObject({
        code: "passkey_address",
        message: expect.stringMatching(message),
      });
    }
  });

  test("an answer counts once, and a copied device is caught by its count", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const device = new SoftAuthenticator();
    expect((await addPasskey(owner, device)).status).toBe(201);
    const first = await signInWith(made, device);
    expect(first.reply.status).toBe(200);
    const again = await first.client.post(
      "/api/auth/passkey/login",
      { response: first.response },
      HERE,
    );
    expect(again.status).toBe(401);
    expect((await again.json()).error.code).toBe("passkey_failed");

    const copied = await signInWith(made, device, { choices: { counter: 1 } });
    expect(copied.reply.status).toBe(401);
    expect((await copied.reply.json()).error.code).toBe("passkey_failed");
  });

  test("a synced one, whose count stays at 0, signs in every time", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const device = new SoftAuthenticator();
    const asked = await owner.post("/api/auth/passkeys/options", {}, HERE);
    const response = device.create(await asked.json(), ORIGIN, { synced: true });
    const added = await owner.post("/api/auth/passkeys", { response }, HERE);
    expect((await added.json()).passkeys[0].synced).toBe(true);
    for (let time = 0; time < 3; time++) {
      expect((await signInWith(made, device)).reply.status).toBe(200);
    }
  });

  test("whoever can't sign in can't with a passkey, and each person has only their own", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const { client: editor, id: editorId } = await signedInAs(made, "editor");
    const device = new SoftAuthenticator();
    expect((await addPasskey(editor, device)).status).toBe(201);
    const { passkeys } = await (await editor.get("/api/auth/passkeys", HERE)).json();
    expect((await (await owner.get("/api/auth/passkeys", HERE)).json()).passkeys).toEqual([]);
    expect((await owner.delete(`/api/auth/passkeys/${passkeys[0].id}`, HERE)).status).toBe(404);

    made.db.prepare("UPDATE users SET disabled_at = ? WHERE id = ?").run(made.clock.time, editorId);
    const disabled = await signInWith(made, device);
    expect(disabled.reply.status).toBe(401);
    expect((await disabled.reply.json()).error.code).toBe("passkey_failed");

    made.db.prepare("DELETE FROM users WHERE id = ?").run(editorId);
    const removed = await signInWith(made, device);
    expect((await removed.reply.json()).error.code).toBe("passkey_unknown");
  });

  test("a device asked not to make a second one for the same account here doesn't", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const device = new SoftAuthenticator();
    expect((await addPasskey(owner, device)).status).toBe(201);
    const asked = await (await owner.post("/api/auth/passkeys/options", {}, HERE)).json();
    expect(asked.excludeCredentials).toHaveLength(1);
    expect(() => device.create(asked, ORIGIN)).toThrow(/InvalidStateError/);
  });

  test("a reset, from a link or the command line, takes someone's passkeys away", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const editor = await signedInAs(made, "editor");
    const device = new SoftAuthenticator();
    expect((await addPasskey(editor.client, device)).status).toBe(201);
    const link = await owner.post(`/api/admin/people/${editor.id}/reset-link`);
    const { token } = await link.json();
    const reset = await browser(made.app).post("/api/auth/reset", {
      token,
      password: "harbor-violet-pencil-meadow-sky",
    });
    expect(reset.status).toBe(200);
    const after = await signInWith(made, device);
    expect((await after.reply.json()).error.code).toBe("passkey_unknown");

    const ownersDevice = new SoftAuthenticator();
    expect((await addPasskey(owner, ownersDevice)).status).toBe(201);
    const { id } = await (await owner.get("/api/auth/me")).json().then((me) => me.user);
    await resetPasswordAndSignOutEverywhere(made.orm, id, "a hash", made.clock.time);
    const owners = await signInWith(made, ownersDevice);
    expect((await owners.reply.json()).error.code).toBe("passkey_unknown");
  });

  test("asking to sign in is limited from each address", async () => {
    const made = await makeApp();
    await setUp(made);
    const stranger = browser(made.app);
    for (let time = 0; time < 20; time++) {
      expect((await stranger.post("/api/auth/passkey/options", {}, HERE)).status).toBe(200);
    }
    expect((await stranger.post("/api/auth/passkey/options", {}, HERE)).status).toBe(429);
  });
});
