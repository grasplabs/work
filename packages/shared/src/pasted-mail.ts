import { recipientEmailSchema } from "./held-edits.ts";

// What a pasted message says of itself: who wrote it, where exactly one
// address stands in it, and what it is about, from its subject line or its
// first words. Only the newest message counts: the ones it answers, under
// it, were written by and to other people about other things. A start the
// person sees and can change. What a colleague says over a mail they paste
// ("Answer this one, keep it short:") is no part of it. Pure.

const subjectMax = 80;

/** A mail program's own line for the subject, in the languages Grasp speaks. */
const subjectLine =
  /^\s*(?:subject|betreff|onderwerp|asunto|objet)\s*:\s*(?<about>\S.*)$/imu;

/** A line of a mail's head, as mail programs print it over a message. */
const headLine =
  /^\s*[*_]{0,2}(?:from|van|von|de|sent|verzonden|gesendet|enviado|envoyé|date|datum|fecha|to|aan|an|para|à|cc|subject|betreff|onderwerp|asunto|objet)\s*:[*_]{0,2}\s*\S/iu;

/** A line that only divides: what stands under it is an older message. */
const divider = /^\s*(?:-{2,}[^-].*[^-]-{2,}|_{10,})\s*$/u;

/** Whom a message is from, or an address on any other line of a head. */
const fromLine = /^\s*[*_]{0,2}(?:from|van|von|de)\s*:/iu;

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

/** A line that greets whoever a mail is to, as most begin. */
const greeting =
  /^\s*(?:hi|hello|hey|dear|good (?:morning|afternoon|evening)|hallo|hoi|beste|geachte|goede(?:morgen|middag|navond)|dag|liebe[rs]?|sehr geehrte[rs]?|guten (?:tag|morgen|abend)|hola|buen[oa]s|estimad[oa]s?|querid[oa]s?|bonjour|bonsoir|salut|ch(?:er|ère)s?|madame|monsieur)(?!\p{L})/iu;

/** What only somebody says who has a mail answered, not who wrote it. */
const asksAnswer =
  /(?<!\p{L})(?:answer|repl(?:y|ies)|respond|write back|draft|keep it|tell (?:them|her|him)|this one|(?:be)?antwoord(?:en)?|reageer|reageren|hou(?:d)? het|zeg (?:maar|hem|haar|ze)|deze|(?:be)?antworte[nt]?|halte? es|sag (?:ihm|ihr|ihnen)|diese[rs]? hier|responde(?:r|le|les)?|contesta(?:r|le|les)?|dile|diles|r[eé]pond(?:s|re|ez)|dis[- ](?:lui|leur)|celui-ci|celle-ci)(?!\p{L})/iu;

