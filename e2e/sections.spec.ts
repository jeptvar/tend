import { AxeBuilder } from "@axe-core/playwright";
import type { Locator, Page } from "@playwright/test";
import {
  clickInto,
  createEntry,
  expect,
  photo,
  readEntry,
  type Site,
  tabReachesLinks,
  test,
  upload,
} from "./fixtures.ts";

// The kinds of section a page can have beyond a Big intro, Picture and text, and Contact &
// hours: things side by side, numbers, a big quote, questions, and a next step. How they're
// added and changed in the editor, and how the site shows them (PLAN.md §5).

const body = (page: Page) => page.getByRole("textbox", { name: "Text" });
const saveStatus = (page: Page) => page.getByTestId("save-status");
const picker = (page: Page) => page.getByRole("dialog", { name: "Add a section" });
const text = (value: string) => ({ type: "text", text: value });
const paragraph = (value: string) => ({ type: "paragraph", content: [text(value)] });
const heading = (value: string, level = 2) => ({
  type: "heading",
  attrs: { level },
  content: [text(value)],
});
const picture = (mediaId: string) => ({ type: "image", attrs: { mediaId } });
const button = (label: string, href = "/contact") => ({ type: "button", attrs: { href, label } });
const quote = (words: string) => ({ type: "blockquote", content: [paragraph(words)] });
const section = (
  kind: string,
  content: unknown[],
  { preset = "1", tone = "none", align = "left" } = {},
) => ({ type: "section", attrs: { kind, preset, tone, align }, content });

async function write(page: Page, site: Site, title: string, content: unknown[]) {
  const entry = await createEntry(page, site, { type: "page", title, body: "" });
  const reply = await page.request.patch(`${site.base}/api/admin/entries/${entry.id}`, {
    headers: { "If-Match": String(entry.rev) },
    data: { doc: { type: "doc", content } },
  });
  expect(reply.status()).toBe(200);
  return (await reply.json()) as { id: string; rev: number };
}

async function publishPage(page: Page, site: Site, title: string, content: unknown[]) {
  const saved = await write(page, site, title, content);
  const published = await page.request.post(`${site.base}/api/admin/entries/${saved.id}/publish`, {
    headers: { "If-Match": String(saved.rev) },
    data: {},
  });
  expect(published.status()).toBe(200);
  return (await published.json()).url as string;
}

async function openPage(page: Page, site: Site, id: string): Promise<void> {
  await page.goto(`${site.base}/admin/pages/${id}`);
  await expect(body(page)).toBeVisible();
}

/** A described photo in Media, big enough to fill a card. */
async function described(page: Page, site: Site, name: string, color?: string) {
  const made = await upload(page, site, await photo(page, 1200, 800, color), `${name}.jpg`);
  await page.request.patch(`${site.base}/api/admin/media/${made.id}`, { data: { alt: name } });
  return made;
}

/** A drawing on nothing, as a logo or an icon is: a disc with clear corners. */
async function drawing(page: Page, site: Site, name: string, size = 512) {
  if (page.url() === "about:blank") await page.goto("data:text/html,<title>x</title>");
  const base64 = await page.evaluate(async (edge) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: edge, height: edge });
    const context = canvas.getContext("2d") as CanvasRenderingContext2D;
    context.fillStyle = "#1f6f4a";
    context.beginPath();
    context.arc(edge / 2, edge / 2, edge / 2.2, 0, Math.PI * 2);
    context.fill();
    return canvas.toDataURL("image/png").split(",")[1] as string;
  }, size);
  const made = await upload(page, site, Buffer.from(base64, "base64"), `${name}.png`);
  await page.request.patch(`${site.base}/api/admin/media/${made.id}`, {
    data: { decorative: true },
  });
  return made;
}

const boxes = (all: Locator) =>
  all.evaluateAll((elements) =>
    elements.map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x: Math.round(x), y: Math.round(y), width, height };
    }),
  );

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const kinds = (page: Page) =>
  body(page)
    .locator(".tend-section")
    .evaluateAll((all) => all.map((each) => each.getAttribute("data-kind")));

