import type { AnswerWork } from "./answer-parts.ts";

/** One part of what the model thought: its own title for it, where it gave one, and its words. */
interface Thought {
  title: string | undefined;
  body: string;
}

// A line that is only bold: the model's own title for the part that follows.
const titleLine = /^\s*\*\*(?<title>[^*\n]+)\*\*\s*$/u;
// A line that opens or closes fenced code, as Markdown reads it.
const fenceLine = /^\s{0,3}(?:`{3,}|~{3,})/u;

/** The thoughts, cut into parts at each line that is only bold, outside fenced code. */
export const thoughtsOf = (text: string): Thought[] => {
  const parts: Thought[] = [];
  let part: Thought = { title: undefined, body: "" };
  let fenced = false;
  for (const line of text.split("\n")) {
    if (fenceLine.test(line)) {
      fenced = !fenced;
    }
    const title = fenced ? undefined : titleLine.exec(line)?.groups?.title;
    if (title === undefined) {
      part.body += `${line}\n`;
    } else {
      if (part.title !== undefined || part.body.trim() !== "") {
        parts.push(part);
      }
      part = { title: title.trim(), body: "" };
    }
  }
  if (part.title !== undefined || part.body.trim() !== "") {
    parts.push(part);
  }
  return parts;
};

/** The longest a title stands on the working line. */
const titleLength = 60;

/** A title as plain words on one line: no marks, no closing punctuation, cut between words. */
const plainTitle = (title: string): string => {
  const plain = title
    .replaceAll(/\[(?<words>[^\]]+)\]\([^)]*\)/gu, "$<words>")
    .replaceAll(/[`*#~]/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .replace(/[\s.,:;!?…]+$/u, "");
  if (plain.length <= titleLength) {
    return plain;
  }
  const cut = plain.slice(0, titleLength);
  const end = cut.lastIndexOf(" ");
  return `${(end > 0 ? cut.slice(0, end) : cut).replace(/[\s.,:;!?…]+$/u, "")}…`;
};

/** The model's newest title for what it thinks now; none once that thought is whole. */
export const latestThoughtTitle = (
  work: readonly AnswerWork[]
): string | undefined => {
  const now = work.findLast((each) => each.kind === "thought");
  if (now?.kind !== "thought" || !now.streaming) {
    return undefined;
  }
  const title = thoughtsOf(now.text).findLast(
    (part) => part.title !== undefined
  )?.title;
  return title === undefined ? undefined : plainTitle(title) || undefined;
};
