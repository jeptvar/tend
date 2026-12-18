import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

// Passkeys (PLAN.md §12, v0.3): added in Account, then signing in by themselves. Chromium can
// pretend to be a device that has them, through its DevTools protocol, and WebKit can't, so
// these run in Chromium only. The server's own checks are in packages/tendcms/test.

/** A pretend device, like a laptop's fingerprint reader, that always finds it's them. */
async function addDevice(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

test.describe("passkeys", () => {
  test.skip(
    ({ browserName }) => browserName !== "chromium",
    "Only Chromium can pretend to be a device with passkeys",
  );

  test("one is added in Account, signs in by itself, and comes back with Undo", async ({
    page,
    signedIn,
  }) => {
    await addDevice(page);
    await page.goto(`${signedIn.base}/admin/account`);
    const passkeys = page.getByRole("region", { name: "Passkeys" });
    const listed = passkeys.getByRole("listitem");
    await expect(listed).toHaveCount(0);
    await passkeys.getByRole("button", { name: "Add a passkey" }).click();
    await expect(page.getByText("Passkey added.", { exact: false })).toBeVisible();
    await expect(listed).toHaveCount(1);
    await expect(listed.first()).toContainText("Not used yet");

    // The device has one for this account here, so it's asked not to make another.
    await passkeys.getByRole("button", { name: "Add a passkey" }).click();
    await expect(passkeys.getByRole("alert")).toHaveText(
      "This device already has a passkey for your account here.",
    );
    await expect(listed).toHaveCount(1);

    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await page.getByRole("button", { name: "Use a passkey" }).click();
    await expect(page.getByRole("link", { name: "Overview" })).toBeVisible();

    await page.goto(`${signedIn.base}/admin/account`);
    await expect(listed.first()).toContainText("Last used in the last hour");
    await listed
      .first()
      .getByRole("button", { name: /^Remove the passkey from / })
      .click();
    await expect(listed).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(listed).toHaveCount(1);
    await page.reload();
    await expect(listed).toHaveCount(1);
  });
});
