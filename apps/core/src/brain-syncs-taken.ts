import { syncFeedSchema } from "@grasp-os/shared/sync";

import type { brainSyncSources } from "./db/core/schema.ts";

// Which declared syncs of Brain items core takes, and how each places
// what it reads (brain-sync.ts): apart, so the Brain's reads can tell the
// syncs that route by readers (synced-pairs.ts) without the sync itself.

/** The kind of a synced item, as a person's steps name it. */
type Kind = NonNullable<(typeof brainSyncSources.$inferSelect)["kind"]>;

/**
 * How a sync's items are placed on a person's own connection: all of them
 * in its owner's own store (`owner`: a declared sync of mail or of a
 * calendar, whatever an item names), or each file by who may open it at
 * the source (`readers`: a native sync's, and a declared sync of the
 * person's own drive). A constant of the sync, never read from a page.
 */
export type Routes = "owner" | "readers";

/**
 * A declared sync core takes: the kind of its items as a person's steps
 * name them (`stepped`), whether its places are those a person's own
 * account lists (a mailbox's folders), which connect's whole listing of
 * them names (`listed`, followed as picks are: `syncAtConnect`), and how
 * its items on a person's own connection are placed (`routes`, `planOf`):
 * a person's own drive by who may open each file, every other its
 * owner's alone.
 */
export interface Taken {
  kind: Kind;
  listed: boolean;
  routes: Routes;
  /**
   * Its versions are whole numbers that only grow (`ordered`), so a read
   * of content behind the version a page names is told from one past it
   * (`whereRead`).
   */
  versions?: "ordered";
}

/**
 * The declared syncs of Brain items core takes (`syncBrainSources`), each
 * by its type (`<connector>/<sync>`): exactly those whose native sync
 * was cut over to them, so connect reads no sync for the Brain that a
 * native sync still reads. Goes when the last native sync is removed,
 * and core takes every declared sync of Brain items.
 */
export const brainSyncsTaken: Readonly<Record<string, Taken>> = {
  "microsoft-365/libraries": { kind: "file", listed: false, routes: "owner" },
  "microsoft-365/calendar": { kind: "event", listed: false, routes: "owner" },
  "microsoft-365/mail": { kind: "mail", listed: true, routes: "owner" },
  "google-workspace/calendar": {
    kind: "event",
    listed: false,
    routes: "owner",
  },
  // Drive's `version`: "A monotonically increasing version number for the
  // file", an int64 (https://developers.google.com/workspace/drive/api/reference/rest/v3/files).
  "google-workspace/drive": {
    kind: "file",
    listed: false,
    routes: "readers",
    versions: "ordered",
  },
  "google-workspace/gmail": { kind: "mail", listed: false, routes: "owner" },
};

/** The sync a declared sync's type names, `<connector>/<sync>`: its name, as core keeps its feed. */
export const feedOfType = (type: string): string | undefined => {
  const at = type.indexOf("/");
  const feed = syncFeedSchema.safeParse(at === -1 ? "" : type.slice(at + 1));
  return feed.success ? feed.data : undefined;
};
