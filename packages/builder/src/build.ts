/**
 * A request's two phases (server.ts runs them):
 *
 * - `fetchStep`: the lock fetched, checked against its integrity,
 *   unpacked and laid out by a process of the store's user, outside any
 *   build's turn, held to its share of the disk, its progress and its
 *   memory (store.ts), never to a time;
 * - `buildPackages`: once the whole lock is in the store, in the build's
 *   turn, Rolldown in a process of the build's user, which reads the store
 *   and writes only its own folder (run.ts, child.ts), timed from its
 *   turn: bundling alone.
 *
 * Past its time or memory a process is killed and every entry refused
 * with the sentence that says so; files past their size are refused the
 * same way. A build that fails is told apart entry by entry, each alone,
 * so only the entries that can't build are refused and the rest build
 * together; a name an entry turns out not to export is left out and the
 * build made again, for the App's own check to refuse the import that
 * takes it. What may pass (the registry, a process stopped by anything but
 * a limit, a disk error) is a `BuildError` of kind `unavailable`, never a
 * refusal. What a step leaves behind is moved aside and deleted in the
 * background (discard.ts); what a build wrote is read by the server only
 * as plain files, no link followed, once every process of the build's
 * user is gone (run.ts).
 */
import { randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { chown, lstat, mkdtemp, open, readdir, statfs } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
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

import { discard } from "./discard.ts";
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
  /** Called while idle when the disk stays low with nothing left to clear: main.ts exits, for a fresh container. */
  onExhausted?: () => void;
}

/** `dir`, or its nearest folder that exists: where a store not made yet will be. */
const nearestExisting = (dir: string): string => {
  let at = dir;
  while (!existsSync(at) && path.dirname(at) !== at) {
    at = path.dirname(at);
  }
  return at;
};

/** The free bytes of the disk under `at`, or where it will be. */
export const freeBytesOf = async (at: string): Promise<number> => {
  const disk = await statfs(nearestExisting(at));
  return disk.bavail * disk.bsize;
};

/** The limits a process of the store or types is handed: a fetch's `budget` of the disk among them, none for one that only reads. */
export const childLimitsOf = (
  { fetchesAtOnce, typesBytes, progressBytes, progressMs }: BuilderLimits,
  budget = Number.MAX_SAFE_INTEGER
) => ({ fetchesAtOnce, typesBytes, progressBytes, progressMs, budget });

/** A limit a build was stopped at. */
type Limit = "time" | "memory" | "output";

/** The sentence a limit refuses each entry with. */
const limitRefusal = (
  limit: Limit,
  entry: string,
  alone: boolean,
  limits: BuilderLimits
): string => {
  if (limit === "time") {
    return `The App's packages took longer than ${limits.buildMs / 1000} seconds to build.`;
  }
  if (limit === "output") {
    return tooLargeSentence(entryPackage(entry), alone);
  }
  return alone
    ? `${entryPackage(entry)} needs more memory to build than one build may use. Choose a smaller package, or one that does less.`
    : "The App's packages need more memory to build together than one build may use. Choose fewer or smaller packages.";
};

/** Where `place`'s store and builds put what they leave behind, to be deleted in the background. */
export const trashOf = (place: BuildPlace) => ({
  store: path.join(place.storeDir, "trash"),
  work: path.join(place.workDir, "trash"),
});

/** A build's own folder (`ownFolder`), moved aside and deleted in the background as the build's user. */
export const discardOwn = (place: BuildPlace, folder: string): void => {
  discard(folder, trashOf(place).work, place.buildUser);
};

/** Why the server reads nothing a build wrote but its plain files. */
const notPlain = "The App's packages' build wrote something other than files.";

/**
 * `file`, written by a process of a build, opened for the server (root, in
 * the image) to read: refused unless it is a plain file, no link
 * followed, and `"output"` past `limit` bytes. It is opened without
 * waiting, so a pipe left in its place can't hold the server.
 */
export const openWritten = async (
  file: string,
  limit: number
): Promise<{ handle: FileHandle; size: number } | "output"> => {
  let handle: FileHandle;
  try {
    handle = await open(
      file,
      // oxlint-disable-next-line no-bitwise -- open(2)'s flags are bits
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      Reflect.get(error, "code") === "ELOOP"
    ) {
      throw new BuildError(notPlain, "refused");
    }
    throw error;
  }
  const info = await handle.stat();
  if (!info.isFile()) {
    await handle.close();
    throw new BuildError(notPlain, "refused");
  }
  if (info.size > limit) {
    await handle.close();
    return "output";
  }
  return { handle, size: info.size };
};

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

