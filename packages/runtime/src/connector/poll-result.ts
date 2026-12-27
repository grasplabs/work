import { syncItemLimits } from "@grasp-os/shared/sync-limits";
import { z } from "zod";

import { eventNameSchema } from "./manifest.ts";
import type { EventManifest } from "./manifest.ts";
import {
  droppedEventsMetaKey,
  droppedIdsMetaKey,
  isEventTimestamp,
  maxEventCursorBytes,
  maxEventDataBytes,
  maxEventIdLength,
  maxPollEvents,
  utf8Bytes,
} from "./protocol.ts";
import type { syncModes } from "./protocol.ts";

// What a connector answers to a poll of its events or a page of a sync, as
// connect takes it: never the isolate's word for it.

/** An event's cursor, opaque: at most `maxEventCursorBytes`. */
const eventCursorSchema = z
  .string()
  .min(1)
  .refine((cursor) => cursor.isWellFormed(), "Not well-formed text")
  .refine(
    (cursor) => utf8Bytes(cursor) <= maxEventCursorBytes,
    `At most ${maxEventCursorBytes} bytes`
  );

/**
 * What a connector answers to `events/poll`, as connect takes it: never
 * the isolate's word for it. At most `maxPollEvents` events, each with
 * its ID (its record's version in it), the polled event's name, when it
 * happened and its data, an object of at most `maxEventDataBytes` of
 * JSON; and where the next poll goes on from, which a connector always
 * names (none of Grasp's events is without replay). `hasMore` asks to be
 * polled again at once, which connect does at its next sync.
 *
 * Beyond this schema, connect checks (its events/declared-events.ts) that each
 * event's `name` is the one it polled, and that a poll from a null cursor
 * answered no events, `hasMore` or `truncated` (no backfill). It looks an
 * event up by name with `Object.hasOwn`, never as a plain object's key.
 * `truncated: true` may come with events: those after the skip, which it
 * passes on, recording the gap. Each event's `data` is checked against
 * the payload the event declares by the connector's own server
 * (event.ts), not again by connect. That server leaves out an occurrence
 * that isn't what its event declares, alone, and says in `_meta` how many
 * it left out (`droppedEventsMetaKey`), always: no more than the poll
 * answered with those it kept, which connect records.
 */
export const eventPollResultSchema = z
  .strictObject({
    resultType: z.literal("complete"),
    events: z
      .array(
        z.strictObject({
          eventId: z.string().min(1).max(maxEventIdLength),
          name: eventNameSchema,
          timestamp: z
            .string()
            .refine(isEventTimestamp, "Not an RFC 3339 time"),
          data: z
            .record(z.string(), z.json())
            .refine(
              (data) => utf8Bytes(JSON.stringify(data)) <= maxEventDataBytes,
              `At most ${maxEventDataBytes} bytes of JSON`
            ),
        })
      )
      .max(maxPollEvents),
    cursor: eventCursorSchema,
    hasMore: z.boolean(),
    truncated: z.boolean(),
    _meta: z.strictObject({
      [droppedEventsMetaKey]: z.number().int().nonnegative(),
    }),
  })
  .refine(
    (result) =>
      result.events.length + result._meta[droppedEventsMetaKey] <=
      maxPollEvents,
    `At most ${maxPollEvents} events, those left out with those kept`
  );
export type EventPollResult = z.infer<typeof eventPollResultSchema>;

/** A record's ID, as a sync's page names it: the vendor's own. */
const recordIdSchema = z
  .string()
  .min(1)
  .max(syncItemLimits.idLength)
  .refine((id) => id.isWellFormed(), "Not well-formed text");

