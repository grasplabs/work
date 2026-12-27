import { z } from "zod";

import { isRecord } from "./json.ts";

// What a person may change on a held call's card before they approve it.
// The call waits as it was asked for; what they changed goes with their
// approval and runs in its place (connect's calls/pending.ts `editedBy`).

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

// A recipient edit replaces one entire list. An index, a similarly named
// nested field or a text edit on the same path must never reach dispatch.
const recipientPath = z.union([
  z.tuple([z.literal("to")]),
  z.tuple([z.literal("message"), z.literal("toRecipients")]),
]);

/** Map the native email card's declared To display path to its entire
 * editable field. Both the card and Connect require this exact mapping. */
export const recipientPathOf = (
  shown: readonly string[]
): readonly string[] | undefined => {
  const [first, second, third, fourth] = shown;
  if (shown.length === 1 && first === "to") {
    return shown;
  }
  if (
    shown.length === 4 &&
    first === "message" &&
    second === "toRecipients" &&
    third === "emailAddress" &&
    fourth === "address"
  ) {
    return [first, second];
  }
  return undefined;
};

export const recipientEmailSchema = z.email().max(254);
export const maxEditedRecipients = 50;
const recipientEdit = z.strictObject({
  path: inputPathSchema.refine((path) => recipientPath.safeParse(path).success),
  emails: z.array(recipientEmailSchema).min(1).max(maxEditedRecipients),
});

export const heldEditsSchema = z
  .array(
    z.union([
      z.strictObject({
        path: inputPathSchema.refine(editablePath),
        text: z.string().max(maxCallInputBytes),
      }),
      recipientEdit,
    ])
  )
  .min(1)
  .max(16)
  .refine(
    (edits) =>
      new Set(edits.map(({ path }) => JSON.stringify(path))).size ===
      edits.length
  );
export type HeldEdits = z.infer<typeof heldEditsSchema>;

const graphRecipient = z.strictObject({
  emailAddress: z.strictObject({ address: recipientEmailSchema }),
});

/** An empty, mixed or enriched list is never editable. The held value
 * must already have the shape the card reads at this particular path. */
export const recipientShape = (
  value: unknown,
  path: readonly string[]
): "single" | "list" | "graph" | undefined => {
  if (!recipientPath.safeParse(path).success) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    return path[0] === "to" && recipientEmailSchema.safeParse(value).success
      ? "single"
      : undefined;
  }
  if (value.length === 0) {
    return undefined;
  }
  if (path[0] === "to") {
    return value.every((item) => recipientEmailSchema.safeParse(item).success)
      ? "list"
      : undefined;
  }
  return value.every((item) => graphRecipient.safeParse(item).success)
    ? "graph"
    : undefined;
};

type Edit = HeldEdits[number];

const replacement = (value: unknown, edit: Edit): unknown => {
  if ("text" in edit) {
    return typeof value === "string" ? edit.text : undefined;
  }
  const { emails, path } = edit;
  const shape = recipientShape(value, path);
  if (shape === "single") {
    return emails.length === 1 ? emails[0] : undefined;
  }
  if (shape === "graph") {
    return emails.map((address) => ({ emailAddress: { address } }));
  }
  return shape === "list" ? emails : undefined;
};

/** Walk own properties only. An edit never creates a key or walks a list. */
const withEdit = (
  value: unknown,
  [name, ...rest]: readonly string[],
  edit: Edit
): unknown => {
  if (name === undefined) {
    return replacement(value, edit);
  }
  if (!isRecord(value) || !Object.hasOwn(value, name)) {
    return undefined;
  }
  const changed = withEdit(value[name], rest, edit);
  return changed === undefined ? undefined : { ...value, [name]: changed };
};

/** Apply the whole batch to the held JSON, or refuse it before the claim. */
export const editedInput = (
  input: string,
  edits: HeldEdits
): string | undefined => {
  const parsed = heldEditsSchema.safeParse(edits);
  if (!parsed.success) {
    return undefined;
  }
  let edited: unknown = JSON.parse(input);
  for (const edit of parsed.data) {
    edited = withEdit(edited, edit.path, edit);
    if (edited === undefined) {
      return undefined;
    }
  }
  return JSON.stringify(edited);
};
