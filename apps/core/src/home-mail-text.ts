// What a mail says, before any model reads it (home-brief.ts): its own
// words without the conversation quoted below them, and whether it can
// need nobody at all, which costs no model call. Pure, and linear in the
// text's length, as its sender writes it.

/** Most characters of a mail's own text the triage reads. */
export const triageTextMax = 1200;

/** Most characters of a mail's own text the draft of its card reads. */
export const draftTextMax = 2000;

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

/** The part before the "@" of an address nobody reads. */
const unreadSender =
  /^(?:no|do-?not|donot)[._-]?reply\b|^noreply|^(?:mailer-daemon|postmaster|bounces?|notifications?|newsletters?)(?:[._+-]|$)/iu;

/** A calendar's word on an invitation, in a subject. */
const invitationSubject =
  /^(?:Accepted|Declined|Tentative(?:ly Accepted)?|Cancell?ed(?: event)?|Invitation|Updated invitation|Geaccepteerd|Afgewezen|Voorlopig|Geannuleerd|Uitnodiging|Zugesagt|Abgelehnt|Abgesagt|Mit Vorbehalt|Einladung|Aceptad[oa]|Rechazad[oa]|Cancelad[oa]|Invitación|Accepté|Refusé|Annulé|Provisoire)\s?: /iu;

/** What a calendar's own mail says in its text, or nothing at all. */
const invitationText =
  /\b(?:invitation|calendar|uitnodiging|agenda|einladung|kalender|invitación|calendario|calendrier)\b/iu;

/** The last lines of a mailing: how to get no more of them. */
const unsubscribeWords =
  /\b(?:unsubscribe|opt[- ]out|manage (?:your )?(?:email )?preferences|afmelden|uitschrijven|abmelden|abbestellen|darse de baja|cancelar (?:la )?suscripción|se désabonner|désinscrire)\b/iu;

const footerLines = 6;

/** Whether a mailing's footer ends `body`: a short line or a link, never a question someone asks. */
const hasUnsubscribe = (body: string): boolean =>
  body
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(-footerLines)
    .some(
      (line) =>
        unsubscribeWords.test(line) &&
        !line.includes("?") &&
        (line.includes("](") || line.includes("://") || line.length <= 80)
    );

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

/** Whether `words`, a mail's own, only acknowledge: a known phrase or emoji, and perhaps a name under it. */
const acknowledges = (words: string): boolean => {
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
  return (
    first !== "" &&
    (phrase === "" || acknowledgements.has(phrase)) &&
    // Below it at most a name: anything more may ask for something.
    rest.length <= 1 &&
    rest.every((line) => /^[\p{L}.' -]{1,40}$/u.test(line)) &&
    rest.join(" ").split(/\s+/u).length <= 3
  );
};

/**
 * Whether a mail needs nobody, told without a model: an address nobody
 * reads sent it, it is a calendar's own word on an invitation, it ends as a
 * mailing does, or it only says thanks. Anything less sure is the model's.
 */
export const needsNobody = ({
  from,
  subject,
  words,
}: {
  from: string | null;
  subject: string;
  words: string;
}): boolean =>
  (from !== null && unreadSender.test(from)) ||
  (invitationSubject.test(subject) &&
    (words === "" || invitationText.test(words))) ||
  hasUnsubscribe(words) ||
  acknowledges(words);
