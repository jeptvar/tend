import { expect, pretendUpdateIsReady, test } from "./fixtures.ts";

// The update check (PLAN.md J9): Overview and Site Health say when there's a newer Tend, and how
// to get it where this one runs, click by click, with the rest behind Show details.

test("an update with security fixes is said where Admins land, with the steps for here", async ({
  page,
  signedIn,
}) => {
  await pretendUpdateIsReady(page, { security: true, platform: "local" });
  await page.goto(`${signedIn.base}/admin/`);
  const notice = page.getByRole("region", { name: "An update with security fixes is ready" });
  await expect(notice).toContainText("Tend 0.1.1 is ready, and this site has 0.1.0.");
  // It has a notice of its own, so it isn't in the list of what's to fix as well.
  await expect(page.getByRole("region", { name: "Something needs fixing" })).toHaveCount(0);

  const how = notice.getByRole("button", { name: "How to update" });
  await how.click();
  const dialog = page.getByRole("dialog", { name: "Update to Tend 0.1.1" });
  await expect(dialog).toContainText("It has security fixes, so update soon.");
  const steps = dialog.getByRole("listitem");
  await expect(steps).toHaveCount(3);
  await expect(steps.nth(0)).toHaveText("Stop Tend: in the window it's running in, press Ctrl+C.");
  await expect(steps.nth(1)).toContainText("npm install tendcms@0.1.1");
  await expect(steps.nth(2)).toContainText("npm start");

  // What a developer would want waits behind its name.
  const image = dialog.getByText("ghcr.io/tendcms/tend:0.1.1");
  await expect(image).toBeHidden();
  await dialog.getByText("Show details for your developer").click();
  await expect(image).toBeVisible();
  await expect(dialog).toContainText(
    "This is Tend 0.1.0, and the newest is 0.1.1. It came out on January 5, 2027.",
  );
  await expect(dialog.getByRole("link", { name: /What's new, in the changelog/ })).toHaveAttribute(
    "href",
    /CHANGELOG\.md$/,
  );
  await expect(dialog.getByRole("link", { name: /Update Tend, in the guide/ })).toHaveAttribute(
    "href",
    "https://tendcms.dev/docs/updates",
  );
  await dialog.getByRole("button", { name: "OK" }).click();
  await expect(dialog).toBeHidden();
  await expect(how).toBeFocused();

  // Site Health has it first, as what's to fix.
  await page.goto(`${signedIn.base}/admin/settings/health`);
  await expect(page.getByRole("main").getByRole("heading", { level: 2 }).first()).toHaveText(
    "Version",
  );
  const version = page.getByRole("region", { name: "Version" });
  await expect(version).toContainText(
    "To fix. Tend 0.1.1 is ready, with security fixes. Update soon.",
  );
  await version.getByRole("button", { name: "How to update" }).click();
  await expect(page.getByRole("dialog", { name: "Update to Tend 0.1.1" })).toBeVisible();
});

test("on Railway, the steps are Railway's, and any other update is worth a look", async ({
  page,
  signedIn,
}) => {
  await pretendUpdateIsReady(page, { security: false, platform: "railway" });
  await page.goto(`${signedIn.base}/admin/`);
  const notice = page.getByRole("region", { name: "An update is ready" });
  await notice.getByRole("button", { name: "How to update" }).click();
  const dialog = page.getByRole("dialog", { name: "Update to Tend 0.1.1" });
  await expect(dialog.getByRole("listitem")).toHaveText([
    "Open your project on Railway, then the Tend service in it.",
    "Open the service's menu (⋯), and choose Redeploy.",
  ]);
  await expect(dialog).not.toContainText("security fixes");
  await page.keyboard.press("Escape");

  await page.goto(`${signedIn.base}/admin/settings/health`);
  await expect(page.getByRole("region", { name: "Version" })).toContainText(
    "Worth a look. Tend 0.1.1 is ready.",
  );
});

test("on Render, the steps are Render's", async ({ page, signedIn }) => {
  await pretendUpdateIsReady(page, { security: false, platform: "render" });
  await page.goto(`${signedIn.base}/admin/`);
  const notice = page.getByRole("region", { name: "An update is ready" });
  await notice.getByRole("button", { name: "How to update" }).click();
  const dialog = page.getByRole("dialog", { name: "Update to Tend 0.1.1" });
  await expect(dialog.getByRole("listitem")).toHaveText([
    "Open your Tend service on Render.",
    "Choose Manual Deploy, then Deploy latest reference.",
  ]);
});

test("a build of Tend's own source says it doesn't look for updates", async ({
  page,
  signedIn,
}) => {
  await page.goto(`${signedIn.base}/admin/settings/health`);
  const version = page.getByRole("region", { name: "Version" });
  await expect(version).toContainText(
    "Fine. This Tend was built from its source code, so it doesn't look for updates.",
  );
  await expect(version.getByRole("button", { name: "How to update" })).toHaveCount(0);
  await page.goto(`${signedIn.base}/admin/`);
  await expect(page.getByRole("region", { name: /An update/ })).toHaveCount(0);
});