test.describe("adding a section", () => {
  test("Insert leads to a drawing of every kind, and a new section's words are ready to type over", async ({
    page,
    signedIn,
  }) => {
    const entry = await createEntry(page, signedIn, { type: "page", title: "Home", body: "" });
    await openPage(page, signedIn, entry.id);
    await body(page).click();
    await page.getByRole("button", { name: "Insert", exact: true }).click();
    // One way in, not eight names in a list.
    await expect(page.getByRole("menuitem", { name: "Side by side" })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "Section", exact: true }).click();

    const choices = picker(page).getByRole("listitem");
    await expect(choices).toHaveCount(8);
    await expect(choices.locator("svg")).toHaveCount(8);
    await expect(
      choices.evaluateAll((all) =>
        all.map((each) => each.querySelector("span + span")?.textContent),
      ),
    ).resolves.toEqual([
      "Big intro",
      "Picture and text",
      "Side by side",
      "Numbers",
      "Big quote",
      "Questions",
      "Next step",
      "Contact & hours",
    ]);
    // The keyboard starts on the first choice, and Escape is the way out.
    await expect(picker(page).getByRole("button", { name: /^Big intro/ })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(picker(page)).toBeHidden();
    await expect(body(page)).toBeFocused();
    await expect(body(page).locator(".tend-section")).toHaveCount(0);

    await page.getByRole("button", { name: "Insert", exact: true }).click();
    await page.getByRole("menuitem", { name: "Section", exact: true }).click();
    await picker(page)
      .getByRole("button", { name: /^Side by side/ })
      .click();
    await expect(picker(page)).toBeHidden();
    await expect(body(page)).toBeFocused();
    await expect(body(page).locator("h3")).toHaveText([
      "The first thing",
      "The second thing",
      "The third thing",
    ]);
    // Its heading is chosen, so what's typed takes its place.
    await page.keyboard.type("What we bake");
    await expect(body(page).locator("h2")).toHaveText("What we bake");
    await expect(saveStatus(page)).toHaveText("Saved", { timeout: 5000 });
    const saved = await readEntry(page, signedIn, entry.id);
    expect(saved.data.doc.content[0].attrs).toEqual({
      kind: "columns",
      preset: "1",
      tone: "none",
      align: "left",
    });
  });

  test("Add a section puts the next one under the section it's pressed in", async ({
    page,
    signedIn,
  }) => {
    await described(page, signedIn, "Loaves");
    const entry = await write(page, signedIn, "Home", [
      section("intro", [heading("First")]),
      paragraph("Between them"),
      section("intro", [heading("Last")]),
    ]);
    await openPage(page, signedIn, entry.id);
    const add = page.getByRole("button", { name: "Add a section" });
    await expect(add).toHaveCount(2);

    await add.first().click();
    await picker(page)
      .getByRole("button", { name: /^Numbers/ })
      .click();
    await expect.poll(() => kinds(page)).toEqual(["intro", "numbers", "intro"]);
    // The first figure is chosen, to be typed over.
    await page.keyboard.type("1987");
    await expect(body(page).locator("h3").first()).toHaveText("1987");

    for (const [name, kind] of [
      ["Big quote", "quote"],
      ["Questions", "questions"],
      ["Next step", "cta"],
      ["Contact & hours", "contact"],
    ]) {
      await add.last().click();
      await picker(page)
        .getByRole("button", { name: new RegExp(`^${name}`) })
        .click();
      await expect(picker(page)).toBeHidden();
      await expect.poll(async () => (await kinds(page)).at(-1)).toBe(kind);
      await expect(body(page)).toBeFocused();
    }
    // A picture beside words has its picture chosen first, so it's never without one.
    await add.first().click();
    await picker(page)
      .getByRole("button", { name: /^Picture and text/ })
      .click();
    await page
      .getByRole("dialog", { name: "Add an image" })
      .getByRole("button", { name: "Loaves" })
      .click();
    await expect
      .poll(() => kinds(page))
      .toEqual([
        "intro",
        "pictureText",
        "numbers",
        "intro",
        "quote",
        "questions",
        "cta",
        "contact",
      ]);
    await expect(body(page).locator('[data-kind="pictureText"] img')).toHaveAttribute(
      "alt",
      "Loaves",
    );
    // What's between two sections is still between them.
    await expect(body(page).locator(":scope > p").first()).toHaveText("Between them");
  });

  test("each kind can be added by its name after a slash", async ({ page, signedIn }) => {
    const entry = await createEntry(page, signedIn, { type: "page", title: "Home", body: "" });
    await openPage(page, signedIn, entry.id);
    // The empty line the editor keeps at the end, after whatever was added last.
    const lastLine = body(page).locator(":scope > p").last();
    for (const [typed, name, kind] of [
      ["/side by", "Side by side", "columns"],
      ["/numbers", "Numbers", "numbers"],
      ["/big quote", "Big quote", "quote"],
      ["/questions", "Questions", "questions"],
      ["/next step", "Next step", "cta"],
    ] as const) {
      await clickInto(lastLine);
      await page.keyboard.type(typed);
      await expect(page.getByRole("option").first()).toHaveText(name);
      await page.keyboard.press("Enter");
      await expect.poll(async () => (await kinds(page)).at(-1)).toBe(kind);
    }
    // Quote by itself is still a quote in the words, not the section.
    await clickInto(lastLine);
    await page.keyboard.type("/quote");
    await expect(page.getByRole("option").first()).toHaveText("Quote");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Said");
    await expect(body(page).locator(":scope > blockquote")).toHaveText("Said");
  });
});

