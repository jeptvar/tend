import type { Locator, Page } from "@playwright/test";
import {
  clickInto,
  createEntry,
  expect,
  OWNER,
  openSettings,
  photo,
  readEntry,
  type Site,
  test,
  upload,
} from "./fixtures.ts";

// The admin's look, as far as it does something: what's written looks as it will on the site,
// there's room for what's needed on any window, and lists and choices show what they're about.

const body = (page: Page) => page.getByRole("textbox", { name: "Text" });
const title = (page: Page) => page.getByLabel("Title", { exact: true });
const saveStatus = (page: Page) => page.getByTestId("save-status");
const text = (value: string) => ({ type: "text", text: value });
const heading = (value: string) => ({
  type: "heading",
  attrs: { level: 2 },
  content: [text(value)],
});
const paragraph = (value: string) => ({ type: "paragraph", content: [text(value)] });

async function patch(page: Page, site: Site, entry: { id: string; rev: number }, data: object) {
  const reply = await page.request.patch(`${site.base}/api/admin/entries/${entry.id}`, {
    headers: { "If-Match": String(entry.rev) },
    data,
  });
  expect(reply.status()).toBe(200);
}

async function setDesign(page: Page, site: Site, theme: Record<string, string>): Promise<void> {
  const { value } = await (await page.request.get(`${site.base}/api/admin/design`)).json();
  const reply = await page.request.put(`${site.base}/api/admin/design`, {
    data: { ...value, theme: { ...value.theme, ...theme } },
  });
  expect(reply.status()).toBe(200);
}

/** A picture in Media that's been described. */
async function describedPhoto(page: Page, site: Site, name: string, color?: string) {
  const picture = await upload(page, site, await photo(page, 1200, 800, color), `${name}.jpg`);
  await page.request.patch(`${site.base}/api/admin/media/${picture.id}`, { data: { alt: name } });
  return picture;
}

/** A drawing on nothing, as a logo is: a disc with clear corners, marked as decoration. */
async function logo(page: Page, site: Site, name: string) {
  if (page.url() === "about:blank") await page.goto("data:text/html,<title>x</title>");
  const base64 = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 400, height: 400 });
    const context = canvas.getContext("2d") as CanvasRenderingContext2D;
    context.fillStyle = "#1f6f4a";
    context.beginPath();
    context.arc(200, 200, 180, 0, Math.PI * 2);
    context.fill();
    return canvas.toDataURL("image/png").split(",")[1] as string;
  });
  const picture = await upload(page, site, Buffer.from(base64, "base64"), `${name}.png`);
  await page.request.patch(`${site.base}/api/admin/media/${picture.id}`, {
    data: { decorative: true },
  });
  return picture;
}

/** Sets a site up with nothing on it but its homepage: no posts, and nothing in Media. */
async function startBlank(page: Page, site: Site): Promise<void> {
  const reply = await page.request.post(`${site.base}/api/auth/setup`, {
    data: {
      code: site.code,
      site: { name: "Rise Bakery", tagline: "", locale: "en", timezone: "UTC" },
      owner: OWNER,
      starter: "blank",
    },
  });
  expect(reply.status()).toBe(201);
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const boxes = (all: Locator): Promise<Box[]> =>
  all.evaluateAll((elements) =>
    elements.map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x: Math.round(x), y: Math.round(y), width, height };
    }),
  );

