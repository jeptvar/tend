import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { elsewhere, expect, type Site, signIn, test } from "./fixtures.ts";

// Connect your domain (PLAN.md J11). A site here is on this computer, where it can't have a
// domain, so the admin is opened at another name for this computer, as if it were online. What
// the server would find out from the DNS and the internet is answered by the test, since
// unit tests check that part with a DNS and an internet of their own.

const MAIN = "www.risebakery.com";
const BARE = "risebakery.com";

interface Found {
  apex: string;
  nameservers: string[];
  company: { id: string; name: string } | null;
  main: string;
  also: string | null;
  alsoBy: "record" | "forward" | "host" | null;
  bareRefused: boolean;
  used_at?: number;
}

const AT_GODADDY: Found = {
  apex: BARE,
  nameservers: ["ns51.domaincontrol.com", "ns52.domaincontrol.com"],
  company: { id: "godaddy", name: "GoDaddy" },
  main: MAIN,
  also: BARE,
  alsoBy: "forward",
  bareRefused: true,
};

const AT_CLOUDFLARE: Found = {
  apex: BARE,
  nameservers: ["kim.ns.cloudflare.com", "walt.ns.cloudflare.com"],
  company: { id: "cloudflare", name: "Cloudflare" },
  main: BARE,
  also: MAIN,
  alsoBy: "record",
  bareRefused: false,
};

type Line = { id: string; kind: "done" | "wait" | "todo"; values: Record<string, string> };

/**
 * Answers for the server about a domain, as a site on Railway would be answered. What it
 * finds for a name, and what Check now says, are the test's to set as it goes.
 */
async function onRailway(page: Page) {
  const server = {
    finds: AT_GODADDY as Found | null,
    domain: null as Found | null,
    address: { url: "https://rise-production.up.railway.app", source: "platform" },
    check: { ready: false, lines: [] as Line[] },
    asked: [] as unknown[],
  };
  const state = () => ({
    domain: server.domain && {
      ...server.domain,
      typed: server.domain.apex,
      looked_up_at: 1,
      shown: { apex: server.domain.apex, main: server.domain.main, also: server.domain.also },
    },
    host: { platform: "railway" },
    address: server.address,
  });
  await page.route("**/api/admin/domain", async (route) => {
    if (route.request().method() === "DELETE") server.domain = null;
    await route.fulfill({ json: state() });
  });
  await page.route("**/api/admin/domain/lookup", async (route) => {
    server.asked.push(route.request().postDataJSON());
    server.domain = server.finds;
    await route.fulfill({ json: state() });
  });
  await page.route("**/api/admin/domain/check", (route) =>
    route.fulfill({ json: { ...server.check, checked_at: 2 } }),
  );
  await page.route("**/api/admin/domain/use", async (route) => {
    const main = server.domain?.main ?? "";
    server.domain = server.domain && { ...server.domain, used_at: 3 };
    server.address = { url: `https://${main}`, source: "confirmed" };
    await route.fulfill({ json: { address: `https://${main}` } });
  });
  return server;
}

async function open(page: Page, site: Site): Promise<string> {
  const base = elsewhere(site);
  await signIn(page, { ...site, base }, "/admin/login");
  await page.goto(`${base}/admin/domain`);
  await expect(page.getByRole("heading", { name: "Connect your domain", level: 1 })).toBeVisible();
  return base;
}

const step = (page: Page, name: string | RegExp) => page.getByRole("heading", { name, level: 2 });

