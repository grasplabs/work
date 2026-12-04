import { packageTypesSchema } from "@grasp-os/shared/packages";
/**
 * The type checker, as it runs in an isolate of its own: it type-checks
 * the App files it is handed against the kit's type chunks, with tsrs
 * (type-check.ts), and answers the diagnostics and what the check took.
 * It has no bindings and no network, and keeps nothing of any check
 * between checks, only their count and the index of the kit's
 * directories, made from the kit alone (type-check.ts `kitDirectories`):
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
      size: z.number().int().min(0),
      sha256: z.string().max(64),
      blob: z.instanceof(Uint8Array),
    })
    .optional(),
});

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
  check(request: unknown): TypeCheckAnswer {
    assertNoBindings(this.env, this.ctx.props, "The type checker");
    const cold = checks === 0;
    checks += 1;
    return {
      ...typeCheck(tsrsWasm, kit, requestSchema.parse(request)),
      cold,
    };
  }
}
