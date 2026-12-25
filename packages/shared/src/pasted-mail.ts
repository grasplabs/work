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
  /^[^\S\n]*[*_]{0,2}(?:subject|betreff|onderwerp|asunto|objet|sujet)[*_]{0,2}[^\S\n]*:[*_]{0,2}[^\S\n]*(?<about>\S.*)$/imu;

/** Whom a copy went to, as heads call it: Apple Mail and Thunderbird write it out ("Kopie (CC)", "Copie à"). */
const copyField = "(?:b?cc|cc[io]|kopie(?: \\(cc\\))?|copie à)";
const toField = `(?:to|aan|an|para|à|pour|${copyField})`;
/** A line of a mail's head, as mail programs print it over a message. */
const headField = `(?:from|van|von|de|sent|verzonden(?: op)?|gesendet(?: am)?|enviado(?: el)?|envoy[ée](?: le)?|date|datum|fecha|${toField}|reply-to|antwoord aan|antwort an|r[eé]pondre [àa]|responder a|subject|betreff|onderwerp|asunto|objet|sujet)`;
const headLine = new RegExp(
  `^\\s*[*_]{0,2}${headField}[*_]{0,2}\\s*:[*_]{0,2}\\s*\\S`,
  "iu"
);
const headLabelOnly = new RegExp(
  `^\\s*[*_]{0,2}${headField}[*_]{0,2}\\s*:[*_]{0,2}\\s*$`,
  "iu"
);

/** When a mail was sent, on a line of its head: a whole date and a time and nothing else counted before them, as "Sent: 20 chairs by 24 December 2026, 10:00" is a customer's own. Within the line, or a text of empty lines takes seconds. */
export const sentLine =
  /^[^\S\n]*[*_]{0,2}(?:sent|verzonden|gesendet|enviado|envoyé|date|datum|fecha)[^\S\n]*:[^\d\n]*\d{1,2}(?:[./-]\d{1,2}[./-]|,[^\S\n]?|\.?[^\S\n](?:de[^\S\n])?\p{L}{3,10}\.?,?[^\S\n](?:de[^\S\n])?)20\d{2}[^\d\n]{1,12}\d{1,2}[:.]\d{2}(?::\d{2})?(?!\d)/gimu;

/** What mail programs call a mail over which they print its head. */
const olderMail =
  "(?:forwarded message|original message|begin forwarded message|doorgestuurd bericht|oorspronkelijk bericht|begin doorgestuurd bericht|weitergeleitete nachricht|ursprüngliche nachricht|anfang der weitergeleiteten nachricht|(?:début du )?message (?:transféré|réexpédié|transmis|d['’]origine)|mensaje (?:reenviado|original)|inicio del mensaje reenviado)";
/** The line a mail program puts between its writer's words and the head of an older mail: never a line of a person's own, such as "--- and this one ---". */
const programDivider = new RegExp(
  `^\\s*(?:-{2,}\\s*${olderMail}\\s*-{2,}|${olderMail}\\s*:)\\s*$`,
  "iu"
);
/** A line that only divides, or says that a mail is sent on, as Apple Mail does: what stands under it is an older message. */
const divider = new RegExp(
  `^\\s*(?:-{2,}[^-].*[^-]-{2,}|${olderMail}\\s*:|_{10,})\\s*$`,
  "iu"
);

/** Whom a message went to, on a line of a head. */
const recipientLine = new RegExp(
  `^\\s*[*_]{0,2}${toField}[*_]{0,2}\\s*:[*_]{0,2}`,
  "iu"
);
/** Whom a message went to, in a head or as Gmail shows an open one ("to me, bob@other.example"): not who wrote it. */
const recipientPrefix =
  /^\s*[*_]{0,2}(?:to|aan|an|para|à|b?cc|cc[io])[*_]{0,2}(?:\s*:|\s+)(?<rest>.*)$/iu;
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
const namesOnly = (text: string): boolean =>
  splitRecipients(text.trim()).every(isRecipientEntry);
