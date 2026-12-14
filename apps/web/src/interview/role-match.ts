import { personaTopics } from "@grasp-os/shared/interview-lab";
import type {
  PersonaBrief,
  PersonaTopic,
} from "@grasp-os/shared/interview-lab";

// What of a research participant's role answers the interviewer's last question: looked up in
// the browser alone, by words, as a reference to glance at mid-call. Nothing here is sent, asked
// of a model or written: it only picks which of the role's own facts to show first.

/** One fact of the role, where it stands in the persona's list and under which topic, if any. */
export interface RoleFact {
  at: number;
  text: string;
  topic?: PersonaTopic;
}

/** The role's facts with their topics: none for a persona written before facts had topics. */
export const roleFacts = ({ facts, factGuides }: PersonaBrief): RoleFact[] =>
  facts.map((text, at) => {
    const topic =
      factGuides?.length === facts.length ? factGuides[at]?.topic : undefined;
    return topic === undefined ? { at, text } : { at, text, topic };
  });

/** The facts under each topic, in the persona's order; topics with none are left out. */
export const byTopic = (
  facts: RoleFact[]
): { topic: PersonaTopic; facts: RoleFact[] }[] =>
  personaTopics
    .map((topic) => ({
      topic,
      facts: facts.filter((fact) => fact.topic === topic),
    }))
    .filter((group) => group.facts.length > 0);

/**
 * The words that point at each topic in a question, in the five languages an interview is held
 * in, lower case and without accents. A word of the question matches a word here when it is the
 * same, or starts with it if it has 4 letters or more, or holds it if it has 6 or more
 * (German compounds: "Arbeitsablauf"). Words that come up in any question ("know", "wissen",
 * "andere") are left out, so a topic shows for what is asked, not for how.
 */
const topicWords: Record<PersonaTopic, readonly string[]> = {
  responsibilities: [
    // en
    "responsib",
    "accountab",
    "duty",
    "duties",
    "role",
    "task",
    "in charge",
    // de
    "verantwort",
    "aufgabe",
    "zustandig",
    "rolle",
    // nl
    "verantwoord",
    "taak",
    "taken",
    "functie",
    // es
    "responsab",
    "tarea",
    "funcion",
    "cargo",
    "papel",
    // fr
    "tache",
    "mission",
    "poste",
  ],
  workflow: [
    "step",
    "process",
    "workflow",
    "routine",
    "typical",
    "daily",
    "day",
    "days",
    "week",
    "morning",
    "ablauf",
    "schritt",
    "prozess",
    "typisch",
    "taglich",
    "tag",
    "woche",
    "stap",
    "proces",
    "werkwijze",
    "verloop",
    "dag",
    "ochtend",
    "paso",
    "proceso",
    "flujo",
    "rutina",
    "tipic",
    "dia",
    "semana",
    "etape",
    "processus",
    "deroul",
    "journee",
    "jour",
    "typique",
    "matin",
    "semaine",
  ],
  tools: [
    "tool",
    "system",
    "software",
    "spreadsheet",
    "excel",
    "program",
    "platform",
    "applicat",
    "crm",
    "erp",
    "werkzeug",
    "programm",
    "tabelle",
    "anwendung",
    "systeem",
    "programma",
    "herramient",
    "sistema",
    "aplicacion",
    "hoja",
    "outil",
    "systeme",
    "logiciel",
    "tableur",
  ],
  handoffs: [
    "hand over",
    "handover",
    "handoff",
    "colleague",
    "department",
    "depend",
    "wait",
    "approv",
    "sign off",
    "ubergab",
    "ubergeb",
    "kolleg",
    "abteilung",
    "weitergeb",
    "abhang",
    "warte",
    "freigab",
    "overdra",
    "collega",
    "afdeling",
    "doorgeef",
    "doorgeven",
    "doorstur",
    "afhankelijk",
    "wacht",
    "goedkeur",
    "entreg",
    "colega",
    "departamento",
    "espera",
    "aprob",
    "transmet",
    "transmis",
    "passation",
    "collegue",
    "attend",
    "valid",
  ],
  exceptions: [
    "exception",
    "unusual",
    "wrong",
    "error",
    "mistake",
    "edge case",
    "rare",
    "urgent",
    "rush",
    "ausnahme",
    "ungewohn",
    "fehler",
    "schief",
    "sonderfall",
    "dringend",
    "eilig",
    "selten",
    "uitzonder",
    "ongebruik",
    "fout",
    "misgaat",
    "spoed",
    "zelden",
    "excepcion",
    "inusual",
    "fallo",
    "urgenc",
    "raro",
    "rara",
    "inhabituel",
    "erreur",
    "imprevu",
  ],
  workarounds: [
    "workaround",
    "work around",
    "trick",
    "shortcut",
    "hack",
    "unofficial",
    "manual",
    "bypass",
    "umgeh",
    "abkurz",
    "inoffiziell",
    "manuell",
    "behelf",
    "omweg",
    "truc",
    "sluiproute",
    "handmatig",
    "omzeil",
    "truco",
    "atajo",
    "apano",
    "contourn",
    "astuce",
    "raccourci",
    "bidouill",
    "manuel",
  ],
  knowledge: [
    "knowledge",
    "learn",
    "experience",
    "tip",
    "tips",
    "explain",
    "newcomer",
    "train",
    "onboard",
    "erfahrung",
    "gelernt",
    "lernen",
    "einarbeit",
    "tipp",
    "erklar",
    "kennis",
    "geleerd",
    "ervaring",
    "inwerk",
    "uitleg",
    "conocimient",
    "aprend",
    "experiencia",
    "consejo",
    "explic",
    "formacion",
    "connaissance",
    "appris",
    "apprend",
    "conseil",
    "expliqu",
    "formation",
  ],
  friction: [
    "frustrat",
    "annoy",
    "difficult",
    "hard",
    "slow",
    "pain",
    "bottleneck",
    "struggl",
    "challeng",
    "tedious",
    "frust",
    "nervt",
    "schwierig",
    "langsam",
    "engpass",
    "muhsam",
    "herausforder",
    "lastig",
    "moeilijk",
    "traag",
    "knelpunt",
    "uitdag",
    "irritant",
    "ergern",
    "frustr",
    "molest",
    "dificil",
    "lento",
    "botella",
    "desafio",
    "agac",
    "penible",
    "lent",
    "goulot",
    "defi",
  ],
  improvements: [
    "improve",
    "better",
    "change",
    "wish",
    "ideal",
    "automat",
    "easier",
    "faster",
    "verbesser",
    "besser",
    "anderung",
    "andern",
    "wunsch",
    "einfacher",
    "schneller",
    "verbeter",
    "beter",
    "verander",
    "wens",
    "ideaal",
    "makkelijker",
    "sneller",
    "mejor",
    "cambi",
    "desear",
    "facil",
    "rapid",
    "amelior",
    "mieux",
    "changer",
    "changement",
    "souhait",
    "simplif",
  ],
};

