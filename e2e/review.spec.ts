import { AxeBuilder } from "@axe-core/playwright";
import type { Browser, Page } from "@playwright/test";
import { createEntry, expect, GREETING, type Site, test } from "./fixtures.ts";

// The Writer role (PLAN.md §6, J5, v0.3): a Writer writes their own posts and can't publish
// them, so they ask for a review, and whoever can publish is told.

const WRITER_PASSWORD = "copper-lantern-orchid-tide-mosaic";
const saveStatus = (page: Page) => page.getByTestId("save-status");

async function openAs(browser: Browser, link: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(link);
  return page;
}

/** A Writer who has joined, in a browser of their own, made the quick way. */
async function aWriter(
  page: Page,
  browser: Browser,
  site: Site,
  colorScheme: "light" | "dark" = "light",
): Promise<Page> {
  const invited = await page.request.post(`${site.base}/api/admin/people/invites`, {
    data: { email: "priya@example.com", role: "writer" },
  });
  expect(invited.status()).toBe(201);
  const { token } = await invited.json();
  const writer = await (await browser.newContext({ colorScheme })).newPage();
  const joined = await writer.request.post(`${site.base}/api/auth/invite/accept`, {
    data: { token, name: "Priya Shah", password: WRITER_PASSWORD },
  });
  expect(joined.ok()).toBe(true);
  return writer;
}

async function openPost(page: Page, site: Site, id: string): Promise<void> {
  await page.goto(`${site.base}/admin/posts/${id}`);
  await expect(page.getByRole("textbox", { name: "Text" })).toBeVisible();
}

