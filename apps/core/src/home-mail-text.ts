// What a mail says, before any model reads it (home-brief.ts): its own
// words without the conversation quoted below them, and whether it can
// need nobody at all, which costs no model call. Pure, and linear in the
// text's length, as its sender writes it.

/** Most characters of a mail's own text the triage reads. */
export const triageTextMax = 1200;

/** Most characters of a mail's own text the draft of its card reads. */
export const draftTextMax = 2000;

/** Most characters of each other mail one card answers that its draft reads. */
export const relatedTextMax = 600;

/** A line as mail programs wrote it, without the marks a conversion to Markdown put around it. */
const bare = (line: string): string => line.replaceAll(/[*_\\]+/gu, "").trim();

/** How mail programs open the message they quote, in the languages Grasp speaks. */
const quoteOpeners: readonly RegExp[] = [
  /^On\b.{0,300}\bwrote:$/iu,
  /^Op\b.{0,300}\bschreef\b.{0,200}:$/iu,
  /^Am\b.{0,300}\bschrieb\b.{0,200}:$/iu,
  /^El\b.{0,300}\bescribió:$/iu,
  /^Le\b.{0,300}\ba écrit\s?:$/iu,
  /^-{2,}\s?(?:Original Message|Oorspronkelijk bericht|Ursprüngliche Nachricht|Mensaje original|Message d'origine)\s?-{2,}$/iu,
];

/** Outlook's header above a quoted message: who it was from, then when it was sent. */
const outlookFrom = /^(?:From|Van|Von|De)\s?:\s?\S/iu;
const outlookSent =
  /^(?:Sent|Date|Verzonden|Datum|Gesendet|Enviado|Fecha|Envoyé)\s?:\s?\S/iu;

/** Whether the line at `at` opens a quoted message; a long opener may wrap once. */
const opensQuote = (lines: readonly string[], at: number): boolean => {
  const line = bare(lines[at] ?? "").slice(0, 600);
  const next = bare(lines[at + 1] ?? "").slice(0, 600);
  if (
    quoteOpeners.some(
      (opener) => opener.test(line) || opener.test(`${line} ${next}`)
    )
  ) {
    return true;
  }
  return (
    outlookFrom.test(line) &&
    [next, bare(lines[at + 2] ?? "").slice(0, 600)].some((each) =>
      outlookSent.test(each)
    )
  );
};

const unquoted = (lines: readonly string[]): string =>
  lines
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();

/**
 * A mail's own words: what stands above the first message it quotes, with
 * no quoted line. One that answers below its quote keeps what it wrote
 * there, and one that only passes a message on keeps that message.
 */
export const ownWordsOf = (body: string): string => {
  const lines = body.split(/\r?\n/u);
  const quote = lines.findIndex((_, at) => opensQuote(lines, at));
  if (quote === -1) {
    return unquoted(lines) || body.trim();
  }
  return (
    unquoted(lines.slice(0, quote)) ||
    (lines.slice(quote).some((line) => line.trimStart().startsWith(">"))
      ? unquoted(lines.slice(quote + 1))
      : "") ||
    body.trim()
  );
};

// A choice or an offer to send a document can be addressed to the
// recipient. Look for drafting instructions or a choice paired with an
// offer to write the answer. Explicit offers to compose a reply can go
// on to describe it. Bare verbs and "I can" need a clearer ending.
const assistantPhrases = [
  /\b(?:(?:do you want|would you like) me to|shall i) (?:reply|respond|draft)(?: for you)?(?=\s*[?!.]|$)/iu,
  /\b(?:(?:do you want|would you like) me to|shall i) (?:draft|write|prepare|compose) (?:a|the|your) (?:reply|response|answer)\b/iu,
  /\bi can (?:draft|write|prepare|compose) (?:a|the|your) (?:reply|response|answer)(?= for you\b|\s*[?!.]|$)/iu,
  /\b(?:let me know|tell me) (?:which|how) you(?:'d like| want) to (?:respond|reply|answer)\b/iu,
  /\b(?:tell me which|let me know (?:which|how)|do you want to)\b.{0,140}\bi(?:'ll| will| can) (?:draft|write|compose) (?:it(?= (?:accordingly|based on|to reflect|using your|with that)\b|\s*[?!.]|$)|(?:a|the|your) (?:reply|response|answer)\b)/iu,
  /\bi(?:'ll| will| can) (?:draft|write|compose) (?:it|(?:a|the|your) (?:reply|response|answer)) for you\b/iu,
  /\bzal ik (?:(?:het|iets|dit) )?(?:voor je )?(?:opstellen|antwoorden|reageren|versturen|sturen|schrijven)(?=\s*[?!.]|$)/iu,
  /\bzal ik een (?:antwoord|reactie) (?:voor je )?(?:opstellen\b|schrijven\b|(?:versturen|sturen)(?=\s*[?!.]|$))/iu,
  /\bwil je dat ik (?:antwoord|reageer|(?:het|dit) (?:bevestig|opstel|verstuur|stuur|schrijf))(?=\s*[?!.]|$)/iu,
  /\bwil je dat ik een (?:antwoord|reactie) (?:voor je )?(?:opstel\b|schrijf\b|(?:verstuur|stuur)(?=\s*[?!.]|$))/iu,
  /\b(?:(?:laat me weten|zeg me) hoe je wilt reageren|ik stel (?:het|de reactie|een antwoord) voor je op)\b/iu,
  /\bsoll ich (?:für (?:sie|dich) )?antworten(?=\s*[?!.]|$)/iu,
  /\bsoll ich (?:eine |die |ihre |deine )?antwort (?:für (?:sie|dich) )?(?:verfassen|entwerfen|schreiben)\b/iu,
  /\b(?:möchtest du|möchten sie),? dass ich (?:antworte(?=\s*[?!.]|$)|eine antwort (?:verfasse|entwerfe|schreibe)\b)/iu,
  /\b(?:(?:möchtest du|möchten sie) (?:zusagen oder absagen|absagen oder zusagen)|(?:sag mir|sagen sie mir|lass mich wissen|lassen sie mich wissen),? wie (?:du|sie) antworten)\b/iu,
  /\b(?:quieres|quiere|te gustaría) que (?:te )?(?:(?:responda|conteste)(?=\s*[?!.]|$)|redacte (?:la|una) respuesta\b)/iu,
  /\b(?:dime|dígame) cómo (?:quieres|quiere) responder\b/iu,
  /\b(?:(?:veux-tu|souhaites-tu|voulez-vous|souhaitez-vous|tu veux|vous voulez) que je (?:réponde(?: pour (?:toi|vous))?(?=\s*[?!.]|$)|rédige (?:la|une) réponse)|(?:dis-moi|dites-moi) comment (?:tu veux|vous voulez) répondre)\b/iu,
];

export const asksForInstructions = (body: string): boolean => {
  const line = body.replaceAll("’", "'").replaceAll(/\s+/gu, " ").trim();
  return assistantPhrases.some((pattern) => pattern.test(line));
};

/** The part before the "@" of an address nobody reads. */
const unreadSender =
  /^(?:(?:no|do-?not|auto)[._-]?reply|mailer-daemon|postmaster|bounces?|notifications?|newsletters?)(?:[._+-]|$)/iu;

const securitySubject =
  /^(?:confirm (?:your )?(?:[\w.-]+ )?(?:sign[ -]?in|login)|(?:your )?(?:[\w.-]+ )?(?:verification code|one[- ]time (?:code|password|passcode)|otp|password reset|security alert)|reset your password)\b/iu;

const deliveryAlert =
  /^(?:please reconnect your sender\b|(?:your )?(?:sender|mailbox|email (?:sending|warm-?up)|deliverability monitoring) (?:is |has been )?paused\b)/iu;

const servicePrompt = (line: string) =>
  deliveryAlert.test(line) || /^(?:still )?need help\?/iu.test(line);

/** A calendar's word on an invitation, in a subject. */
const invitationSubject =
  /^(?:Accepted|Declined|Tentative(?:ly Accepted)?|Cancell?ed(?: event)?|Invitation|Updated invitation|Geaccepteerd|Afgewezen|Voorlopig|Geannuleerd|Uitnodiging|Zugesagt|Abgelehnt|Abgesagt|Mit Vorbehalt|Einladung|Aceptad[oa]|Rechazad[oa]|Cancelad[oa]|Invitación|Accepté|Refusé|Annulé|Provisoire)\s?: /iu;

/**
 * What only a calendar's own mail says in its text: the product that sent
 * it, or the link that opens the meeting in it. The word "agenda" or
 * "invitation" is anyone's.
 */
const invitationText =
  /calendar\.google\.com|outlook\.(?:office|office365|live)\.com\/(?:calendar|owa)|teams\.microsoft\.com\/l\/meetup-join|\bGoogle (?:Calendar|Agenda|Kalender)\b/iu;

/**
 * What a mailing calls the way to get no more of it, whole: a link's words
 * or one item of its last line, never a sentence someone wrote with the
 * same words in it ("please unsubscribe me", "we'll opt out of it").
 */
const unsubscribeLabel =
  /^(?:click here to |to )?(?:unsubscribe|opt[- ]out|manage (?:your )?(?:email )?preferences|afmelden|uitschrijven|abmelden|abbestellen|darse de baja|cancelar (?:la )?suscripción|se désabonner|désinscrire)(?: here| hier| aquí| ici| from (?:this list|these emails|all emails))?[\s.:,!]*$/iu;

/** A link as Markdown writes it: its words, then where it goes. */
const markdownLink = /\[(?<words>[^\]]*)\]\([^)]*\)/gu;

/** Whether `line` is a mailing's own way out: such a label as a link, beside one, or in a row of them. */
const offersWayOut = (line: string): boolean => {
  const links = [...line.matchAll(markdownLink)].map(
    ({ groups }) => groups?.words ?? ""
  );
  const items = line
    .replaceAll(markdownLink, "$<words>")
    .replaceAll(/<?https?:\/\/\S+/gu, "")
    .split(/[|·•]/u);
  return [
    ...links,
    // Alone on a line, it may be all someone answered.
    ...(items.length > 1 || line.includes("://") ? items : []),
  ].some((label) => unsubscribeLabel.test(label.trim()));
};

const footerLines = 6;

/** How someone asks for something without a question mark, in the languages Grasp speaks. */
const askingWords =
  /\b(?:please|(?:could|can|would|will) you|let (?:me|us) know|need(?:s)? (?:you|your)|waiting for you|your (?:approval|answer|reply|signature|feedback)|graag|(?:kun|kan|wil|zou) (?:je|jij|u)|kunt u|alsjeblieft|alstublieft|laat (?:me|het me|ons) weten|bitte|(?:könnten|können|würden) sie|(?:kannst|könntest|würdest) du|por favor|(?:podrías?|puedes?|podría usted)|avísame|s['’]il (?:te|vous) pla[iî]t|merci de|(?:pouvez|pourriez)-vous|(?:peux|pourrais)-tu)\b/iu;

/**
 * Whether `body` is a mailing: a footer that says how to get no more of it
 * ends it (`offersWayOut`), and nothing above that asks anything.
 * Someone's own mail may carry such a footer too, so one that asks is left
 * to the model.
 */
const hasUnsubscribe = (body: string): boolean => {
  const lines = body.split("\n").filter((line) => line.trim() !== "");
  const footer = lines.findIndex(
    (line, at) =>
      at >= lines.length - footerLines &&
      (offersWayOut(line) ||
        (unsubscribeLabel.test(line.trim()) &&
          lines.some((row) => servicePrompt(bare(row)))))
  );
  return (
    footer !== -1 &&
    !lines
      .slice(0, footer)
      // A link's own "?" asks nothing.
      .map((line) => line.replaceAll(/https?:\/\/\S+/gu, ""))
      .some(
        (line) =>
          !servicePrompt(bare(line)) &&
          (line.includes("?") || askingWords.test(line))
      )
  );
};

/** Answers that close a conversation, as someone types them. */
const acknowledgements: ReadonlySet<string> = new Set(
  `thanks;thank you;thanks a lot;many thanks;thx;ty;cheers;got it;noted;ok;okay;
ok thanks;okay thanks;ok great;ok thank you;sounds good;great;great thanks;perfect;
perfect thanks;will do;all good;no problem;no worries;you're welcome;done;received;
bedankt;dank je;dank je wel;dankjewel;dank u;dank;top;top bedankt;prima;helemaal goed;
is goed;goed;akkoord;graag gedaan;duidelijk;ontvangen;
danke;danke dir;danke schön;dankeschön;vielen dank;super;super danke;alles klar;passt;
gerne;in ordnung;erhalten;verstanden;
gracias;muchas gracias;vale;perfecto;de acuerdo;genial;recibido;entendido;de nada;
merci;merci beaucoup;parfait;d'accord;ça marche;bien reçu;super merci;de rien`
    .split(";")
    .map((phrase) => phrase.trim())
);

/** The words of `text` a name is made of, in lower case. */
const nameWords = (text: string): string[] =>
  text.toLowerCase().match(/\p{L}+/gu) ?? [];

/**
 * Whether `words`, a mail's own, only acknowledge: a known phrase or emoji,
 * and under it at most the name of who wrote (`sender`).
 */
const acknowledges = (words: string, sender: string): boolean => {
  const [first = "", ...rest] = words
    .split(/\n-- ?\n/u)[0]
    ?.split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "") ?? [""];
  const phrase = first
    .toLowerCase()
    .replaceAll("’", "'")
    .replaceAll(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\p{EMod}]/gu, "")
    .replaceAll(/[.!,\s]+/gu, " ")
    .trim();
  const named = new Set(nameWords(sender));
  return (
    first !== "" &&
    (phrase === "" || acknowledgements.has(phrase)) &&
    // Below it their name alone: anything else may ask for something.
    rest.length <= 1 &&
    rest.every(
      (line) =>
        /^[\p{L}.' -]{1,40}$/u.test(line) &&
        nameWords(line).every((word) => named.has(word))
    )
  );
};

/**
 * Whether a mail needs nobody, told without a model: an address nobody
 * reads sent it, it is a calendar's own word on an invitation, it ends as a
 * mailing does and asks nothing, or it only says thanks. Anything less sure
 * is the model's.
 */
export const needsNobody = ({
  from,
  name,
  subject,
  words,
  known = false,
  viaService = false,
}: {
  from: string | null;
  /** What who sent it is called, as their mail says. */
  name: string | null;
  subject: string;
  words: string;
  known?: boolean;
  viaService?: boolean;
}): boolean =>
  (!known &&
    ((from !== null && unreadSender.test(from.split("@")[0] ?? "")) ||
      securitySubject.test(subject) ||
      (viaService && deliveryAlert.test(subject)))) ||
  (invitationSubject.test(subject) &&
    (words === "" || invitationText.test(words)) &&
    !askingWords.test(`${subject}\n${words}`)) ||
  hasUnsubscribe(words) ||
  acknowledges(words, `${name ?? ""} ${from ?? ""}`);
