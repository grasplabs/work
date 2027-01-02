import { z } from "zod";

import { eventListenersMax } from "./connector-events.ts";
import type { OutboxedConnectorEvent } from "./connector-events.ts";
import { connectionIdSchema } from "./ids.ts";
import { eventTypeSchema, recordsChangedSchema } from "./workflows.ts";

/**
 * Every place of a shared connection an admin may pick to sync, as its
 * connector lists them: the sync they are of, and each place.
 */
export interface SharedSyncPlaces {
  feed: string;
  /**
   * Each place: its ID, its own name, what it is in (a library's site;
   * null for a shared drive), and whether it is picked. Names are whole.
   */
  choices: {
    place: string;
    title: string;
    within: string | null;
    picked: boolean;
  }[];
  /**
   * Every place picked now, those the listing doesn't show too: what a
   * save starts from, so it never drops a pick the page didn't show.
   */
  picks: string[];
}

/**
 * A shared connection's ID, as the Brain's groups and keys take it
 * (GRA-1831): well-formed, never "/" nor ":", and at most 170 characters,
 * so every key of what is kept of it fits a Brain source's id: the kind
 * `connected:` (10) and `<id>/<generation>/<SHA-256 in hex>` within 256,
 * a generation of up to 10 digits. Its group (`connection:` and it) fits
 * a Brain principal (256) too. Connect's IDs are far shorter.
 */
export const brainConnectionIdSchema = z
  .string()
  .min(1)
  .max(170)
  .refine(
    (id) => id.isWellFormed() && !(id.includes("/") || id.includes(":")),
    { message: "Not a connection's ID" }
  );

/** Connections per page, leaving room for each one's syncs in D1 and the RPC. */
export const brainConnectionsMax = 500;