const isRecipientLine = (line: string): boolean => {
  const rest = recipientPrefix.exec(line)?.groups?.rest;
  return (
    recipientLine.test(line) ||
    (rest !== undefined && line.includes("@") && namesOnly(rest))
  );
};

/** Whom a message is from, on a line of a head. */
const fromLine = /^\s*[*_]{0,2}(?:from|van|von|de)[*_]{0,2}\s*:[*_]{0,2}/iu;
/** Where its sender would have the answer go, on a line of a head. */
const replyToLine =
  /^\s*[*_]{0,2}(?:reply-to|antwoord aan|antwort an|r[eé]pondre [àa]|responder a)[*_]{0,2}\s*:[*_]{0,2}/iu;
const ccLine = new RegExp(
  `^\\s*[*_]{0,2}${copyField}[*_]{0,2}\\s*:[*_]{0,2}`,
  "iu"
);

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

/** "On Monday Jo <jo@example.com> wrote:", in the languages Grasp speaks: who wrote what stands under it. */
const wroteLine =
  /^(?=.*(?<!\p{L})(?:wrote|schreef|geschreven|schrieb|escribió|a écrit)(?!\p{L}))[^<>]*<(?<address>[^<>@\s]+@[^<>@\s]+)>[^<>]*:/iu;

/** A sender as Gmail shows an open message, copied with it: "Jo <jo@example.com>", and when, after it or under it, or whom it is to: "to me". */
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
    (clockTime.test(rest === "" ? (lines[at + 1] ?? "") : rest) ||
      lines
        .slice(at + 1, at + 6)
        .filter((each) => each.trim() !== "")
        .slice(0, 2)
        .some((under) =>
          namesOnly(recipientPrefix.exec(under)?.groups?.rest ?? "")
        ))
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
  /^(?:can|could|will|would|you|please|pls|plz|to|one|e?-?mail|message|for|me|kun|kan|wil|zou|je|jij|op|voor|mij|even|graag|een|mailtje|bericht|alsjeblieft|aub|kannst|könntest|du|bitte|auf|nachricht|puedes|podrías|a|por|favor|porfa|correo|mensaje|peux(?:-tu)?|pourrais(?:-tu)?|tu|à|stp|svp)$/u;
const onlyAsksAnswer = (line: string, pointed: boolean): boolean => {
  const words = line.toLowerCase().match(/[\p{L}-]+/gu) ?? [];
  return (
    /^[¿\p{L}\s,-]+[?.:!]?$/u.test(line) &&
    words.some((word) => asking.test(word)) &&
    (!pointed || words.some((word) => pointing.test(word))) &&
    words.every((word) =>
      [asking, pointing, askedWith].some((known) => known.test(word))
    )
  );
};

/** Most words a colleague says over a mail: more is a message by itself. */
const ownWordsMax = 25;

/** A sender as a mail on a screen begins, "Noa <noa@buyer.example>", over a line that says "to me". */
const shownSender = /^\s*[^<>@]{0,80}<[^<>\s]+@[^<>\s]+>(?:\s.*)?$/u;
const isShownSenderLine = (line: string): boolean =>
  !headLine.test(line) &&
  !recipientLine.test(line) &&
  !line.trimEnd().endsWith(":") &&
  shownSender.test(line);
const shownRecipient = /^\s*(?:to|aan|an|para|à)(?:\s*:|\s)\s*(?=\S)/iu;

