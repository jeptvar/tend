import { describe, expect, test } from "vitest";
import { findChecks, linkedIds } from "../src/editor/checks.ts";
import { cleanDoc, docToText, isAllowedHref, LABEL_LENGTH, leadText } from "../src/lib/doc.ts";
import { toHref } from "../src/lib/href.ts";

function paragraph(...content: unknown[]) {
  return { type: "paragraph", content };
}

function text(value: string, marks?: unknown[]) {
  return { type: "text", text: value, ...(marks ? { marks } : {}) };
}

describe("cleanDoc", () => {
  test("is the same whatever order or extras the editor produced", () => {
    const fromEditor = {
      type: "doc",
      content: [
        {
          content: [
            {
              text: "hi",
              marks: [
                { type: "bold", attrs: {} },
                { type: "link", attrs: { href: " /x ", target: "_blank", rel: "a", class: "b" } },
              ],
              type: "text",
            },
          ],
          attrs: { textAlign: "left" },
          type: "paragraph",
        },
        { attrs: { language: "js" }, content: [text("code")], type: "codeBlock" },
        { attrs: { start: 1, type: null }, content: [], type: "orderedList" },
        { attrs: { start: 3, type: null }, content: [], type: "orderedList" },
      ],
    };
    expect(cleanDoc(fromEditor as never)).toEqual({
      type: "doc",
      content: [
        paragraph(text("hi", [{ type: "bold" }, { type: "link", attrs: { href: "/x" } }])),
        { type: "codeBlock", content: [text("code")] },
        { type: "orderedList", content: [] },
        { type: "orderedList", attrs: { start: 3 }, content: [] },
      ],
    });
  });

  test("the empty lines the editor keeps at the end aren't part of what's written", () => {
    const doc = { content: [paragraph(text("a")), { type: "paragraph" }, { type: "paragraph" }] };
    expect(cleanDoc(doc as never).content).toHaveLength(1);
    expect(cleanDoc({ content: [{ type: "paragraph" }] }).content).toEqual([]);
    expect(cleanDoc({}).content).toEqual([]);
  });

  test("leaves empty lines in the middle alone", () => {
    const doc = { content: [paragraph(text("a")), { type: "paragraph" }, paragraph(text("b"))] };
    expect(cleanDoc(doc as never).content).toHaveLength(3);
  });

  test("drops anything unsafe, so a bad paste can't stop every save", () => {
    const doc = cleanDoc({
      content: [
        paragraph(text("x", [{ type: "link", attrs: { href: "javascript:alert(1)" } }])),
        { type: "button", attrs: { href: "javascript:alert(1)", label: "y" } },
        { type: "image", attrs: { src: "x" } },
      ],
    } as never);
    expect(doc.content).toEqual([
      paragraph(text("x")),
      { type: "button", attrs: { href: "", label: "y" } },
    ]);
  });

  test("keeps what the server would refuse within what it allows", () => {
    const doc = cleanDoc({
      content: [
        { type: "button", attrs: { href: "/x", label: "y".repeat(500) } },
        {
          type: "section",
          attrs: { kind: "evil", preset: "<b>", tone: "loud", align: "up" },
          content: [],
        },
        { type: "orderedList", attrs: { start: Number.NaN }, content: [] },
      ],
    } as never);
    expect(String(doc.content[0]?.attrs?.label)).toHaveLength(200);
    expect(doc.content[1]?.attrs).toEqual({
      kind: "intro",
      preset: "1",
      tone: "none",
      align: "left",
    });
    expect(doc.content[2]).toEqual({ type: "orderedList", content: [] });
  });
});

describe("a table", () => {
  const fromEditor = {
    type: "doc",
    content: [
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableHeader",
                attrs: { colspan: 1, rowspan: 1, colwidth: [140] },
                content: [paragraph(text("Day"))],
              },
              {
                type: "tableCell",
                attrs: { colspan: 2, rowspan: 1, colwidth: null },
                content: [paragraph(text("Hours"))],
              },
            ],
          },
        ],
      },
    ],
  };

  test("keeps how far each cell spans, and not the widths the editor would set", () => {
    expect(cleanDoc(fromEditor as never)).toEqual({
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: [
                { type: "tableHeader", content: [paragraph(text("Day"))] },
                { type: "tableCell", attrs: { colspan: 2 }, content: [paragraph(text("Hours"))] },
              ],
            },
          ],
        },
      ],
    });
  });

  test("has its words counted with the rest", () => {
    expect(docToText(cleanDoc(fromEditor as never))).toBe("Day\n\nHours");
  });
});

describe("docToText", () => {
  test("gives every block's words, with blank lines between them", () => {
    const doc = cleanDoc({
      content: [
        { type: "heading", attrs: { level: 2 }, content: [text("Title")] },
        paragraph(text("One"), { type: "hardBreak" }, text("Two")),
        {
          type: "bulletList",
          content: [{ type: "listItem", content: [paragraph(text("Point"))] }],
        },
        { type: "button", attrs: { href: "/x", label: "Go" } },
      ],
    } as never);
    expect(docToText(doc)).toBe("Title\n\nOne\nTwo\n\nPoint\n\nGo");
  });
});

