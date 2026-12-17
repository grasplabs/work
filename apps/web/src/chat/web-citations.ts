import type { ChatMessage } from "@grasp-os/shared/chat";
import { parseMarkdown } from "@grasp-os/ui/components/markdown";
import type { MarkdownRoot } from "@grasp-os/ui/components/markdown";

// An answer's links to the pages its web searches found, as numbered
// citations. Only an exact address a successful search of this answer gave
// back counts; every other link stays Grasp's ordinary one (answer-words.tsx).

type Result = Extract<ChatMessage, { role: "result" }>;
type Answer = Extract<ChatMessage, { role: "assistant" }>;
type Node = MarkdownRoot | MarkdownRoot["children"][number];

/** A page a web search found. */
export type WebPage = NonNullable<Result["webSources"]>[number];

/** The site a page is on, as people say it: "nato.int". */
export const siteOf = ({ host }: WebPage): string =>
  host.replace(/^www\./u, "");

/** What a page is called: its title, else its site. */
export const titleOf = (page: WebPage): string => page.title || siteOf(page);

/** A page the answer links to, by its number: the order it first does. */
export interface Citation {
  number: number;
  page: WebPage;
}

export interface CitedAnswer {
  /** The answer as it is drawn; Copy keeps the words the model wrote. */
  text: string;
  /** The pages it cites, by address, in the order of their numbers. */
  citations: ReadonlyMap<string, Citation>;
}

/** The pages the web searches of these replies found, each once, by address. */
export const webPagesOf = (
  replies: readonly Pick<Answer, "tools">[],
  results: ReadonlyMap<string, Result>
): ReadonlyMap<string, WebPage> => {
  const pages = new Map<string, WebPage>();
  for (const { tool, callId } of replies.flatMap((reply) => reply.tools)) {
    const result = results.get(callId);
    if (tool !== "webSearch" || result?.failed !== false) {
      continue;
    }
    for (const page of result.webSources ?? []) {
      if (!pages.has(page.url) && page.url.startsWith("https://")) {
        pages.set(page.url, page);
      }
    }
  }
  return pages;
};

/** A link to a page, where it stands in the answer's Markdown. */
interface PageLink {
  start: number;
  end: number;
  words: string;
  page: WebPage;
}

const wordsOf = (node: Node): string => {
  if ("children" in node) {
    return node.children.map(wordsOf).join("");
  }
  return "value" in node ? node.value : "";
};

/** The answer's links to `pages`, as Markdown reads them: not its code, pictures or unused definitions. */
const linksTo = (
  body: string,
  pages: ReadonlyMap<string, WebPage>
): PageLink[] => {
  const addresses = new Map<string, string>();
  const links: { node: Node; url: () => string | undefined }[] = [];
  const visit = (node: Node) => {
    if (node.type === "definition" && !addresses.has(node.identifier)) {
      addresses.set(node.identifier, node.url);
    } else if (node.type === "link") {
      links.push({ node, url: () => node.url });
    } else if (node.type === "linkReference") {
      links.push({ node, url: () => addresses.get(node.identifier) });
    }
    if ("children" in node) {
      for (const child of node.children) {
        visit(child);
      }
    }
  };
  visit(parseMarkdown(body));
  return links.flatMap(({ node, url }) => {
    const page = pages.get(url() ?? "");
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    return page === undefined || start === undefined || end === undefined
      ? []
      : [{ start, end, words: wordsOf(node), page }];
  });
};

/** Words as they are compared: letters and digits alone. */
const plain = (words: string): string =>
  words.toLowerCase().replaceAll(/[^\p{L}\p{N}]/gu, "");

/** Whether a link's words are the page's own host or address. */
const namesPage = (words: string, page: WebPage): boolean => {
  const said = plain(words);
  return [page.url, page.host, siteOf(page)].some(
    (name) => plain(name) === said
  );
};

/** Whether they may point at it: a number, or (part of) its title or address ("NATO" for nato.int). */
const pointsAt = (words: string, { title, url }: WebPage): boolean => {
  const said = plain(words);
  return (
    /^\d{1,2}$/u.test(said) ||
    plain(title).includes(said) ||
    plain(url).includes(said)
  );
};

