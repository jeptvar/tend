import type { Page } from "@playwright/test";
import { expect, OWNER, passwordTypedLongAgo, type Site, test } from "./fixtures.ts";

// Sudo mode (PLAN.md §12): inviting someone, or downloading a backup, asks for the password
// again when it hasn't been typed on this device for 10 minutes.

const question = (page: Page) =>
  page.getByRole("dialog", { name: "Type your password to carry on" });

async function inviteSomeone(page: Page, site: Site, email: string): Promise<void> {
  await page.goto(`${site.base}/admin/people`);
  await page.getByLabel("Their email").fill(email);
  await page.getByRole("radio", { name: /Editor/ }).check();
  await page.getByRole("button", { name: "Make an invite link" }).click();
}

test("inviting someone asks for the password again, once, when it was typed long ago", async ({
  page,
  signedIn,
}) => {
  // Just signed in: nothing to ask.
  await inviteSomeone(page, signedIn, "ana@example.com");
  await expect(page.getByLabel("Invite link")).toBeVisible();
  await expect(question(page)).toHaveCount(0);

  passwordTypedLongAgo(signedIn);
  await inviteSomeone(page, signedIn, "rio@example.com");
  await expect(question(page)).toBeVisible();
  await expect(question(page).getByLabel("Your password")).toBeFocused();
  await question(page).getByLabel("Your password").fill("not my password at all");
  await question(page).getByRole("button", { name: "Carry on" }).click();
  await expect(question(page).getByText("That isn't your password.")).toBeVisible();
  await expect(question(page).getByLabel("Your password")).toBeFocused();
  await question(page).getByLabel("Your password").fill(OWNER.password);
  await question(page).getByRole("button", { name: "Carry on" }).click();
  await expect(question(page)).toHaveCount(0);
  await expect(page.getByLabel("Invite link")).toBeVisible();

  // Typed just now, so the next one doesn't ask.
  await inviteSomeone(page, signedIn, "kai@example.com");
  await expect(page.getByLabel("Invite link")).toBeVisible();
  await expect(question(page)).toHaveCount(0);
});

test("Cancel leaves it undone, and says why", async ({ page, signedIn }) => {
  passwordTypedLongAgo(signedIn);
  await inviteSomeone(page, signedIn, "lee@example.com");
  await question(page).getByRole("button", { name: "Cancel" }).click();
  await expect(question(page)).toHaveCount(0);
  await expect(page.getByText("Type your password to carry on.")).toBeVisible();
  await expect(page.getByLabel("Invite link")).toHaveCount(0);
});

test("downloading a backup asks first, then downloads it", async ({ page, signedIn }) => {
  passwordTypedLongAgo(signedIn);
  await page.goto(`${signedIn.base}/admin/settings/backups`);
  await page.getByRole("link", { name: "Download backup" }).click();
  await question(page).getByLabel("Your password").fill(OWNER.password);
  const download = page.waitForEvent("download");
  await question(page).getByRole("button", { name: "Carry on" }).click();
  expect((await download).suggestedFilename()).toMatch(/^rise-bakery-backup-.+\.zip$/);
  await expect(question(page)).toHaveCount(0);
});
