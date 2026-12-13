import type { BrainMemoryShown } from "@grasp-os/shared/brain-memories";

// A memory document's Download (memory-document.tsx): what the Brain holds
// about one thing, as Markdown the person keeps. Each memory is a list
// item with the day it was learned, or until when it held; the history
// follows under its own heading. Every text is the person's or a
// source's, so it is written as text, never as Markdown of its own.

/** What the file says of a memory. */
export type MarkdownMemory = Pick<
  BrainMemoryShown,
  "statement" | "learnedAt" | "endedAt"
>;

/** The page's words the file carries, in the person's language. */
export interface MemoryMarkdownWords {
  /** The history's heading. */
  history: string;
}

/** What Markdown would read as its own syntax, written as the characters themselves. */
const markup = /[\\`*_{}[\]<>()#+\-.!|~&]/gu;

/** `text` on one line, its Markdown characters escaped. */
const plainOf = (text: string): string =>
  text.replaceAll(/\s+/gu, " ").trim().replaceAll(markup, "\\$&");

/** The day of an ISO moment, as the file says it. */
const dayOf = (at: string): string => at.slice(0, 10);

const itemOf = (memory: MarkdownMemory): string => {
  const day = dayOf(memory.endedAt ?? memory.learnedAt);
  return `- ${plainOf(memory.statement)} (${day})`;
};

/**
 * The Markdown of what the Brain remembers about `name`, a `kind`: its
 * current memories, then its history while there is any.
 */
export const memoryMarkdownOf = (
  name: string,
  kind: string,
  current: readonly MarkdownMemory[],
  history: readonly MarkdownMemory[],
  words: MemoryMarkdownWords
): string => {
  const parts = [
    `# ${plainOf(name)}`,
    plainOf(kind),
    current.map((memory) => itemOf(memory)).join("\n"),
    ...(history.length === 0
      ? []
      : [
          `## ${plainOf(words.history)}`,
          history.map((memory) => itemOf(memory)).join("\n"),
        ]),
  ];
  return `${parts.join("\n\n")}\n`;
};

/** A file name for `name`'s document: its letters and digits, joined by dashes. */
export const memoryFileOf = (name: string): string => {
  const slug = name
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");
  return `${slug === "" ? "memories" : slug}.md`;
};
