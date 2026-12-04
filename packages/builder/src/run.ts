/**
 * How the server starts a process of a build (child.ts): as the user its
 * task is for (`ChildUser`, set where the server runs as root: in the
 * builder's image, the store's user for `store`, the build's for the
 * others), with nothing of the server's environment, its task on standard
 * input. It is killed past its deadline or its memory (polled every
 * 100 ms: Linux's own count, or `ps` elsewhere), or once it prints more
 * than an answer is (`answerBytes`). When a build's process ends, every
 * process of the build's user is killed too: nothing it started outlives
 * it, to read or change what the server reads next. What it came to: its answer, the
 * limit it was killed at, or unavailable (stopped by anything else: the
 * host's memory, a crash), which is never a refusal.
 */
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { setPriority } from "node:os";
import { fileURLToPath } from "node:url";

import { builderLimits } from "./settings.ts";
import { childAnswerSchema } from "./task.ts";
import type { ChildAnswer, ChildTask } from "./task.ts";

/** A user a process runs as. */
export interface ChildUser {
  uid: number;
  gid: number;
}

/**
 * The most a process prints, killed past it: an answer names only what
 * its request named (entries, the names taken of them), with one sentence
 * of why, so it is never longer than a request and that sentence. Bounds
 * what the server holds of a process it doesn't trust.
 */
const answerBytes = builderLimits.requestBytes + 64 * 1024;

/**
 * The store's and the build's users, from `env`'s `BUILDER_STORE_USER`
 * and `BUILDER_BUILD_USER` (`uid:gid`, never root's). Running as root
 * (`uid` 0) without both, it refuses to start rather than run every
 * package's build as root.
 */
export const childUsersOf = (
  env: Readonly<Record<string, string | undefined>>,
  uid: number | undefined
): { storeUser?: ChildUser; buildUser?: ChildUser } => {
  const userOf = (name: string): ChildUser | undefined => {
    const value = env[name];
    if (value === undefined || value === "") {
      return undefined;
    }
    const match = /^(?<user>[1-9]\d*):(?<group>[1-9]\d*)$/u.exec(value);
    if (match?.groups?.user === undefined || match.groups.group === undefined) {
      throw new Error(`${name} is not uid:gid of a user other than root`);
    }
    return { uid: Number(match.groups.user), gid: Number(match.groups.group) };
  };
  const storeUser = userOf("BUILDER_STORE_USER");
  const buildUser = userOf("BUILDER_BUILD_USER");
  if (uid === 0 && (storeUser === undefined || buildUser === undefined)) {
    throw new Error(
      "As root, the builder needs BUILDER_STORE_USER and BUILDER_BUILD_USER to run builds as"
    );
  }
  return { storeUser, buildUser };
};

/**
 * Every process of `user` killed, by a process of its own doing
 * `kill(-1)`, which reaches only that user's processes and not itself.
 */
const killedAll = async (user: ChildUser): Promise<void> => {
  const killer = spawn(
    process.execPath,
    // Again until none is left: a process forking as fast as it can is
    // outrun, as each round kills all of them at once.
    [
      "-e",
      "for (let round = 0; round < 1000; round += 1) { try { process.kill(-1, 'SIGKILL'); } catch { break; } }",
    ],
    { stdio: "ignore", env: { PATH: process.env.PATH ?? "" }, ...user }
  );
  try {
    await once(killer, "close");
  } catch {
    // It couldn't start: nothing of the user's is left to kill by it.
  }
};

/** The process a build runs in: child.ts beside this module, or child.js in the image's bundle. */
const childFile = fileURLToPath(
  new URL(
    import.meta.url.endsWith(".ts") ? "./child.ts" : "./child.js",
    import.meta.url
  )
);

/** What a run came to. */
export type Ran =
  | { kind: "answer"; answer: ChildAnswer }
  | { kind: "limit"; limit: "time" | "memory" }
  | { kind: "unavailable"; reason: string };

/** Process `pid`'s resident memory in bytes, or 0 once it is gone. */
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

/** What a process came to: how it ended, what it printed, and the limit it was killed at, if any. */
interface Ended {
  code: unknown;
  out: string;
  overflow: boolean;
  failed: string;
  limit?: "time" | "memory";
}

