import {
  type BlockNode,
  type Doc,
  type InlineNode,
  isAllowedHref,
  isMediaId,
  type Mark,
  type TableCell,
} from "./doc.ts";

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);
}

export interface RenderedDoc {
  /** Safe to print as it is: everything people typed has been escaped. */
  html: string;
  /** Plain text, with a blank line between blocks. */
  text: string;
}

// In stored HTML, links to other entries are placeholders, resolved when a page is rendered,
// so moving or unpublishing a page updates everything that links to it (PLAN.md §8).
const ENTRY_PREFIX = "entry:";
const PLACEHOLDER_PREFIX = "tend:entry:";

function hrefAttribute(href: string): string {
  return href.startsWith(ENTRY_PREFIX)
    ? `${PLACEHOLDER_PREFIX}${href.slice(ENTRY_PREFIX.length)}`
    : escapeHtml(href);
}

const MARK_TAGS: Record<string, string> = {
  bold: "strong",
  italic: "em",
  underline: "u",
  strike: "s",
  code: "code",
};

function applyMarks(html: string, marks: Mark[] | undefined): string {
  // Links go on the outside, so the tags always nest properly.
  const ordered = [...(marks ?? [])].sort(
    (a, b) => Number(a.type === "link") - Number(b.type === "link"),
  );
  let result = html;
  for (const mark of ordered) {
    if (mark.type === "link") {
      if (isAllowedHref(mark.attrs.href)) {
        result = `<a href="${hrefAttribute(mark.attrs.href)}">${result}</a>`;
      }
    } else {
      const tag = MARK_TAGS[mark.type];
      if (tag) result = `<${tag}>${result}</${tag}>`;
    }
  }
  return result;
}

function renderInline(nodes: InlineNode[] | undefined): { html: string; text: string } {
  let html = "";
  let text = "";
  for (const node of nodes ?? []) {
    if (node.type === "text") {
      html += applyMarks(escapeHtml(node.text), node.marks);
      text += node.text;
    } else if (node.type === "hardBreak") {
      html += "<br>";
      text += "\n";
    }
  }
  return { html, text };
}

const SECTION_CLASSES: Record<string, string> = {
  intro: "t-intro",
  pictureText: "t-picture-text",
  contact: "t-contact",
  columns: "t-side",
  numbers: "t-side t-numbers",
  quote: "t-quote",
  questions: "t-questions",
  cta: "t-cta",
};

const IMAGE_SIZES = new Set(["normal", "wide", "full"]);

/** The section being drawn, for what its pictures are for. */
interface Within {
  kind: string;
  preset: string | undefined;
  /** How many pictures it has had so far. */
  pictures: number;
  /** Its label: the short line of words straight before its own first heading. */
  label?: BlockNode | undefined;
}

function hasWords(block: BlockNode | undefined): boolean {
  return (
    (block?.type === "paragraph" || block?.type === "heading") &&
    renderInline(block.content).text.trim() !== ""
  );
}

function isSubheading(block: BlockNode | undefined): boolean {
  return block?.type === "heading" && block.attrs?.level === 3;
}

/** The kinds of section whose Subheadings each start a part: a card, a figure or a question. */
const WITH_PARTS = new Set(["columns", "numbers", "questions"]);
/** Longer than this and a line is a sentence, which small capitals would make hard to read. */
const LABEL_LENGTH = 60;

/**
 * A section's label: a short line straight before its first heading, which says what the
 * section is about in a word or two. It's small, so the heading is still what's read first.
 * The heading has to be the section's own: the line before a part's Subheading is the
 * section's words, not a label for its first part.
 */
function labelOf(
  blocks: readonly BlockNode[] | undefined,
  kind: string | undefined,
): BlockNode | undefined {
  const list = blocks ?? [];
  const at = list.findIndex((block) => block.type === "heading" && hasWords(block));
  if (at <= 0 || (WITH_PARTS.has(kind ?? "") && isSubheading(list[at]))) return undefined;
  const before = list[at - 1];
  if (before?.type !== "paragraph") return undefined;
  const words = renderInline(before.content).text.trim();
  return words !== "" && words.length <= LABEL_LENGTH ? before : undefined;
}

