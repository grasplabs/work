import type { InterviewLocale as Locale } from "../onboarding.ts";

/**
 * Stephen's words for each language: how he addresses someone, his small words and the
 * language's name. Who he is and how an interview goes are the ElevenLabs agent's own prompt.
 */

/** How Stephen speaks to someone in each language: the form of address the screens use, in plain words. */
export const SPEAKS: Record<Locale, string> = {
  en: "English.",
  nl: 'Dutch, in plain words anyone follows. Say "je". Dutch with English names of systems in it is normal: keep those names as they are. But never an English phrase of your own in a Dutch sentence: "out of ten" is "van de tien", "got it" is "helder".',
  de: 'German, in plain words. Say "Sie". Never an English phrase of your own in a German sentence: "out of ten" is "von zehn", "got it" is "verstanden".',
  fr: 'French, in plain words. Say "vous". Never an English phrase of your own in a French sentence: "out of ten" is "sur dix", "got it" is "compris".',
  es: 'Spanish from Spain, in plain words. Say "tú". Never an English phrase of your own in a Spanish sentence: "out of ten" is "de cada diez", "got it" is "entendido".',
};

/**
 * The small words he says before a question, in every language he speaks. They stand here in the
 * language itself: named in English only, an English one slipped into a Dutch line.
 */
const SMALL_WORDS: Record<Locale, string> = {
  en: '"Got it." "That\'s clear." "Right." "Okay."',
  nl: '"Helder." "Duidelijk." "Juist." "Oké."',
  de: '"Verstanden." "Alles klar." "Gut." "Okay."',
  fr: '"Compris." "C’est clair." "D’accord." "Très bien."',
  es: '"Entendido." "Está claro." "Vale." "De acuerdo."',
};

/** Where a text leaves room for his small words. */
const SMALL = "{small words}";

/** The language by its name, for where Stephen has to be told which one a thing is written in. */
export const NAMED: Record<Locale, string> = {
  en: "English",
  nl: "Dutch",
  de: "German",
  fr: "French",
  es: "Spanish",
};

/** Where a text of his leaves room for the language he speaks, as he is told to speak it and by its name: `inLanguage` fills them in. */
const LANGUAGE = "{language}";
export const NAME = "{language name}";

/** A text of his in a language: the language he speaks goes where the text leaves room for it. */
export const inLanguage = (text: string, locale: Locale): string =>
  text
    .replace(LANGUAGE, SPEAKS[locale])
    .replaceAll(NAME, NAMED[locale])
    .replaceAll(SMALL, SMALL_WORDS[locale]);
