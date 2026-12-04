import {
  graspLockSchema,
  packageTypesLockSchema,
} from "@grasp-os/shared/packages";
/**
 * What the server hands each process a build runs in (child.ts) and what
 * that process answers (run.ts reads it): checked both ways, as each side
 * is a program of its own, run as another user.
 *
 * - `store`, as the store's user: the lock's versions fetched, checked and
 *   unpacked, and the lock laid out (store.ts); answers where its App is.
 * - `bundle`, as the build's user, reading the store and writing only its
 *   own folder: one Rolldown build of the App's entries.
 * - `types`, as the build's user: the lock's types object, written to a
 *   file (types.ts).
 */
import { z } from "zod";

const limitsSchema = z.strictObject({
  fetchesAtOnce: z.number(),
  typesBytes: z.number(),
  /** The free bytes and inodes below which the store stops writing, this fetch. */
  bytes: z.number(),
  inodes: z.number(),
  /** What this fetch may write, each file, folder and link charged a block (store.ts). */
  budget: z.number(),
  /** What must arrive of a version every `progressMs` as it downloads. */
  progressBytes: z.number(),
  progressMs: z.number(),
});

export const childTaskSchema = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("store"),
    storeDir: z.string(),
    packagesUrl: z.string(),
    lock: graspLockSchema,
    /** Versions (`name@version`) that may be refused without failing the rest: a types lock's own. */
    optional: z.array(z.string()),
    /** Whether to lay the lock out for a build, or only fetch it (for its types). */
    layout: z.boolean(),
    /** This fetch's own folder under the store's `work/`, for what it hasn't finished. */
    work: z.string().regex(/^[\w-]+$/u),
    limits: limitsSchema,
  }),
  z.strictObject({
    mode: z.literal("bundle"),
    appDir: z.string(),
    outDir: z.string(),
    target: z.enum(["browser", "worker"]),
    /** Each entry and the names taken of it, sorted by entry. */
    entries: z.array(z.tuple([z.string(), z.array(z.string())])),
  }),
  z.strictObject({
    mode: z.literal("types"),
    storeDir: z.string(),
    outFile: z.string(),
    lock: graspLockSchema,
    types: packageTypesLockSchema,
    limits: limitsSchema,
  }),
]);
export type ChildTask = z.infer<typeof childTaskSchema>;

/** Why it couldn't answer now, which may pass (a full disk, too many open files): asked again later, never kept as a refusal. */
const unavailableSchema = z.strictObject({
  ok: z.literal(false),
  unavailable: z.string(),
});

/** The disk reached the build's floor: the server tells the lock's size from what the disk already held. */
const fullSchema = z.strictObject({
  ok: z.literal(false),
  full: z.literal(true),
});

/** Why it can't, the same every time: kept as a refusal. */
const refusalSchema = z.strictObject({
  ok: z.literal(false),
  refusal: z.string(),
});

export const childAnswerSchema = z.union([
  z.strictObject({ ok: z.literal(true), appDir: z.string() }),
  z.strictObject({ ok: z.literal(true), commonJs: z.array(z.string()) }),
  z.strictObject({ ok: z.literal(true), typesBytes: z.number() }),
  z.strictObject({
    ok: z.literal(false),
    missing: z.array(z.tuple([z.string(), z.string()])),
  }),
  refusalSchema,
  fullSchema,
  unavailableSchema,
]);
export type ChildAnswer = z.infer<typeof childAnswerSchema>;
