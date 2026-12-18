import { describe, expect, test } from "vitest";
import { deviceOf, publicSessionId } from "../src/auth/devices.ts";
import { browser, GOOD_PASSWORD, makeApp, OWNER_EMAIL, setUp, signedInAs } from "./auth-helpers.ts";

// Where someone is signed in (PLAN.md §12, Your sessions), and signing out of one device.

const SESSIONS = "/api/auth/sessions";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

describe("where you're signed in", () => {
  test("lists this device first, and another can be signed out from here", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    made.clock.time += 60_000;
    const phone = browser(made.app);
    const signedIn = await phone.post(
      "/api/auth/login",
      { email: OWNER_EMAIL, password: GOOD_PASSWORD },
      { "User-Agent": IPHONE },
    );
    expect(signedIn.status).toBe(200);

    const { sessions } = await (await owner.get(SESSIONS)).json();
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatchObject({ current: true, browser: null, system: null });
    expect(sessions[1]).toMatchObject({
      current: false,
      browser: "Safari",
      system: "iPhone",
      signedInAt: made.clock.time,
    });
    // Nothing that could be turned into a way in.
    expect(JSON.stringify(sessions)).not.toMatch(/[0-9a-f]{64}/);

    const out = await owner.delete(`${SESSIONS}/${sessions[1].id}`);
    expect(out.status).toBe(204);
    expect((await phone.get("/api/auth/me")).status).toBe(401);
    expect((await owner.get("/api/auth/me")).status).toBe(200);
    const again = await owner.delete(`${SESSIONS}/${sessions[1].id}`);
    expect(again.status).toBe(404);
    expect(await again.json()).toMatchObject({ error: { code: "not_found" } });
  });

  test("someone else's devices can't be found, or signed out, from your account", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const editor = await signedInAs(made, "editor");
    const theirs = (await (await editor.client.get(SESSIONS)).json()).sessions;
    expect(theirs).toHaveLength(1);
    expect((await owner.get(SESSIONS)).status).toBe(200);
    expect((await (await owner.get(SESSIONS)).json()).sessions).toHaveLength(1);
    expect((await owner.delete(`${SESSIONS}/${theirs[0].id}`)).status).toBe(404);
    expect((await editor.client.get("/api/auth/me")).status).toBe(200);
  });

  test("needs someone signed in", async () => {
    const made = await makeApp();
    await setUp(made);
    const stranger = browser(made.app);
    expect((await stranger.get(SESSIONS)).status).toBe(401);
    expect((await stranger.delete(`${SESSIONS}/anything`)).status).toBe(401);
  });
});

describe("a device's name", () => {
  test.each([
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Chrome",
      "Windows",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
      "Edge",
      "Windows",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0",
      "Firefox",
      "Mac",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
      "Safari",
      "Mac",
    ],
    [IPHONE, "Safari", "iPhone"],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
      "Chrome",
      "iPhone",
    ],
    [
      "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15",
      "Firefox",
      "iPad",
    ],
    [
      "Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36",
      "Samsung Internet",
      "Android",
    ],
    [
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      "Chrome",
      "Android",
    ],
    [
      "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Chrome",
      "ChromeOS",
    ],
    [
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/115.0.0.0",
      "Opera",
      "Linux",
    ],
    ["curl/8.9.1", null, null],
  ])("is what %s says it is", (userAgent, name, system) => {
    expect(deviceOf(userAgent)).toEqual({ browser: name, system });
  });

  test("is nothing much when a browser says nothing", () => {
    expect(deviceOf(null)).toEqual({ browser: null, system: null });
  });
});

test("a session's own ID stays on the server: the one shown is made from it with the key", () => {
  const key = Buffer.alloc(32, 7);
  const stored = "a".repeat(64);
  const shown = publicSessionId(key, stored);
  expect(shown).toMatch(/^[\w-]{22}$/);
  expect(shown).toBe(publicSessionId(key, stored));
  expect(publicSessionId(Buffer.alloc(32, 8), stored)).not.toBe(shown);
});
