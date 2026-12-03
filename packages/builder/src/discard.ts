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
import { chown, mkdir, readdir, rename } from "node:fs/promises";
import path from "node:path";

import type { ChildUser } from "./run.ts";

/** Everything in `trash`, deleted in the background as `user`. */
export const emptyTrash = async (
  trash: string,
  user: ChildUser | undefined
): Promise<void> => {
  let names: string[];
  try {
    names = await readdir(trash);
  } catch {
    return;
  }
  if (names.length === 0) {
    return;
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
  deleting.on("error", () => {
    // Not deleted now: the next deletion takes it up.
  });
  deleting.unref();
};

/** `folder`, if there is one, moved into `trash` and deleted there in the background as `user`. */
export const discard = async (
  folder: string,
  trash: string,
  user: ChildUser | undefined
): Promise<void> => {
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
  await emptyTrash(trash, user);
};
