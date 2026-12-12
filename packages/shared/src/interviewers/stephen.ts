import type { InterviewLocale as Locale } from "../onboarding.ts";

/**
 * Stephen's words for each language: how he addresses someone, his small words and the
 * language's name. Who he is and how an interview goes are the ElevenLabs agent's own prompt.
 */

/** How Stephen speaks to someone in each language: the form of address the screens use, in plain words. */
export const SPEAKS: Record<Locale, string> = {
  en: "English.",
  nl: 'Dutch, in plain words anyone follows. Say "je". Dutch with English names of systems in it is normal: keep those names as they are. But never an English phrase of your own in a Dutch sentence: "out of ten" is "van de tien", "got it" is "helder".',
  de: 'German, in plain words. Say "du", never "Sie". Never an English phrase of your own in a German sentence: "out of ten" is "von zehn", "got it" is "verstanden".',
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

/**
 * The three lines Stephen says word for word at the end of an interview, in each language: the
 * sentence his summary opens with, the question it ends on, and the goodbye, with `{name}` for
 * their first name. Core tells him only the interview's own (interview-context.ts): with all five
 * side by side in his prompt, he opened or closed English and German summaries in Dutch
 * (2026-12-12). The page knows his summary by its opening sentence (web summary-words.ts).
 */
export const CLOSING_LINES: Record<
  Locale,
  { opens: string; asks: string; goodbye: string }
> = {
  en: {
    opens: "Thank you, here is my summary.",
    asks: "Is that right, or would you like to change something?",
    goodbye:
      "Thank you, {name}. You can still change or delete anything on this link for seven days. Have a good week.",
  },
  nl: {
    opens: "Dank je, dit is mijn samenvatting.",
    asks: "Klopt dit, of wil je iets aanpassen?",
    goodbye:
      "Dank je wel, {name}. Je kunt via deze link nog zeven dagen alles aanpassen of verwijderen. Fijne week nog.",
  },
  de: {
    opens: "Danke, hier ist meine Zusammenfassung.",
    asks: "Stimmt das so, oder möchtest du etwas ändern?",
    goodbye:
      "Vielen Dank, {name}. Über diesen Link kannst du noch sieben Tage lang alles ändern oder löschen. Eine gute Woche noch.",
  },
  fr: {
    opens: "Merci, voici mon résumé.",
    asks: "Est-ce juste, ou voulez-vous changer quelque chose ?",
    goodbye:
      "Merci beaucoup, {name}. Vous pouvez encore tout modifier ou supprimer via ce lien pendant sept jours. Bonne semaine.",
  },
  es: {
    opens: "Gracias, este es mi resumen.",
    asks: "¿Es correcto, o quieres cambiar algo?",
    goodbye:
      "Muchas gracias, {name}. Puedes cambiar o borrar todo en este enlace durante siete días. Que tengas buena semana.",
  },
};

/** His goodbye in `locale` to someone by first name; without one, the thanks alone ("Thank you."). */
export const goodbyeTo = (locale: Locale, name: string): string =>
  name === ""
    ? CLOSING_LINES[locale].goodbye.replace(", {name}", "")
    : CLOSING_LINES[locale].goodbye.replace("{name}", name);
