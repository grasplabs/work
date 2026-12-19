import { CLOSING_LINES } from "@grasp-os/shared/interviewers/stephen";

// Words that tell his summary apart, in every language of the interview: for the page that shows
// it (summary.tsx) and the conversation that sees it coming (loop.ts).

/** How long his announced summary is, so the few words before it do not count. */
export const summaryChars = 160;

/** `text` matched as it is, every character of it plain. */
const literally = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

const openings = Object.values(CLOSING_LINES).map(({ opens }) =>
  literally(opens)
);

/**
 * Words that can signal a summary in a longer line, in any of the interview's languages: the
 * sentence core tells him to open it with (shared `CLOSING_LINES`), or one of his own that says a
 * summary follows. German "fasse … zusammen", never "zusammen" alone: "… zusammen mit Nick" took
 * the summary's first point for a lead-in (2026-12-10).
 */
export const leadsIn = new RegExp(
  [
    ...openings,
    String.raw`samenvatting|op een rij|summary|sum up|recap|zusammenfass|fasse\b[^.!?]*\bzusammen|resumen|resumo|résumé|récapitul`,
  ].join("|"),
  "iu"
);

// Muting a whole sentence needs more than a mention of a summary:
// writing a weekly summary can itself be part of someone's work.
export const introducesSummary = new RegExp(
  [
    ...openings,
    String.raw`here(?:['’]s| is) (?:my|your|the|a) (?:summary|recap)[.!:…]?`,
    String.raw`(?:based on our conversation,? )?i (?:made|prepared) a summary(?: for you)?[.!:…]?`,
    String.raw`op basis van ons gesprek heb ik een samenvatting voor je gemaakt[.!:…]?`,
    String.raw`(?:dit is (?:mijn|je|de) samenvatting|hier ist (?:meine|deine|die) zusammenfassung|voici (?:mon|ton|le) résumé|este es (?:mi|tu|el) resumen)[.!:…]?`,
  ]
    .map((phrase) => `^(?:${phrase})$`)
    .join("|"),
  "iu"
);

// Where a sentence of his summary falls into a headline and what follows it (`splitCardText`).
// One list for all five languages, as he may speak another one than the page is in; a word that
// means something else in one of them ("want", "son", "car") is left out.

const listed = (words: string): ReadonlySet<string> =>
  new Set(words.trim().split(/\s+/u));

/** A clause of its own begins with one of these, or with the verb that says what its subject takes. */
export const clauseWords = listed(`
  because until while when whenever before after once unless although if where
  omdat tot totdat terwijl wanneer als voordat nadat zodra zodat
  weil wenn während bevor nachdem sobald
  parce quand lorsque jusqu’à jusqu’au pendant avant après dès puis
  porque hasta cuando mientras antes después aunque
  takes take costs duurt kost kosten dauert kostet prend prennent lleva llevan tarda
`);

/** A phrase that can stand by itself begins with one of these. */
export const phraseWords = listed(`
  against during without through via towards across outside within instead for with in into from at to
  tegen zonder tijdens voor met bij naar volgens
  gegen ohne für mit durch im am beim zum zur
  contre sans avec dans pour chez
  contra sin con para en
`);

/** What joins two halves, and goes with the second. */
export const joiningWords = listed("and en und et y");

/** These belong to what follows them: "only when the amounts match". */
export const leaningWords = listed(`
  only just mainly mostly especially even
  alleen vooral pas nur erst seulement surtout solo
`);

/** A headline that ends on one of these is cut off. */
export const danglingWords = listed(`
  the a an of to and or my your his her their its our this that these those each every very not no
  only just more less most than as so i you he she it we they who which what is are was were be been
  has have had do does can could would should will need needs want wants like off up
  de het een van en of je jij u ze hij wij die dat dit niet geen meer minder zo te om zijn wordt
  worden moet kan net zowel
  der das den dem ein eine einen einem einer von und oder du sie er wir ihr dass nicht kein mehr
  weniger sehr zu ist sind wird muss sowohl
  le la les un une des et ou à tu vous il elle on nous que qui ne pas plus très est sont
  el los las una unos unas del al y o tú usted él ella más muy es se lo
`);

/**
 * "The one thing you would hand over tomorrow is …": the verb between a long subject and what it
 * is reads as a colon would. Each language's own pair, as "es" is a verb in one and "it" in another.
 */
export const namesItsSubject = (first: string, verb: string): boolean =>
  (
    [
      [/^(?:the|what|everything)$/u, /^(?:is|are)$/u],
      [/^(?:de|het|wat)$/u, /^is$/u],
      [/^(?:der|die|das|was)$/u, /^(?:ist|sind)$/u],
      [/^(?:le|la|les|ce)$/u, /^(?:est|sont)$/u],
      [/^(?:el|la|lo)$/u, /^es$/u],
      [/^(?:los|las)$/u, /^son$/u],
    ] as const
  ).some(([opens, is]) => opens.test(first) && is.test(verb));