test.describe("a section's choices", () => {
  test("are pictures to press, each with a name, and the arrow keys go between them", async ({
    page,
    signedIn,
  }) => {
    const entry = await write(page, signedIn, "Home", [
      section("columns", [heading("Two things"), heading("One", 3), heading("Two", 3)]),
      section("numbers", [heading("6", 3), paragraph("Of us")]),
    ]);
    await openPage(page, signedIn, entry.id);
    const first = body(page).locator(".tend-section").first();
    const names = (group: Locator) =>
      group
        .getByRole("radio")
        .evaluateAll((all) =>
          all.map(
            (each) =>
              `${each.getAttribute("aria-label")}${(each as HTMLInputElement).checked ? " ✓" : ""}`,
          ),
        );
    const layout = first.getByRole("radiogroup", { name: "Layout" });
    const background = first.getByRole("radiogroup", { name: "Background" });
    const alignment = first.getByRole("radiogroup", { name: "Alignment" });
    await expect.poll(() => names(layout)).toEqual(["On cards ✓", "No cards"]);
    await expect.poll(() => names(background)).toEqual(["None ✓", "Soft", "Bold"]);
    await expect.poll(() => names(alignment)).toEqual(["Left ✓", "Centered"]);
    // Each is big enough to press with a thumb.
    for (const box of await boxes(first.getByRole("radio"))) {
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    // Numbers are laid out one way, so there's no layout to choose.
    const second = body(page).locator(".tend-section").nth(1);
    await expect(second.getByRole("radiogroup", { name: "Layout" })).toHaveCount(0);
    await expect(second.getByRole("radiogroup")).toHaveCount(2);

    await layout.getByRole("radio", { name: "On cards" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => names(layout)).toEqual(["On cards", "No cards ✓"]);
    // The keyboard stays on the choice, to change it again.
    await expect(layout.getByRole("radio", { name: "No cards" })).toBeFocused();
    await expect(first).toHaveAttribute("data-layout", "2");
    await background.getByRole("radio", { name: "Bold" }).check();
    await alignment.getByRole("radio", { name: "Centered" }).check();
    await expect(saveStatus(page)).toHaveText("Saved", { timeout: 5000 });
    const saved = await readEntry(page, signedIn, entry.id);
    expect(saved.data.doc.content[0].attrs).toEqual({
      kind: "columns",
      preset: "2",
      tone: "accent",
      align: "center",
    });
    // Undo takes back the last choice, as it takes back anything else.
    await clickInto(first.locator("h2"));
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => names(alignment)).toEqual(["Left ✓", "Centered"]);
  });
});

test.describe("a label", () => {
  test("is a short line before a section's own heading while it's written, as it is on the site", async ({
    page,
    signedIn,
  }) => {
    const entry = await write(page, signedIn, "Labels", [
      section("cta", [paragraph("Open today"), heading("Come early"), paragraph("By ten.")]),
      // A sentence before a heading is a sentence, and so is the line before a part's name.
      section("intro", [
        paragraph("We bake through the night, every night of the week but Sunday."),
        heading("Bread"),
      ]),
      section("columns", [paragraph("What we bake"), heading("Sourdough", 3), paragraph("Slow.")]),
    ]);
    await openPage(page, signedIn, entry.id);
    const labels = body(page).locator("p.tend-label");
    await expect(labels).toHaveText(["Open today"]);
    await expect(labels).toHaveCSS("text-transform", "uppercase");
    await expect(labels).toHaveCSS("font-size", "13px");
    // Typed on into a sentence, it's a line of words again, and Undo makes it a label.
    await clickInto(labels);
    await page.keyboard.press("End");
    await page.keyboard.type(", and every other day this week, from seven until it's gone");
    await expect(body(page).locator("p.tend-label")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(labels).toHaveText(["Open today"]);
    // A heading above the parts is the section's own, so the line before it is a label.
    await clickInto(body(page).locator('[data-kind="columns"] p').first());
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("## Three things");
    await expect(labels).toHaveText(["Open today", "What we bake"]);
  });
});

test.describe("a section's parts", () => {
  test("another is added to type over, and a photo goes to the part the cursor is in", async ({
    page,
    signedIn,
  }) => {
    await described(page, signedIn, "Loaves");
    const entry = await write(page, signedIn, "Our bread", [
      section("columns", [
        heading("What we bake"),
        heading("Sourdough", 3),
        paragraph("Two days."),
        heading("Buns", 3),
        paragraph("By seven."),
      ]),
      section("numbers", [heading("6", 3), paragraph("Of us")]),
      section("questions", [heading("Open on Sundays?", 3), paragraph("Until one.")]),
    ]);
    await openPage(page, signedIn, entry.id);
    const [cards, numbers, questions] = [0, 1, 2].map((at) =>
      body(page).locator(".tend-section").nth(at),
    ) as [Locator, Locator, Locator];

    await cards.getByRole("button", { name: "Add another" }).click();
    // Straight away, with no waiting: what's typed next is the new part's name.
    await page.keyboard.type("Coffee");
    await expect(cards.locator("h3")).toHaveText(["Sourdough", "Buns", "Coffee"]);
    await expect(cards.locator("p").last()).toHaveText("A sentence or two about it.");

    // The cursor's in the last part, so that's where a photo goes: before its name.
    await cards.getByRole("button", { name: "Add a photo" }).click();
    await page
      .getByRole("dialog", { name: "Add an image" })
      .getByRole("button", { name: "Loaves" })
      .click();
    const order = () =>
      cards
        .locator(".tend-section-words > div > *")
        .evaluateAll((all) =>
          all.map((each) => (each.classList.contains("node-image") ? "photo" : each.localName)),
        );
    await expect.poll(order).toEqual(["h2", "h3", "p", "h3", "p", "photo", "h3", "p"]);
    await expect(body(page)).toBeFocused();
    // With no cursor in a part, the first part without one gets it.
    await numbers.locator("p").click();
    await cards.getByRole("button", { name: "Add a photo" }).click();
    await page
      .getByRole("dialog", { name: "Add an image" })
      .getByRole("button", { name: "Loaves" })
      .click();
    await expect.poll(order).toEqual(["h2", "photo", "h3", "p", "h3", "p", "photo", "h3", "p"]);

    await numbers.getByRole("button", { name: "Add a number" }).click();
    await page.keyboard.type("1987");
    await expect(numbers.locator("h3")).toHaveText(["6", "1987"]);
    await questions.getByRole("button", { name: "Add a question" }).click();
    await page.keyboard.type("Do you deliver?");
    await expect(questions.locator("h3")).toHaveText(["Open on Sundays?", "Do you deliver?"]);
    // Neither has pictures in its parts.
    await expect(numbers.getByRole("button", { name: "Add a photo" })).toHaveCount(0);
    await expect(questions.getByRole("button", { name: "Add a photo" })).toHaveCount(0);

    await expect(saveStatus(page)).toHaveText("Saved", { timeout: 5000 });
    await page.getByRole("button", { name: "Publish page", exact: true }).click();
    await page.getByRole("button", { name: "Publish page now" }).click();
    await page.getByRole("button", { name: "Keep editing" }).click();
    const { url } = await readEntry(page, signedIn, entry.id);
    const html = await (await page.request.get(`${signedIn.base}${url}`)).text();
    expect(html.match(/<div class="t-item">/g)).toHaveLength(5);
    expect(html.match(/<div class="t-item"><figure class="t-image t-size-item">/g)).toHaveLength(2);
    expect(html).toContain('<p class="t-figure">1987</p>');
    expect(html.match(/<details class="t-question"/g)).toHaveLength(2);
  });

  test("sit side by side while they're written, each photo whole, and one under another on a phone", async ({
    page,
    signedIn,
  }) => {
    const loaves = await described(page, signedIn, "Loaves");
    const part = (name: string) => [
      picture(loaves.id),
      heading(name, 3),
      paragraph(`${name}, in a line or two that runs on to a second line.`),
    ];
    const entry = await write(page, signedIn, "Home", [
      section("columns", [
        heading("What we bake"),
        ...part("One"),
        ...part("Two"),
        ...part("Three"),
      ]),
      section("numbers", [
        heading("1987", 3),
        paragraph("Since"),
        heading("6", 3),
        paragraph("Of us"),
      ]),
    ]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openPage(page, signedIn, entry.id);
    const cards = body(page).locator(".tend-section").first();
    const photos = cards.locator("img");
    await expect(photos).toHaveCount(3);
    await expect
      .poll(async () => (await boxes(photos)).every(({ height }) => height > 50))
      .toBe(true);
    const [one, two, three] = await boxes(photos);
    // In a row, their tops level, each to the right of the one before.
    expect(new Set([one?.y, two?.y, three?.y]).size).toBe(1);
    expect(two?.x).toBeGreaterThan((one?.x ?? 0) + (one?.width ?? 0));
    expect(three?.x).toBeGreaterThan((two?.x ?? 0) + (two?.width ?? 0));
    // Each is drawn whole, in the shape a card's photo has. Safari once cut the first one short.
    for (const box of [one, two, three]) {
      expect(Math.abs((box?.height ?? 0) - ((box?.width ?? 0) * 3) / 4)).toBeLessThan(2);
    }
    const names = await boxes(cards.locator("h3"));
    expect(new Set(names.map(({ y }) => y)).size).toBe(1);
    // None hangs off the edge of its section.
    const edge = (await boxes(cards))[0];
    expect((three?.x ?? 0) + (three?.width ?? 0)).toBeLessThanOrEqual(
      (edge?.x ?? 0) + (edge?.width ?? 0),
    );
    const figures = await boxes(body(page).locator(".tend-section").nth(1).locator("h3"));
    expect(figures[0]?.y).toBe(figures[1]?.y);
    expect(figures[1]?.x).toBeGreaterThan(figures[0]?.x ?? 0);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => new Set((await boxes(photos)).map(({ x }) => x)).size).toBe(1);
    const stacked = await boxes(photos);
    expect(stacked[1]?.y).toBeGreaterThan((stacked[0]?.y ?? 0) + (stacked[0]?.height ?? 0));
    expect(await sideways(page)).toBeLessThanOrEqual(0);
  });

  test("a small picture or a drawing is shown whole in a part, here and on the site", async ({
    page,
    signedIn,
  }) => {
    const loaves = await described(page, signedIn, "Loaves");
    const logo = await drawing(page, signedIn, "Wheat");
    const small = await upload(page, signedIn, await photo(page, 240, 160), "Small.jpg");
    await page.request.patch(`${signedIn.base}/api/admin/media/${small.id}`, {
      data: { decorative: true },
    });
    const content = [
      section("columns", [
        picture(loaves.id),
        heading("A photo", 3),
        picture(logo.id),
        heading("A drawing", 3),
        picture(small.id),
        heading("A small one", 3),
      ]),
    ];
    const entry = await write(page, signedIn, "In the editor", content);
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPage(page, signedIn, entry.id);
    await expect(body(page).locator(".tend-image")).toHaveCount(3);
    await expect
      .poll(() =>
        body(page)
          .locator(".tend-image")
          .evaluateAll((all) => all.map((each) => each.getAttribute("data-shown"))),
      )
      .toEqual(["part", "mark", "mark"]);
    const written = await boxes(body(page).locator(".tend-image img"));
    expect(written[0]?.width).toBeGreaterThan(200);
    expect(written[1]?.height).toBeLessThanOrEqual(72);
    expect(Math.abs((written[1]?.width ?? 0) - (written[1]?.height ?? 0))).toBeLessThan(1);
    expect(written[2]?.width).toBeLessThanOrEqual(240);

    const url = await publishPage(page, signedIn, "On the site", content);
    await page.goto(`${signedIn.base}${url}`);
    const figures = page.locator(".t-item > .t-image");
    await expect(figures).toHaveClass([/t-size-item/, /t-size-mark/, /t-size-mark/]);
    const shown = await boxes(page.locator(".t-item img"));
    // The photo is right across its card, and neither of the others is stretched or cut.
    const card = (await boxes(page.locator(".t-item")))[0];
    expect(Math.abs((shown[0]?.width ?? 0) - (card?.width ?? 0))).toBeLessThanOrEqual(2);
    expect(shown[1]?.height).toBeLessThanOrEqual(72);
    expect(Math.abs((shown[1]?.width ?? 0) - (shown[1]?.height ?? 0))).toBeLessThan(1);
    expect(shown[2]?.height).toBeLessThanOrEqual(72);
    expect(Math.abs((shown[2]?.width ?? 0) / (shown[2]?.height ?? 1) - 1.5)).toBeLessThan(0.05);
  });
});

test.describe("on the site", () => {
  const cards = (count: number, withButton = false) =>
    Array.from({ length: count }, (_, index) => [
      heading(`Thing ${index + 1}`, 3),
      paragraph("A line or two about it."),
      ...(withButton ? [button("More", `/thing-${index + 1}`)] : []),
    ]).flat();

  test("things side by side are in a row where there's room, and never one left by itself", async ({
    page,
    signedIn,
  }) => {
    const url = await publishPage(page, signedIn, "Rows", [
      section("columns", [heading("Three"), ...cards(3)]),
      section("columns", [heading("Four"), ...cards(4)], { tone: "muted" }),
      section("columns", cards(5), { preset: "2" }),
      section("columns", cards(1), { tone: "accent" }),
      section("numbers", [
        ...["1987", "2 a.m.", "24 hours", "6"].flatMap((figure) => [
          heading(figure, 3),
          paragraph("What it counts."),
        ]),
      ]),
    ]);
    /** How many are in each row, top to bottom, for each section. */
    const rows = () =>
      page.locator(".t-items").evaluateAll((all) =>
        all.map((items) => {
          const tops = [...items.children].map((each) =>
            Math.round(each.getBoundingClientRect().y),
          );
          return [...new Set(tops)].map((top) => tops.filter((each) => each === top).length);
        }),
      );
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${signedIn.base}${url}`);
    expect(await rows()).toEqual([[3], [4], [3, 2], [1], [4]]);
    // One by itself isn't stretched right across.
    const alone = (await boxes(page.locator(".t-items").nth(3).locator(".t-item")))[0];
    expect(alone?.width).toBeLessThanOrEqual(480);
    // Cards in a row are as tall as each other.
    const three = await boxes(page.locator(".t-items").first().locator(".t-item"));
    expect(new Set(three.map(({ height }) => Math.round(height))).size).toBe(1);

    await page.setViewportSize({ width: 800, height: 900 });
    expect(await rows()).toEqual([[3], [2, 2], [3, 2], [1], [2, 2]]);
    await page.setViewportSize({ width: 620, height: 900 });
    expect(await rows()).toEqual([[1, 1, 1], [2, 2], [2, 2, 1], [1], [2, 2]]);
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await rows(), `${width} px`).toEqual([
        [1, 1, 1],
        [1, 1, 1, 1],
        [1, 1, 1, 1, 1],
        [1],
        [1, 1, 1, 1],
      ]);
      expect(await sideways(page), `${width} px`).toBeLessThanOrEqual(0);
    }
  });

  test("a part's name is a heading that follows the page's, and a figure isn't one", async ({
    page,
    signedIn,
  }) => {
    const url = await publishPage(page, signedIn, "Outline", [
      section("columns", [heading("With a heading"), ...cards(2)]),
      section("columns", cards(2)),
      section("numbers", [heading("1987", 3), paragraph("Since.")]),
      section("questions", [heading("Asked", 3), paragraph("Answered.")]),
    ]);
    await page.goto(`${signedIn.base}${url}`);
    const levels = (within: Locator) =>
      within
        .locator("h1, h2, h3, h4")
        .evaluateAll((all) => all.map((each) => `${each.localName} ${each.textContent}`));
    const sections = page.locator(".t-body > section");
    expect(await levels(sections.nth(0))).toEqual([
      "h2 With a heading",
      "h3 Thing 1",
      "h3 Thing 2",
    ]);
    expect(await levels(sections.nth(1))).toEqual(["h2 Thing 1", "h2 Thing 2"]);
    expect(await levels(sections.nth(2))).toEqual([]);
    expect(await levels(sections.nth(3))).toEqual(["h2 Asked"]);
    // A figure is set far larger than the words under it.
    const figure = page.locator(".t-figure");
    const size = (of: Locator) =>
      of.evaluate((each) => Number.parseFloat(getComputedStyle(each).fontSize));
    expect(await size(figure)).toBeGreaterThanOrEqual(40);
    expect(await size(figure)).toBeGreaterThan(2 * (await size(figure.locator("+ p"))));
  });

  test("a card with one button leads where it goes, wherever it's pressed", async ({
    page,
    signedIn,
  }) => {
    const tabs = await tabReachesLinks(page);
    const loaves = await described(page, signedIn, "Loaves");
    await createEntry(page, signedIn, { type: "page", title: "Contact", publish: true });
    const url = await publishPage(page, signedIn, "Cards", [
      section("columns", [
        picture(loaves.id),
        heading("Sourdough", 3),
        paragraph("Two days in the making."),
        button("About the loaves", "/contact"),
        heading("Buns", 3),
        paragraph("No button, so nowhere to go."),
      ]),
    ]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${signedIn.base}${url}`);
    const link = page.getByRole("link", { name: "About the loaves" });
    // It's a line of words with an arrow, not a second kind of button on every card.
    await expect(link).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    expect((await boxes(link))[0]?.height).toBeGreaterThanOrEqual(44);
    // The arrow is for the eye, and isn't part of its name.
    await expect(link).toHaveAccessibleName("About the loaves");
    // Pressed in the middle of its photo, which isn't the link itself.
    const [on] = await boxes(page.locator(".t-item img"));
    await page.mouse.click(
      (on?.x ?? 0) + (on?.width ?? 0) / 2,
      (on?.y ?? 0) + (on?.height ?? 0) / 2,
    );
    await expect(page).toHaveURL(`${signedIn.base}/contact`);
    // And by keyboard, with the whole card ringed while the keyboard is on it.
    await page.goBack();
    await link.focus();
    if (tabs) {
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(link).toBeFocused();
      await expect(page.locator(".t-item").first()).toHaveCSS("outline-style", "solid");
    }
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(`${signedIn.base}/contact`);
  });

  test("questions open and close with no script at all, the first open already", async ({
    page,
    signedIn,
    browser,
  }) => {
    const url = await publishPage(page, signedIn, "Questions", [
      section("questions", [
        paragraph("Good to know"),
        heading("Before you come by"),
        paragraph("Call us if it isn't here."),
        heading("Do you take orders?", 3),
        paragraph("Yes, two days before."),
        heading("Is there parking?", 3),
        paragraph("Behind the shop."),
      ]),
      section("questions", [heading("Above them"), heading("One more?", 3), paragraph("Yes.")], {
        preset: "2",
        tone: "muted",
        align: "center",
      }),
    ]);
    const context = await browser.newContext({
      javaScriptEnabled: false,
      viewport: { width: 1280, height: 900 },
    });
    const visitor = await context.newPage();
    await visitor.goto(`${signedIn.base}${url}`);
    const first = visitor.locator(".t-questions").first();
    await expect(first.locator("details[open]")).toHaveCount(1);
    await expect(visitor.getByText("Yes, two days before.")).toBeVisible();
    await expect(visitor.getByText("Behind the shop.")).toBeHidden();
    await visitor.getByText("Is there parking?").click();
    await expect(visitor.getByText("Behind the shop.")).toBeVisible();
    await visitor.getByText("Do you take orders?").click();
    await expect(visitor.getByText("Yes, two days before.")).toBeHidden();
    // By keyboard as well: a question is something to press.
    await first.locator("summary").first().focus();
    await visitor.keyboard.press("Enter");
    await expect(visitor.getByText("Yes, two days before.")).toBeVisible();
    for (const summary of await boxes(visitor.locator("summary"))) {
      expect(summary.height).toBeGreaterThanOrEqual(44);
    }
    // What opens the section is beside its questions where there's room, or above them.
    const [head, list] = [
      (await boxes(first.locator(".t-questions-head")))[0],
      (await boxes(first.locator(".t-questions-list")))[0],
    ];
    expect(list?.x).toBeGreaterThan((head?.x ?? 0) + (head?.width ?? 0));
    const second = visitor.locator(".t-questions").nth(1);
    const above = (await boxes(second.locator(".t-questions-head")))[0];
    const below = (await boxes(second.locator(".t-questions-list")))[0];
    expect(below?.y).toBeGreaterThanOrEqual((above?.y ?? 0) + (above?.height ?? 0));
    await visitor.setViewportSize({ width: 390, height: 844 });
    const [narrowHead, narrowList] = [
      (await boxes(first.locator(".t-questions-head")))[0],
      (await boxes(first.locator(".t-questions-list")))[0],
    ];
    expect(narrowList?.y).toBeGreaterThanOrEqual((narrowHead?.y ?? 0) + (narrowHead?.height ?? 0));
    await context.close();
  });

  test("a big quote has the face of whoever said it beside their name", async ({
    page,
    signedIn,
  }) => {
    const face = await described(page, signedIn, "Maria Santos");
    const url = await publishPage(page, signedIn, "Kind words", [
      section(
        "quote",
        [
          quote("The best loaf in the city."),
          picture(face.id),
          paragraph("Maria Santos"),
          paragraph("Comes in every Saturday"),
        ],
        { tone: "muted", align: "center" },
      ),
    ]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${signedIn.base}${url}`);
    const image = page.locator(".t-quote-by img");
    await expect(image).toHaveCSS("border-radius", "50%");
    const [round] = await boxes(image);
    expect(round?.width).toBe(56);
    expect(round?.height).toBe(56);
    const [name] = await boxes(page.getByText("Maria Santos", { exact: true }));
    // Beside the face, not under it, and what was said is far larger than who said it.
    expect(name?.x).toBeGreaterThanOrEqual((round?.x ?? 0) + (round?.width ?? 0));
    expect(name?.y).toBeGreaterThanOrEqual(round?.y ?? 0);
    expect(name?.y).toBeLessThan((round?.y ?? 0) + (round?.height ?? 0));
    const size = (of: Locator) =>
      of.evaluate((each) => Number.parseFloat(getComputedStyle(each).fontSize));
    expect(await size(page.locator(".t-quote blockquote"))).toBeGreaterThanOrEqual(40);
    // In the middle of the page, as the section is.
    const middle = (round?.x ?? 0) + ((name?.x ?? 0) + (name?.width ?? 0) - (round?.x ?? 0)) / 2;
    expect(Math.abs(middle - 640)).toBeLessThan(60);
  });

  test("a label is small capitals above the heading, and not what the page is about", async ({
    page,
    signedIn,
  }) => {
    const url = await publishPage(page, signedIn, "Labels", [
      section("cta", [
        paragraph("Open today"),
        heading("Come early"),
        paragraph("It goes by ten."),
        button("Find us"),
      ]),
      section("pictureText", [
        heading("No label here"),
        paragraph("Just words."),
        {
          type: "bulletList",
          content: [{ type: "listItem", content: [paragraph("Ticked off")] }],
        },
      ]),
    ]);
    await page.goto(`${signedIn.base}${url}`);
    const label = page.locator(".t-label");
    await expect(label).toHaveCount(1);
    await expect(label).toHaveText("Open today");
    await expect(label).toHaveCSS("text-transform", "uppercase");
    const [small, large] = await Promise.all(
      [label, page.getByRole("heading", { name: "Come early" })].map((each) =>
        each.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize)),
      ),
    );
    expect(small).toBeLessThan((large ?? 0) / 2);
    // What a search engine is told the page is about comes from its words, not its label.
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      "It goes by ten.",
    );
    // A list in a Picture and text section is ticked off, in place of its dots.
    const item = page.locator(".t-picture-text li");
    await expect(item).toHaveCSS("list-style-type", "none");
    expect(
      await item.evaluate((element) => getComputedStyle(element, "::after").borderBottomWidth),
    ).toBe("2px");
  });
});

test.describe("every new kind of section, while it's written", () => {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`has no accessibility violations in ${colorScheme} mode, nor has the picker`, async ({
      page,
      signedIn,
    }) => {
      test.setTimeout(60_000);
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      const loaves = await described(page, signedIn, "Loaves");
      const logo = await drawing(page, signedIn, "Wheat");
      const each = (tone: string, index: number) => {
        const style = { tone, align: index % 2 ? "center" : "left" };
        return [
          section(
            "columns",
            [
              paragraph("What we bake"),
              heading("Three things"),
              paragraph("Made here."),
              picture(loaves.id),
              heading("Sourdough", 3),
              paragraph("Two days."),
              button("About the loaves"),
              picture(logo.id),
              heading("Buns", 3),
              paragraph("By seven."),
            ],
            { ...style, preset: index % 2 ? "2" : "1" },
          ),
          section("numbers", [heading("1987", 3), paragraph("Since.")], style),
          section(
            "quote",
            [
              quote("The best in town."),
              picture(loaves.id),
              paragraph("Maria"),
              paragraph("A regular"),
            ],
            style,
          ),
          section(
            "questions",
            [
              paragraph("Good to know"),
              heading("Before you come"),
              heading("Orders?", 3),
              paragraph("Yes."),
            ],
            { ...style, preset: index % 2 ? "2" : "1" },
          ),
          section("cta", [heading("Come early"), paragraph("By ten."), button("Find us")], style),
        ];
      };
      const entry = await write(
        page,
        signedIn,
        "Everything",
        ["none", "muted", "accent"].flatMap(each),
      );
      const check = async (name: string) => {
        const { violations } = await new AxeBuilder({ page }).analyze();
        expect(
          violations.map(
            ({ id, nodes }) => `${id}: ${nodes.map((node) => node.target).join(" | ")}`,
          ),
          name,
        ).toEqual([]);
      };
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await openPage(page, signedIn, entry.id);
        await expect(body(page).locator("img")).toHaveCount(9);
        await page.waitForLoadState("networkidle");
        await check(`the editor, ${width} px wide`);
        expect(await sideways(page), `${width} px: sideways scrolling`).toBeLessThanOrEqual(0);
        await page.getByRole("button", { name: "Add a section" }).first().click();
        await expect(picker(page)).toBeVisible();
        await check(`the picker, ${width} px wide`);
        await page.keyboard.press("Escape");
      }
    });
  }
});
