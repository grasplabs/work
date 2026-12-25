import type { ChatMessage } from "@grasp-os/shared/chat";
import { parseMarkdown } from "@grasp-os/ui/components/markdown";
import type { MarkdownRoot } from "@grasp-os/ui/components/markdown";

// An answer's links to the pages its web searches found, as numbered
// citations. Only an exact address a successful search of this answer gave
// back counts, or the short ID it gave that page ("w1"), which is put back to
// the address first; every other link stays Grasp's ordinary one
// (answer-words.tsx).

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

const blockNodes = new Set<string>([
  "root",
  "blockquote",
  "list",
  "listItem",
  "table",
  "tableRow",
]);

const skippedExcerptNodes = new Set<string>([
  "thematicBreak",
  "definition",
  "footnoteDefinition",
]);

const plainTextOf = (node: Node): string => {
  if (skippedExcerptNodes.has(node.type)) {
    return "";
  }
  if (node.type === "break") {
    return " ";
  }
  if ("children" in node) {
    if (blockNodes.has(node.type)) {
      return node.children
        .map(plainTextOf)
        .filter((part) => part.trim() !== "")
        .join(" ");
    }
    return node.children.map(plainTextOf).join("");
  }
  if ("alt" in node) {
    return node.alt ?? "";
  }
  return "value" in node ? node.value : "";
};

/**
 * A cited page's passage as plain prose: Markdown markers (headings, emphasis,
 * lists, link URLs) are stripped through Damsko's conformant parser while raw
 * HTML stays literal text.
 */
export const excerptOf = (page: Pick<WebPage, "excerpt">): string => {
  const raw = page.excerpt?.trim() ?? "";
  if (raw === "") {
    return "";
  }
  return plainTextOf(parseMarkdown(raw)).replaceAll(/\s+/gu, " ").trim();
};

/** An answer's Markdown as the words it reads as, a block, an item or a row to a line. */
export const linesOf = (text: string): string =>
  parseMarkdown(text)
    .children.flatMap((block): Node[] =>
      block.type === "list" || block.type === "table" ? block.children : [block]
    )
    .map(plainTextOf)
    .join("\n");

/** A page the answer links to, by its number: the order it first does. */
export interface Citation {
  number: number;
  page: WebPage;
}

export interface CitedAnswer {
  /** The answer as it is drawn; Copy keeps the words the model wrote. */
  text: string;
  /** The same without those links, for while Markdown can't draw them yet. */
  words: string;
  /** The pages it cites, by address, in the order of their numbers. */
  citations: ReadonlyMap<string, Citation>;
}

/** What the web searches of one answer found. */
export interface FoundPages {
  /** Each page once, by address. */
  pages: ReadonlyMap<string, WebPage>;
  /** The address of the one page each short ID names. */
  ids: ReadonlyMap<string, string>;
}

/** A page's short ID, as a search gives it and a link names it. */
const shortId = /^w[1-9]\d*$/u;

/**
 * What the web searches of one answer found and the pages it opened, in order, a page once for each
 * time. `replies` and `results` are that answer's alone: a model may use a
 * call's ID again in a later turn, and what that call found is no source of
 * this one. A result counts only after the one reply that called it; where an
 * ID names two calls or two results, neither can be told apart, so neither
 * does.
 */
const foundBy = (
  replies: readonly Pick<Answer, "id" | "tools" | "code">[],
  results: readonly Result[]
): WebPage[] => {
  const found: WebPage[] = [];
  const called = replies.flatMap(({ tools, code }) =>
    [...tools, ...code].map(({ callId }) => callId)
  );
  for (const [at, { id, tools }] of replies.entries()) {
    const next = replies[at + 1]?.id ?? Number.POSITIVE_INFINITY;
    for (const { tool, callId } of tools) {
      const [result, ...others] = results.filter(
        (each) => each.callId === callId
      );
      if (
        (tool !== "webSearch" && tool !== "openPage") ||
        result?.failed !== false ||
        others.length > 0 ||
        called.filter((each) => each === callId).length > 1 ||
        result.id < id ||
        result.id > next
      ) {
        continue;
      }
      found.push(...(result.webSources ?? []));
    }
  }
  return found;
};

const noPages: FoundPages = { pages: new Map(), ids: new Map() };

/**
 * The pages the web searches of one answer found (`foundBy`), each once, and
 * their short IDs. An ID that two pages share names neither.
 */
