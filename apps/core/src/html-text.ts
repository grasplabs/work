import { ToolError } from "@grasp-os/runtime/connector";
import { readHtml } from "@grasp-os/runtime/connector/formats";
import type {
  HtmlElement,
  HtmlNode,
} from "@grasp-os/runtime/connector/formats";

// HTML as the plain text it says: a calendar event's description and a
// mailbox's signature.

const htmlSkippedTags = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "head",
  "title",
]);
const htmlBlockTags = new Set([
  "p",
  "div",
  "li",
  "tr",
  "table",
  "ul",
  "ol",
  "dt",
  "dd",
  "hr",
  "address",
  "center",
  "header",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "pre",
  "section",
  "article",
]);

/** An address as it is compared with a link's words: "Acme.com" is https://www.acme.com/. */
const bareAddress = (address: string) =>
  address
    .toLowerCase()
    .replace(/^https?:\/\//u, "")
    .replace(/^www\./u, "")
    .replace(/\/$/u, "");
/** The number `text` writes, without how it is spaced. */
const bareNumber = (text: string) => text.replaceAll(/[\s().-]/gu, "");
/** The words of `link`, `said` as they stand, with where it leads after them unless they say so; one that leads nowhere a mail could say is its words. */
const linkText = (link: HtmlElement, said: string): string => {
  const href =
    link.attrs.find(({ name }) => name === "href")?.value.trim() ?? "";
  const { scheme = "", rest = "" } =
    /^(?<scheme>https?|mailto|tel):(?<rest>.*)$/iu.exec(href)?.groups ?? {};
  const kind = scheme.toLowerCase();
  const trimmed = rest.trim();
  const words = said.trim();
  if (kind === "" || words === "" || trimmed === "") {
    return said;
  }
  const at = said.indexOf(words);
  const lead = said.slice(0, at);
  const trail = said.slice(at + words.length);
  const withTarget = (target: string) =>
    `${lead}${words.replace(/:$/u, "")}: ${target}${trail}`;
  if (kind === "tel") {
    const number = trimmed.replaceAll(/\s+/gu, " ");
    return bareNumber(words) === bareNumber(number) ? said : withTarget(number);
  }
  if (kind === "mailto") {
    const address = trimmed.replace(/\?.*$/u, "");
    if (address === "" || /\s/u.test(address)) {
      return said;
    }
    return bareAddress(words) === bareAddress(address)
      ? said
      : withTarget(address);
  }
  if (!/^\/\/[^\s/?#]+/u.test(trimmed) || /\s/u.test(href)) {
    return said;
  }
  return bareAddress(words) === bareAddress(href) ? said : withTarget(href);
};

interface HtmlTextSink {
  out: string[];
  left: number;
}

const appendHtmlText = (sink: HtmlTextSink, chunk: string): void => {
  sink.left -= chunk.length;
  if (sink.left < 0) {
    throw new ToolError("This text's markup is too complex to read", {
      code: "too_large",
    });
  }
  sink.out.push(chunk);
};

/**
 * Walks a bounded HTML node list into plain text with block/line breaks.
 * `asShown`: as a mail shows it, so a line broken in the markup alone is none,
 * and with where a link leads after its words, unless they say so themselves.
 */
const collectHtmlText = (
  nodes: readonly HtmlNode[],
  sink: HtmlTextSink,
  asShown: boolean
): void => {
  for (const node of nodes) {
    if ("value" in node) {
      appendHtmlText(
        sink,
        asShown ? node.value.replaceAll(/\s+/gu, " ") : node.value
      );
    } else if ("tagName" in node) {
      const tag = node.tagName.toLowerCase();
      if (htmlSkippedTags.has(tag)) {
        continue;
      }
      if (tag === "br") {
        appendHtmlText(sink, "\n");
        continue;
      }
      if (asShown && tag === "a") {
        const inside: HtmlTextSink = { out: [], left: sink.left };
        collectHtmlText(node.childNodes, inside, asShown);
        appendHtmlText(sink, linkText(node, inside.out.join("")));
        continue;
      }
      if (tag === "td" || tag === "th") {
        appendHtmlText(sink, " ");
      }
      const isBlock = htmlBlockTags.has(tag);
      if (isBlock) {
        appendHtmlText(sink, "\n");
      }
      collectHtmlText(node.childNodes, sink, asShown);
      if (isBlock) {
        appendHtmlText(sink, "\n");
      }
    }
  }
};

/** Parses bounded HTML from a Google Calendar description or Gmail signature into plain text: none of markup too complex to read. */
export const htmlToPlainText = (bounded: string, asShown = false): string => {
  try {
    const sink: HtmlTextSink = { out: [], left: Math.max(bounded.length, 16) };
    collectHtmlText(readHtml(bounded).childNodes, sink, asShown);
    return sink.out.join("");
  } catch (error) {
    if (error instanceof ToolError) {
      return "";
    }
    throw error;
  }
};
