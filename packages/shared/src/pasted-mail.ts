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
  /^[^\S\r\n\u2028\u2029]*(?:subject|betreff|onderwerp|asunto|objet)[^\S\r\n\u2028\u2029]*:[^\S\r\n\u2028\u2029]*(?<about>\S.*)$/imu;

/** A line of a mail's head, as mail programs print it over a message. */
const headLine =
  /^\s*[*_]{0,2}(?:from|van|von|de|sent|verzonden|gesendet|enviado|envoyé|date|datum|fecha|to|aan|an|para|à|b?cc|cc[io]|subject|betreff|onderwerp|asunto|objet)\s*:[*_]{0,2}\s*\S/iu;

/** When a mail was sent, on a line of its head: a whole date and a time and nothing else counted before them, as "Sent: 20 chairs by 24 December 2026, 10:00" is a customer's own. Within the line, or a text of empty lines takes seconds. */
export const sentLine =
  /^[^\S\r\n\u2028\u2029]*[*_]{0,2}(?:sent|verzonden|gesendet|enviado|envoyé|date|datum|fecha)[^\S\r\n\u2028\u2029]*:[^\d\r\n\u2028\u2029]*\d{1,2}(?:[./-]\d{1,2}[./-]|,[^\S\r\n\u2028\u2029]?|\.?[^\S\r\n\u2028\u2029](?:de[^\S\r\n\u2028\u2029])?\p{L}{3,10}\.?,?[^\S\r\n\u2028\u2029](?:de[^\S\r\n\u2028\u2029])?)20\d{2}[^\d\r\n\u2028\u2029]{1,12}\d{1,2}[:.]\d{2}(?::\d{2})?(?!\d)/gimu;

/** A line that only divides: what stands under it is an older message. */
const divider = /^\s*(?:-{2,}[^-].*[^-]-{2,}|_{10,})\s*$/u;

/** Whom a message is from, on a line of a head. */
const fromLine = /^\s*[*_]{0,2}(?:from|van|von|de)\s*:/iu;

/** Whom a message went to, in a head or as Gmail shows an open one ("to me, bob@other.example"): not who wrote it. */
const recipientPrefix =
  /^\s*[*_]{0,2}(?:to|aan|an|para|à|b?cc|cc[io])(?<sep>\s*:|\s+)(?<rest>.*)$/iu;
const recipientAddress =
  /^(?:[^@\s]+@[^@\s]+|[^<>@:]+<[^<>@\s]+@[^<>@\s]+>|(?:me|mij|mich|mí|moi))$/u;
const nameParticle = /^(?:van|de|den|der|von|la|el|du|des|da|dos|del|di)$/u;
const capWord = /^\p{Lu}[^\s.,;:!?()[\]<>@]*$/u;
const splitRecipients = (text: string): string[] => {
  const parts: string[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      quoted = !quoted;
    } else if (ch === "," && !quoted) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
};
const isRecipientEntry = (entry: string): boolean => {
  if (recipientAddress.test(entry)) {
    return true;
  }
  const words = entry.split(" ").filter((word) => word !== "");
  return (
    words.length > 0 &&
    words.length <= 5 &&
    capWord.test(words[0] ?? "") &&
    words.every((word) => capWord.test(word) || nameParticle.test(word))
  );
};
const isRecipientLine = (line: string): boolean => {
  const match = recipientPrefix.exec(line);
  if (match?.groups === undefined) {
    return false;
  }
  if ((match.groups.sep ?? "").includes(":")) {
    return true;
  }
  const rest = (match.groups.rest ?? "").trim();
  return rest.includes("@") && splitRecipients(rest).every(isRecipientEntry);
};

/** Where a line ends for whoever reads it: also at the breaks other programs leave, such as Word's. */
const lineBreak = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/u;

/**
 * The lines of `text` as somebody reads them: a zero-width space or a
 * direction mark before "Hi Ada," would hide that a mail begins there, and
 * a customer's words pass for a colleague's.
 */
