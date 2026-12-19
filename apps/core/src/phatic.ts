// Whether a chat's message is phatic: a greeting, thanks or an
// acknowledgement and nothing else ("Thanks!", "Dank je wel", "Merci
// beaucoup !", "ok"). The recall before a question skips such a message
// whole unless it accepts an offer (turn-recall.ts). A search the agent, an
// App or a workflow writes is always searched as written.
//
// Strict on purpose, in three ways. A message is phatic only when one
// language's words cover all of it, so a word of one language never
// makes a question in another phatic ("Hey, todos?" asks about tasks). A
// word that can be what a question is about (a subject, a time, a name,
// a business term or an abbreviation: "work", "tomorrow", "Dale", "Top",
// "TI", "AU", "re:") is on no list, so a message holding one is searched
// as any other. And a pleasantry of words that can mean more apart ("au
// revoir", "tot ziens", "you're welcome") is searched too: the Brain's
// floor for meaning still applies. An incomplete list fails safe.

import { exactsOf } from "@grasp-os/brain/exact";
import { sequenceOf } from "@grasp-os/brain/words";

/**
 * Per language, the words that make a message phatic (`greetings`: one
 * of them is needed), and the words that may go with them and say
 * nothing more (`with`), as written.
 */
const phaticWords = {
  english: {
    greetings:
      "hi hello hey hiya thanks thank thx cheers bye goodbye ok okay yes yeah yep yup welcome",
    with: "you u ya very much again too please all",
  },
  dutch: {
    greetings:
      "hoi hallo hey doei bedankt dank dankjewel dankuwel thanks ok oke okee ja goedemorgen goedemiddag goedenavond",
    with: "je jij u wel hartelijk zeer allemaal alsjeblieft alstublieft graag",
  },
  german: {
    greetings:
      "hallo hi hey moin servus danke dankeschön dank ok okay ja tschüss ciao",
    with: "vielen sehr bitte gerne gern auch ihnen euch",
  },
  french: {
    greetings: "bonjour salut coucou bonsoir merci ok oui",
    with: "beaucoup vous toi à",
  },
  spanish: {
    greetings: "hola gracias ok sí adiós",
    with: "muchas muchísimas muy a usted",
  },
};

/** Each language's words, as the Brain folds and cuts a message's (words.ts `sequenceOf`). */
const languages = Object.values(phaticWords).map(
  ({ greetings, with: going }) => ({
    greetings: new Set(sequenceOf(greetings)),
    going: new Set(sequenceOf(going)),
  })
);

// Whole replies only. A greeting or thanks alongside a refusal never
// turns it into acceptance. Fold them as we do the question (sí / si,
// oké / oke, D’accord / D'accord).
const replies = (phrases: string[]) =>
  new Set(phrases.map((phrase) => sequenceOf(phrase).join(" ")));

const affirmatives = replies([
  "yes",
  "yeah",
  "yep",
  "yup",
  "ok",
  "okay",
  "sure",
  "please",
  "go ahead",
  "yes please",
  "yes thanks",
  "yes thank you",
  "sure please",
  "please do",
  "ok please",
  "ja",
  "graag",
  "ja graag",
  "oké",
  "okee",
  "doe maar",
  "ja bedankt",
  "bitte",
  "gern",
  "gerne",
  "ja bitte",
  "ja gern",
  "ja gerne",
  "ja danke",
  "oui",
  "oui merci",
  "d'accord",
  "oui d'accord",
  "s'il vous plaît",
  "oui s'il vous plaît",
  "sí",
  "vale",
  "por favor",
  "claro",
  "sí por favor",
  "sí gracias",
  "claro que sí",
]);

const refusals = replies([
  "no",
  "no thanks",
  "no thank you",
  "nee",
  "nee bedankt",
  "nee dank je",
  "nein",
  "nein danke",
  "non",
  "non merci",
  "no gracias",
]);

/**
 * A bare acknowledgement may accept an offer. Other pleasantries skip
 * recall even after a question. Exact searches, including a phrase in
 * quotes, always keep their ordinary meaning.
 */
export const phaticKind = (
  message: string
): "affirmative" | "other" | undefined => {
  if (exactsOf(message).length > 0) {
    return undefined;
  }
  const words = sequenceOf(message);
  const reply = words.join(" ");
  if (affirmatives.has(reply)) {
    return "affirmative";
  }
  if (
    refusals.has(reply) ||
    languages.some(
      ({ greetings, going }) =>
        words.some((word) => greetings.has(word)) &&
        words.every((word) => greetings.has(word) || going.has(word))
    )
  ) {
    return "other";
  }
  return undefined;
};
