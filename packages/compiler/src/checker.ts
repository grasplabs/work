import { toHex } from "@grasp-os/shared/encoding";
import { sha256Schema } from "@grasp-os/shared/ids";
import { checkTypesBytes, packageTypesSchema } from "@grasp-os/shared/packages";
/**
 * The type checker, as it runs in an isolate of its own: it type-checks
 * the App files it is handed against the kit's type chunks, with tsrs
 * (type-check.ts), and answers the diagnostics and what the check took.
 * It has no bindings and no network, and keeps nothing of any check
 * between checks, only their count, the index of the kit's directories,
 * made from the kit alone (type-check.ts `kitDirectories`), and the last
 * package types' blob it read, by the SHA-256 that names its bytes
 * (`blobOf`):
 * every check is a fresh instance of tsrs's module, so the isolate is
 * shared by every App of a release, and one that is recycled starts again
 * under the same name. Kept apart from the compiler's: tsrs
 * takes about as much memory as the compiler's transform, and together
 * they would leave little before the isolate's limit.
 *
 * No file's text is a JavaScript string here, where it would take one or
 * two bytes a character beside the UTF-8 tsrs reads: the kit's types are
 * one blob of UTF-8 (a data module, never parsed) that tsrs reads each
 * kit file from, and the App's files come over RPC as UTF-8 too. Held as
 * the strings of a JSON module, the kit's types took 3 MB of the heap and
 * left 8 MB of the parse's garbage at start-up, and each check encoded
 * the files it read again (November 2026).
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";

import index from "#types";

import { assertNoBindings } from "./authority.ts";
import tsrsWasm from "./tsrs.wasm";
import { typeCheck } from "./type-check.ts";
import type { KitTypes, TypeCheckRun } from "./type-check.ts";
import blob from "./types.bin";

/** The kit's types: the blob as it is, and where each file is in it. */
const kit: KitTypes = { ...index, blob: new Uint8Array(blob) };

/** A check as it comes over RPC: anything else is refused. */
const requestSchema = z.strictObject({
  files: z.record(z.string(), z.instanceof(Uint8Array)),
  options: z.record(z.string(), z.unknown()),
  allowed: z.array(z.string()).optional(),
  unreported: z.array(z.string()).optional(),
  part: z.array(z.string()).optional(),
  connector: z.literal(true).optional(),
  packages: packageTypesSchema
    .extend({
      size: z.number().int().min(0).max(checkTypesBytes),
      sha256: sha256Schema,
    })
    .optional(),
});

/** How much of the package types' blob one read asks core for. */
const readBytes = 1024 * 1024;

/**
 * Reads `length` bytes of the stored package types' blob at `offset`
 * (core's range reader over storage, packages/build.ts).
 */
type ReadTypes = (offset: number, length: number) => Promise<unknown>;

/** What reads a check's package types where it was handed no reader: none, for types of no files. */
const noReader: ReadTypes = async () => {
  await Promise.resolve();
  throw new TypeError("A check of package types needs their reader.");
};

/**
 * The blob of `packages` as `read` gives it, a range at a time, checked
 * against its SHA-256: the checker holds the blob, never core's object.
 */
const readBlob = async (
  { size, sha256 }: { readonly size: number; readonly sha256: string },
  read: ReadTypes
): Promise<Uint8Array> => {
  const whole = new Uint8Array(size);
  for (let offset = 0; offset < size; offset += readBytes) {
    const length = Math.min(readBytes, size - offset);
    // oxlint-disable-next-line no-await-in-loop -- one range at a time, so no more than one is in flight
    const bytes = await read(offset, length);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== length) {
      throw new TypeError("The package types couldn't be read.");
    }
    whole.set(bytes, offset);
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", whole));
  if (toHex(digest) !== sha256) {
    throw new TypeError("The package types aren't the ones asked for.");
  }
  return whole;
};

/**
 * The package types' blob the last check read, by the SHA-256 it was
 * checked against: the next check of the same types (another part of the
 * same build, the next write's) reads and hashes none of it again. Bytes
 * a SHA-256 names are the same whichever App's check names it, so none
 * is handed another's. One blob, at most `checkTypesBytes`, let go of as
 * a check names other types or none, before they are read: a check never
 * holds more than it did before it was kept.
 */
let lastBlob:
  | { readonly sha256: string; readonly bytes: Uint8Array }
  | undefined;

/** The blob of `packages` (`readBlob`), the last one read where it is the same. */
const blobOf = async (
  packages: { readonly size: number; readonly sha256: string } | undefined,
  read: ReadTypes
): Promise<Uint8Array | undefined> => {
  if (
    packages !== undefined &&
    lastBlob?.sha256 === packages.sha256 &&
    lastBlob.bytes.byteLength === packages.size
  ) {
    return lastBlob.bytes;
  }
  lastBlob = undefined;
  if (packages === undefined) {
    return undefined;
  }
  const bytes = await readBlob(packages, read);
  lastBlob = { sha256: packages.sha256, bytes };
  return bytes;
};

/** What a check answers: its run, and whether it was this isolate's first. */
export interface TypeCheckAnswer extends TypeCheckRun {
  /** The isolate's first check: it started for this one (a cold start). */
  readonly cold: boolean;
}

/** How many checks this isolate made, which says nothing of any of them. */
let checks = 0;

export default class TypeChecker extends WorkerEntrypoint {
  /** The diagnostics of `request`'s App files (type-check.ts `TypeCheckRequest`), and what the check took. */
  // RPC exposes prototype methods only, so this can't be static.
  // The package types' blob, when the check has them, is read through
  // `read` before the check starts: tsrs reads files synchronously.
  async check(request: unknown, read?: ReadTypes): Promise<TypeCheckAnswer> {
    assertNoBindings(this.env, this.ctx.props, "The type checker");
    const cold = checks === 0;
    checks += 1;
    const parsed = requestSchema.parse(request);
    // Never more of them than this isolate holds beside the check
    // (`checkTypesBytes`, the schema's): the package builder writes none
    // past it, typing them loosely (`tooLarge`), and core keeps no head
    // that names more (its packages/builder.ts `typesHeadOf`).
    const { packages } = parsed;
    const packagesBlob = await blobOf(packages, read ?? noReader);
    return { ...typeCheck(tsrsWasm, kit, parsed, packagesBlob), cold };
  }
}
