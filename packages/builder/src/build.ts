/**
 * One build of the entries an App takes of its lock (`buildPackages`),
 * held to the builder's limits from the moment its turn comes: the lock
 * fetched, unpacked and laid out by a process of the store's user, then
 * Rolldown in a process of the build's user, which reads the store and
 * writes only its own folder (run.ts, child.ts). Past its time or memory
 * a process is killed and every entry refused with the sentence that says
 * so; files past their size are refused the same way. A build that fails
 * is told apart entry by entry, each alone, so only the entries that
 * can't build are refused and the rest build together; a name an entry
 * turns out not to export is left out and the build made again, for the
 * App's own check to refuse the import that takes it. What may pass (a
 * full disk, a process stopped by anything but a limit, the registry) is
 * `BuildUnavailableError`, never a refusal.
 */
import { chown, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";

import {
  entryPackage,
  packageChunkPrefix,
  packageFileName,
  tooLargeSentence,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  PackageBuildAnswer,
  PackageImports,
} from "@grasp-os/shared/packages";

import { runChild } from "./run.ts";
import type { ChildUser, Ran } from "./run.ts";
import type { BuilderLimits, BuildTarget } from "./settings.ts";

/**
 * Why a whole build can't be done: `refused`, the same every time
 * (answered 422), or `unavailable`, which may pass (answered 503).
 */
export class BuildError extends Error {
  override name = "BuildError";
  readonly kind: "refused" | "unavailable";

  constructor(message: string, kind: "refused" | "unavailable") {
    super(message);
    this.kind = kind;
  }
}

/** Where and as whom a build's processes run. */
export interface BuildPlace {
  storeDir: string;
  packagesUrl: string;
  /** Where each build's own folder is made. */
  workDir: string;
  limits: BuilderLimits;
  storeUser?: ChildUser;
  buildUser?: ChildUser;
}

/** The limits a process of the store or types is handed. */
export const childLimitsOf = ({
  tarballBytes,
  unpackedBytes,
  unpackedFiles,
  fetchesAtOnce,
  typesBytes,
}: BuilderLimits) => ({
  tarballBytes,
  unpackedBytes,
  unpackedFiles,
  fetchesAtOnce,
  typesBytes,
});

/** A limit a build was stopped at. */
type Limit = "time" | "memory" | "output";

/** The sentence a limit refuses each entry with. */
const limitRefusal = (
  limit: Limit,
  entry: string,
  alone: boolean,
  limits: BuilderLimits
): string =>
  limit === "time"
    ? `The App's packages took longer than ${limits.buildMs / 1000} seconds to build.`
    : tooLargeSentence(entryPackage(entry), alone);

/** A folder of the build's own under `workDir`, which only `user` may use. */
export const ownFolder = async (
  place: BuildPlace,
  user: ChildUser | undefined
): Promise<string> => {
  const folder = await mkdtemp(path.join(place.workDir, "build-"));
  if (user !== undefined) {
    await chown(folder, user.uid, user.gid);
  }
  return folder;
};

/** The store's process run on `lock`: laid out (where its App is), or only fetched. */
export const storeStep = async (
  place: BuildPlace,
  lock: GraspLock,
  deadline: number,
  { layout, optional }: { layout: boolean; optional: readonly string[] }
): Promise<{ appDir: string } | { limit: Limit }> => {
  const ran = await runChild(
    {
      mode: "store",
      storeDir: place.storeDir,
      packagesUrl: place.packagesUrl,
      lock,
      optional: [...optional],
      layout,
      limits: childLimitsOf(place.limits),
    },
    { deadline, rssBytes: place.limits.rssBytes, user: place.storeUser }
  );
  if (ran.kind !== "answer" || !ran.answer.ok) {
    // What a stopped process left half-made, gone before the next; a
    // store that can't be cleared now answers below, as unavailable.
    try {
      await rm(path.join(place.storeDir, "work"), {
        recursive: true,
        force: true,
      });
    } catch {
      // Answered below.
    }
  }
  if (ran.kind === "limit") {
    return { limit: ran.limit };
  }
  if (ran.kind === "unavailable") {
    throw new BuildError(ran.reason, "unavailable");
  }
  const { answer } = ran;
  if ("refusal" in answer) {
    throw new BuildError(answer.refusal, "refused");
  }
  if ("unavailable" in answer) {
    throw new BuildError(answer.unavailable, "unavailable");
  }
  return { appDir: "appDir" in answer ? answer.appDir : "" };
};

/** The `.js` files a bundle wrote, by name, or the limit their size passes. */
const filesOf = async (
  outDir: string,
  limits: BuilderLimits
): Promise<Map<string, string> | Limit> => {
  const files = new Map<string, string>();
  let total = 0;
  const names = await readdir(outDir);
  for (const name of names.toSorted()) {
    if (name.endsWith(".js")) {
      // oxlint-disable-next-line no-await-in-loop -- one file after another, counted as read
      const text = await readFile(path.join(outDir, name), "utf-8");
      total += Buffer.byteLength(text);
      if (
        Buffer.byteLength(text) > limits.moduleBytes ||
        total > limits.outputBytes
      ) {
        return "output";
      }
      files.set(name, text);
    }
  }
  return files;
};

/** What one bundle came to. */
type Bundled =
  | { ok: true; files: Map<string, string>; commonJs: string[] }
  | { ok: false; limit: Limit }
  | { ok: false; missing: [string, string][] }
  | { ok: false; refusal: string };

/** One bundle of `entries`, in the build's own folder. */
const bundleOnce = async (
  place: BuildPlace,
  appDir: string,
  target: BuildTarget,
  entries: [string, string[]][],
  deadline: number
): Promise<Bundled> => {
  const folder = await ownFolder(place, place.buildUser);
  try {
    const outDir = path.join(folder, "out");
    const ran: Ran = await runChild(
      { mode: "bundle", appDir, outDir, target, entries },
      { deadline, rssBytes: place.limits.rssBytes, user: place.buildUser }
    );
    if (ran.kind === "limit") {
      return { ok: false, limit: ran.limit };
    }
    if (ran.kind === "unavailable") {
      throw new BuildError(ran.reason, "unavailable");
    }
    const { answer } = ran;
    if ("unavailable" in answer) {
      throw new BuildError(answer.unavailable, "unavailable");
    }
    if ("refusal" in answer || "missing" in answer) {
      return answer;
    }
    const files = await filesOf(outDir, place.limits);
    return typeof files === "string"
      ? { ok: false, limit: files }
      : {
          ok: true,
          files,
          commonJs: "commonJs" in answer ? answer.commonJs : [],
        };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

/** The answer for the built `todo`, from the files the bundle wrote. */
const answered = (
  todo: readonly string[],
  files: ReadonlyMap<string, string>,
  commonJs: string[],
  refused: Record<string, string[]>
): PackageBuildAnswer => {
  const modules: Record<string, string> = {};
  const chunks: Record<string, string> = {};
  const byFile = new Map(todo.map((entry) => [packageFileName(entry), entry]));
  for (const [file, text] of files) {
    const entry = byFile.get(file);
    if (entry !== undefined) {
      modules[entry] = text;
    } else if (file.startsWith(packageChunkPrefix)) {
      chunks[file] = text;
    }
  }
  return { ok: true, modules, chunks, refused, commonJs };
};

/** `entries` built, each with the names taken of it, until `deadline`. */
const built = async (
  place: BuildPlace,
  appDir: string,
  target: BuildTarget,
  entries: readonly (readonly [string, readonly string[]])[],
  deadline: number
): Promise<PackageBuildAnswer> => {
  const refused: Record<string, string[]> = {};
  const namesOf = new Map(
    entries.map(([entry, names]) => [entry, new Set(names)])
  );
  let todo = entries.map(([entry]) => entry);
  while (todo.length > 0) {
    const taken = todo.map((entry): [string, string[]] => [
      entry,
      [...(namesOf.get(entry) ?? [])],
    ]);
    // oxlint-disable-next-line no-await-in-loop -- built again only after the last build says why
    const ran = await bundleOnce(place, appDir, target, taken, deadline);
    if (ran.ok) {
      return answered(todo, ran.files, ran.commonJs, refused);
    }
    if ("limit" in ran) {
      for (const entry of todo) {
        refused[entry] = [
          limitRefusal(ran.limit, entry, todo.length === 1, place.limits),
        ];
      }
      return { ok: true, modules: {}, chunks: {}, refused, commonJs: [] };
    }
    if ("missing" in ran) {
      for (const [entry, name] of ran.missing) {
        namesOf.get(entry)?.delete(name);
      }
      continue;
    }
    const failing = new Map<string, string[]>();
    if (todo.length > 1) {
      for (const [entry, names] of taken) {
        // oxlint-disable-next-line no-await-in-loop -- one entry at a time
        const alone = await built(
          place,
          appDir,
          target,
          [[entry, names]],
          deadline
        );
        const reasons = alone.ok ? alone.refused[entry] : undefined;
        if (reasons !== undefined) {
          failing.set(entry, reasons);
        }
      }
    }
    // Each builds alone and not all together: refused together.
    for (const entry of failing.size === 0 ? todo : failing.keys()) {
      refused[entry] = failing.get(entry) ?? [ran.refusal];
    }
    todo =
      failing.size === 0 ? [] : todo.filter((entry) => !failing.has(entry));
  }
  return { ok: true, modules: {}, chunks: {}, refused, commonJs: [] };
};

/**
 * The entries `imports` names of `lock`, built for `target`, from the
 * moment its turn came (`started`): each entry's module (by entry), the
 * chunks they share, why each one that can't build doesn't, and which
 * stand in for a CommonJS module.
 */
export const buildPackages = async (
  place: BuildPlace,
  lock: GraspLock,
  imports: PackageImports,
  target: BuildTarget,
  started: number
): Promise<PackageBuildAnswer> => {
  const deadline = started + place.limits.buildMs;
  const entries = Object.entries(imports)
    .filter(([entry]) => lock.entries.includes(entry))
    .toSorted(([a], [b]) => (a < b ? -1 : 1));
  const stored = await storeStep(place, lock, deadline, {
    layout: true,
    optional: [],
  });
  if ("limit" in stored) {
    const refused = Object.fromEntries(
      entries.map(([entry]) => [
        entry,
        [limitRefusal(stored.limit, entry, entries.length === 1, place.limits)],
      ])
    );
    return { ok: true, modules: {}, chunks: {}, refused, commonJs: [] };
  }
  return await built(place, stored.appDir, target, entries, deadline);
};
