import { z } from "zod";

/**
 * Whom a tool reaches: only the person it acts for (`own`: their mail,
 * their calendar, a draft in their mailbox), what the company keeps
 * together (`company`: a SharePoint library, a shared drive), or other
 * people (`others`: anything that reaches someone else, such as sending
 * an email), or what other people said where the person was
 * (`conversations`: their Teams chats, the transcripts of meetings they
 * were in). A tool that can reach further than its usual call says the
 * furthest: a drive tool that takes a person's OneDrive or a SharePoint
 * library is `company`.
 */
export const toolReaches = [
  "own",
  "company",
  "others",
  "conversations",
] as const;

export const toolReachSchema = z.enum(toolReaches);

export type ToolReach = z.infer<typeof toolReachSchema>;

/** The longest address a connector's spec may be read from. */
export const specUrlMaxLength = 2048;

/** The longest name of a spec's security scheme. */
export const specSchemeMaxLength = 256;

/** Printable ASCII without spaces: a spec scheme's name. */
export const specSchemePattern = /^[!-~]+$/u;

/**
 * Where a connector's OpenAPI spec was read from: an absolute HTTPS URL,
 * which a relative server in it is read against and its generated tools
 * record (connect's build holds them to it).
 */
export const specUrlSchema = z
  .url({ protocol: /^https$/u })
  .max(specUrlMaxLength);

/** The name of the security scheme a connector's spec was read for, as its generated tools record it. */
export const specSchemeSchema = z
  .string()
  .max(specSchemeMaxLength)
  .regex(specSchemePattern);

/** The most items a page read by offset may ask for: a page a model reads. */
export const specPageMost = 10_000;

// A name an object has of its own (`toString`) reads as it where an
// argument or a property is left out, and `prototype` is one of the keys a
// value's descriptor refuses (runtime's `unsafeKeys`, which shared can't
// import): none names a parameter or a list.
const specNameSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((name) => !(name in Object.prototype) && name !== "prototype", {
    message: "A name every object has can't name a parameter or a property.",
  });

/**
 * How an API whose spec doesn't say it answers its lists: the property of
 * an answer that holds them (`items`), and how a list's next page is asked
 * for, if it says. Either the query parameter that counts the pages from 1
 * (`page`), or two that skip a number of items and ask for at most a
 * number (`offset`, `limit`), of at most `most` items a page, as the API
 * documents it. Read by offset, a list takes the two where its operation
 * declares them, and `everyList` says the API takes them on every list,
 * where a spec documents them once and not on each operation.
 */
export const specListSchema = z.union([
  z.strictObject({ items: specNameSchema, page: specNameSchema.optional() }),
  z
    .strictObject({
      items: specNameSchema,
      offset: specNameSchema,
      limit: specNameSchema,
      most: z.int().min(1).max(specPageMost),
      everyList: z.literal(true).optional(),
    })
    .refine(({ offset, limit }) => offset !== limit, {
      message: "The offset and the limit are two parameters.",
    }),
]);

export type SpecList = z.infer<typeof specListSchema>;
