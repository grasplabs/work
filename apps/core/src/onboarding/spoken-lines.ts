// How Stephen's lines are said (speech.ts). What the voice was asked to
// say is noted by the onboarding's store by its cache key, as it is asked
// (the store's `speechOnLink` and `speechForAdmin`), and erasing anything
// of an interview takes all of it out of the cache (GRA-368, GRA-1897).

/**
 * The accent a language's lines are steered to. ElevenLabs takes one code
 * for Dutch, "nl", for the Netherlands and Flanders alike, so a line could
 * come out Flemish, and the speech cache then kept that one take for
 * everyone. An accent tag, which ElevenLabs's expressive models follow and
 * never say, holds Stephen to the Netherlands. Only an accent, never a
 * tone: tone tags made his lines jump from one delivery to the next.
 */
const accents: Readonly<Record<string, string>> = {
  nl: "[Netherlands Dutch accent]",
};

/**
 * What the voice is sent: the line, led by its language's accent tag
 * (`accents`), whatever tone it was asked in. An emotion tag per line
 * (https://docs.mistral.ai/studio/audio/text-to-speech/emotion-tags) gave
 * each line of Stephen's a delivery of its own, so his lines jumped from
 * one tone to the next, and in Dutch pulled them toward English. Untagged
 * otherwise, the voice takes the emotion from the words.
 */
export const spokenOf = (text: string, language: string): string => {
  const accent = accents[language];
  return accent === undefined ? text : `${accent} ${text}`;
};

/**
 * The words of a line as the page shows them: those the voice timed,
 * less the accent tag `spokenOf` put in front, which is never said.
 */
export const shownWordsOf = <Word extends { text: string }>(
  words: readonly Word[],
  language: string
): Word[] => {
  const accent = accents[language];
  if (accent === undefined) {
    return [...words];
  }
  const tagWords = accent.split(" ").length;
  const tag = words
    .slice(0, tagWords)
    .map((word) => word.text)
    .join(" ");
  return tag === accent ? words.slice(tagWords) : [...words];
};
