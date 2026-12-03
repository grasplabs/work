/**
 * How the server starts a process of a build (child.ts): as the user its
 * task is for (`ChildUser`, set where the server runs as root: in the
 * builder's image, the store's user for `store`, the build's for the
 * others), with nothing of the server's environment, its task on standard
 * input. It is killed past the build's deadline or its memory (polled
 * every 100 ms: Linux's own count, or `ps` elsewhere). What it came to:
 * its answer, the limit it was killed at, or unavailable (stopped by
 * anything else: the host's memory, a crash), which is never a refusal.
 */
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { childAnswerSchema } from "./task.ts";
import type { ChildAnswer, ChildTask } from "./task.ts";

/** A user a process runs as. */
export interface ChildUser {
  uid: number;
  gid: number;
}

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

/** `task` run in a process of its own, as `user`, until `deadline` (a time in ms) and within `rssBytes`. */
export const runChild = async (
  task: ChildTask,
  {
    deadline,
    rssBytes,
    user,
  }: { deadline: number; rssBytes: number; user: ChildUser | undefined }
): Promise<Ran> => {
  const child = spawn(process.execPath, [childFile], {
    stdio: ["pipe", "pipe", "ignore"],
    // Nothing of the server's environment: no address, key or setting
    // reaches the process that reads the packages.
    env: { PATH: process.env.PATH ?? "" },
    ...user,
  });
  let out = "";
  child.stdout.setEncoding("utf-8");
  child.stdout.on("data", (text: string) => {
    out += text;
  });
  child.stdin.end(JSON.stringify(task));
  let limit: "time" | "memory" | undefined;
  const watch = setInterval(() => {
    if (Date.now() > deadline) {
      limit = "time";
    } else if (child.pid !== undefined && residentBytes(child.pid) > rssBytes) {
      limit = "memory";
    }
    if (limit !== undefined) {
      child.kill("SIGKILL");
    }
  }, 100);
  const closed: unknown[] = await once(child, "close");
  clearInterval(watch);
  const [code] = closed;
  if (limit !== undefined) {
    return { kind: "limit", limit };
  }
  let printed: unknown = null;
  try {
    printed = code === 0 ? JSON.parse(out) : null;
  } catch {
    // Not an answer: unavailable, below.
  }
  const answer = childAnswerSchema.safeParse(printed);
  return answer.success
    ? { kind: "answer", answer: answer.data }
    : {
        kind: "unavailable",
        reason: `The build's process stopped (${String(code)}).`,
      };
};
