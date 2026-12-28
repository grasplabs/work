// A reply in Teams that quotes a message carries the quoted message in its
// own text: HTML, the quote in a `blockquote` Microsoft marks as a reply
// (an item type ending in `schema.skype.com/Reply`), naming who wrote it.
// What is quoted is someone else's words, often Stephen's own answer,
// never what the person said now. In their direct message, where the
// agent may keep what they say as their own word (chat/assistant/remember.ts,
// the check that a memory quotes their words), it is taken out before
// anything reads the message (webhook.ts): the message it answers is in
// that conversation already. Anywhere else it stays, as the only copy of
// what the reply answers. Read with workerd's own HTML parser
// (`HTMLRewriter`), by the element Teams marks, never by text.
//
// Any other quote someone puts in a message, in Slack or Teams, stays in
// it, each line marked with `>` as in Grasp: the Chat SDK's own plain text
// drops the mark, and Teams' `blockquote` with it, and the agent would
// take what is quoted for the person's own words.

import { paragraph, root, text as words, toPlainText, walkAst } from "chat";
import type { Root } from "chat";
import { z } from "zod";

/** The quote of a quoted reply, as Teams marks it, any scheme or case. */
const replyQuote = 'blockquote[itemtype$="schema.skype.com/Reply" i]';

/** A quoted line, `>` first but for tags, right above one that isn't. */
const quoteEnd =
  /^(?<quoted>(?:<[^>\n]*>|[ \t])*(?:&gt;|>).*)\n(?=[^\n])(?!(?:<[^>\n]*>|[ \t])*(?:&gt;|>))/gmu;

/**
 * `text`, as Teams sent it, with an empty line after each quote: in a
 * chat app a quote ends with its line, while the Chat SDK reads Markdown,
 * which takes the lines right under a quote, what they said of it, into it.
 */
const endedQuotes = (text: string): string =>
  text.replaceAll("\r\n", "\n").replaceAll(quoteEnd, "$<quoted>\n\n");

/** What starts a new line: the Chat SDK takes the tags out, and no more. */
const lineStart = "p, div, li, br";

/** Teams' HTML of a message, sent beside its `text`. */
const htmlSchema = z.object({
  contentType: z.literal("text/html"),
  content: z.string().regex(/<blockquote\b/iu),
});

/**
 * What a Teams message says: its `text`, or, where it holds a quote, its
 * HTML, as `text` often comes plain, which shows no quote.
 */
export const teamsWords = (
  text: string,
  attachments: readonly unknown[]
): string => {
  for (const attachment of attachments) {
    const html = htmlSchema.safeParse(attachment);
    if (html.success) {
      return html.data.content;
    }
  }
  return text;
};

/**
 * `text`, a Teams message's, with each quote in it as lines after `> `,
 * and, in a `direct` message, without the message it replies to, if any.
 */
export const markedQuotes = async (
  text: string,
  { direct }: { direct: boolean }
): Promise<string> => {
  let depth = 0;
  const rewriter = new HTMLRewriter()
    .on("blockquote", {
      element: (element) => {
        element.before("\n\n> ");
        depth += 1;
        element.onEndTag((end) => {
          depth -= 1;
          // What follows a quote in a quote is still quoted.
          end.after(depth === 0 ? "\n\n" : "\n> ");
        });
      },
      // A line break in HTML's own text is a space; two would end the quote.
      text: (chunk) => {
        chunk.replace(chunk.text.replaceAll(/\s+/gu, " "), { html: true });
      },
    })
    // An emoji's character is only in its `alt`.
    .on('emoji, img[itemtype$="schema.skype.com/Emoji" i]', {
      element: (element) => {
        element.replace(element.getAttribute("alt") ?? "");
      },
    })
    // The Chat SDK writes a `pre` on lines of its own, which have no mark.
    .on("blockquote pre", {
      element: (element) => {
        element.before("\n> ");
        element.removeAndKeepContent();
      },
    })
    .on(lineStart, {
      element: (element) => {
        element.before(depth === 0 ? "\n" : "\n> ");
      },
    });
  const replaced = direct
    ? new HTMLRewriter()
        .on(replyQuote, {
          element: (element) => {
            element.remove();
          },
        })
        .transform(new Response(text))
    : new Response(text);
  const marked = await rewriter.transform(replaced).text();
  // The one entity Teams writes that the Chat SDK doesn't read.
  return endedQuotes(marked.replaceAll("&nbsp;", " "));
};

/** What someone wrote, as plain text, each line of a quote in it after `> `. */
export const wordsWithQuotes = (written: Root): string =>
  toPlainText(
    // A copy: `walkAst` changes what it walks.
    walkAst(structuredClone(written), (node) =>
      node.type === "blockquote"
        ? paragraph([words(toPlainText(root([node])).replaceAll(/^/gmu, "> "))])
        : node
    )
  );
