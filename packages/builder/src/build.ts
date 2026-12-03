/**
 * One build of the entries an App takes of its lock (`buildPackages`):
 * the lock laid out (store.ts), then Rolldown in a fresh process of its
 * own (child.ts), held to the builder's limits (settings.ts): past its
 * time or memory it is killed, and its files past their size are refused,
 * every entry with the sentence that says so. A build that fails is told
 * apart entry by entry, each alone, so only the entries that can't build
 * are refused and the rest build together; a name an entry turns out not
 * to export is left out and the build made again, for the App's own
 * check to refuse the import that takes it.
 */
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

import { builderLimits } from "./settings.ts";
import type { BuildTarget } from "./settings.ts";
import type { Store } from "./store.ts";
import { childAnswerSchema } from "./task.ts";
import type { ChildAnswer, ChildTask } from "./task.ts";

/** The process a build runs in: child.ts beside this module, or child.js in the image's bundle. */
const childFile = fileURLToPath(
  new URL(
    import.meta.url.endsWith(".ts") ? "./child.ts" : "./child.js",
    import.meta.url
  )
);

/** A limit a build was stopped at. */
type Limit = "time" | "memory" | "output";

/** What one run of the child came to. */
type Ran =
  | Exclude<ChildAnswer, { ok: true }>
  | { ok: false; limit: Limit }
  | { ok: true; files: Map<string, string>; commonJs: string[] };

/** Process `pid`'s resident memory in bytes, or 0 once it is gone: Linux's own count, or `ps` elsewhere. */
const residentBytes = (pid: number): number => {
  try {
    const status = readFileSync(`/proc/${pid}/status`, "utf-8");
    return (
      Number(/^VmRSS:\s+(?<kb>\d+) kB/mu.exec(status)?.groups?.kb ?? 0) * 1024
    );
  } catch {
    // Not Linux: below.
  }
  try {
    const rss = execFileSync("ps", ["-o", "rss=", "-p", String(pid)], {
      encoding: "utf-8",
    });
    return Number(rss.trim()) * 1024 || 0;
  } catch {
    return 0;
  }
};

/** The sentence a limit refuses each entry with. */
const limitRefusal = (limit: Limit, entry: string, alone: boolean): string =>
  limit === "time"
    ? `The App's packages took longer than ${builderLimits.buildMs / 1000} seconds to build.`
    : tooLargeSentence(entryPackage(entry), alone);

/** The `.js` files the child wrote, by name, or the limit their size passes. */
const filesOf = async (
  outDir: string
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
        Buffer.byteLength(text) > builderLimits.moduleBytes ||
        total > builderLimits.outputBytes
      ) {
        return "output";
      }
      files.set(name, text);
    }
  }
  return files;
};

/** The child run once on `task`, until `deadline` (a time in ms). */
const runChild = async (task: ChildTask, deadline: number): Promise<Ran> => {
  const taskFile = path.join(path.dirname(task.outDir), "task.json");
  await writeFile(taskFile, JSON.stringify(task));
  const child = spawn(process.execPath, [childFile, taskFile], {
    stdio: ["ignore", "pipe", "ignore"],
    // Nothing of the server's environment: no address, key or setting
    // reaches the process that reads the packages.
    env: { PATH: process.env.PATH ?? "" },
  });
  let out = "";
  child.stdout.setEncoding("utf-8");
  child.stdout.on("data", (text: string) => {
    out += text;
  });
  let limit: Limit | undefined;
  const watch = setInterval(() => {
    if (Date.now() > deadline) {
      limit = "time";
    } else if (
      child.pid !== undefined &&
      residentBytes(child.pid) > builderLimits.rssBytes
    ) {
      limit = "memory";
    }
    if (limit !== undefined) {
      child.kill("SIGKILL");
    }
  }, 100);
  const closed: unknown[] = await once(child, "close");
  const [code] = closed;
  clearInterval(watch);
  if (limit !== undefined) {
    return { ok: false, limit };
  }
  if (code !== 0) {
    // Killed from outside (the host's own memory limit) or crashed.
    return { ok: false, limit: "memory" };
  }
  const answer = childAnswerSchema.parse(JSON.parse(out));
  if (!answer.ok) {
    return answer;
  }
  const files = await filesOf(task.outDir);
  return typeof files === "string"
    ? { ok: false, limit: files }
    : { ok: true, files, commonJs: answer.commonJs };
};