const linesOf = (text: string): string[] =>
  stripIgnorables(text, "emoji")
    .split(lineBreak)
    .map((line) => line.replaceAll(/\s/gu, " "));

const isQuoted = (line: string): boolean => line.trimStart().startsWith(">");

/** First non-empty line at or after `from`, without slicing `lines`. */
const nextNonEmpty = (
  lines: readonly string[],
  from: number
): string | undefined => {
  for (let i = from; i < lines.length; i += 1) {
    const line = lines[i];
    if (line !== undefined && line.trim() !== "") {
      return line;
    }
  }
  return undefined;
};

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
    const under = nextNonEmpty(lines, at + 1);
    return line.includes("@") || (under !== undefined && isQuoted(under));
  }
  return (
    next.endsWith(":") &&
    !headLine.test(next) &&
    /<[^<>\s]+@/u.test(line + next)
  );
};

/** "On Monday Jo <jo@example.com> wrote:", in the languages Grasp speaks: who wrote what stands under it. */
const wroteLine =
  /^(?=.*(?<!\p{L})(?:wrote|schreef|schrieb|escribió|a écrit)(?!\p{L}))[^<>]*<(?<address>[^<>@\s]+@[^<>@\s]+)>[^<>]*:/iu;

/** A sender as Gmail shows an open message, copied with it: "Jo <jo@example.com>", and when, after it or under it. */
const shownLine = /^[^<>@:]+<(?<address>[^<>@\s]+@[^<>@\s]+)>(?<rest>[^<>]*)$/u;
const clockTime = /(?<![\d.,])(?:[01]?\d|2[0-3]):[0-5]\d(?![\d.,])/u;
const isShown = (lines: readonly string[], at: number): boolean => {
  const line = lines[at] ?? "";
  const rest =
    headLine.test(line) || isRecipientLine(line)
      ? undefined
      : shownLine.exec(line)?.groups?.rest?.trim();
  return (
    rest !== undefined &&
    clockTime.test(rest === "" ? (lines[at + 1] ?? "") : rest)
  );
};

/** A line that greets whoever a mail is to, as most begin. */
const greeting =
  /^\s*(?:hi|hello|hey|dear|good (?:morning|afternoon|evening)|hallo|hoi|beste|geachte|goede(?:morgen|middag|navond)|dag|liebe[rs]?|sehr geehrte[rs]?|guten (?:tag|morgen|abend)|hola|buen[oa]s|estimad[oa]s?|querid[oa]s?|bonjour|bonsoir|salut|ch(?:er|ère)s?|madame|monsieur)(?!\p{L})/iu;

/** Gmail folder/label chip shown directly below the subject line when copying an open message. */
const gmailLabel =
  /^(?:inbox|external|sent|important|drafts|spam|starred|all mail|postvak in|extern|verzonden|belangrijk|posteingang|gesendet|wichtig|recibidos|externo|enviados|importante|bo[îi]te de r[ée]ception|externe|messages envoy[ée]s)$/iu;

/** Somebody who writes of what is theirs, or addresses a vendor formally, wrote the mail. */
const ofTheirOwn =
  /(?<!\p{L})(?:i|i'(?:m|ve|d|ll)|we|we'(?:re|ve|d|ll)|me|my|our|us|ik|wij|mijn|mij|ons|onze|u|uw|ich|wir|mein\p{L}*|mir|uns|unser\p{L}*|yo|nosotr[oa]s|mi|mis|nuestr\p{L}*|usted(?:es)?|je|j'|nous|moi|mon|ma|mes|notre|nos|vous|votre|vos)(?!\p{L})/iu;
const formalGerman = /(?<!\p{L})(?:Sie|Ihr\p{L}*)(?!\p{L})/u;
/** Customer politeness markers that should not turn a top-reply into a reviewer note, even with a comma. */
const polite = /(?<!\p{L})(?:please|graag|bitte|por favor|merci de)(?!\p{L})/iu;

const isGmailSubject = (subject: string): boolean =>
  !greeting.test(subject) &&
  !subject.includes("@") &&
  !/[.!?,;:]/u.test(subject) &&
  !ofTheirOwn.test(subject) &&
  !formalGerman.test(subject) &&
  !polite.test(subject) &&
  !headLine.test(subject) &&
  !divider.test(subject) &&
  !isQuoted(subject);

/** Whether `lines` opens with a Gmail sender or subject+label block above `isShown(lines, at)`; -1 where it doesn't. */
const shownHeaderAt = (lines: readonly string[]): number => {
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first === -1) {
    return -1;
  }
  if (isShown(lines, first)) {
    return first;
  }
  const subject = lines[first]?.trim() ?? "";
  const label = lines[first + 1]?.trim() ?? "";
  if (!gmailLabel.test(label) || !isGmailSubject(subject)) {
    return -1;
  }
  const limit = Math.min(lines.length, first + 5);
  for (let at = first + 2; at < limit; at += 1) {
    if (isShown(lines, at)) {
      return at;
    }
    if ((lines[at] ?? "").trim() !== "") {
      return -1;
    }
  }
  return -1;
};