/**
 * The parts of a section that puts things side by side, or opens them one by one. Each starts
 * at a Subheading, with the picture straight before it when pictures belong to parts. What
 * comes before the first is the section's own opening. So a part needs no block of its own:
 * it's as long as what's written under its heading.
 */
function partsOf(
  blocks: readonly BlockNode[] | undefined,
  withPictures: boolean,
): { opening: BlockNode[]; parts: BlockNode[][] } {
  const list = blocks ?? [];
  const opening: BlockNode[] = [];
  const parts: BlockNode[][] = [];
  let current = opening;
  list.forEach((block, index) => {
    const itsPicture = withPictures && block.type === "image" && isSubheading(list[index + 1]);
    const afterItsPicture = withPictures && list[index - 1]?.type === "image";
    if (itsPicture || (isSubheading(block) && !afterItsPicture)) {
      current = [];
      parts.push(current);
    }
    current.push(block);
  });
  return { opening, parts };
}

/**
 * Inside a Picture and text section, a picture takes half the width, whatever it was set to.
 * A Big intro's first picture is the photo it opens with: behind its words, right across the
 * page, or beside them.
 */
function pictureSize(chosen: string, within: Within | undefined): string {
  if (within?.kind === "pictureText") return "half";
  // One of several side by side, and the face of whoever said something.
  if (within?.kind === "columns" || within?.kind === "numbers") return "item";
  if (within?.kind === "quote") return "face";
  if (within?.kind === "intro") {
    within.pictures++;
    if (within.pictures > 1) return "normal";
    return within.preset === "2" ? "full" : "half";
  }
  return IMAGE_SIZES.has(chosen) ? chosen : "normal";
}

/**
 * A picture is stored as a placeholder naming it, and becomes a real one when a page is
 * shown, so replacing it or changing its description in Media changes every page at once.
 */
function imagePlaceholder(
  attrs: Extract<BlockNode, { type: "image" }>["attrs"],
  within: Within | undefined,
): string {
  const size = pictureSize(attrs.size, within);
  const parts = [`data-id="${attrs.mediaId}"`, `data-size="${size}"`];
  if (attrs.alt) parts.push(`data-alt="${escapeHtml(attrs.alt)}"`);
  if (attrs.decorative === true) parts.push('data-decorative=""');
  if (attrs.caption) parts.push(`data-caption="${escapeHtml(attrs.caption)}"`);
  return `<tend-image ${parts.join(" ")}></tend-image>`;
}

type Picture = Extract<BlockNode, { type: "image" }>;

/** A picture as wide as the words, which can sit beside others like it. */
function atWordsWidth(block: BlockNode | undefined): block is Picture {
  return (
    block?.type === "image" &&
    isMediaId(block.attrs?.mediaId) &&
    pictureSize(block.attrs.size, undefined) === "normal"
  );
}

/**
 * The pictures as wide as the words from here on, one after another, and where the last one
 * is. An empty line between two of them shows nothing, so it doesn't keep them apart.
 */
function picturesInARow(
  blocks: readonly BlockNode[],
  from: number,
): { pictures: Picture[]; last: number } {
  const pictures: Picture[] = [];
  let last = from;
  for (let at = from; at < blocks.length; at++) {
    const block = blocks[at];
    if (atWordsWidth(block)) {
      pictures.push(block);
      last = at;
    } else if (block?.type !== "paragraph" || renderInline(block.content).text.trim() !== "") {
      break;
    }
  }
  return { pictures, last };
}

/** A cell's span, from a whole number that was checked when it was saved, and is again here. */
function spanAttributes(cell: TableCell): string {
  const span = (name: string, value: unknown) =>
    Number.isSafeInteger(value) && (value as number) > 1 && (value as number) <= 20
      ? ` ${name}="${value}"`
      : "";
  return span("colspan", cell.attrs?.colspan) + span("rowspan", cell.attrs?.rowspan);
}

