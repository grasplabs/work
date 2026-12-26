import type { BrainMemoryShown } from "@grasp-os/shared/brain-memories";

import { escapedLine } from "../markdown-text.ts";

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

/** The day of an ISO moment, as the file says it. */
const dayOf = (at: string): string => at.slice(0, 10);

const itemOf = (memory: MarkdownMemory): string => {
  const day = dayOf(memory.endedAt ?? memory.learnedAt);
  return `- ${escapedLine(memory.statement)} (${day})`;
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
    `# ${escapedLine(name)}`,
    escapedLine(kind),
    current.map((memory) => itemOf(memory)).join("\n"),
    ...(history.length === 0
      ? []
      : [
          `## ${escapedLine(words.history)}`,
          history.map((memory) => itemOf(memory)).join("\n"),
        ]),
  ];
  return `${parts.join("\n\n")}\n`;
};
