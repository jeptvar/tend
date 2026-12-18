import { eq } from "drizzle-orm";
import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { settings, settingsHistory } from "../src/db/schema.ts";
import { PASS_LASTS_MS } from "../src/site/site-password.ts";
import { GOOD_PASSWORD, type MadeApp, makeApp, setUp } from "./auth-helpers.ts";

// PLAN.md v0.3: a password for who can see the site. Visitors are asked for one the site's
// owner chose, and whoever types it sees the site for a while, as if it were open.

const SITE_PASSWORD = "bread-and-butter";
const VISIBILITY = "/api/admin/settings/visibility";

/** A visitor's browser: it keeps what the site gives it, and sends the form from the page. */
function visitor(made: MadeApp, from?: string) {
  const jar = new Map<string, string>();
  async function request(
    path: string,
    init: { method?: string; body?: string; headers?: Record<string, string> } = {},
  ) {
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const response = await made.app.request(path, {
      method: init.method ?? "GET",
      ...(init.body === undefined ? {} : { body: init.body }),
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(from ? { "X-Forwarded-For": from } : {}),
        ...init.headers,
      },
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const separator = pair.indexOf("=");
      jar.set(pair.slice(0, separator), pair.slice(separator + 1));
    }
    return { status: response.status, headers: response.headers, html: await response.text() };
  }
  return {
    jar,
    get: (path: string) => request(path),
    /** Types a password on the page at this address, and sends it. */
    type: (path: string, password: string, headers: Record<string, string> = {}) =>
      request(path, {
        method: "POST",
        body: new URLSearchParams({ password }).toString(),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Sec-Fetch-Site": "same-origin",
          ...headers,
        },
      }),
  };
}

async function withPassword(made: MadeApp) {
  const owner = await setUp(made);
  const reply = await owner.put(VISIBILITY, { mode: "password", password: SITE_PASSWORD });
  expect(reply.status).toBe(200);
  return owner;
}

