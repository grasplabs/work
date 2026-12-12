import * as stylex from "@stylexjs/stylex";
import {
  Details,
  DetailsContent,
  DetailsSummary,
} from "@tiptap/extension-details";
import { Highlight } from "@tiptap/extension-highlight";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import { InputRule, Node } from "@tiptap/react";
import type {
  AnyExtension,
  JSONContent,
  MarkdownLexerConfiguration,
  MarkdownParseHelpers,
  MarkdownRendererHelpers,
  MarkdownToken,
} from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";

import { AiKeys } from "./ai-plugin.ts";
import type { AiHolder } from "./ai-plugin.ts";
import { CheckMarksExtension } from "./check-plugin.ts";
import type { CheckHolder } from "./check-plugin.ts";
import { SlashKeys } from "./slash.ts";
import type { SlashHolder } from "./slash.ts";
import { editorStyles } from "./styles.ts";

// What the document editor (document-editor.tsx) writes with, and how it
// reads and writes Markdown (@tiptap/markdown), after Damsko's own editor
// (grasplabs/ui, document-editor/extensions.ts): StarterKit's headings 1
// to 3, lists, quote, code, rule, bold, italic, underline (`<u>…</u>`),
// strike and links; a
// checklist (`- [ ]`), highlight (`==…==`), GitHub's tables, a callout
// written as GitHub's alert (`> [!NOTE]`) and a collapsible section
// written as GitHub's `<details>`, opened by `>>> `. Each node wears the
// editor's styles as its class, so what is written reads as the page.

/** The words the extensions say, read when drawn, so a change of language needs no new editor. */
export interface EditorWords {
  placeholder: string;
  heading: string;
  summary: string;
  expand: string;
  collapse: string;
  /** A checklist item's box, named by its words. */
  checkbox: (words: string) => string;
  /** An empty line's whisper, where Space asks Grasp to write; none without writing help. */
  emptyLine: string | null;
}

/** Holds the words for the life of one editor; given anew when they change. */
export class WordsHolder {
  #words: EditorWords;
  constructor(words: EditorWords) {
    this.#words = words;
  }
  get(): EditorWords {
    return this.#words;
  }
  set(words: EditorWords): void {
    this.#words = words;
  }
}

const classOf = (...styles: (stylex.StyleXStyles | false)[]): string =>
  stylex.props(...styles).className ?? "";

/** Whether a token's field holds tokens: the section's tokenizer puts its summary's there. */
const isTokens = (value: unknown): value is MarkdownToken[] =>
  Array.isArray(value);

/** A section in Markdown, as GitHub renders it: `<details>`, its `<summary>` line, then its body. */
const DETAILS =
  /^<details>[ \t]*\n?[ \t]*<summary>(?<summary>[^\n]*?)<\/summary>[ \t]*\n(?<body>[\s\S]*?)\n?<\/details>[ \t]*(?:\n|$)/u;

