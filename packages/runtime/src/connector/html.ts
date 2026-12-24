import { defaultTreeAdapter, html as htmlSpec, parse } from "parse5";
import type { DefaultTreeAdapterTypes, TreeAdapter } from "parse5";

import { ToolError } from "./server.ts";

// HTML read as a browser reads it, for a connector that reads a vendor's
// HTML (a notebook page, a chat message) and for core's Home (an
// invitation, a mail signature): parse5, the HTML standard's own parsing
// algorithm, so no markup passes for text and no text hides in markup.

/** An HTML document's tree, as `readHtml` builds it. */
export type HtmlDocument = DefaultTreeAdapterTypes.Document;

/** A node of an HTML tree: an element, a text, a comment, a document type. */
export type HtmlNode = DefaultTreeAdapterTypes.ChildNode;

/** An element of an HTML tree. */
export type HtmlElement = DefaultTreeAdapterTypes.Element;

type ParentNode = DefaultTreeAdapterTypes.ParentNode;

/**
 * The namespace of HTML's own elements: any other element of an HTML tree
 * is a drawing's (SVG) or a formula's (MathML). Typed as an element's
 * namespace: inferred, its declaration would name parse5's `html`, which
 * the connector SDK's type chunks (the compiler's build.ts) don't carry.
 */
export const htmlNamespace: HtmlElement["namespaceURI"] = htmlSpec.NS.HTML;

/**
 * The deepest an element may nest, as browsers bound it (Chromium's
 * parser, 512): HTML's tree construction looks through the elements open
 * around each tag, so markup nested deeper costs time by its depth
 * squared.
 */
const maxDepth = 512;

/**
 * Elements and their attributes per character of the HTML, at most, and
 * a few elements the parser implies (`html`, `head`, `body`, `tbody`):
 * a written element needs a tag of three characters at least, and an
 * attribute a character, so only formatting the parser opens again in
 * each paragraph (unclosed `<b>`s of different attributes), each time
 * with all its attributes, comes near it, at a cost of the square of the
 * HTML's length.
 */
const maxElements = (html: string): number => html.length + 16;

/**
 * parse5's own tree, but refusing markup past {@link maxDepth} or
 * {@link maxElements}: what keeps the tree it builds, and the memory,
 * linear in the HTML's length. One tag of thousands of attributes still
 * costs parse5's tokenizer their number squared, before any tree sees it:
 * that is left to the connector isolate's CPU limit, which ends the call.
 * Core has no such limit, so what reads HTML there bounds its length first.
 */
const boundedTree = (
  html: string
): TreeAdapter<DefaultTreeAdapterTypes.DefaultTreeAdapterMap> => {
  /** Each template's content, by the template: it nests at its depth. */
  const templates = new WeakMap<object, HtmlElement>();
  let elements = 0;
  /** Counts `count` elements and attributes against {@link maxElements}. */
  const built = (count: number): void => {
    elements += count;
    if (elements > maxElements(html)) {
      throw new ToolError("This text's markup is too complex to read", {
        code: "too_large",
      });
    }
  };
  /**
   * Refuses an element placed in `parent` past {@link maxDepth}, counted
   * where it is now: the tree builder moves whole branches deeper (the
   * adoption agency), so a depth noted when an element was placed can be
   * stale by the time it gets children.
   */
  const placed = (parent: ParentNode, node: HtmlNode): void => {
    if (!("tagName" in node)) {
      return;
    }
    let depth = 1;
    for (
      let at: ParentNode | null = templates.get(parent) ?? parent;
      at !== null && "tagName" in at;
      at = templates.get(at.parentNode ?? {}) ?? at.parentNode
    ) {
      depth += 1;
      if (depth > maxDepth) {
        throw new ToolError("This text's markup nests too deep to read", {
          code: "too_large",
        });
      }
    }
  };
  return {
    ...defaultTreeAdapter,
    createElement: (tagName, namespaceURI, attrs) => {
      built(1 + attrs.length);
      return defaultTreeAdapter.createElement(tagName, namespaceURI, attrs);
    },
    appendChild: (parent, node) => {
      placed(parent, node);
      defaultTreeAdapter.appendChild(parent, node);
    },
    // Before a table, an element the tree builder fosters there: looking
    // up its place costs the parent's children each time.
    insertBefore: (parent, node, before) => {
      built(parent.childNodes.length);
      placed(parent, node);
      defaultTreeAdapter.insertBefore(parent, node, before);
    },
    insertTextBefore: (parent, text, before) => {
      built(parent.childNodes.length);
      defaultTreeAdapter.insertTextBefore(parent, text, before);
    },
    // A `body` or `html` tag again adds its attributes to the element's,
    // looking through all it has.
    adoptAttributes: (recipient, attrs) => {
      built(recipient.attrs.length + attrs.length);
      defaultTreeAdapter.adoptAttributes(recipient, attrs);
    },
    setTemplateContent: (template, content) => {
      templates.set(content, template);
      defaultTreeAdapter.setTemplateContent(template, content);
    },
  };
};

/**
 * The tree of `html`, a whole document or a fragment of one, as a browser
 * parses it: what a browser would mend is mended, never refused. A
 * template's content is outside the tree. Markup that nests deeper than a
 * browser lets it (512 elements), or that would build more elements and
 * attributes than the HTML has characters, is refused with a `ToolError`
 * (`too_large`), so the tree, and the time and memory it takes, stays
 * linear in the HTML's length.
 */
export const readHtml = (html: string): HtmlDocument =>
  parse(html, { treeAdapter: boundedTree(html) });
