import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import {
  clickInto,
  copyTheme,
  createEntry,
  expect,
  openHistory,
  openSettings,
  passwordTypedLongAgo,
  photo,
  pretendDataIsAtRisk,
  pretendRecoveryIsSet,
  pretendUpdateIsReady,
  type Site,
  test,
  upload,
} from "./fixtures.ts";

async function expectNoViolations(
  page: Page,
  name: string,
  // A sandboxed frame can't run axe. What goes in one is checked on the public site itself.
  options: { skipFrame?: boolean } = {},
): Promise<void> {
  const builder = new AxeBuilder({ page });
  const results = await (options.skipFrame
    ? builder.setLegacyMode().exclude("iframe")
    : builder
  ).analyze();
  const problems = results.violations.map((violation) => ({
    rule: violation.id,
    where: violation.nodes.map((node) => node.target.join(" ")),
  }));
  expect(problems, name).toEqual([]);
}

/** Everything can be reached and read at the narrowest width the plan asks for. */
async function expectNoSidewaysScrolling(page: Page, name: string): Promise<void> {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth, name).toBeLessThanOrEqual(clientWidth);
}

function text(value: string, marks?: unknown[]) {
  return { type: "text", text: value, ...(marks ? { marks } : {}) };
}

function tableCell(type: "tableCell" | "tableHeader", words: string) {
  return { type, content: [{ type: "paragraph", content: [text(words)] }] };
}

/** Headings over the columns and beside each row, and a name too long for a phone's width. */
const TABLE = {
  type: "table",
  content: [
    ["Bread", "Weight", "Price"],
    ["Rye", "750 g", "4.50"],
    ["Wholemealsourdoughwithtoastedseeds", "1 kg", "5.00"],
  ].map((words, row) => ({
    type: "tableRow",
    content: words.map((each, column) =>
      tableCell(row === 0 || column === 0 ? "tableHeader" : "tableCell", each),
    ),
  })),
};

const EVERYTHING = [
  { type: "heading", attrs: { level: 2 }, content: [text("Heading")] },
  { type: "heading", attrs: { level: 3 }, content: [text("Subheading")] },
  { type: "heading", attrs: { level: 4 }, content: [text("Small heading")] },
  {
    type: "paragraph",
    content: [
      text("Words with "),
      text("bold", [{ type: "bold" }]),
      text(", "),
      text("code", [{ type: "code" }]),
      text(" and "),
      text("a link", [{ type: "link", attrs: { href: "https://example.com" } }]),
    ],
  },
  {
    type: "bulletList",
    content: [{ type: "listItem", content: [{ type: "paragraph", content: [text("A point")] }] }],
  },
  {
    type: "orderedList",
    content: [{ type: "listItem", content: [{ type: "paragraph", content: [text("A step")] }] }],
  },
  { type: "blockquote", content: [{ type: "paragraph", content: [text("A quote")] }] },
  { type: "codeBlock", content: [text("some code")] },
  { type: "horizontalRule" },
  TABLE,
  { type: "button", attrs: { href: "https://example.com", label: "A button" } },
];

function section(tone: string) {
  return {
    type: "section",
    attrs: { kind: "intro", preset: "1", tone, align: "center" },
    content: [
      { type: "heading", attrs: { level: 2 }, content: [text(`A ${tone} intro`)] },
      {
        type: "paragraph",
        content: [
          text("Words and "),
          text("a link", [{ type: "link", attrs: { href: "https://example.com" } }]),
        ],
      },
      { type: "button", attrs: { href: "https://example.com", label: `${tone} button` } },
    ],
  };
}

/** Pictures, Picture and text, and Contact & hours with the business details filled in. */
async function pictureContent(page: Page, site: Site) {
  const wide = await upload(page, site, await photo(page, 1600, 900), "wide.jpg");
  const square = await upload(page, site, await photo(page, 800, 800, "#2a6f97"), "square.jpg");
  await page.request.patch(`${site.base}/api/admin/media/${wide.id}`, {
    data: { alt: "The shop from the street", credit: "Photo: Sam Lee" },
  });
  await page.request.patch(`${site.base}/api/admin/media/${square.id}`, {
    data: { decorative: true },
  });
  await page.request.put(`${site.base}/api/admin/settings/business`, {
    data: {
      address: "1 Main Street\nSpringfield",
      phone: "+1 555 010 0200",
      email: "hello@example.com",
      mapUrl: "https://maps.example.com/shop",
      hours: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].map((day) => ({
        day,
        closed: day === "sun",
        opens: "08:00",
        closes: "17:00",
      })),
      hoursNote: "Closed on public holidays",
    },
  });
  return [
    { type: "image", attrs: { mediaId: wide.id, caption: "Our first morning", size: "wide" } },
    {
      type: "section",
      attrs: { kind: "pictureText", preset: "1", tone: "muted", align: "left" },
      content: [
        { type: "image", attrs: { mediaId: square.id } },
        { type: "heading", attrs: { level: 2 }, content: [text("Baked here")] },
        { type: "paragraph", content: [text("Everything comes out of our own oven.")] },
      ],
    },
    {
      type: "section",
      attrs: { kind: "contact", preset: "1", tone: "none", align: "left" },
      content: [{ type: "heading", attrs: { level: 2 }, content: [text("Visit us")] }],
    },
  ];
}