/** The collapsible section: Tiptap's, written as GitHub's `<details>` and opened by `>>> `. */
const section = (words: WordsHolder) =>
  Details.extend({
    markdownTokenizer: {
      name: "details",
      level: "block",
      start: (source: string) => source.indexOf("<details>"),
      tokenize: (
        source: string,
        _tokens: MarkdownToken[],
        lexer: MarkdownLexerConfiguration
      ) => {
        const match = DETAILS.exec(source);
        return match === null
          ? undefined
          : {
              type: "details",
              raw: match[0],
              summaryTokens: lexer.inlineTokens(
                (match.groups?.summary ?? "").trim()
              ),
              tokens: lexer.blockTokens((match.groups?.body ?? "").trim()),
            };
      },
    },
    parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) => {
      const summaryTokens = isTokens(token.summaryTokens)
        ? token.summaryTokens
        : [];
      const body = helpers.parseChildren(token.tokens ?? []);
      return {
        type: "details",
        content: [
          {
            type: "detailsSummary",
            content: helpers.parseInline(summaryTokens),
          },
          {
            type: "detailsContent",
            content: body.length > 0 ? body : [{ type: "paragraph" }],
          },
        ],
      };
    },
    renderMarkdown: (node: JSONContent, helpers: MarkdownRendererHelpers) => {
      const [summary, body] = node.content ?? [];
      const title = helpers
        .renderChildren(summary?.content ?? [])
        .replaceAll("\n", " ");
      const inside = helpers.renderChildren(body?.content ?? [], "\n\n").trim();
      return `<details>\n<summary>${title}</summary>\n\n${inside}\n\n</details>`;
    },
    addInputRules() {
      return [
        new InputRule({
          find: /^>>>\s$/u,
          handler: ({ range, chain }) => {
            chain()
              .deleteRange(range)
              .setDetails()
              .updateAttributes("details", { open: true })
              .run();
          },
        }),
      ];
    },
    // Tiptap's view, drawn open, opens itself a moment later by a plain
    // toggle; when the open state came in first (`>>> ` sets it at once),
    // that toggle shut the section. After it, the drawing follows the node
    // again (as Damsko's editor does).
    addNodeView() {
      const parent = this.parent?.();
      if (parent === undefined || parent === null) {
        return null;
      }
      return (props) => {
        const view = parent(props);
        const own = view.update?.bind(view);
        let latest = props.node;
        if (own !== undefined) {
          view.update = (node, decorations, inner) => {
            const kept = own(node, decorations, inner);
            if (kept) {
              latest = node;
            }
            return kept;
          };
          setTimeout(() => {
            own(latest, [], props.innerDecorations);
          }, 0);
        }
        return view;
      };
    },
  }).configure({
    persist: true,
    HTMLAttributes: { class: classOf(editorStyles.details) },
    renderToggleButton: ({ element, isOpen }) => {
      element.setAttribute("aria-expanded", String(isOpen));
      element.setAttribute(
        "aria-label",
        isOpen ? words.get().collapse : words.get().expand
      );
      element.className = classOf(
        editorStyles.toggle,
        isOpen && editorStyles.toggleOpen
      );
      // The holder of the summary and the body gives way to the grid. Set
      // once: ProseMirror reads a change to it as an edit.
      const holder = element.nextElementSibling;
      const holderClass = classOf(editorStyles.detailsHolder);
      if (holder !== null && holder.getAttribute("class") !== holderClass) {
        holder.setAttribute("class", holderClass);
      }
      if (element.dataset.wired === undefined) {
        element.dataset.wired = "";
        // A press opens or closes the section and leaves the caret where it was.
        element.addEventListener("mousedown", (event) => {
          event.preventDefault();
        });
      }
    },
  });

/** The tones of a callout, as GitHub names its alerts. */
const calloutTones = [
  "note",
  "tip",
  "important",
  "warning",
  "caution",
] as const;
type CalloutTone = (typeof calloutTones)[number];

const isTone = (value: unknown): value is CalloutTone =>
  calloutTones.some((tone) => tone === value);

