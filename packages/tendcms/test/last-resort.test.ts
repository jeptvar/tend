import { describe, expect, test } from "vitest";
import { LastResort, newLastResortCode } from "../src/auth/last-resort.ts";
import { loadConfig } from "../src/config.ts";
import { browser, makeApp, OWNER_EMAIL, setUp, signedInAs } from "./auth-helpers.ts";

// The last resort for an Owner who's locked out with nothing left (PLAN.md J7): TEND_RECOVERY
// makes Tend print a code as it starts, which gets the Owner, and only the Owner, back in once.

const CODE = "ABCDE-FGHJK-MNPQR";
const NEW_PASSWORD = "harbor-violet-pencil-meadow-sky";

describe("the code", () => {
  test("is 15 characters that survive being read aloud, and new each time", () => {
    const code = newLastResortCode();
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(newLastResortCode()).not.toBe(code);
  });

  test("works once, forgiving the usual retyping slips", () => {
    const resort = new LastResort("ABCDE-FGH1K-MNP0R");
    expect(resort.take("ABCDE-FGH1K-MNP0X")).toBe(false);
    expect(resort.take("abcde fghik mnpor")).toBe(true);
    expect(resort.take("ABCDE-FGH1K-MNP0R")).toBe(false);
  });
});

describe("TEND_RECOVERY", () => {
  test.each([
    [undefined, false],
    ["", false],
    ["0", false],
    ["1", true],
    ["yes", true],
  ])("set to %j is %s", (value, on) => {
    const env = value === undefined ? {} : { TEND_RECOVERY: value };
    expect(loadConfig(env).recovery).toBe(on);
  });
});

describe("getting back in with it", () => {
  async function recover(made: Awaited<ReturnType<typeof makeApp>>, email: string, code: string) {
    return browser(made.app).post("/api/auth/recover", { email, code });
  }

  test("leads the Owner to a new password, and works only once", async () => {
    const made = await makeApp({ lastResortCode: CODE, recoverySet: true });
    await setUp(made);
    const first = await recover(made, OWNER_EMAIL, "abcde fghjk mnpqr");
    expect(first.status).toBe(200);
    const { token } = await first.json();

    const visitor = browser(made.app);
    const chosen = await visitor.post("/api/auth/reset", { token, password: NEW_PASSWORD });
    expect(chosen.status).toBe(200);
    const signIn = await browser(made.app).post("/api/auth/login", {
      email: OWNER_EMAIL,
      password: NEW_PASSWORD,
    });
    expect(signIn.status).toBe(200);

    const again = await recover(made, OWNER_EMAIL, CODE);
    expect(again.status).toBe(401);
    expect(await again.json()).toMatchObject({ error: { code: "recovery_failed" } });
  });

  test("is for the Owner alone: anyone else's email doesn't use it up", async () => {
    const made = await makeApp({ lastResortCode: CODE, recoverySet: true });
    await setUp(made);
    await signedInAs(made, "admin");
    const other = await recover(made, "admin@example.com", CODE);
    expect(other.status).toBe(401);
    expect(await other.json()).toMatchObject({ error: { code: "recovery_failed" } });
    expect((await recover(made, OWNER_EMAIL, CODE)).status).toBe(200);
  });

  test("isn't a code at all without TEND_RECOVERY", async () => {
    const made = await makeApp();
    await setUp(made);
    expect((await recover(made, OWNER_EMAIL, CODE)).status).toBe(401);
  });
});

describe("while it's set", () => {
  test("Admins are told, on every screen and in Help, and others aren't", async () => {
    const made = await makeApp({ recoverySet: true });
    const owner = await setUp(made);
    const editor = await signedInAs(made, "editor");
    expect((await (await owner.get("/api/auth/me")).json()).recoverySet).toBe(true);
    expect((await (await editor.client.get("/api/auth/me")).json()).recoverySet).toBe(false);
    const { findings } = await (await owner.get("/api/admin/health")).json();
    expect(findings).toContainEqual(
      expect.objectContaining({
        kind: "FIX",
        text: expect.stringContaining("TEND_RECOVERY is set"),
      }),
    );
  });

  test("nothing is said once it isn't", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    expect((await (await owner.get("/api/auth/me")).json()).recoverySet).toBe(false);
    const { findings } = await (await owner.get("/api/admin/health")).json();
    expect(JSON.stringify(findings)).not.toContain("TEND_RECOVERY");
  });
});