/** Whether `lines` before `at` are empty or a Gmail subject+label prelude (never a mail body). */
const isGmailPrelude = (lines: readonly string[], at: number): boolean => {
  const above = lines
    .slice(0, at)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (above.length === 0) {
    return true;
  }
  return (
    above.length === 2 &&
    gmailLabel.test(above[1] ?? "") &&
    isGmailSubject(above[0] ?? "")
  );
};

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
  // Over a head it has to point at what is below, for the address hangs on it.
  if (onlyAsksAnswer(own, headed)) {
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
  // Under a line that asks for an answer to what follows, and says nothing else, all of the rest is the mail: also where that shows no beginning, as a message from a phone.
  const isAsked = gap === first + 1 && onlyAsksAnswer(lines[first] ?? "", true);
  const over =
    isAsked ||
    (shown &&
      gap !== -1 &&
      gap < start &&
      shownHeaderAt(lines.slice(gap + 1)) === start - (gap + 1));
  const at = over
    ? lines.findIndex((line, each) => each > gap && line.trim() !== "")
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
    (shown && !own.endsWith(":") && !onlyAsksAnswer(own, true))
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
  const under = line.endsWith(":") ? lines.slice(at + 1) : lines.slice(at + 2);
  return (
    match !== undefined &&
    addressesOf(match).length > 0 &&
    under.some((each) => each.trim() !== "")
  );
};

/** Where a mail clearly begins: a mail head block, or a quote introduction naming an address in angle brackets; -1 where none does. Of lines of a head in a row only the first is tried: thousands take seconds else. */
const mailAt = (lines: readonly string[]): number =>
  lines.findIndex(
    (line, at) =>
      (((headLine.test(line) &&
        (at === 0 || !headLine.test(lines[at - 1] ?? ""))) ||
        divider.test(line)) &&
        hasMailHead(lines, at)) ||
      isShown(lines, at) ||
      introducesMail(lines, at)
  );

/** Most lines a print of a mail has over its sender: whose mailbox, the subject. */
const overSenderMax = 3;

/**
 * The mail that a file holds as text, as a PDF of one: without what numbers
 * its pages, and, as Gmail prints one, with its subject and sender as the
 * head they are. Where more stands over the sender, or a sentence does, that
 * may be the newest message: all of it stays.
 */