/** What may stand between two citations of one claim. */
const between = /^[ \t]*[,;]?[ \t]*$/u;
/** The end of a sentence, and the space after it. */
const sentenceEnd = /[.!?…][\p{Pe}\p{Pf}"'*_]*[ \t]*$/u;
/** Nothing more on the line, or in the table's cell. */
const lineEnd = /^[ \t]*(?:[\n|]|$)/u;
/** As far as either looks: a mark, what closes after it, and a space or two. */
const near = 16;

/** Links of one claim, side by side, up to the next words. */
const runsOf = (body: string, links: readonly PageLink[]): PageLink[][] => {
  const runs: PageLink[][] = [];
  for (const link of links) {
    const run = runs.at(-1);
    const before = run?.at(-1);
    if (
      run !== undefined &&
      before !== undefined &&
      between.test(body.slice(before.end, link.start))
    ) {
      run.push(link);
    } else {
      runs.push([link]);
    }
  }
  return runs;
};

/** A link to `url` with no words of its own, which is drawn as its number alone. */
const bare = (url: string): string =>
  `[](<${url.replaceAll(/[\\<>&|]/gu, String.raw`\$&`)}>)`;

/**
 * A run of links as it is drawn. A link named by its host or address, or
 * one that stands apart from the sentence (in brackets, or after its end)
 * and is named by its title or a number, becomes its number alone: the
 * card under that says the same. Any other words are the answer's own ("It
 * will be [about 20 degrees](…)") and stay, with the number after them, so
 * no claim is lost. Brackets round nothing but numbers go.
 */
const redrawn = (
  body: string,
  run: readonly PageLink[]
): { start: number; end: number; text: string } | undefined => {
  const [first] = run;
  const last = run.at(-1);
  if (first === undefined || last === undefined) {
    return undefined;
  }
  const before = body.slice(Math.max(0, first.start - near), first.start);
  const after = body.slice(last.end, last.end + near);
  const bracketed = before.endsWith("(") && after.startsWith(")");
  const apart = bracketed || (sentenceEnd.test(before) && lineEnd.test(after));
  const numbered = run.map(
    ({ words, page }) =>
      namesPage(words, page) || (apart && pointsAt(words, page))
  );
  const all = numbered.every(Boolean);
  let text = "";
  for (const [at, link] of run.entries()) {
    const previous = run[at - 1];
    if (previous !== undefined) {
      text += all ? " " : body.slice(previous.end, link.start);
    }
    text +=
      numbered[at] === true
        ? bare(link.page.url)
        : body.slice(link.start, link.end);
  }
  const bracket = bracketed && all ? 1 : 0;
  const start = first.start - bracket;
  return {
    start,
    end: last.end + bracket,
    // Right after a "!" the number would be a picture.
    text: body[start - 1] === "!" ? ` ${text}` : text,
  };
};

// A link, or a run of them, at the end of an answer still being written:
// whether it stands for a number shows once it is whole and what follows it
// has come. Until then it waits, so its words never show and go again.
const unsettled =
  /\(?(?:\[[^[\]\n]{0,200}\]\([^()\s]{0,2000}\)[ \t,;]{0,4}){0,9}(?:\[(?:[^[\]\n]{0,200}(?:\](?:\([^()\s]{0,2000})?)?)?)?$/u;
/** As far back as one is looked for. */
const unsettledLength = 4000;

const settled = (body: string): string => {
  const from = Math.max(0, body.length - unsettledLength);
  const { index } = unsettled.exec(body.slice(from)) ?? {};
  return index === undefined ? body : body.slice(0, from + index);
};

/** The answer with its links to `pages` numbered; `writing` while more of it comes. */
export const citedAnswer = (
  body: string,
  pages: ReadonlyMap<string, WebPage>,
  writing: boolean
): CitedAnswer => {
  const citations = new Map<string, Citation>();
  if (pages.size === 0) {
    return { text: body, citations };
  }
  const written = writing ? settled(body) : body;
  const links = linksTo(written, pages);
  for (const { page } of links) {
    if (!citations.has(page.url)) {
      citations.set(page.url, { number: citations.size + 1, page });
    }
  }
  let text = "";
  let from = 0;
  for (const run of runsOf(written, links)) {
    const part = redrawn(written, run);
    if (part !== undefined) {
      text += written.slice(from, part.start) + part.text;
      from = part.end;
    }
  }
  return { text: text + written.slice(from), citations };
};
