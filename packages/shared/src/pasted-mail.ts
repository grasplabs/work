import { recipientEmailSchema } from "./held-edits.ts";
import { stripIgnorables } from "./visible-text.ts";

// What a pasted message says of itself: who wrote it, where exactly one
// address stands in it, and what it is about, from its subject line or its
// first words. Only the newest message counts: the ones it answers, under
// it, were written by and to other people about other things. A start the
// person sees and can change. What a colleague says over a mail they paste
// ("Answer this one, keep it short:") is no part of it. Pure.

const subjectMax = 80;

/** A mail program's own line for the subject, in the languages Grasp speaks (plus Italian). */
const subjectLine =
  /^[^\S\r\n\u2028\u2029]*[*_]{0,2}(?:subject|betreff|onderwerp|asunto|objet|oggetto)[*_]{0,2}[^\S\r\n\u2028\u2029]*:[*_]{0,2}[^\S\r\n\u2028\u2029]*(?<about>\S.*)$/imu;

/** A line of a mail's head, as mail programs print it over a message. */
const headField =
  "(?:from|van|von|de|da|sent|verzonden(?: op)?|gesendet(?: am)?|enviado(?: el)?|envoy[ée](?: le)?|inviato(?: il)?|date|datum|fecha|to|aan|an|para|à|b?cc|cc[ino]|reply-to|antwoord aan|antwort an|r[eé]pondre [àa]|responder a|rispondi a|subject|betreff|onderwerp|asunto|objet|oggetto|importance|belangrijkheid|wichtigkeit|prioridad|priorit[éeäa]t?|sensitivity|attachments?|bijlagen?|anlagen?|pi[èe]ces jointes|datos adjuntos|allegati)";
const headLine = new RegExp(
  `^\\s*[*_]{0,2}${headField}[*_]{0,2}\\s*:[*_]{0,2}\\s*\\S`,
  "iu"
);
const headLabelOnly = new RegExp(
  `^\\s*[*_]{0,2}${headField}[*_]{0,2}\\s*:[*_]{0,2}\\s*$`,
  "iu"
);
/** Italian-only ambiguous headers (`A:`, `Data:`), recognized only inside an Italian header block. */
const italianAnchor =
  /^\s*[*_]{0,2}(?:da|inviato(?: il)?|oggetto|rispondi a|ccn|allegati)[*_]{0,2}\s*:[*_]{0,2}/iu;
const italianExtraLine = /^\s*[*_]{0,2}(?:a|data)[*_]{0,2}\s*:[*_]{0,2}\s*\S/iu;
const italianExtraLabelOnly =
  /^\s*[*_]{0,2}(?:a|data)[*_]{0,2}\s*:[*_]{0,2}\s*$/iu;
const italianRecipientLine = /^\s*[*_]{0,2}a[*_]{0,2}\s*:[*_]{0,2}/iu;
const isBlockHeaderLine = (line: string, italian: boolean): boolean =>
  headLine.test(line) || (italian && italianExtraLine.test(line));
const isBlockLabelOnly = (line: string, italian: boolean): boolean =>
  headLabelOnly.test(line) || (italian && italianExtraLabelOnly.test(line));

/** When a mail was sent, on a line of its head: a whole date and a time and nothing else counted before them, as "Sent: 20 chairs by 24 December 2026, 10:00" is a customer's own. Within the line, or a text of empty lines takes seconds. */
export const sentLine =
  /^[^\S\r\n\u2028\u2029]*[*_]{0,2}(?:sent|verzonden(?: op)?|gesendet(?: am)?|enviado(?: el)?|envoy[ée](?: le)?|inviato(?: il)?|date|datum|fecha)[^\S\r\n\u2028\u2029]*:[^\d\r\n\u2028\u2029]*\d{1,2}(?:[./-]\d{1,2}[./-]|,[^\S\r\n\u2028\u2029]?|\.?[^\S\r\n\u2028\u2029](?:de[^\S\r\n\u2028\u2029])?\p{L}{3,10}\.?,?[^\S\r\n\u2028\u2029](?:de[^\S\r\n\u2028\u2029])?)20\d{2}[^\d\r\n\u2028\u2029]{1,12}\d{1,2}[:.]\d{2}(?::\d{2})?(?!\d)/gimu;

/** A line that only divides: what stands under it is an older message. */
const divider = /^\s*(?:-{2,}[^-].*[^-]-{2,}|_{10,})\s*$/u;

/** A line that explicitly introduces a forwarded message (not a generic manual divider like "--- and this one ---"). */
const forwardIntro =
  /^\s*(?:begin (?:forwarded message|doorgestuurd bericht)|forwarded message|doorgestuurd bericht|weitergeleitete nachricht|mensaje reenviado|message transf[ée]r[ée]|original message|oorspronkelijk bericht)/iu;
const dashDivider = /^\s*-{2,}[^-]+-{2,}\s*$/u;
const forwardWord =
  /(?:forwarded|doorgestuurd|weitergeleitet|reenviado|transf[ée]r[ée]|original|oorspronkelijk)/iu;
const isForwardDivider = (line: string): boolean =>
  dashDivider.test(line) && forwardWord.test(line);

/** Strict standalone forward marker with no prose or addresses, safe to ignore directly above a forwarded head. */
const standaloneForwardMarker =
  /^\s*(?:-{2,}\s*)?(?:begin (?:forwarded message|doorgestuurd bericht)|forwarded message|doorgestuurd bericht|weitergeleitete nachricht|mensaje reenviado|message transf[ée]r[ée]|original message|oorspronkelijk bericht)(?:\s*-{2,}|:)?\s*$/iu;

/** Whom a message is from, when it was sent, or who it was sent to, on a line of a head. */
const fromLine = /^\s*[*_]{0,2}(?:from|van|von|de|da)[*_]{0,2}\s*:[*_]{0,2}/iu;
const sentHeaderLine =
  /^\s*[*_]{0,2}(?:sent|verzonden(?: op)?|gesendet(?: am)?|enviado(?: el)?|envoy[ée](?: le)?|inviato(?: il)?)[*_]{0,2}\s*:[*_]{0,2}/iu;