describe("the site's password", () => {
  test("is set along with who can see the site, and only a hash of it is kept", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const refused = async (body: object, field: string, message: string) => {
      const reply = await owner.put(VISIBILITY, body);
      expect(reply.status).toBe(400);
      expect((await reply.json()).error).toMatchObject({ field, message });
    };
    await refused({ mode: "password" }, "password", "Type the password visitors will need.");
    await refused(
      { mode: "password", password: "  short " },
      "password",
      "Use 8 characters or more for the password.",
    );
    // Everyone it's given to would have the Owner's too.
    await refused(
      { mode: "password", password: GOOD_PASSWORD },
      "password",
      "That's the password you sign in with.",
    );
    expect((await (await owner.get(VISIBILITY)).json()).value.mode).toBe("public");

    const set = await owner.put(VISIBILITY, { mode: "password", password: SITE_PASSWORD });
    const answer = await set.json();
    expect(answer).toMatchObject({
      value: { mode: "password" },
      hasPassword: true,
      passwordSetAt: made.clock.time,
      saved: true,
      passwordChanged: true,
    });
    const kept = made.orm.select().from(settings).where(eq(settings.key, "site_password")).get();
    expect(JSON.stringify(kept)).toMatch(/\$argon2id\$/);
    for (const said of [
      JSON.stringify(answer),
      JSON.stringify(kept),
      JSON.stringify(made.orm.select().from(settingsHistory).all()),
    ]) {
      expect(said).not.toContain(SITE_PASSWORD);
    }
    // Nor among the earlier versions Undo can bring back.
    expect(JSON.stringify(made.orm.select().from(settingsHistory).all())).not.toContain("argon2");

    // Kept as it is when the choice is saved again without one.
    const again = await (await owner.put(VISIBILITY, { mode: "password" })).json();
    expect(again).toMatchObject({ saved: false, passwordChanged: false, hasPassword: true });

    // Undo takes back who can see the site, and never brings back a password.
    const undone = await owner.post(`${VISIBILITY}/undo`, { undoId: answer.undoId });
    expect((await undone.json()).value.mode).toBe("public");
    expect((await visitor(made).get("/contact")).status).toBe(200);
  });

  test("is asked for at every address, by a page nobody in between keeps", async () => {
    const made = await makeApp();
    const owner = await withPassword(made);
    const someone = visitor(made);
    for (const path of ["/", "/contact", "/no-such-page", "/blog", "/rss.xml", "/sitemap.xml"]) {
      const page = await someone.get(path);
      expect(page.status, path).toBe(401);
      expect(page.html, path).toContain("This site needs a password.");
      expect(page.headers.get("cache-control"), path).toBe("private, no-store");
    }
    const page = await someone.get("/");
    expect(page.html).toContain('content="noindex"');
    expect(page.html).toContain("<h1>Rise Bakery</h1>");
    expect(page.html).toContain('method="post"');
    // Whose site it is, and nothing more: not its tagline or its details.
    expect(page.html).not.toContain("Fresh bread");
    expect(page.html).not.toContain("aria-invalid");
    expect((await someone.get("/robots.txt")).html).toContain("Disallow: /");
    // Whoever is signed in sees the site.
    expect((await owner.get("/contact")).status).toBe(200);
  });

  test("lets in whoever types it, where they were going, for 30 days", async () => {
    const made = await makeApp();
    await withPassword(made);
    const someone = visitor(made);
    const wrong = await someone.type("/contact?from=card", "bread-and-jam");
    expect(wrong.status).toBe(401);
    expect(wrong.html).toContain("That password isn&#39;t right.");
    expect(wrong.html).toContain('aria-invalid="true"');
    expect(someone.jar.size).toBe(0);
    expect((await someone.type("/contact", "   ")).html).toContain(
      "Type the password to open the site.",
    );

    // Spaces copied from a message along with it don't count.
    const right = await someone.type("/contact?from=card", ` ${SITE_PASSWORD} `);
    expect(right.status).toBe(303);
    expect(right.headers.get("location")).toBe("/contact?from=card");
    const kept = right.headers.getSetCookie()[0] ?? "";
    expect(kept).toMatch(/^tend_pass=/);
    expect(kept).toMatch(/HttpOnly/);
    expect(kept).toMatch(/SameSite=Lax/);
    expect(kept).toMatch(/Max-Age=2592000/);

    const contact = await someone.get("/contact");
    expect(contact.status).toBe(200);
    expect(contact.headers.get("cache-control")).toBe("private, no-store");
    expect((await someone.get("/")).status).toBe(200);
    // Sending it again changes nothing.
    expect((await someone.type("/", SITE_PASSWORD)).status).toBe(303);

    made.clock.time += PASS_LASTS_MS + 1;
    expect((await someone.get("/contact")).status).toBe(401);
  });

  test("keeps one copy of each page for everyone let in, which nobody else is sent", async () => {
    const made = await makeApp({ pageCacheBytes: 4 * 1024 * 1024 });
    await withPassword(made);
    const someone = visitor(made);
    await someone.type("/", SITE_PASSWORD);
    expect((await someone.get("/contact")).headers.get("server-timing")).toContain("miss");
    const again = await someone.get("/contact");
    expect(again.headers.get("server-timing")).toContain("hit");
    expect(again.headers.get("cache-control")).toBe("private, no-store");
    const stranger = await visitor(made).get("/contact");
    expect(stranger.status).toBe(401);
    expect(stranger.html).toContain("This site needs a password.");
    expect(again.html).toMatch(/>Contact<\/h1>/);
    expect(stranger.html).not.toMatch(/>Contact<\/h1>/);
  });

  test("a new one ends what the old one let in, and what it lets in can't be made up", async () => {
    const made = await makeApp();
    const owner = await withPassword(made);
    const someone = visitor(made);
    await someone.type("/", SITE_PASSWORD);
    const pass = someone.jar.get("tend_pass") as string;
    expect((await someone.get("/")).status).toBe(200);

    await owner.put(VISIBILITY, { mode: "password", password: "bread-and-honey" });
    expect((await someone.get("/")).status).toBe(401);
    expect((await someone.type("/", SITE_PASSWORD)).status).toBe(401);
    expect((await someone.type("/", "bread-and-honey")).status).toBe(303);

    const [until, signed] = pass.split(".") as [string, string];
    for (const [made_up, why] of [
      [`${Number(until) + PASS_LASTS_MS}.${signed}`, "made to last longer"],
      [`${until}.${"A".repeat(43)}`, "signed by nobody"],
      [`${until}`, "half of one"],
      ["", "nothing"],
    ] as const) {
      const stranger = visitor(made);
      stranger.jar.set("tend_pass", made_up);
      expect((await stranger.get("/")).status, why).toBe(401);
    }
    // Another site's is no use here, whatever its password.
    const elsewhere = await makeApp();
    await withPassword(elsewhere);
    const there = visitor(elsewhere);
    await there.type("/", SITE_PASSWORD);
    const stranger = visitor(made);
    stranger.jar.set("tend_pass", there.jar.get("tend_pass") as string);
    expect((await stranger.get("/")).status).toBe(401);
  });

  test("gets few wrong tries from anywhere, and the right one gives its try back", async () => {
    const made = await makeApp({ trustProxy: 1 });
    await withPassword(made);
    const someone = visitor(made, "203.0.113.7");
    for (let tries = 0; tries < 19; tries++) {
      expect((await someone.type("/", `wrong-${tries}-guess`)).status).toBe(401);
    }
    // The 20th is the right one, so it doesn't count.
    expect((await someone.type("/", SITE_PASSWORD)).status).toBe(303);
    someone.jar.clear();
    expect((await someone.type("/", "wrong-again")).status).toBe(401);
    const stopped = await someone.type("/", SITE_PASSWORD);
    expect(stopped.status).toBe(429);
    expect(stopped.html).toContain("Too many tries.");
    expect(Number(stopped.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(someone.jar.size).toBe(0);

    // Somewhere else still has its own.
    expect((await visitor(made, "198.51.100.4").type("/", SITE_PASSWORD)).status).toBe(303);
    // And a try comes back every 3 minutes.
    made.clock.time += 3 * 60_000;
    expect((await someone.type("/", SITE_PASSWORD)).status).toBe(303);
  });

  test("isn't checked when another site's page sends it", async () => {
    const made = await makeApp();
    await withPassword(made);
    const someone = visitor(made);
    const sent = await someone.type("/", SITE_PASSWORD, { "Sec-Fetch-Site": "cross-site" });
    expect(sent.status).toBe(401);
    expect(sent.html).not.toContain('id="password-problem"');
    expect(someone.jar.size).toBe(0);
  });

  test("sends whoever types it back to an address on this site, however the address was sent", async () => {
    const made = await makeApp();
    await withPassword(made);
    const reply = await visitor(made).type("http://localhost//evil.example/page", SITE_PASSWORD);
    expect(reply.status).toBe(303);
    expect(reply.headers.get("location")).toBe("/evil.example/page");
  });

  test("keeps pictures and files for whoever is let in, except the logo", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    const picture = async (width: number, height: number) => {
      const data = await sharp({ create: { width, height, channels: 3, background: "#884422" } })
        .png()
        .toBuffer();
      return (await owner.upload("/api/admin/media", data, "Shop.png")).json();
    };
    const photo = await picture(600, 400);
    const logo = await picture(600, 200);
    const design = await (await owner.get("/api/admin/design")).json();
    await owner.put("/api/admin/design", { ...design.value, logoId: logo.id });
    await owner.put(VISIBILITY, { mode: "password", password: SITE_PASSWORD });
    const smallest = (item: { srcset: string }) => item.srcset.split(" ")[0] as string;

    const someone = visitor(made);
    expect((await someone.get(smallest(photo))).status).toBe(404);
    // The logo says whose site it is, on the page that asks.
    expect((await someone.get(smallest(logo))).status).toBe(200);
    expect((await someone.get("/")).html).toContain(`/media/${logo.id}/`);
    await someone.type("/", SITE_PASSWORD);
    const shown = await someone.get(smallest(photo));
    expect(shown.status).toBe(200);
    expect(shown.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
  });

  test("leaves a sent form alone where the site doesn't have one, and reads no more than a password", async () => {
    const made = await makeApp();
    const owner = await setUp(made);
    expect((await visitor(made).type("/", SITE_PASSWORD)).status).toBe(404);
    await owner.put(VISIBILITY, { mode: "password", password: SITE_PASSWORD });
    const long = await visitor(made).type("/", "x".repeat(20_000));
    expect(long.status).toBe(413);
  });
});
