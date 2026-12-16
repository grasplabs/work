import { z } from "zod";

import { connectionAudienceSchema, connectionPersonSchema } from "./connect.ts";
import { defineErrorFamily } from "./errors.ts";
import { syncItemLimits } from "./sync-limits.ts";

// Native sync (GRA-1758, GRA-1759): what one synced item is, whichever
// system it comes from. Connect reads a page of a source's changes with
// the connection's token, which never leaves it, in an isolate of the
// connection's own connector (`defineSync` in runtime/connector); core
// applies the page to the Brain and keeps the cursor. Nothing here names
// a provider: the Brain knows none.

/** What kind of thing an item is. */
export const syncItemKindSchema = z.enum(["mail", "file", "event"]);
export type SyncItemKind = z.infer<typeof syncItemKindSchema>;

/** A provider's ID of an item, an account, a group or a domain. */
const sourceIdSchema = z.string().min(1).max(syncItemLimits.idLength);

/**
 * Who may open an item, as the source lists it: one account, by its
 * verified email address, which the provider's sign-in vouches for; a
 * group; everyone in the source's organisation or domain, as the source
 * would show it to them in their own search; or whoever has a link to it.
 * The connection's provider and tenant say whose (core makes the
 * principals). A link counts for nobody: having it is no reason to find
 * the item in the Brain.
 */
export const syncReaderSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("account"), id: sourceIdSchema }),
  z.strictObject({ kind: z.literal("group"), id: sourceIdSchema }),
  z.strictObject({ kind: z.literal("tenant"), id: sourceIdSchema }),
  z.strictObject({ kind: z.literal("link") }),
]);
export type SyncReader = z.infer<typeof syncReaderSchema>;

/** An item's content: its text, or a file's bytes for core's extractor. */
export const syncContentSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string() }),
  z.strictObject({
    type: z.literal("file"),
    contentType: z.string().min(1).max(syncItemLimits.contentTypeLength),
    base64: z.base64(),
  }),
]);
export type SyncContent = z.infer<typeof syncContentSchema>;

// Facts travel with a private text read only. The record in a page is
// queued and hashed, so its schema must never include them.
const address = sourceIdSchema.lowercase();
const whenAndTitle = {
  at: z.iso
    .datetime({ offset: true })
    .max(64)
    .refine((value) => Number.isFinite(Date.parse(value))),
  title: z.string().max(syncItemLimits.titleLength),
};
export const syncAboutSchema = z.union([
  z.strictObject({
    ...whenAndTitle,
    thread: z.string().max(syncItemLimits.idLength),
    sent: z.boolean().nullable(),
    // Provider hints. A message may carry neither.
    inInbox: z.boolean().nullable().default(null),
    category: z
      .enum(["primary", "promotions", "updates", "forums", "social"])
      .nullable()
      .default(null),
    to: z.array(address).max(syncItemLimits.toAddresses),
    automated: z.boolean(),
    viaService: z.boolean().optional(),
    from: address.nullable(),
  }),
  z.strictObject({ ...whenAndTitle, pending: z.boolean() }),
]);
export type SyncAbout = z.infer<typeof syncAboutSchema>;

/**
 * One item of a page: one that is there, as it now is, or one that went
 * away (deleted, in the bin, unshared, or out of the connection's reach),
 * which stops answering.
 */
export const syncItemSchema = z.discriminatedUnion("gone", [
  z.strictObject({
    gone: z.literal(false),
    /** The provider's stable ID of the item in its source. */
    id: sourceIdSchema,
    kind: syncItemKindSchema,
    /**
     * Its change marker: the provider's version of it. Core keys each
     * version by it, so reading a page again changes nothing.
     */
    version: z.string().min(1).max(syncItemLimits.versionLength),
    /** When it last changed, as the provider says. */
    changedAt: z.iso.datetime({ offset: true }),
    title: z.string().max(syncItemLimits.titleLength),
    /**
     * Null when nothing of it is readable here: no text, or more than a
     * page holds. Core counts it as skipped.
     */
    content: syncContentSchema.nullable(),
    /** Null when the source's list couldn't be read whole: never guessed. */
    readers: z.array(syncReaderSchema).nullable(),
    /** The account ID of who changed it last, if the provider says. */
    changedBy: sourceIdSchema.nullable(),
    /**
     * For an attachment: the ID of the item it belongs to. A part follows
     * its item: an item read with its content comes with every part it has,
     * in the same page, so a part left out is no longer one of them; an
     * item without its content (names only, or passed over) keeps its
     * parts as they are, and a gone item takes them with it.
     */
    partOf: sourceIdSchema.nullable(),
  }),
  z.strictObject({
    gone: z.literal(true),
    id: sourceIdSchema,
    kind: syncItemKindSchema,
  }),
]);
export type SyncItem = z.infer<typeof syncItemSchema>;

