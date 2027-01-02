import { syncFeedSchema } from "@grasp-os/shared/sync";

import { nativeBrainSyncs } from "../../connections/native-connectors.gen.ts";
import type { Routes } from "./placement.ts";
import type { Kind } from "./rows.ts";

// The declared syncs core takes into the Brain.

/** The connector a declared sync's type names, `<connector>/<sync>`. */
export const connectorOfType = (type: string): string =>
  type.slice(0, type.indexOf("/"));

/** The sync a declared sync's type names, `<connector>/<sync>`: its name, as core keeps its feed. */
export const feedOfType = (type: string): string | undefined => {
  const at = type.indexOf("/");
  const feed = syncFeedSchema.safeParse(at === -1 ? "" : type.slice(at + 1));
  return feed.success ? feed.data : undefined;
};

/**
 * A declared sync core takes: the kind of its items, whether its places
 * are those a person's own account lists (a mailbox's folders), which
 * connect's whole listing of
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

/** Routing policy for each Brain sync, keyed by its declared connector event. */
export const brainSyncsTaken: Readonly<Record<string, Taken>> = {
  "microsoft-365/drive": { kind: "file", listed: false, routes: "readers" },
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
  "google-workspace/shared-drives": {
    kind: "file",
    listed: false,
    routes: "owner",
    versions: "ordered",
  },
  "google-workspace/gmail": { kind: "mail", listed: false, routes: "owner" },
};

/** Whether this release serves a Brain sync for the provider. */
export const takesBrainSync = (provider: string): boolean => {
  const declared = Object.hasOwn(nativeBrainSyncs, provider)
    ? nativeBrainSyncs[provider]
    : undefined;
  return (declared ?? []).some((type) => Object.hasOwn(brainSyncsTaken, type));
};

/** The feeds of the declared syncs core takes whose places are listed (`listed`), or not. */
export const feedsTaken = (listed: boolean): ReadonlySet<string> =>
  new Set(
    Object.entries(brainSyncsTaken).flatMap(([type, taken]) => {
      const feed = taken.listed === listed ? feedOfType(type) : undefined;
      return feed === undefined ? [] : [feed];
    })
  );

/** Declared sync types read by Home (personal mail and calendar feeds only). */
export const homeDeltaSyncTypes: readonly string[] = Object.entries(
  brainSyncsTaken
).flatMap(([type, { kind }]) =>
  kind === "mail" || kind === "event" ? [type] : []
);

/** The feeds of those syncs. */
export const homeFeeds: readonly string[] = homeDeltaSyncTypes.flatMap(
  (type) => feedOfType(type) ?? []
);
