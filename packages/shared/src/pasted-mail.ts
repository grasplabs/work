import { stripIgnorables } from "./chat.ts";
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
  /^\s*[*_]{0,2}(?:from|van|von|de|sent|verzonden|gesendet|enviado(?: el)?|envoyé|date|datum|fecha|to|aan|an|para|à|cc|subject|betreff|onderwerp|asunto|objet)\s*:[*_]{0,2}\s*\S/iu;

/** A line that only divides: what stands under it is an older message. */
const divider = /^\s*(?:-{2,}[^-].*[^-]-{2,}|_{10,})\s*$/u;

/** Whom a message is from, or who it was sent to, on a line of a head. */
const fromLine = /^\s*[*_]{0,2}(?:from|van|von|de)\s*:/iu;
const recipientLine = /^\s*[*_]{0,2}(?:to|aan|an|para|à|cc|bcc|cco|cci)\s*:/iu;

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
  /(?:^|[,.;:]\s*)(?:(?:answer|reply to|respond to|write back to)\s+(?:this|it|that|the|below|them|her|him)|keep it\s+(?:short|brief|polite|friendly|warm|formal|simple|concise)|tell (?:them|her|him)|beantwoord(?:en)?\s+(?:deze|dit|die|het|onderstaande)|reageer\s+op\s+(?:deze|dit|die|het)|hou(?:d)? het\s+(?:kort|beleefd|vriendelijk|formeel|simpel|bondig)|zeg\s+(?:(?:maar\s+)?tegen\s+)?(?:hem|haar|ze)|(?:be)?antworte(?:n)?\s+(?:das|dies(?:e[snmr]?)?|es|hierauf|darauf|ihm|ihr|ihnen)|halte? es\s+(?:kurz|h[öo]flich|freundlich|formell|einfach|knapp)|sag\s+(?:ihm|ihr|ihnen)|(?:responde|contesta)(?:r)?\s+(?:a\s+)?(?:est[aeo]|eso|ello)|(?:resp[oó]nde|cont[eé]sta)(?:le|les)|dile|diles|r[eé]pond(?:s|re)\s+(?:[àa]\s+(?:ce(?:ci|tte|t|la)?|ça)|(?:lui|leur))|r[eé]pond(?:s|re)-(?:lui|leur)|dis[- ](?:lui|leur))(?!\p{L})/iu;

/**
 * A quote asked for of what stands under it: "Make a quote for this", "Work
 * out what this costs:". Straight over a head that is enough. Only pointing
 * at it isn't: "See below", "Cancel this order", "This quote is fine", and a
 * customer's "Please prepare a quote for this:" are theirs, over the mail
 * they answer or send on.
 */
const asksQuote =
  /^(?!.*\?)(?:quote\s*[:,].*:$|(?=.*(?:quot|offer|pric|cost|prij[sz]|kost|preis|angebot|devis|prix|co[uû]t|presupuest|preci|cuest))(?:make|prepare|write|work out|calculate|maak|schrijf|reken|bereken|mache?|erstelle?|schreibe?|berechne|rechne|fais|pr[eé]pare|calcule|haz|prepara|calcula)(?!\p{L})(?:.*(?<!\p{L})(?:this|these|below|dit|deze|hier(?:op|voor|onder|van)?|onderstaande?|dies(?:e[mnrs]?)?|hier(?:auf|für|zu)|unten|ceci|cet?|cette|ci-dessous|est[aeo]|abajo)(?!\p{L})|.*:$))/iu;

/** Most words such a line has. */
const quoteWordsMax = 15;

