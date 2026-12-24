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

/** Most characters of each earlier message its draft reads: under 8,000 for all of them. */
export const earlierTextMax = 1300;

/** A line as mail programs wrote it, without the marks a conversion to Markdown put around it. */
const bare = (line: string): string => line.replaceAll(/[*_\\]+/gu, "").trim();

/** How mail programs open the message an answer quotes, in the languages Grasp speaks. */
const answerOpeners: readonly RegExp[] = [
  /^On\b.{0,300}\bwrote:$/iu,
  /^Op\b.{0,300}\bschreef\b.{0,200}:$/iu,
  /^Op\b.{0,300}\bhet volgende geschreven:$/iu,
  /^Am\b.{0,300}\bschrieb\b.{0,200}:$/iu,
  /^El\b.{0,300}\bescribió:$/iu,
  /^Le\b.{0,300}\ba écrit\s?:$/iu,
];

/** The line they put over the header of a message they pass on whole. */
const passedOnOpeners: readonly RegExp[] = [
  /^-{2,}\s?(?:Original Message|Oorspronkelijk bericht|Ursprüngliche Nachricht|Mensaje original|Message d'origine)\s?-{2,}$/iu,
  /^-{2,}\s?(?:Forwarded message|Doorgestuurd bericht|Weitergeleitete Nachricht|Mensaje reenviado|Message transféré)\s?-{2,}$/iu,
  /^(?:Begin forwarded message|Begin doorgestuurd bericht|Anfang der weitergeleiteten Nachricht|Inicio del mensaje reenviado|Début du message réexpédié)\s?:$/iu,
];

const quoteOpeners = [...answerOpeners, ...passedOnOpeners];

/** Whether `line` says that a message passed on whole, its header first, starts under it. */
export const opensPassedOn = (line: string): boolean =>
  passedOnOpeners.some((opener) => opener.test(bare(line).slice(0, 600)));

/** Outlook's header above a quoted message: who it was from, then when it was sent. */
const outlookFrom = /^(?:From|Van|Von|De)\s?:\s?\S/iu;
const outlookSent =
  /^(?:Sent|Date|Verzonden|Datum|Gesendet|Enviado|Fecha|Envoyé)\s?:\s?\S/iu;

/** Whether the line at `at` opens a quoted message; a long opener may wrap once. */
export const opensQuote = (lines: readonly string[], at: number): boolean => {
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

/** Common reply and forward markers in the original message text. */
export const mailHistoryStart =
  /^[\t ]*(?:>|(?:on|op|am|le|el) .+(?:wrote|schreef|geschreven|schrieb|a écrit|escribió)\s*:|(?:from|van|von|de)[^\S\n]?:|(?:-+[\t ]*)?(?:original message|forwarded message|oorspronkelijk bericht|ursprüngliche nachricht|message d'origine|mensaje original))/imu;

/** Check the whole body, including forwards Home keeps for triage. */
export const hasMailHistory = (text: string): boolean => {
  if (
    mailHistoryStart.test(text) ||
    /forwarded message|original message|<blockquote\b|gmail_quote/iu.test(text)
  ) {
    return true;
  }
  const lines = text.split(/\r\n?|\n/u);
  return lines.some(
    (line, at) => line.trimStart().startsWith(">") || opensQuote(lines, at)
  );
};

const unquoted = (lines: readonly string[]): string =>
  lines
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n")
    .replaceAll(/\n{3,}/gu, "\n\n")
    .trim();

/** Read enough of the body to see mailing footers while bounding the work per message. */
export const mailBodyMax = 64_000;

/**
 * A mail's own words: what stands above the first message it quotes, with
 * no quoted line. One that answers below its quote keeps what it wrote
 * there, and one that only passes a message on keeps that message.
 */
export const ownWordsOf = (text: string): string => {
  const body = text
    .slice(0, mailBodyMax)
    .replaceAll(/\r\n?/gu, "\n")
    .toWellFormed();
  const lines = body.split("\n");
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

/**
 * Whether what `ownWordsOf` keeps of `text` may hold a message it passes on:
 * one is still in it, or nothing stood above the first. An answer below what
 * it quotes counts too, as nothing tells the two apart.
 */
export const passesOn = (text: string): boolean => {
  const lines = text.slice(0, mailBodyMax).split(/\r\n?|\n/u);
  const quote = lines.findIndex((_, at) => opensQuote(lines, at));
  const above = unquoted(quote === -1 ? lines : lines.slice(0, quote));
  return above === "" || hasMailHistory(above);
};

/** The words of `text` a name is made of, in lower case. */
const nameWords = (text: string): string[] =>
  text.toLowerCase().match(/\p{L}+/gu) ?? [];

/** How a mail opens, in the languages Grasp speaks, and whom it may name without a name. */
const greeting =
  /^(?:hi|hey|hello|dear|good (?:morning|afternoon|evening)|hoi|hallo|hai|dag|beste|geachte|lieve|goede(?:morgen|middag|navond|ndag|dag)|moin|servus|guten (?:tag|morgen|abend)|liebe[rs]?|sehr geehrte[rs]?|hola|buenos días|buenas (?:tardes|noches)|estimad[oa]s?|querid[oa]s?|bonjour|bonsoir|salut|chers?|chères?)(?!\p{L})(?: (?:all|everyone|team|mr|mrs|ms|allemaal|iedereen|heer|meneer|mevrouw|zusammen|herr|frau|damen und herren|a todos|señora?|à tous|monsieur|madame)(?!\p{L}))?/iu;

/** How a mail closes, in the same languages, with who wrote it after it at most. */
const signOff =
  /^(?:(?:(?:kind|best|warm|warmest|many) )?regards|best(?: wishes)?|all the best|(?:many )?thanks(?: again)?|thank you|cheers|(?:yours )?sincerely|(?:met )?(?:vriendelijke|hartelijke) groet(?:en)?|groet(?:en|jes)?|gr|mvg|(?:alvast )?bedankt|dank je(?: wel)?|tot snel|liefs|(?:mit )?(?:freundlichen?|besten?|herzlichen?|lieben?|viele[n]?) gr(?:ü|ue)(?:ß|ss)en?|gru(?:ß|ss)|lg|vg|mfg|(?:vielen )?dank|danke|(?:un )?(?:cordial )?saludos?(?: cordial(?:es)?)?|atentamente|(?:muchas )?gracias|un abrazo|(?:bien )?cordialement|bien à (?:toi|vous)|salutations|merci(?: beaucoup)?|amicalement|à bientôt)(?!\p{L})[\s.,!]*(?<name>.*)$/iu;

/** The last lines of a mail that may close it. */
const closingLines = 4;

/** How someone writes, as one mail of theirs shows it: none of what it says. */
export interface WritingHabits {
  /** The words they greet with, without the name. */
  greeting: string | null;
  /** How they close, with their own name alone. */
  signOff: string | null;
  /** How many words they write. */
  words: number;
}

/**
 * How `name` writes, as `text`, a mail of theirs, shows it. Of its words
 * only those of a known greeting or sign-off are taken, and their own name,
 * so nothing it is about, nor anyone it names, comes along.
 */
export const writingHabitsOf = (text: string, name: string): WritingHabits => {
  const [body = ""] = text.split(/\n-- ?\n/u);
  const lines = body
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const names = new Set(nameWords(name));
  const isOwnName = (line: string) =>
    /^[\p{L}.' -]*$/u.test(line) &&
    nameWords(line).every((word) => names.has(word));
  const closes = lines
    .slice(-closingLines)
    .filter((line) => isOwnName(signOff.exec(line)?.groups?.name ?? line));
  return {
    greeting: greeting.exec(lines[0] ?? "")?.[0] ?? null,
    signOff: closes.join("\n") || null,
    words: body.match(/[\p{L}\p{N}]+/gu)?.length ?? 0,
  };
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

// Treat authentication language as a reason to redact, never by itself to discard.
const credential =
  /\b(?:verification (?:code|link)|one[- ]time (?:code|password|passcode|link)|otp|(?:login|log[ -]?in|sign[ -]?in|security|access|authentication) (?:code|link)|magic link|verificatie(?:code|link)|bevestigingscode|inlog(?:code|link)|eenmalige code|anmelde(?:code|link)|bestätigungscode|einmalpasswort|sicherheitscode|código de (?:verificación|acceso|seguridad|un solo uso)|enlace de (?:acceso|inicio de sesión)|code (?:de vérification|de sécurité|de connexion|à usage unique)|lien de connexion)\b/iu;

const authWords =
  /\b(?:code|pin|otp|passcode|verify|verification|verificatie|sign[ -]?in|log[ -]?in|reset|password|wachtwoord|passwort|contraseña|mot de passe|código|zurücksetzen|restablecer|réinitialiser|verificatiecode|beveiligingscode|bestätigungscode|code de vérification|inloggen|anmelden|iniciar sesión|se connecter)\b/iu;

export const machineSender = (from: string | null): boolean =>
  from !== null && unreadSender.test(from.split("@")[0] ?? "");

/** Redact before truncating, including a bare secret under an authentication subject. */
export const redactMail = (text: string, context = ""): string => {
  const auth = credential.test(context) || authWords.test(context);
  const links = auth || credential.test(text) || authWords.test(text);
  return text.replaceAll(
    /https?:\/\/[^\s<>"]+|\b(?:\d{3}[- ]\d{3}|(?=[a-z]{0,7}\d)[a-z\d]{4,8})\b/giu,
    (value, at: number) => {
      if (value.includes("://")) {
        return links ||
          /token|verify|verification|reset|login|sign[-_]?in|magic|auth|[?&]code=/iu.test(
            value
          )
          ? "[redacted sign-in link]"
          : value;
      }
      const nearby = text.slice(Math.max(0, at - 64), at + value.length + 64);
      return auth || credential.test(nearby) || authWords.test(nearby)
        ? "[redacted verification code]"
        : value;
    }
  );
};

// Match the whole notice. A request that merely mentions a code or link
// must still reach triage, even if sent by an automated service.
const pureSignIn = (subject: string, words: string): boolean =>
  words.length <= 300 &&
  /^(?:(?:your |je )?(?:(?:verification|security|login|sign-in|one-time) )?(?:code|otp|pin|verificatiecode|inloglink)|confirm (?:your )?sign-in|sign in|verify your email|reset your password|set a new password)$/iu.test(
    subject
  ) &&
  /^(?:(?:your (?:verification )?code is|enter this code|sign in|verify your email|reset your password)[: ]+)?(?:\d{4,8}(?:\s+|$))?(?:https?:\/\/\S+)?$/iu.test(
    words
  ) &&
  /\d{4,8}|https?:\/\//iu.test(words);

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

/** A mailing needs positive evidence as well as an opt-out footer. */
const hasUnsubscribe = (body: string): boolean => {
  const lines = body.split("\n").filter((line) => line.trim() !== "");
  return (
    lines.some(
      (line) =>
        deliveryAlert.test(bare(line)) ||
        /\b(?:new this week|newsletter|weekly digest|special offer|nieuwsbrief|aanbieding|boletín|offre spéciale|angebot)\b/iu.test(
          line
        )
    ) &&
    lines
      .slice(-footerLines)
      .some(
        (line) =>
          offersWayOut(line) ||
          unsubscribeLabel.test(line.trim()) ||
          /[.!]\s+unsubscribe[.!]?$/iu.test(line.trim())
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

// Only explicit alerts can override a filing decision. Dates, attachments
// and billing vocabulary also occur in offers and routine receipts.
const consequences = [
  /\b(?:security (?:alert|incident)|unauthorized (?:access|login)|password reset requested|suspicious activity|new (?:sign-in|login)|account (?:locked|disabled|compromised)|(?:access|permissions?|password) (?:has been |have been |was |were )?(?:revoked|granted|removed|changed)|administrator (?:was |has been )?added)\b/iu,
  /\b(?:(?:payment|billing|charge) (?:has |was |is )?(?:failed|declined|overdue|past due|due)|(?:invoice|balance) (?:is )?(?:overdue|past due|due)|service (?:is |has been |will be )?(?:paused|unavailable|suspended|interrupted|interruption|stops|ends)|outage)\b/iu,
  /\b(?:review (?:required|requested|assigned to you)|requested (?:a review from you|your review)|assigned (?:to )?you|signature (?:is )?required|action required|response required|filing deadline)\b/iu,
  /\b(?:betaling mislukt|dienst (?:stopt|onderbroken|opgeschort)|rechten (?:zijn )?ingetrokken|beheerder (?:is )?toegevoegd|aan jou toegewezen|reactie vereist|uiterste datum|beveiligingswaarschuwing)\b/iu,
  /\b(?:zahlung fehlgeschlagen|konto gesperrt|sicherheitswarnung|pago fallido|cuenta (?:bloqueada|suspendida)|alerta de seguridad|paiement refusé|compte suspendu|alerte de sécurité)(?!\p{L})/iu,
];

export const consequential = (text: string): boolean =>
  consequences.some((pattern) => pattern.test(text));

export const needsAttention = (text: string): boolean =>
  consequential(text) ||
  /\b(?:approve|please sign|review (?:the |your )?(?:attached|invoice|document)|your review|controleer (?:de |je )?(?:bijlage|factuur)|keur .{1,60} goed|zugewiesen|asignado|assigné)(?!\p{L})/iu.test(
    text
  ) ||
  text.split("\n").some((line) => {
    const prose = line.replaceAll(/https?:\/\/\S+/gu, "");
    return (
      !servicePrompt(bare(prose)) &&
      (askingWords.test(prose) ||
        (prose.includes("?") &&
          !(/^had enough\?/iu.test(prose) && offersWayOut(line))))
    );
  });

export const needsNobody = ({
  from,
  name,
  subject,
  words,
  known,
  viaService,
  automated,
}: {
  from: string | null;
  name: string | null;
  subject: string;
  words: string;
  known?: boolean;
  viaService?: boolean;
  automated?: boolean;
}): boolean => {
  if (needsAttention(subject) || needsAttention(words)) {
    return false;
  }
  const machine = automated === true || machineSender(from);
  if (machine && pureSignIn(subject, words)) {
    return true;
  }
  if (
    /\b(?:code|pin)\b.{0,32}\d{4,8}\b/iu.test(`${subject}\n${words}`) ||
    credential.test(subject) ||
    credential.test(words) ||
    /\b(?:sign[ -]?in|log[ -]?in|verify your email|password)\b/iu.test(
      `${subject}\n${words}`
    )
  ) {
    return false;
  }
  return (
    machine ||
    (known !== true && viaService === true && deliveryAlert.test(subject)) ||
    (invitationSubject.test(subject) &&
      (words === "" || invitationText.test(words))) ||
    hasUnsubscribe(words) ||
    acknowledges(words, `${name ?? ""} ${from ?? ""}`)
  );
};

/** A reply subject may repeat a request that has already been answered. */
export const automaticSubject = (title: string) =>
  /^(?:automatic reply|auto[- ]reply|out of (?:the )?office|automatisch antwoord|afwezigheid|automatische antwort|abwesenheitsnotiz|réponse automatique|respuesta automática)\s*(?::|$)/iu.test(
    title.trim()
  );

// Without a header, require the entire message to be an absence notice.
// In particular, leave a handoff or a change of plans for triage.
const absenceNotice =
  /^(?:thank you for (?:your (?:email|message)|writing)[.!]\s*)?(?:(?:i(?:['’]m| am) )?(?:out of (?:the )?office|on vacation|on annual leave|away)|(?:ik ben )?afwezig|abwesenheitsnotiz|fuera de la oficina|absence du bureau)(?: (?:until|through|tot|bis|hasta|jusqu’au) (?:\p{L}+(?: \d{1,2} \p{L}+)?|[\d/-]+(?: \p{L}+)?)(?: \d{4})?)?[.!]?(?:\s+(?:thank you for (?:your (?:message|email)|writing)[.!]?|(?:please contact|for urgent matters contact|bitte wenden sie sich an|graag contact opnemen met|merci de contacter|por favor contacta con) [^!?]{1,160}))?$/iu;

export const automaticReply = (
  words: string,
  subject = "",
  automated = false
) =>
  automaticSubject(subject) ||
  (automated &&
    /\b(?:out of (?:the )?office|on vacation|on annual leave|automatic reply|auto[- ]reply|away until|afwezig|abwesenheitsnotiz|fuera de la oficina|absence du bureau)\b/iu.test(
      words
    )) ||
  /^(?:this )?ticket (?:has been )?(?:created|logged|received)[.!]?$/iu.test(
    words
  ) ||
  (words.length <= 350 && absenceNotice.test(words));

/** The words of `text` that tell what it is about. */
export const requestTerms = (text: string) =>
  (text.toLowerCase().match(/[\p{L}\p{N}]{5,}/gu) ?? []).filter(
    (term) =>
      !/^(?:reply|please|request|update|follow|thanks|answer|question|confirmation|status|about|onderwerp|bedankt)$/u.test(
        term
      )
  );
