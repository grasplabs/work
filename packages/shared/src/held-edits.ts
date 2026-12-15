import { z } from "zod";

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