/**
 * Turns a document into the HTML visitors get. Stored documents are validated when saved,
 * but this still only knows the node types it can make safe. Anything else is dropped, so
 * a bad row in the database can't put markup on the page.
 */
function renderBlocks(
  blocks: readonly BlockNode[] | undefined,
  out: RenderedDoc,
  section?: Within,
  /** The document's own blocks, not ones inside a section, a list or a quote. */
  top = false,
): void {
  const html: string[] = [];
  const text: string[] = [];

  const child = (nodes: readonly BlockNode[] | undefined, inSection = section) => {
    const inner: RenderedDoc = { html: "", text: "" };
    renderBlocks(nodes, inner, inSection);
    if (inner.text) text.push(inner.text);
    return inner.html;
  };

  const list = blocks ?? [];
  for (let index = 0; index < list.length; index++) {
    const block = list[index] as BlockNode;
    switch (block.type) {
      case "paragraph": {
        const inline = renderInline(block.content);
        if (inline.text.trim() === "") break;
        html.push(
          block === section?.label
            ? `<p class="t-label">${inline.html}</p>`
            : `<p>${inline.html}</p>`,
        );
        text.push(inline.text);
        break;
      }
      case "heading": {
        const level = [2, 3, 4].includes(block.attrs?.level) ? block.attrs.level : 2;
        const inline = renderInline(block.content);
        if (inline.text.trim() === "") break;
        html.push(`<h${level}>${inline.html}</h${level}>`);
        text.push(inline.text);
        break;
      }
      case "bulletList":
      case "orderedList": {
        // An empty bullet is just a stray line left over from editing.
        const items = (block.content ?? [])
          .map((item) => child(item.content))
          .filter((inner) => inner !== "")
          .map((inner) => `<li>${inner}</li>`)
          .join("");
        if (items === "") break;
        if (block.type === "bulletList") {
          html.push(`<ul>${items}</ul>`);
        } else {
          const start = block.attrs?.start;
          html.push(
            Number.isSafeInteger(start) && start !== 1
              ? `<ol start="${start}">${items}</ol>`
              : `<ol>${items}</ol>`,
          );
        }
        break;
      }
      case "blockquote": {
        const inner = child(block.content);
        if (inner !== "") html.push(`<blockquote>${inner}</blockquote>`);
        break;
      }
      case "codeBlock": {
        const code = (block.content ?? []).map((node) => node.text ?? "").join("");
        if (code.trim() === "") break;
        html.push(`<pre><code>${escapeHtml(code)}</code></pre>`);
        text.push(code);
        break;
      }
      case "horizontalRule":
        html.push("<hr>");
        break;
      case "table": {
        const rows = (block.content ?? []).filter((row) => row.type === "tableRow");
        // A first row of headings heads the columns. Any other heading heads its row.
        const head = rows[0]?.content?.every((cell) => cell.type === "tableHeader")
          ? rows[0]
          : undefined;
        let words = false;
        const row = (cells: readonly TableCell[] | undefined, inHead: boolean) =>
          `<tr>${(cells ?? [])
            .map((cell) => {
              const tag = cell.type === "tableHeader" ? "th" : "td";
              const inner = child(cell.content);
              if (inner !== "") words = true;
              const scope = tag === "th" ? ` scope="${inHead ? "col" : "row"}"` : "";
              return `<${tag}${scope}${spanAttributes(cell)}>${inner}</${tag}>`;
            })
            .join("")}</tr>`;
        const parts = [
          head ? `<thead>${row(head.content, true)}</thead>` : "",
          `<tbody>${rows
            .filter((each) => each !== head)
            .map((each) => row(each.content, false))
            .join("")}</tbody>`,
        ];
        // A table with nothing in it is left behind from editing, like an empty paragraph.
        if (words) html.push(`<table class="t-table">${parts.join("")}</table>`);
        break;
      }
      case "button": {
        const { href, label } = block.attrs ?? { href: "", label: "" };
        if (!label || !isAllowedHref(href)) break;
        html.push(
          `<p class="t-button-row"><a class="t-button" href="${hrefAttribute(href)}">${escapeHtml(label)}</a></p>`,
        );
        text.push(label);
        break;
      }
      case "image": {
        if (!isMediaId(block.attrs?.mediaId)) break;
        // Two or more as wide as the words, one after another, are put together, for the
        // theme to show side by side. Which rows they make depends on the pictures, so that's
        // decided as the page is shown (site/placeholders.ts).
        const row = top && atWordsWidth(block) ? picturesInARow(list, index) : undefined;
        if (row && row.pictures.length > 1) {
          const placeholders = row.pictures.map((each) => imagePlaceholder(each.attrs, undefined));
          html.push(`<tend-gallery>${placeholders.join("")}</tend-gallery>`);
          for (const each of row.pictures) if (each.attrs.caption) text.push(each.attrs.caption);
          index = row.last;
          break;
        }
        html.push(imagePlaceholder(block.attrs, section));
        if (block.attrs.caption) text.push(block.attrs.caption);
        break;
      }
      case "section": {
        const { kind, tone, align, preset } = block.attrs ?? {};
        const name = SECTION_CLASSES[kind];
        if (!name) break;
        const classes = [
          name,
          `t-tone-${escapeHtml(tone ?? "none")}`,
          `t-align-${escapeHtml(align ?? "left")}`,
        ];
        const within: Within = {
          kind,
          preset,
          pictures: 0,
          label: labelOf(block.content, kind),
        };
        let inner: string;
        if (kind === "columns" || kind === "numbers" || kind === "questions") {
          const { opening, parts } = partsOf(block.content, kind !== "questions");
          const start = child(opening, within);
          // Under the section's own heading, each part's is the next level down. Without one,
          // they're the section's headings, so nobody going by headings finds a level missing.
          const level = opening.some((each) => each.type === "heading" && hasWords(each)) ? 3 : 2;
          const drawn = parts
            .map((part, index) => {
              const at = part.findIndex(isSubheading);
              const heading = part[at] as Extract<BlockNode, { type: "heading" }>;
              const words = renderInline(heading.content);
              const before = child(part.slice(0, at), within);
              if (words.text.trim() !== "") text.push(words.text);
              const after = child(part.slice(at + 1), within);
              if (kind === "questions") {
                // A question with no words is only its answer, which nothing would open.
                if (words.text.trim() === "") return after;
                return `<details class="t-question"${index === 0 ? " open" : ""}><summary><h${level}>${words.html}</h${level}></summary>${after ? `<div class="t-answer">${after}</div>` : ""}</details>`;
              }
              // A figure isn't a heading: it's said with the line under it, as one thing.
              const title =
                words.text.trim() === ""
                  ? ""
                  : kind === "numbers"
                    ? `<p class="t-figure">${words.html}</p>`
                    : `<h${level}>${words.html}</h${level}>`;
              const all = [before, title, after].filter(Boolean).join("\n");
              return all ? `<div class="t-item">${all}</div>` : "";
            })
            .filter(Boolean)
            .join("");
          const list = drawn
            ? `<div class="${kind === "questions" ? "t-questions-list" : "t-items"}">${drawn}</div>`
            : "";
          const head =
            kind === "questions" && start ? `<div class="t-questions-head">${start}</div>` : start;
          inner = [head, list].filter(Boolean).join("\n");
        } else if (kind === "quote") {
          // Whoever said it, the picture and the lines straight after their words, are kept
          // together, so a theme can put a face beside a name.
          const all = block.content ?? [];
          const said = all.findIndex((each) => each.type === "blockquote");
          let end = said + 1;
          while (said !== -1 && (all[end]?.type === "image" || all[end]?.type === "paragraph")) {
            end++;
          }
          const by = said === -1 ? [] : all.slice(said + 1, end);
          const before = child(said === -1 ? all : all.slice(0, said + 1), within);
          const face = child(
            by.filter((each) => each.type === "image"),
            within,
          );
          const who = child(
            by.filter((each) => each.type === "paragraph"),
            within,
          );
          const after = said === -1 ? "" : child(all.slice(end), within);
          const whoever = face + (who ? `<div class="t-quote-who">${who}</div>` : "");
          inner = [before, whoever ? `<div class="t-quote-by">${whoever}</div>` : "", after]
            .filter(Boolean)
            .join("\n");
        } else {
          inner = child(block.content, within);
        }
        // Contact & hours shows the business details from Settings, filled in when the page
        // is shown, so they're typed once and are the same everywhere.
        if (kind === "contact") inner += "<tend-business></tend-business>";
        if (inner === "") break;
        html.push(
          `<section class="${classes.join(" ")}" data-preset="${escapeHtml(preset ?? "1")}">${inner}</section>`,
        );
        break;
      }
    }
  }
  out.html = html.join("\n");
  out.text = text.join("\n\n");
}

