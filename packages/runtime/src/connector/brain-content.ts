import { syncContentSchema } from "@grasp-os/shared/sync";
import { syncItemLimits } from "@grasp-os/shared/sync-limits";
import { z } from "zod";

import { maxContentBytes } from "./content.ts";
import {
  isEventTimestamp,
  maxEventDataBytes,
  maxEventIdLength,
  maxPollEvents,
  utf8Bytes,
} from "./protocol.ts";

// What connect takes as a sync of Brain items' content (brain-item.ts,
// event.ts `ContentDeclaration`): with Zod, which a connector's isolate
// never loads, so apart from what the isolate's SDK is built of.

/** A record's ID, as a content read names one. */
const recordIdSchema = z
  .string()
  .min(1)
  .max(maxEventIdLength)
  .refine((id) => id.isWellFormed(), "Not well-formed text");

/**
 * What a connector answers to `syncContentMethod` for `ids`, as connect
 * takes it, never on the isolate's word: each entry an ID asked for, each
 * once, with its content (shared/sync.ts `syncContentSchema`) or null, and
 * their content together at most `maxContentBytes` as JSON, the bound of a
 * sync's page (sync.ts `syncPageLimits.contentBytes`), the server having
 * answered one alone past it with none (`fitContents`). IDs not answered
 * are the Brain's to ask for again.
 */
export const syncContentResultSchemaOf = (ids: readonly string[]) =>
  z
    .strictObject({
      resultType: z.literal("complete"),
      contents: z
        .array(
          z.strictObject({
            id: recordIdSchema,
            content: syncContentSchema.nullable(),
          })
        )
        .max(ids.length),
    })
    .refine(({ contents }) => {
      const answered = contents.map(({ id }) => id);
      return (
        answered.every((id) => ids.includes(id)) &&
        new Set(answered).size === answered.length
      );
    }, "Only the IDs asked for, each once")
    .refine(
      ({ contents }) =>
        // The server weighs each content alone: the brackets and commas
        // of the list are past its bound.
        utf8Bytes(JSON.stringify(contents.map(({ content }) => content))) <=
        maxContentBytes + 2 * contents.length,
      `Their content together at most ${maxContentBytes} bytes of JSON`
    );
export type SyncContentResult = z.infer<
  ReturnType<typeof syncContentResultSchemaOf>
>;

/** One reader of a Brain item, as connect takes it (brain-item.ts `brainItemReader`). */
const readerSchema = z.union([
  z.strictObject({
    kind: z.enum(["account", "group", "tenant"]),
    id: z.string().min(1).max(syncItemLimits.idLength),
  }),
  z.strictObject({ kind: z.literal("link") }),
]);

/** One Brain item, as connect takes it (brain-item.ts `brainItem`). */
const brainItemSchema = z.strictObject({
  id: recordIdSchema,
  kind: z.enum(["mail", "file", "event"]),
  version: z.string().min(1).max(syncItemLimits.versionLength),
  changedAt: z.string().refine(isEventTimestamp, "Not an RFC 3339 time"),
  title: z.string().max(syncItemLimits.titleLength),
  readers: z.array(readerSchema).nullable(),
  changedBy: z.string().min(1).max(syncItemLimits.idLength).nullable(),
  partOf: recordIdSchema.nullable(),
});

/**
 * What a connector answers to `syncDetailsMethod` for a page's record IDs
 * `ids`, as connect takes it, never on the isolate's word: every ID asked
 * for, each once (one left out fails the page: silence is never "readers
 * unknown"), with readers in place of the page's, null for none known, or
 * none to keep the page's; and its children, Brain items each part of it
 * with an ID under its own (`${id}/…`), none of them a record of the page
 * or another's child, each within a record's bound, and with the page's
 * records at most a page's `maxPollEvents`.
 */
export const syncDetailsResultSchemaOf = (ids: readonly string[]) =>
  z
    .strictObject({
      resultType: z.literal("complete"),
      details: z
        .array(
          z.strictObject({
            id: recordIdSchema,
            readers: z.array(readerSchema).nullable().optional(),
            children: z.array(brainItemSchema),
          })
        )
        .length(ids.length),
    })
    .refine(({ details }) => {
      const answered = new Set(details.map(({ id }) => id));
      return (
        answered.size === ids.length && ids.every((id) => answered.has(id))
      );
    }, "Every ID asked for, each once")
    .refine(({ details }) => {
      const children = details.flatMap(({ id, children: parts }) =>
        parts.map((child) => ({ parent: id, child }))
      );
      const named = new Set([...ids, ...children.map(({ child }) => child.id)]);
      return (
        ids.length + children.length <= maxPollEvents &&
        named.size === ids.length + children.length &&
        children.every(
          ({ parent, child }) =>
            child.partOf === parent &&
            child.id.startsWith(`${parent}/`) &&
            utf8Bytes(JSON.stringify(child)) <= maxEventDataBytes
        )
      );
    }, "Each child part of its record, under its ID, once, within a record's bound and a page's");
export type SyncDetailsResult = z.infer<
  ReturnType<typeof syncDetailsResultSchemaOf>
>;
