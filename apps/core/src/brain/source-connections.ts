// Which connection a Brain source was read through, from its key alone.
// A module of its own, importing nothing of core's, so the Brain's reads
// can ask who may read a workflow's data (app-provenance.ts) without
// importing the Brain back (brain/run-access.ts).

/** The producers whose sources are keyed under the connection they were read through. */
const readThroughConnection: ReadonlySet<string> = new Set([
  // A person's own read, kept whole (brain/origins.ts `captureGroupOf`,
  // connections/captures/key.ts).
  "capture",
  // A shared connection's read, kept for its audience
  // (connections/captures/shared-reads.ts `claimSharedRead`).
  "connected",
  // What Brain sync copied (brain/sync.ts `keyOf`).
  "sync",
]);

/**
 * The connection `source` was read through, if its producer keeps what a
 * connection gave (a capture, a shared connection's read, Brain sync's
 * copy): each keys it under the connection's ID, then "/", which the
 * Brain holds a shared connection's to (brain/sources.ts
 * `refuseOtherConnectionReaders`). What a third party wrote, never the
 * company's own words: `null` for such a source keyed otherwise, still
 * outside data though it names no connection; undefined for any other
 * producer's.
 */
export const connectionOfSource = (source: {
  producer: string;
  id: string;
}): string | null | undefined => {
  if (!readThroughConnection.has(source.producer)) {
    return undefined;
  }
  const slash = source.id.indexOf("/");
  return slash > 0 ? source.id.slice(0, slash) : null;
};