const subjectHeaderLine =
  /^\s*[*_]{0,2}(?:subject|betreff|onderwerp|asunto|objet|oggetto)[*_]{0,2}\s*:[*_]{0,2}/iu;
const replyToLine =
  /^\s*[*_]{0,2}(?:reply-to|antwoord aan|antwort an|r[eé]pondre [àa]|responder a|rispondi a)[*_]{0,2}\s*:[*_]{0,2}/iu;
const recipientLine =
  /^\s*[*_]{0,2}(?:to|aan|an|para|à|b?cc|cc[ino])[*_]{0,2}\s*:[*_]{0,2}/iu;
const ccLine = /^\s*[*_]{0,2}(?:b?cc|cc[ino])[*_]{0,2}\s*:[*_]{0,2}/iu;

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

/** First non-empty line strictly after `at`, without slicing `lines`. */
const firstNonEmptyAfter = (
  lines: readonly string[],
  at: number
): string | undefined => {
  for (let i = at + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line !== undefined && line.trim() !== "") {
      return line;
    }
  }
  return undefined;
};

/** Splits `text` on `sep` outside double quotes in linear time. */
const splitOutsideQuotes = (text: string, sep: string): string[] => {
  const parts: string[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      quoted = !quoted;
    } else if (ch === sep && !quoted) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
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
    const under = firstNonEmptyAfter(lines, at);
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

/** Whether `text` opens with a mail greeting ("Hi,", "Dear ...", "Beste ..."). */
export const opensWithGreeting = (text: string): boolean =>
  greeting.test(linesOf(text)[0] ?? "");

/** "On Monday Jo <jo@example.com> wrote:", in the languages Grasp speaks: who wrote what stands under it. */
const wroteLine =
  /^(?=.*(?<!\p{L})(?:wrote|schreef|schrieb|escribió|a écrit)(?!\p{L}))[^<>]*<(?<address>[^<>@\s]+@[^<>@\s]+)>[^<>]*:/iu;

/** A sender as Gmail shows an open message, copied with it: "Jo <jo@example.com>", and when, after it or under it. */
const shownLine = /^[^<>@:]+<(?<address>[^<>@\s]+@[^<>@\s]+)>(?<rest>[^<>]*)$/u;
const clockTime = /(?<![\d.,])(?:[01]?\d|2[0-3]):[0-5]\d(?![\d.,])/u;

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
  if (line.length > 120 || !/^[¿\p{L}\s,-]+[?.:!]?$/u.test(line)) {
    return false;
  }
  const words = line.toLowerCase().match(/[\p{L}-]+/gu) ?? [];
  return (
    words.some((word) => asking.test(word)) &&
    words.some((word) => pointing.test(word)) &&
    words.every((word) =>
      [asking, pointing, askedWith].some((known) => known.test(word))
    )
  );
};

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

/** A sender as a mail on a screen begins, "Noa <noa@buyer.example>", optionally followed by a timestamp (never arbitrary prose). */
const shownSender =
  /^\s*(?<name>[^<>@:!?;]{0,80})<[^<>@\s]+@[^<>@\s]+>(?<tail>.*)$/u;
const shownSenderTail =
  /^(?:(?:via|[üu]ber|par|a\s+trav[ée]s\s+de)\s+[^\s.]+\.\S+|unsubscribe|afmelden|abmelden|darse de baja|se d[ée]sabonner)(?:\s+(?:unsubscribe|afmelden|abmelden|darse de baja|se d[ée]sabonner))?$/iu;
const isShownSenderLine = (line: string): boolean => {
  if (
    headLine.test(line) ||
    recipientLine.test(line) ||
    line.trimEnd().endsWith(":")
  ) {
    return false;
  }
  const match = shownSender.exec(line);
  if (match?.groups === undefined) {
    return false;
  }
  const tail = (match.groups.tail ?? "").trim();
  if (tail !== "" && !/\d/u.test(tail) && !shownSenderTail.test(tail)) {
    return false;
  }
  const name = (match.groups.name ?? "").trim();
  return name === "" || name.split(" ").filter(Boolean).length <= 6;
};
const shownRecipient = /^\s*(?:to|aan|an|para|à)(?:\s*:|\s+)(?<rest>\S.*)$/iu;
const nameParticle = /^(?:van|de|den|der|von|la|el|du|des|da|dos|del|di)$/u;
const capWord = /^\p{Lu}[^\s.,;:!?()[\]<>@]*$/u;
const isShownRecipientToken = (token: string): boolean => {
  if (token === "") {
    return false;
  }
  if (
    /^[^@\s]+@[^@\s]+$/u.test(token) ||
    /^[^<>@:]+<[^<>@\s]+@[^<>@\s]+>$/u.test(token)
  ) {
    return true;
  }
  const words = token.split(" ").filter((word) => word !== "");
  if (words.length === 1) {
    return /^[^\s.,;:!?()[\]<>@]{1,30}$/u.test(words[0] ?? "");
  }
  return (
    words.length <= 4 &&
    capWord.test(words[0] ?? "") &&
    words.every((word) => capWord.test(word) || nameParticle.test(word))
  );
};
const isShownRecipientLine = (line: string): boolean => {
  const rest = shownRecipient.exec(line)?.groups?.rest?.trim();
  if (rest === undefined || /[.!?]$/u.test(rest)) {
    return false;
  }
  const parts = splitOutsideQuotes(rest, ",").flatMap((part) =>
    splitOutsideQuotes(part, ";")
  );
  return parts.length > 0 && parts.every(isShownRecipientToken);
};

/** Gmail folder/label chip shown directly below the subject line when copying an open message. */
const gmailLabel =
  /^(?:inbox|external|sent|important|drafts|spam|starred|all mail|postvak in|extern|verzonden|belangrijk|posteingang|gesendet|wichtig|recibidos|externo|enviados|importante|bo[îi]te de r[ée]ception|externe|messages envoy[ée]s)$/iu;

