/**
 * The lock a build of the compiler holds on its assets (build-lock.ts),
 * taken by `withBuildLock` itself: two builds started together, through
 * the whole build, are build-lock-race.test.ts.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { heldLock, removeScratch, scratch } from "./build-harness.ts";
import { ownerName, startOf, withBuildLock } from "./build-lock.ts";
import { compilerLock } from "./src/kit.ts";

/** What a build sees of the lock while it runs: the files in it. */
const ownersWhileBuilding = async (assets: string): Promise<string[]> =>
  await withBuildLock(
    compilerLock(assets),
    "the App compiler",
    async () =>
      await Promise.resolve(readdirSync(compilerLock(assets)).toSorted())
  );

/** This process, as the lock names its owner. */
const thisBuild = (): string => ownerName(process.pid, startOf(process.pid));

describe("the compiler's build lock", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await removeScratch();
  });

  it("words a process's start time the same in every time zone and language", () => {
    const { LC_ALL: language, TZ: zone } = process.env;
    const worded: string[] = [];
    try {
      for (const [timeZone, locale] of [
        ["Asia/Tokyo", "C"],
        ["America/New_York", "nl_NL.UTF-8"],
      ] as const) {
        process.env.TZ = timeZone;
        process.env.LC_ALL = locale;
        worded.push(startOf(process.pid));
      }
    } finally {
      for (const [name, value] of [
        ["TZ", zone],
        ["LC_ALL", language],
      ] as const) {
        if (value === undefined) {
          Reflect.deleteProperty(process.env, name);
        } else {
          process.env[name] = value;
        }
      }
    }
    expect(worded[0]).not.toBe("unknown");
    expect(worded[1]).toBe(worded[0]);
  });

  it("waits for a build that holds the lock, then builds and lets it go", async () => {
    const dir = scratch();
    const assets = path.join(dir, "assets");
    // Another build, as far as the lock says: this process, which runs
    // and started when the lock says it did.
    const lock = heldLock(assets, process.pid, startOf(process.pid));
    const { promise: waiting, resolve: saidWaiting } =
      Promise.withResolvers<string>();
    vi.spyOn(console, "error").mockImplementation((said: string) => {
      saidWaiting(said);
    });
    let built = false;

    const building = withBuildLock(
      compilerLock(assets),
      "the App compiler",
      async () => {
        built = true;
        return await Promise.resolve(readdirSync(lock));
      }
    );
    try {
      await expect(waiting).resolves.toBe(
        "Waiting for another build of the App compiler."
      );
      // Nothing of the build has run while it waits.
      expect(built).toBeFalsy();
    } finally {
      // Whatever failed above: the lock let go, and the build settled here,
      // never left retrying or rejecting with no one to hear it.
      rmSync(lock, { recursive: true, force: true });
      await building.catch(() => {});
    }

    await expect(building).resolves.toStrictEqual([thisBuild()]);
    // Nothing left beside the assets: not the lock, nor the build's own.
    expect(readdirSync(dir)).toStrictEqual([]);
  });

  it("takes over the lock of a build that no longer runs", async () => {
    const dir = scratch();
    const assets = path.join(dir, "assets");
    // A process that has ended: its ID is no running build's.
    const { pid: ended } = spawnSync(process.execPath, ["-e", ""]);
    heldLock(assets, ended, startOf(process.pid));

    await expect(ownersWhileBuilding(assets)).resolves.toStrictEqual([
      thisBuild(),
    ]);
    expect(readdirSync(dir)).toStrictEqual([]);
  });

  it("takes over the lock of a build whose process ID another process has now", async () => {
    const dir = scratch();
    const assets = path.join(dir, "assets");
    // The owner's ID is this process's, which runs, but the owner started
    // at another time: it was another process, which is gone.
    heldLock(assets, process.pid, "Thu-Jan-1-00-00-00-1970");

    await expect(ownersWhileBuilding(assets)).resolves.toStrictEqual([
      thisBuild(),
    ]);
    expect(readdirSync(dir)).toStrictEqual([]);
  });

  it("lets the lock go when the build fails", async () => {
    const dir = scratch();
    const assets = path.join(dir, "assets");

    await expect(
      withBuildLock(compilerLock(assets), "the App compiler", async () => {
        await Promise.resolve();
        throw new Error("The build failed.");
      })
    ).rejects.toThrow("The build failed.");
    expect(readdirSync(dir)).toStrictEqual([]);
  });
});