/** Lower case, without accents. */
const plain = (text: string): string =>
  text.toLocaleLowerCase("en").normalize("NFKD").replaceAll(/\p{M}/gu, "");

/** A text's words, plain. */
const wordsOf = (text: string): string[] =>
  plain(text).match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether a word of a question is one of these words, as `topicWords` reads them. */
const fits = (word: string, key: string): boolean =>
  word === key ||
  (key.length >= 4 && word.startsWith(key)) ||
  (key.length >= 6 && word.includes(key));

/** The topics a question asks about. */
export const topicsAskedIn = (question: string): PersonaTopic[] => {
  const words = wordsOf(question);
  const joined = ` ${words.join(" ")} `;
  return personaTopics.filter((topic) =>
    topicWords[topic].some((key) =>
      key.includes(" ")
        ? joined.includes(` ${key}`)
        : words.some((word) => fits(word, key))
    )
  );
};

/** How long a word must be to tie a question to a fact by itself ("spreadsheet", "invoices"). */
const telling = 6;

/** The first letters two forms of a word share ("invoice", "invoices"). */
const stem = (word: string): string => word.slice(0, telling);

/** A text's telling words, by their first letters. */
const stemsOf = (text: string): Set<string> =>
  new Set(
    wordsOf(text)
      .filter((word) => word.length >= telling)
      .map(stem)
  );

/**
 * The facts a question asks about: those under a topic it asks about, and those that share a
 * telling word with it that no more than two facts use (a word every fact holds tells nothing).
 * In the persona's order; none when nothing fits, never a guess.
 */
export const factsFor = (question: string, facts: RoleFact[]): RoleFact[] => {
  const topics = new Set(topicsAskedIn(question));
  const factStems = facts.map((fact) => stemsOf(fact.text));
  const uses = new Map<string, number>();
  for (const each of factStems) {
    for (const word of each) {
      uses.set(word, (uses.get(word) ?? 0) + 1);
    }
  }
  const asked = [...stemsOf(question)].filter(
    (word) => (uses.get(word) ?? 0) <= 2
  );
  return facts.filter(
    (fact, at) =>
      (fact.topic !== undefined && topics.has(fact.topic)) ||
      asked.some((word) => factStems[at]?.has(word) === true)
  );
};