/**
 * Longest cursor: a position goes into a request's URL, and connect's
 * places' cursors have the same bound (`placesLimits.cursorLength`).
 */
const cursorMaxLength = 2048;

/**
 * A cursor: a provider's position (a history ID, a page token, a sync
 * token), as the connector writes it, never a link. Its alphabet has no
 * `/`, `?`, `#`, `%` or `:`, so it can't name a host, a path or a query of
 * its own; the connector builds every request itself.
 */
export const syncCursorSchema = z
  .string()
  .max(cursorMaxLength)
  .regex(/^[\w.~=+!*-]+$/u, "Not a position");

/** One page of a source's changes, and where the next read goes on from. */
export const syncPageSchema = z.strictObject({
  items: z.array(syncItemSchema),
  cursor: syncCursorSchema,
  /** Whether more is there already: the next read is due at once. */
  more: z.boolean(),
});
export type SyncPage = z.infer<typeof syncPageSchema>;

/** The connection's own account: its mailbox, its own drive, its calendars. */
export const ownPlace = "own";

/**
 * The place of core's row that lists a sync's places (`listSyncPlaces`)
 * as work in the same queue as its pages: no place a sync lists can be
 * it, since a place never holds ":" (`syncPlaceSchema`).
 */
export const placesListing = ":places";

/**
 * One path segment's characters: none that can step out of it, and no
 * control character (`\p{Cc}`).
 */