const isShownAt = (lines: readonly string[], at: number): boolean => {
  const line = lines[at] ?? "";
  if (!isShownSenderLine(line)) {
    return false;
  }
  let seen = 0;
  for (let i = at + 1; i < lines.length && seen < 4; i += 1) {
    const each = lines[i] ?? "";
    if (each.trim() === "") {
      continue;
    }
    if (isShownSenderLine(each) || headLine.test(each)) {
      return false;
    }
    if (isShownRecipientLine(each)) {
      return true;
    }
    seen += 1;
  }
  return false;
};

const isGmailSubjectLine = (subject: string): boolean =>
  !greeting.test(subject) &&
  !subject.includes("@") &&
  !/[.!?,;:]/u.test(subject) &&
  !ofTheirOwn.test(subject) &&
  !formalGerman.test(subject) &&
  !polite.test(subject) &&
  !headLine.test(subject) &&
  !divider.test(subject) &&
  !isQuoted(subject);

/** Whether `lines` before `at` are empty or a Gmail subject + 1–2 label chips prelude (never a mail body). */
const isGmailPrelude = (lines: readonly string[], at: number): boolean => {
  const above: string[] = [];
  for (let i = 0; i < at; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed !== "") {
      above.push(trimmed);
      if (above.length > 3) {
        return false;
      }
    }
  }
  if (above.length === 0) {
    return true;
  }
  return (
    (above.length === 2 || above.length === 3) &&
    above.slice(1).every((chip) => gmailLabel.test(chip)) &&
    isGmailSubjectLine(above[0] ?? "")
  );
};

const isRecipientHeaderToken = (token: string): boolean => {
  if (
    /^[^@\s]+@[^@\s]+$/u.test(token) ||
    /^[^<>@:]+<[^<>@\s]+@[^<>@\s]+>$/u.test(token) ||
    /^(?:me|mij|mich|mí|mi|moi)$/u.test(token)
  ) {
    return true;
  }
  const words = token.split(" ").filter((word) => word !== "");
  return (
    words.length > 0 &&
    words.length <= 5 &&
    capWord.test(words[0] ?? "") &&
    words.every((word) => capWord.test(word) || nameParticle.test(word))
  );
};
/** Whom a message went to, in a head (`To:`/`Cc:`) or Gmail's recipient line (`to me, bob@other.example`), excluding prose like `To clarify, ...`. */
const isRecipientHeader = (line: string): boolean => {
  if (recipientLine.test(line)) {
    return true;
  }
  const rest = shownRecipient.exec(line)?.groups?.rest?.trim();
  if (rest === undefined || !rest.includes("@") || /[.!?]$/u.test(rest)) {
    return false;
  }
  const parts = splitOutsideQuotes(rest, ",").flatMap((part) =>
    splitOutsideQuotes(part, ";")
  );
  return parts.length > 0 && parts.every(isRecipientHeaderToken);
};
const isShown = (lines: readonly string[], at: number): boolean => {
  const line = lines[at] ?? "";
  const rest =
    headLine.test(line) || isRecipientHeader(line)
      ? undefined
      : shownLine.exec(line)?.groups?.rest?.trim();
  return (
    rest !== undefined &&
    clockTime.test(rest === "" ? (lines[at + 1] ?? "") : rest)
  );
};
const isScreenOpener = (lines: readonly string[], at: number): boolean =>
  isShown(lines, at) || isShownAt(lines, at);

/** Whether `lines` opens with a Gmail sender or subject+label block above `isScreenOpener(lines, at)`; -1 where it doesn't. */
const shownHeaderAt = (lines: readonly string[]): number => {
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first === -1) {
    return -1;
  }
  if (isScreenOpener(lines, first)) {
    return first;
  }
  const subject = lines[first]?.trim() ?? "";
  const label = lines[first + 1]?.trim() ?? "";
  if (!gmailLabel.test(label) || !isGmailSubjectLine(subject)) {
    return -1;
  }
  const limit = Math.min(lines.length, first + 5);
  for (let at = first + 2; at < limit; at += 1) {
    if (isScreenOpener(lines, at)) {
      return at;
    }
    const line = (lines[at] ?? "").trim();
    if (line !== "" && !gmailLabel.test(line)) {
      return -1;
    }
  }
  return -1;
};

/** Whether an older message, or a mail pasted whole, begins at `lines[at]`. */
const begins = (lines: readonly string[], at: number): boolean => {
  const line = lines[at] ?? "";
  return (
    isQuoted(line) ||
    divider.test(line) ||
    introduces(lines, at) ||
    isScreenOpener(lines, at) ||
    headLine.test(line) ||
    headLabelOnly.test(line)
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
  let italian = false;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (isBlockLabelOnly(line, italian)) {
      italian ||= italianAnchor.test(line);
      const next = lines[i + 1];
      if (
        next !== undefined &&
        next.trim() !== "" &&
        !isBlockHeaderLine(next, italian) &&
        !isBlockLabelOnly(next, italian) &&
        !divider.test(next)
      ) {
        head.push(`${line.trimEnd()} ${next.trim()}`);
        i += 2;
      } else {
        head.push(line);
        i += 1;
      }
      continue;
    }
    if (isBlockHeaderLine(line, italian)) {
      italian ||= italianAnchor.test(line);
      head.push(line);
      i += 1;
      continue;
    }
    if (head.length > 0 && /^[ \t]+\S/u.test(line)) {
      head[head.length - 1] = `${head.at(-1) ?? ""} ${line.trim()}`;
      i += 1;
      continue;
    }
    break;
  }
  return { head, end: i };
};

/** The lines of the head `lines` begin with from `start`, under what divides it from what was written above. */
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

/** "Write the reply: until five.": whoever has a mail answered gives its answer, in whatever words come after. */
const givesAnswer =
  /^(?:write the (?:reply|answer)|schrijf het antwoord|schreibe? die antwort|escribe la respuesta|[eé]cri(?:s|vez) la r[eé]ponse)\s?:/iu;
/** Whether `line` can only be a colleague's over a mail, whoever its words speak of. */
const isDirection = (line: string): boolean =>
  onlyAsksAnswer(line) || givesAnswer.test(line);

