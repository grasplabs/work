/**
 * The supervisor's own folders: its directory and the sockets in it, the
 * package builder's, and what a supervisor that crashed left behind.
 */
import { once } from "node:events";
import { chmodSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import type { Stats } from "node:fs";
import { connect } from "node:net";
import path from "node:path";

import type { Settings } from "./settings.ts";

/** The supervisor's directory's prefix, and its socket's name in it. */
export const dirPrefix = "grasp-sandbox-";
export const supervisorSocket = "supervisor.sock";
export const builderSocketName = "builder.sock";

/**
 * The longest path a Unix socket may have, in bytes: `sun_path` less its
 * NUL, 108 on Linux and 104 on macOS and the BSDs. Every process's socket
 * (`pN.sock`) is shorter than the supervisor's.
 */
export const maxSocketPathBytes = process.platform === "linux" ? 107 : 103;

/**
 * Whether `stat`, an `lstat` of a path, is a real directory (no link to
 * one) that this process's user owns: what it may make its own or remove
 * (`ownBuilderFolder`, `clearLeftovers`).
 */
const ownDirectory = (stat: Stats): boolean => {
  const uid = process.getuid?.();
  return (
    stat.isDirectory() &&
    !stat.isSymbolicLink() &&
    (uid === undefined || stat.uid === uid)
  );
};

/**
 * Makes `folder` the package builder's own, mode 0700, whether it was
 * there already or not, so no other user on the host reads or changes a
 * build core then keeps for good. A sandbox process that escaped V8 runs
 * as this same user, which this doesn't stop (the same-user limit). One
 * it can't make is left to the builder, which names `--builder-dir`; one
 * that is a link, or not a directory this user owns, is refused, naming
 * it too.
 */
export const ownBuilderFolder = (named: string): void => {
  // Resolved, so a trailing slash can't have a link read as its target.
  const folder = path.resolve(named);
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  } catch {
    return;
  }
  const refused = (why: string, cause?: unknown): Error =>
    new Error(
      `The package builder's folder ${folder} (--builder-dir) ${why}. Give it a folder of its own that this user owns.`,
      { cause }
    );
  if (!ownDirectory(lstatSync(folder))) {
    throw refused("is a link, or not a directory this user owns");
  }
  try {
    chmodSync(folder, 0o700);
  } catch (error) {
    throw refused("can't be made its own", error);
  }
};

/** Whether a supervisor answers on `socket`: one that crashed left it behind, answering no one. */
const answers = async (socket: string): Promise<boolean> => {
  const probe = connect(socket);
  try {
    await once(probe, "connect");
    return true;
  } catch {
    return false;
  } finally {
    probe.destroy();
  }
};

/**
 * Removes what supervisors that ended without stopping (a crash, a kill)
 * left in `parent`: each directory of theirs whose socket answers no one,
 * its package files with it. Only a real directory this user owns, whose
 * socket is a socket: one still starting, its socket not there yet, is
 * left alone, as is anything else of their name. One it can't remove is
 * logged and left, never stopping this one from starting.
 */
export const clearLeftovers = async (
  parent: string,
  log: Settings["log"]
): Promise<void> => {
  const sockets = readdirSync(parent)
    .filter((name) => name.startsWith(dirPrefix))
    .flatMap((name) => {
      const dir = path.join(parent, name);
      const socket = path.join(dir, supervisorSocket);
      try {
        return ownDirectory(lstatSync(dir)) && lstatSync(socket).isSocket()
          ? [socket]
          : [];
      } catch {
        return [];
      }
    });
  const answered = await Promise.all(sockets.map(answers));
  for (const [at, socket] of sockets.entries()) {
    if (answered[at] !== true) {
      try {
        rmSync(path.dirname(socket), { force: true, recursive: true });
      } catch (error) {
        log({
          event: "sandbox.leftover_kept",
          dir: path.dirname(socket),
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
};
