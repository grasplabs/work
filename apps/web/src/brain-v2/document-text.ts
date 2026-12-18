import { escapeMarkdown } from "../brain/brain-markdown.ts";
import { parseSkillDoc } from "../brain/skill-card/parse-skill-doc.ts";
import type { Fact, LibraryDocument } from "./contract.ts";
import { docOf } from "./place.ts";

// A document of the library as Markdown: as the reader draws it, under a
// heading of its own, and as Copy Markdown gives it. A living page is its
// facts under their headings, each with the number of the source it quotes
// or the name of who said it, never one standing in for the other.

export type Citation = Extract<Fact["evidence"], { kind: "citation" }>;

/** What a link in a living page's text leads to: its source's number, or who said it. */
export const CITED = "#cite-";
export const SAID = "#said";

/** The sources a page quotes, numbered in the order it first names them. */
const numbering = () => {
  const cited: Citation[] = [];
  const keyOf = (each: Citation) => `${docOf(each.ref)}@${each.version}`;
  return {
    cited,
    numberOf: (citation: Citation): number => {
      const at = cited.findIndex((each) => keyOf(each) === keyOf(citation));
      return at === -1 ? cited.push(citation) : at + 1;
    },
  };
};

type Living = Extract<LibraryDocument, { kind: "living" }>;

/** A living page's sections, and the statements on it that disagree, each fact written by `write`. */
const livingText = (page: Living, write: (fact: Fact) => string) => ({
  text: page.sections
    .flatMap(({ heading, facts }) => [
      `## ${escapeMarkdown(heading)}`,
      ...facts.map(write),
    ])
    .join("\n\n"),
  disputed: page.disagreements
    .flatMap(({ alternatives }) => alternatives)
    .map((fact) => `- ${write(fact)}`)
    .join("\n"),
});

/** `text` without the title it opens with, which the reader shows over it. */
const under = (title: string, text: string): string => {
  const [first = "", ...rest] = text.trim().split("\n");
  return first.replace(/^#\s+/u, "").trim() === title
    ? rest.join("\n").trim()
    : text.trim();
};

/** What a version of a document says, as the reader draws it: no frontmatter, no title. */
export const versionText = (document: LibraryDocument, text: string): string =>
  under(
    document.title,
    document.kind === "playbook" ? parseSkillDoc(text).body : text
  );

export interface Reading {
  text: string;
  /** The statements the page leaves open, as a list; empty when it settles all. */
  disputed: string;
  /** The sources behind the numbers, in order. */
  cited: Citation[];
}

/** `document` as the reader draws it. */
export const readingOf = (document: LibraryDocument): Reading => {
  if (document.kind === "living") {
    const { cited, numberOf } = numbering();
    const written = livingText(document, ({ text, evidence }) => {
      const words = escapeMarkdown(text);
      if (evidence.kind === "writer") {
        return `${words} [${escapeMarkdown(evidence.badge)}](${SAID})`;
      }
      const number = String(numberOf(evidence));
      return `${words} [${number}](${CITED}${number})`;
    });
    return { ...written, cited };
  }
  const text =
    document.kind === "written"
      ? document.markdown
      : (document.versions[0]?.text ?? "");
  return { text: versionText(document, text), disputed: "", cited: [] };
};

/**
 * `document` as a Markdown file: what was written, as it was written; a
 * living page with its sources as footnotes, the statements that disagree
 * under `unsettled`.
 */
export const copyOf = (
  document: LibraryDocument,
  unsettled: string
): string => {
  if (document.kind === "written") {
    return document.markdown;
  }
  if (document.kind !== "living") {
    return document.versions[0]?.text ?? "";
  }
  const { cited, numberOf } = numbering();
  const { text, disputed } = livingText(document, (fact) => {
    const words = escapeMarkdown(fact.text);
    return fact.evidence.kind === "writer"
      ? `${words} (${escapeMarkdown(fact.evidence.badge)})`
      : `${words}[^${String(numberOf(fact.evidence))}]`;
  });
  return [
    `# ${escapeMarkdown(document.title)}`,
    text,
    ...(disputed === "" ? [] : [`## ${unsettled}`, disputed]),
    ...cited.map(
      ({ title, quote }, index) =>
        `[^${String(index + 1)}]: ${escapeMarkdown(title)}: “${escapeMarkdown(quote)}”`
    ),
  ].join("\n\n");
};