/** `> [!NOTE]` and the quoted lines under it, up to the first line that is not quoted. */
const ALERT =
  /^> ?\[!(?<tone>NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*\n(?<body>(?:>[^\n]*(?:\n|$))*)/iu;

/** A callout: a note set apart in its tone, written as GitHub's alert, so plain Markdown reads it as a quote. */
const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return {
      tone: {
        default: "note",
        parseHTML: (element) => element.dataset.tone ?? "note",
        renderHTML: (attributes: { tone?: string }) => ({
          "data-tone": attributes.tone ?? "note",
        }),
      },
    };
  },
  parseHTML() {
    return [{ tag: "div[data-type=callout]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const tone: unknown = node.attrs.tone;
    const kind = isTone(tone) ? tone : "note";
    return [
      "div",
      {
        ...HTMLAttributes,
        "data-type": "callout",
        role: "note",
        class: classOf(editorStyles.callout, editorStyles[kind]),
      },
      0,
    ];
  },
  markdownTokenizer: {
    name: "callout",
    level: "block",
    start: (source: string) => source.search(/^> ?\[!/mu),
    tokenize: (
      source: string,
      _tokens: MarkdownToken[],
      lexer: MarkdownLexerConfiguration
    ) => {
      const match = ALERT.exec(source);
      return match === null
        ? undefined
        : {
            type: "callout",
            raw: match[0],
            tone: (match.groups?.tone ?? "note").toLowerCase(),
            tokens: lexer.blockTokens(
              (match.groups?.body ?? "").replaceAll(/^> ?/gmu, "").trim()
            ),
          };
    },
  },
  parseMarkdown: (token: MarkdownToken, helpers: MarkdownParseHelpers) => {
    const tone = isTone(token.tone) ? token.tone : "note";
    const body = helpers.parseChildren(token.tokens ?? []);
    return {
      type: "callout",
      attrs: { tone },
      content: body.length > 0 ? body : [{ type: "paragraph" }],
    };
  },
  renderMarkdown: (node: JSONContent, helpers: MarkdownRendererHelpers) => {
    const tone = isTone(node.attrs?.tone) ? node.attrs.tone : "note";
    const inside = helpers
      .renderChildren(node.content ?? [], "\n\n")
      .trim()
      .split("\n")
      .map((line) => (line === "" ? ">" : `> ${line}`))
      .join("\n");
    return `> [!${tone.toUpperCase()}]\n${inside}`;
  },
});

/** What one editor's extensions read from the page while it is drawn. */
export interface EditorHolders {
  words: WordsHolder;
  slash: SlashHolder;
  ai: AiHolder;
  check: CheckHolder;
}

/** Every extension one editor writes with. */
export const editorExtensions = ({
  words,
  slash,
  ai,
  check,
}: EditorHolders): AnyExtension[] => [
  StarterKit.configure({
    heading: {
      levels: [1, 2, 3],
      HTMLAttributes: { class: classOf(editorStyles.heading) },
    },
    paragraph: { HTMLAttributes: { class: classOf(editorStyles.paragraph) } },
    bulletList: {
      HTMLAttributes: {
        class: classOf(editorStyles.list, editorStyles.bullets),
      },
    },
    orderedList: {
      HTMLAttributes: {
        class: classOf(editorStyles.list, editorStyles.numbers),
      },
    },
    listItem: { HTMLAttributes: { class: classOf(editorStyles.item) } },
    blockquote: { HTMLAttributes: { class: classOf(editorStyles.quote) } },
    horizontalRule: { HTMLAttributes: { class: classOf(editorStyles.rule) } },
    code: { HTMLAttributes: { class: classOf(editorStyles.inlineCode) } },
    codeBlock: { HTMLAttributes: { class: classOf(editorStyles.codeBlock) } },
    bold: { HTMLAttributes: { class: classOf(editorStyles.strong) } },
    italic: { HTMLAttributes: { class: classOf(editorStyles.emphasis) } },
    strike: { HTMLAttributes: { class: classOf(editorStyles.deleted) } },
    link: {
      openOnClick: false,
      autolink: true,
      HTMLAttributes: {
        class: classOf(editorStyles.link),
        rel: "noopener noreferrer",
      },
    },
  }),
  Highlight.configure({
    HTMLAttributes: { class: classOf(editorStyles.highlight) },
  }),
  TaskList.configure({
    HTMLAttributes: { class: classOf(editorStyles.tasks) },
  }),
  TaskItem.configure({
    nested: true,
    a11y: {
      checkboxLabel: (node) => words.get().checkbox(node.textContent),
    },
    HTMLAttributes: { class: classOf(editorStyles.task) },
  }),
  section(words),
  DetailsSummary.configure({
    HTMLAttributes: { class: classOf(editorStyles.summary) },
  }),
  DetailsContent.configure({
    HTMLAttributes: { class: classOf(editorStyles.detailsBody) },
  }),
  TableKit.configure({
    table: {
      resizable: false,
      HTMLAttributes: { class: classOf(editorStyles.table) },
    },
    tableCell: { HTMLAttributes: { class: classOf(editorStyles.tableCell) } },
    tableHeader: {
      HTMLAttributes: {
        class: classOf(editorStyles.tableCell, editorStyles.tableHead),
      },
    },
  }),
  Callout,
  Placeholder.configure({
    emptyNodeClass: classOf(editorStyles.placeholder),
    includeChildren: true,
    placeholder: ({ editor, node, hasAnchor }) => {
      const said = words.get();
      if (node.type.name === "heading") {
        return said.heading;
      }
      if (node.type.name === "detailsSummary") {
        return said.summary;
      }
      if (editor.isEmpty) {
        return said.placeholder;
      }
      return hasAnchor &&
        node.type.name === "paragraph" &&
        said.emptyLine !== null &&
        editor.isFocused
        ? said.emptyLine
        : "";
    },
  }),
  SlashKeys.configure({ holder: slash }),
  AiKeys.configure({ holder: ai }),
  CheckMarksExtension.configure({ holder: check }),
  Markdown,
];
