import { AxeBuilder } from "@axe-core/playwright";
import type { Browser, Page } from "@playwright/test";
import { createEntry, expect, type Site, test } from "./fixtures.ts";

// Private preview links (PLAN.md v0.3): someone who can publish shares a post before it's on
// the site, and whoever opens the link sees it as it is, without signing in, until it's
// taken back or a week has gone.

async function openPreview(page: Page, site: Site, id: string): Promise<Page> {
  await page.goto(`${site.base}/admin/posts/${id}`);
  await expect(page.getByRole("textbox", { name: "Text" })).toBeVisible();
  await page.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("dialog", { name: "Preview" })).toBeVisible();
  return page;
}

/** A browser nobody has signed in to, as whoever was sent the link has. */
async function stranger(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage();
}

test("a preview link shows the post to someone who isn't signed in, until it's taken back", async ({
  page,
  browser,
  signedIn,
}) => {
  const post = await createEntry(page, signedIn, {
    title: "Rye, at last",
    body: "Our first rye loaf.",
  });
  await openPreview(page, signedIn, post.id);
  const dialog = page.getByRole("dialog", { name: "Preview" });
  await dialog.getByRole("button", { name: "Share" }).click();
  const share = dialog.getByRole("region", { name: "Share a preview" });
  await share.getByRole("button", { name: "Make a link" }).click();
  const field = share.getByLabel("Preview link");
  await expect(field).toHaveValue(new RegExp(`^${signedIn.base}/p/[\\w-]{43}$`));
  const link = await field.inputValue();
  await expect(share).toContainText("A link works now");
  await expect(share).toContainText("Made by Sam Lee, until");

  const visitor = await stranger(browser);
  await visitor.goto(link);
  await expect(visitor.getByRole("note")).toHaveText("A preview: this isn't on the site yet.");
  await expect(visitor.getByRole("heading", { name: "Rye, at last" })).toBeVisible();
  await expect(visitor.getByText("Our first rye loaf.")).toBeVisible();
  // The post itself isn't on the site.
  expect((await visitor.request.get(`${signedIn.base}/blog/rye-at-last`)).status()).toBe(404);

  await share.getByRole("button", { name: "Take back" }).click();
  await expect(page.getByText("That link doesn't work any more.")).toBeVisible();
  await expect(share.getByRole("button", { name: "Make a link" })).toBeVisible();
  await expect(share).not.toContainText("A link works now");
  const gone = await visitor.goto(link);
  expect(gone?.status()).toBe(404);
});

test("a Writer, who can't publish, has nobody to share with but whoever reviews it", async ({
  page,
  browser,
  signedIn,
}) => {
  const invited = await page.request.post(`${signedIn.base}/api/admin/people/invites`, {
    data: { email: "priya@example.com", role: "writer" },
  });
  const { token } = await invited.json();
  const writer = await stranger(browser);
  const joined = await writer.request.post(`${signedIn.base}/api/auth/invite/accept`, {
    data: { token, name: "Priya Shah", password: "copper-lantern-orchid-tide-mosaic" },
  });
  expect(joined.ok()).toBe(true);
  const post = await createEntry(writer, signedIn, { title: "Seeded loaves" });
  await openPreview(writer, signedIn, post.id);
  const dialog = writer.getByRole("dialog", { name: "Preview" });
  await expect(dialog.getByRole("button", { name: "Close" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Share" })).toHaveCount(0);
});

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`in ${colorScheme} mode`, () => {
    test.use({ colorScheme });

    test("sharing a preview has no accessibility violations", async ({ page, signedIn }) => {
      const post = await createEntry(page, signedIn, { title: "Rye, at last" });
      await openPreview(page, signedIn, post.id);
      const dialog = page.getByRole("dialog", { name: "Preview" });
      await dialog.getByRole("button", { name: "Share" }).click();
      await dialog.getByRole("button", { name: "Make a link" }).click();
      await expect(dialog.getByLabel("Preview link")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Take back" })).toBeVisible();
      // What's in the sandboxed frame is the site's own page, which is checked on the site.
      const results = await new AxeBuilder({ page }).exclude("iframe").analyze();
      expect(results.violations.map((violation) => violation.id)).toEqual([]);
    });
  });
}
