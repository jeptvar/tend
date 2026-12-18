import { mergeAttributes, Node } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as PmNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  NodeViewContent,
  type NodeViewProps,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditorState,
} from "@tiptap/react";
import { type ReactNode, useId } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import { Icon } from "../components/icons.tsx";
import { labelAt } from "../lib/doc.ts";
import { MoveButtons } from "./move.tsx";
import { examplePart, kindOf, layoutsOf, photoPlace } from "./sections.tsx";

const sectionButtonClass =
  "inline-flex min-h-11 min-w-11 items-center gap-2 rounded-xl px-3 text-sm font-medium hover:bg-ink/6 focus-visible:outline-3 focus-visible:outline-brand";

export interface ButtonOptions {
  /** Asks for the words and address of a button, through the link dialog. */
  onEdit: (position: number, attrs: { href: string; label: string }) => void;
}

function useIsEditable(editor: NodeViewProps["editor"]): boolean {
  return useEditorState({ editor, selector: ({ editor: current }) => current.isEditable });
}

function ButtonView({ node, getPos, extension, editor }: NodeViewProps) {
  const intl = useIntl();
  const { href, label } = node.attrs as { href: string; label: string };
  const editable = useIsEditable(editor);
  return (
    <NodeViewWrapper data-button-view="">
      {editable ? (
        <button
          type="button"
          className="tend-button"
          aria-label={intl.formatMessage({ id: "editor.buttonEdit" }, { label })}
          onClick={() => {
            const position = getPos();
            if (typeof position === "number") {
              (extension.options as ButtonOptions).onEdit(position, { href, label });
            }
          }}
        >
          {label}
          <Icon name="pencil" className="size-4 opacity-80" />
        </button>
      ) : (
        <span className="tend-button">{label}</span>
      )}
      {!href && (
        <span className="mt-2 block w-fit rounded-full bg-danger-soft px-3 py-1 font-sans text-sm text-danger">
          <FormattedMessage id="editor.buttonNoAddress" />
        </span>
      )}
    </NodeViewWrapper>
  );
}

/** A link that looks like a button. Its words and address come from the link dialog. */
export const ButtonNode = Node.create<ButtonOptions>({
  name: "button",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,

  addOptions() {
    return { onEdit: () => {} };
  },

  addAttributes() {
    return { href: { default: "" }, label: { default: "" } };
  },

  parseHTML() {
    return [
      {
        tag: "a.t-button",
        // Ahead of the rule that would read any <a> as ordinary linked words.
        priority: 60,
        getAttrs: (element) => ({
          href: element.getAttribute("href") ?? "",
          label: element.textContent ?? "",
        }),
      },
    ];
  },

  renderHTML({ HTMLAttributes, node }) {
    return [
      "a",
      mergeAttributes({ class: "t-button", href: HTMLAttributes.href }),
      node.attrs.label as string,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ButtonView);
  },
});

export interface RemovedSection {
  node: Record<string, unknown>;
  position: number;
}

export interface SectionOptions {
  /** Says it's gone and offers Undo, since this can take a lot of words with it. */
  onRemoved: (removed: RemovedSection) => void;
  /** Asks for a picture, and hands it over. */
  onPickImage: (use: (mediaId: string) => void) => void;
  /** Shows every kind of section, to add one at this place in the page. */
  onAddSection: (at: number) => void;
  /** Whether this person can change the business details a Contact & hours section shows. */
  canEditBusiness: boolean;
}

const TONES = [
  ["none", "editor.toneNone"],
  ["muted", "editor.toneMuted"],
  ["accent", "editor.toneAccent"],
] as const;
const ALIGNS = [
  ["left", "editor.alignLeft", "alignLeft"],
  ["center", "editor.alignCenter", "alignCenter"],
] as const;

/**
 * A choice among two or three, each a picture of what it does, with the chosen one raised.
 * They're radio buttons, so the arrow keys go from one to the next and each says its name.
 */
function Choice({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; name: string; drawing: ReactNode }[];
}) {
  const intl = useIntl();
  const id = useId();
  return (
    <div role="radiogroup" aria-labelledby={id} className="tend-choice">
      <span id={id} className="tend-choice-name">
        <FormattedMessage id={label} />
      </span>
      <span className="tend-choice-options">
        {options.map((option) => {
          const name = intl.formatMessage({ id: option.name });
          return (
            <label key={option.value} title={name}>
              <input
                type="radio"
                name={id}
                value={option.value}
                checked={value === option.value}
                onChange={() => onChange(option.value)}
                aria-label={name}
              />
              <span aria-hidden="true">{option.drawing}</span>
            </label>
          );
        })}
      </span>
    </div>
  );
}

