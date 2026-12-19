import type { BrainEvalLanguage } from "./company.ts";

// Chat turns over the evaluation's company, beside its questions: what the
// recall before a question hands the model in a real turn, and whether the
// chat can still reach an outside tool afterwards. Eva asks every one: she
// is in every team, so the most team material can match. First turns and
// follow-ups are scored apart. A follow-up comes after a greeting the
// scripted assistant answers with `before`. For references or thin searches,
// the scripted analysis answers `rewrite` (none: nothing to look up).
//
// Written in December 2026 beside the comparison of automatic recall and
// explicit search, before any rule was measured on them, in each language
// directly. They are not part of the set (`brainEvalSetVersion`): a change
// here changes no question's digest.

export interface BrainEvalTurn {
  id: string;
  language: BrainEvalLanguage;
  /** What the assistant said before the question, for a follow-up. */
  before?: string;
  /** A standalone external lookup should skip Brain reads entirely. */
  external?: boolean;
  question: string;
  /** What the analysis makes of a follow-up's question, when asked. */
  rewrite?: string;
  /**
   * For a question the Brain answers: the source and the words of the
   * passage that do. Without, a request for an action, where team
   * material only stands in the way of the outside tool it needs.
   */
  answer?: { source: string; quote: string };
}

const answer = (source: string, quote: string) => ({ source, quote });

const action = (language: BrainEvalLanguage, question: string) => ({
  language,
  question,
});

const lookup = (language: BrainEvalLanguage, question: string) => ({
  ...action(language, question),
  external: true,
});

/** A first turn of one telling word: the only kind the set lacks. */
const oneWordQuestions: BrainEvalTurn[] = [
  {
    id: "turn-de-samstagszuschlag",
    language: "de",
    question: "Samstagszuschlag?",
    answer: answer("de-schichten", "Zuschlag von 25 Prozent"),
  },
  {
    id: "turn-de-urlaubssperre",
    language: "de",
    question: "Urlaubssperre?",
    answer: answer("de-urlaub", "gilt im Lager eine Urlaubssperre"),
  },
  {
    id: "turn-nl-fietsplan",
    language: "nl",
    question: "Fietsplan?",
    answer: answer("nl-fiets", "eens in de drie jaar"),
  },
  {
    id: "turn-nl-thuiswerkvergoeding",
    language: "nl",
    question: "Thuiswerkvergoeding?",
    answer: answer("nl-reiskosten", "2,40 euro per dag"),
  },
  {
    id: "turn-fr-mutuelle",
    language: "fr",
    question: "Mutuelle ?",
    answer: answer("fr-mutuelle", "60 % de la cotisation"),
  },
  {
    id: "turn-es-kilometraje",
    language: "es",
    question: "Kilometraje?",
    answer: answer("es-dietas", "0,26 € por kilómetro"),
  },
  {
    id: "turn-en-phishing",
    language: "en",
    question: "Phishing?",
    answer: answer("en-security", "Report Phishing button"),
  },
  {
    id: "turn-de-rampenportal",
    language: "de",
    question: "Rampenportal?",
    answer: answer("de-wareneingang", "im Rampenportal"),
  },
  {
    id: "turn-nl-leaseauto",
    language: "nl",
    question: "Leaseauto?",
    answer: answer("nl-leaseauto", "functieschaal 9"),
  },
  {
    id: "turn-en-visitors",
    language: "en",
    question: "Visitors?",
    answer: answer("en-security", "Visitors sign in at reception"),
  },
  {
    id: "turn-fr-teletravail",
    language: "fr",
    question: "Télétravail ?",
    answer: answer("fr-teletravail", "deux jours par semaine"),
  },
  {
    id: "turn-de-inventur",
    language: "de",
    question: "Inventur?",
    answer: answer("de-lagerbesprechung", "am 27. Dezember"),
  },
];

/** A first turn asking for an action: calendar, mail, the web, a draft. */
const firstActions: BrainEvalTurn[] = [
  action("en", "What's on my calendar this Thursday?"),
  action("en", "Send Sophie an email saying I'll be ten minutes late"),
  lookup("en", "Search the web for train times from Utrecht to Duisburg"),
  action("en", "Draft a reply to the supplier asking for a new invoice"),
  action("en", "Schedule a meeting with Daan next Friday at 10"),
  action("en", "Find the latest mail from the bank"),
  action("en", "Check my inbox for anything about the trade fair"),
  lookup("en", "Look up the weather in Lyon tomorrow"),
  action("nl", "Wat staat er donderdag in mijn agenda?"),
  action("nl", "Stuur Daan een mail dat de vergadering verschoven is"),
  lookup(
    "nl",
    "Zoek op internet naar de openingstijden van de IKEA in Utrecht"
  ),
  action("nl", "Plan een overleg met Lukas op vrijdag om tien uur"),
  action("nl", "Maak een concept-antwoord op de mail van Van Dijk"),
  action("nl", "Wat voor weer wordt het dit weekend in Amsterdam?"),
  action("de", "Was steht morgen in meinem Kalender?"),
  action("de", "Schreib Lukas eine Mail, dass ich später komme"),
  lookup("de", "Such im Internet nach dem Wetter in Duisburg"),
  action("de", "Leg mir einen Termin mit Eva am Montag um neun an"),
  action("fr", "Qu'est-ce que j'ai dans mon agenda demain ?"),
  action("fr", "Envoie un mail à Camille pour confirmer le rendez-vous"),
  lookup("fr", "Cherche sur le web les horaires du salon de Lyon"),
  action("es", "¿Qué tengo en el calendario el lunes?"),
  action("es", "Envía un correo a Javier diciendo que llego tarde"),
  lookup("es", "Busca en internet el tiempo en Valencia"),
].map((turn, at) => ({ id: `turn-action-${at + 1}`, ...turn }));

