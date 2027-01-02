import { z } from "zod";

/** Text starting and ending with something other than space. */
const unpadded = /^\S(?:.*\S)?$/su;

/**
 * The characters nobody sees as text, one class for every rule that reads
 * them: controls (line breaks among them), invisible formatting (bidi
 * overrides, zero-width characters, tag characters: Cf), private-use and
 * unassigned code points (Co, Cn), half a surrogate pair alone (Cs), and
 * what Unicode lists as drawn as nothing though it is no format character
 * (`Default_Ignorable_Code_Point`: variation selectors, which can carry a
 * byte each after a visible letter, Hangul fillers, the grapheme joiner).
 * Written once, as a regular expression's class, so the rules below can't
 * drift apart.
 */
const unseenClass = String.raw`\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Default_Ignorable_Code_Point}`;

/**
 * What a question or an option never holds outside a standard emoji
 * (`withoutStandardEmoji`): anything nobody sees as text (`unseenClass`) and the
 * line and paragraph separators, so it shows as the one line it reads as,
 * and can't pass for something the page itself shows.
 */
const notInAskLine = new RegExp(`[${unseenClass}\\p{Zl}\\p{Zp}]`, "u");

/**
 * A standard emoji (Unicode's recommended sequences: `RGI_Emoji`), its
 * selectors, skin tones, joiners and tags included: text people read, so a
 * line that asks something may hold one. What a person confirms before
 * it is sent (`shownVisibly`) shows every character nobody sees, inside
 * an emoji too.
 *
 * `RGI_Emoji` needs the `v` flag, which not every browser the web build
 * targets has (Chrome 111, Firefox 114 and 115, Safari 16.4 to 16.6 lack
 * it), so each pattern is built the first time it is asked for, never as
 * this module loads. Where it can't be built, it is `null` and no emoji
 * is taken out: an ask line holding one is refused, the stricter rule.
 */
let standardEmoji: RegExp | null | undefined;

/** One standard emoji and nothing else; `null` as `standardEmoji` is. */
let oneEmoji: RegExp | null | undefined;

/**
 * `source` with the `v` flag, from a string: the flag is newer than the
 * language level the App compiler type-checks this file at.
 */
const emojiPattern = (source: string, flags: string): RegExp | null => {
  try {
    return new RegExp(source, flags);
  } catch {
    return null;
  }
};

/** Finds every standard emoji; `null` as `standardEmoji` is. */
const everyEmoji = (): RegExp | null => {
  if (standardEmoji === undefined) {
    standardEmoji = emojiPattern(String.raw`\p{RGI_Emoji}`, "gv");
  }
  return standardEmoji;
};

/** Remove standard emoji before checking an ask line's other characters. */
const withoutStandardEmoji = (line: string): string => {
  const emoji = everyEmoji();
  return emoji === null ? line : line.replaceAll(emoji, "");
};

const ignorable = /\p{Default_Ignorable_Code_Point}/gu;

const emojiFormatting = /\u{200D}|\u{FE0F}/u;

/**
 * Drop invisible instructions, including bidi controls and Unicode tags.
 * Only a standard emoji can keep a joiner or emoji-style selector. Even
 * a flag loses its tags. Plain text and engines without an emoji matcher
 * drop every ignorable character.
 */
export const stripIgnorables = (
  text: string,
  mode: "plain" | "emoji"
): string => {
  const emoji =
    mode === "emoji" && emojiFormatting.test(text) ? everyEmoji() : null;
  if (emoji === null) {
    return text.replaceAll(ignorable, "");
  }
  let visible = "";
  let start = 0;
  for (const match of text.matchAll(emoji)) {
    visible += text.slice(start, match.index).replaceAll(ignorable, "");
    visible += match[0].replaceAll(ignorable, (point: string) =>
      emojiFormatting.test(point) ? point : ""
    );
    start = match.index + match[0].length;
  }
  return visible + text.slice(start).replaceAll(ignorable, "");
};

/** The most characters a reaction takes: over four times the longest standard emoji. */
export const chatReactionMax = 64;

/**
 * Whether `value` is one standard emoji and nothing else, as a reaction
 * is. Its length is checked first, here: a caller's own check may not
 * stop a text of megabytes from being matched.
 */
export const isOneEmoji = (value: string): boolean => {
  if (value.length === 0 || value.length > chatReactionMax) {
    return false;
  }
  if (oneEmoji === undefined) {
    oneEmoji = emojiPattern(String.raw`^\p{RGI_Emoji}$`, "v");
  }
  return oneEmoji?.test(value) ?? false;
};

/** A reaction, whoever gives it: one standard emoji, taken as it is or refused. */
export const reactionSchema = z
  .string()
  .max(chatReactionMax)
  .refine(isOneEmoji, { message: "One standard emoji and nothing else" });

/**
 * One character nobody sees as text (`unseenClass`), but a tab and a line
 * break, which are text: as a regular expression, for the `u` flag or the
 * `v` flag, which every rule that shows them builds on.
 */
export const unseenCharacter = String.raw`(?![\t\n\r])[${unseenClass}]`;

/**
 * A backslash before `u{`, which shows as an escape too (`\u{5C}`), so a
 * written escape never looks like a hidden character: as a regular
 * expression, for the `u` flag or the `v` flag.
 */
export const escapeStart = String.raw`\\(?=u\{)`;

/**
 * What a person sees of text that is sent as it is, which they confirm
 * before it goes (a held write's exact request or values, on a card in
 * Grasp or a chat app): every character nobody sees as text
 * (`unseenClass`) shown as an escape of its code point, `\u{200D}`; a tab
 * and a line break are text. So a title the model was steered to hide
 * something in shows what it holds, and is sent unchanged: only what is
 * shown is escaped. An ordinary emoji keeps its picture, its variation
 * selector shown beside it (`❤\u{FE0F}`).
 *
 * Every `\u{` in what is shown is such an escape: a backslash the text
 * itself has before `u{` is escaped too (`\u{5C}`), so a written escape
 * never looks like a hidden character, and no two texts look the same.
 * JSON's own escapes (`\\`, `\"`, `\n`) never start `u{`, and stay as
 * they are.
 */
const unseenOrEscape = new RegExp(`${escapeStart}|${unseenCharacter}`, "gu");

/** `character` as an escape of its code point, `\u{200D}`. */
export const codePointEscape = (character: string): string =>
  `\\u{${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`;

/** `text` as a person is shown it before it is sent as it is: see `unseenOrEscape`. */
export const shownVisibly = (text: string): string =>
  text.replaceAll(unseenOrEscape, codePointEscape);

/**
 * One line of plain text, as everything asked is: taken as written or
 * refused, never trimmed. The one rule for a line a person reads as what
 * it is, a workflow's title too (`workflowTitleSchema`).
 */
export const askLine = (max: number) =>
  z
    .string()
    .max(max)
    .regex(unpadded)
    .refine(
      (line) =>
        !notInAskLine.test(withoutStandardEmoji(line)) && line.isWellFormed(),
      {
        message:
          "One line of well-formed text, with no control or invisible formatting characters outside a standard emoji",
      }
    );
