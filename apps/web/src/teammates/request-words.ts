import { isAddress } from "../home/home-recipients.ts";

// What a pasted message says of itself, from the head a mail program prints
// over it and nothing further down, where the messages it answers are: who
// wrote it, and what it is about. A start the person sees and can change. Pure.

const subjectMax = 80;

/** A line of a mail's head, in the languages Grasp speaks. */
const headLine =
  /^\s*[*_]{0,2}(?:from|van|von|de|sent|verzonden|gesendet|enviado|envoyé|date|datum|fecha|to|aan|an|para|à|cc|subject|betreff|onderwerp|asunto|objet)\s*:[*_]{0,2}\s*\S/iu;

/** Its line for whom the message is from. */
const fromLine = /^\s*[*_]{0,2}(?:from|van|von|de)\s*:/iu;

/** Its line for the subject. */
const subjectLine =
  /^\s*[*_]{0,2}(?:subject|betreff|onderwerp|asunto|objet)\s*:[*_]{0,2}\s*(?<about>\S.*)$/iu;

/** The head at the very top of `text`, and the lines under it. */
const partsOf = (text: string): { head: string[]; under: string[] } => {
  const lines = text.trimStart().split(/\r?\n/u);
  const end = lines.findIndex((line) => !headLine.test(line));
  return end === -1
    ? { head: lines, under: [] }
    : { head: lines.slice(0, end), under: lines.slice(end) };
};

/** The address in the first line of `text`, where that says whom it is from; none in any doubt. */
export const senderOf = (text: string): string | undefined => {
  const [first = ""] = partsOf(text).head;
  const found = first
    .split(/[\s<>()[\]",;:*_]+/u)
    .map((word) => word.toLowerCase())
    .filter(isAddress);
  return fromLine.test(first) && found.length === 1 ? found[0] : undefined;
};

/** What the message is about, in one short line: its subject, else its first words. */
export const subjectFrom = (text: string): string => {
  const { head, under } = partsOf(text);
  const named = head
    .map((line) => subjectLine.exec(line)?.groups?.about)
    .find((about) => about !== undefined);
  const first = (named ?? under.find((line) => line.trim() !== "") ?? "")
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (first.length <= subjectMax) {
    return first;
  }
  const cut = first.slice(0, subjectMax);
  const end = cut.lastIndexOf(" ");
  return `${(end > 20 ? cut.slice(0, end) : cut).trimEnd()}…`;
};

/** Whether there is something to answer in `text`: two words at least, apart from addresses, numbers and what a head calls its lines. */
export const hasWords = (text: string): boolean => {
  const { head, under } = partsOf(text);
  const words = [
    ...head.map((line) => line.slice(line.indexOf(":") + 1)),
    ...under,
  ]
    .join(" ")
    .split(/\s+/u)
    .filter((word) => !word.includes("@") && /\p{L}{2}/u.test(word));
  return words.length > 1;
};

/** A message to read here: the blank lines its mail program doubled are one again. */
export const withoutGaps = (text: string): string =>
  text.replaceAll(/(?:[^\S\n]*\n){3,}/gu, "\n\n").trim();
