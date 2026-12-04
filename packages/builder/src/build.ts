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
 * a `BuildError` of kind `unavailable`, never a refusal. What a build
 * leaves behind is moved aside and deleted in the background
 * (discard.ts), never in its turn; what it wrote is read by the server
 * only as plain files, no link followed, once every process of the
 * build's user is gone (run.ts).
 */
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

import { discard, emptyTrash } from "./discard.ts";
import { runChild } from "./run.ts";
import type { ChildUser, Ran } from "./run.ts";
import type { BuilderLimits, BuildTarget } from "./settings.ts";
import { storeAt } from "./store.ts";
import type { DiskFloor } from "./store.ts";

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

/** `dir`, or its nearest folder that exists: where a store not made yet will be. */
export const nearestExisting = (dir: string): string => {
  let at = dir;
  while (!existsSync(at) && path.dirname(at) !== at) {
    at = path.dirname(at);
  }
  return at;
};

/** The disk under `at` (or where it will be): its free and total bytes and inodes. */
export const diskOf = async (at: string) => {
  const disk = await statfs(nearestExisting(at));
  return {
    freeBytes: disk.bavail * disk.bsize,
    totalBytes: disk.blocks * disk.bsize,
    freeInodes: disk.ffree,
    totalInodes: disk.files,
  };
};

/** The limits a process of the store or types is handed: this turn's disk floor among them. */
export const childLimitsOf = (
  { fetchesAtOnce, typesBytes }: BuilderLimits,
  floor: DiskFloor
) => ({ fetchesAtOnce, typesBytes, ...floor });

/** `bytes` for a person: MB, or GB past one. */
const sizeOf = (bytes: number): string =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : `${Math.round(bytes / 1024 ** 2)} MB`;

/** Whether folder `dir` holds anything. */
const holdsAny = async (dir: string): Promise<boolean> => {
  try {
    const names = await readdir(dir);
    return names.length > 0;
  } catch {
    return false;
  }
};

/**
 * Why a build stopped by time after fetching packages this turn isn't
 * refused: the time went on fetching, which the next try won't need.
 */
export const fetchedFirst =
  "The App's packages took their time being fetched: ask again.";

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

/** Where `place`'s store and builds put what they leave behind, to be deleted in the background. */
export const trashOf = (place: BuildPlace) => ({
  store: path.join(place.storeDir, "trash"),
  work: path.join(place.workDir, "trash"),
});

/** A build's own folder (`ownFolder`), moved aside and deleted in the background as the build's user. */
export const discardOwn = async (
  place: BuildPlace,
  folder: string
): Promise<void> => {
  await discard(folder, trashOf(place).work, place.buildUser);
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

/** The store's process run on `lock`: laid out (where its App is), or only fetched. */
export const storeStep = async (
  place: BuildPlace,
  lock: GraspLock,
  deadline: number,
  { layout, optional }: { layout: boolean; optional: readonly string[] }
): Promise<{ appDir: string; fetched: boolean } | { limit: Limit }> => {
  // This build's share of the disk as its turn starts: it stops once
  // the disk has less free than the rest (`diskShare`).
  let disk: Awaited<ReturnType<typeof diskOf>>;
  try {
    disk = await diskOf(place.storeDir);
  } catch (error) {
    throw new BuildError(
      `The store's disk can't be read: ${String(error)}`,
      "unavailable"
    );
  }
  const share = place.limits.diskShare;
  const floor = {
    bytes: Math.floor(disk.freeBytes * (1 - share)),
    inodes: Math.floor(disk.freeInodes * (1 - share)),
  };
  const kept = path.join(place.storeDir, "files");
  const laid = path.join(place.storeDir, "locks");
  // What the disk holds that can be cleared: packages fetched for other
  // builds, or a deletion still going on.
  const clearable =
    (await holdsAny(kept)) ||
    (await holdsAny(laid)) ||
    (await holdsAny(trashOf(place).store));
  // Versions already fetched whole: a build stopped by time that fetched
  // more is answered unavailable, to go on where it stopped, never refused.
  const versions = Object.values(lock.packages);
  const held = (): number => {
    const store = storeAt(place.storeDir, "", {
      fetchesAtOnce: 1,
      bytes: 0,
      inodes: 0,
    });
    return versions.filter((locked) => store.holds(locked)).length;
  };
  const heldBefore = held();
  const ran = await runChild(
    {
      mode: "store",
      storeDir: place.storeDir,
      packagesUrl: place.packagesUrl,
      lock,
      optional: [...optional],
      layout,
      limits: childLimitsOf(place.limits, floor),
    },
    { deadline, rssBytes: place.limits.rssBytes, user: place.storeUser }
  );
  // What a stopped process left half-made, out of the next one's way;
  // a deletion its user's processes' end stopped, taken up again.
  await (ran.kind !== "answer" || !ran.answer.ok
    ? discard(
        path.join(place.storeDir, "work"),
        trashOf(place).store,
        place.storeUser
      )
    : emptyTrash(trashOf(place).store, place.storeUser));
  if (ran.kind === "limit") {
    if (ran.limit === "time" && held() > heldBefore) {
      throw new BuildError(fetchedFirst, "unavailable");
    }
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
  if ("full" in answer) {
    if (clearable) {
      // Room taken by other builds' packages: cleared for the next try.
      for (const folder of [kept, laid]) {
        // oxlint-disable-next-line no-await-in-loop -- one rename after another
        await discard(folder, trashOf(place).store, place.storeUser);
      }
      throw new BuildError(
        "The builder's disk was full; its packages are being cleared.",
        "unavailable"
      );
    }
    throw new BuildError(
      `The App's packages need more room than the builder has: more than ${sizeOf(disk.freeBytes - floor.bytes)}, or ${(disk.freeInodes - floor.inodes).toLocaleString("en")} files and folders.`,
      "refused"
    );
  }
  return {
    appDir: "appDir" in answer ? answer.appDir : "",
    fetched: held() > heldBefore,
  };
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
    await discardOwn(place, folder);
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

/**
 * `entries` built, each with the names taken of it, until `deadline`;
 * stopped by time after this turn `fetched` packages, unavailable.
 */
const built = async (
  place: BuildPlace,
  appDir: string,
  target: BuildTarget,
  entries: readonly (readonly [string, readonly string[]])[],
  deadline: number,
  fetched: boolean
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
      if (ran.limit === "time" && fetched) {
        throw new BuildError(fetchedFirst, "unavailable");
      }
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
          deadline,
          fetched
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
  return await built(
    place,
    stored.appDir,
    target,
    entries,
    deadline,
    stored.fetched
  );
};
