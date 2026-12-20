import { mailboxOf } from "@grasp-os/runtime/connector/mail-addresses";

import { isAddress } from "../home/home-recipients.ts";

// What a pasted message says of itself, from the head a mail program prints
// over it and nothing further down, where the messages it answers are: who
// wrote it, and what it is about. A start the person sees and can change. Pure.

const subjectMax = 80;

/** A line of a mail's head, in the languages Grasp speaks, with the marks its name may stand between. */
const headLine =
  /^\s*(?<open>[*_]{0,2})(?<name>from|van|von|de|sent|verzonden|gesendet|enviado|envoyé|date|datum|fecha|to|aan|an|para|à|cc|subject|betreff|onderwerp|asunto|objet)(?<close>[*_]{0,2}\s*:[*_]{0,2})\s*(?<said>.*)$/iu;

const fromName = /^(?:from|van|von|de)$/iu;
const subjectName = /^(?:subject|betreff|onderwerp|asunto|objet)$/iu;

interface HeadLine {
  name: string;
  said: string;
  /** It stands on one line, with no mark that could be part of what it says. */
  plain: boolean;
}

/** The head at the very top of `text`, and the lines under it. What a line's name leaves empty is on the line below. */
const partsOf = (text: string): { head: HeadLine[]; under: string[] } => {
  const lines = text.split(/\r?\n/u).filter((line) => line.trim() !== "");
  const head: HeadLine[] = [];
  let at = 0;
  for (;;) {
    const { open, name, close, said } =
      headLine.exec(lines[at] ?? "")?.groups ?? {};
    if (name === undefined) {
      return { head, under: lines.slice(at) };
    }
    const below = lines[at + 1] ?? "";
    const wraps = said === "" && !headLine.test(below);
    head.push({
      name,
      said: (wraps ? below : (said ?? "")).trim(),
      plain: !wraps && close?.replaceAll(/[\s:]/gu, "") === open,
    });
    at += wraps ? 2 : 1;
  }
};

/** Whom a message says it is from: in its own words, and the address where that is beyond doubt. */
export interface Sender {
  said: string;
  address?: string;
}

/** Whom `text` says it is from in the head at its top; the address only from its very first line, read whole. */
export const senderOf = (text: string): Sender | undefined => {
  const { head } = partsOf(text);
  const from = head.find(({ name }) => fromName.test(name));
  if (from === undefined) {
    return undefined;
  }
  const { said, plain } = from;
  const address =
    plain && from === head[0]
      ? mailboxOf(said)?.address.toLowerCase()
      : undefined;
  return address !== undefined && isAddress(address)
    ? { said, address }
    : { said };
};

/** Whether that can be whoever has the address `to`. */
export const isFrom = ({ said, address }: Sender, to: string): boolean => {
  const whom = to.trim().toLowerCase();
  return address === undefined
    ? said
        .toLowerCase()
        .split(/[\s<>()[\]",;:]+/u)
        .includes(whom)
    : address === whom;
};

/** What the message is about, in one short line: its subject, else its first words. */
export const subjectFrom = (text: string): string => {
  const { head, under } = partsOf(text);
  const named = head.find(({ name }) => subjectName.test(name))?.said;
  const first = (named === undefined || named === "" ? under[0] : named) ?? "";
  const short = first.replaceAll(/\s+/gu, " ").trim();
  if (short.length <= subjectMax) {
    return short;
  }
  const cut = short.slice(0, subjectMax);
  const end = cut.lastIndexOf(" ");
  return `${(end > 20 ? cut.slice(0, end) : cut).trimEnd()}…`;
};

/** Whether there is something to answer in `text`: two words at least, apart from addresses, numbers and what a head calls its lines. */
export const hasWords = (text: string): boolean => {
  const { head, under } = partsOf(text);
  const words = [...head.map(({ said }) => said), ...under]
    .join(" ")
    .split(/\s+/u)
    .filter((word) => !word.includes("@") && /\p{L}{2}/u.test(word));
  return words.length > 1;
};

/** A message to read here: the blank lines its mail program doubled are one again. */
export const withoutGaps = (text: string): string =>
  text.replaceAll(/(?:[^\S\n]*\n){3,}/gu, "\n\n").trim();
