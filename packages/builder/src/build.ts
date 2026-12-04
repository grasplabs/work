/**
 * One build, as its own process does it (process.ts, started by the
 * server for each request): the lock fetched and laid out in the build's
 * own folder (store.ts), then the entries the App takes bundled
 * (bundle.ts), or the lock's types collected (types.ts) and written to
 * that folder for the server to read.
 *
 * Its answer is one line of JSON (`buildAnswerSchema`): the build's
 * answer, or why it can't be made: a refusal, the same every time
 * (a package's, or the machine's disk being too small: `tooLargeToBuild`),
 * or unavailable, which may pass (the registry, a broken disk).
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";

import {
  graspLockSchema,
  packageBuildAnswerSchema,
  packageEntrySchema,
  packageTypesLockSchema,
} from "@grasp-os/shared/packages";
import { z } from "zod";

import { bundled } from "./bundle.ts";
import { tooLargeToBuild } from "./settings.ts";
import type { BuilderLimits } from "./settings.ts";
import { codeOf, isSystemError, StoreError, storeAt } from "./store.ts";
import { packageTypes } from "./types.ts";

/** A build request (`POST /build`): a lock, a target and what the App imports of it. */
export const buildRequestSchema = z.strictObject({
  lock: graspLockSchema,
  target: z.enum(["browser", "worker"]),
  imports: z.record(packageEntrySchema, z.array(z.string().min(1))),
});

/** A types request (`POST /types`): a lock and its types-only part. */
export const typesRequestSchema = z.strictObject({
  lock: graspLockSchema,
  types: packageTypesLockSchema,
});

/** What the server hands a build's process: the request, its folder, where packages come from, its limits. */
export const buildTaskSchema = z.strictObject({
  dir: z.string(),
  packagesUrl: z.string(),
  limits: z.custom<BuilderLimits>(
    (value) => typeof value === "object" && value !== null
  ),
  request: z.discriminatedUnion("kind", [
    buildRequestSchema.extend({ kind: z.literal("build") }),
    typesRequestSchema.extend({ kind: z.literal("types") }),
  ]),
});
export type BuildTask = z.infer<typeof buildTaskSchema>;

/** A build's downloads that came wrong (store.ts `downloads`), for the log. */
const downloadsSchema = z.strictObject({
  refetched: z.number(),
  wrongLength: z.number(),
});

/** The one line a build's process prints. */
export const buildAnswerSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    answer: packageBuildAnswerSchema,
    downloads: downloadsSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    typesBytes: z.number(),
    downloads: downloadsSchema,
  }),
  z.strictObject({
    ok: z.literal(false),
    refusal: z.string(),
    downloads: downloadsSchema,
  }),
  z.strictObject({
    ok: z.literal(false),
    unavailable: z.string(),
    downloads: downloadsSchema,
  }),
]);
export type BuildAnswer = z.infer<typeof buildAnswerSchema>;

/** Where a types request's object is written, in the build's folder. */
export const typesFile = (dir: string): string => path.join(dir, "types");

/** The system codes of a machine too small for the build: a full disk, memory it couldn't get. */
const tooLargeCodes = new Set(["ENOSPC", "EDQUOT", "ENOMEM"]);

/** `task` built: its answer, or why it can't be made (above). */
export const builtFor = async (task: BuildTask): Promise<BuildAnswer> => {
  const { dir, packagesUrl, limits, request } = task;
  const store = storeAt(dir, packagesUrl, limits, request.kind);
  const { downloads } = store;
  try {
    if (request.kind === "build") {
      const appDir = await store.laidOut(request.lock);
      const entries = Object.entries(request.imports)
        .filter(([entry]) => request.lock.entries.includes(entry))
        .toSorted(([a], [b]) => (a < b ? -1 : 1));
      const answer = await bundled(appDir, request.target, entries, limits);
      return { ok: true, answer, downloads };
    }
    const { lock, types } = request;
    // The lock and its types lock as one, a types-only version that is
    // refused left out (types.ts counts it missing).
    await store.fetchedAll(
      {
        ...lock,
        direct: { ...types.direct, ...lock.direct },
        packages: { ...types.packages, ...lock.packages },
      },
      new Set(
        Object.keys(types.packages).filter(
          (key) => !Object.hasOwn(lock.packages, key)
        )
      )
    );
    const object = await packageTypes(store, lock, types, limits.typesBytes);
    if (object.byteLength > limits.typesBytes) {
      return {
        ok: false,
        unavailable: "The types object is too large.",
        downloads,
      };
    }
    await writeFile(typesFile(dir), object);
    return { ok: true, typesBytes: object.byteLength, downloads };
  } catch (error) {
    if (error instanceof StoreError) {
      return error.kind === "refused"
        ? { ok: false, refusal: error.message, downloads }
        : { ok: false, unavailable: error.message, downloads };
    }
    const code = isSystemError(error) ? String(codeOf(error)) : undefined;
    if (code !== undefined && tooLargeCodes.has(code)) {
      return { ok: false, refusal: tooLargeToBuild, downloads };
    }
    return {
      ok: false,
      unavailable:
        code ??
        (error instanceof Error
          ? error.message.slice(0, 500)
          : "The build stopped."),
      downloads,
    };
  }
};
