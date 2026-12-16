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

// A forged approval can name any path, even one the card never drew.
// Only these exact text fields can change. Matching a leaf name alone
// would also allow e.g. recipients[0].title or options.body. A connector's
// display labels and paths are not authority to change its arguments.
const textPath = z.union([
  z.tuple([
    z.enum([
      "subject",
      "body",
      "title",
      "summary",
      "description",
      "notes",
      "location",
    ]),
  ]),
  z.tuple([z.literal("message"), z.literal("subject")]),
  z.tuple([z.literal("body"), z.literal("content")]),
  z.tuple([z.literal("message"), z.literal("body"), z.literal("content")]),
  z.tuple([z.literal("location"), z.literal("displayName")]),
]);

/** The card offers exactly the paths both approval boundaries accept. */
export const editablePath = (path: readonly string[]): boolean =>
  textPath.safeParse(path).success;

/** A single edit cannot be larger than the entire connector input. */
export const maxCallInputBytes = 64 * 1024;

export const heldEditsSchema = z
  .array(
    z.strictObject({
      path: inputPathSchema.refine(editablePath),
      text: z.string().max(maxCallInputBytes),
    })
  )
  .min(1)
  .max(16)
  .refine(
    (edits) =>
      new Set(edits.map(({ path }) => JSON.stringify(path))).size ===
      edits.length
  );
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
    if (!editablePath(path)) {
      return undefined;
    }
    edited = withText(edited, path, text);
  }
  return edited === undefined ? undefined : JSON.stringify(edited);
};
