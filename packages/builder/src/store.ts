/**
 * The builder's packages on disk, read by Rolldown's own resolver.
 *
 * - `files/<sha512>/`: each package version unpacked once, keyed by its
 *   integrity, fetched from `packagesUrl` by the npm registry's tarball
 *   path and checked against the lock's integrity before a byte of it is
 *   unpacked. Shared by every build: public package files, never written
 *   again.
 * - `locks/<lock hash>/`: one lock laid out as pnpm lays out a project,
 *   `<name@version>/node_modules/<name>` holding the version's files (hard
 *   links to `files/`) with its own lock edges beside it as links, and
 *   `app/node_modules/` the App's own packages. A bare import then reaches
 *   only what the importing version depends on in the lock, by plain
 *   resolution, as there is no `node_modules` above `locks/`. Per lock, not
 *   per version, as the same version can have other dependencies in
 *   another App's lock. Made once and kept: an App's next build of the
 *   same lock finds it ready.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  link,
  mkdir,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import {
  graspLockHash,
  megabytes,
  npmTarballPath,
  packageLimits,
  registryLimits,
} from "@grasp-os/shared/packages";
import type { GraspLock, LockedPackage } from "@grasp-os/shared/packages";
import { createTarDecoder } from "modern-tar";

import { builderLimits } from "./settings.ts";

/**
 * Why a package can't be used: `refused`, the same every time (a refusal
 * to cache), or `unavailable`, which may pass (asked again later).
 */
export class StoreError extends Error {
  override name = "StoreError";
  readonly kind: "refused" | "unavailable";

  constructor(message: string, kind: "refused" | "unavailable") {
    super(message);
    this.kind = kind;
  }
}

/** A refusal of the store's, the same every time. */
const refusal = (message: string): StoreError =>
  new StoreError(message, "refused");

/** A version's folder in a lock's layout: a scope's `/` as `+`. */
export const versionFolder = (name: string, version: string): string =>
  `${name.replace("/", "+")}@${version}`;

/** The SHA-512 of `integrity` (an SRI string, `sha512-<base64>` among others), in base64. */
export const sha512Of = (integrity: string): string | undefined =>
  integrity
    .split(/\s+/u)
    .find((part) => part.startsWith("sha512-"))
    ?.slice("sha512-".length);

/**
 * `path` inside a package, its `..` and `.` resolved, or undefined where it
 * would leave the package or reach into a nested `node_modules`, which a
 * package's own files never are.
 */
const withinPackage = (inner: string): string | undefined => {
  if (inner.startsWith("/") || inner.includes("\\")) {
    return undefined;
  }
  const segments: string[] = [];
  for (const segment of inner.split("/")) {
    if (segment === "..") {
      if (segments.pop() === undefined) {
        return undefined;
      }
    } else if (segment !== "." && segment !== "") {
      segments.push(segment);
    }
  }
  return segments.includes("node_modules") ? undefined : segments.join("/");
};

/** `response`'s body, refused past `limit` bytes as it comes. */
const bodyOf = async (
  response: Response,
  limit: number,
  who: string
): Promise<Uint8Array> => {
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one chunk after another
    const next = await reader?.read();
    if (next === undefined || next.done) {
      break;
    }
    size += next.value.byteLength;
    if (size > limit) {
      // oxlint-disable-next-line no-await-in-loop -- once, as the loop ends
      await reader?.cancel();
      throw refusal(
        `${who}'s tarball is more than ${megabytes(limit)}, more than a package may be.`
      );
    }
    parts.push(next.value);
  }
  return Buffer.concat(parts);
};

/** Each plain file of a gzipped npm tarball, `package/` taken off, written under `into`; refused past the unpacked limit. */
const unpack = async (
  tarball: Uint8Array,
  into: string,
  who: string
): Promise<void> => {
  let left = packageLimits.unpackedBytes;
  const entries = new Blob([new Uint8Array(tarball)])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"))
    .pipeThrough(createTarDecoder({ strict: true }))
    .getReader();
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one entry after another
      const next = await entries.read();
      if (next.done) {
        return;
      }
      const { header, body } = next.value;
      const inner = withinPackage(
        header.name.split("/").filter(Boolean).slice(1).join("/")
      );
      // oxlint-disable-next-line no-await-in-loop -- read whole before the next
      const bytes = new Uint8Array(await new Response(body).arrayBuffer());
      left -= bytes.byteLength;
      if (left < 0) {
        throw refusal(
          `${who} unpacks to more than ${megabytes(packageLimits.unpackedBytes)}, more than a package may be.`
        );
      }
      if (
        (header.type ?? "file") === "file" &&
        inner !== undefined &&
        inner !== ""
      ) {
        const file = path.join(into, inner);
        // oxlint-disable-next-line no-await-in-loop -- as above
        await mkdir(path.dirname(file), { recursive: true });
        // oxlint-disable-next-line no-await-in-loop -- as above
        await writeFile(file, bytes);
      }
    }
  } catch (error) {
    throw error instanceof StoreError
      ? error
      : refusal(`${who}'s tarball can't be read.`);
  }
};

