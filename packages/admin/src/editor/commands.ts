import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import type { IconName } from "../components/icons.tsx";
import { SECTION_KINDS, type SectionKind, type Words } from "./sections.tsx";

export interface InsertHelpers {
  askForButton: () => void;
  /** Asks for a picture, then puts it in, or hands it to `use` when given. */
  askForImage: (use?: (mediaId: string) => void) => void;
  /** Shows every kind of section, to pick one. */
  askForSection: () => void;
  /** The admin's own words, for what a new section starts with. */
  words: Words;
}

export interface InsertItem {
  id: string;
  icon: IconName;
  /** More words people might type for this, in the "/" menu. */
  keywords: string;
  pagesOnly?: boolean;
  /** A kind of section, which the Insert button reaches through the picker instead. */
  section?: boolean;
  /** Whether it worked. Some things can't go where the cursor is, like a quote in a bullet. */
  run: (editor: Editor, helpers: InsertHelpers) => boolean;
}

/** Steps out of any lists and quotes, so a big block doesn't leave an empty line behind. */
function liftOutOfContainers(editor: Editor): void {
  for (let guard = 0; guard < 32; guard++) {
    const { $from } = editor.state.selection;
    if ($from.depth <= 1 || $from.parent.content.size > 0) return;
    if (!editor.commands.liftListItem("listItem") && !editor.commands.lift("blockquote")) return;
  }
}

/**
 * Puts a big block after the top-level one the cursor's in, replacing it if that's empty, or
 * at `at` when the place is given. The cursor is left in its first line, ready to type, with
 * that line's words chosen if it has some to type over.
 */
export function insertAtTopLevel(
  editor: Editor,
  content: Record<string, unknown>,
  at?: number,
): boolean {
  let position: number;
  let range: number | { from: number; to: number };
  if (at === undefined) {
    liftOutOfContainers(editor);
    const { $from } = editor.state.selection;
    const block = $from.node(1);
    const isEmptyParagraph = block?.type.name === "paragraph" && block.content.size === 0;
    position = block
      ? isEmptyParagraph
        ? $from.before(1)
        : $from.after(1)
      : editor.state.doc.content.size;
    range = isEmptyParagraph ? { from: position, to: $from.after(1) } : position;
  } else {
    position = Math.min(at, editor.state.doc.content.size);
    range = position;
  }
  return editor
    .chain()
    .focus()
    .insertContentAt(range, content)
    .command(({ tr }) => {
      const added = tr.doc.nodeAt(position);
      let from: number | undefined;
      let size = 0;
      added?.descendants((node, offset) => {
        if (from === undefined && node.isTextblock) {
          from = position + offset + 2;
          size = node.content.size;
        }
        return from === undefined;
      });
      if (from !== undefined) tr.setSelection(TextSelection.create(tr.doc, from, from + size));
      return true;
    })
    .run();
}

/**
 * Adds a section of one kind, where the cursor is or at `at`. A picture beside words has its
 * picture chosen first, so the section never sits there with nothing in it.
 */
export function insertSection(
  editor: Editor,
  kind: SectionKind,
  helpers: Pick<InsertHelpers, "askForImage" | "words">,
  at?: number,
): boolean {
  const make = (mediaId?: string) => ({
    type: "section",
    attrs: { kind: kind.kind, preset: kind.preset, tone: kind.tone, align: kind.align },
    content: [
      ...(mediaId ? [{ type: "image", attrs: { mediaId } }] : []),
      ...kind.start(helpers.words),
    ],
  });
  if (kind.pictureFirst) {
    helpers.askForImage((mediaId) => insertAtTopLevel(editor, make(mediaId), at));
    return true;
  }
  return insertAtTopLevel(editor, make(), at);
}

/** Everything that can be added, in the "/" menu and behind the Insert button. */
export const INSERT_ITEMS: InsertItem[] = [
  {
    id: "heading2",
    icon: "heading2",
    keywords: "heading title header big h2",
    run: (editor) => editor.chain().focus().setHeading({ level: 2 }).run(),
  },
  {
    id: "heading3",
    icon: "heading3",
    keywords: "subheading heading title header medium h3",
    run: (editor) => editor.chain().focus().setHeading({ level: 3 }).run(),
  },
  {
    id: "heading4",
    icon: "heading4",
    keywords: "small heading title header h4",
    run: (editor) => editor.chain().focus().setHeading({ level: 4 }).run(),
  },
  {
    id: "image",
    icon: "media",
    keywords: "image picture photo photograph upload media img",
    run: (_editor, { askForImage }) => {
      askForImage();
      return true;
    },
  },
  {
    id: "bulletList",
    icon: "bulletList",
    keywords: "bullet bulleted list unordered dots points ul",
    run: (editor) => editor.chain().focus().toggleBulletList().run(),
  },
  {
    id: "orderedList",
    icon: "orderedList",
    keywords: "numbered list ordered steps ol",
    run: (editor) => editor.chain().focus().toggleOrderedList().run(),
  },
  {
    id: "table",
    icon: "table",
    keywords: "table grid rows columns cells prices price list hours timetable",
    run: (editor) =>
      editor.chain().focus().insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run(),
  },
  {
    id: "quote",
    icon: "quote",
    keywords: "quote blockquote citation said",
    run: (editor) => editor.chain().focus().toggleBlockquote().run(),
  },
  {
    id: "code",
    icon: "code",
    keywords: "code snippet monospace programming pre",
    run: (editor) => editor.chain().focus().toggleCodeBlock().run(),
  },
  {
    id: "divider",
    icon: "divider",
    keywords: "divider line rule separator horizontal hr break",
    run: (editor) => editor.chain().focus().setHorizontalRule().run(),
  },
  {
    id: "button",
    icon: "button",
    keywords: "button link call action click",
    run: (_editor, { askForButton }) => {
      askForButton();
      return true;
    },
  },
  // Every kind of section at once, drawn, for someone who doesn't know their names yet.
  {
    id: "section",
    icon: "section",
    keywords: "section block part band row layout design",
    pagesOnly: true,
    run: (_editor, { askForSection }) => {
      askForSection();
      return true;
    },
  },
  ...SECTION_KINDS.map(
    (kind): InsertItem => ({
      id: kind.id,
      icon: kind.icon,
      keywords: kind.keywords,
      pagesOnly: true,
      section: true,
      run: (editor, helpers) => insertSection(editor, kind, helpers),
    }),
  ),
];

/**
 * What matches, best first: a name that starts with what was typed, then a word in the name,
 * then another word for it, then anything containing it. So "/di" is Divider, not Heading.
 */
export function matchingItems(items: InsertItem[], query: string, nameOf: (id: string) => string) {
  const words = query.trim().toLowerCase();
  if (!words) return items;
  const rank = (item: InsertItem): number => {
    const name = nameOf(item.id).toLowerCase();
    if (name.startsWith(words)) return 0;
    if (name.split(/\s+/).some((word) => word.startsWith(words))) return 1;
    if (item.keywords.split(/\s+/).some((word) => word.startsWith(words))) return 2;
    return 3;
  };
  return items
    .filter((item) => `${nameOf(item.id)} ${item.keywords}`.toLowerCase().includes(words))
    .map((item, index) => ({ item, index, score: rank(item) }))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map(({ item }) => item);
}