/** Whether `own`, the one line above a mail, is a colleague's own short direction to answer or quote it. */
const isOwnNote = (own: string, headed: boolean): boolean => {
  if (isDirection(own)) {
    return true;
  }
  const words = own.split(/\s+/u).length;
  if (
    words > ownWordsMax ||
    own.includes("@") ||
    own.includes("?") ||
    greeting.test(own) ||
    isQuoted(own) ||
    headLine.test(own) ||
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
        isScreenOpener(lines, each) ||
        ((headLine.test(line) || headLabelOnly.test(line)) &&
          !(
            headLine.test(lines[each - 1] ?? "") ||
            headLabelOnly.test(lines[each - 1] ?? "")
          ) &&
          hasMailHead(lines, each)) ||
        (lines[each - 1]?.trim() === "" && greeting.test(line)))
  );
  const shown = isScreenOpener(lines, start);
  const gap = lines.findIndex(
    (line, each) => each > first && line.trim() === ""
  );
  const at =
    shown &&
    gap !== -1 &&
    gap < start &&
    isGmailPrelude(lines.slice(gap + 1), start - (gap + 1))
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
  if (more.length > 0 || (shown && !own.endsWith(":") && !isDirection(own))) {
    return whole;
  }
  return isOwnNote(own, shown || hasMailHead(lines, at))
    ? { own, mail: text.split(lineBreak).slice(at).join("\n") }
    : whole;
};

const angleAddress = /<(?<address>[^<>@\s]+@[^<>@\s]+)>/u;

/** Whether `lines[at]` introduces a quoted mail (`On Mon, Jo <jo@x> wrote:` or bare `On Mon, jo@x wrote:` over `>`). */
const introducesMail = (lines: readonly string[], at: number): boolean => {
  if (!introduces(lines, at)) {
    return false;
  }
  const line = lines[at]?.trim() ?? "";
  const next = lines[at + 1]?.trim() ?? "";
  const wrapped = !line.endsWith(":");
  const header = wrapped ? `${line} ${next}` : line;
  const under = firstNonEmptyAfter(lines, wrapped ? at + 1 : at);
  if (under === undefined) {
    return false;
  }
  const bracketed = angleAddress.exec(header)?.groups?.address;
  if (bracketed !== undefined && addressesOf(bracketed).length > 0) {
    return true;
  }
  return addressesOf(header).length === 1 && isQuoted(under);
};

/** Where a mail clearly begins: a mail head block, Gmail opener, or quote introduction naming an address; -1 where none does. */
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
    if (isScreenOpener(lines, at) || introducesMail(lines, at)) {
      return at;
    }
  }
  return -1;
};

/** Whether the person asked a question of their own over a mail, beside having it answered, and not merely to answer it: "Answer this, and what is our stock?" */
export const asksBeside = (text: string): boolean => {
  const lines = linesOf(text);
  return lines
    .slice(0, Math.max(mailAt(lines), 0))
    .flatMap((line) => line.split(/(?<=[.,;:!?])\s/u))
    .some(
      (said) =>
        /\S\s+\S+\s+\S+\?\s*$/u.test(said) &&
        !asksAnswer.test(said) &&
        !onlyAsksAnswer(said.trim())
    );
};