/** A page of a sync, as `syncPollResultSchemaOf` takes one from any poll. */
const syncPageSchema = z
  .strictObject({
    resultType: z.literal("complete"),
    records: z
      .array(
        z
          .record(z.string(), z.json())
          .refine(
            (record) => recordIdSchema.safeParse(record.id).success,
            "Each record names its `id`"
          )
          .refine(
            (record) => utf8Bytes(JSON.stringify(record)) <= maxEventDataBytes,
            `At most ${maxEventDataBytes} bytes of JSON`
          )
      )
      .max(maxPollEvents),
    deleted: z.array(recordIdSchema).max(maxPollEvents),
    cursor: eventCursorSchema,
    hasMore: z.boolean(),
    _meta: z.strictObject({
      [droppedEventsMetaKey]: z.number().int().nonnegative(),
      [droppedIdsMetaKey]: z.array(recordIdSchema).max(maxPollEvents),
    }),
  })
  .refine(({ records, deleted, _meta }) => {
    const ids = [
      ...records.map(({ id }) => id),
      ...deleted,
      ..._meta[droppedIdsMetaKey],
    ];
    return new Set(ids).size === ids.length;
  }, "Each record's ID once in a page: answered, deleted or left out")
  .refine(
    ({ _meta }) =>
      _meta[droppedEventsMetaKey] >= _meta[droppedIdsMetaKey].length,
    "Every record named as left out is counted"
  )
  .refine(
    (result) =>
      result.records.length +
        result.deleted.length +
        result._meta[droppedEventsMetaKey] <=
      2 * maxPollEvents,
    `At most ${maxPollEvents} records and as many deleted IDs, those left out with those kept`
  );

/**
 * What a connector answers to `events/poll` of a sync (`sync: true`) in
 * `mode` from `cursor`, as connect takes it. At most `maxPollEvents`
 * records, each an object with its `id`, of at most `maxEventDataBytes`
 * of JSON; at most as many IDs of records gone (only explicit refusals
 * for Brain items in a listing, as the manifest allows); the
 * checkpoint the next poll goes on from, as its `cursor`, which with
 * `hasMore` is another than `cursor`; how many records the connector's
 * server left out (`droppedEventsMetaKey`), and the IDs of those it could
 * name (`droppedIdsMetaKey`). Each ID once in all, as a page says one
 * thing of each record.
 *
 * This checks a page's shape, its IDs and its sizes, never the isolate's
 * word for them. Each record was checked against the record the sync
 * declares only inside the isolate (event.ts), which connect doesn't
 * trust: whoever keeps the records (GRA-2451) checks each against the
 * sync's declared record (its manifest's `contract.payload`) before the
 * Brain keeps it.
 *
 * What the reader does beyond applying a page is `isWhole`'s to say.
 * A failed poll whose error's `data.code` is `restart` says its
 * checkpoint can't be gone on from: the next poll is a listing from null.
 * The reader counts the restarts and backs off between them. A listing
 * whose page leads back to a checkpoint it already reached fails the
 * source, as the server can't tell (connect's sync/sync-index.ts refuses such
 * a page). So does a second `restart` before a page of changes was read
 * since the first, as the checkpoint a listing ends with may expire
 * before it is read; the reader then starts over only hourly until
 * changes are read.
 */
export const syncPollResultSchemaOf = ({
  mode,
  cursor,
  record,
}: {
  mode: (typeof syncModes)[number];
  cursor: string | null;
  record?: EventManifest["record"];
}) =>
  syncPageSchema
    .refine(
      ({ deleted }) =>
        mode === "changes" || record === "brainItem" || deleted.length === 0,
      "Only a Brain listing can report explicit item refusals"
    )
    .refine(
      (result) => !result.hasMore || result.cursor !== cursor,
      "More comes from another checkpoint than the one polled"
    );
export type SyncPollResult = z.infer<typeof syncPageSchema>;

/**
 * Whether a sync's page, read in `mode`, said all it read, so its reader
 * need do nothing but apply it: keep its records, delete its deleted IDs,
 * and in a listing count its records and the IDs it names as left out
 * (`droppedIdsMetaKey`) as seen when the listing ends, so that end never
 * deletes them. One that didn't left records out (`droppedEventsMetaKey`,
 * `droppedIdsMetaKey`):
 *
 * - In a listing, a record named as left out is kept as the reader has
 *   it, never deleted, and that alone leaves the page whole. A page that
 *   left out more than it names left out one nobody can tell: the reader
 *   keeps "this listing left out a record it couldn't name" beside its
 *   checkpoint until the listing ends, and that end deletes nothing.
 * - In changes, any record left out, named or not, and any deleted entry
 *   that wasn't an ID, may leave the reader's records stale past the new
 *   checkpoint, which never reads that change again: the reader applies
 *   the page, keeps the named records as it has them, and schedules a new
 *   listing.
 */
export const isWhole = (
  page: SyncPollResult,
  mode: (typeof syncModes)[number]
): boolean =>
  mode === "listing"
    ? page._meta[droppedEventsMetaKey] === page._meta[droppedIdsMetaKey].length
    : page._meta[droppedEventsMetaKey] === 0;
