// Whether a chat's message is phatic: a greeting, thanks or an
// acknowledgement and nothing else ("Thanks!", "Dank je wel", "Merci
// beaucoup !", "ok"). The recall before a question skips such a message
// whole (turn-recall.ts): no question embedded, no store asked, no
// analysis waited for. Only the turn's own recall: a search someone
// writes (the agent's, an App's, a workflow's) is searched as written.
//
// Strict on purpose. A word that can be what a question is about (a
// subject, a time, a name, a business term: "work", "tag", "Dale",
// "fine", "tomorrow", "Top", "Prima") is on no list, so a message holding
// one is searched as any other; a message this misses is searched too,
// and the Brain's floor for meaning still applies. An incomplete list
// fails safe.

/**
 * Per language, the words that make a message phatic (`greetings`: one
 * of them is needed), and the words that may go with them and say
 * nothing more (`with`), as written.
 */
const phaticWords = {
  english: {
    greetings:
      "hi hello hey hiya thanks thank thx cheers bye goodbye ok okay yes yeah yep yup welcome",
    // "you", and the halves of the contractions it is cut into ("you're",
    // "you'll", "you've"), as a message's words are cut.
    with: "you u ya re ll ve so very much again too please oh ah all",
  },
  dutch: {
    greetings:
      "hoi hallo hey hee doei bedankt dank dankjewel dankuwel thanks ok oke okee ja goedemorgen goedemiddag goedenavond ziens",
    with: "je jij u wel heel erg hartelijk zeer allemaal alsjeblieft alstublieft graag tot",
  },
  german: {
    greetings:
      "hallo hi hey moin servus danke dankeschon dank ok okay ja tschuss ciao",
    // "schon" as "schön" is written once folded.
    with: "vielen schon sehr bitte gerne gern auch dir ihnen euch",
  },
  french: {
    greetings: "bonjour salut coucou bonsoir merci ok oui revoir",
    with: "beaucoup tres au a vous toi",
  },
  spanish: {
    greetings: "hola gracias ok si adios chao",
    with: "muchas muchisimas muy a ti usted todos",
  },
};

/** `text` folded as the lists are: lowercase, without accents. */
const folded = (text: string): string =>
  text.normalize("NFKD").replaceAll(/\p{M}/gu, "").toLowerCase();

/** `text`'s words, folded, cut at anything that isn't a letter or digit. */
const wordsIn = (text: string): string[] =>
  folded(text).match(/[\p{L}\p{N}]+/gu) ?? [];

const greetings: ReadonlySet<string> = new Set(
  Object.values(phaticWords).flatMap(({ greetings: words }) => wordsIn(words))
);

const going: ReadonlySet<string> = new Set(
  Object.values(phaticWords).flatMap(({ with: words }) => wordsIn(words))
);

/**
 * Whether `message` is phatic (above): it holds a greeting, thanks or an
 * acknowledgement, and every other word of it goes with one.
 */
export const isPhatic = (message: string): boolean => {
  const words = wordsIn(message);
  return (
    words.some((word) => greetings.has(word)) &&
    words.every((word) => greetings.has(word) || going.has(word))
  );
};