/** Somebody who writes of what is theirs, or addresses a vendor formally, wrote the mail. */
const ofTheirOwn =
  /(?<!\p{L})(?:i|i'(?:m|ve|d|ll)|we|we'(?:re|ve|d|ll)|me|my|our|us|ik|wij|mijn|mij|ons|onze|u|uw|ich|wir|mein\p{L}*|mir|uns|unser\p{L}*|yo|nosotr[oa]s|mi|mis|nuestr\p{L}*|usted(?:es)?|je|j'|nous|moi|mon|ma|mes|notre|nos|vous|votre|vos)(?!\p{L})/iu;
const formalGerman = /(?<!\p{L})(?:Sie|Ihr\p{L}*)(?!\p{L})/u;
/** Customer politeness markers that should not turn a top-reply into a reviewer note, even with a comma. */
const polite = /(?<!\p{L})(?:please|graag|bitte|por favor|merci de)(?!\p{L})/iu;

/** Most words a colleague says over a mail: more is a message by itself. */
const ownWordsMax = 25;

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

/** The lines of the head `lines` begin with, under what divides it from what was written above. */
const headIn = (lines: readonly string[]): string[] => {
  const from = lines.findIndex(
    (line) => line.trim() !== "" && !divider.test(line)
  );
  const under = from === -1 ? [] : lines.slice(from);
  const end = under.findIndex((line) => !headLine.test(line));
  return end === -1 ? under : under.slice(0, end);
};

/** Every address in `text`, once. */
const addressesOf = (text: string): string[] => [
  ...new Set(
    text
      .split(/[\s<>()[\]",;:]+/u)
      .filter((word) => word.includes("@"))
      .map((word) => word.replace(/[.!?]+$/u, "").toLowerCase())
      .filter((word) => recipientEmailSchema.safeParse(word).success)
  ),
];

/** Whether `lines` from `at` begin with a real mail head (not a lone `Date:` or `To:` note). */
const hasMailHead = (lines: readonly string[], at: number): boolean => {
  const head = headIn(lines.slice(at));
  if (head.length === 0) {
    return false;
  }
  const from = head.find((line) => fromLine.test(line));
  if (from !== undefined) {
    return head.length >= 2 || addressesOf(from).length > 0;
  }
  return head.length >= 2 && head.some((line) => addressesOf(line).length > 0);
};

/** Whether what stands under `lines[at]` is what the words above it answer: nobody pastes a mail to answer as a quote or divider. */
const answered = (lines: readonly string[], at: number): boolean =>
  isQuoted(lines[at] ?? "") ||
  divider.test(lines[at] ?? "") ||
  introduces(lines, at);

/** Whether `own`, the one line above a mail, is a colleague's own short direction to answer or quote it. */
const isOwnNote = (own: string, headed: boolean): boolean => {
  const words = own.split(/\s+/u).length;
  if (
    words > ownWordsMax ||
    own.includes("@") ||
    own.includes("?") ||
    ofTheirOwn.test(own) ||
    formalGerman.test(own) ||
    polite.test(own)
  ) {
    return false;
  }
  return (
    asksAnswer.test(own) ||
    (headed && words <= quoteWordsMax && asksQuote.test(own))
  );
};

/**
 * A mail as a colleague pasted it, `mail`, and `own`, what they say to
 * whoever answers it in the one line above. Only where the mail clearly
 * begins, with a mail head or a greeting after an empty line, and that line
 * explicitly asks to answer or quote it: what a customer wrote over an older
 * mail ("Please reply before Friday." over "From: Jo") is theirs, and taken
 * for a colleague's it would be followed, and the reply go to whoever wrote
 * before. Else, and with a second line, which may be a mail pasted without
 * its head, all of it is the mail. Nothing in `own` is a fact, though: over a
 * head, too, a customer may have written it.
 */
export const pastedIn = (text: string): { own: string; mail: string } => {
  const whole = { own: "", mail: text };
  const lines = text.split(/\r?\n/u);
  const first = lines.findIndex((line) => line.trim() !== "");
  const at = lines.findIndex(
    (line, each) =>
      each > first &&
      (isQuoted(line) ||
        divider.test(line) ||
        introduces(lines, each) ||
        (headLine.test(line) && hasMailHead(lines, each)) ||
        (lines[each - 1]?.trim() === "" && greeting.test(line)))
  );
  if (
    at === -1 ||
    answered(lines, at) ||
    begins(lines, first) ||
    greeting.test(lines[first] ?? "")
  ) {
    return whole;
  }
  const [own = "", ...more] = lines
    .slice(first, at)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return more.length === 0 && isOwnNote(own, hasMailHead(lines, at))
    ? { own, mail: lines.slice(at).join("\n") }
    : whole;
};

const angleAddress = /<(?<address>[^<>\s]+@[^<>\s]+)>/u;

/** Whether `lines[at]` introduces a quoted mail with an angle-bracketed sender address (`On Mon, Jo <jo@x> wrote:`). */
const introducesMail = (lines: readonly string[], at: number): boolean => {
  if (!introduces(lines, at)) {
    return false;
  }
  const line = lines[at]?.trim() ?? "";
  const next = lines[at + 1]?.trim() ?? "";
  const header = line.endsWith(":") ? line : `${line} ${next}`;
  const match = angleAddress.exec(header)?.groups?.address;
  const under = line.endsWith(":") ? lines.slice(at + 1) : lines.slice(at + 2);
  return (
    match !== undefined &&
    addressesOf(match).length > 0 &&
    under.some((each) => each.trim() !== "")
  );
};

/** Whether `text` clearly holds a mail: a mail head block, or a quote introduction naming an address in angle brackets. */
export const holdsMail = (text: string): boolean => {
  const lines = text.split(/\r?\n/u);
  return lines.some((line, at) => {
    if ((headLine.test(line) || divider.test(line)) && hasMailHead(lines, at)) {
      return true;
    }
    return introducesMail(lines, at);
  });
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

/** The one address the head of `mail` says it is from: a name beside it may look like another. */
const senderIn = (mail: string): string | undefined => {
  const from = headIn(mail.split(/\r?\n/u)).filter((line) =>
    fromLine.test(line)
  );
  const [line = ""] = from;
  const inBrackets = /<(?<address>[^<>]*)>\s*$/u.exec(line)?.groups?.address;
  const found = addressesOf(inBrackets ?? line);
  return from.length === 1 && found.length === 1 ? found[0] : undefined;
};

/** Somebody a head names: mail programs leave out the address, or the name. */
interface Who {
  name: string;
  address: string | undefined;
}

/** Longer is no name: what stands here is a stranger's, and each of it is looked at more than once. */
const nameMax = 200;

const whoIn = (named: string): Who => ({
  name: named
    .slice(0, nameMax)
    .replaceAll(/<.*>|\[.*\]|\S+@\S+|["'*_]/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .toLowerCase(),
  address: addressesOf(named)[0],
});

/** One person: by address where both have one, else by name, "to Anke" being Anke Smit. */
const isSame = (one: Who, other: Who): boolean =>
  one.address !== undefined && other.address !== undefined
    ? one.address === other.address
    : one.name !== "" &&
      (one.name === other.name ||
        one.name.split(" ")[0] === other.name ||
        other.name.split(" ")[0] === one.name);

const has = (known: readonly Who[], who: Who): boolean =>
  known.some((each) => isSame(each, who));

/** What a head says of its mail. `at` is the line it begins on. */
interface Head {
  at: number;
  from: Who;
  to: Who[];
  subject: string;
}

/** A sender as a mail on a screen begins, "Noa <noa@buyer.example>", over a line that says "to me". */
const shownSender = /^\s*[^<>@:]{0,80}<[^<>\s]+@[^<>\s]+>\s*(?:\t.*)?$/u;
const shownRecipient = /^\s*(?:to|aan|an|para|à)(?:\s*:|\s)\s*(?=\S)/iu;

const recipientsIn = (line: string): Who[] =>
  // "Smit, Noa" is one person, "Noa, Jess" are two: both ways are tried.
  [...new Set([...line.split(";"), ...line.split(/[,;]/u)])].map(whoIn);

/** No head has more lines. */
const headLinesMax = 100;

interface Filled {
  line: string;
  at: number;
}

/** The head on a screen that `filled` begins with. */
const shownHeadIn = ([first, ...under]: readonly Filled[]):
  | Head
  | undefined => {
  if (first === undefined || !shownSender.test(first.line)) {
    return undefined;
  }
  const to = under.slice(0, 2).find(({ line }) => shownRecipient.test(line));
  return to === undefined
    ? undefined
    : {
        at: first.at,
        from: whoIn(first.line.split("\t")[0] ?? ""),
        to: recipientsIn(to.line.replace(shownRecipient, "")),
        subject: "",
      };
};

/** The lines of one head that `filled` begins with, also where empty ones stand between them. */
const headBlockIn = (filled: readonly Filled[]): string[] => {
  const end = filled.findIndex(
    ({ line }, each) =>
      !(headLine.test(line) || (each > 0 && /^[ \t]+\S*@/u.test(line))) ||
      (fromLine.test(line) &&
        filled.slice(0, each).some((before) => fromLine.test(before.line)))
  );
  return filled
    .slice(0, end === -1 ? filled.length : end)
    .map(({ line }) => line);
};

const headOf = (block: readonly string[], at: number): Head | undefined => {
  const from = block.find((line) => fromLine.test(line));
  const subject =
    subjectLine.exec(block.join("\n"))?.groups?.about?.trim() ?? "";
  // "Van: Amsterdam", "Aan: Utrecht" is a customer's order for a courier.
  if (
    from === undefined ||
    (subject === "" && addressesOf(from).length === 0)
  ) {
    return undefined;
  }
  return {
    at,
    from: whoIn(from.replace(fromLine, "")),
    to: block
      .filter((line) => recipientLine.test(line) || /^\s/u.test(line))
      .flatMap((line) => recipientsIn(line.replace(recipientLine, ""))),
    subject,
  };
};

/** Every mail head in `lines` that no quote mark stands before. */
const headsIn = (lines: readonly string[]): Head[] => {
  const filled = lines.flatMap((line, at) =>
    line.trim() === "" ? [] : [{ line, at }]
  );
  const heads: Head[] = [];
  let each = 0;
  while (each < filled.length) {
    const rest = filled.slice(each, each + headLinesMax);
    const block = headBlockIn(rest);
    const head = shownHeadIn(rest) ?? headOf(block, rest[0]?.at ?? 0);
    if (head !== undefined) {
      heads.push(head);
    }
    each += Math.max(block.length, 1);
  }
  return heads;
};

/** Whether the first mail has a head. On a screen its subject stands over that. */
const startsWithHead = (
  lines: readonly string[],
  [first]: readonly Head[]
): boolean =>
  first !== undefined &&
  (shownSender.test(lines[first.at] ?? "") ||
    lines.slice(0, first.at).every((line) => line.trim() === ""));

/** What a mail program puts before the subject of a mail it answers or sends on. */
const subjectMarks =
  /^(?:\s*(?:\[[^\]]*\]|(?:re|aw|antw|antwoord|betr|sv|fwd?|wg|tr|rv|doorst)(?:\[\d+\])?\s*:))+\s*/iu;
const marksOf = (subject: string): string =>
  subjectMarks.exec(subject)?.[0] ?? "";
const answers = /\b(?:re|aw|antw|antwoord|betr|sv)\b/iu;
const sendsOn = /\b(?:fwd?|wg|tr|rv|doorst)\b/iu;

/**
 * Whether `text` holds a mail that is no part of the talk its first one is
 * in, such as another customer's pasted under it: what that says may never
 * reach who the first is from. An older mail under a newer one says it is:
 * about the same, and from or to the same customer. Where the heads don't
 * say so it counts as another, for asking is better than telling. `ours` are
 * the addresses of whoever pasted it. A mail without any head isn't seen.
 */
export const holdsOtherMail = (
  text: string,
  ours: readonly string[] = []
): boolean => {
  // A character nobody sees before "From:" would hide the second mail.
  const lines = stripIgnorables(pastedIn(text).mail, "emoji").split(/\r?\n/u);
  const heads = headsIn(lines);
  // Under words without a head the first head is an older mail's, or there is
  // only "On Monday Jo <jo@example.com> wrote:": whose they are, neither says.
  const isHeaded = startsWithHead(lines, heads);
  const said = lines.findIndex((_, at) => introduces(lines, at));
  const [first, ...rest] =
    said === -1 || said > (heads[0]?.at ?? -1) || isHeaded
      ? heads
      : [
          { at: said, from: whoIn(lines[said] ?? ""), to: [], subject: "" },
          ...heads,
        ];
  if (first === undefined) {
    return false;
  }
  const own = new Set(ours.map((each) => each.toLowerCase()));
  const isOurs = ({ name, address }: Who): boolean =>
    address === undefined
      ? /^(?:|me|mij|mich|mí|moi)$/u.test(name)
      : own.has(address);
  const customers = isOurs(first.from)
    ? first.to.filter((each) => !isOurs(each))
    : [first.from];
  const marks = marksOf(first.subject);
  // A help desk puts its number somewhere in a subject: "Re: Chair [#4411]".
  const about = (subject: string): string =>
    subject
      .slice(marksOf(subject).length)
      .replaceAll(/\[[^[\]]*\]/gu, "")
      .trim()
      .toLowerCase();
  return rest.some(({ from, to, subject }) => {
    if (first.subject !== "" && subject !== "") {
      // Under a mail that answers nothing and sends nothing on stands no older one.
      if (
        about(subject) !== about(first.subject) ||
        !(answers.test(marks) || sendsOn.test(marks))
      ) {
        return true;
      }
      if (
        sendsOn.test(marks) &&
        !sendsOn.test(marksOf(subject)) &&
        // Who sends on a mail had it: two mails to one address of ours came apart.
        !to.some((each) => has(first.to, each))
      ) {
        return false;
      }
    }
    const all = [first.from, ...first.to];
    return isHeaded
      ? ![from, ...to].some((each) => has(customers, each))
      : !has(all, from) ||
          (to.length > 0 && !to.some((each) => has(all, each)));
  });
};

/** `lines` without `To:`/`Cc:`/`Bcc:` header lines and their folded continuations. */
const withoutRecipientHeaders = (lines: readonly string[]): string => {
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (recipientLine.test(line)) {
      skipping = true;
    } else if (!skipping || !/^[ \t]+\S/u.test(line)) {
      skipping = false;
      kept.push(line);
    }
  }
  return kept.join("\n");
};

/**
 * Whom an answer to the newest message goes to: who its head says it is from,
 * else the one address in its body (never `To:`/`Cc:`/`Bcc:`, unless the head
 * says the mail is from one of `ours`), and none where there are several or
 * only `ours`, as then nobody can tell whose it is.
 */
export const addressIn = (
  text: string,
  ours: readonly string[] = []
): string | undefined => {
  const newest = newestIn(text);
  const own = new Set(ours.map((each) => each.toLowerCase()));
  const lines = newest.split(/\r?\n/u);
  const from = headIn(lines).filter((line) => fromLine.test(line));
  const sender = senderIn(newest);
  if (sender !== undefined && !own.has(sender)) {
    return sender;
  }
  if (from.length > 0 && sender === undefined) {
    return undefined;
  }
  const scan =
    sender !== undefined && own.has(sender)
      ? newest
      : withoutRecipientHeaders(lines);
  const others = addressesOf(scan).filter((each) => !own.has(each));
  const [one, ...more] = others;
  return more.length === 0 ? one : undefined;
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