describe("leadText", () => {
  const heading = (words: string) => ({
    type: "heading",
    attrs: { level: 2 },
    content: words ? [text(words)] : [],
  });
  const section = (...content: unknown[]) => ({
    type: "section",
    attrs: { kind: "intro", preset: "1", tone: "none", align: "left" },
    content,
  });
  const lead = (...content: unknown[]) => leadText(cleanDoc({ content } as never));

  test("is the first paragraph's words, and not a section's label above its heading", () => {
    expect(
      lead(section(paragraph(text("Bakery")), heading("Bread"), paragraph(text("Baked nightly.")))),
    ).toBe("Baked nightly.");
    // Without a heading after it, or with one that says nothing, a line is just a line.
    expect(lead(section(paragraph(text("Only words"))))).toBe("Only words");
    expect(lead(section(paragraph(text("Before nothing")), heading("")))).toBe("Before nothing");
    // Only the line straight before the first heading is a label.
    expect(lead(section(paragraph(text("One")), paragraph(text("Two")), heading("Three")))).toBe(
      "One",
    );
    expect(lead(paragraph(text("On the page")), section(heading("Later")))).toBe("On the page");
  });

  test("a sentence isn't a label, and neither is the line before a part's Subheading", () => {
    const sixty = "Sixty letters and spaces, which is as long as a label can be";
    expect(sixty).toHaveLength(LABEL_LENGTH);
    const after = paragraph(text("After the heading."));
    expect(lead(section(paragraph(text(sixty)), heading("Bread"), after))).toBe(
      "After the heading.",
    );
    expect(lead(section(paragraph(text(`${sixty}!`)), heading("Bread"), after))).toBe(`${sixty}!`);
    const part = { type: "heading", attrs: { level: 3 }, content: [text("Sourdough")] };
    for (const kind of ["columns", "numbers", "questions"]) {
      const withParts = (...content: unknown[]) => ({
        type: "section",
        attrs: { kind, preset: "1", tone: "none", align: "left" },
        content,
      });
      // The line before the first part is the section's own words.
      expect(lead(withParts(paragraph(text("What we bake")), part, after)), kind).toBe(
        "What we bake",
      );
      // Above the section's own heading, it's a label.
      expect(
        lead(withParts(paragraph(text("What we bake")), heading("Three things"), part, after)),
        kind,
      ).toBe("After the heading.");
    }
    // Where a section has no parts, a Subheading is its own heading like any other.
    expect(lead(section(paragraph(text("Open today")), part, after))).toBe("After the heading.");
  });
});

describe("isAllowedHref", () => {
  test.each([
    "https://example.com",
    "http://example.com",
    "mailto:a@b.co",
    "tel:+15551234",
    "/about",
    "#top",
    "entry:0190b5d0-0000-7000-8000-000000000000",
  ])("allows %s", (href) => {
    expect(isAllowedHref(href)).toBe(true);
  });

  test.each([
    "",
    "javascript:alert(1)",
    " JaVaScRiPt:alert(1)",
    "java\tscript:alert(1)",
    "data:text/html,x",
    "file:///etc/passwd",
    "x".repeat(2049),
    "entry:not-an-id",
  ])("refuses %s", (href) => {
    expect(isAllowedHref(href)).toBe(false);
  });
});

describe("toHref", () => {
  test.each([
    ["https://example.com/menu", "https://example.com/menu"],
    ["example.com", "https://example.com"],
    ["example.com/menu?x=1", "https://example.com/menu?x=1"],
    ["hello@example.com", "mailto:hello@example.com"],
    ["mailto:hello@example.com", "mailto:hello@example.com"],
    ["tel:+15551234567", "tel:+15551234567"],
    ["+1 (555) 123-4567", "tel:+15551234567"],
    ["555-123-4567", "tel:5551234567"],
    ["555.123.4567", "tel:5551234567"],
    ["/about", "/about"],
    ["#top", "#top"],
    ["192.168.1.10", "https://192.168.1.10"],
    ["1.2.3.4", "https://1.2.3.4"],
    ["https://www.youtube.com/@some.channel", "https://www.youtube.com/@some.channel"],
    ["https://www.tiktok.com/@jane.doe/video/7123", "https://www.tiktok.com/@jane.doe/video/7123"],
    ["  https://example.com  ", "https://example.com"],
  ])("%s becomes %s", (typed, href) => {
    expect(toHref(typed)).toBe(href);
  });

  test.each([
    "",
    "   ",
    "javascript:alert(1)",
    "data:text/html,x",
    "just some words",
    "2026-11-06",
  ])("%s isn't an address", (typed) => {
    expect(toHref(typed)).toBeNull();
  });
});