/** Whether `text` opens with a mail greeting ("Hi,", "Dear ...", "Beste ..."). */
export const opensWithGreeting = (text: string): boolean =>
  greeting.test(linesOf(text)[0] ?? "");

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

/**
 * "Can you answer this one?", "Please reply to this mail", in the languages
 * Grasp speaks: an answer asked for of what stands below, in these words and
 * no other. So it claims nothing: were it a customer's own, over an older
 * mail, nothing in it could be followed.
 */
const asking =
  /^(?:answer|reply|respond|beantwoord(?:en)?|antwoord(?:en)?|reageren|beantworten?|antworten?|responder|contestar|répondre|réponds)$/u;
const pointing =
  /^(?:this|that|it|deze|dit|die|hierop|das|dies(?:e[mnrs]?)?|darauf|hierauf|est[aeo]|cet?|cette|ça)$/u;
const askedWith =
  /^(?:can|could|will|would|you|please|to|one|e?-?mail|message|for|me|kun|kan|wil|zou|je|jij|op|voor|mij|even|graag|een|mailtje|bericht|alsjeblieft|kannst|könntest|du|bitte|auf|nachricht|puedes|podrías|a|por|favor|correo|mensaje|peux(?:-tu)?|pourrais(?:-tu)?|tu|à|stp)$/u;
const onlyAsksAnswer = (line: string): boolean => {
  const words = line.toLowerCase().match(/[\p{L}-]+/gu) ?? [];
  return (
    /^[¿\p{L}\s,-]+[?.:!]?$/u.test(line) &&
    words.some((word) => asking.test(word)) &&
    words.some((word) => pointing.test(word)) &&
    words.every((word) =>
      [asking, pointing, askedWith].some((known) => known.test(word))
    )
  );
};

/** Most words a colleague says over a mail: more is a message by itself. */
const ownWordsMax = 25;

/** Whether an older message, or a mail pasted whole, begins at `lines[at]`. */
const begins = (lines: readonly string[], at: number): boolean => {
  const line = lines[at] ?? "";
  return (
    isQuoted(line) ||
    divider.test(line) ||
    introduces(lines, at) ||
    isShown(lines, at) ||
    headLine.test(line)
  );
};

/** The lines of the head `lines` begin with from `start` (skipping blank/divider lines) and the end index scanned. */
const headSpanIn = (
  lines: readonly string[],
  start = 0
): { head: string[]; end: number } => {
  let i = start;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim() !== "" && !divider.test(line)) {
      break;
    }
    i += 1;
  }
  const head: string[] = [];
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (!headLine.test(line)) {
      break;
    }
    head.push(line);
    i += 1;
  }
  return { head, end: i };
};

/** The lines of the head `lines` begin with, under what divides it from what was written above. */
const headIn = (lines: readonly string[], start = 0): string[] =>
  headSpanIn(lines, start).head;