/** The answer for the built `todo`, from the files the child wrote. */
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
 * What is left to build after `task` failed as `ran` says: nothing past a
 * limit, every entry refused; the same entries without the names they
 * don't export; or, of several, those that build alone, the others
 * refused each with its own reason (all of them, with the build's, where
 * each builds alone and not all together).
 */
const afterFailure = async (
  buildAlone: (
    entry: string,
    names: readonly string[]
  ) => Promise<PackageBuildAnswer>,
  task: ChildTask,
  ran: Exclude<Ran, { ok: true }>,
  refused: Record<string, string[]>,
  namesOf: ReadonlyMap<string, Set<string>>
): Promise<string[]> => {
  const todo = task.entries.map(([entry]) => entry);
  if ("limit" in ran) {
    for (const entry of todo) {
      refused[entry] = [limitRefusal(ran.limit, entry, todo.length === 1)];
    }
    return [];
  }
  if ("missing" in ran) {
    for (const [entry, name] of ran.missing) {
      namesOf.get(entry)?.delete(name);
    }
    return todo;
  }
  const failing = new Map<string, string[]>();
  if (todo.length > 1) {
    for (const [entry, names] of task.entries) {
      // oxlint-disable-next-line no-await-in-loop -- one entry at a time
      const alone = await buildAlone(entry, names);
      const reasons = alone.ok ? alone.refused[entry] : undefined;
      if (reasons !== undefined) {
        failing.set(entry, reasons);
      }
    }
  }
  for (const entry of failing.size === 0 ? todo : failing.keys()) {
    refused[entry] = failing.get(entry) ?? [ran.refusal];
  }
  return failing.size === 0 ? [] : todo.filter((entry) => !failing.has(entry));
};

/** Builds `entries` (each with the names taken of it) of the lock laid out at `appDir`, until `deadline`. */
const built = async (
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
    // oxlint-disable-next-line no-await-in-loop -- built again only after the last build says why
    const work = await mkdtemp(path.join(os.tmpdir(), "grasp-build-"));
    const task: ChildTask = {
      appDir,
      outDir: path.join(work, "out"),
      target,
      entries: todo.map((entry) => [entry, [...(namesOf.get(entry) ?? [])]]),
    };
    try {
      // oxlint-disable-next-line no-await-in-loop -- as above
      const ran = await runChild(task, deadline);
      if (ran.ok) {
        return answered(todo, ran.files, ran.commonJs, refused);
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      todo = await afterFailure(
        async (entry, names) =>
          await built(appDir, target, [[entry, names]], deadline),
        task,
        ran,
        refused,
        namesOf
      );
    } finally {
      // oxlint-disable-next-line no-await-in-loop -- each build's own folder, gone before the next
      await rm(work, { recursive: true, force: true });
    }
  }
  return { ok: true, modules: {}, chunks: {}, refused, commonJs: [] };
};

/**
 * The entries `imports` names of `lock`, built for `target` from `store`:
 * each entry's module (by entry), the chunks they share, why each one
 * that can't build doesn't, and which stand in for a CommonJS module.
 */
export const buildPackages = async (
  store: Store,
  lock: GraspLock,
  imports: PackageImports,
  target: BuildTarget,
  started = Date.now()
): Promise<PackageBuildAnswer> => {
  const deadline = started + builderLimits.buildMs;
  const appDir = await store.laidOut(lock);
  const entries = Object.entries(imports)
    .filter(([entry]) => lock.entries.includes(entry))
    .toSorted(([a], [b]) => (a < b ? -1 : 1));
  return await built(appDir, target, entries, deadline);
};