/** A published page holding every kind of content, for checking how it all reads. */
async function richPage(page: Page, site: Site, publish = true) {
  const pictures = await pictureContent(page, site);
  const entry = await createEntry(page, site, { type: "page", title: "Everything" });
  const saved = await (
    await page.request.patch(`${site.base}/api/admin/entries/${entry.id}`, {
      headers: { "If-Match": String(entry.rev) },
      data: {
        doc: {
          type: "doc",
          content: [
            section("none"),
            section("muted"),
            section("accent"),
            ...pictures,
            ...EVERYTHING,
          ],
        },
      },
    })
  ).json();
  if (!publish) return saved;
  return (
    await page.request.post(`${site.base}/api/admin/entries/${entry.id}/publish`, {
      headers: { "If-Match": String(saved.rev) },
      data: {},
    })
  ).json();
}

async function adminScreens(page: Page, site: Site): Promise<[string, string][]> {
  const post = await createEntry(page, site, { title: "A post", publish: true });
  await upload(page, site, await photo(page, 900, 600), "In the library.jpg");
  // So Design has themes to choose between.
  copyTheme(site);
  return [
    ["overview", "/admin/"],
    ["posts", "/admin/posts"],
    ["pages", "/admin/pages"],
    ["editor", `/admin/posts/${post.id}`],
    ["media", "/admin/media"],
    ["site menu", "/admin/menu"],
    ["design", "/admin/design"],
    ["settings: general", "/admin/settings/general"],
    ["settings: business details", "/admin/settings/business"],
    ["settings: search and social", "/admin/settings/search"],
    ["settings: visitor stats", "/admin/settings/stats"],
    ["settings: advanced", "/admin/settings/advanced"],
    ["settings: backups", "/admin/settings/backups"],
    ["settings: site health", "/admin/settings/health"],
    ["people", "/admin/people"],
    ["account", "/admin/account"],
    ["help", "/admin/help"],
    ["put your site online", "/admin/online"],
    ["connect your domain", "/admin/domain"],
    ["an address that isn't anything", "/admin/nothing-here"],
  ];
}

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`in ${colorScheme} mode`, () => {
    test.use({ colorScheme });

    test("setup screens have no accessibility violations", async ({ page, site }) => {
      await page.goto(`${site.base}/admin/setup`);
      await expect(page.getByLabel("Setup code")).toBeVisible();
      await expectNoViolations(page, "code");

      // Only the part after # changes, so the page doesn't load again: the code screen turns
      // into the welcome screen in its own time, and has no heading for a moment in between.
      await page.goto(site.link);
      await expect(page.getByRole("link", { name: /Start a new site/ })).toBeVisible();
      await expectNoViolations(page, "welcome");
      await page.getByRole("link", { name: /Start a new site/ }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByText("Type a name for your site")).toBeVisible();
      await expectNoViolations(page, "name, with an error showing");
      await page.getByLabel("Site name").fill("Rise Bakery");
      await page.getByRole("button", { name: "Continue" }).click();
      await page.getByRole("button", { name: "Suggest a passphrase" }).click();
      await expectNoViolations(page, "account");
      await page.getByLabel("Your name").fill("Sam");
      await page.getByLabel("Email").fill("sam@example.com");
      await page.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByRole("radio", { name: /Blog/ })).toBeVisible();
      await expectNoViolations(page, "starting point");

      await page.goto(`${site.base}/admin/setup/backup`);
      await page.getByRole("button", { name: "Restore this backup" }).click();
      await expect(page.getByText("Choose your backup file.")).toBeVisible();
      await expectNoViolations(page, "start from a backup, with an error showing");
    });

    test("screens for getting in have no accessibility violations", async ({
      page,
      browser,
      signedIn,
    }) => {
      const reply = await page.request.post(`${signedIn.base}/api/admin/people/invites`, {
        data: { email: "ed@example.com", role: "editor" },
      });
      const { token } = await reply.json();
      const context = await browser.newContext({ colorScheme });
      const visitor = await context.newPage();
      await visitor.goto(`${signedIn.base}/admin/invite#${token}`);
      await expect(visitor.getByRole("heading", { name: "Join Rise Bakery" })).toBeVisible();
      await expectNoViolations(visitor, "accepting an invite");
      await visitor.goto(`${signedIn.base}/admin/login/forgot`);
      await expect(visitor.getByRole("link", { name: "Use a recovery code" })).toBeVisible();
      await expectNoViolations(visitor, "forgot password");
      await visitor.getByRole("link", { name: "Use a recovery code" }).click();
      await visitor.getByRole("button", { name: "Continue" }).click();
      await expect(visitor.getByText("Type your email address.")).toBeVisible();
      await expectNoViolations(visitor, "recovery code, with an error showing");
      await visitor.goto(`${signedIn.base}/admin/reset#not-a-real-link-at-all`);
      await expect(visitor.getByRole("heading", { name: "This link can't be used" })).toBeVisible();
      await expectNoViolations(visitor, "a link that can't be used");
      await context.close();
    });

    test("admin screens have no accessibility violations", async ({ page, signedIn }) => {
      // There are a lot of them, and they're all looked at.
      test.setTimeout(90_000);
      for (const [name, path] of await adminScreens(page, signedIn)) {
        await page.goto(`${signedIn.base}${path}`);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoViolations(page, name, { skipFrame: ["overview", "design"].includes(name) });
      }
    });

    test("Overview, Help and the menus have no accessibility violations, whatever's open", async ({
      page,
      signedIn,
    }) => {
      await createEntry(page, signedIn, { title: "Draft" });
      const post = await createEntry(page, signedIn, { title: "Opening day", publish: true });
      const { rev } = await (
        await page.request.get(`${signedIn.base}/api/admin/entries/${post.id}`)
      ).json();
      await page.request.patch(`${signedIn.base}/api/admin/entries/${post.id}`, {
        headers: { "If-Match": String(rev) },
        data: { title: "Opening week" },
      });
      await page.goto(`${signedIn.base}/admin/`);
      await expect(page.getByRole("region", { name: "Recent activity" })).toBeVisible();
      await expectNoViolations(page, "overview, with something in every part");
      await page.getByRole("button", { name: "Hide names" }).click();
      await expectNoViolations(page, "the narrow menu");

      await page.goto(`${signedIn.base}/admin/help`);
      await expect(page.getByRole("heading", { name: "Help", level: 1 })).toBeVisible();
      for (const summary of await page.locator("summary").all()) await summary.click();
      await expect(page.getByRole("link", { name: "Go to Site Health" })).toBeVisible();
      await expectNoViolations(page, "help, with everything open");

      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto(`${signedIn.base}/admin/`);
      await expect(page.getByRole("region", { name: "Recent activity" })).toBeVisible();
      await expectNoViolations(page, "overview on a phone");
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "Menu" })).toBeVisible();
      await expectNoViolations(page, "the menu on a phone");

      // Where the connection isn't private, and the address isn't known.
      const base = signedIn.base.replace("//localhost:", "//rise.localhost:");
      await page.goto(`${base}/admin/login`);
      await expect(
        page.getByRole("region", { name: "This connection isn't private" }),
      ).toBeVisible();
      await expectNoViolations(page, "sign in, over plain http");
    });

    test("account and people have no accessibility violations, whatever's open", async ({
      page,
      browser,
      signedIn,
    }) => {
      const reply = await page.request.post(`${signedIn.base}/api/admin/people/invites`, {
        data: { email: "ed@example.com", role: "editor" },
      });
      const { token } = await reply.json();
      const context = await browser.newContext({ colorScheme });
      const invitee = await context.newPage();
      await invitee.goto(`${signedIn.base}/admin/invite#${token}`);
      await invitee.getByLabel("Your name").fill("Ed Ward");
      await invitee.getByRole("button", { name: "Suggest a passphrase" }).click();
      await invitee.getByRole("button", { name: "Create my account" }).click();
      await expect(invitee.getByRole("heading", { name: "Save your recovery kit" })).toBeVisible();
      await expectNoViolations(invitee, "a new recovery kit");
      await context.close();

      await page.goto(`${signedIn.base}/admin/account`);
      await page.getByText("Change your email").click();
      await page.getByRole("button", { name: "Change email" }).click();
      await page.getByText("Change your password", { exact: true }).click();
      await page.getByRole("button", { name: "Change password" }).click();
      await expect(page.getByText("Type your email address.")).toBeVisible();
      await expectNoViolations(page, "account, with every form open and errors showing");

      await page.goto(`${signedIn.base}/admin/people`);
      await page.getByRole("button", { name: "Make a new-password link" }).click();
      await expect(page.getByLabel("Link for a new password")).toBeVisible();
      await expectNoViolations(page, "people, with a link to send");
      await page.getByRole("button", { name: "Stop them signing in" }).click();
      await expect(page.getByText("Can't sign in for now", { exact: false })).toBeVisible();
      await expectNoViolations(page, "people, with someone kept out");
      await page.getByRole("button", { name: "Let them sign in again" }).click();
      await page.getByRole("button", { name: "Make them the Owner" }).click();
      await expectNoViolations(page, "handing the site over");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Remove", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "Remove Ed Ward?" })).toBeVisible();
      await expectNoViolations(page, "removing someone");
    });

    test("the warning that a site could be lost has no accessibility violations", async ({
      page,
      signedIn,
    }) => {
      await pretendDataIsAtRisk(page, { why: "unnamed", path: "/data", platform: "docker" });
      await page.goto(`${signedIn.base}/admin/`);
      await expect(page.getByRole("region", { name: "Your site could be lost" })).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoViolations(page, "at risk");
    });

    test("something to fix has no accessibility violations, on Overview or Site Health", async ({
      page,
      signedIn,
    }) => {
      await pretendRecoveryIsSet(page);
      await page.goto(`${signedIn.base}/admin/`);
      await expect(page.getByRole("region", { name: "Something needs fixing" })).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoViolations(page, "overview, with something to fix");
      await page.goto(`${signedIn.base}/admin/settings/health`);
      await expect(page.getByRole("region", { name: "Signing in" })).toBeVisible();
      await expectNoViolations(page, "site health, with something to fix");
    });

    test("an update, and how to get it, have no accessibility violations", async ({
      page,
      signedIn,
    }) => {
      await pretendUpdateIsReady(page, { security: true, platform: "docker" });
      await page.goto(`${signedIn.base}/admin/`);
      const notice = page.getByRole("region", { name: "An update with security fixes is ready" });
      await expect(notice).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoViolations(page, "overview, with an update");
      await notice.getByRole("button", { name: "How to update" }).click();
      const dialog = page.getByRole("dialog", { name: "Update to Tend 0.1.1" });
      await dialog.getByText("Show details for your developer").click();
      await expect(dialog.getByText("npm install tendcms@0.1.1")).toBeVisible();
      await expectNoViolations(page, "how to update, with the details");
    });

    test("the editor has no accessibility violations, whatever's open", async ({
      page,
      signedIn,
    }) => {
      const entry = await richPage(page, signedIn);
      await page.goto(`${signedIn.base}/admin/pages/${entry.id}`);
      const body = page.getByRole("textbox", { name: "Text" });
      await expect(body.locator("h4")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoViolations(page, "with every kind of content");

      await openSettings(page);
      await expectNoViolations(page, "with the settings open");

      await page.getByRole("button", { name: "Insert", exact: true }).click();
      await expect(page.getByRole("menu")).toBeVisible();
      await expectNoViolations(page, "with the Insert menu open");
      await page.keyboard.press("Escape");

      await clickInto(body.locator("p").last());
      await page.keyboard.press("End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("/");
      await expect(page.getByRole("listbox")).toBeVisible();
      await expectNoViolations(page, 'with the "/" menu open');
      await page.keyboard.press("Escape");
      await page.keyboard.press("Backspace");

      await page.keyboard.press("Shift+ArrowUp");
      await expect(page.getByRole("button", { name: "Underline" })).toBeVisible();
      await expectNoViolations(page, "with the selection toolbar showing");

      await page.keyboard.press("ControlOrMeta+k");
      await expect(page.getByRole("dialog", { name: "Add a link" })).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoViolations(page, "with the link dialog open");
      await page.keyboard.press("Escape");
    });

    test("publishing has no accessibility violations", async ({ page, signedIn }) => {
      const draft = await createEntry(page, signedIn, { type: "page", title: "A draft" });
      const post = await createEntry(page, signedIn, { title: "Reviewed" });
      await page.request.patch(`${signedIn.base}/api/admin/entries/${post.id}`, {
        headers: { "If-Match": String(post.rev) },
        data: {
          doc: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  text("click here", [{ type: "link", attrs: { href: `entry:${draft.id}` } }]),
                ],
              },
            ],
          },
        },
      });
      await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
      await page.getByRole("button", { name: "Publish post" }).click();
      await expect(page.getByRole("dialog", { name: "Ready to publish?" })).toBeVisible();
      await expectNoViolations(page, "the review");
      await page.getByRole("button", { name: "Publish post now" }).click();
      await expect(page.getByRole("dialog", { name: "Your post is on your site." })).toBeVisible();
      await expectNoViolations(page, "the success screen");
    });

    test("asking for the password again has no accessibility violations", async ({
      page,
      signedIn,
    }) => {
      passwordTypedLongAgo(signedIn);
      await page.goto(`${signedIn.base}/admin/people`);
      await page.getByLabel("Their email").fill("ana@example.com");
      await page.getByRole("button", { name: "Make an invite link" }).click();
      const question = page.getByRole("dialog", { name: "Type your password to carry on" });
      await expect(question).toBeVisible();
      await expectNoViolations(page, "the password again");
      await question.getByRole("button", { name: "Carry on" }).click();
      await expect(question.getByText("Type your password.")).toBeVisible();
      await expectNoViolations(page, "the password again, with nothing typed");
    });

    test("publishing later has no accessibility violations", async ({ page, signedIn }) => {
      const post = await createEntry(page, signedIn, { title: "Later" });
      await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
      await page.getByRole("button", { name: "Publish post" }).click();
      const review = page.getByRole("dialog", { name: "Ready to publish?" });
      await review.getByRole("radio", { name: "Later" }).check();
      await expect(review.getByLabel("Time")).toBeVisible();
      await expectNoViolations(page, "the review, for later");
      await review.getByRole("button", { name: "Schedule post" }).click();
      await expect(
        page.getByRole("dialog", { name: /^Your post goes on your site/ }),
      ).toBeVisible();
      await expectNoViolations(page, "the screen after scheduling");
      await page.getByRole("button", { name: "Keep editing" }).click();
      await expect(page.getByTestId("save-status")).toContainText("Goes on your site");
      await expectNoViolations(page, "a scheduled post");
      await page.goto(`${signedIn.base}/admin/posts?show=scheduled`);
      await expect(page.getByText(/^Goes on /)).toBeVisible();
      await expectNoViolations(page, "the scheduled posts");
    });

    test("preview and History have no accessibility violations", async ({ page, signedIn }) => {
      const post = await createEntry(page, signedIn, { title: "A post", publish: true });
      await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
      await page.getByRole("button", { name: "Preview" }).click();
      await expect(page.frameLocator("iframe").getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoViolations(page, "preview", { skipFrame: true });
      await page.getByRole("button", { name: "Close" }).click();

      await openHistory(page);
      await page
        .getByRole("dialog", { name: "History" })
        .getByRole("button", { name: /Published/ })
        .click();
      await expect(page.frameLocator("iframe").getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoViolations(page, "History", { skipFrame: true });
    });

    test("what's different in a version has no accessibility violations", async ({
      page,
      signedIn,
    }) => {
      const post = await createEntry(page, signedIn, {
        title: "A post",
        body: "Fresh bread every day.",
        publish: true,
      });
      const changed = await page.request.patch(`${signedIn.base}/api/admin/entries/${post.id}`, {
        headers: { "If-Match": String(post.rev) },
        data: {
          title: "A changed post",
          doc: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "Fresh rolls every day." }] },
              { type: "paragraph", content: [{ type: "text", text: "Closed on Mondays." }] },
            ],
          },
        },
      });
      expect(changed.status()).toBe(200);
      await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
      await openHistory(page);
      const history = page.getByRole("dialog", { name: "History" });
      await history.getByRole("button", { name: /Published/ }).click();
      await history.getByRole("button", { name: "What's different" }).click();
      await expect(history.locator("del").first()).toBeVisible();
      await expectNoViolations(page, "History, what's different");
    });

    test("bringing in content has no accessibility violations", async ({ page, signedIn }) => {
      const post = await createEntry(page, signedIn, { title: "Brought back", publish: true });
      const zip = await page.request.get(`${signedIn.base}/api/admin/exports/download`);
      expect(zip.status()).toBe(200);
      const path = join(signedIn.folder, "content.zip");
      writeFileSync(path, await zip.body());
      const entry = `${signedIn.base}/api/admin/entries/${post.id}`;
      await page.request.post(`${entry}/trash`, { data: {} });
      expect((await page.request.delete(entry, { data: {} })).status()).toBe(204);

      await page.goto(`${signedIn.base}/admin/settings/backups`);
      await expect(page.getByRole("heading", { name: "Bring in content" })).toBeVisible();
      await expectNoViolations(page, "settings: your content");
      await page.getByLabel("Content file").setInputFiles(path);
      await page.getByRole("button", { name: "Look at what's in it…" }).click();
      const dialog = page.getByRole("dialog", { name: /^Bring in what's in content\.zip/ });
      await expect(dialog.getByText("Adds 1 post.")).toBeVisible();
      await expectNoViolations(page, "what's in a file of content");
    });

    test("the Trash and toasts have no accessibility violations", async ({ page, signedIn }) => {
      const post = await createEntry(page, signedIn, { title: "Binned", publish: true });
      await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
      await openSettings(page);
      await page.getByRole("button", { name: "Move to Trash" }).click();
      await expect(page.getByText("Moved to the Trash")).toBeVisible();
      await expectNoViolations(page, "a toast");
      await page.getByRole("button", { name: /^Trash/ }).click();
      await expect(page.getByRole("button", { name: "Delete forever" })).toBeVisible();
      await expectNoViolations(page, "the Trash");
      await page.getByRole("button", { name: "Delete forever" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expectNoViolations(page, "the confirmation");
    });

    test("every kind of content reads well on the public site", async ({ page, signedIn }) => {
      const entry = await richPage(page, signedIn);
      await page.goto(`${signedIn.base}${entry.url}`);
      await expect(page.getByRole("link", { name: "accent button" })).toBeVisible();
      await expectNoViolations(page, "a page with everything");
    });

    test("the sign-in screens have no accessibility violations", async ({ page, signedIn }) => {
      await page.goto(`${signedIn.base}/admin/`);
      await page.getByRole("button", { name: "Sign out" }).click();
      await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
      await expectNoViolations(page, "sign in");
      await page.getByRole("link", { name: "Forgot password?" }).click();
      await expect(page.getByRole("heading", { name: "Forgot your password?" })).toBeVisible();
      await expectNoViolations(page, "forgot password");
    });

    test("the public site has no accessibility violations", async ({ page, signedIn }) => {
      const post = await createEntry(page, signedIn, {
        title: "A post",
        body: "Some words.",
        publish: true,
      });
      const tag = await (
        await page.request.post(`${signedIn.base}/api/admin/tags`, { data: { name: "News" } })
      ).json();
      const tagged = await createEntry(page, signedIn, { title: "Tagged", body: "Words." });
      await page.request.patch(`${signedIn.base}/api/admin/entries/${tagged.id}`, {
        headers: { "If-Match": String(tagged.rev) },
        data: { tagIds: [tag.id] },
      });
      await page.request.post(`${signedIn.base}/api/admin/entries/${tagged.id}/publish`, {
        headers: { "If-Match": String(tagged.rev + 1) },
        data: {},
      });
      const pictures = await richPage(page, signedIn);
      for (const path of [
        "/",
        "/contact",
        "/blog",
        post.url as string,
        pictures.url as string,
        "/tag/news",
        "/does-not-exist",
      ]) {
        await page.goto(`${signedIn.base}${path}`);
        await expectNoViolations(page, path);
      }
    });

    test("the Coming soon page has no accessibility violations", async ({
      page,
      signedIn,
      browser,
    }) => {
      await page.request.put(`${signedIn.base}/api/admin/settings/visibility`, {
        data: { mode: "coming_soon" },
      });
      const stranger = await (await browser.newContext({ colorScheme })).newPage();
      await stranger.goto(`${signedIn.base}/`);
      await expect(stranger.getByText("This site is coming soon.")).toBeVisible();
      await expectNoViolations(stranger, "coming soon");
    });

    test("asking for the site's password has no accessibility violations, here or in Settings", async ({
      page,
      signedIn,
      browser,
    }) => {
      await page.goto(`${signedIn.base}/admin/settings/general`);
      await page.getByRole("radio", { name: /Anyone with the password/ }).check();
      await expect(page.getByLabel("Password for visitors")).toBeVisible();
      await expectNoViolations(page, "settings with a password");
      await page.request.put(`${signedIn.base}/api/admin/settings/visibility`, {
        data: { mode: "password", password: "bread-and-butter" },
      });
      const stranger = await (await browser.newContext({ colorScheme })).newPage();
      await stranger.goto(`${signedIn.base}/`);
      await expect(stranger.getByText("This site needs a password.")).toBeVisible();
      await expectNoViolations(stranger, "password");
      await stranger.getByLabel("Password").fill("bread-and-jam");
      await stranger.getByRole("button", { name: "Open the site" }).click();
      await expect(stranger.getByRole("alert")).toBeVisible();
      await expectNoViolations(stranger, "password, after a wrong one");
    });

    test("Media's details and the picture dialogs have no accessibility violations", async ({
      page,
      signedIn,
    }) => {
      await upload(page, signedIn, await photo(page, 900, 600), "Counter.jpg");
      await page.goto(`${signedIn.base}/admin/media`);
      await page.getByRole("button", { name: /Counter\.jpg/ }).click();
      await expect(page.getByRole("dialog", { name: "Counter.jpg" })).toBeVisible();
      await expectNoViolations(page, "media details");
      await page.getByRole("button", { name: "Close" }).click();

      const post = await createEntry(page, signedIn, { title: "Pictures", body: "" });
      await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
      await page.getByRole("button", { name: "Insert", exact: true }).click();
      await page.getByRole("menuitem", { name: "Image" }).click();
      await expect(page.getByRole("dialog", { name: "Add an image" })).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expectNoViolations(page, "image picker");
      await page
        .getByRole("dialog", { name: "Add an image" })
        .getByRole("button", { name: /Counter/ })
        .click();
      await expect(page.getByRole("dialog", { name: "Describe this image" })).toBeVisible();
      await expectNoViolations(page, "describe this image");
    });
  });
}

test.describe("at phone widths", () => {
  const UNBROKEN = "averyveryverylongwordwithnospaces".repeat(4);

  test("long unbroken names don't force sideways scrolling, even at 320 px", async ({
    page,
    signedIn,
  }) => {
    const post = await createEntry(page, signedIn, {
      title: UNBROKEN,
      body: UNBROKEN,
      publish: true,
    });
    const about = await createEntry(page, signedIn, {
      type: "page",
      title: UNBROKEN,
      publish: true,
    });
    const rich = await richPage(page, signedIn);
    await upload(page, signedIn, await photo(page, 900, 600), `${UNBROKEN}.jpg`);
    const theme = copyTheme(signedIn);
    writeFileSync(join(theme, "theme.json"), JSON.stringify({ name: UNBROKEN.slice(0, 60) }));
    await page.setViewportSize({ width: 320, height: 640 });
    for (const path of [
      "/admin/",
      "/admin/posts",
      "/admin/pages",
      `/admin/posts/${post.id}`,
      "/admin/media",
      "/admin/menu",
      "/admin/design",
      "/admin/settings/general",
      "/admin/settings/business",
      "/admin/settings/search",
      "/admin/settings/stats",
      "/admin/settings/advanced",
      "/admin/settings/backups",
      "/admin/settings/health",
      "/admin/people",
      "/admin/account",
      "/admin/help",
      "/admin/online",
      "/admin/domain",
      "/",
      "/blog",
      "/contact",
      post.url as string,
      about.url as string,
      rich.url as string,
    ]) {
      await page.goto(`${signedIn.base}${path}`);
      await page.waitForLoadState("networkidle");
      await expectNoSidewaysScrolling(page, path);
    }

    await pretendDataIsAtRisk(page, {
      why: "unmounted",
      path: `/${UNBROKEN}`,
      platform: "docker",
    });
    await page.goto(`${signedIn.base}/admin/`);
    await expect(page.getByRole("region", { name: "Your site could be lost" })).toBeVisible();
    await expectNoSidewaysScrolling(page, "the warning that a site could be lost");
  });

  /** Links inside written text are exempt in WCAG, because they sit among the words. */
  async function tooSmallTargets(page: Page) {
    return page.evaluate(() =>
      [...document.querySelectorAll("a, button, select, summary")]
        .filter((element) => !element.closest(".tend-prose a, .tend-prose :is(p, li) a"))
        .map((element) => {
          const box = element.getBoundingClientRect();
          // A link can be laid over the whole row it's in, which its own box doesn't show.
          const over = getComputedStyle(element, "::after");
          const spread = over.position === "absolute" && over.content !== "none";
          const size = (own: number, whole: string) =>
            spread && own > 0 ? Math.max(own, Number.parseFloat(whole)) : own;
          const width = size(box.width, over.width);
          const height = size(box.height, over.height);
          const hidden = getComputedStyle(element).visibility === "hidden";
          return { text: element.textContent, width, height, hidden };
        })
        .filter(({ width, height, hidden }) => !hidden && width > 0 && (width < 44 || height < 44)),
    );
  }

  test("everything tappable in the admin is at least 44 px", async ({ page, signedIn }) => {
    const post = await createEntry(page, signedIn, { title: "A post", publish: true });
    await page.setViewportSize({ width: 375, height: 812 });
    await upload(page, signedIn, await photo(page, 900, 600), "Counter.jpg");
    for (const path of [
      "/admin/",
      "/admin/posts",
      `/admin/posts/${post.id}`,
      "/admin/media",
      "/admin/menu",
      "/admin/design",
      "/admin/settings/general",
      "/admin/settings/business",
      "/admin/settings/search",
      "/admin/settings/stats",
      "/admin/settings/advanced",
      "/admin/settings/backups",
      "/admin/settings/health",
      "/admin/pages",
      "/admin/people",
      "/admin/account",
      "/admin/help",
      "/admin/online",
      "/admin/domain",
    ]) {
      await page.goto(`${signedIn.base}${path}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect(await tooSmallTargets(page), path).toEqual([]);
    }
  });

  test("the screens for getting in fit at 320 px, and everything tappable is 44 px", async ({
    page,
    browser,
    newSite,
    signedIn,
  }) => {
    const invite = await page.request.post(`${signedIn.base}/api/admin/people/invites`, {
      data: { email: `${UNBROKEN}@example.com`, role: "editor" },
    });
    const { token } = await invite.json();
    const context = await browser.newContext({ viewport: { width: 320, height: 640 } });
    const visitor = await context.newPage();
    for (const url of [
      `${signedIn.base}/admin/login`,
      `${signedIn.base}/admin/login/forgot`,
      `${signedIn.base}/admin/recover`,
      `${signedIn.base}/admin/reset#not-a-real-link-at-all`,
      `${signedIn.base}/admin/invite#${token}`,
      `${newSite.base}/admin/setup`,
      newSite.link,
      `${newSite.base}/admin/setup/name`,
      `${newSite.base}/admin/setup/backup`,
    ]) {
      await visitor.goto("about:blank");
      await visitor.goto(url);
      await expect(visitor.getByRole("heading", { level: 1 })).toBeVisible();
      await visitor.waitForLoadState("networkidle");
      await expectNoSidewaysScrolling(visitor, url);
      expect(await tooSmallTargets(visitor), url).toEqual([]);
    }
    await context.close();
  });

  test("the editor's controls are all at least 44 px, on a page with everything", async ({
    page,
    signedIn,
  }) => {
    const entry = await richPage(page, signedIn);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`${signedIn.base}/admin/pages/${entry.id}`);
    await expect(page.getByRole("textbox", { name: "Text" }).locator("h4")).toBeVisible();
    expect(await tooSmallTargets(page), "editor").toEqual([]);
    await openSettings(page);
    expect(await tooSmallTargets(page), "settings").toEqual([]);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Insert", exact: true }).click();
    expect(await tooSmallTargets(page), "Insert menu").toEqual([]);
    await page.keyboard.press("Escape");

    await page
      .getByRole("button", { name: "Publish changes" })
      .or(page.getByRole("button", { name: "Published" }))
      .first()
      .focus();
    await openHistory(page);
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(await tooSmallTargets(page), "History").toEqual([]);
  });

  test("the editor's screens fit at 320 px, with long words in them", async ({
    page,
    signedIn,
  }) => {
    const post = await createEntry(page, signedIn, {
      title: UNBROKEN,
      body: UNBROKEN,
      publish: true,
    });
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
    await page.waitForLoadState("networkidle");
    await openSettings(page);
    await expectNoSidewaysScrolling(page, "settings open");
    await page.keyboard.press("Escape");

    const body = page.getByRole("textbox", { name: "Text" });
    await clickInto(body);
    await page.keyboard.press("End");
    await page.keyboard.type(" more");
    await expect(page.getByRole("button", { name: "Publish changes" })).toBeVisible();
    await page.getByRole("button", { name: "Publish changes" }).click();
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expectNoSidewaysScrolling(page, "preview");
    await page.getByRole("button", { name: "Close" }).click();

    await openHistory(page);
    await expect(page.getByRole("dialog")).toBeVisible();
    await expectNoSidewaysScrolling(page, "History");
    await page.getByRole("button", { name: "Close" }).click();

    await body.click();
    await page.keyboard.type(" and more");
    await expect(page.getByRole("button", { name: "Discard changes" })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.getByRole("dialog", { name: "Add a link" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expectNoSidewaysScrolling(page, "link dialog");
  });
});