export const webPagesOf = (
  replies: readonly Pick<Answer, "id" | "tools" | "code">[],
  results: readonly Result[]
): FoundPages => {
  const pages = new Map<string, WebPage>();
  const ids = new Map<string, string>();
  const shared = new Set<string>();
  for (const page of foundBy(replies, results)) {
    const { id = "", url } = page;
    if (shortId.test(id)) {
      if ((ids.get(id) ?? url) !== url) {
        shared.add(id);
      }
      ids.set(id, url);
    }
    if (!pages.has(url) && url.startsWith("https://")) {
      pages.set(url, page);
    }
  }
  if (pages.size === 0) {
    return noPages;
  }
  return {
    pages,
    ids: new Map(
      [...ids].filter(([id, url]) => !shared.has(id) && pages.has(url))
    ),
  };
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
  if ("alt" in node) {
    return node.alt ?? "";
  }
  return "value" in node ? node.value : "";
};

type LinkNode = Extract<Node, { type: "link" | "linkReference" }>;
type DefinitionNode = Extract<Node, { type: "definition" }>;

/** The answer's links and definitions, as Markdown reads them: not its code or pictures. */
const linksOf = (body: string) => {
  const addresses = new Map<string, string>();
  const definitions: DefinitionNode[] = [];
  const links: { node: LinkNode; url: () => string | undefined }[] = [];
  const visit = (node: Node) => {
    if (node.type === "definition") {
      definitions.push(node);
      if (!addresses.has(node.identifier)) {
        addresses.set(node.identifier, node.url);
      }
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
  return { definitions, links };
};

/** The answer's links to `pages`. */
const linksTo = (
  body: string,
  pages: ReadonlyMap<string, WebPage>
): PageLink[] =>
  linksOf(body).links.flatMap(({ node, url }) => {
    const page = pages.get(url() ?? "");
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    return page === undefined || start === undefined || end === undefined
      ? []
      : [{ start, end, words: wordsOf(node), page }];
  });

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

/** How far round a link is looked: a mark, what closes after it, and a space or two. */
const near = 16;
/** A number in brackets of its own, as only a citation is written: "[1]". */
const bracketedNumber = /^\[\d{1,3}\]$/u;
/** A number alone: a citation, or an amount the answer states. */
const loneNumber = /^\d{1,3}$/u;
/** The bare word for a source, in the languages Grasp answers in most. */
const sourceWord = /^(?:source|link|bron|quelle|fuente|enlace|lien)$/iu;
/** What makes the number beside it an amount: "€[70](…)", "[20](…)%", "[3](…)-fold". */
const amountBefore = /(?:[\p{Sc}\p{N}+±~≈<>=/−–-]|\p{N}[.,])[*_]*$/u;
const amountAfter = /^[*_]*[\p{L}\p{N}\p{Sc}%‰°′″/−–-]/u;
/** A word goes on from it: "[12](…) people", "the [source](…) says". */
const wordAfter = /^[*_]*[ \t]*[\p{L}\p{N}]/u;
/** It is all its line or cell holds so far, or what a colon leads to: a value. */
const valueBefore = /(?:(?:^|[\n|])[ \t>*_-]*|[:=][ \t*_]*)$/u;

/**
 * Whether a lone number cites a page rather than says how many. The number
 * the page is drawn with says the same either way. Any other small positive
 * integer (1–99) cites one unless something near it makes it an amount,
 * count, or standalone value: a number drawn twice is untidy, an amount left
 * out is wrong.
 */
const citesByNumber = (
  words: string,
  number: number | undefined,
  before: string,
  after: string
): boolean => {
  if (amountBefore.test(before) || amountAfter.test(after)) {
    return false;
  }
  const value = Number(words);
  return (
    value === number ||
    (value > 0 &&
      value < 100 &&
      !wordAfter.test(after) &&
      !valueBefore.test(before))
  );
};

/** An address a link can lead to as it stands; any other goes in angle brackets. */
const plainAddress = /^[^\s\p{Cc}()<>\\|;]+$/u;

/** An address in angle brackets, which Markdown reads back as it is. */
const angled = (url: string): string =>
  `<${url.replaceAll(/[\\<>&|]/gu, String.raw`\$&`)}>`;

/** Whether a body may link by a short ID, its last one perhaps still coming. */
const mayNameById = /\](?:\(|:)\s*<?w(?:[1-9]|$)/u;
/** Where a link or a definition leads, when that is a short ID. */
const idInLink = /^\]\(\s*<?w[1-9]\d*>?/u;
const idInDefinition = /\]:\s*<?w[1-9]\d*>?/u;

/**
 * `body` with the address of its page wherever a link leads to a short ID, as
 * it is drawn and copied. Where the ID names no page of `ids`, the link is its
 * words alone, a bare citation mark in brackets so it is taken for no amount.
 */
export const withAddresses = (
  body: string,
  ids: FoundPages["ids"],
  { inlineReferences = false }: { inlineReferences?: boolean } = {}
): string => {
  if (!mayNameById.test(body)) {
    return body;
  }
  const { definitions, links } = linksOf(body);
  const edits: { start: number; end: number; text: string }[] = [];
  const replace = (
    node: LinkNode | DefinitionNode,
    textOf: (start: number, end: number) => string
  ) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) {
      edits.push({ start, end, text: textOf(start, end) });
    }
  };
  const addressOf = (id: string): string | undefined => {
    const url = ids.get(id);
    return url === undefined || plainAddress.test(url) ? url : angled(url);
  };
  for (const node of definitions) {
    if (shortId.test(node.url)) {
      const address = addressOf(node.url);
      replace(node, (start, end) =>
        address === undefined || inlineReferences
          ? ""
          : body
              .slice(start, end)
              .replace(idInDefinition, () => `]: ${address}`)
      );
    }
  }
  for (const { node, url } of links) {
    const id = url() ?? "";
    const address = addressOf(id);
    // A reference to a page is put right by its definition, unless inlined for
    // a multi-turn export where separate answers could reuse `[1]`.
    if (
      shortId.test(id) &&
      (address === undefined || node.type === "link" || inlineReferences)
    ) {
      replace(node, (start, end) => {
        const from = node.children.at(0)?.position?.start.offset ?? start + 1;
        const to = node.children.at(-1)?.position?.end.offset ?? start + 1;
        if (address !== undefined) {
          if (node.type === "link") {
            const leads = body.slice(to, end);
            return (
              body.slice(start, to) +
              leads.replace(idInLink, () => `](${address}`)
            );
          }
          return `[${body.slice(from, to)}](${address})`;
        }
        const words = wordsOf(node).trim();
        return loneNumber.test(words) &&
          citesByNumber(
            words,
            undefined,
            body.slice(Math.max(0, start - near), start),
            body.slice(end, end + near)
          )
          ? String.raw`\[${words}\]`
          : body.slice(from, to);
      });
    }
  }
  let text = "";
  let from = 0;
  for (const edit of edits.toSorted((a, b) => a.start - b.start)) {
    text += body.slice(from, edit.start) + edit.text;
    from = edit.end;
  }
  return text + body.slice(from);
};

