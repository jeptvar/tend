import { describe, expect, test } from "vitest";
import { compareLines, compareWords, differences, versionDraft } from "../src/lib/compare.ts";
import { type Doc, docLines } from "../src/lib/doc.ts";

const EMPTY = {
  title: "No title",
  summary: "Filled in automatically",
  seoTitle: "Filled in automatically",
  seoDescription: "Filled in automatically",
};

function doc(...content: unknown[]): Doc {
  return { type: "doc", content } as Doc;
}

function paragraph(text: string) {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

function picture(mediaId: string, caption: string | null = null) {
  return {
    type: "image",
    attrs: { mediaId, alt: null, decorative: false, caption, size: "normal" },
  };
}

/** A comparison as text: [-taken out-] and {+brought back+}. */
function said(pieces: { kind: string; text: string }[]): string {
  return pieces
    .map((piece) =>
      piece.kind === "gone"
        ? `[-${piece.text}-]`
        : piece.kind === "back"
          ? `{+${piece.text}+}`
          : piece.text,
    )
    .join("");
}

describe("comparing words", () => {
  test("shows only the words that changed", () => {
    expect(said(compareWords("Fresh bread every morning", "Fresh rolls every morning"))).toBe(
      "Fresh [-bread-]{+rolls+} every morning",
    );
    expect(said(compareWords("Open on Sundays", "Open on Sundays and Mondays"))).toBe(
      "Open on Sundays {+and Mondays+}",
    );
    expect(said(compareWords("Same", "Same"))).toBe("Same");
    // The spaces around words only taken out are where they were.
    expect(said(compareWords("Our sourdough bread", "Our sourdough"))).toBe(
      "Our sourdough [-bread-]",
    );
    expect(said(compareWords("Fresh warm bread", "Fresh bread"))).toBe("Fresh [-warm-] bread");
  });
});

describe("comparing a page's lines", () => {
  test("says which are taken out, brought back, or changed in place", () => {
    const now = docLines(
      doc(paragraph("Welcome"), paragraph("We bake every day."), paragraph("Call us today")),
    );
    const version = docLines(
      doc(
        paragraph("Welcome"),
        paragraph("We bake every morning."),
        paragraph("Closed on Mondays"),
      ),
    );
    const changes = compareLines(now, version);
    expect(changes.map((change) => change.kind)).toEqual(["same", "changed", "gone", "back"]);
    expect(said((changes[1] as { pieces: { kind: string; text: string }[] }).pieces)).toBe(
      "We bake every [-day.-]{+morning.+}",
    );
  });

  test("keeps what's the same at the start and the end, however long the page", () => {
    const lines = Array.from({ length: 3000 }, (_, at) => paragraph(`Line ${at}`));
    const now = docLines(doc(...lines));
    const version = docLines(
      doc(...lines.slice(0, 1500), paragraph("Line 1500, changed"), ...lines.slice(1501)),
    );
    const changes = compareLines(now, version);
    expect(changes.filter((change) => change.kind !== "same")).toHaveLength(1);
    expect(changes).toHaveLength(3000);
  });

  test("tells pictures apart by which they are, and never mixes one with words", () => {
    const now = docLines(doc(picture("11111111-1111-4111-8111-111111111111"), paragraph("Loaves")));
    const version = docLines(
      doc(picture("22222222-2222-4222-8222-222222222222"), paragraph("Loaves")),
    );
    expect(compareLines(now, version).map((change) => change.kind)).toEqual([
      "gone",
      "back",
      "same",
    ]);
  });
});

describe("what Restore would change", () => {
  const base = versionDraft({
    title: "Our bread",
    slug: "our-bread",
    data: { doc: doc(paragraph("We bake every day.")) },
  });

  test("is nothing when the version is what's there now", () => {
    expect(differences(base, { ...base }, EMPTY).same).toBe(true);
  });

  test("names the fields that differ, saying an empty one in words, and leaves the address alone", () => {
    const version = { ...base, title: "Our rolls", summary: "Rolls, every morning", slug: "rolls" };
    const found = differences(base, version, EMPTY);
    expect(found.same).toBe(false);
    expect(found.fields.map(({ field, pieces }) => `${field}: ${said(pieces)}`)).toEqual([
      "title: Our [-bread-]{+rolls+}",
      "summary: [-Filled in automatically-]{+Rolls, every morning+}",
    ]);
    expect(found.others).toEqual([]);
  });

  test("says when the featured image, the tags or search engines' choice differ", () => {
    const version = {
      ...base,
      featuredImageId: "11111111-1111-4111-8111-111111111111",
      tagIds: ["b", "a"],
      noindex: true,
    };
    expect(differences({ ...base, tagIds: ["a", "b"] }, version, EMPTY).others).toEqual([
      "featured",
      "noindex",
    ]);
    expect(differences(base, version, EMPTY).others).toEqual(["featured", "tags", "noindex"]);
  });

  test("reads a version as the server sends it", () => {
    const version = versionDraft({
      title: "Our bread",
      slug: "our-bread",
      data: {
        doc: doc(paragraph("We bake every day."), paragraph("")),
        summary: null,
        featuredImage: null,
        seo: { title: null, description: null, noindex: false },
        tagIds: [],
      },
    });
    expect(differences(base, version, EMPTY).same).toBe(true);
  });
});
