/**
 * Folders the builder is done with, out of the way at once and deleted in
 * the background, never in a build's turn: one of millions of entries (a
 * stopped process's half-made store folder, a hostile fetch's own) takes
 * minutes to delete, which would hold every build behind it. Each is
 * renamed into a `trash` folder beside it (one rename, on the same disk),
 * then deleted there, at the lowest CPU priority, by a process of the
 * builder's own runtime (the image has no shell or `rm`) running as the
 * user the folder is for, which owns `trash`: root never walks a folder
 * another user made. A deletion that is stopped (a build's processes are
 * all killed after it, run.ts) is taken up by the next, which empties the
 * whole of `trash`.
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chownSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
} from "node:fs";
import { setPriority } from "node:os";
import path from "node:path";

import type { ChildUser } from "./run.ts";

/** `paths` deleted by one process of the builder's runtime as `user`, at the lowest priority; whether it ended without an error. */
const deletedOnce = async (
  paths: readonly string[],
  user: ChildUser | undefined
): Promise<boolean> => {
  const deleting = spawn(
    process.execPath,
    [
      "-e",
      "for (const at of process.argv.slice(1)) require('node:fs').rmSync(at, { recursive: true, force: true });",
      ...paths,
    ],
    {
      detached: true,
      stdio: "ignore",
      env: { PATH: process.env.PATH ?? "" },
      ...user,
    }
  );
  if (deleting.pid !== undefined) {
    try {
      setPriority(deleting.pid, 19);
    } catch {
      // Not allowed here: it runs at the server's.
    }
  }
  const { promise, resolve } = Promise.withResolvers<boolean>();
  deleting.on("error", () => {
    resolve(false);
  });
  deleting.on("exit", (code) => {
    resolve(code === 0);
  });
  deleting.unref();
  return await promise;
};

/**
 * `paths` deleted in the background as `user`; ends once they are gone,
 * or once a deletion fails (what it couldn't delete, the next deletion
 * of the whole trash takes up). Never rejects.
 *
 * A deletion that ends cleanly is checked, not trusted: two may work in
 * one `trash` at once, and where one removes an entry the other was about
 * to, Node's `rmSync` (libstdc++'s `remove_all`, on Linux) stops there and
 * reports success, with the rest of its folder still on the disk. So what
 * is left is deleted again, until none is.
 */
const deletedAll = async (
  paths: readonly string[],
  user: ChildUser | undefined
): Promise<void> => {
  let left = paths;
  while (left.length > 0) {
    let clean = false;
    try {
      // oxlint-disable-next-line no-await-in-loop -- again only for what the last left
      clean = await deletedOnce(left, user);
    } catch {
      // Not started (no process to be had now): the next deletion takes it up.
    }
    left = left.filter((at) => existsSync(at));
    if (!clean) {
      return;
    }
  }
};

/**
 * Everything in `trash` but `except`, deleted in the background as
 * `user`; `deleting` ends once it is gone (`deletedAll`).
 */
export const emptyTrash = (
  trash: string,
  user?: ChildUser,
  except?: string
): { deleting: Promise<unknown> } => {
  let names: string[] = [];
  try {
    names = readdirSync(trash);
  } catch {
    // No trash yet.
  }
  const paths = names
    .map((name) => path.join(trash, name))
    .filter((at) => at !== except);
  return { deleting: deletedAll(paths, user) };
};

/**
 * `folder`, if there is one, moved into `trash` (made for `user`) at once,
 * in one step with whatever the caller checked just before; where it went,
 * or nothing if it can't be (gone already, a disk that can't be written
 * now).
 */
export const movedAside = (
  folder: string,
  trash: string,
  user: ChildUser | undefined
): string | undefined => {
  try {
    mkdirSync(trash, { recursive: true, mode: 0o700 });
    if (user !== undefined) {
      chownSync(trash, user.uid, user.gid);
    }
    const at = path.join(trash, randomUUID());
    renameSync(folder, at);
    return at;
  } catch {
    // What is left is made again or moved aside by the next request.
    return undefined;
  }
};

/**
 * `folder`, if there is one, moved into `trash` and deleted there in the
 * background as `user`, beside the rest of `trash` (others' leftovers, a
 * deletion that was stopped, a cache cleared for room); `deleting` ends
 * once `folder` alone is gone: an organization's next request waits for
 * what its own fetch left (server.ts), never for everything else the
 * trash holds, which may be gigabytes.
 */
export const discard = (
  folder: string,
  trash: string,
  user: ChildUser | undefined
): { deleting: Promise<unknown> } => {
  const moved = movedAside(folder, trash, user);
  void emptyTrash(trash, user, moved).deleting;
  return {
    deleting:
      moved === undefined ? Promise.resolve() : deletedAll([moved], user),
  };
};