function SectionView({
  node,
  updateAttributes,
  deleteNode,
  editor,
  extension,
  getPos,
}: NodeViewProps) {
  const intl = useIntl();
  const { kind, tone, align, preset } = node.attrs as {
    kind: string;
    tone: string;
    align: string;
    preset: string;
  };
  const editable = useIsEditable(editor);
  const options = extension.options as SectionOptions;
  const about = kindOf(kind);
  const hasPhoto = node.children.some((child) => child.type.name === "image");
  const layouts = layoutsOf(kind, hasPhoto);
  const layout = preset === "2" ? "2" : "1";

  /** This section as it is now, and where it starts, for something pressed in its bar. */
  function here(): { at: number; section: typeof node } | null {
    const at = getPos();
    const section = typeof at === "number" ? editor.state.doc.nodeAt(at) : null;
    return typeof at === "number" && section ? { at, section } : null;
  }

  function addPhoto(mediaId: string) {
    const found = here();
    if (!found) return;
    // To the part the cursor's in, where it's in one of this section's.
    const { $from } = editor.state.selection;
    const inside = $from.depth >= 1 && $from.before(1) === found.at;
    const place = photoPlace(found.section, inside ? $from.index(1) : null);
    if (place === null) return;
    const at = found.at + 1 + place;
    // The button may go once there's a photo, so the keyboard goes to the writing after it.
    editor
      .chain()
      .insertContentAt(at, { type: "image", attrs: { mediaId } })
      .command(({ tr }) => {
        tr.setSelection(Selection.near(tr.doc.resolve(at + 1), 1));
        return true;
      })
      .focus()
      .run();
  }

  /** Another part at the end, with words to type over, the first of them chosen. */
  function addPart() {
    const found = here();
    if (!found) return;
    const end = found.at + found.section.nodeSize - 1;
    // Into the writing at once, not a frame later as the editor's own focus is: what's typed
    // straight after pressing this is meant for the new part.
    editor.view.focus();
    editor
      .chain()
      .insertContentAt(
        end,
        examplePart(kind, (id) => intl.formatMessage({ id })),
      )
      .command(({ tr }) => {
        const added = tr.doc.nodeAt(end);
        if (added?.isTextblock) {
          tr.setSelection(TextSelection.create(tr.doc, end + 1, end + 1 + added.content.size));
        }
        return true;
      })
      .scrollIntoView()
      .run();
  }

  return (
    <NodeViewWrapper
      className="tend-section"
      data-kind={kind}
      data-tone={tone}
      data-align={align}
      data-layout={layout}
    >
      <div contentEditable={false} className="tend-section-bar">
        <div className="tend-section-head me-auto flex min-w-0 items-center gap-1">
          <span className="inline-flex min-h-11 min-w-0 items-center gap-2 text-sm font-semibold">
            <Icon name={about.icon} className="size-4.5 shrink-0 text-brand" />
            <FormattedMessage id={`insert.${about.id}`} />
          </span>
          {editable && (
            <MoveButtons
              editor={editor}
              getPos={getPos}
              labels={{
                up: intl.formatMessage({ id: "editor.sectionUp" }),
                down: intl.formatMessage({ id: "editor.sectionDown" }),
              }}
              className={sectionButtonClass}
            />
          )}
        </div>
        {editable && (
          <>
            <div className="tend-section-choices">
              {photoPlace(node, null) !== null && (
                <button
                  type="button"
                  className={sectionButtonClass}
                  onClick={() => options.onPickImage(addPhoto)}
                >
                  <Icon name="media" className="size-4.5" />
                  <FormattedMessage id="editor.sectionAddPhoto" />
                </button>
              )}
              {about.addPart && (
                <button type="button" className={sectionButtonClass} onClick={addPart}>
                  <Icon name="add" className="size-4.5" />
                  <FormattedMessage id={about.addPart} />
                </button>
              )}
              {layouts && (
                <Choice
                  label={layouts.label}
                  value={layout}
                  onChange={(value) => updateAttributes({ preset: value })}
                  options={layouts.options}
                />
              )}
              <Choice
                label="editor.sectionTone"
                value={tone}
                onChange={(value) => updateAttributes({ tone: value })}
                options={TONES.map(([each, name]) => ({
                  value: each,
                  name,
                  drawing: <span className="tend-swatch" data-tone={each} />,
                }))}
              />
              <Choice
                label="editor.sectionAlign"
                value={align}
                onChange={(value) => updateAttributes({ align: value })}
                options={ALIGNS.map(([each, name, icon]) => ({
                  value: each,
                  name,
                  drawing: <Icon name={icon} />,
                }))}
              />
            </div>
            <button
              type="button"
              className={`${sectionButtonClass} tend-section-remove`}
              aria-label={intl.formatMessage({ id: "editor.sectionRemove" })}
              title={intl.formatMessage({ id: "editor.sectionRemove" })}
              onClick={() => {
                const position = getPos();
                const removed = node.toJSON() as Record<string, unknown>;
                // A step of its own, so Undo brings back this and not the typing before it.
                editor.view.dispatch(closeHistory(editor.state.tr));
                deleteNode();
                // This button has just gone, so focus goes back to the writing.
                editor.commands.focus();
                options.onRemoved({
                  node: removed,
                  position: typeof position === "number" ? position : 0,
                });
              }}
            >
              <Icon name="trash" className="size-4.5" />
            </button>
          </>
        )}
      </div>
      <NodeViewContent className="tend-section-words" />
      {kind === "contact" && (
        <div contentEditable={false} className="tend-section-details">
          <div className="dashed flex gap-4 bg-surface p-5 text-left text-base text-ink">
            <Icon name="contact" className="size-6 text-brand" />
            <div className="min-w-0">
              <p>
                <FormattedMessage id="editor.contactDetails" />
              </p>
              {options.canEditBusiness && (
                <a
                  href="/admin/settings/business"
                  target="_blank"
                  rel="noopener"
                  className="mt-1 inline-flex min-h-11 items-center font-medium text-brand underline underline-offset-4"
                >
                  <FormattedMessage id="editor.contactEdit" />
                </a>
              )}
            </div>
          </div>
        </div>
      )}
      {editable && (
        // Under each section, the way to put another after it.
        <div contentEditable={false} className="tend-section-add">
          <button
            type="button"
            onClick={() => {
              const found = here();
              if (found) options.onAddSection(found.at + found.section.nodeSize);
            }}
          >
            <Icon name="add" className="size-4.5" />
            <FormattedMessage id="sections.add" />
          </button>
        </div>
      )}
    </NodeViewWrapper>
  );
}