/** Trims trailing sentence punctuation in O(N) without regex backtracking. */
const trimSentenceEnd = (word: string): string => {
  let end = word.length;
  while (end > 0 && ".!?".includes(word[end - 1] ?? "")) {
    end -= 1;
  }
  return word.slice(0, end);
};

/** Every address in `text`, once. */
const addressesOf = (text: string): string[] => [
  ...new Set(
    text
      .split(/[\s<>()[\]",;:]+/u)
      .filter((word) => word.includes("@"))
      .map((word) => trimSentenceEnd(word).toLowerCase())
      .filter((word) => recipientEmailSchema.safeParse(word).success)
  ),
];

const isRealMailHead = (head: readonly string[]): boolean => {
  if (head.length === 0) {
    return false;
  }
  const from = head.find((line) => fromLine.test(line));
  if (from !== undefined) {
    return head.length >= 2 || addressesOf(from).length > 0;
  }
  return head.length >= 2 && head.some((line) => addressesOf(line).length > 0);
};

/** Whether `lines` from `at` begin with a real mail head (not a lone `Date:` or `To:` note). */
const hasMailHead = (lines: readonly string[], at: number): boolean =>
  isRealMailHead(headIn(lines, at));

/** Whether what stands under `lines[at]` is what the words above it answer: nobody pastes a mail to answer as a quote or divider. */
const answered = (lines: readonly string[], at: number): boolean =>
  isQuoted(lines[at] ?? "") ||
  divider.test(lines[at] ?? "") ||
  introduces(lines, at);

/** Whether `own`, the one line above a mail, is a colleague's own short direction to answer or quote it. */
const isOwnNote = (own: string, headed: boolean): boolean => {
  if (onlyAsksAnswer(own)) {
    return true;
  }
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
  const lines = linesOf(text);
  const first = lines.findIndex((line) => line.trim() !== "");
  const start = lines.findIndex(
    (line, each) =>
      each > first &&
      (isQuoted(line) ||
        divider.test(line) ||
        introduces(lines, each) ||
        isShown(lines, each) ||
        (headLine.test(line) &&
          !headLine.test(lines[each - 1] ?? "") &&
          hasMailHead(lines, each)) ||
        (lines[each - 1]?.trim() === "" && greeting.test(line)))
  );
  // Gmail copies the subject over the sender: a customer's words, so only one line apart from a real Gmail head is a colleague's.
  const shown = isShown(lines, start);
  const gap = lines.findIndex(
    (line, each) => each > first && line.trim() === ""
  );
  const at =
    shown &&
    gap !== -1 &&
    gap < start &&
    shownHeaderAt(lines.slice(gap + 1)) === start - (gap + 1)
      ? gap + 1
      : start;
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
  // Alone over the sender, a line may be the subject: only one that leads to what follows, or asks to answer it, isn't.
  if (
    more.length > 0 ||
    (shown && !own.endsWith(":") && !onlyAsksAnswer(own))
  ) {
    return whole;
  }
  return isOwnNote(own, shown || hasMailHead(lines, at))
    ? { own, mail: text.split(lineBreak).slice(at).join("\n") }
    : whole;
};

const angleAddress = /<(?<address>[^<>@\s]+@[^<>@\s]+)>/u;

/** Whether `lines[at]` introduces a quoted mail with an angle-bracketed sender address (`On Mon, Jo <jo@x> wrote:`). */
const introducesMail = (lines: readonly string[], at: number): boolean => {
  if (!introduces(lines, at)) {
    return false;
  }
  const line = lines[at]?.trim() ?? "";
  const next = lines[at + 1]?.trim() ?? "";
  const header = line.endsWith(":") ? line : `${line} ${next}`;
  const match = angleAddress.exec(header)?.groups?.address;
  if (match === undefined || addressesOf(match).length === 0) {
    return false;
  }
  return (
    nextNonEmpty(lines, line.endsWith(":") ? at + 1 : at + 2) !== undefined
  );
};

/** Where a mail clearly begins: a mail head block, or a quote introduction naming an address in angle brackets; -1 where none does. */
const mailAt = (lines: readonly string[]): number => {
  let headCheckedUntil = 0;
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at] ?? "";
    if (at >= headCheckedUntil && (headLine.test(line) || divider.test(line))) {
      const { head, end } = headSpanIn(lines, at);
      if (isRealMailHead(head)) {
        return at;
      }
      headCheckedUntil = Math.max(headCheckedUntil, end);
    }
    if (isShown(lines, at) || introducesMail(lines, at)) {
      return at;
    }
  }
  return -1;
};