/** Options of a run: see `runChild`. */
interface RunOptions {
  deadline: number;
  rssBytes: number;
  user: ChildUser | undefined;
  priority?: number;
  killAll?: boolean;
}

/** `file` run with `input` on its standard input, as `runChild` says. */
export const runProcess = async (
  file: string,
  input: string,
  { deadline, rssBytes, user, priority = 0, killAll = false }: RunOptions
): Promise<Ended> => {
  const child = spawn(process.execPath, [file], {
    stdio: ["pipe", "pipe", "pipe"],
    // Nothing of the server's environment: no address, key or setting
    // reaches the process that reads the packages.
    env: { PATH: process.env.PATH ?? "" },
    ...user,
  });
  if (priority !== 0 && child.pid !== undefined) {
    try {
      setPriority(child.pid, priority);
    } catch {
      // Not allowed here: it runs at the server's.
    }
  }
  const ended: Ended = { code: null, out: "", overflow: false, failed: "" };
  // The end of what it printed as it failed, for the server's log.
  child.stderr.setEncoding("utf-8");
  child.stderr.on("data", (text: string) => {
    ended.failed = (ended.failed + text).slice(-2048);
  });
  child.stdout.setEncoding("utf-8");
  child.stdout.on("data", (text: string) => {
    if (ended.out.length + text.length > answerBytes) {
      ended.overflow = true;
      child.kill("SIGKILL");
      return;
    }
    ended.out += text;
  });
  child.stdin.end(input);
  // Ended when it exits, not when its output closes: a process it started
  // may hold that open. Every process of a build's user is killed then,
  // and as soon as a limit fires.
  const exited = once(child, "exit");
  const closed = once(child, "close");
  const cleaned = async (): Promise<void> => {
    if (killAll && user !== undefined) {
      await killedAll(user);
    }
  };
  const watch = setInterval(() => {
    if (ended.limit !== undefined) {
      return;
    }
    if (Date.now() > deadline) {
      ended.limit = "time";
    } else if (child.pid !== undefined && residentBytes(child.pid) > rssBytes) {
      ended.limit = "memory";
    }
    if (ended.limit !== undefined) {
      child.kill("SIGKILL");
      void cleaned();
    }
  }, 100);
  const exit: unknown[] = await exited;
  const [code] = exit;
  clearInterval(watch);
  await cleaned();
  // What it printed before it exited, read to the end, for at most a
  // second more: no longer, whatever still holds the output.
  const { promise: waited, resolve } = Promise.withResolvers<boolean>();
  const timer = setTimeout(() => {
    resolve(false);
  }, 1000);
  const settle = async (): Promise<void> => {
    await closed;
    resolve(true);
  };
  void settle();
  await waited;
  clearTimeout(timer);
  child.stdout.destroy();
  child.stderr.destroy();
  ended.code = code;
  return ended;
};

/**
 * `task` run in a process of its own, as `user`, until `deadline` (a
 * time in ms, or Infinity for a fetch, which its progress bounds) and
 * within `rssBytes`; at `priority` (a fetch's is below a build's, so the
 * build keeps the CPU); every process of `user` killed after it where
 * `killAll` (a build's, whose user runs nothing else at once).
 */
export const runChild = async (
  task: ChildTask,
  options: RunOptions
): Promise<Ran> => {
  // None is started past its build's time.
  if (Date.now() >= options.deadline) {
    return { kind: "limit", limit: "time" };
  }
  const { code, out, overflow, failed, limit } = await runProcess(
    childFile,
    JSON.stringify(task),
    options
  );
  if (limit !== undefined) {
    return { kind: "limit", limit };
  }
  let printed: unknown = null;
  try {
    printed = code === 0 && !overflow ? JSON.parse(out) : null;
  } catch {
    // Not an answer: unavailable, below.
  }
  const answer = childAnswerSchema.safeParse(printed);
  return answer.success
    ? { kind: "answer", answer: answer.data }
    : {
        kind: "unavailable",
        reason: `The build's process stopped (${String(code)}): ${failed.replaceAll(/\s+/gu, " ").trim().slice(-600)}`,
      };
};