describe("findChecks", () => {
  const ID = "0190b5d0-0000-7000-8000-000000000000";
  const link = (href: string, words = "words") =>
    paragraph(text(words, [{ type: "link", attrs: { href } }]));

  test("says nothing about something that's fine", () => {
    const doc = cleanDoc({
      content: [
        { type: "heading", attrs: { level: 2 }, content: [text("A")] },
        { type: "heading", attrs: { level: 3 }, content: [text("B")] },
        paragraph(text("Words")),
        link("https://example.com", "the menu"),
      ],
    } as never);
    expect(findChecks(doc, [], null)).toEqual([]);
  });

  test("mentions a skipped level only once, and going back up is fine", () => {
    const doc = cleanDoc({
      content: [
        { type: "heading", attrs: { level: 3 }, content: [text("A")] },
        { type: "heading", attrs: { level: 2 }, content: [text("B")] },
        { type: "heading", attrs: { level: 4 }, content: [text("C")] },
      ],
    } as never);
    // Its Fix leads to the first of them: the one at the top.
    expect(findChecks(doc, [], null)).toEqual([
      { id: "check.skippedHeading", target: { kind: "heading", index: 0 } },
    ]);
  });

  test("a section's parts are at the level the site draws them, and a figure is no heading", () => {
    const heading = (level: number, words: string) => ({
      type: "heading",
      attrs: { level },
      content: words ? [text(words)] : [],
    });
    const section = (kind: string, ...content: unknown[]) => ({
      type: "section",
      attrs: { kind, preset: "1", tone: "none", align: "left" },
      content,
    });
    const checks = (...content: unknown[]) =>
      findChecks(cleanDoc({ content } as never), [], null).map(({ id }) => id);
    // Numbers are figures, each with a line under it: nothing is skipped by starting there.
    expect(checks(section("numbers", heading(3, "1987"), paragraph(text("Since"))))).toEqual([]);
    // With no heading of their own, the parts' headings are the section's.
    expect(
      checks(
        section("columns", heading(3, "One"), paragraph(text("First.")), heading(3, "Two")),
        section(
          "questions",
          paragraph(text("Asked")),
          heading(3, "Open?"),
          paragraph(text("Yes.")),
        ),
      ),
    ).toEqual([]);
    // Under the section's heading they're a level down, where they were written.
    expect(checks(section("columns", heading(2, "Three things"), heading(3, "One")))).toEqual([]);
    // A heading with no words isn't one, so the parts under it are the section's still.
    expect(
      checks(section("columns", heading(2, ""), heading(3, "One"), heading(4, "Under it"))),
    ).toEqual(["check.skippedHeading"]);
    // In any other section, and on the page itself, a Subheading is what it says it is.
    expect(checks(section("intro", heading(3, "Too deep")))).toEqual(["check.skippedHeading"]);
    // What's found again is counted by where it comes among every heading, figures as well.
    expect(
      findChecks(
        cleanDoc({
          content: [section("numbers", heading(3, "1")), heading(2, "A"), heading(4, "B")],
        } as never),
        [],
        null,
      ),
    ).toEqual([{ id: "check.skippedHeading", target: { kind: "heading", index: 2 } }]);
  });

  test("points out links to what isn't on the site, or doesn't exist", () => {
    const doc = cleanDoc({ content: [paragraph(text("x")), link(`entry:${ID}`)] } as never);
    expect(linkedIds(doc)).toEqual([ID]);
    const target = { kind: "link", href: `entry:${ID}` };
    expect(findChecks(doc, [], null)).toEqual([{ id: "check.linkDeleted", target }]);
    expect(findChecks(doc, [{ id: ID, type: "page", title: "About", url: null }], null)).toEqual([
      { id: "check.linkNotOnSite", values: { title: "About" }, target },
    ]);
    expect(
      findChecks(doc, [{ id: ID, type: "page", title: "About", url: "/about" }], null),
    ).toEqual([]);
  });

  test("points out vague links, buttons going nowhere, no words, and moves", () => {
    const doc = cleanDoc({
      content: [
        link("https://example.com", " Click here "),
        { type: "button", attrs: { href: "", label: "Nowhere" } },
      ],
    } as never);
    expect(
      findChecks(doc, [], { from: "/a", to: "/b" }).map(({ id, target }) => [id, target]),
    ).toEqual([
      ["check.moved", { kind: "slug" }],
      ["check.vagueLink", { kind: "words", words: "Click here" }],
      ["check.buttonNoAddress", { kind: "button", label: "Nowhere" }],
    ]);
    expect(findChecks(cleanDoc({}), [], null)).toEqual([
      { id: "check.empty", target: { kind: "start" } },
    ]);
  });

  test("points to the first picture that's gone, and the first with no description", () => {
    const doc = cleanDoc({ content: [paragraph(text("x"))] } as never);
    const pictures = [
      { id: "fine", described: true, gone: false },
      { id: "gone", described: false, gone: true },
      { id: "bare", described: false, gone: false },
      { id: "bare too", described: false, gone: false },
    ];
    expect(findChecks(doc, [], null, pictures)).toEqual([
      {
        id: "check.noDescription",
        values: { count: "2" },
        target: { kind: "describe", mediaId: "bare" },
      },
      {
        id: "check.pictureGone",
        values: { count: "1" },
        target: { kind: "picture", mediaId: "gone" },
      },
    ]);
  });
});