const placePattern = /^[^/\\?#%;:\p{Cc}]+$/u;

/** A sync's name (`feed`), as a connector's manifest names it. */
export const syncFeedSchema = z
  .string()
  .regex(/^[a-z][a-z\d-]{0,63}$/u, "Not a sync's name");

/**
 * A place a sync reads of the connection's own account, as its connector
 * lists it (a mail folder's ID): one path segment, nothing that can step
 * out of one (`/ \ ? # % ; :` or a control character, `.` or `..`), and
 * never `own`, which names the whole account.
 */
export const syncPlaceSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(placePattern, "Not a place")
  .refine(
    (place) => place !== "." && place !== ".." && place !== ownPlace,
    "Not a place"
  );

/**
 * Places of a sync to read, each its own source with its own cursor, and
 * where the listing goes on (`cursor`): null once it is whole. Core puts
 * the reads of one listing together before it adds or drops a source.
 */
export const syncPlacesSchema = z.strictObject({
  places: z.array(syncPlaceSchema),
  cursor: syncCursorSchema.nullable(),
});
export type SyncPlaces = z.infer<typeof syncPlacesSchema>;

/**
 * A place of a shared connection an admin may pick for a sync (a shared
 * drive, a document library), as its connector lists what the connected
 * account can see: its ID, its own name, and the name of what it is in (a
 * library's site; null for a place in nothing else). Names are only ever
 * shown, whole: none is cut, so two places of one long-named site stay
 * apart.
 */
export const syncChoiceSchema = z.strictObject({
  place: syncPlaceSchema,
  title: z.string(),
  within: z.string().nullable(),
});
export type SyncChoice = z.infer<typeof syncChoiceSchema>;

/**
 * The places a sync of a shared connection can read (`places: "picked"`),
 * a read at a time: where the listing goes on (`cursor`), null once whole.
 */
export const syncChoicesSchema = z.strictObject({
  choices: z.array(syncChoiceSchema),
  cursor: syncCursorSchema.nullable(),
});
export type SyncChoices = z.infer<typeof syncChoicesSchema>;

/** What core asks connect for: the places of one connection's sync. */
export const syncPlacesRequestSchema = z.strictObject({
  connectionId: z.string().min(1).max(128),
  feed: syncFeedSchema,
  /** Where the listing goes on, from the last read's answer; null from the start. */
  cursor: syncCursorSchema.nullable(),
});
export type SyncPlacesRequest = z.input<typeof syncPlacesRequestSchema>;

/** What core asks connect for: one page of one source, from `cursor` on. */
export const syncPageRequestSchema = z.strictObject({
  connectionId: z.string().min(1).max(128),
  /** Which of the connector's syncs: `drive`, `gmail`, `calendar`. */
  feed: syncFeedSchema,
  /**
   * `own`; a place the connection's sync lists of its own account
   * (`listSyncPlaces`); or a place someone picked on a shared connection.
   */
  place: z.string().min(1).max(256),
  /** Null for the first listing. */
  cursor: syncCursorSchema.nullable(),
  /**
   * A names-only listing (core's daily pass over mail and calendar): from
   * the start, with list calls only, each item named by its ID and
   * version with no content and no readers, ending with nothing more and
   * never going on into the change feed.
   */
  names: z.boolean().optional(),
  /**
   * Those items alone, read in full as a page reads them, or `gone`: what
   * a names-only listing found unknown or held without content. At most
   * one per request a page may send (connect checks it, by the connector
   * kit's `connectorIsolateRequests`); the answer's cursor isn't used.
   */
  ids: z.array(sourceIdSchema).min(1).optional(),
});
export type SyncPageRequest = z.input<typeof syncPageRequestSchema>;

/**
 * What core asks connect for: the content of items a release's sync of
 * Brain items listed on a connection (runtime/connector's `brainItem`),
 * by their IDs, as the source's index holds them. At most as many as a
 * page may request (connect checks it, by the connector kit's
 * `syncPageLimits.requests`).
 */
export const syncContentRequestSchema = z.strictObject({
  connectionId: z.string().min(1).max(128),
  /** The sync, as connect names a declared one: `<connector>/<sync>`. */
  type: z.string().min(1).max(256),
  /** The place it reads, its read action's resource; empty for a sync of none. */
  place: z.string().max(256),
  ids: z.array(z.string().min(1).max(syncItemLimits.idLength)).min(1),
});
export type SyncContentRequest = z.input<typeof syncContentRequestSchema>;

/**
 * Core's word that it gave up on reading the content of `ids` of the page
 * of `sequence` it holds taken (connect's `withholdSyncRecords`).
 */
export const syncWithholdRequestSchema = syncContentRequestSchema.extend({
  sequence: z.number().int().nonnegative(),
});
export type SyncWithholdRequest = z.input<typeof syncWithholdRequestSchema>;

/**
 * A sync's places of a shared connection, for its admin to pick from: as
 * its connector lists them, each with whether it is picked.
 */
export const syncPlaceChoicesSchema = z.strictObject({
  /** The sync whose places these are, as picks name it. */
  feed: syncFeedSchema,
  choices: z.array(syncChoiceSchema.extend({ picked: z.boolean() })),
  /**
   * Every place picked for the sync now, those this listing doesn't show
   * too: what a save starts from (`pickSyncPlacesSchema`'s `from`).
   */
  picks: z.array(syncPlaceSchema),
  cursor: syncCursorSchema.nullable(),
});
export type SyncPlaceChoices = z.infer<typeof syncPlaceChoicesSchema>;

/**
 * Most bytes a set of picks takes as JSON: connect writes it as one value,
 * and D1 takes at most 2,000,000 bytes in a string
 * (https://developers.cloudflare.com/d1/platform/limits/).
 */
const picksMaxBytes = 2_000_000;

/**
 * The places of a shared connection a sync reads, as its admin picks them:
 * the whole set, replacing the one before, each once.
 */
export const syncPicksSchema = z
  .array(syncPlaceSchema)
  .refine((places) => new Set(places).size === places.length, {
    message: "A place picked twice",
  })
  .refine(
    (places) =>
      new TextEncoder().encode(JSON.stringify(places)).byteLength <=
      picksMaxBytes,
    { message: "More places than one write takes" }
  );

/**
 * What core asks connect for: the places the admin `person` may pick for a
 * sync of a shared connection, a read at a time from `cursor`. Without a
 * `feed`, the connection's one sync of picked places, whichever its
 * connector has: an admin's page knows no connector's syncs.
 */
export const syncPlaceChoicesRequestSchema = z.strictObject({
  person: connectionPersonSchema,
  connectionId: z.string().min(1).max(128),
  feed: syncFeedSchema.optional(),
  cursor: syncCursorSchema.nullable(),
});
export type SyncPlaceChoicesRequest = z.input<
  typeof syncPlaceChoicesRequestSchema
>;

/** What core asks connect for: the admin `person` picks a sync's places. */
export const pickSyncPlacesSchema = z.strictObject({
  person: connectionPersonSchema,
  connectionId: z.string().min(1).max(128),
  feed: syncFeedSchema,
  /**
   * The picks the admin's page started from (`SyncPlaceChoices.picks`):
   * refused (`sync.picks_changed`), with nothing changed, once another
   * change landed meanwhile, so a page left open never undoes one.
   */
  from: syncPicksSchema,
  places: syncPicksSchema,
  /**
   * The connection's audience the save was made under, as core
   * holds it: who will read everything in the places picked, whatever
   * the source's permissions (GRA-2207). For the save's audit event.
   */
  audience: connectionAudienceSchema,
});
export type PickSyncPlaces = z.input<typeof pickSyncPlacesSchema>;
export const syncErrors = defineErrorFamily({
  "sync.invalid": "That isn't a valid request to read a sync.",
  /** No such connection, or its connector has no such sync. */
  "sync.not_found":
    "This connection no longer exists, or can no longer be read this way.",
  /**
   * The provider refused the connection's access, or connect holds it as
   * needing connecting again: its person connects it again.
   */
  "sync.inactive":
    "This connection stopped working and needs to be connected again.",
  /**
   * The provider refused the whole service to the app Grasp connects with
   * (Google's API switched off in its OAuth client's project): the same
   * for every connection, and fixed where that client is set up, never by
   * connecting again (runtime/connector's `isServiceOff`). Grasp support
   * says what to switch on, hosted and on-prem, as for the rest of Grasp's
   * own OAuth set-up.
   */
  "sync.service_off":
    "This service isn't switched on for Grasp yet, so it couldn't be read. Connecting again won't fix it. Contact Grasp support.",
  /**
   * The provider refused the service because the company's own settings
   * there switched it off for Grasp (Drive's or Gmail's `domainPolicy`,
   * when the customer's Workspace admins switched its apps off): not the
   * connection's, so never fixed by connecting again, and not Grasp's own
   * switch (`sync.service_off`) either (runtime/connector's
   * `isOrgBlocked`).
   */
  "sync.org_blocked":
    "Your company's settings for this service don't allow Grasp to read it. Connecting again won't fix it. Ask whoever manages it at your company to allow Grasp.",
  /** Not the connection's own account or a place picked on it. */
  "sync.place_refused":
    "This isn't one of the places chosen for this connection.",
  "sync.picks_changed":
    "Someone else changed the chosen places. Look at them again.",
  "sync.unacknowledged":
    "Confirm who will be able to read everything in these places before you save.",
  "sync.not_shared":
    "You can choose places only on a connection shared with the company.",
  "sync.restart":
    "The source no longer knows that cursor: list it again from the start.",
  /** The provider is throttling reads; a sync run waits and reads again. */
  "sync.throttled":
    "The service is limiting how often Grasp can read it, so it couldn't be read just now. Try again in a few minutes.",
  "sync.provider_failed":
    "The service didn't respond, so it couldn't be read just now. Try again in a few minutes.",
});

/**
 * One sync core's sync run reads (GRA-1758): a connection whose connector
 * has a sync (`feed`), what kind of items it brings, and whether it reads
 * the whole account (`own`), places it lists of it (`listed`), or the
 * places an admin picked on a shared connection (`picked`), each place
 * its own source (`listSyncPlaces`). With what core needs to name the
 * items' readers: the connection's person (null for a shared one, which
 * has none), provider and tenant, and its own account as its items'
 * readers name it (`account`, as `PersonalConnection`'s; null when its
 * connector doesn't say how, or the provider didn't give or confirm it).
 */
export interface SyncSource {
  connectionId: string;
  ownerUserId: string | null;
  provider: string;
  tenant: string | null;
  account: string | null;
  feed: string;
  kind: SyncItemKind;
  places: "own" | "listed" | "picked";
}

/** A page of the sources there are to sync, and where the next page starts. */
export interface SyncSourcePage {
  sources: SyncSource[];
  /** The connection the next page starts after; null on the last page. */
  next: string | null;
}

/** What core asks for: the page of sync sources after `after`'s connection. */
export const syncSourcesRequestSchema = z.strictObject({
  after: z.string().min(1).max(128).nullable(),
});

/**
 * A person's own connection whose account the Brain may read, whatever
 * syncs its connector has: active, of a connector of the release for its
 * provider, its person's erasure not begun. With what core names its
 * items' readers by: its tenant, and its own account as its connector
 * says its items' readers name it (`ownReader`: the address the provider
 * confirmed for it at its last renewal, or its stable ID; null where the
 * provider didn't give or confirm it). One whose connector doesn't say is
 * none.
 */
export interface PersonalConnection {
  connectionId: string;
  ownerUserId: string;
  provider: string;
  tenant: string | null;
  account: string | null;
}

/** A page of the personal connections, and where the next page starts. */
export interface PersonalConnectionPage {
  connections: PersonalConnection[];
  /** The connection the next page starts after; null on the last page. */
  next: string | null;
}

/** What core asks for: the page of personal connections after `after`'s. */
export const personalConnectionsRequestSchema = z.strictObject({
  after: z.string().min(1).max(128).nullable(),
});