export const mailOfFile = (text: string): string => {
  const lines = stripIgnorables(text, "emoji")
    .split(lineBreak)
    .filter((line) => !/^## Page \d+$/u.test(line));
  const at = lines.findIndex((_, each) => isShown(lines, each));
  const over = lines.slice(0, Math.max(at, 0)).filter((line) => line !== "");
  const isPrinted =
    over.length > 1 &&
    over.length <= overSenderMax &&
    !over.some(isQuoted) &&
    !over.slice(0, -1).some((line) => /[.,!?]\s*$/u.test(line));
  const sender = lines[at] ?? "";
  const nameEnd = sender.indexOf(">") + 1;
  return (
    isPrinted
      ? [
          `Subject: ${over.at(-1)}`,
          `From: ${sender.slice(0, nameEnd)}`,
          `Date:${sender.slice(nameEnd)}`,
          ...lines.slice(at + 1),
        ]
      : lines
  )
    .join("\n")
    .trim();
};

/** A message to read here: the blank lines its mail program doubled are one again. */
export const withoutGaps = (text: string): string =>
  text
    .replaceAll(/\r\n?/gu, "\n")
    .replaceAll(/\n(?:[^\S\n]*\n){2,}/gu, "\n\n")
    .trim();

/** `text` as its beginning is shown: of the head of a mail in it only whom it is from, so that what they wrote comes right after. */
export const withoutHead = (text: string): string => {
  const lines = stripIgnorables(text, "emoji").split(lineBreak);
  const at = mailAt(lines);
  const mail = at === -1 ? [] : lines.slice(at);
  const head = headIn(mail);
  const [top] = head;
  // Lines that say from nobody may be somebody's own: "Date: Friday", "To: Jo".
  return top === undefined || !head.some((line) => fromLine.test(line))
    ? text
    : withoutGaps(
        [
          ...lines.slice(0, at),
          ...head.filter((line) => fromLine.test(line)),
          ...mail.slice(mail.indexOf(top) + head.length),
        ].join("\n")
      );
};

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

/**
 * The mail under a few words that may be a colleague's ("New customer!!",
 * "Ada") or a customer's own over an older mail ("Yes please"): nobody can
 * tell, so nothing is taken from it: its sender is only offered
 * (`mayAnswer`).
 */
const underWordsIn = (text: string): string | undefined => {
  const lines = linesOf(pastedIn(text).mail);
  const first = lines.findIndex((line) => line.trim() !== "");
  const at = mailAt(lines);
  const over = lines.slice(first, Math.max(at, first)).join(" ").trim();
  return over === "" ||
    begins(lines, first) ||
    over.includes("@") ||
    over.split(/\s+/u).length > ownWordsMax ||
    // "Yes please" over "On Monday Jo wrote:" answers Jo's mail: only a line that asks for an answer, and says nothing else, doesn't.
    ((introduces(lines, at) || isShown(lines, at)) &&
      !onlyAsksAnswer(over, true))
    ? undefined
    : lines.slice(at).join("\n");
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

/**
 * The one address the head of `mail`, or the line it begins with, says it is
 * from: a name beside it may look like another. None where it would have its
 * answer go elsewhere: a web form's customer, or a thief.
 */
const senderIn = (mail: string): string | undefined => {
  const lines = mail.split(/\r?\n/u);
  const head = headIn(lines);
  const from = head.filter((line) => fromLine.test(line));
  const [line = openerIn(lines) ?? ""] = from;
  const inBrackets = /^(?:[^<>,"]|"[^"]*")*<(?<address>[^<>]*)>\s*$/u.exec(line)
    ?.groups?.address;
  const found = addressesOf(inBrackets ?? line);
  const isAnsweredThere = head
    .filter((each) => replyToLine.test(each))
    .every((each) => addressesOf(each).join(" ") === found[0]);
  return from.length <= 1 && found.length === 1 && isAnsweredThere
    ? found[0]
    : undefined;
};

/** Who the newest message is from and the one other address it asks for its answer at; none where there is no such choice. */
export const twoAddressesIn = (text: string): string[] => {
  const head = headIn(newestIn(text).split(/\r?\n/u));
  const asked = head.filter((line) => replyToLine.test(line));
  const from = senderIn(
    head.filter((line) => !asked.includes(line)).join("\n")
  );
  const all = new Set([from ?? "", ...addressesOf(asked.join(" "))]);
  return from !== undefined && all.size === 2 ? [...all] : [];
};

/** Somebody a head names: mail programs leave out the address, or the name. */
interface Who {
  name: string;
  address: string | undefined;
  /** Single-word screen recipient ("to Noa"): may match a full name's first word. */
  short?: boolean;
}

/** Longer is no name: what stands here is a stranger's, and each of it is looked at more than once. */
const nameMax = 200;

const whoIn = (named: string, short = false): Who => ({
  name: named
    .slice(0, nameMax)
    .replaceAll(/<.*>|\[.*\]|\S+@\S+|["'*_]/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .toLowerCase(),
  address: addressesOf(named)[0],
  ...(short ? { short: true } : {}),
});

/** One person: by address where both have one, else by name, "to Anke" being Anke Smit on a screen. */
const isSame = (one: Who, other: Who): boolean => {
  if (one.address !== undefined && other.address !== undefined) {
    return one.address === other.address;
  }
  if (one.name === "" || other.name === "") {
    return false;
  }
  if (one.name === other.name) {
    return true;
  }
  return (
    (one.short === true && other.name.split(" ")[0] === one.name) ||
    (other.short === true && one.name.split(" ")[0] === other.name)
  );
};

const has = (known: readonly Who[], who: Who): boolean =>
  known.some((each) => isSame(each, who));

/** What a head says of its mail. `at` is the line it begins on. */
interface Head {
  at: number;
  from: Who;
  replyTo: Who | undefined;
  to: Who[];
  cc: Who[];
  subject: string;
  screen?: boolean;
  quoted?: boolean;
}

const recipientsIn = (line: string, screen = false): Who[] => {
  if (screen) {
    return line
      .split(/[,;]/u)
      .map((part) => part.trim())
      .filter((part) => part !== "")
      .map((part) => whoIn(part, !part.includes("@") && !part.includes(" ")));
  }
  const bySemi = line.split(";");
  let parts = bySemi;
  if (bySemi.length === 1) {
    parts =
      addressesOf(line).length >= 2 || />,/u.test(line)
        ? line.split(",")
        : [line];
  }
  return parts
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((part) => whoIn(part));
};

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
  if (first === undefined || !isShownSenderLine(first.line)) {
    return undefined;
  }
  const stop = under.findIndex(
    ({ line }) =>
      isShownSenderLine(line) ||
      (headLine.test(line) && !shownRecipient.test(line))
  );
  const window = under.slice(0, stop === -1 ? 4 : Math.min(4, stop));
  const to = window.find(({ line }) => shownRecipient.test(line));
  if (to === undefined) {
    return undefined;
  }
  const senderEnd = first.line.indexOf(">");
  return {
    at: first.at,
    from: whoIn(first.line.slice(0, senderEnd + 1)),
    replyTo: undefined,
    to: recipientsIn(to.line.replace(shownRecipient, ""), true),
    cc: [],
    subject: "",
    screen: true,
  };
};

/** The lines of one head that `filled` begins with, joining label-only lines (`From:\nNoa <...>`) and folded continuations. */
const headBlockIn = (
  filled: readonly Filled[]
): { lines: string[]; consumed: number } => {
  const lines: string[] = [];
  let sawFrom = false;
  let each = 0;
  while (each < filled.length) {
    const line = filled[each]?.line ?? "";
    if (fromLine.test(line) && sawFrom) {
      break;
    }
    if (headLabelOnly.test(line)) {
      sawFrom ||= fromLine.test(line);
      const next = filled[each + 1]?.line;
      if (
        next !== undefined &&
        !headLine.test(next) &&
        !headLabelOnly.test(next) &&
        !divider.test(next)
      ) {
        lines.push(`${line.trimEnd()} ${next.trim()}`);
        each += 2;
        continue;
      }
      lines.push(line);
      each += 1;
      continue;
    }
    if (headLine.test(line)) {
      sawFrom ||= fromLine.test(line);
      lines.push(line);
      each += 1;
      continue;
    }
    if (each > 0 && /^[ \t]+\S/u.test(line)) {
      lines.push(line);
      each += 1;
      continue;
    }
    break;
  }
  return { lines, consumed: each };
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
  const replyLine = block.find((line) => replyToLine.test(line));
  const replyTo =
    replyLine === undefined
      ? undefined
      : whoIn(replyLine.replace(replyToLine, ""));
  const to: Who[] = [];
  const cc: Who[] = [];
  let section: "to" | "cc" | null = null;
  for (const line of block) {
    if (ccLine.test(line)) {
      section = "cc";
      cc.push(...recipientsIn(line.replace(ccLine, "")));
    } else if (recipientLine.test(line)) {
      section = "to";
      to.push(...recipientsIn(line.replace(recipientLine, "")));
    } else if (/^[ \t]+\S/u.test(line) && section !== null) {
      const target = section === "cc" ? cc : to;
      target.push(...recipientsIn(line));
    } else {
      section = null;
    }
  }
  return {
    at,
    from: whoIn(from.replace(fromLine, "")),
    replyTo:
      replyTo !== undefined &&
      (replyTo.address !== undefined || replyTo.name !== "")
        ? replyTo
        : undefined,
    to,
    cc,
    subject,
  };
};

/** Every mail head in `lines` that no quote mark stands before, including wrapped quote intros. */
const headsIn = (lines: readonly string[]): Head[] => {
  const filled = lines.flatMap((line, at) =>
    line.trim() === "" ? [] : [{ line, at }]
  );
  const heads: Head[] = [];
  let each = 0;
  while (each < filled.length) {
    const current = filled[each];
    if (current === undefined) {
      break;
    }
    const rest = filled.slice(each, each + headLinesMax);
    const screen = shownHeadIn(rest);
    if (screen !== undefined) {
      heads.push(screen);
      each += 1;
      continue;
    }
    const { lines: block, consumed } = headBlockIn(rest);
    const head = headOf(block, current.at);
    if (head !== undefined) {
      heads.push(head);
      each += Math.max(consumed, 1);
      continue;
    }
    if (introducesMail(lines, current.at)) {
      const line = lines[current.at]?.trim() ?? "";
      const next = lines[current.at + 1]?.trim() ?? "";
      const wrapped = !line.endsWith(":");
      const header = wrapped ? `${line} ${next}` : line;
      heads.push({
        at: current.at,
        from: whoIn(header),
        replyTo: undefined,
        to: [],
        cc: [],
        subject: "",
        quoted: true,
      });
      each += wrapped ? 2 : 1;
      continue;
    }
    each += Math.max(consumed, 1);
  }
  return heads;
};

/** Whether `text` clearly holds a mail. */
export const holdsMail = (text: string): boolean => {
  const lines = linesOf(text);
  return mailAt(lines) !== -1 || headsIn(lines).length > 0;
};

/** Whether the first mail has a head. On a screen its subject+label stands over that. */
const startsWithHead = (
  lines: readonly string[],
  [first]: readonly Head[]
): boolean =>
  first !== undefined &&
  first.quoted !== true &&
  (first.screen === true
    ? isGmailPrelude(lines, first.at)
    : lines.slice(0, first.at).every((line) => line.trim() === ""));

/** What a mail program puts before the subject of a mail it answers or sends on. */
const subjectMarks =
  /^(?:\s*(?:\[[^\]]*\]|(?:re|aw|antw|antwoord|betr|sv|fwd?|wg|tr|rv|doorst)(?:\[\d+\])?\s*:))+\s*/iu;
const marksOf = (subject: string): string =>
  subjectMarks.exec(subject)?.[0] ?? "";
const cleanMarksOf = (subject: string): string =>
  marksOf(subject).replaceAll(/\[[^\]]*\]/gu, "");
const answers = /\b(?:re|aw|antw|antwoord|betr|sv)\b/iu;
const sendsOn = /\b(?:fwd?|wg|tr|rv|doorst)\b/iu;

// A help desk puts its number somewhere in a subject: "Re: Chair [#4411]".
const aboutSubject = (subject: string): string =>
  subject
    .slice(marksOf(subject).length)
    .replaceAll(/\[[^[\]]*\]/gu, "")
    .trim()
    .toLowerCase();

/** Public webmail domains whose addresses are never inferred as a shared company domain. */
const publicDomains = new Set([
  "aol.com",
  "fastmail.com",
  "free.fr",
  "gmail.com",
  "gmx.de",
  "gmx.net",
  "googlemail.com",
  "hey.com",
  "hotmail.com",
  "hotmail.nl",
  "icloud.com",
  "kpnmail.nl",
  "laposte.net",
  "live.com",
  "live.nl",
  "mac.com",
  "mail.com",
  "me.com",
  "msn.com",
  "orange.fr",
  "outlook.com",
  "proton.me",
  "protonmail.com",
  "telefonica.net",
  "wanadoo.fr",
  "web.de",
  "xs4all.nl",
  "yahoo.com",
  "yandex.com",
  "ziggo.nl",
  "zoho.com",
]);

/** Local parts typically used by shared contact-form or automated senders. */
const automatedSender =
  /^(?:no-?reply|do-?not-?reply|forms?|contact|webform|submissions?|notifications?|mailer|info)@/iu;

/** Whether a forward divider or intro line stands between `fromAt` and `toAt`. */
const hasForwardMarker = (
  lines: readonly string[],
  fromAt: number,
  toAt: number
): boolean => lines.slice(fromAt + 1, toAt).some((line) => divider.test(line));

const participantsOf = ({ from, replyTo, to, cc }: Head): Who[] => [
  from,
  ...(replyTo ? [replyTo] : []),
  ...to,
  ...cc,
];

interface OwnReach {
  isInternalAddress: (address: string | undefined) => boolean;
  isOurs: (who: Who) => boolean;
}

const ownReachOf = (ours: readonly string[]): OwnReach => {
  const own = new Set(ours.map((each) => each.toLowerCase()));
  const ownDomains = new Set(
    [...own]
      .map((each) => each.split("@")[1] ?? "")
      .filter((domain) => domain !== "" && !publicDomains.has(domain))
  );
  const isInternalAddress = (address: string | undefined): boolean =>
    address !== undefined &&
    (own.has(address) || ownDomains.has(address.split("@")[1] ?? ""));
  const isOurs = ({ name, address }: Who): boolean =>
    address === undefined
      ? /^(?:me|mij|mich|mí|mi|moi)$/u.test(name)
      : isInternalAddress(address);
  return { isInternalAddress, isOurs };
};

const customersOf = (
  head: Head,
  isOurs: OwnReach["isOurs"],
  isReply: boolean
): Who[] => {
  const externalCc = head.cc.filter(
    (each) => each.address !== undefined && !isOurs(each)
  );
  if (head.replyTo !== undefined && !isOurs(head.replyTo)) {
    return [head.replyTo, ...externalCc];
  }
  if (isOurs(head.from)) {
    return [...head.to, ...head.cc].filter((each) => !isOurs(each));
  }
  return [head.from, ...(isReply ? externalCc : [])];
};

/** Whether unheaded body text above `first` looks like a separate customer's mail. */
const hasOtherAbove = (
  lines: readonly string[],
  first: Head,
  { isInternalAddress, isOurs }: OwnReach,
  isThreadMark: boolean
): boolean => {
  const aboveLines = lines
    .slice(0, first.at)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !programDivider.test(line));
  const aboveExternal = addressesOf(aboveLines.join("\n")).filter(
    (addr) => !isInternalAddress(addr)
  );
  const firstPeople = participantsOf(first);
  if (
    aboveExternal.some((addr) => !has(firstPeople, { name: "", address: addr }))
  ) {
    return true;
  }
  const looksLikeBody =
    aboveLines.length >= 2 || greeting.test(aboveLines[0] ?? "");
  return (
    looksLikeBody &&
    first.quoted !== true &&
    !isOurs(first.from) &&
    !isThreadMark
  );
};

interface ThreadCheck {
  lines: readonly string[];
  first: Head;
  isHeaded: boolean;
  isReply: boolean;
  isForward: boolean;
  isOurs: OwnReach["isOurs"];
}

const isDuplicateFormScreen = (
  first: Head,
  prev: Head,
  head: Head,
  isOurs: OwnReach["isOurs"]
): boolean =>
  head.screen === true &&
  prev.screen === true &&
  first.subject === "" &&
  head.subject === "" &&
  isSame(prev.from, head.from) &&
  head.from.address !== undefined &&
  automatedSender.test(head.from.address) &&
  head.to.every(isOurs);

const isForwardedChild = (head: Head, ctx: ThreadCheck): boolean =>
  ctx.isForward &&
  !sendsOn.test(cleanMarksOf(head.subject)) &&
  !ctx.isOurs(ctx.first.from) &&
  hasForwardMarker(ctx.lines, ctx.first.at, head.at) &&
  head.to.length > 0 &&
  !head.to.some(ctx.isOurs) &&
  !head.to.some((each) => has(ctx.first.to, each));

const matchesThread = (
  head: Head,
  customers: readonly Who[],
  { first, isHeaded, isOurs }: ThreadCheck
): boolean => {
  if (head.replyTo !== undefined && !has(customers, head.replyTo)) {
    return false;
  }
  const participants = participantsOf(head);
  if (isHeaded) {
    return (
      participants.some((each) => has(customers, each)) ||
      (head.quoted === true && isOurs(head.from))
    );
  }
  const all = participantsOf(first);
  const fromMatches = has(all, head.from) || isOurs(head.from);
  const toMatches =
    head.to.length === 0 ||
    head.to.some(
      (each) => has(all, each) || has(customers, each) || isOurs(each)
    );
  return (
    fromMatches &&
    toMatches &&
    (customers.length === 0 ||
      participants.some((each) => has(customers, each)))
  );
};

const isForeignQuoted = (
  head: Head,
  customers: readonly Who[],
  { first, isReply, isForward, isOurs }: ThreadCheck
): boolean =>
  head.quoted === true &&
  first.subject !== "" &&
  !(isReply || isForward) &&
  !isOurs(head.from) &&
  !has(customers, head.from);

const hasSubjectMismatch = (
  head: Head,
  { first, isReply, isForward }: ThreadCheck
): boolean =>
  first.subject !== "" &&
  head.subject !== "" &&
  (aboutSubject(head.subject) !== aboutSubject(first.subject) ||
    !(isReply || isForward));

const isSameThreadSubject = (head: Head, { first }: ThreadCheck): boolean =>
  first.subject !== "" && head.subject !== "";

const canAdoptQuoted = (
  first: Head,
  head: Head,
  customers: readonly Who[],
  isOurs: OwnReach["isOurs"]
): boolean =>
  first.quoted === true &&
  customers.length === 0 &&
  isOurs(first.from) &&
  isSame(first.from, head.from);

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
  const lines = linesOf(pastedIn(text).mail);
  const heads = headsIn(lines);
  const [first, ...rest] = heads;
  if (first === undefined) {
    return false;
  }
  const reach = ownReachOf(ours);
  const { isOurs } = reach;
  const isHeaded = startsWithHead(lines, heads);
  const cleanMarks = cleanMarksOf(first.subject);
  const isReply = answers.test(cleanMarks);
  const isForward = sendsOn.test(cleanMarks);
  if (!isHeaded && hasOtherAbove(lines, first, reach, isReply || isForward)) {
    return true;
  }
  let customers = customersOf(first, isOurs, isReply);
  const internalForward =
    isForward && isOurs(first.from) && customers.length === 0;
  let adoptedForward = false;
  const ctx: ThreadCheck = {
    lines,
    first,
    isHeaded,
    isReply,
    isForward,
    isOurs,
  };
  let prev = first;
  for (const head of rest) {
    if (hasSubjectMismatch(head, ctx)) {
      return true;
    }
    if (canAdoptQuoted(first, head, customers, isOurs)) {
      customers = customersOf(head, isOurs, false);
      prev = head;
      continue;
    }
    if (isSameThreadSubject(head, ctx)) {
      if (
        internalForward &&
        !adoptedForward &&
        !sendsOn.test(cleanMarksOf(head.subject))
      ) {
        customers = customersOf(head, isOurs, false);
        adoptedForward = true;
        prev = head;
        continue;
      }
      if (isForwardedChild(head, ctx)) {
        prev = head;
        continue;
      }
    }
    if (
      isForeignQuoted(head, customers, ctx) ||
      isDuplicateFormScreen(first, prev, head, isOurs) ||
      !matchesThread(head, customers, ctx)
    ) {
      return true;
    }
    prev = head;
  }
  return false;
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
 * Whom the reply may be for, and what it is then about, where words that may
 * be anyone's stand over a mail (`underWordsIn`): for the person to press,
 * both at once, so that no subject of one goes to another. Never chosen, and
 * never one of the company's own as `ours` shows them (`ownReachOf`): a
 * customer's "Yes please" may stand over what a colleague wrote before.
 */
export const mayAnswer = (
  text: string,
  ours: readonly string[]
): { to: string; subject: string } | undefined => {
  const under = underWordsIn(text);
  const to = under === undefined ? undefined : senderIn(newestIn(under));
  return under === undefined ||
    to === undefined ||
    ownReachOf(ours).isInternalAddress(to)
    ? undefined
    : { to, subject: subjectFrom(under) };
};

/**
 * Whether there is something to answer in `text`: two words at least, apart
 * from addresses, numbers and what a head calls its lines.
 */
export const hasWords = (text: string): boolean => {
  const words = newestIn(underWordsIn(text) ?? text)
    .split("\n")
    .map((line) =>
      headLine.test(line) ? line.slice(line.indexOf(":") + 1) : line
    )
    .join(" ")
    .split(/\s+/u)
    .filter((word) => !word.includes("@") && /\p{L}{2}/u.test(word));
  return words.length > 1;
};
