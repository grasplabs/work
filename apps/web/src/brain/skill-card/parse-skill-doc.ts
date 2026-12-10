import { parseMarkdown } from "@grasp-os/ui/components/markdown";
import type { MarkdownRoot } from "@grasp-os/ui/components/markdown";
import { Document, parseDocument } from "yaml";

// A skill's `SKILL.md`, as the skills page reads and writes it: its YAML
// frontmatter (read by a YAML parser, never by hand, as core reads it:
// brain-next's skills.ts) and its instructions, Markdown, after it. The page
// shows the fields and the instructions, never the YAML: a card's miniature
// sheet takes a heading and a few lines from the instructions (read by the
// Markdown parser Damsko draws with), and the composer writes its fields
// back into a frontmatter that keeps every field it doesn't show (what a
// skill `requires`) as it was.

/** The frontmatter block at the top of a `SKILL.md`, as core finds it. */
const frontmatterBlock = /^---\r?\n(?<yaml>[\s\S]*?)\r?\n---(?:\r?\n|$)/u;

/** A skill's name, as the Agent Skills format has it: lowercase letters, digits and single hyphens. */
const skillNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** Most characters of a skill's name, as the format has it. */
export const skillNameMaxLength = 64;

/** Control characters, line breaks among them. */
const controlCharacters = /\p{Cc}+/gu;

/** What a `SKILL.md` says, as the page shows it. */
export interface SkillDoc {
  /** Its `name`; empty when it gives none. */
  name: string;
  /** When Grasp uses it (`description`); empty when it gives none. */
  description: string;
  /** The instructions after the frontmatter, Markdown. */
  body: string;
  /** What it declares it needs (`requires`): connections by provider, tools by name. */
  requires: { connections: string[]; tools: string[] };
}

/** Whether `value` is a map of YAML's, read as an object. */
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The strings of `value` when it is a list of them; none otherwise. */
const stringsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((each): each is string => typeof each === "string")
    : [];

/** The values of `text`'s frontmatter, or undefined when it has none or it doesn't parse. */
const frontmatterOf = (text: string): unknown => {
  const yaml = frontmatterBlock.exec(text)?.groups?.yaml;
  if (yaml === undefined) {
    return undefined;
  }
  const document = parseDocument(yaml, { uniqueKeys: true });
  if (document.errors.length > 0) {
    return undefined;
  }
  try {
    // Throws past the parser's bound on aliases.
    return document.toJS();
  } catch {
    return undefined;
  }
};

/** What `text`, a `SKILL.md`, says: its fields, and its instructions after the frontmatter. */
export const parseSkillDoc = (text: string): SkillDoc => {
  const read = frontmatterOf(text);
  const fields = isRecord(read) ? read : {};
  const requires = isRecord(fields.requires) ? fields.requires : {};
  return {
    // A field of another type than the page shows is read as empty.
    name: typeof fields.name === "string" ? fields.name : "",
    description:
      typeof fields.description === "string" ? fields.description.trim() : "",
    body: text.replace(frontmatterBlock, "").trim(),
    requires: {
      connections: stringsOf(requires.connections),
      tools: stringsOf(requires.tools),
    },
  };
};

/**
 * The `SKILL.md` of `doc`'s name, description and instructions. Written
 * over `base`'s frontmatter when it has one that parses, so every field
 * the composer doesn't show stays as it was; a description is kept to
 * one line, as core takes it.
 */
export const serializeSkillDoc = (
  doc: Pick<SkillDoc, "name" | "description" | "body">,
  base?: string
): string => {
  const yaml =
    base === undefined ? undefined : frontmatterBlock.exec(base)?.groups?.yaml;
  const parsed =
    yaml === undefined ? undefined : parseDocument(yaml, { uniqueKeys: true });
  const document =
    parsed === undefined || parsed.errors.length > 0
      ? new Document({})
      : parsed;
  document.set("name", doc.name.trim());
  document.set(
    "description",
    doc.description.replaceAll(controlCharacters, " ").trim()
  );
  const head = document.toString({ lineWidth: 0 });
  const body = doc.body.trim();
  return `---\n${head}---\n${body === "" ? "" : `\n${body}\n`}`;
};

/**
 * A skill's name from any words: lowercase letters, digits and hyphens,
 * as a `SKILL.md` names it; empty when nothing of them is left.
 */
export const skillSlugOf = (words: string): string =>
  words
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .slice(0, skillNameMaxLength)
    .replaceAll(/^-+|-+$/gu, "");

/**
 * A name as it is typed: what the format allows, with a hyphen for
 * anything else, and a hyphen at its end kept so the next word can follow.
 */
export const typedSkillName = (typed: string): string =>
  typed
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replace(/^-+/u, "")
    .slice(0, skillNameMaxLength);

/**
 * A skill's name as people read it on its card: its hyphens as spaces and
 * its first letter a capital ("chase-missing-documents" reads "Chase
 * missing documents"). The name itself stays what is searched and edited.
 */
export const skillTitleOf = (name: string): string => {
  const words = name.replaceAll(/[-_]+/gu, " ").trim();
  return `${words.charAt(0).toLocaleUpperCase()}${words.slice(1)}`;
};

/** Whether `name` is a skill's name as the format has it. */
export const isSkillName = (name: string): boolean =>
  name.length <= skillNameMaxLength && skillNamePattern.test(name);

/** One line of a skill's miniature sheet. */
export interface MiniatureLine {
  kind: "bullet" | "prose";
  text: string;
}

/** What a card's miniature sheet shows of a skill's instructions: their heading and first lines. */
export interface SkillMiniature {
  heading: string | null;
  lines: MiniatureLine[];
}

type Node = MarkdownRoot["children"][number];

/** The words of a node of the syntax tree, its marks dropped, on one line. */
const wordsOf = (node: unknown): string => {
  if (typeof node !== "object" || node === null) {
    return "";
  }
  if ("value" in node && typeof node.value === "string") {
    return node.value;
  }
  if ("children" in node && Array.isArray(node.children)) {
    return node.children.map(wordsOf).join(" ");
  }
  return "";
};

/** `words` on one line, its runs of white space one space. */
const oneLine = (words: string): string =>
  words
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/ (?<mark>[,.;:!?])/gu, "$<mark>")
    .trim();

/** The lines a block of the instructions gives the miniature: a list's items, a paragraph's words. */
const linesOf = (node: Node): MiniatureLine[] => {
  if (node.type === "list") {
    return node.children.map((item) => ({
      kind: "bullet",
      text: oneLine(wordsOf(item)),
    }));
  }
  if (
    node.type === "paragraph" ||
    node.type === "heading" ||
    node.type === "blockquote"
  ) {
    return [{ kind: "prose", text: oneLine(wordsOf(node)) }];
  }
  // Code, tables, rules: nothing a miniature can show legibly.
  return [];
};

/**
 * The miniature of `body`, a skill's instructions: the first heading
 * when they start with one, then their first `count` lines, a list's
 * items as bullets and a paragraph as prose.
 */
export const miniatureOf = (body: string, count = 4): SkillMiniature => {
  const blocks = parseMarkdown(body).children;
  const [first] = blocks;
  const heading =
    first?.type === "heading" ? oneLine(wordsOf(first)) || null : null;
  const rest = heading === null ? blocks : blocks.slice(1);
  const lines = rest
    .flatMap(linesOf)
    .filter(({ text }) => text !== "")
    .slice(0, count);
  return { heading, lines };
};