const labelsKey = new PluginKey<DecorationSet>("tendSectionLabels");

/**
 * Marks each section's label, so it's drawn small above the heading while it's written as it
 * is on the site. By the server's own rule: CSS can't count a line's letters.
 */
function labelsIn(doc: PmNode, sectionName: string): DecorationSet {
  const found: Decoration[] = [];
  doc.forEach((section, offset) => {
    if (section.type.name !== sectionName) return;
    const at = labelAt(
      String(section.attrs.kind),
      section.children.map((child) => ({
        type: child.type.name,
        level: Number(child.attrs.level),
        words: child.textContent,
      })),
    );
    if (at === null) return;
    let from = offset + 1;
    for (let index = 0; index < at; index++) from += section.child(index).nodeSize;
    found.push(Decoration.node(from, from + section.child(at).nodeSize, { class: "tend-label" }));
  });
  return DecorationSet.create(doc, found);
}

/** A page's sections, of whichever kind (sections.tsx). */
export const SectionNode = Node.create<SectionOptions>({
  name: "section",
  // Ahead of the usual Backspace and Delete, which don't know about it. See below.
  priority: 1000,
  // Its own group, so it can only sit at the top level of a page. The server checks that too.
  group: "section",
  content: "block+",
  defining: true,
  isolating: true,
  // Not as one lump: Backspace below it would select the lot, and the next key would replace it.
  selectable: false,

  addOptions() {
    return {
      onRemoved: () => {},
      onPickImage: () => {},
      onAddSection: () => {},
      canEditBusiness: false,
    };
  },

  // A section is a box of its own, so Backspace and Delete at its edge don't pull the words on
  // the other side in or out of it. Left to itself, the browser would do just that.
  addKeyboardShortcuts() {
    return {
      Backspace: ({ editor }) => {
        const { $from, empty } = editor.state.selection;
        if (!empty || $from.depth !== 1 || $from.parentOffset !== 0) return false;
        if ($from.parent.content.size === 0) return false;
        const before = $from.before(1);
        if (editor.state.doc.resolve(before).nodeBefore?.type.name !== this.name) return false;
        // Into the end of the section, as the cursor would go on any other line.
        return editor.commands.command(({ tr, state }) => {
          tr.setSelection(Selection.near(state.doc.resolve(before - 1), -1));
          return true;
        });
      },
      Delete: ({ editor }) => {
        const { $from, empty } = editor.state.selection;
        if (!empty || $from.parentOffset !== $from.parent.content.size) return false;
        if ($from.depth === 1) {
          // An empty line goes, as usual. Only words stay put.
          if ($from.parent.content.size === 0) return false;
          const after = editor.state.doc.resolve($from.after(1)).nodeAfter;
          return after?.type.name === this.name;
        }
        // At the very end of a section's last line, there's nothing inside it left to delete.
        const atSectionEnd =
          $from.node(1).type.name === this.name && $from.end(1) === $from.after($from.depth);
        return atSectionEnd;
      },
    };
  },

  addAttributes() {
    return {
      kind: { default: "intro" },
      preset: { default: "1" },
      tone: { default: "none" },
      align: { default: "left" },
    };
  },

  parseHTML() {
    return [{ tag: "section[data-tend-section]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["section", mergeAttributes(HTMLAttributes, { "data-tend-section": "" }), 0];
  },

  addNodeView() {
    return ReactNodeViewRenderer(SectionView);
  },

  addProseMirrorPlugins() {
    const name = this.name;
    return [
      new Plugin({
        key: labelsKey,
        state: {
          init: (_, { doc }) => labelsIn(doc, name),
          // Only when the writing changes: moving the cursor leaves the labels where they are.
          apply: (tr, labels) => (tr.docChanged ? labelsIn(tr.doc, name) : labels),
        },
        props: { decorations: (state) => labelsKey.getState(state) },
      }),
    ];
  },
});
