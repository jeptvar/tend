import { elsewhere, expect, pretendRecoveryIsSet, RECOVERY_SET, signIn, test } from "./fixtures.ts";

// Settings → Site Health (PLAN.md v0.3): how the site and the server it's on are doing, what to
// fix first, and what to send with a question. Overview and Help lead there.

test("says how the site and its server are doing, and Overview leads there", async ({
  page,
  signedIn,
}) => {
  await page.goto(`${signedIn.base}/admin/`);
  const server = page.getByRole("region", { name: "This server" });
  // How full this computer's disk is isn't up to Tend, so it may be worth a look.
  await expect(server).toContainText(/Site Health has .+ to fix, and .+ to look at\./);
  await server.getByRole("link", { name: "Go to Site Health" }).click();
  await expect(page.getByRole("heading", { name: "Site Health", level: 1 })).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", {
      name: "Site Health",
    }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.getByText(/ to fix[.,]/).first()).toBeVisible();

  for (const [part, said] of [
    ["Where your site is kept", /Fine\. The site's data is in .+, on this computer\./],
    ["Space on this server", / free of /],
    ["Backups", "Tend hasn't saved a copy of the site's data yet."],
    ["Site address", "Fine. Your site is on this computer, so nobody else can see it yet."],
    ["Version", /This is Tend 0\.\S+, on Node\.js \S+\./],
  ] as const) {
    await expect(page.getByRole("region", { name: part })).toContainText(said);
  }
  await expect(page.getByRole("region", { name: "Version" })).toContainText(
    /Node\.js \S+ gets security fixes until/,
  );
  // Nothing wrong, so nothing to say about these.
  for (const part of ["Signing in", "Pictures", "Theme"]) {
    await expect(page.getByRole("region", { name: part })).toHaveCount(0);
  }

  const backups = page.getByRole("region", { name: "Backups" });
  await backups.getByRole("link", { name: "Go to Backups" }).click();
  await expect(page.getByRole("heading", { name: "Backups", level: 1 })).toBeVisible();
  await page.goBack();

  const ask = page.getByRole("region", { name: "Asking about a problem" });
  await expect(ask).toContainText(/Tend 0\.\S+, Node\.js /);
  await expect(ask.getByRole("button", { name: "Copy this" })).toBeVisible();
  await expect(ask.getByRole("link", { name: /Report a problem/ })).toHaveAttribute(
    "href",
    /github\.com/,
  );

  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByRole("region", { name: "Version" })).toBeVisible();
});

test("what has to be fixed comes first, and Overview says so where Admins land", async ({
  page,
  signedIn,
}) => {
  await pretendRecoveryIsSet(page);
  await page.goto(`${signedIn.base}/admin/`);
  const notice = page.getByRole("region", { name: "Something needs fixing" });
  await expect(notice).toContainText(RECOVERY_SET);
  await notice.getByRole("link", { name: "Go to Site Health" }).click();
  await expect(page.getByRole("heading", { name: "Site Health", level: 1 })).toBeVisible();
  await expect(page.getByText(/^One thing to fix/)).toBeVisible();
  await expect(page.getByRole("main").getByRole("heading", { level: 2 }).first()).toHaveText(
    "Signing in",
  );
  await expect(page.getByRole("region", { name: "Signing in" })).toContainText(
    `To fix. ${RECOVERY_SET}`,
  );
});

test("the site's address is the one the admin is open at, once someone says so", async ({
  page,
  signedIn,
}) => {
  const base = elsewhere(signedIn);
  await signIn(page, { ...signedIn, base }, "/admin/login");
  await page.goto(`${base}/admin/settings/health`);
  const address = page.getByRole("region", { name: "Site address" });
  await expect(address).toContainText(
    "Worth a look. Your site doesn't have an address of its own yet",
  );
  await address.getByRole("button", { name: `Use ${base}` }).click();
  await expect(address.getByRole("status")).toHaveText(`Done. Links to your site now use ${base}.`);
  await expect(address).toContainText(
    `Fine. Links to your pages, your sitemap and previews on social media use ${base}.`,
  );
  await expect(address.getByRole("button", { name: `Use ${base}` })).toHaveCount(0);

  // At localhost, it's this computer's, whatever address it has.
  await page.goto(`${signedIn.base}/admin/settings/health`);
  await expect(page.getByRole("region", { name: "Site address" })).toContainText(
    "Fine. Your site is on this computer",
  );
});