/** Whether `text` clearly holds a mail. */
export const holdsMail = (text: string): boolean =>
  mailAt(linesOf(text)) !== -1;

/** Whether something is asked above the mail in `text` but for an answer to it: "Answer this, and what is our stock?" */
export const asksBeside = (text: string): boolean => {
  const lines = linesOf(text);
  return lines
    .slice(0, Math.max(mailAt(lines), 0))
    .flatMap((line) => line.split(/(?<=[.,;:!?])\s/u))
    .some(
      (said) => /\S\s+\S+\s+\S+\?\s*$/u.test(said) && !asksAnswer.test(said)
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
  const lines = linesOf(pastedIn(text).mail);
  // Its own head, Gmail's subject/label over its own sender, or whatever introduces it, is the first thing there.
  const ownShown = shownHeaderAt(lines);
  let begun = false;
  const end = lines.findIndex((line, at) => {
    const older =
      isQuoted(line) ||
      divider.test(line) ||
      introduces(lines, at) ||
      (isShown(lines, at) && at !== ownShown) ||
      (headLine.test(line) &&
        (headLine.test(lines[at + 1] ?? "") ||
          (begun && (fromLine.test(line) || line.includes("@")))));
    if (begun && older) {
      return true;
    }
    begun ||=
      at > ownShown && line.trim() !== "" && !headLine.test(line) && !older;
    return false;
  });
  return (end === -1 ? lines : lines.slice(0, end)).join("\n");
};

/** Who the line `mail` begins with says wrote it, where it has no head. */
const openerIn = (lines: readonly string[]): string | undefined => {
  const shownAt = shownHeaderAt(lines);
  if (shownAt !== -1) {
    return shownLine.exec(lines[shownAt] ?? "")?.groups?.address;
  }
  const first = lines.findIndex((line) => line.trim() !== "");
  const line = lines[first] ?? "";
  return introduces(lines, first)
    ? wroteLine.exec(`${line} ${lines[first + 1] ?? ""}`)?.groups?.address
    : undefined;
};

/** The one address the head of `mail`, or the line it begins with, says it is from: a name beside it may look like another. */
const senderIn = (mail: string): string | undefined => {
  const lines = mail.split(/\r?\n/u);
  const from = headIn(lines).filter((line) => fromLine.test(line));
  const [line = openerIn(lines) ?? ""] = from;
  const inBrackets = /^(?:[^<>,"]|"[^"]*")*<(?<address>[^<>]*)>\s*$/u.exec(line)
    ?.groups?.address;
  const found = addressesOf(inBrackets ?? line);
  return from.length <= 1 && found.length === 1 ? found[0] : undefined;
};

/** `lines` without `To:`/`Cc:`/`Bcc:` header lines and their folded continuations. */
const withoutRecipientHeaders = (lines: readonly string[]): string => {
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (isRecipientLine(line)) {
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
  const lines = newest.split("\n").map((line) => line.replace(/^[>\s]+/u, ""));
  // Who wrote it, when, and to whom, as Gmail shows it, is not what it is about.
  const opened = lines.findIndex((_, at) => isShown(lines, at));
  const under = lines.findIndex((line, at) => at > opened && line === "");
  const said = lines.filter(
    (line, at) =>
      line !== "" &&
      !introduces(lines, at) &&
      (opened === -1 || at < opened || at > under)
  );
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
  text
    .replaceAll(/\r\n?/gu, "\n")
    .replaceAll(/\n(?:[^\S\n]*\n){2,}/gu, "\n\n")
    .trim();
