import { isAddress } from "../home/home-recipients.ts";

// What a pasted message says of itself: who wrote it, where exactly one
// address stands in it, and what it is about, from its subject line or its
// first words. Only the newest message counts: the ones it answers, under
// it, were written by and to other people about other things. A start the
// person sees and can change. Pure.

const subjectMax = 80;

/** A mail program's own line for the subject, in the languages Grasp speaks. */
const subjectLine =
  /^\s*(?:subject|betreff|onderwerp|asunto|objet)\s*:\s*(?<about>\S.*)$/imu;

/** A line of a mail's head, as mail programs print it over a message. */
const headLine =
  /^\s*[*_]{0,2}(?:from|van|von|de|sent|verzonden|gesendet|enviado|envoyé|date|datum|fecha|to|aan|an|para|à|cc|subject|betreff|onderwerp|asunto|objet)\s*:[*_]{0,2}\s*\S/iu;

/** A line that only divides: what stands under it is an older message. */
const divider = /^\s*(?:-{2,}[^-].*[^-]-{2,}|_{10,})\s*$/u;

const isQuoted = (line: string): boolean => line.trimStart().startsWith(">");

/**
 * Whether the message under `lines[at]` is introduced there: "On Monday Jo
 * <jo@example.com> wrote:" in any language, which names an address and ends
 * in a colon, over two lines where it was wrapped, or stands right over
 * quoted lines.
 */
const introduces = (lines: readonly string[], at: number): boolean => {
  const line = lines[at]?.trim() ?? "";
  const next = lines[at + 1]?.trim() ?? "";
  if (line === "" || headLine.test(line)) {
    return false;
  }
  if (line.endsWith(":")) {
    const under = lines.slice(at + 1).find((each) => each.trim() !== "");
    return line.includes("@") || (under !== undefined && isQuoted(under));
  }
  return (
    next.endsWith(":") &&
    !headLine.test(next) &&
    /<[^<>\s]+@/u.test(line + next)
  );
};

/** The newest message in `text`: what stands over the first one it answers. */
export const newestIn = (text: string): string => {
  const lines = text.split(/\r?\n/u);
  // Its own head, or whatever introduces it, is the first thing there.
  let begun = false;
  const end = lines.findIndex((line, at) => {
    const older =
      isQuoted(line) ||
      divider.test(line) ||
      introduces(lines, at) ||
      (headLine.test(line) && headLine.test(lines[at + 1] ?? ""));
    if (begun && older) {
      return true;
    }
    begun ||= line.trim() !== "" && !headLine.test(line) && !older;
    return false;
  });
  return end === -1 ? text : lines.slice(0, end).join("\n");
};

/** The one address in the newest message; none where there are several, as then nobody can tell whose it is. */
export const addressIn = (text: string): string | undefined => {
  const found = new Set(
    newestIn(text)
      .split(/[\s<>()[\]",;:]+/u)
      .filter((word) => word.includes("@"))
      .map((word) => word.replace(/[.!?]+$/u, "").toLowerCase())
      .filter(isAddress)
  );
  return found.size === 1 ? [...found][0] : undefined;
};

/** What the newest message is about, in one short line. */
export const subjectFrom = (text: string): string => {
  const newest = newestIn(text);
  const named = subjectLine.exec(newest)?.groups?.about;
  const first = (
    named ??
    newest.split("\n").find((line) => line.trim() !== "") ??
    ""
  )
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (first.length <= subjectMax) {
    return first;
  }
  const cut = first.slice(0, subjectMax);
  const end = cut.lastIndexOf(" ");
  return `${(end > 20 ? cut.slice(0, end) : cut).trimEnd()}…`;
};

/** A message to read here: the blank lines its mail program doubled are one again. */
export const withoutGaps = (text: string): string =>
  text.replaceAll(/(?:[^\S\n]*\n){3,}/gu, "\n\n").trim();
