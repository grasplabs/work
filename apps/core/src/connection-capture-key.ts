import type { ConnectionOwner } from "@grasp-os/shared/connect";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { captureGroupOf } from "./brain-next-origins.ts";
import { isKeyPart } from "./chat-source-keys.ts";
import { captureGenerations } from "./db/core/schema.ts";

// The key of a source captured from a connection (GRA-1730,
// connection-capture.ts): its connection, then a hash that names one item
// for its person, in its connection's group (brain-next-origins.ts
// `captureGroupOf`), so disconnecting it erases them all in one call
// (GRA-1827). The Brain knows no connector: to it, this is one producer's
// id like any other.

/** A connection, as capture and its erasure read whose it is. */
type Owned = Pick<ConnectionOwner, "source" | "ownerUserId">;

/**
 * Whether captures may be kept through `connection` for `personId`, by
 * this release or an earlier one: their own native connection, the only
 * kind capture keeps reads from, to any provider, whatever its tools are
 * classed now. What disconnecting it erases by, and
 * what the Brain page and the disconnect dialog say by, so neither
 * promises less than may be kept: a tool reclassed since, or a provider an
 * earlier release kept reads from (a rollback), still has its captures
 * erased.
 */
export const mayHoldCapturesOf = (
  connection: Owned,
  personId: string
): boolean =>
  connection.source === "native" && connection.ownerUserId === personId;

const encoder = new TextEncoder();

const sha256Hex = async (text: string): Promise<string> =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", encoder.encode(text))
    ),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/**
 * The id the item `itemId` (as its connector names it) read by the tool
 * `action` through `connectionId` is kept under for `personId`:
 * `<connection>/<hash>`, in the connection's group (`captureGroupOf`). The
 * same tool reading the item again makes its next version. The hash covers the tool, as tools read an item in
 * different ways (a list's summary, a full read): one never replaces what
 * another kept. It covers the person, so no two people's reads share a
 * source. An outside ID is hashed, never put in a key as it is, so none
 * reaches another kind's keys or lengthens it. (A connection ID too long
 * for a source's id is refused by core's Brain module, as any producer's
 * id is.) Read back as the connection's by source-connections.ts
 * `connectionOfSource`.
 */
export const captureIdOf = async (
  connectionId: string,
  personId: string,
  action: string,
  itemId: string
): Promise<string> =>
  `${captureGroupOf(connectionId).id}/${await sha256Hex(JSON.stringify([personId, action, itemId]))}`;

/**
 * The key a capture first kept under `first` (`captureIdOf`) is kept
 * under in `generation` (capture-forgetting.ts): `first` itself in the
 * first, then `<first>/<generation>`. Each is a key of its own, never the
 * group of another (only the connection's is: `captureGroupOf`), so
 * erasing one leaves the next free, and disconnecting the connection
 * erases them all.
 */
export const captureKeyOf = (first: string, generation: number): string =>
  generation === 0 ? first : `${first}/${generation}`;

/** A capture key's connection, its first key, and its generation. */
export interface CaptureKeyParts {
  connectionId: string;
  first: string;
  generation: number;
}

/** Exactly `captureKeyOf`'s shape: a connection, a SHA-256, a generation past 0. */
const captureKeyShape =
  /^(?<connectionId>[^/]+)\/(?<hash>[0-9a-f]{64})(?:\/(?<generation>[1-9][0-9]{0,8}))?$/u;

/**
 * The parts of `id`, a capture's key as `captureKeyOf` makes it, or
 * undefined for anything else: what a person names is read by this shape
 * alone, so no other key, and no key of another kind, passes as one.
 */
export const captureKeyParts = (id: string): CaptureKeyParts | undefined => {
  const { connectionId, hash, generation } =
    captureKeyShape.exec(id)?.groups ?? {};
  if (
    connectionId === undefined ||
    hash === undefined ||
    !isKeyPart(connectionId)
  ) {
    return undefined;
  }
  return {
    connectionId,
    first: `${connectionId}/${hash}`,
    generation: generation === undefined ? 0 : Number(generation),
  };
};

/**
 * The key a read of what `first` names (`captureIdOf`) is kept under now,
 * given when core sent the call that read it (`sentAt`, core's clock):
 * its generation's (capture-forgetting.ts), or undefined to keep it
 * nowhere. Nowhere while its person has it forgotten, and nowhere for a
 * read that isn't fresh: one whose call was sent at or before the moment
 * they chose to have it kept again (`allowed_at`, the database's own time
 * as that choice was written). So a read already under way as they chose,
 * whenever its answer came and however slowly the choice was written, is
 * never kept in the generation the choice opened, nor is one sent in the
 * same millisecond; only a call sent after it is.
 */
export const captureIdAt = async (
  env: Pick<Env, "DB">,
  first: string,
  sentAt: Date
): Promise<string | undefined> => {
  const [row] = await drizzle(env.DB)
    .select({
      generation: captureGenerations.generation,
      forgotten: captureGenerations.forgotten,
      allowedAt: captureGenerations.allowedAt,
    })
    .from(captureGenerations)
    .where(eq(captureGenerations.sourceId, first));
  if (row === undefined) {
    return first;
  }
  if (
    row.forgotten ||
    (row.allowedAt !== null && sentAt.getTime() <= row.allowedAt.getTime())
  ) {
    return undefined;
  }
  return captureKeyOf(first, row.generation);
};

/**
 * The hash that names, for its whole audience, what was read through a
 * shared connection (GRA-1831; shared-reads.ts `claimSharedRead` makes
 * the key, under the connection and its generation): the item `itemId`
 * the tool `action` read, hashed as `captureIdOf` hashes it, but with no
 * person in it: whoever reads the same thing again through the shared
 * connection reads the same record, its next version.
 */
export const sharedReadHashOf = async (
  action: string,
  itemId: string
): Promise<string> => await sha256Hex(JSON.stringify([action, itemId]));
