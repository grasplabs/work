/**
 * One build, as its own process does it (process.ts, started by the
 * server for each request): the lock fetched and laid out in the build's
 * own folder (store.ts), then the entries the App takes bundled
 * (bundle.ts), or the lock's types collected (types.ts).
 *
 * A build's answer body is written whole to `answerFile`, the one place
 * its format is made: the build's manifest (`packageManifestSchema`) as
 * one line of JSON, then each file's bytes back to back in the order it
 * lists them; or the types' head (`packageTypesHeadSchema`) as one line,
 * then their object. The server streams that file as it is; core reads
 * it (its packages/builder.ts).
 *
 * The process prints one line of JSON (`buildAnswerSchema`): the
 * answer's status, or why it can't be made: a refusal, for good (a
 * package's, or past the builder's own limits: `tooLargeToBuild`) or for
 * now (the registry's answer about a version, the machine's disk or
 * memory full: `final: false`), or unavailable, which may pass (the
 * registry, a broken disk).
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";

import {
  graspLockSchema,
  packageBuilderContract,
  packageEntrySchema,
  packageTypesLockSchema,
} from "@grasp-os/shared/packages";
import { z } from "zod";

import { bundled } from "./bundle.ts";
import { tooLargeToBuild } from "./settings.ts";
import type { BuilderLimits } from "./settings.ts";
import { codeOf, isSystemError, StoreError, storeAt } from "./store.ts";
import { packageTypes } from "./types.ts";

/** A build request (`POST /build`): the contract it speaks, a lock, a target and what the App imports of it. */
export const buildRequestSchema = z.strictObject({
  contract: z.literal(packageBuilderContract),
  lock: graspLockSchema,
  target: z.enum(["browser", "worker"]),
  imports: z.record(packageEntrySchema, z.array(z.string().min(1))),
});

/** A types request (`POST /types`): the contract it speaks, a lock and its types-only part. */
export const typesRequestSchema = z.strictObject({
  contract: z.literal(packageBuilderContract),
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

/**
 * The one line a build's process prints: the answer's status, the JSON
 * body of a refusal (a 200's body is `answerFile`), and for the log,
 * what came of it, why it is unavailable (a code naming no package) and
 * its downloads that came wrong.
 */
export const buildAnswerSchema = z.strictObject({
  status: z.union([z.literal(200), z.literal(422), z.literal(503)]),
  body: z.unknown().optional(),
  outcome: z.enum(["built", "refused", "too large", "unavailable"]),
  why: z.string().optional(),
  downloads: downloadsSchema,
});
export type BuildAnswer = z.infer<typeof buildAnswerSchema>;

/** Where a 200's answer body is written, in the build's folder (above). */
export const answerFile = (dir: string): string => path.join(dir, "answer");

/** `head` as its answer's first line. */
const headLine = (head: unknown): string => `${JSON.stringify(head)}\n`;

/** The system codes of a machine too small for the build now: a full disk, memory it couldn't get. */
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
      const { manifest, files, tooLarge } = await bundled(
        appDir,
        request.target,
        entries,
        limits
      );
      // Its files, in the order the manifest lists them, as bundle.ts
      // makes both.
      await writeFile(answerFile(dir), [headLine(manifest), ...files.values()]);
      return {
        status: 200,
        downloads,
        ...(tooLarge
          ? {
              outcome: "too large",
              why: request.target === "worker" ? "server" : "page",
            }
          : { outcome: "built" }),
      };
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
    const { head, object } = await packageTypes(store, lock, types);
    await writeFile(answerFile(dir), [headLine(head), ...object]);
    return { status: 200, outcome: "built", downloads };
  } catch (error) {
    if (error instanceof StoreError && error.kind !== "unavailable") {
      return {
        status: 422,
        body:
          error.kind === "refused"
            ? { refusal: error.message, final: true }
            : { refusal: error.message, final: false },
        outcome: error.message === tooLargeToBuild ? "too large" : "refused",
        downloads,
      };
    }
    const code = isSystemError(error) ? String(codeOf(error)) : undefined;
    if (code !== undefined && tooLargeCodes.has(code)) {
      // The machine's, not the packages' verdict: for now.
      return {
        status: 422,
        body: { refusal: tooLargeToBuild, final: false },
        outcome: "too large",
        why: code,
        downloads,
      };
    }
    return {
      status: 503,
      body: { unavailable: true },
      outcome: "unavailable",
      why: error instanceof StoreError ? error.message : (code ?? "error"),
      downloads,
    };
  }
};