test("J11: a name is looked up, the steps are for where it's kept, and Check now leads to using it", async ({
  page,
  signedIn,
}) => {
  const server = await onRailway(page);
  await open(page, signedIn);
  const field = page.getByLabel("The name you bought");
  await expect(step(page, "Add it in Railway")).toHaveCount(0);

  await field.fill("RiseBakery.com");
  await field.press("Enter");
  // What was found is what to read next, so that's where focus goes.
  await expect(page.getByText(`${BARE} has its settings at GoDaddy.`)).toBeFocused();
  expect(server.asked).toEqual([{ domain: "RiseBakery.com" }]);
  await expect(
    page.getByText(
      `Your site's address will be ${MAIN}. GoDaddy isn't one of the companies Railway says can point ${BARE} itself at Railway`,
    ),
  ).toBeVisible();
  for (const name of [
    "Add it in Railway",
    "Add the records at GoDaddy",
    `Forward ${BARE} to ${MAIN}`,
    "Check that it works",
  ]) {
    await expect(step(page, name), name).toBeVisible();
  }
  // What to type is the name itself, and the record's name is the part before the domain's.
  await expect(page.locator("code").filter({ hasText: MAIN }).first()).toBeVisible();
  await expect(page.getByText("The CNAME's name is www, and its value ends in")).toBeVisible();
  await expect(page.getByText("copy its MX and TXT records")).toBeVisible();

  // Not there yet: each line says what's done and what isn't, in words as well as colour.
  server.check = {
    ready: false,
    lines: [
      { id: "pointsAtHost", kind: "done", values: { name: MAIN } },
      { id: "hostDoesntKnow", kind: "todo", values: { name: MAIN } },
      { id: "alsoNothing", kind: "todo", values: { name: BARE, main: MAIN } },
    ],
  };
  await page.getByRole("button", { name: "Check now" }).click();
  const said = page.getByRole("status").getByRole("listitem");
  await expect(said).toHaveText([
    `Done. ${MAIN} points at Railway.`,
    /^To do\. Railway answers at www\.risebakery\.com, but not with your site\./,
    `To do. ${BARE} doesn't lead anywhere yet, so whoever types it won't arrive.`,
  ]);
  await expect(page.getByRole("button", { name: /as your site's address/ })).toHaveCount(0);

  // There: the name can be the site's address, and nothing else is asked.
  server.check = {
    ready: true,
    lines: [
      { id: "opens", kind: "done", values: { name: MAIN } },
      { id: "alsoLeads", kind: "done", values: { name: BARE, main: MAIN } },
    ],
  };
  await page.getByRole("button", { name: "Check now" }).click();
  await expect(said).toHaveText([
    `Done. ${MAIN} opens your site, over https.`,
    `Done. ${BARE} leads to ${MAIN}.`,
  ]);
  await page.getByRole("button", { name: `Use ${MAIN} as your site's address` }).click();
  await expect(step(page, "Your domain is connected")).toBeVisible();
  await expect(page.getByText(`${MAIN} is your site's address.`, { exact: false })).toBeFocused();
  // What was still to do is done, so it's gone.
  await expect(step(page, "Add it in Railway")).toHaveCount(0);
  await expect(page.getByText("Your site's address will be")).toHaveCount(0);

  // Another name starts again from the field.
  server.finds = AT_CLOUDFLARE;
  await page.getByRole("button", { name: "Use another name" }).click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");
});

test("a company that can point a bare name gets it as the address, and both names at the host", async ({
  page,
  signedIn,
}) => {
  const server = await onRailway(page);
  server.finds = AT_CLOUDFLARE;
  await open(page, signedIn);
  await page.getByLabel("The name you bought").fill(BARE);
  await page.getByRole("button", { name: "Look it up" }).click();
  await expect(
    page.getByText(`Your site's address will be ${BARE}, and ${MAIN} will lead to it.`),
  ).toBeVisible();
  await expect(page.getByText(`Then add ${MAIN} the same way.`, { exact: false })).toBeVisible();
  await expect(page.getByText("The CNAME's name is @, and its value ends in")).toBeVisible();
  // Nothing to forward, and no other way to offer.
  await expect(step(page, /^Forward /)).toHaveCount(0);
  await expect(page.getByText(`To use ${BARE} without www`)).toHaveCount(0);
});

test("a name that can't be a domain is refused under its field, by the server itself", async ({
  page,
  signedIn,
}) => {
  await open(page, signedIn);
  const field = page.getByLabel("The name you bought");
  await field.fill("rise bakery");
  await field.press("Enter");
  await expect(
    page.getByText(
      "That doesn't look like a domain. Type the name you bought, like risebakery.com.",
    ),
  ).toBeVisible();
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute("aria-invalid", "true");

  // Typing again takes what was said away, and the next try says its own.
  await field.fill("rise-production.up.railway.app");
  await expect(page.getByText("That doesn't look like a domain.")).toHaveCount(0);
  await page.getByRole("button", { name: "Look it up" }).click();
  await expect(
    page.getByText("That's an address your host gave the site.", { exact: false }),
  ).toBeVisible();
  await expect(step(page, "Check that it works")).toHaveCount(0);
});

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`in ${colorScheme} mode`, () => {
    test.use({ colorScheme });

    test("the steps and what Check now says have no accessibility violations, and fit a phone", async ({
      page,
      signedIn,
    }) => {
      const server = await onRailway(page);
      server.domain = AT_GODADDY;
      server.check = {
        ready: true,
        lines: [
          { id: "pointsAtHost", kind: "done", values: { name: MAIN } },
          { id: "notSecureYet", kind: "wait", values: { name: MAIN } },
          { id: "alsoElsewhere", kind: "todo", values: { name: BARE, main: MAIN } },
        ],
      };
      const base = await open(page, signedIn);
      for (const width of [1280, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/admin/domain`);
        await page.getByRole("button", { name: "Check now" }).click();
        await expect(page.getByRole("status").getByRole("listitem")).toHaveCount(3);
        await page.getByText(`To use ${BARE} without www`).click();
        await expect(page.getByRole("link", { name: "Render, in the guide" })).toHaveAttribute(
          "href",
          "https://tendcms.dev/docs/render",
        );
        const results = await new AxeBuilder({ page }).analyze();
        expect(
          results.violations.map((violation) => violation.id),
          `${width} px`,
        ).toEqual([]);
        const sideways = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(sideways, `${width} px`).toBeLessThanOrEqual(0);
        for (const name of ["Check now", "Use another name", /as your site's address/]) {
          const box = await page.getByRole("button", { name }).boundingBox();
          expect(box?.height, `${String(name)} at ${width} px`).toBeGreaterThanOrEqual(44);
        }
      }
    });
  });
}