/**
 * A fetch's CPU priority (nice): below a build's, so the one build at a
 * time keeps its CPU, yet not the lowest (which gets about 1.5% beside a
 * busy build on Linux), so a cold fetch still moves. Deleting runs at the
 * lowest (discard.ts).
 */
const fetchPriority = 10;

/**
 * One fetch of `lock` by the store's process, outside any build's turn,
 * below a build's priority, held to `budget` of the disk, its progress and
 * its memory, never to a time (store.ts): laid out (where its App is), or
 * only fetched (for its types). What it leaves unfinished is deleted in
 * the background; `leftovers` is told when that ends.
 */
export const fetchStep = async (
  place: BuildPlace,
  lock: GraspLock,
  {
    layout,
    optional,
    budget,
    leftovers,
    downloads,
  }: {
    layout: boolean;
    optional: readonly string[];
    budget: number;
    leftovers: (deleting: Promise<unknown>) => void;
    /** Told the fetch's downloads that came wrong, once its process answers. */
    downloads: (counts: { refetched: number; wrongLength: number }) => void;
  }
): Promise<{ appDir: string } | { limit: Limit }> => {
  const work = randomUUID();
  const ran = await runChild(
    {
      mode: "store",
      storeDir: place.storeDir,
      packagesUrl: place.packagesUrl,
      lock,
      optional: [...optional],
      layout,
      work,
      limits: childLimitsOf(place.limits, budget),
    },
    {
      deadline: Number.POSITIVE_INFINITY,
      rssBytes: place.limits.storeRssBytes,
      heapMb: place.limits.buildHeapMb,
      user: place.storeUser,
      priority: fetchPriority,
    }
  );
  const { deleting } = discard(
    path.join(place.storeDir, "work", work),
    trashOf(place).store,
    place.storeUser
  );
  leftovers(deleting);
  if (ran.kind === "limit") {
    return { limit: ran.limit };
  }
  if (ran.kind === "unavailable") {
    throw new BuildError(ran.reason, "unavailable");
  }
  const { answer } = ran;
  if ("downloads" in answer && answer.downloads !== undefined) {
    downloads(answer.downloads);
  }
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
  const folder = await lstat(outDir);
  if (!folder.isDirectory()) {
    throw new BuildError(notPlain, "refused");
  }
  const names = await readdir(outDir);
  for (const name of names.toSorted()) {
    if (name.endsWith(".js")) {
      // oxlint-disable-next-line no-await-in-loop -- one file after another, counted as read
      const opened = await openWritten(
        path.join(outDir, name),
        limits.moduleBytes
      );
      if (opened === "output") {
        return "output";
      }
      total += opened.size;
      if (total > limits.outputBytes) {
        // oxlint-disable-next-line no-await-in-loop -- closed before the answer
        await opened.handle.close();
        return "output";
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- as above
        files.set(name, await opened.handle.readFile("utf-8"));
      } finally {
        // oxlint-disable-next-line no-await-in-loop -- as above
        await opened.handle.close();
      }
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
      {
        deadline,
        rssBytes: place.limits.rssBytes,
        heapMb: place.limits.buildHeapMb,
        user: place.buildUser,
        killAll: true,
        threads: place.limits.buildThreads,
      }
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
    discardOwn(place, folder);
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

/** Every entry `imports` names of `lock` refused for `limit`. */
export const refusedFor = (
  limit: Limit,
  lock: GraspLock,
  imports: PackageImports,
  limits: BuilderLimits
): PackageBuildAnswer => {
  const entries = Object.keys(imports).filter((entry) =>
    lock.entries.includes(entry)
  );
  return {
    ok: true,
    modules: {},
    chunks: {},
    refused: Object.fromEntries(
      entries.map((entry) => [
        entry,
        [limitRefusal(limit, entry, entries.length === 1, limits)],
      ])
    ),
    commonJs: [],
  };
};

/**
 * The entries `imports` names of `lock`, laid out at `appDir` (fetchStep),
 * built for `target`, timed from the moment its turn came (`started`):
 * each entry's module (by entry), the chunks they share, why each one
 * that can't build doesn't, and which stand in for a CommonJS module.
 */
export const buildPackages = async (
  place: BuildPlace,
  lock: GraspLock,
  appDir: string,
  imports: PackageImports,
  target: BuildTarget,
  started: number
): Promise<PackageBuildAnswer> => {
  const entries = Object.entries(imports)
    .filter(([entry]) => lock.entries.includes(entry))
    .toSorted(([a], [b]) => (a < b ? -1 : 1));
  return await built(
    place,
    appDir,
    target,
    entries,
    started + place.limits.buildMs
  );
};
