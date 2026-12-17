// The bounds a synced item's fields keep, stated once for the connector's
// isolate (runtime/connector's brain-item.ts), connect and core
// (`syncItemSchema` in sync.ts). Plain values that import nothing: every
// connector that syncs bundles them, and evaluates them each time an
// isolate loads.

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