/** Connection ranges use SQLite's binary order (UTF-8, hence code point order). */
export const compareBrainConnections = (
  left: string,
  right: string
): number => {
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    const difference = (left.codePointAt(i) ?? 0) - (right.codePointAt(i) ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return left.length - right.length;
};

/** Most syncs core names for the Brain at once (`syncBrainSources`). */
export const brainSyncsMax = 100;

/** Most places core names as dropped at once (`syncBrainSources`). */
export const brainDroppedMax = eventListenersMax;

/**
 * A place of a sync of a connection the Brain reads, as core keeps it: the
 * sync by its name (`feed`, as its picks are kept), not its type.
 */
export const brainPlaceSchema = z.strictObject({
  connectionId: connectionIdSchema,
  feed: z.string().min(1).max(64),
  place: z.string().max(256),
});

/** A place of a sync of the Brain's (`brainPlaceSchema`). */
export type BrainPlace = z.infer<typeof brainPlaceSchema>;

/** Passed back unchanged until adjacent ranges have circled back to the start. */
const brainSyncProgressSchema = z.strictObject({
  start: connectionIdSchema.nullable(),
  after: connectionIdSchema.nullable(),
  startedAt: z.int().nonnegative(),
  left: z.int().nonnegative(),
  unstopped: z.array(z.string()).max(brainDroppedMax).nullable(),
});

/**
 * What the Brain reads (`syncBrainSources`), complete within one ID range
 * (after, through], null for an open end. Without a range the call covers
 * all IDs. Within it, the connections core reads into the Brain, by its
 * own rules (an audience, no erasure under way, not closed by a
 * disconnect), and the release syncs of Brain items it takes, each by its
 * type (`<connector>/<sync>`), the syncs it can apply. Connect reads only
 * those syncs on those connections, each only where its own rules let it
 * (its sync/brain-sources.ts): a sync core no longer names stops as one the release
 * no longer declares as the Brain's does. And the places core dropped and
 * hasn't erased yet (`dropped`): connect reads none of them at this call,
 * picked again or not, and stops its source there, its index erased, so
 * core erases a place only once connect reads it no more, and a place
 * picked again is read from nothing.
 */
export const brainSourcesSchema = z
  .strictObject({
    connections: z.array(connectionIdSchema).max(brainConnectionsMax),
    range: z
      .strictObject({
        after: connectionIdSchema.nullable(),
        through: connectionIdSchema.nullable(),
        progress: brainSyncProgressSchema.optional(),
      })
      .optional(),
    syncs: z.array(eventTypeSchema).max(brainSyncsMax),
    dropped: z.array(brainPlaceSchema).max(brainDroppedMax),
  })
  .refine(({ connections, dropped, range }) => {
    if (!range) {
      return true;
    }
    const { after, through, progress } = range;
    const covered = (id: string) =>
      (after === null || compareBrainConnections(id, after) > 0) &&
      (through === null || compareBrainConnections(id, through) <= 0);
    return (
      (progress === undefined || progress.after === after) &&
      (after === null ||
        through === null ||
        compareBrainConnections(after, through) < 0) &&
      connections.every(covered) &&
      dropped.every(({ connectionId }) => covered(connectionId))
    );
  });

/** What core names for the Brain (`brainSourcesSchema`). */
export type BrainSources = z.infer<typeof brainSourcesSchema>;

/** Most connections core may ask to delta-sync on demand (`syncBrainDelta`). */
export const brainDeltaConnectionsMax = 20;

/**
 * An on-demand poll of one person's own Brain sources (`syncBrainDelta`):
 * their mail and calendars when they ask Home to look again, or the next
 * page of their own drive's listing: wakes
 * quiet sources for those connections (never rate-limited or failing ones),
 * polls up to one page per eligible source within a tight time and request
 * budget, and returns the waiting Brain pages for those connections so core
 * can apply them immediately without touching any other person's or shared
 * sources.
 */
export const brainDeltaRequestSchema = z.strictObject({
  ownerUserId: z.string().min(1).max(128),
  connections: z.array(connectionIdSchema).max(brainDeltaConnectionsMax),
  syncs: z.array(eventTypeSchema).max(16),
  /**
   * Whether to read only while every source named is being listed from the
   * start: never its changes, nor its daily relist, which takes turns with
   * them and which a page tells as a listing too.
   */
  listing: z.boolean().optional(),
});

/** What core names for an on-demand personal Brain delta sync (`brainDeltaRequestSchema`). */
export type BrainDeltaRequest = z.infer<typeof brainDeltaRequestSchema>;

/** What connect answers `syncBrainDelta`: how many sources were polled and the waiting pages for those connections. */
export interface BrainDeltaResult {
  polled: number;
  pages: OutboxedConnectorEvent[];
  /** The connections of which not everything new was read just now. */
  behind: string[];
  /**
   * That nothing was asked of a vendor: listings alone were wanted (`listing`),
   * and no eligible source named is on one, or one named isn't.
   */
  notListing?: true;
  /**
   * That nothing was asked of a vendor: listings alone were wanted (`listing`),
   * and a named source or its connection is already paused or rate limited.
   */
  paused?: true;
  /** Whether a vendor, or a connection's pause, had a read wait: it asks to be called less. */
  limited?: boolean;
}

/**
 * The places connect says the Brain may read of one connection's sync
 * (`BrainSourcesHeld`), with their version, which only grows: a copy
 * follows only a version newer than its own.
 */
export interface BrainSyncPlaces {
  connectionId: string;
  feed: string;
  version: number;
  places: string[];
}

/** What a poll of every source of the Brain's that was due did. */
export interface BrainPolled {
  /** Whether it read them all, none left for the next as its requests, its time or the outbox's room ran out. */
  all: boolean;
  /** The connectors whose vendor, or a connection's pause, had a read wait, as their syncs' types start. */
  limited: string[];
  /**
   * How many pages of listings it asked vendors for, by the sync's type:
   * the daily relist's too, and those with nothing to tell core.
   */
  listings: Record<string, number>;
}

/**
 * What connect answers core's `syncBrainSources`, as it holds it once the
 * call's sources are started and stopped: the picks of each sync of picked
 * places core takes on each shared connection it names (`picks`, the
 * version of the connection's picks with them, connect's fact that core's
 * copy follows); the places of each sync of listed places core takes (a
 * mailbox's folders) on each personal connection it names, as connect's
 * last whole listing of them found them (`listed`, with that listing's
 * version; none before the first); and of the places core named as
 * dropped, those connect still reads (`held`: a stop that failed, tried
 * again at the next call); and, of the call that polls alone, what it polled
 * (`polled`).
 */
export interface BrainSourcesHeld {
  /** Present until the whole ID space has been reconciled. */
  next?: z.infer<typeof brainSyncProgressSchema>;
  picks: BrainSyncPlaces[];
  listed: BrainSyncPlaces[];
  held: { connectionId: string; feed: string; place: string }[];
  polled?: BrainPolled;
}

/**
 * Where one source of the Brain's stands at connect (`brainSyncStates`),
 * as connect keeps it: the connection, its provider, the sync (`feed`, as
 * core keeps it) and the place (`''` for the whole connection). Counts
 * and times alone (ms since the epoch), never what a vendor said: when
 * the latest of its failed reads in a row was (`failedAt`, null while
 * none); when its connection came to need connecting again
 * (`inactiveAt`, null while it doesn't), which connect counts as no
 * failed read of the source's; since when the vendor's rate limit has had it wait
 * (`limitedSince`); when it is read next (`pollAt`); and when the last
 * read began that took all the vendor had (`readAt`, null before the
 * first), with something new in it or not.
 * Never when its daily relist was due: connect keeps that in each
 * source's own index, and one answer for every source reads none of them.
 */
export interface BrainSyncState {
  connectionId: string;
  provider: string;
  feed: string;
  place: string;
  failedAt: number | null;
  inactiveAt: number | null;
  limitedSince: number | null;
  pollAt: number;
  readAt: number | null;
}

/**
 * Which stream of its source a page of the Brain's was read from, as its
 * parts say (`brainPagePartSchema`): a listing from the start
 * (`listing`), the daily relist included, which reads the source in full
 * again; the changes since the last page (`changes`); or what a finished
 * listing or relist didn't see, deleted (`deletions`). Connect deletes
 * what a listing didn't see itself, as `deletions` pages, so no listing's
 * end asks core to take out what it didn't name.
 */
export const brainPageStreams = ["listing", "changes", "deletions"] as const;

/**
 * The payload of an event of a page of the Brain's sources
 * (`takeBrainPages`): a part of the page (`records.changed`), with the
 * stream it was read from (`stream`), whether that stream has more
 * pages after this one (`more`), whether it ends a listing that saw
 * every record of its place (`complete`: connect's index deletes
 * what it didn't see; never an unconfirmed empty listing,
 * nor a relist that left out a record it couldn't name), and the source
 * that read it (`source`, connect's ID of it): a source started again at
 * a place, its index erased, is another, whose first listing names all
 * the place holds. A listing's end is always told: its last page, `more`
 * false, has at least one part, with no records where nothing it saw
 * changed.
 */
export const brainPagePartSchema = recordsChangedSchema.extend({
  stream: z.enum(brainPageStreams),
  more: z.boolean(),
  complete: z.boolean(),
  /** Named records left out of a drive page. Preserve existing copies only. */
  kept: recordsChangedSchema.shape.deleted.optional(),
  /** Start of the full listing that refreshed the reader check. */
  listedAt: z.int().nonnegative().optional(),
  source: z.uuid(),
});

/** A part of a page of the Brain's sources, as its event carries it. */
export type BrainPagePart = z.infer<typeof brainPagePartSchema>;
