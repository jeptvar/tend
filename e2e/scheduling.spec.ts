import type { Page } from "@playwright/test";
import { createEntry, expect, readEntry, type Site, test } from "./fixtures.ts";

// Publishing later (PLAN.md §5, v0.3): a post set to go on the site by itself at a time, on
// the site's clock. The sites here are on UTC, and the browser is somewhere else, so every
// time shown has to be the site's and say so.
test.use({ timezoneId: "Asia/Manila" });

const DAY_MS = 24 * 60 * 60 * 1000;
const saveStatus = (page: Page) => page.getByTestId("save-status");
const review = (page: Page) => page.getByRole("dialog", { name: "Ready to publish?" });

/** A date on the site's clock, as a date field holds it. */
function utcDate(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

async function openPost(page: Page, site: Site, id: string): Promise<void> {
  await page.goto(`${site.base}/admin/posts/${id}`);
  await expect(page.getByRole("textbox", { name: "Text" })).toBeVisible();
}

test.describe("publishing later", () => {
  test("a post waits for its time, is in every list that should have it, and can be kept a draft", async ({
    page,
    signedIn,
  }) => {
    const post = await createEntry(page, signedIn, { title: "Sourdough on Saturday" });
    await openPost(page, signedIn, post.id);
    await page.getByRole("button", { name: "Publish post" }).click();
    const dialog = review(page);
    await expect(dialog.getByRole("radio", { name: "Now" })).toBeChecked();
    await dialog.getByRole("radio", { name: "Later" }).check();
    // Tomorrow morning on the site's clock, and the clock is named.
    await expect(dialog.getByLabel("Date")).toHaveValue(utcDate(Date.now() + DAY_MS));
    await expect(dialog.getByLabel("Time")).toHaveValue("09:00");
    await expect(dialog.getByText("On your site's clock, in UTC.")).toBeVisible();

    const day = utcDate(Date.now() + 2 * DAY_MS);
    await dialog.getByLabel("Date").fill(day);
    await dialog.getByLabel("Time").fill("10:30");
    await dialog.getByRole("button", { name: "Schedule post" }).click();

    const done = page.getByRole("dialog", { name: /^Your post goes on your site / });
    await expect(done.getByRole("heading")).toHaveText(
      /^Your post goes on your site \w+day, \w+ \d+ at 10:30\sAM UTC\.$/,
    );
    await expect(done.getByRole("heading")).toBeFocused();
    await expect(done.getByRole("link", { name: "View post" })).toHaveCount(0);
    await done.getByRole("button", { name: "Keep editing" }).click();
    await expect(saveStatus(page)).toHaveText(/Goes on your site \w+day, \w+ \d+ at 10:30\sAM UTC/);
    const at = Date.parse(`${day}T10:30:00Z`);
    expect(await readEntry(page, signedIn, post.id)).toMatchObject({
      status: "scheduled",
      publishAt: at,
    });
    expect((await page.request.get(`${signedIn.base}/blog/sourdough-on-saturday`)).status()).toBe(
      404,
    );

    // The list has a part for it, and says when.
    await page.goto(`${signedIn.base}/admin/posts`);
    await page.getByRole("button", { name: /^Scheduled/ }).click();
    await expect(page.getByRole("button", { name: /^Scheduled/ })).toHaveText(/1$/);
    await expect(page.getByText(/^Goes on \w+, \w+ \d+, 10:30\sAM UTC$/)).toBeVisible();
    await page.goto(`${signedIn.base}/admin/`);
    const card = page.getByRole("region", { name: "Scheduled" });
    await expect(card.getByRole("link", { name: "Sourdough on Saturday" })).toBeVisible();

    // Changing your mind, then back again.
    await openPost(page, signedIn, post.id);
    await page.getByRole("button", { name: "Publish post" }).click();
    await expect(review(page).getByRole("radio", { name: "Later" })).toBeChecked();
    await expect(review(page).getByLabel("Date")).toHaveValue(day);
    await expect(review(page).getByLabel("Time")).toHaveValue("10:30");
    await review(page).getByRole("button", { name: "Keep it a draft" }).click();
    const toast = page.getByRole("status").filter({ hasText: "It's a draft again" });
    await expect(toast).toContainText("It won't go on your site by itself.");
    await expect(saveStatus(page)).toHaveText("Saved");
    expect(await readEntry(page, signedIn, post.id)).toMatchObject({
      status: "draft",
      publishAt: null,
    });
    await toast.getByRole("button", { name: "Undo" }).click();
    await expect(saveStatus(page)).toHaveText(/Goes on your site .+10:30\sAM UTC/);
    expect(await readEntry(page, signedIn, post.id)).toMatchObject({ publishAt: at });
  });

  test("a time that has gone by is refused before anything is sent", async ({ page, signedIn }) => {
    const post = await createEntry(page, signedIn, { title: "Bagels" });
    await openPost(page, signedIn, post.id);
    await page.getByRole("button", { name: "Publish post" }).click();
    await review(page).getByRole("radio", { name: "Later" }).check();
    await review(page)
      .getByLabel("Date")
      .fill(utcDate(Date.now() - DAY_MS));
    await review(page).getByRole("button", { name: "Schedule post" }).click();
    await expect(review(page).getByRole("alert")).toHaveText("Choose a time that's still to come.");
    await expect(review(page).getByLabel("Date")).toBeFocused();
    expect((await readEntry(page, signedIn, post.id)).status).toBe("draft");
  });

  test("at its time it goes on the site, and the editor open on it carries on", async ({
    page,
    signedIn,
  }) => {
    const post = await createEntry(page, signedIn, { title: "Pain au chocolat" });
    const at = Date.now() + 4_000;
    const scheduled = await page.request.post(
      `${signedIn.base}/api/admin/entries/${post.id}/publish`,
      { headers: { "If-Match": String(post.rev) }, data: { at } },
    );
    expect((await scheduled.json()).status).toBe("scheduled");
    await openPost(page, signedIn, post.id);
    await expect(saveStatus(page)).toContainText("Goes on your site");

    // Nobody presses anything.
    // Its View link is beside it.
    await expect(saveStatus(page)).toHaveText(/^On your site/, { timeout: 20_000 });
    const visitor = await page.request.get(`${signedIn.base}/blog/pain-au-chocolat`);
    expect(visitor.status()).toBe(200);

    // What's typed next is a change to what's on the site, not a conflict with it.
    await page.getByRole("textbox", { name: "Text" }).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Still warm.");
    await expect(saveStatus(page)).toContainText("Changes saved, not on your site yet", {
      timeout: 10_000,
    });
    await expect(page.getByText("This changed somewhere else")).toHaveCount(0);
  });
});
