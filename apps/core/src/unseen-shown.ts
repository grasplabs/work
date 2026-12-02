import { codePointEscape, unseenClass } from "@grasp-os/shared/chat";

// What the chat's model reads, and its person is shown of the same step,
// of text a run handed over (code-mode.ts `describeRun`): characters
// nobody sees as text (`unseenClass`) let text from outside carry what a
// model reads and a person reviewing it can't, an instruction spelt in
// tag characters, bytes in a run of variation selectors, an address a
// bidi override draws backwards. So each shows as an escape of its code
// point, `\u{E0041}`, as a card shows what a person confirms
// (`shownVisibly`): nothing is dropped, and what is shown is all there
// is. Kept as it is only what text people read needs: a standard emoji
// whole (Unicode's recommended sequences, `RGI_Emoji`: its joiners,
// selectors and a flag's tags), and, one at a time, a character a
// language puts between letters: a joiner (`Join_Control`: Persian,
// Hindi, an emoji Unicode doesn't list yet), a variation selector after
// what it varies (`Variation_Selector`: an ideograph's form, an emoji's
// look), a soft hyphen, a zero-width space where Thai breaks a line, and
// a direction mark (left-to-right, right-to-left, Arabic letter) in
// right-to-left text. Never a tag character outside a flag, nor a bidi
// control that reorders what is drawn (embeddings, overrides, isolates):
// those show always. Two such characters side by side are no text's,
// and both show. A backslash that would start an escape shows as one too
// (`\u{5C}`), so a written escape never looks like a hidden character.

/** A character nobody sees as text; a tab and a line break are text. */
const unseen = String.raw`[[${unseenClass}]--[\t\n\r]]`;

/** What a language may put between letters, one at a time. */
const betweenLetters = String.raw`[\p{Join_Control}\p{Variation_Selector}\u{AD}\u{200B}\u{200E}\u{200F}\u{61C}]`;

/**
 * Text people read that holds a character nobody sees (`kept`), else one
 * nobody sees, or a backslash before `u{`. The `v` flag reads `RGI_Emoji`
 * and takes a class from a class; workerd has it.
 */
const unseenOrEscape = new RegExp(
  String.raw`(?<kept>\p{RGI_Emoji}|(?<!${unseen})${betweenLetters}(?!${unseen}))|\\(?=u\{)|${unseen}`,
  "gv"
);

/** `text` as the model reads it and its person is shown it: see above. */
export const unseenShown = (text: string): string =>
  text.replaceAll(
    unseenOrEscape,
    (character: string, kept: string | undefined) =>
      kept === undefined ? codePointEscape(character) : character
  );

/** `value` with each text in it, its keys too, as {@link unseenShown} shows it. */
const shownIn = (value: unknown): unknown => {
  if (typeof value === "string") {
    return unseenShown(value);
  }
  if (Array.isArray(value)) {
    return value.map(shownIn);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        unseenShown(key),
        shownIn(item),
      ])
    );
  }
  return value;
};

/**
 * `value`, a JSON value, with each text in it, its keys too, as
 * {@link unseenShown} shows it: of the same shape, only its texts change.
 */
export const unseenShownIn = <Value>(value: Value): Value =>
  // SAFETY: `shownIn` keeps a value's shape and turns each string into a string.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  shownIn(value) as Value;