/** Words for a kind of page, which with its site's name only say what it is. */
const pageKinds: ReadonlySet<string> = new Set(
  [
    "source via news media press release advisory statement report article website",
    "bron nieuws persbericht verklaring rapport artikel",
    "quelle nachrichten pressemitteilung erklärung bericht",
    "fuente noticias comunicado prensa declaración informe artículo",
    "actualités communiqué presse déclaration",
  ].flatMap((words) => words.split(" "))
);

/**
 * Whether words only name the page: its whole title, or its site and a kind
 * of page ("NATO media advisory" for nato.int). Anything else may be a
 * claim, and so may anything with a number in it (a date, an amount).
 */
const labels = (words: string, { title, host }: WebPage): boolean => {
  if (/\p{N}/u.test(words) || plain(words) === "") {
    return false;
  }
  const name = words
    .toLowerCase()
    .split(/[^\p{L}\p{M}]+/u)
    .filter((word) => !pageKinds.has(word))
    .join("");
  return (
    plain(words) === plain(title) ||
    name === "" ||
    host.split(".").slice(0, -1).map(plain).includes(plain(name))
  );
};

/** What may stand between two citations of one claim. */
const between = /^[ \t]*[,;]?[ \t]*$/u;
/** The end of a sentence, and the space after it. */
const sentenceEnd = /[.!?…][\p{Pe}\p{Pf}"'*_]*[ \t]*$/u;
/** Nothing more on the line, or in the table's cell. */
const lineEnd = /^[ \t]*(?:[\n|]|$)/u;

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
const bare = (url: string): string => `[](${angled(url)})`;

/** A run of links as it is drawn, and its words alone. */
interface Redrawn {
  start: number;
  end: number;
  text: string;
  words: string;
}

/**
 * A run of links as it is drawn. A link whose words only cite the page
 * becomes its number alone: its host or address, "[1]", "source", or, apart
 * from the sentence (in brackets, or after its end), its title or its
 * site's name; the card under the number says the same. Any other words are
 * the answer's own ("by [20%](…)") and stay, with the number after them, so
 * no claim is lost. Brackets round nothing but numbers go.
 */
const redrawn = (
  body: string,
  run: readonly PageLink[],
  citations: ReadonlyMap<string, Citation>
): Redrawn | undefined => {
  const [first] = run;
  const last = run.at(-1);
  if (first === undefined || last === undefined) {
    return undefined;
  }
  const before = body.slice(Math.max(0, first.start - near), first.start);
  const after = body.slice(last.end, last.end + near);
  const bracketed =
    (before.endsWith("(") && after.startsWith(")")) ||
    (before.endsWith("[") && after.startsWith("]"));
  const apart = bracketed || (sentenceEnd.test(before) && lineEnd.test(after));
  const numbered = run.map(({ words: own, page }) => {
    const words = own.trim();
    if (loneNumber.test(words)) {
      const number = citations.get(page.url)?.number ?? 0;
      return citesByNumber(words, number, before, after);
    }
    return (
      words === "" ||
      bracketedNumber.test(words) ||
      (sourceWord.test(words) && !wordAfter.test(after)) ||
      namesPage(words, page) ||
      (apart && labels(words, page))
    );
  });
  const all = numbered.every(Boolean);
  let text = "";
  let words = "";
  for (const [at, link] of run.entries()) {
    const previous = run[at - 1];
    if (previous !== undefined) {
      const gap = body.slice(previous.end, link.start);
      text += all ? " " : gap;
      words += all ? "" : gap;
    }
    if (numbered[at] === true) {
      text += bare(link.page.url);
    } else {
      text += body.slice(link.start, link.end);
      words += link.words;
    }
  }
  const bracket = bracketed && all ? 1 : 0;
  const start = first.start - bracket;
  return {
    start,
    end: last.end + bracket,
    // Right after a "!" the number would be a picture.
    text: body[start - 1] === "!" ? ` ${text}` : text,
    words,
  };
};

// What waits at the end of an answer still being written, so that neither a
// raw address nor words that then go ever show: a link still coming, up to
// its last bracket; a bare address, up to the space after it; the line that
// defines one; and a whole link, or a run of them, until what follows shows
// whether it stands for a number. Each part starts with a mark of its own,
// so none is read two ways.
const linkWords = String.raw`\[(?:[^[\]\n\\]|\\[^\n]|\[[^[\]\n]*\])*`;
const address = String.raw`(?:[^()\s<\\]|\\\S|\([^()\s]*\))(?:[^()\s\\]|\\\S|\([^()\s]*\))*`;
const wholeLink = String.raw`${linkWords}\]\((?:<[^<>\n]*>|${address})(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'))?\)`;
const comingAddress = String.raw`(?:<[^<>\n]*>?|(?:${address})?(?:\\|\([^()\s]*)?)(?:[ \t]+(?:"[^"\n]*"?|'[^'\n]*'?)?)?`;
const comingLink = String.raw`${linkWords}(?:\\|\[[^[\]\n]*|\](?:\(${comingAddress})?)?`;
const bareAddress = String.raw`<?(?<!\]\(<?|[\p{L}\p{N}])(?:https:\/\/\S*|https:?\/?|http|htt|ht|h)|<`;
const definition = String.raw`(?<![^\n])[ ]{0,3}\[[^[\]\n]+\]:[^\n]*`;
const unsettled = new RegExp(
  String.raw`(?:${definition}|[([]?(?:!?${wholeLink}[ \t,;*_]{0,8})*(?:!?${comingLink}|${bareAddress})?)$`,
  "u"
);
/** As far back as one is looked for. */
const unsettledLength = 4000;

const settled = (body: string): string => {
  const from = Math.max(0, body.length - unsettledLength);
  const { index } = unsettled.exec(body.slice(from)) ?? {};
  return index === undefined ? body : body.slice(0, from + index);
};

/** Reference link definitions stripped from plain-text loading fallback so raw URLs never flash. */
const definitionLine = new RegExp(`^${definition}$`, "gmu");

/** The answer with its links to the pages `found` numbered; `writing` while more of it comes. */
export const citedAnswer = (
  body: string,
  { pages, ids }: FoundPages,
  writing: boolean
): CitedAnswer => {
  const citations = new Map<string, Citation>();
  if (pages.size === 0 && !mayNameById.test(body)) {
    return { text: body, words: body, citations };
  }
  const written = withAddresses(writing ? settled(body) : body, ids);
  const links = linksTo(written, pages);
  for (const { page } of links) {
    if (!citations.has(page.url)) {
      citations.set(page.url, { number: citations.size + 1, page });
    }
  }
  let text = "";
  let words = "";
  let from = 0;
  for (const run of runsOf(written, links)) {
    const part = redrawn(written, run, citations);
    if (part !== undefined) {
      const kept = written.slice(from, part.start);
      text += kept + part.text;
      words += kept + part.words;
      from = part.end;
    }
  }
  const rest = written.slice(from);
  const plainWords = (words + rest)
    .replaceAll(definitionLine, "")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trimEnd();
  return { text: text + rest, words: plainWords, citations };
};