/** The boxes that share a top, as rows from the top down. */
function inRows(all: Box[]): Box[][] {
  const rows = new Map<number, Box[]>();
  for (const box of all) rows.set(box.y, [...(rows.get(box.y) ?? []), box]);
  return [...rows.entries()].sort(([a], [b]) => a - b).map(([, row]) => row);
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** A phone's page has 16 px each side, and a strip of tabs 4 px inside its own edge. */
const PHONE_EDGE = 16 + 4;

/**
 * That these take more than one row of a phone this wide, each row filled from one edge to
 * the other, with every one of them big enough to press and nothing scrolling sideways.
 */
async function expectFilledRows(page: Page, parts: Locator, width: number): Promise<void> {
  const where = `${new URL(page.url()).pathname} at ${width} px`;
  await expect(parts.first(), where).toBeVisible();
  const rows = inRows(await boxes(parts));
  expect(rows.length, where).toBeGreaterThan(1);
  for (const row of rows) {
    const first = row[0] as Box;
    const last = row.at(-1) as Box;
    expect(first.x, where).toBeLessThanOrEqual(PHONE_EDGE + 1);
    expect(last.x + last.width, where).toBeGreaterThanOrEqual(width - PHONE_EDGE - 1);
    for (const box of row) expect(box.height, where).toBeGreaterThanOrEqual(44);
  }
  expect(await sideways(page), where).toBeLessThanOrEqual(0);
}

test.describe("what's being written", () => {
  test("is in the site's own fonts and colour", async ({ page, signedIn }) => {
    await setDesign(page, signedIn, { accent: "#8a4b1f", fonts: "classic" });
    const post = await createEntry(page, signedIn, { title: "Rye" });
    await patch(page, signedIn, post, {
      doc: {
        type: "doc",
        content: [heading("On Fridays"), { type: "button", attrs: { href: "/x", label: "Order" } }],
      },
    });
    await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
    for (const words of [title(page), body(page).locator("h2")]) {
      await expect(words).toHaveCSS("font-family", /^Fraunces/);
      await expect(words).toHaveCSS("font-weight", "560");
    }
    await expect(page.getByRole("button", { name: 'Edit "Order" button' })).toHaveCSS(
      "background-color",
      "rgb(138, 75, 31)",
    );
    // Really there, from the site itself.
    await expect
      .poll(() => page.evaluate(() => document.fonts.check("560 40px Fraunces", "Rye")))
      .toBe(true);
  });

  test("has a title that shows all of itself, and is one line however it's pasted", async ({
    page,
    signedIn,
  }) => {
    const post = await createEntry(page, signedIn, { title: "Short", body: "" });
    await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
    const height = async () => (await title(page).boundingBox())?.height ?? 0;
    const short = await height();
    await title(page).fill("A title that goes on for a good while ".repeat(5).trim());
    expect(await height()).toBeGreaterThan(short * 1.8);
    // No line of it is out of sight. A letter may reach a little past its own.
    const hidden = () =>
      title(page).evaluate((element) => element.scrollHeight - element.clientHeight);
    expect(await hidden()).toBeLessThan(10);

    await title(page).fill("Open again\r\n  from Monday");
    await expect(title(page)).toHaveValue("Open again from Monday");
    await title(page).press("Enter");
    await expect(body(page)).toBeFocused();
    await expect(title(page)).toHaveValue("Open again from Monday");
  });

  test("leaves the Enter that accepts a suggested word to the keyboard suggesting it", async ({
    page,
    signedIn,
  }) => {
    const post = await createEntry(page, signedIn, { title: "Bread", body: "" });
    await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
    await openSettings(page);
    const tags = page.getByLabel("Tags", { exact: true });
    // Most browsers send it while the word is being put together, and Safari just after.
    const accept = async (box: typeof tags) => {
      for (const isComposing of [true, false]) {
        await box.dispatchEvent("keydown", { key: "Enter", keyCode: 229, isComposing });
      }
      // Anywhere else the keyboard could go to is gone to by now.
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      await expect(box).toBeFocused();
    };
    await title(page).fill("パンの店");
    await accept(title(page));
    await title(page).press("Enter");
    await expect(body(page)).toBeFocused();
    // In Safari, Tiptap focuses the writing at once and again a frame later. Tags waits for that
    // frame, or the second focus takes the keyboard back from it.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );

    await tags.fill("ライ麦");
    await accept(tags);
    await expect(tags).toHaveValue("ライ麦");
    await tags.press("Enter");
    await expect(page.getByRole("button", { name: "Remove tag ライ麦" })).toBeVisible();
    await expect(tags).toHaveValue("");
  });

  test("has its styles in a menu that says which it is", async ({ page, signedIn }) => {
    const post = await createEntry(page, signedIn, { title: "Hours", body: "" });
    await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
    await body(page).click();
    await page.keyboard.type("Opening times");
    await page.getByRole("button", { name: "Text style: Text" }).click();
    await expect(page.getByRole("menuitemradio", { name: "Text" })).toBeFocused();
    await page.getByRole("menuitemradio", { name: "Subheading" }).click();
    await expect(body(page).locator("h3")).toHaveText("Opening times");
    const style = page.getByRole("button", { name: "Text style: Subheading" });
    await style.click();
    await expect(page.getByRole("menuitemradio", { name: "Subheading" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.getByRole("menuitemradio", { name: "Text", exact: true }).click();
    await expect(body(page).locator("h3")).toHaveCount(0);

    const list = page.getByRole("button", { name: "Bulleted list" });
    await list.click();
    await expect(list).toHaveAttribute("aria-pressed", "true");
    await expect(body(page).locator("ul")).toHaveText("Opening times");
    await expect(body(page)).toBeFocused();
  });

  test("shows a Big intro's photo where it'll be, with the words still easy to change", async ({
    page,
    signedIn,
  }) => {
    const first = await describedPhoto(page, signedIn, "Loaves");
    const second = await describedPhoto(page, signedIn, "Oven", "#335577");
    const entry = await createEntry(page, signedIn, { type: "page", title: "Welcome" });
    await patch(page, signedIn, entry, {
      doc: {
        type: "doc",
        content: [
          {
            type: "section",
            attrs: { kind: "intro", preset: "1", tone: "accent", align: "left" },
            content: [heading("Bread that takes its time"), paragraph("Every morning.")],
          },
        ],
      },
    });
    await page.goto(`${signedIn.base}/admin/pages/${entry.id}`);
    const layout = page.getByRole("radiogroup", { name: "Layout" });
    const layouts = () =>
      layout
        .getByRole("radio")
        .evaluateAll((all) => all.map((each) => each.getAttribute("aria-label")));
    await expect.poll(layouts).toEqual(["Standard", "Tall"]);
    await page.getByRole("button", { name: "Add a photo" }).click();
    await page
      .getByRole("dialog", { name: "Add an image" })
      .getByRole("button", { name: "Loaves" })
      .click();
    await expect(body(page)).toBeFocused();
    const image = body(page).locator("img").first();
    await expect(image).toHaveAttribute("alt", "Loaves");
    await expect.poll(layouts).toEqual(["Photo beside the words", "Photo behind the words"]);
    await expect(page.getByRole("button", { name: "Add a photo" })).toHaveCount(0);

    const words = body(page).locator("h2");
    const box = async (what: typeof words) =>
      (await what.boundingBox()) as { x: number; y: number; width: number; height: number };
    // Beside them: neither is on the other.
    expect((await box(words)).x + (await box(words)).width).toBeLessThanOrEqual(
      (await box(image)).x,
    );
    await layout.getByRole("radio", { name: "Photo behind the words" }).check();
    await expect
      .poll(async () => {
        const [inner, outer] = [await box(words), await box(image)];
        return (
          inner.x > outer.x &&
          inner.y > outer.y &&
          inner.x + inner.width < outer.x + outer.width &&
          inner.y + inner.height < outer.y + outer.height
        );
      })
      .toBe(true);
    // The words are in front, so they're what a press lands on.
    await clickInto(words, { position: { x: 12, y: 12 } });
    await page.keyboard.press("Home");
    await page.keyboard.type("Good ");
    await expect(words).toHaveText("Good Bread that takes its time");

    // Another photo takes its place, with the words as they were.
    await image.hover({ position: { x: 720, y: 200 } });
    await page.getByRole("button", { name: "Change image" }).click();
    await page
      .getByRole("dialog", { name: "Add an image" })
      .getByRole("button", { name: "Oven" })
      .click();
    await expect(image).toHaveAttribute("alt", "Oven");
    await expect(saveStatus(page)).toHaveText("Saved", { timeout: 5000 });
    const saved = await readEntry(page, signedIn, entry.id);
    const [section] = saved.data.doc.content;
    expect(section.attrs).toMatchObject({ kind: "intro", preset: "2" });
    expect(section.content[0].attrs.mediaId).toBe(second.id);
    expect(second.id).not.toBe(first.id);
    expect(JSON.stringify(section)).toContain("Good Bread that takes its time");
  });
});

test.describe("a post's settings", () => {
  test("are beside it where there's room, until someone hides them", async ({ page, signedIn }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const post = await createEntry(page, signedIn, { title: "Rye", body: "On Fridays." });
    await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
    const panel = page.getByRole("complementary", { name: "Post settings" });
    const toggle = page.getByRole("button", { name: "Post settings" });
    await expect(panel.getByLabel("Summary")).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await toggle.click();
    await expect(panel).toHaveCount(0);
    await page.reload();
    await expect(body(page)).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(panel).toHaveCount(0);
    await toggle.click();
    await expect(panel.getByLabel("Page address")).toBeVisible();
  });

  test("are a drawer where there isn't, which gives focus back", async ({ page, signedIn }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    const post = await createEntry(page, signedIn, { title: "Rye", body: "On Fridays." });
    await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
    const toggle = page.getByRole("button", { name: "Post settings" });
    await expect(toggle).toBeVisible();
    await expect(page.getByLabel("Summary")).toHaveCount(0);
    await toggle.focus();
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Post settings" });
    await drawer.getByLabel("Summary").fill("Dark, with caraway");
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(toggle).toBeFocused();
    await expect(saveStatus(page)).toHaveText("Saved", { timeout: 5000 });
    expect((await readEntry(page, signedIn, post.id)).data.summary).toBe("Dark, with caraway");
  });

  test("make way for a choice that has to be made on the page", async ({ page, signedIn }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    const post = await createEntry(page, signedIn, { title: "Rye", body: "On Fridays." });
    await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
    await expect(body(page)).toBeVisible();
    await openSettings(page);
    // Someone else saves it meanwhile.
    await patch(page, signedIn, post, { title: "Rye and wheat" });
    await page.getByLabel("Summary").fill("Dark, with caraway");
    await expect(page.getByText("Choose which version to carry on with.")).toBeVisible({
      timeout: 8000,
    });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Use this one" }).click();
    await expect(saveStatus(page)).toHaveText("Saved", { timeout: 5000 });
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the tools are at the bottom, above the keyboard, and their menu fits", async ({
    page,
    signedIn,
  }) => {
    const post = await createEntry(page, signedIn, { title: "Rye", body: "On Fridays." });
    await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
    const tools = page.locator(".tend-tools");
    const bottom = async () => {
      const box = await tools.boundingBox();
      return Math.round((box?.y ?? 0) + (box?.height ?? 0));
    };
    await expect(tools).toBeVisible();
    expect(await bottom()).toBe(844);
    // Every tool is on the screen.
    for (const button of await tools.getByRole("button").all()) {
      const box = await button.boundingBox();
      expect((box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 0) <= 390).toBe(true);
    }

    await page.getByRole("button", { name: "Insert", exact: true }).click();
    const menu = await page.getByRole("menu").boundingBox();
    expect(menu?.y ?? -1).toBeGreaterThanOrEqual(0);
    expect((menu?.x ?? -1) >= 0 && (menu?.x ?? 0) + (menu?.width ?? 0) <= 390).toBe(true);
    await page.keyboard.press("Escape");

    // As a keyboard that covers the bottom of the window leaves it.
    await page.evaluate(() => {
      const view = window.visualViewport as VisualViewport;
      Object.defineProperty(view, "height", { configurable: true, value: 500 });
      view.dispatchEvent(new Event("resize"));
    });
    await expect.poll(bottom).toBe(500);
  });

  test("Publish, Preview and the settings are in reach, and History in the settings", async ({
    page,
    signedIn,
  }) => {
    const post = await createEntry(page, signedIn, { title: "Rye", body: "On Fridays." });
    await page.goto(`${signedIn.base}/admin/posts/${post.id}`);
    for (const name of ["Publish post", "Preview", "Post settings"]) {
      const box = await page.getByRole("button", { name }).boundingBox();
      expect((box?.y ?? 99) + (box?.height ?? 0), name).toBeLessThanOrEqual(60);
      expect((box?.x ?? 0) + (box?.width ?? 999), name).toBeLessThanOrEqual(390);
    }
    await openSettings(page);
    await page
      .getByRole("dialog", { name: "Post settings" })
      .getByRole("button", { name: "History" })
      .click();
    await expect(page.getByRole("dialog", { name: "History" })).toBeVisible();
  });
});

test.describe("the rest of the admin", () => {
  test("greets whoever it is, by the time of day", async ({ page, signedIn }) => {
    for (const [hour, greeting] of [
      [8, "Good morning, Sam"],
      [14, "Good afternoon, Sam"],
      [21, "Good evening, Sam"],
    ] as const) {
      await page.clock.setFixedTime(new Date(2026, 10, 25, hour, 5));
      await page.goto(`${signedIn.base}/admin/`);
      await expect(page.getByRole("heading", { name: greeting, level: 1 })).toBeVisible();
    }
  });

  test("a Private site's own pictures are in what shows the site, and sharp", async ({
    page,
    signedIn,
  }) => {
    await page.request.put(`${signedIn.base}/api/admin/settings/visibility`, {
      data: { mode: "private" },
    });
    const { entries } = await (
      await page.request.get(`${signedIn.base}/api/admin/entries?type=page`)
    ).json();
    const home = entries.find((entry: { isHome: boolean }) => entry.isHome);
    for (const path of ["/admin/", "/admin/design", `/admin/pages/${home.id}`]) {
      await page.goto(`${signedIn.base}${path}`);
      if (path.includes("pages")) await page.getByRole("button", { name: "Preview" }).click();
      const picture = page.frameLocator("iframe").last().locator("img").first();
      // Each size is only made now, and a page that's changed takes the place of the one before.
      await expect(async () => {
        const { natural, file, shown } = await picture.evaluate((element) => {
          const image = element as HTMLImageElement;
          return {
            natural: image.naturalWidth,
            file: Number(image.currentSrc.match(/(\d+)\.webp/)?.[1]),
            shown: image.getBoundingClientRect().width,
          };
        });
        expect(natural, path).toBeGreaterThan(0);
        expect(shown, path).toBeGreaterThan(900);
        // Safari picks one as it starts on the page, so the frame has to have its size by then.
        expect(file, path).toBeGreaterThanOrEqual(shown);
      }).toPass({ timeout: 15_000 });
    }
  });

  test("a post's picture and first words are in its row, and all of it leads there", async ({
    page,
    signedIn,
  }) => {
    const picture = await describedPhoto(page, signedIn, "Loaves");
    const post = await createEntry(page, signedIn, { title: "Rye" });
    await patch(page, signedIn, post, {
      doc: {
        type: "doc",
        content: [
          { type: "image", attrs: { mediaId: picture.id } },
          paragraph("Dark, with caraway."),
        ],
      },
    });
    await page.goto(`${signedIn.base}/admin/posts`);
    const row = page.locator("[data-entry-row]").filter({ hasText: "Rye" });
    await expect(row).toContainText("Dark, with caraway.");
    const loaded = () =>
      row.locator("img").evaluate((image) => (image as HTMLImageElement).naturalWidth);
    await expect.poll(loaded).toBeGreaterThan(0);
    // Not the words: on the picture.
    await row.click({ position: { x: 40, y: 40 } });
    await expect(title(page)).toHaveValue("Rye");
  });

  test("what's chosen can be told in high contrast, which has no backgrounds", async ({
    page,
    signedIn,
    browserName,
  }) => {
    test.skip(browserName === "webkit", "It's Windows', and Safari has none of it.");
    await page.emulateMedia({ forcedColors: "active" });
    await page.goto(`${signedIn.base}/admin/design`);
    const border = (what: Locator) =>
      what.evaluate((element) => getComputedStyle(element).borderTopWidth);
    const blue = page.getByRole("button", { name: "Blue" });
    await blue.click();
    await expect(blue).toHaveAttribute("aria-pressed", "true");
    expect(await border(blue)).toBe("3px");
    expect(await border(page.getByRole("button", { name: "Green" }))).toBe("0px");
    // The colours to choose from still are.
    await expect(blue.locator("span")).toHaveCSS("background-color", "rgb(36, 81, 184)");
    // A choice that's drawn has its radio button as well.
    const fonts = page.getByRole("radio", { name: "Classic" });
    await expect(fonts).toHaveCSS("opacity", "1");
    expect((await fonts.boundingBox())?.width).toBeLessThan(30);

    // A list has its parts once there's something in it.
    await createEntry(page, signedIn, { title: "Rye" });
    await page.goto(`${signedIn.base}/admin/posts`);
    expect(await border(page.getByRole("button", { name: /^All/ }))).toBe("3px");
    expect(await border(page.getByRole("button", { name: /^Drafts/ }))).toBe("0px");
    expect(await border(page.getByRole("link", { name: "Posts" }))).toBe("3px");
    expect(await border(page.getByRole("link", { name: "Pages" }))).toBe("0px");
  });

  test("Design's choices look like what they choose", async ({ page, signedIn }) => {
    await page.goto(`${signedIn.base}/admin/design`);
    const accent = page.getByRole("textbox", { name: "Accent colour", exact: true });
    const blue = page.getByRole("button", { name: "Blue" });
    await blue.click();
    await expect(accent).toHaveValue("#2451b8");
    await expect(blue).toHaveAttribute("aria-pressed", "true");

    const sample = (value: string) => page.locator(`[data-font-choice="${value}"]`);
    await expect(sample("classic")).toHaveCSS("font-family", /^Fraunces/);
    await expect(sample("friendly")).toHaveCSS("font-family", /^Nunito/);
    await expect(sample("clean")).toHaveCSS("font-family", /system-ui/);
    // Once Classic is the site's, the others still look like themselves.
    await page.getByRole("radio", { name: "Classic" }).check();
    await page.getByRole("button", { name: "Save design" }).click();
    await expect(page.getByText("Design saved.")).toBeVisible();
    await page.reload();
    await expect(sample("friendly")).toHaveCSS("font-family", /^Nunito/);
    await expect(sample("clean")).toHaveCSS("font-family", /system-ui/);
  });
});

test.describe("a list with nothing in it", () => {
  test("says what goes there and starts the first one, with no parts to choose between", async ({
    page,
    site,
  }) => {
    await startBlank(page, site);
    await page.goto(`${site.base}/admin/posts`);
    await expect(page.getByRole("heading", { name: "No posts yet", level: 2 })).toBeVisible();
    await expect(page.getByText("What's new: each post has a date")).toBeVisible();
    await expect(page.getByRole("button", { name: /^All/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Write your first post" }).click();
    await expect(title(page)).toBeFocused();
    expect(page.url()).toContain("/admin/posts/");

    await page.goto(`${site.base}/admin/media`);
    await expect(
      page.getByRole("heading", { name: "No photos or files yet", level: 2 }),
    ).toBeVisible();
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose files" }).click();
    await (await chooser).setFiles({
      name: "counter.jpg",
      mimeType: "image/jpeg",
      buffer: await photo(page, 900, 600),
    });
    await expect(page.getByText("Uploaded counter.jpg.")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: /counter\.jpg/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: "No photos or files yet" })).toHaveCount(0);
  });

  test("keeps the way out of a Trash that was all there was, and says how long it keeps things", async ({
    page,
    signedIn,
  }) => {
    const gone = await createEntry(page, signedIn, { title: "Gone" });
    await page.request.post(`${signedIn.base}/api/admin/entries/${gone.id}/trash`, { data: {} });
    await page.goto(`${signedIn.base}/admin/posts`);
    // Nothing to show, but something in the Trash, so there are parts to get to it by.
    await expect(page.getByRole("heading", { name: "No posts yet" })).toBeVisible();
    await page.getByRole("button", { name: "Trash 1" }).click();
    await page.getByRole("button", { name: "Delete forever" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete forever" }).click();
    await expect(page.getByText("Nothing in the Trash.", { exact: true })).toBeVisible();
    await expect(
      page.getByText("What you delete waits here for 30 days, in case you want it back."),
    ).toBeVisible();
    // Still in the Trash, so still with a way back.
    await page.getByRole("button", { name: "All 0" }).click();
    await expect(page.getByRole("heading", { name: "No posts yet" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^All/ })).toHaveCount(0);

    await page.goto(`${signedIn.base}/admin/media`);
    await page.getByRole("button", { name: "Trash", exact: true }).click();
    await expect(page.getByText("Nothing in the Trash.", { exact: true })).toBeVisible();
    await expect(page.getByText("What you delete waits here for 30 days")).toBeVisible();
  });

  test("says so in words in each of its parts, the one for review too", async ({
    page,
    signedIn,
  }) => {
    await createEntry(page, signedIn, { title: "Rye", publish: true });
    for (const [show, words] of [
      ["drafts", "No drafts."],
      ["scheduled", "Nothing's scheduled."],
      ["review", "Nothing's waiting for review."],
      ["trash", "Nothing in the Trash."],
    ] as const) {
      await page.goto(`${signedIn.base}/admin/posts?show=${show}`);
      await expect(page.getByText(words, { exact: true }), show).toBeVisible();
    }
  });

  test("a search that found nothing is cleared from where it says so", async ({
    page,
    signedIn,
  }) => {
    for (let each = 1; each <= 10; each++) {
      await createEntry(page, signedIn, { title: `Loaf ${each}` });
    }
    await page.goto(`${signedIn.base}/admin/posts`);
    const search = page.getByRole("searchbox", { name: "Search posts by title" });
    await search.fill("croissant");
    await expect(page.getByText("Nothing here has “croissant” in its title.")).toBeVisible();
    await page.getByRole("button", { name: "Clear the search" }).click();
    await expect(page.locator("[data-entry-row]")).toHaveCount(10);
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();

    await page.goto(`${signedIn.base}/admin/media`);
    const inMedia = page.getByRole("searchbox", { name: "Search by name or description" });
    await inMedia.fill("croissant");
    await expect(page.getByText("Nothing matches that.")).toBeVisible();
    await page.getByRole("button", { name: "Clear the search" }).click();
    await expect(page.getByRole("button", { name: /table\.jpg/ })).toBeVisible();
    await expect(inMedia).toHaveValue("");
    await expect(inMedia).toBeFocused();
  });
});

test.describe("on a phone, a list's tabs", () => {
  test("fill every row they take, are big enough to press, and nothing scrolls sideways", async ({
    page,
    signedIn,
  }) => {
    await createEntry(page, signedIn, { title: "Rye" });
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${signedIn.base}/admin/posts`);
      const tabs = page.getByRole("button", {
        name: /^(All|Drafts|Scheduled|Published|Trash) \d/,
      });
      await expect(tabs).toHaveCount(5);
      await expectFilledRows(page, tabs, width);
    }
  });
});

test.describe("Settings", () => {
  const NAMES = [
    "General",
    "Business details",
    "Search & social",
    "Visitor stats",
    "Advanced",
    "Backups",
    "Site Health",
  ];

  test("has its parts down the side of a wide window, where they stay in sight", async ({
    page,
    signedIn,
  }) => {
    await page.setViewportSize({ width: 1440, height: 700 });
    await page.goto(`${signedIn.base}/admin/settings/backups`);
    const parts = page.getByRole("navigation", { name: "Settings sections" });
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText("Backups");
    await expect(
      page.getByText("Copies of your site, to keep somewhere safe and to go back to."),
    ).toBeVisible();
    await expect(parts.getByRole("link")).toHaveText(NAMES);
    await expect(parts.getByRole("link", { name: "Backups" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    // One under another, left of the heading and of everything under it.
    const links = await boxes(parts.getByRole("link"));
    expect(inRows(links)).toHaveLength(NAMES.length);
    const top = (await heading.boundingBox()) as Box;
    for (const link of links) expect(link.x + link.width).toBeLessThanOrEqual(top.x);
    const form = (await page
      .getByRole("heading", { name: "Download a backup" })
      .boundingBox()) as Box;
    expect(form.x).toBeGreaterThan(top.x);

    // Further down a long page, they're still there to press.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
    await expect(parts.getByRole("link", { name: "General" })).toBeInViewport({ ratio: 1 });
    await parts.getByRole("link", { name: "Site Health" }).click();
    await expect(heading).toHaveText("Site Health");
    await expect(parts.getByRole("link", { name: "Site Health" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  test("has them under the heading in two even rows where there isn't room beside", async ({
    page,
    signedIn,
  }) => {
    for (const width of [1100, 800]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${signedIn.base}/admin/settings/general`);
      const parts = page.getByRole("navigation", { name: "Settings sections" });
      const heading = (await page.getByRole("heading", { level: 1 }).boundingBox()) as Box;
      const rows = inRows(await boxes(parts.getByRole("link")));
      expect(
        rows.map((row) => row.length),
        `${width} px`,
      ).toEqual([4, 3]);
      expect((rows[0] as Box[])[0]?.y, `${width} px`).toBeGreaterThanOrEqual(
        heading.y + heading.height,
      );
      expect(await sideways(page), `${width} px`).toBeLessThanOrEqual(0);
    }
  });

  test("has them in as many rows as a phone needs, each filled from edge to edge", async ({
    page,
    signedIn,
  }) => {
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${signedIn.base}/admin/settings/general`);
      const parts = page.getByRole("navigation", { name: "Settings sections" }).getByRole("link");
      await expect(parts).toHaveCount(NAMES.length);
      await expectFilledRows(page, parts, width);
    }
  });

  test("shows the three ways a site can be seen side by side only where each has room", async ({
    page,
    signedIn,
  }) => {
    const across = async (width: number) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${signedIn.base}/admin/settings/general`);
      const ways = page.getByRole("group", { name: "Who can see your site" }).getByRole("radio");
      await expect(ways).toHaveCount(3);
      return new Set((await boxes(ways)).map((box) => box.x)).size;
    };
    expect(await across(1440)).toBe(3);
    // The same form is narrower beside the list of parts, so they're one under another.
    expect(await across(1280)).toBe(1);
  });
});

test.describe("Media", () => {
  test("shows a drawing whole, a photo around what matters in it, and what each is described as", async ({
    page,
    signedIn,
  }) => {
    await logo(page, signedIn, "Logo");
    const loaves = await describedPhoto(page, signedIn, "Loaves");
    await page.request.patch(`${signedIn.base}/api/admin/media/${loaves.id}`, {
      data: { focalX: 0.2, focalY: 0.8 },
    });
    await upload(page, signedIn, await photo(page), "Plain.jpg");
    await upload(
      page,
      signedIn,
      Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"),
      "Prices.pdf",
    );
    await page.goto(`${signedIn.base}/admin/media`);
    const card = (name: RegExp) => page.getByRole("button", { name });

    // All of a logo, with squares behind it where it's see-through.
    const drawn = card(/Logo\.png/).locator("img");
    await expect(drawn).toHaveCSS("object-fit", "contain");
    await expect(drawn).toHaveCSS("background-image", /conic-gradient/);
    await expect(card(/Logo\.png/)).toContainText("Decorative");

    // A photo fills its card, cut around the part that's set to stay in sight.
    const taken = card(/Loaves\.jpg/).locator("img");
    await expect(taken).toHaveCSS("object-fit", "cover");
    await expect(taken).toHaveCSS("object-position", "20% 80%");
    await expect(taken).toHaveCSS("background-image", "none");
    await expect(card(/Loaves\.jpg/).getByText("Loaves", { exact: true })).toBeVisible();

    await expect(card(/Plain\.jpg/)).toContainText("No description yet");
    await expect(card(/Prices\.pdf/)).toContainText(/\d+ byte/);

    // Its details close with the same sign as every other dialog.
    await card(/Logo\.png/).click();
    const details = page.getByRole("dialog", { name: "Logo.png" });
    await expect(details.locator("img").first().locator("xpath=../..")).toHaveCSS(
      "background-image",
      /conic-gradient/,
    );
    await details.getByRole("button", { name: "Close" }).click();
    await expect(details).toBeHidden();
    await expect(card(/Logo\.png/)).toBeFocused();

    // Where a logo is chosen, it's whole as well.
    await page.goto(`${signedIn.base}/admin/design`);
    await page.getByRole("group", { name: "Logo" }).getByRole("button", { name: "Choose" }).click();
    const picker = page.getByRole("dialog", { name: "Choose a picture: Logo" });
    const offered = picker.getByRole("button", { name: /Logo\.png/ }).locator("img");
    await expect(offered).toHaveCSS("object-fit", "contain");
    await expect(picker.getByRole("button", { name: /Loaves/ }).locator("img")).toHaveCSS(
      "object-position",
      "20% 80%",
    );
  });
});

test.describe("People", () => {
  test("has one boxed choice for each person, and the rest as words big enough to press", async ({
    page,
    browser,
    signedIn,
  }) => {
    const invite = await (
      await page.request.post(`${signedIn.base}/api/admin/people/invites`, {
        data: { email: "ed@example.com", role: "editor" },
      })
    ).json();
    // In a browser of their own, so the Owner stays signed in here.
    const theirs = await browser.newContext();
    const joined = await theirs.request.post(`${signedIn.base}/api/auth/invite/accept`, {
      data: { token: invite.token, name: "Ed Ward", password: "harbor-violet-lantern-quiet-maple" },
    });
    expect(joined.status()).toBeLessThan(400);

    await page.goto(`${signedIn.base}/admin/people`);
    await expect(page.getByLabel("What Ed Ward can do")).toBeVisible();
    for (const name of [
      "Make a new-password link",
      "Stop them signing in",
      "Make them the Owner",
      "Remove",
    ]) {
      const button = page.getByRole("button", { name, exact: true });
      const box = (await button.boundingBox()) as Box;
      expect(box.height, name).toBeGreaterThanOrEqual(44);
      await expect(button, name).toHaveCSS("border-top-width", "0px");
    }
    await expect(page.getByRole("button", { name: "Remove", exact: true })).toHaveCSS(
      "color",
      "rgb(168, 50, 31)",
    );
    await expect(page.getByRole("button", { name: "Change", exact: true })).toHaveCSS(
      "border-top-width",
      "1px",
    );
  });
});
