import { z } from "zod";

import { isRecord } from "./json.ts";

// What a person may change on a held call's card before they approve it.
// The call waits as it was asked for; what they changed goes with their
// approval and runs in its place (connect's pending.ts `editedBy`).

/** Most property names in one path into a call's input. */
const maxInputPath = 16;

/** Where a call's input holds a value: property names from the top. */
export const inputPathSchema = z
  .array(z.string().min(1).max(128))
  .min(1)
  .max(maxInputPath)
  .readonly();

/** Most characters of one text a person puts in a held call's input. */
const maxEditedChars = 100_000;

/** Most texts one approval changes: far more than a card shows. */
const maxEdits = 16;

/**
 * The texts the person changed, each by where the input holds it and what
 * it says now: only a text the input already holds, never a list, a number
 * or a property of its own.
 */
export const heldEditsSchema = z
  .array(
    z.strictObject({
      path: inputPathSchema,
      text: z.string().max(maxEditedChars),
    })
  )
  .min(1)
  .max(maxEdits);
export type HeldEdits = z.infer<typeof heldEditsSchema>;

/**
 * `value` with the text at `path` now `text`: `undefined` when it holds no
 * text there, or only through a list, so an edit never adds a value nor
 * changes what kind one is.
 */
const withText = (
  value: unknown,
  [name, ...rest]: readonly string[],
  text: string
): unknown => {
  if (name === undefined) {
    return typeof value === "string" ? text : undefined;
  }
  if (!isRecord(value) || !Object.hasOwn(value, name)) {
    return undefined;
  }
  const changed = withText(value[name], rest, text);
  return changed === undefined ? undefined : { ...value, [name]: changed };
};

/**
 * A call's input, as JSON text, with every one of `edits` in it:
 * `undefined` when one fits no text it holds. What connect runs and what
 * the card shows of it are both made by this.
 */
export const editedInput = (
  input: string,
  edits: HeldEdits
): string | undefined => {
  let edited: unknown = JSON.parse(input);
  for (const { path, text } of edits) {
    edited = withText(edited, path, text);
  }
  return edited === undefined ? undefined : JSON.stringify(edited);
};
