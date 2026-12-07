// Whether a chat's message is phatic: a greeting, thanks or an
// acknowledgement and nothing else ("Thanks!", "Dank je wel", "Merci
// beaucoup !", "ok"). The recall before a question skips such a message
// whole (turn-recall.ts): no question embedded, no store asked, no
// analysis waited for. Only the turn's own recall: a search someone
// writes (the agent's, an App's, a workflow's) is searched as written.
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

import { exactsOf } from "@grasp-os/brain-next/exact";
import { sequenceOf } from "@grasp-os/brain-next/words";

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

/**
 * Whether `message` is phatic (above): in one language, it holds a
 * greeting, thanks or an acknowledgement, and every other word of it
 * goes with one. Never a message with a part the Brain finds as written
 * (exact.ts `exactsOf`: a quoted phrase, an ID, a date): `"thank you"`
 * in quotes asks for the passages holding that phrase.
 */
export const isPhatic = (message: string): boolean => {
  if (exactsOf(message).length > 0) {
    return false;
  }
  const words = sequenceOf(message);
  return languages.some(
    ({ greetings, going }) =>
      words.some((word) => greetings.has(word)) &&
      words.every((word) => greetings.has(word) || going.has(word))
  );
};