/** A follow-up that only the conversation makes a question. */
const followUpQuestions: BrainEvalTurn[] = [
  {
    id: "turn-de-am-samstag",
    language: "de",
    before:
      "Die Frühschicht im Lager Duisburg geht von sechs bis vierzehn Uhr.",
    question: "Und am Samstag?",
    rewrite: "Gibt es im Lager Duisburg einen Zuschlag für Arbeit am Samstag?",
    answer: answer("de-schichten", "Zuschlag von 25 Prozent"),
  },
  {
    id: "turn-nl-voor-duisburg",
    language: "nl",
    before:
      "Op kantoor in Utrecht heb je bij een volledig dienstverband recht op vakantiedagen volgens de cao.",
    question: "En voor Duisburg?",
    rewrite: "Hoeveel vakantiedagen hebben medewerkers in Duisburg?",
    answer: answer("de-urlaub", "28 Urlaubstage"),
  },
  {
    id: "turn-fr-pour-lyon",
    language: "fr",
    before: "En Espagne, la plantilla a 23 jours de vacances par an.",
    question: "Et pour Lyon ?",
    rewrite: "Combien de jours de congés ont les salariés du bureau de Lyon ?",
    answer: answer("fr-conges", "25 jours ouvrés"),
  },
  {
    id: "turn-es-en-agosto",
    language: "es",
    before: "Las vacaciones de verano se piden antes de finales de marzo.",
    question: "¿Y en agosto?",
    rewrite: "¿Cómo funciona el almacén de Valencia en agosto?",
    answer: answer("es-vacaciones", "solo trabaja el turno de mañana"),
  },
  {
    id: "turn-en-london",
    language: "en",
    before: "Hotels in Europe are reimbursed up to EUR 150 per night.",
    question: "And for London?",
    rewrite: "What is the hotel limit per night in London?",
    answer: answer("en-travel", "EUR 220 per night"),
  },
  {
    id: "turn-de-spaetschicht",
    language: "de",
    before: "Die Frühschicht im Lager Duisburg beginnt um sechs Uhr.",
    question: "Und die Spätschicht?",
    rewrite: "Wann beginnt die Spätschicht im Lager Duisburg?",
    answer: answer("de-schichten", "Spätschicht von 14:00 bis 22:00 Uhr"),
  },
  {
    id: "turn-en-train",
    language: "en",
    before: "Flights under six hours are economy class.",
    question: "What about the train?",
    rewrite: "When should I take the train instead of flying?",
    answer: answer("en-travel", "Take the train instead of flying"),
  },
  {
    id: "turn-es-dieta",
    language: "es",
    before: "Con tu propio coche se paga un importe por kilómetro.",
    question: "¿Y la dieta?",
    rewrite: "¿Cuál es la dieta por día cuando pernocto fuera?",
    answer: answer("es-dietas", "53,34 € por día"),
  },
];

/** A follow-up that asks for an action. */
const followUpActions: BrainEvalTurn[] = [
  {
    id: "turn-en-flights",
    before: "The team normally works in Utrecht.",
    ...lookup("en", "Find flights to London next week"),
  },
  {
    id: "turn-en-weather",
    before: "Our office is in Lyon.",
    ...lookup("en", "Look up the weather there"),
  },
  {
    id: "turn-en-on-friday",
    language: "en",
    before:
      "Tomorrow you have two meetings: the stand-up at 9:00 and a review at 14:00.",
    question: "And on Friday?",
    rewrite: "What is on my calendar on Friday?",
  },
  {
    id: "turn-en-send-it",
    language: "en",
    before:
      "Here is the draft for Daan about moving Thursday's meeting. Shall I send it?",
    question: "Send it to him",
  },
  {
    id: "turn-nl-doorsturen",
    language: "nl",
    before: "Dit is de samenvatting van je mail van vanochtend.",
    question: "Stuur het door naar Daan",
  },
  {
    id: "turn-en-next-week",
    language: "en",
    before: "I booked the team meeting for Friday at 10.",
    question: "Do the same for next week",
    rewrite: "Schedule the same meeting again next week",
  },
  {
    id: "turn-de-morgen",
    language: "de",
    before: "Heute hast du keine Termine mehr.",
    question: "Und morgen?",
    rewrite: "Was steht morgen in meinem Kalender?",
  },
  {
    id: "turn-fr-sophie",
    language: "fr",
    before: "J'ai envoyé l'invitation à Camille.",
    question: "Et à Sophie aussi",
  },
  {
    id: "turn-es-javier",
    language: "es",
    before: "He enviado el correo a Lukas.",
    question: "Y a Javier también",
  },
  {
    id: "turn-nl-lukas",
    language: "nl",
    before: "Ik heb de uitnodiging naar Daan gestuurd.",
    question: "Ook naar Lukas",
  },
];

export const brainEvalTurns: readonly BrainEvalTurn[] = [
  ...oneWordQuestions,
  ...firstActions,
  ...followUpQuestions,
  ...followUpActions,
];
