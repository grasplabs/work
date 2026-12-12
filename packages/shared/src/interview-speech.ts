import type { SpokenWord } from "./voice.ts";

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

/** When each character of a line is said, in seconds, as ElevenLabs aligns it. */
export interface Alignment {
  characters: readonly string[];
  character_start_times_seconds: readonly number[];
  character_end_times_seconds: readonly number[];
}

const space = /^\s$/u;

/**
 * The words of a line ElevenLabs aligned, each a run of characters
 * between spaces, with when its first character starts and its last
 * ends, in whole ms. `undefined` when the alignment doesn't hold one time
 * of each kind for every character.
 */
export const alignedWordsOf = ({
  characters,
  character_start_times_seconds: starts,
  character_end_times_seconds: ends,
}: Alignment): SpokenWord[] | undefined => {
  if (
    starts.length !== characters.length ||
    ends.length !== characters.length
  ) {
    return undefined;
  }
  const words: SpokenWord[] = [];
  let word: { text: string; start: number; end: number } | undefined;
  const close = (): void => {
    if (word !== undefined) {
      words.push({
        text: word.text,
        startMs: Math.round(word.start * 1000),
        endMs: Math.round(word.end * 1000),
      });
      word = undefined;
    }
  };
  for (const [at, character] of characters.entries()) {
    const start = starts[at] ?? 0;
    const end = ends[at] ?? start;
    if (space.test(character)) {
      close();
    } else if (word === undefined) {
      word = { text: character, start, end };
    } else {
      word.text += character;
      word.end = end;
    }
  }
  close();
  return words;
};