const startsOlderIn = (
  lines: readonly string[],
  at: number,
  ownShown: number,
  begun: boolean
): boolean => {
  const line = lines[at] ?? "";
  return (
    isQuoted(line) ||
    divider.test(line) ||
    introduces(lines, at) ||
    (isScreenOpener(lines, at) && at !== ownShown) ||
    (headLine.test(line) &&
      (headLine.test(lines[at + 1] ?? "") ||
        (begun && (fromLine.test(line) || line.includes("@")))))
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
  const topHead = ownShown === -1 ? headSpanIn(lines) : { head: [], end: 0 };
  const topHeadEnd = topHead.head.length > 0 ? topHead.end : 0;
  let begun = false;
  const end = lines.findIndex((line, at) => {
    if (at < topHeadEnd) {
      return false;
    }
    const older = startsOlderIn(lines, at, ownShown, begun);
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
    return splitOutsideQuotes(line, ",")
      .flatMap((part) => splitOutsideQuotes(part, ";"))
      .filter((part) => part !== "")
      .map((part) => whoIn(part, !part.includes("@") && !part.includes(" ")));
  }
  const bySemi = splitOutsideQuotes(line, ";");
  let parts = bySemi;
  if (bySemi.length === 1) {
    parts =
      addressesOf(line).length >= 2 || />,/u.test(line)
        ? splitOutsideQuotes(line, ",")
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
    ({ line }) => isShownSenderLine(line) || headLine.test(line)
  );
  const window = under.slice(0, stop === -1 ? 4 : Math.min(4, stop));
  const to = window.find(({ line }) => isShownRecipientLine(line));
  if (to === undefined) {
    return undefined;
  }
  const senderEnd = first.line.indexOf(">");
  const rest = shownRecipient.exec(to.line)?.groups?.rest ?? "";
  return {
    at: first.at,
    from: whoIn(first.line.slice(0, senderEnd + 1)),
    replyTo: undefined,
    to: recipientsIn(rest, true),
    cc: [],
    subject: "",
    screen: true,
  };
};

const isContiguousFold = (
  filled: readonly Filled[],
  each: number,
  lines: readonly string[]
): boolean => {
  const prev = filled[each - 1];
  const curr = filled[each];
  return (
    each > 0 &&
    lines.length > 0 &&
    prev !== undefined &&
    curr !== undefined &&
    curr.at === prev.at + 1 &&
    /^[ \t]+\S/u.test(curr.line)
  );
};

const isHeaderBoundary = (rawLines: readonly string[], at: number): boolean => {
  if (at <= 0) {
    return true;
  }
  const before = rawLines[at - 1] ?? "";
  return (
    before.trim() === "" ||
    divider.test(before) ||
    forwardIntro.test(before) ||
    isForwardDivider(before)
  );
};

const labelValueOf = (
  curr: Filled,
  next: Filled | undefined,
  italian: boolean
): string | undefined =>
  next !== undefined &&
  next.at === curr.at + 1 &&
  !isBlockHeaderLine(next.line, italian) &&
  !isBlockLabelOnly(next.line, italian) &&
  !divider.test(next.line)
    ? `${curr.line.trimEnd()} ${next.line.trim()}`
    : undefined;

const nextAfterHeader = (
  filled: readonly Filled[],
  at: number,
  isLabel: boolean,
  italian: boolean
): number => {
  const curr = filled[at];
  return curr !== undefined &&
    isLabel &&
    labelValueOf(curr, filled[at + 1], italian) !== undefined
    ? at + 2
    : at + 1;
};

/** Whether a contiguous header block starting at `fromIdx` repeats any field already seen in `before`. */
const repeatsHeaderAfter = (
  filled: readonly Filled[],
  fromIdx: number,
  before: readonly string[],
  italian: boolean
): boolean => {
  const hadSubject = before.some((line) => subjectHeaderLine.test(line));
  const hadReplyTo = before.some((line) => replyToLine.test(line));
  if (!(hadSubject || hadReplyTo)) {
    return false;
  }
  const fromLineText = filled[fromIdx]?.line ?? "";
  let isItalian = italian || italianAnchor.test(fromLineText);
  let i = nextAfterHeader(
    filled,
    fromIdx,
    isBlockLabelOnly(fromLineText, isItalian),
    isItalian
  );
  while (i < filled.length) {
    const prev = filled[i - 1];
    const curr = filled[i];
    if (
      curr === undefined ||
      (prev !== undefined && curr.at > prev.at + 1) ||
      fromLine.test(curr.line)
    ) {
      break;
    }
    const isLabel = isBlockLabelOnly(curr.line, isItalian);
    if (!(isBlockHeaderLine(curr.line, isItalian) || isLabel)) {
      if (!/^[ \t]+\S/u.test(curr.line)) {
        break;
      }
      i += 1;
      continue;
    }
    isItalian ||= italianAnchor.test(curr.line);
    if (
      (hadSubject && subjectHeaderLine.test(curr.line)) ||
      (hadReplyTo && replyToLine.test(curr.line))
    ) {
      return true;
    }
    i = nextAfterHeader(filled, i, isLabel, isItalian);
  }
  return false;
};

const startsFreshHead = (
  filled: readonly Filled[],
  each: number,
  lines: readonly string[],
  sawFrom: boolean,
  atBoundary: boolean,
  italian: boolean
): boolean =>
  each > 0 &&
  fromLine.test(filled[each]?.line ?? "") &&
  (sawFrom ||
    !atBoundary ||
    lines.some(
      (seen) =>
        recipientLine.test(seen) || (italian && italianRecipientLine.test(seen))
    ) ||
    repeatsHeaderAfter(filled, each, lines, italian));

/** The lines of one head that `filled` begins with, joining label-only lines (`From:\nNoa <...>`) and unfolding folded continuations. */
const headBlockIn = (
  filled: readonly Filled[],
  rawLines: readonly string[]
): { lines: string[]; consumed: number } => {
  const lines: string[] = [];
  const atBoundary =
    filled[0] !== undefined && isHeaderBoundary(rawLines, filled[0].at);
  let sawFrom = false;
  let italian = false;
  let each = 0;
  while (each < filled.length) {
    const curr = filled[each];
    const prev = filled[each - 1];
    if (
      curr === undefined ||
      (prev !== undefined && curr.at > prev.at + 1) ||
      startsFreshHead(filled, each, lines, sawFrom, atBoundary, italian)
    ) {
      break;
    }
    const { line } = curr;
    if (isBlockLabelOnly(line, italian)) {
      sawFrom ||= fromLine.test(line);
      italian ||= italianAnchor.test(line);
      const joined = labelValueOf(curr, filled[each + 1], italian);
      lines.push(joined ?? line);
      each += joined === undefined ? 1 : 2;
      continue;
    }
    if (isBlockHeaderLine(line, italian)) {
      sawFrom ||= fromLine.test(line);
      italian ||= italianAnchor.test(line);
      lines.push(line);
      each += 1;
      continue;
    }
    if (isContiguousFold(filled, each, lines)) {
      lines[lines.length - 1] = `${lines.at(-1) ?? ""} ${line.trim()}`;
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
  // "Van: Amsterdam", "Aan: Utrecht", "Datum: 3 januari" is a customer's order for a courier, not a mail with Sent:/Subject:/@.
  if (
    from === undefined ||
    (subject === "" &&
      addressesOf(from).length === 0 &&
      !block.some((line) => sentHeaderLine.test(line)))
  ) {
    return undefined;
  }
  const italian = block.some((line) => italianAnchor.test(line));
  const replyLine = block.find((line) => replyToLine.test(line));
  const replyTo =
    replyLine === undefined
      ? undefined
      : whoIn(replyLine.replace(replyToLine, ""));
  const to: Who[] = [];
  const cc: Who[] = [];
  for (const line of block) {
    if (ccLine.test(line)) {
      cc.push(...recipientsIn(line.replace(ccLine, "")));
    } else if (recipientLine.test(line)) {
      to.push(...recipientsIn(line.replace(recipientLine, "")));
    } else if (italian && italianRecipientLine.test(line)) {
      to.push(...recipientsIn(line.replace(italianRecipientLine, "")));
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
    if (isShown(lines, current.at)) {
      const senderEnd = current.line.indexOf(">");
      heads.push({
        at: current.at,
        from: whoIn(current.line.slice(0, senderEnd + 1)),
        replyTo: undefined,
        to: [],
        cc: [],
        subject: "",
        screen: true,
      });
      each += 1;
      continue;
    }
    const { lines: block, consumed } = headBlockIn(rest, lines);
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

/** Whether `text` clearly holds a mail: a mail head block, Gmail screen header, or quote introduction naming an address in angle brackets. */
export const holdsMail = (text: string): boolean => {
  const lines = linesOf(text);
  if (
    lines.some(
      (line, at) =>
        (headLine.test(line) &&
          (at === 0 || !headLine.test(lines[at - 1] ?? "")) &&
          hasMailHead(lines, at)) ||
        introducesMail(lines, at)
    )
  ) {
    return true;
  }
  return headsIn(lines).length > 0;
};

/**
 * What of `text` somebody surely says themselves, for what is kept by their
 * word. Stricter than `pastedIn`, as asking them again costs a line: over
 * anything that looks like a mail only what is clearly theirs, and of
 * "Answer this, 10% off:" or "Make a quote for this:" with something under
 * it, only that line up to its colon. A line that only asks for an answer
 * says nothing to keep.
 */
export const ownIn = (text: string): string => {
  const { own } = pastedIn(text);
  const lines = linesOf(text).filter((line) => line.trim() !== "");
  if (
    own === "" &&
    (holdsMail(text) ||
      lines.some(
        (line, at) =>
          begins(lines, at) || (greeting.test(line) && lines.length > at + 1)
      ))
  ) {
    return "";
  }
  const [line = "", ...under] = lines.map((each) => each.trim());
  const asks = line.replace(/:.*$/u, ":");
  const isOver =
    under.length > 0 &&
    // Without its colon it may be about the Soul's own quote.
    (asksAnswer.test(line) || (asks.endsWith(":") && asksQuote.test(asks)));
  const said = own !== "" || isOver ? asks : text;
  return onlyAsksAnswer(said) ? "" : said;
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

const subjectRenamed =
  /^\(\s*(?:was|war|era|[ée]tait|anciennement)\s*:\s*(?<was>[^()\s][^()]*)\)\s*$/iu;

/** The prior subject named in `"New subject (was: Old subject)"`, if present and non-empty. */
const previousSubjectOf = (subject: string): string | undefined => {
  if (!subject.trimEnd().endsWith(")")) {
    return undefined;
  }
  const open = subject.lastIndexOf("(");
  if (open === -1) {
    return undefined;
  }
  const was = subjectRenamed.exec(subject.slice(open))?.groups?.was;
  if (was === undefined) {
    return undefined;
  }
  const normalized = aboutSubject(was);
  return normalized === "" ? undefined : normalized;
};

/** Public webmail domains whose addresses are never inferred as a shared company domain. */
const publicDomains = new Set([
  "aol.com",
  "fastmail.com",
  "free.fr",
  "gmail.com",
  "gmx.at",
  "gmx.ch",
  "gmx.de",
  "gmx.net",
  "googlemail.com",
  "hey.com",
  "hotmail.co.uk",
  "hotmail.com",
  "hotmail.de",
  "hotmail.es",
  "hotmail.fr",
  "hotmail.nl",
  "icloud.com",
  "kpnmail.nl",
  "laposte.net",
  "live.co.uk",
  "live.com",
  "live.de",
  "live.fr",
  "live.nl",
  "mac.com",
  "mail.com",
  "me.com",
  "msn.com",
  "orange.fr",
  "outlook.com",
  "outlook.de",
  "outlook.es",
  "outlook.fr",
  "outlook.nl",
  "pm.me",
  "proton.me",
  "protonmail.com",
  "sfr.fr",
  "t-online.de",
  "telefonica.net",
  "wanadoo.fr",
  "web.de",
  "xs4all.nl",
  "yahoo.co.uk",
  "yahoo.com",
  "yahoo.de",
  "yahoo.es",
  "yahoo.fr",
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
): boolean => {
  for (let i = fromAt + 1; i < toAt; i += 1) {
    const line = lines[i] ?? "";
    if (forwardIntro.test(line) || isForwardDivider(line)) {
      return true;
    }
  }
  return false;
};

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

/** Returns the line index before a trailing contiguous Gmail subject + 1–2 label chips prelude (`\n\nChair\nInbox`). */
const beforeTrailingGmailPrelude = (
  lines: readonly string[],
  end: number
): number => {
  let cursor = end - 1;
  while (cursor >= 0 && (lines[cursor] ?? "").trim() === "") {
    cursor -= 1;
  }
  let chips = 0;
  while (
    chips < 2 &&
    cursor >= 1 &&
    gmailLabel.test((lines[cursor] ?? "").trim())
  ) {
    chips += 1;
    cursor -= 1;
  }
  if (chips === 0 || cursor < 0) {
    return end;
  }
  const subject = (lines[cursor] ?? "").trim();
  const prev = (lines[cursor - 1] ?? "").trim();
  const separated = cursor === 0 || prev === "" || isOwnNote(prev, true);
  return separated && subject !== "" && isGmailSubjectLine(subject)
    ? cursor
    : end;
};

/** A single short colleague request with an informal greeting and no customer facts ("Hey Ada, can you answer this one?"). */
const pureGreetingAsk =
  /^\s*(?:hi|hello|hey|hallo|hoi|dag|salut|bonjour|hola)(?:\s+\p{L}[\p{L}'-]{0,30}){0,2}\s*[,:!]\s*(?:(?:can|could|would|will)\s+you\s+|(?:kun|kan|wil)\s+je\s+|kannst\s+du\s+|puedes\s+|peux-tu\s+)?(?:(?:answer|reply to|respond to|write back to|beantwoord(?:en)?|reageer\s+op|(?:be)?antworte(?:n)?|(?:responde|contesta)(?:r)?(?:\s+a)?|r[eé]pond(?:s|re)(?:\s+[àa])?)\s+(?:this(?:\s+(?:one|mail|e-?mail))?|it|that(?:\s+(?:one|mail|e-?mail))?|below|(?:deze|dit|die|het)(?:\s+(?:mail|e-?mail|bericht))?|(?:das|dies(?:e[snmr]?)?|es)(?:\s+(?:mail|e-?mail|nachricht))?|(?:est[aeo]|eso)(?:\s+(?:mail|e-?mail|correo))?|(?:ce(?:ci|tte|t|la)?|ça)(?:\s+(?:mail|e-?mail|message))?)|(?:deze|dit|die|het)\s+beantwoorden|(?:das|dies(?:e[snmr]?)?|es)\s+beantworten)(?:\s+(?:please|graag|bitte|por\s+favor|s'il\s+te\s+pla[îi]t))?\s*[?.!:]*\s*$/iu;

const isPureGreetingAsk = (line: string): boolean =>
  line.length <= 120 &&
  !line.includes("@") &&
  !/\d/u.test(line) &&
  !ofTheirOwn.test(line) &&
  !formalGerman.test(line) &&
  pureGreetingAsk.test(line);

/** Strips a single standalone forward marker (`---------- Forwarded message ---------`, `Begin forwarded message:`) directly above `end`. */
const beforeTrailingForwardMarker = (
  lines: readonly string[],
  end: number
): number => {
  let cursor = end - 1;
  while (cursor >= 0 && (lines[cursor] ?? "").trim() === "") {
    cursor -= 1;
  }
  const line = lines[cursor] ?? "";
  return cursor >= 0 && standaloneForwardMarker.test(line) ? cursor : end;
};

const aboveEndOf = (lines: readonly string[], first: Head): number =>
  first.screen === true
    ? beforeTrailingGmailPrelude(lines, first.at)
    : beforeTrailingForwardMarker(lines, first.at);

/** Whether unheaded body text above `first` looks like a separate customer's mail. */
const hasOtherAbove = (
  lines: readonly string[],
  first: Head,
  { isInternalAddress, isOurs }: OwnReach
): boolean => {
  const stop = aboveEndOf(lines, first);
  const aboveLines: string[] = [];
  for (let i = 0; i < stop; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed !== "") {
      aboveLines.push(trimmed);
    }
  }
  if (aboveLines.length === 0) {
    return false;
  }
  const aboveExternal = addressesOf(aboveLines.join("\n")).filter(
    (addr) => !isInternalAddress(addr)
  );
  const firstPeople = participantsOf(first);
  const ourQuotedOnly = first.quoted === true && firstPeople.every(isOurs);
  if (
    ourQuotedOnly
      ? aboveExternal.length > 1
      : aboveExternal.some(
          (addr) => !has(firstPeople, { name: "", address: addr })
        )
  ) {
    return true;
  }
  if (
    (aboveLines.length <= 2 &&
      aboveLines.every((line) => isOwnNote(line, true))) ||
    (aboveLines.length === 1 && isPureGreetingAsk(aboveLines[0] ?? ""))
  ) {
    return false;
  }
  const looksLikeBody =
    aboveLines.length >= 2 || greeting.test(aboveLines[0] ?? "");
  return looksLikeBody && !isOurs(first.from);
};

interface ThreadCheck {
  lines: readonly string[];
  first: Head;
  isHeaded: boolean;
  isReply: boolean;
  isForward: boolean;
  isOurs: OwnReach["isOurs"];
}

const isDuplicateAutomated = (first: Head, prev: Head, head: Head): boolean =>
  first.subject === "" &&
  head.subject === "" &&
  isSame(prev.from, head.from) &&
  head.from.address !== undefined &&
  automatedSender.test(head.from.address);

const isForwardedChild = (prev: Head, head: Head, ctx: ThreadCheck): boolean =>
  ctx.isForward &&
  !sendsOn.test(cleanMarksOf(head.subject)) &&
  !ctx.isOurs(ctx.first.from) &&
  hasForwardMarker(ctx.lines, prev.at, head.at) &&
  head.to.some((each) => each.address !== undefined) &&
  !head.to.some(ctx.isOurs) &&
  !head.to.some((each) => has(ctx.first.to, each));

const matchesSharedMailbox = (
  first: Head,
  head: Head,
  isOurs: OwnReach["isOurs"]
): boolean => {
  const firstRecipients = [...first.to, ...first.cc];
  if (
    isOurs(first.from) ||
    firstRecipients.length === 0 ||
    first.to.some(isOurs)
  ) {
    return true;
  }
  const headRecipients = [...head.to, ...head.cc];
  if (
    headRecipients.some((each) => isSame(each, first.from)) &&
    !isOurs(head.from) &&
    !has(participantsOf(first), head.from)
  ) {
    return false;
  }
  return !(
    isSame(head.from, first.from) &&
    headRecipients.length > 0 &&
    !headRecipients.some((each) => isOurs(each) || has(firstRecipients, each))
  );
};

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
    // Unrecognized sender where neither side is recognized as internal (e.g. name-only "Verkoop",
    // helpdesk "support@acme.zendesk.com", secondary company domain, or shared public-webmail inbox):
    // a later mail to/cc that sender must come from a known participant (or us), and one from that
    // sender must still go to a known recipient (or us), never to a second customer.
    if (!matchesSharedMailbox(first, head, isOurs)) {
      return false;
    }
    return (
      participants.some((each) => has(customers, each)) ||
      (head.quoted === true && isOurs(head.from))
    );
  }
  const all = participantsOf(first);
  const headRecipients = [...head.to, ...head.cc];
  const fromMatches = has(all, head.from) || isOurs(head.from);
  const toMatches =
    headRecipients.length === 0 ||
    headRecipients.some(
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
): boolean => {
  if (first.subject === "" || head.subject === "") {
    return false;
  }
  const headAbout = aboutSubject(head.subject);
  if (previousSubjectOf(first.subject) === headAbout) {
    return false;
  }
  return headAbout !== aboutSubject(first.subject) || !(isReply || isForward);
};

/** Whether a headless paste contains two greeting-separated sections naming different external addresses. */
const hasTwoHeadlessMails = (
  lines: readonly string[],
  isInternalAddress: OwnReach["isInternalAddress"]
): boolean => {
  const before = new Set<string>();
  let afterGreeting = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (
      i > 0 &&
      before.size > 0 &&
      (lines[i - 1] ?? "").trim() === "" &&
      greeting.test(line)
    ) {
      afterGreeting = true;
    }
    for (const addr of addressesOf(line)) {
      if (isInternalAddress(addr)) {
        continue;
      }
      if (afterGreeting && !before.has(addr)) {
        return true;
      }
      before.add(addr);
    }
  }
  return false;
};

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

const initialCustomersOf = (
  lines: readonly string[],
  first: Head,
  isHeaded: boolean,
  isReply: boolean,
  { isInternalAddress, isOurs }: OwnReach
): Who[] => {
  const customers = customersOf(first, isOurs, isReply);
  if (
    isHeaded ||
    first.quoted !== true ||
    customers.length > 0 ||
    !isOurs(first.from)
  ) {
    return customers;
  }
  const aboveExternal = addressesOf(
    lines.slice(0, aboveEndOf(lines, first)).join("\n")
  ).filter((addr) => !isInternalAddress(addr));
  return aboveExternal.length === 1 && aboveExternal[0] !== undefined
    ? [{ name: "", address: aboveExternal[0] }]
    : customers;
};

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
  const reach = ownReachOf(ours);
  const { isInternalAddress, isOurs } = reach;
  const heads = headsIn(lines);
  const [first, ...rest] = heads;
  if (first === undefined) {
    return hasTwoHeadlessMails(lines, isInternalAddress);
  }
  const isHeaded = startsWithHead(lines, heads);
  const cleanMarks = cleanMarksOf(first.subject);
  const isReply = answers.test(cleanMarks);
  const isForward = sendsOn.test(cleanMarks);
  if (!isHeaded && hasOtherAbove(lines, first, reach)) {
    return true;
  }
  let customers = initialCustomersOf(lines, first, isHeaded, isReply, reach);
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
    if (isSameThreadSubject(head, ctx) && !adoptedForward) {
      if (internalForward && !sendsOn.test(cleanMarksOf(head.subject))) {
        customers = customersOf(head, isOurs, false);
        adoptedForward = true;
        prev = head;
        continue;
      }
      if (isForwardedChild(prev, head, ctx)) {
        customers = [
          ...customers,
          ...participantsOf(head).filter((each) => !isOurs(each)),
        ];
        adoptedForward = true;
        prev = head;
        continue;
      }
    }
    if (
      isForeignQuoted(head, customers, ctx) ||
      isDuplicateAutomated(first, prev, head) ||
      !matchesThread(head, customers, ctx)
    ) {
      return true;
    }
    prev = head;
  }
  return false;
};

/** Whether a follow-up `note` attached to `mail` (e.g. via `earlier: true`) actually looks like a separate customer's mail. */
export const hasOtherInNote = (
  mail: string,
  note: string,
  ours: readonly string[] = [],
  followUp?: string
): boolean => {
  if (note.trim() === "") {
    return false;
  }
  if (holdsMail(note) || holdsOtherMail(`${mail}\n\n${note}`, ours)) {
    return true;
  }
  const { isInternalAddress } = ownReachOf(ours);
  const known = new Set(addressesOf(mail));
  if (
    addressesOf(note).some(
      (addr) => !isInternalAddress(addr) && !known.has(addr)
    )
  ) {
    return true;
  }
  if (followUp !== undefined && followUp.trim() !== "") {
    const lines = linesOf(followUp);
    const hasBlankBreak = /\n[^\S\n]*\n/u.test(lines.join("\n").trim());
    if (lines.some((line) => greeting.test(line)) || hasBlankBreak) {
      return true;
    }
  }
  return false;
};

/** `lines` without `To:`/`Cc:`/`Bcc:` header lines and their folded continuations. */
const withoutRecipientHeaders = (lines: readonly string[]): string => {
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (isRecipientHeader(line)) {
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

/** A message with a sender must identify the target unambiguously.
 * Without a sender, naming a third party does not prove they wrote it. */
export const onlyNames = (text: string, address: string): boolean => {
  const target = address.trim().toLowerCase();
  const newest = newestIn(text);
  const sender = senderIn(newest);
  if (sender !== undefined) {
    return sender !== target;
  }
  return (
    headIn(newest.split(/\r?\n/u)).some((line) => fromLine.test(line)) ||
    addressesOf(text).includes(target)
  );
};

/** A sent message can still quote somebody else after its thread was cut. */
export const quotesAnother = (text: string, own: ReadonlySet<string>) =>
  holdsMail(text) || addressesOf(text).some((each) => !own.has(each));

/** `words` as one short line. */
const shortened = (words: string): string => {
  const line = words.replaceAll(/\s+/gu, " ").trim();
  if (line.length <= subjectMax) {
    return line;
  }
  const cut = line.slice(0, subjectMax);
  const end = cut.lastIndexOf(" ");
  return `${(end > 20 ? cut.slice(0, end) : cut).trimEnd()}…`;
};

/** What the newest message is about, in one short line. */
export const subjectFrom = (text: string): string => {
  const newest = newestIn(text);
  const named = subjectLine.exec(newest)?.groups?.about;
  const lines = newest.split("\n").map((line) => line.replace(/^[>\s]+/u, ""));
  // Who wrote it, when, and to whom, as Gmail shows it, is not what it is about.
  const opened = lines.findIndex((_, at) => isScreenOpener(lines, at));
  const under = lines.findIndex((line, at) => at > opened && line === "");
  const { head, end } = headSpanIn(lines);
  const headEnd = isRealMailHead(head) ? end : 0;
  const said = lines.filter(
    (line, at) =>
      line !== "" &&
      at >= headEnd &&
      !introduces(lines, at) &&
      (opened === -1 || at < opened || at > under)
  );
  return shortened(
    named ??
      said.find((line) => !greeting.test(line) || !/,\s*$/u.test(line)) ??
      said[0] ??
      ""
  );
};

/**
 * The subject the newest mail in `text` names where its program puts it, in
 * the head it begins with or over who wrote it on a screen, for its reply to
 * go out under. Null for any other: a line further down, or the first words,
 * may be what a colleague said of it, which is not its writer's to read.
 */
export const mailSubjectIn = (text: string): string | null => {
  const lines = linesOf(newestIn(text));
  const first = lines.findIndex((line) => line.trim() !== "");
  if (shownHeaderAt(lines) > first) {
    return shortened(lines[first] ?? "");
  }
  const head = headIn(lines);
  const line = isRealMailHead(head)
    ? head.find((each) => subjectLine.test(each))
    : undefined;
  const about = subjectLine.exec(line ?? "")?.groups?.about;
  return about === undefined ? null : shortened(about);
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