/**
 * Which renderer a published version's stored HTML came from (PLAN.md §8). Raise it whenever
 * renderDoc's output changes for any document. Tend then renders every published version
 * again when it starts (content/rerender.ts), so the change, an escaping fix above all,
 * reaches pages that are already on the site. A test in content.test.ts fails until it's
 * raised. 3: pictures as wide as the words, one after another, are put together. 4: a
 * section's label, sections whose parts sit side by side or open one by one, and who a Quote
 * quotes.
 */
export const RENDER_VERSION = 4;

export function renderDoc(doc: Doc): RenderedDoc {
  const out: RenderedDoc = { html: "", text: "" };
  renderBlocks(doc.content, out, undefined, true);
  return out;
}

const SUMMARY_LENGTH = 160;

/**
 * The words of the first paragraph, which is what an automatic summary is made from: not a
 * heading, a button or a list that happens to come first. A Big intro's words count.
 */
export function leadText(doc: Doc): string {
  const find = (blocks: readonly BlockNode[] | undefined): string => {
    for (const block of blocks ?? []) {
      if (block.type === "paragraph") {
        const words = renderInline(block.content).text.trim();
        if (words) return words;
      } else if (block.type === "section") {
        // A section's label is a word or two above its heading, not what the page says first.
        const label = labelOf(block.content, block.attrs?.kind);
        const words = find(block.content?.filter((each) => each !== label));
        if (words) return words;
      }
    }
    return "";
  };
  return find(doc.content);
}