test("a Writer asks for a review, and whoever can publish is told, and publishes it", async ({
  page,
  browser,
  signedIn,
}) => {
  // J5, with the role the plan adds in v0.3.
  await page.goto(`${signedIn.base}/admin/people`);
  await page.getByLabel("Their email").fill("priya@example.com");
  await page.getByRole("radio", { name: /Writer/ }).check();
  await page.getByRole("button", { name: "Make an invite link" }).click();
  const link = await page.getByLabel("Invite link").inputValue();

  const writer = await openAs(browser, link);
  await expect(writer.getByText("Sam Lee invited you to Rise Bakery as a Writer.")).toBeVisible();
  await writer.getByLabel("Your name").fill("Priya Shah");
  await writer.getByRole("button", { name: "Suggest a passphrase" }).click();
  await writer.getByRole("button", { name: "Create my account" }).click();
  await writer.getByRole("button", { name: "Continue" }).click();
  await expect(writer.getByRole("heading", { name: GREETING, level: 1 })).toBeVisible();
  // A Writer has posts, and no pages.
  await expect(writer.getByRole("link", { name: "Pages" })).toHaveCount(0);

  await writer.getByRole("button", { name: "Write a post" }).click();
  await writer.getByLabel("Title", { exact: true }).fill("Rye, at last");
  await writer.keyboard.press("Enter");
  await writer.keyboard.type("Our first rye loaf.");
  await expect(saveStatus(writer)).toHaveText("Saved", { timeout: 5000 });
  // Where Publish would be, she asks instead.
  await expect(writer.getByRole("button", { name: /^Publish/ })).toHaveCount(0);
  await writer.getByRole("button", { name: "Ask for review" }).click();
  await expect(
    writer.getByText("Asked for a review. Editors and Admins see it on Overview."),
  ).toBeVisible();
  await expect(saveStatus(writer)).toHaveText("Waiting for review");
  await expect(writer.getByRole("button", { name: "Waiting for review" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );

  // The Owner is told beside Posts, and on Overview, where they land.
  await page.goto(`${signedIn.base}/admin/`);
  await expect(
    page.getByRole("link", { name: /^Posts ?, 1 post waits for review$/ }),
  ).toBeVisible();
  const waiting = page.getByRole("region", { name: "A post is waiting for review" });
  await expect(waiting).toContainText("A Writer can't publish, so they ask an Editor or an Admin");
  await waiting.getByRole("link", { name: "Rye, at last" }).click();
  await expect(saveStatus(page)).toHaveText("Waiting for review");
  await page.getByRole("button", { name: "Publish post" }).click();
  await page
    .getByRole("dialog", { name: "Ready to publish?" })
    .getByRole("button", { name: "Publish post now" })
    .click();
  await page
    .getByRole("dialog", { name: "Your post is on your site." })
    .getByRole("button", { name: "Keep editing" })
    .click();
  await page.goto(`${signedIn.base}/admin/`);
  await expect(page.getByRole("heading", { name: GREETING, level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: /waiting for review/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Posts", exact: true })).toBeVisible();

  // Priya's post is on the site, and nothing of hers waits.
  await writer.goto(`${signedIn.base}/admin/posts`);
  const row = writer.getByRole("listitem").filter({ hasText: "Rye, at last" });
  await expect(row).toContainText("On your site");
  await writer.goto(`${signedIn.base}/admin/`);
  await expect(writer.getByRole("heading", { name: GREETING, level: 1 })).toBeVisible();
  await expect(writer.getByRole("region", { name: "Waiting for review" })).toHaveCount(0);
  // Her Overview says who published it.
  await expect(writer.getByRole("region", { name: "Recent activity" })).toContainText(
    "Sam Lee published Rye, at last",
  );
});

test("a Writer can take the request back, and a list has a part for what's waiting", async ({
  page,
  browser,
  signedIn,
}) => {
  const writer = await aWriter(page, browser, signedIn);
  const post = await createEntry(writer, signedIn, { title: "Seeded loaves" });
  await openPost(writer, signedIn, post.id);
  await writer.getByRole("button", { name: "Ask for review" }).click();
  await expect(saveStatus(writer)).toHaveText("Waiting for review");

  // Posts has a part for it while it waits, for the Writer and for whoever can publish it.
  for (const viewer of [writer, page]) {
    await viewer.goto(`${signedIn.base}/admin/posts`);
    const tab = viewer.getByRole("button", { name: /^For review/ });
    await expect(tab).toContainText("1");
    await tab.click();
    const row = viewer.getByRole("listitem").filter({ hasText: "Seeded loaves" });
    await expect(row).toContainText("Waiting for review");
  }

  await openPost(writer, signedIn, post.id);
  await writer.getByRole("button", { name: "Take back the request" }).click();
  await expect(writer.getByText("It's no longer waiting for review.")).toBeVisible();
  await expect(saveStatus(writer)).toHaveText("Saved");
  await expect(writer.getByRole("button", { name: "Ask for review" })).toBeVisible();

  // Nothing waits, so there's no part for it.
  await page.goto(`${signedIn.base}/admin/posts`);
  await expect(page.getByRole("button", { name: /^All/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^For review/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Posts", exact: true })).toBeVisible();
});

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`in ${colorScheme} mode`, () => {
    test.use({ colorScheme });

    test("waiting for review has no accessibility violations, for either side", async ({
      page,
      browser,
      signedIn,
    }) => {
      const writer = await aWriter(page, browser, signedIn, colorScheme);
      const post = await createEntry(writer, signedIn, { title: "Seeded loaves" });
      await openPost(writer, signedIn, post.id);
      await writer.getByRole("button", { name: "Ask for review" }).click();
      await expect(saveStatus(writer)).toHaveText("Waiting for review");
      const checks: [Page, string][] = [[writer, "the writer's editor, waiting"]];

      await page.goto(`${signedIn.base}/admin/`);
      await expect(
        page.getByRole("region", { name: "A post is waiting for review" }),
      ).toBeVisible();
      await page.waitForLoadState("networkidle");
      checks.push([page, "overview, with a post waiting"]);
      for (const [where, name] of checks) {
        const results = await new AxeBuilder({ page: where }).analyze();
        expect(
          results.violations.map((violation) => violation.id),
          name,
        ).toEqual([]);
      }
      await page.goto(`${signedIn.base}/admin/posts?show=review`);
      await expect(page.getByRole("listitem").filter({ hasText: "Seeded loaves" })).toBeVisible();
      const list = await new AxeBuilder({ page }).analyze();
      expect(
        list.violations.map((violation) => violation.id),
        "posts, for review",
      ).toEqual([]);
    });
  });
}