/** `from`'s files, hard-linked under `to`, its folders made. */
const linkedTree = async (from: string, to: string): Promise<void> => {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    // oxlint-disable-next-line no-await-in-loop -- one entry after another
    await (entry.isDirectory()
      ? linkedTree(source, target)
      : link(source, target));
  }
};

/** Runs `work` on each of `items`, at most `atOnce` at a time. */
const eachAtMost = async <T>(
  items: readonly T[],
  atOnce: number,
  work: (item: T) => Promise<void>
): Promise<void> => {
  const left = [...items].toReversed();
  const lane = async (): Promise<void> => {
    for (let item = left.pop(); item !== undefined; item = left.pop()) {
      // oxlint-disable-next-line no-await-in-loop -- each lane one at a time
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: atOnce }, lane));
};

/** The store at `root`, fetching from `packagesUrl`. */
export const storeAt = (root: string, packagesUrl: string) => {
  const files = path.join(root, "files");
  const locks = path.join(root, "locks");
  const work = path.join(root, "work");
  /** Where version `locked`'s files are, once unpacked. */
  const filesOf = (locked: LockedPackage): string => {
    const sha512 = sha512Of(locked.integrity) ?? "";
    return path.join(
      files,
      Buffer.from(sha512, "base64").toString("hex").slice(0, 64)
    );
  };
  /** Version `locked` fetched, checked and unpacked, unless it is already. */
  const fetched = async (locked: LockedPackage): Promise<void> => {
    const at = filesOf(locked);
    if (existsSync(at)) {
      return;
    }
    const who = `${locked.name}@${locked.version}`;
    const sha512 = sha512Of(locked.integrity);
    if (sha512 === undefined) {
      throw refusal(`${who} has no SHA-512 integrity in the lock.`);
    }
    let response: Response;
    try {
      response = await fetch(
        new URL(npmTarballPath(locked.name, locked.version), packagesUrl),
        { headers: { "x-integrity": `sha512-${sha512}` }, redirect: "error" }
      );
    } catch {
      throw new StoreError(`${who} can't be fetched now.`, "unavailable");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw response.status === 404 || response.status === 422
        ? refusal(`${who} isn't where packages are fetched from.`)
        : new StoreError(`${who} can't be fetched now.`, "unavailable");
    }
    const tarball = await bodyOf(response, registryLimits.archiveBytes, who);
    if (createHash("sha512").update(tarball).digest("base64") !== sha512) {
      throw refusal(
        `${who}'s tarball doesn't match the integrity in the lock.`
      );
    }
    await mkdir(work, { recursive: true });
    const unpacking = path.join(
      work,
      `files-${createHash("sha256").update(at).digest("hex").slice(0, 16)}`
    );
    await rm(unpacking, { recursive: true, force: true });
    try {
      await unpack(tarball, unpacking, who);
      await mkdir(files, { recursive: true });
      await rename(unpacking, at);
    } finally {
      await rm(unpacking, { recursive: true, force: true });
    }
  };
  return {
    filesOf,
    fetched,
    /**
     * `lock` laid out (above), each of its versions fetched first; where
     * the App's own packages are, for its entries to resolve from.
     */
    laidOut: async (lock: GraspLock): Promise<string> => {
      const at = path.join(locks, await graspLockHash(lock));
      const app = path.join(at, "app");
      if (existsSync(app)) {
        return app;
      }
      const versions = Object.values(lock.packages).toSorted((a, b) =>
        `${a.name}@${a.version}` < `${b.name}@${b.version}` ? -1 : 1
      );
      await eachAtMost(versions, builderLimits.fetchesAtOnce, fetched);
      await mkdir(work, { recursive: true });
      const making = path.join(work, `lock-${path.basename(at)}`);
      await rm(making, { recursive: true, force: true });
      try {
        /** Links `name` in `modules` to version `version`'s folder of this layout. */
        const edge = async (
          modules: string,
          name: string,
          version: string
        ): Promise<void> => {
          const target = path.join(
            making,
            versionFolder(name, version),
            "node_modules",
            name
          );
          const from = path.join(modules, name);
          await mkdir(path.dirname(from), { recursive: true });
          await symlink(path.relative(path.dirname(from), target), from, "dir");
        };
        for (const locked of versions) {
          const modules = path.join(
            making,
            versionFolder(locked.name, locked.version),
            "node_modules"
          );
          // oxlint-disable-next-line no-await-in-loop -- one version after another
          await linkedTree(filesOf(locked), path.join(modules, locked.name));
          for (const [name, version] of Object.entries(locked.dependencies)) {
            // A package depending on its own name reaches itself.
            if (name !== locked.name) {
              // oxlint-disable-next-line no-await-in-loop -- as above
              await edge(modules, name, version);
            }
          }
        }
        await mkdir(path.join(making, "app", "node_modules"), {
          recursive: true,
        });
        for (const [name, version] of Object.entries(lock.direct)) {
          // oxlint-disable-next-line no-await-in-loop -- as above
          await edge(path.join(making, "app", "node_modules"), name, version);
        }
        await mkdir(locks, { recursive: true });
        await rename(making, at);
      } finally {
        await rm(making, { recursive: true, force: true });
      }
      return app;
    },
  };
};

export type Store = ReturnType<typeof storeAt>;