/** The start of the first paragraph, cut at a word. */
export function summarize(text: string): string {
  const first = (text.split("\n\n")[0] ?? "").replace(/\s+/g, " ").trim();
  if ([...first].length <= SUMMARY_LENGTH) return first;
  const cut = [...first].slice(0, SUMMARY_LENGTH).join("");
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 0 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

const PLACEHOLDER_LINK = /<a( class="t-button")? href="tend:entry:([0-9a-f-]{36})">(.*?)<\/a>/gs;

/** The entries a piece of stored HTML links to. */
export function placeholderIds(html: string): string[] {
  return [...new Set([...html.matchAll(PLACEHOLDER_LINK)].map((match) => match[2] as string))];
}

/**
 * Turns placeholders into real addresses. A link to something that isn't on the site right
 * now becomes plain text, so visitors never hit a dead end. Only markup this renderer wrote
 * can match, because everything typed has already been escaped.
 */
export function resolvePlaceholders(html: string, paths: ReadonlyMap<string, string>): string {
  return html.replace(
    PLACEHOLDER_LINK,
    (_, classAttribute: string | undefined, id: string, inner: string) => {
      const path = paths.get(id);
      return path ? `<a${classAttribute ?? ""} href="${escapeHtml(path)}">${inner}</a>` : inner;
    },
  );
}
