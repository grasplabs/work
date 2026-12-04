/**
 * Folders the builder is done with, out of the way at once and deleted in
 * the background, never in a build's turn: one of millions of entries (a
 * stopped process's half-made store folder, a hostile build's own) takes
 * minutes to delete, which would hold every build behind it. Each is
 * renamed into a `trash` folder beside it (one rename, on the same disk),
 * then deleted there by a process of the builder's own runtime (the image
 * has no shell or `rm`) running as the user the folder is for, which owns
 * `trash`: root never walks a folder another user made. A deletion
 * that is stopped (a build's processes are all killed after it, run.ts)
 * is taken up by the next, which empties the whole of `trash`.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chown, mkdir, readdir, rename } from "node:fs/promises";
import { setPriority } from "node:os";
import path from "node:path";

import type { ChildUser } from "./run.ts";

/** Process `pid` at the lowest CPU priority, as fetches are: deleting never slows a build, nor a fetch beside it. */
const lowest = (pid: number | undefined): void => {
  if (pid !== undefined) {
    try {
      setPriority(pid, 19);
    } catch {
      // Not allowed here: it runs at the server's.
    }
  }
};

/** Everything in `trash`, deleted in the background as `user`; `deleting` ends when it is. */
export const emptyTrash = async (
  trash: string,
  user: ChildUser | undefined
): Promise<{ deleting: Promise<unknown> }> => {
  let names: string[];
  try {
    names = await readdir(trash);
  } catch {
    return { deleting: Promise.resolve() };
  }
  if (names.length === 0) {
    return { deleting: Promise.resolve() };
  }
  const deleting = spawn(
    process.execPath,
    [
      "-e",
      "for (const at of process.argv.slice(1)) require('node:fs').rmSync(at, { recursive: true, force: true });",
      ...names.map((name) => path.join(trash, name)),
    ],
    {
      detached: true,
      stdio: "ignore",
      env: { PATH: process.env.PATH ?? "" },
      ...user,
    }
  );
  lowest(deleting.pid);
  const { promise, resolve } = Promise.withResolvers<boolean>();
  // Ended either way: what it couldn't delete, the next deletion takes up.
  deleting.on("error", () => {
    resolve(true);
  });
  deleting.on("exit", () => {
    resolve(true);
  });
  deleting.unref();
  return { deleting: promise };
};

/**
 * `folders` deleted now, as `user`, the caller waiting: packages cleared
 * from the store for a fetch that needs their room (cache.ts), which
 * waits for it outside any build's turn.
 */
export const deletedNow = async (
  folders: readonly string[],
  user: ChildUser | undefined
): Promise<void> => {
  if (folders.length === 0) {
    return;
  }
  const deleting = spawn(
    process.execPath,
    [
      "-e",
      "for (const at of process.argv.slice(1)) require('node:fs').rmSync(at, { recursive: true, force: true });",
      ...folders,
    ],
    { stdio: "ignore", env: { PATH: process.env.PATH ?? "" }, ...user }
  );
  lowest(deleting.pid);
  try {
    await once(deleting, "close");
  } catch {
    // It couldn't start: what is left is cleared next time.
  }
};

/** `folder`, if there is one, moved into `trash` and deleted there in the background as `user`; `deleting` ends when it is. */
export const discard = async (
  folder: string,
  trash: string,
  user: ChildUser | undefined
): Promise<{ deleting: Promise<unknown> }> => {
  try {
    await mkdir(trash, { recursive: true, mode: 0o700 });
    if (user !== undefined) {
      await chown(trash, user.uid, user.gid);
    }
    await rename(folder, path.join(trash, randomUUID()));
  } catch {
    // Gone already, or a disk that can't be written now: what is left is
    // made again or moved aside by the next build.
  }
  return await emptyTrash(trash, user);
};
