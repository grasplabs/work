// The bounds a synced item's fields keep, and what a sync's cursor and
// place may be, stated once for the connector's isolate (runtime/connector's
// brain-item.ts and event.ts), connect and core (sync.ts). It imports
// nothing: every connector that syncs bundles it, and evaluates it each
// time an isolate loads.

/**
 * The bounds an item's fields keep, so no vendor's value can make an item
 * unbounded. `@grasp-os/runtime/connector` fits every item a sync
 * answers to them (`fitBrainItem`): a title is cut, a part that
 * doesn't fit is left out.
 */
export const syncItemLimits = {
  /** An ID: of an item, an account, a group or a domain. */
  idLength: 1024,
  versionLength: 1024,
  titleLength: 1024,
  toAddresses: 50,
  attendees: 80,
  linkLength: 2048,
  /** A page can list many private facts without reading their content. */
  aboutBytes: 64 * 1024,
  contentTypeLength: 255,
} as const;

/** Refresh stored mail and event content on the next provider listing. */
export const syncFactVersion = "v3";

/** Invitation answers common to the calendar providers. */
export const syncResponses = [
  "organizer",
  "accepted",
  "tentative",
  "declined",
  "pending",
] as const;

/**
 * Longest cursor: a position goes into a request's URL, and connect's
 * places' cursors have the same bound (`placesLimits.cursorLength`).
 */
const cursorMaxLength = 2048;

const cursorCharacters = /^[\w.~=+!*-]+$/u;

/**
 * Whether `value` is a cursor: a provider's position (a history ID, a page
 * token, a sync token), as the connector writes it, never a link. Its
 * alphabet has no `/`, `?`, `#`, `%` or `:`, so it can't name a host, a
 * path or a query of its own; the connector builds every request itself.
 */
export const isSyncCursor = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= cursorMaxLength &&
  cursorCharacters.test(value);

/** Longest name of a sync's place. */
const placeMaxLength = 256;

/**
 * One path segment's characters: none that can step out of it, and no
 * control character (`\p{Cc}`).
 */
const placeCharacters = /^[^/\\?#%;:\p{Cc}]+$/u;

/**
 * Whether `value` is a place a sync reads of the connection's own account,
 * as its connector lists it (a mail folder's ID): one path segment,
 * nothing that can step out of one, not `.` or `..`, and never `own`,
 * which names the whole account.
 */
export const isSyncPlace = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= placeMaxLength &&
  value.isWellFormed() &&
  placeCharacters.test(value) &&
  value !== "." &&
  value !== ".." &&
  value !== "own";