/** What they allow in it, said of nothing else only over a greeting. */
const allows =
  /(?<!\p{L})(?:(?:is|are) (?:fine|ok(?:ay)?|good)|(?:is|zijn) (?:goed|prima|ok[eé]?)|mag|mogen|(?:ist|sind) (?:ok(?:ay)?|gut|in ordnung)|est[aá]n? bien|(?:est|sont) (?:ok|d'accord))(?!\p{L})/iu;

/** Somebody who writes of what is theirs wrote the mail: "please answer my question". */
const ofTheirOwn =
  /(?<!\p{L})(?:me|my|our|us|mijn|mij|me|ons|onze|mein\p{L}*|mir|uns|unser\p{L}*|mi|mis|nuestr\p{L}*|moi|mon|mes|notre|nos)(?!\p{L})/iu;

/** Most a colleague's own words over a mail take: more is a message by itself. */
const ownLinesMax = 3;

/** Whether an older message, or a mail pasted whole, begins at `lines[at]`. */
const begins = (lines: readonly string[], at: number): boolean => {
  const line = lines[at] ?? "";
  return (
    isQuoted(line) ||
    divider.test(line) ||
    introduces(lines, at) ||
    headLine.test(line)
  );
};

/**
 * A mail as a colleague pasted it, `mail`, and `own`, what they say to
 * whoever answers it in a line or so above. Only where the mail clearly
 * begins, with a head, a line that introduces it or a greeting after an empty
 * line, and the words above ask for an answer to it: what a customer wrote
 * over an older mail is theirs, and taken for a colleague's it would be
 * followed, and the reply go to whoever wrote before. Else all of it is the mail.
 */
export const pastedIn = (text: string): { own: string; mail: string } => {
  const whole = { own: "", mail: text };
  const lines = text.split(/\r?\n/u);
  const first = lines.findIndex((line) => line.trim() !== "");
  const greets = (at: number) =>
    lines[at - 1]?.trim() === "" && greeting.test(lines[at] ?? "");
  const at = lines.findIndex(
    (_, each) => each > first && (begins(lines, each) || greets(each))
  );
  if (at === -1 || begins(lines, first) || greeting.test(lines[first] ?? "")) {
    return whole;
  }
  const said = lines.slice(first, at).filter((line) => line.trim() !== "");
  const own = said.join("\n").trim();
  return said.length <= ownLinesMax &&
    !own.includes("@") &&
    !ofTheirOwn.test(own) &&
    (asksAnswer.test(own) || (greets(at) && allows.test(own)))
    ? { own, mail: lines.slice(at).join("\n") }
    : whole;
};

/** Whether `text` clearly holds a mail: a head, one it answers, or a greeting on a line of its own. */
export const holdsMail = (text: string): boolean => {
  const lines = text.split(/\r?\n/u);
  return lines.some(
    (line, at) =>
      begins(lines, at) || (greeting.test(line) && lines.length > at + 1)
  );
};

/**
 * The newest message in `text`: what stands over the first one it answers.
 * Under words of its own, one line that says whom a message is from, or has
 * an address as a head does, is the start of an older one: better no
 * address than that of someone who wrote long ago. A colleague's words over a
 * mail they pasted (`pastedIn`) are none of its own.
 */
const newestIn = (text: string): string => {
  const { mail } = pastedIn(text);
  const lines = mail.split(/\r?\n/u);
  // Its own head, or whatever introduces it, is the first thing there.
  let begun = false;
  const end = lines.findIndex((line, at) => {
    const older =
      isQuoted(line) ||
      divider.test(line) ||
      introduces(lines, at) ||
      (headLine.test(line) &&
        (headLine.test(lines[at + 1] ?? "") ||
          (begun && (fromLine.test(line) || line.includes("@")))));
    if (begun && older) {
      return true;
    }
    begun ||= line.trim() !== "" && !headLine.test(line) && !older;
    return false;
  });
  return end === -1 ? mail : lines.slice(0, end).join("\n");
};

/** The one address in the newest message; none where there are several, as then nobody can tell whose it is. */
export const addressIn = (text: string): string | undefined => {
  const found = new Set(
    newestIn(text)
      .split(/[\s<>()[\]",;:]+/u)
      .filter((word) => word.includes("@"))
      .map((word) => word.replace(/[.!?]+$/u, "").toLowerCase())
      .filter((word) => recipientEmailSchema.safeParse(word).success)
  );
  return found.size === 1 ? [...found][0] : undefined;
};

/** What the newest message is about, in one short line. */
export const subjectFrom = (text: string): string => {
  const newest = newestIn(text);
  const named = subjectLine.exec(newest)?.groups?.about;
  const said = newest.split("\n").filter((line) => line.trim() !== "");
  const first = (
    named ??
    said.find((line) => !greeting.test(line) || !/,\s*$/u.test(line)) ??
    said[0] ??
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

/**
 * Whether there is something to answer in `text`: two words at least, apart
 * from addresses, numbers and what a head calls its lines.
 */
export const hasWords = (text: string): boolean => {
  const words = newestIn(text)
    .split("\n")
    .map((line) =>
      headLine.test(line) ? line.slice(line.indexOf(":") + 1) : line
    )
    .join(" ")
    .split(/\s+/u)
    .filter((word) => !word.includes("@") && /\p{L}{2}/u.test(word));
  return words.length > 1;
};

/** A message to read here: the blank lines its mail program doubled are one again. */
export const withoutGaps = (text: string): string =>
  text.replaceAll(/(?:[^\S\n]*\n){3,}/gu, "\n\n").trim();
