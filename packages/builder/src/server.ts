/**
 * The builder's one way in, as a fetch handler: the same in its container
 * on Cloudflare (main.ts behind the gateway's `Builder` entrypoint) and
 * wherever else it runs. It reads requests and starts processes: no
 * package is read here (build.ts, child.ts).
 *
 * - `POST /build` `{ lock, target, imports }`: the entries `imports` takes
 *   of the lock, built, as `packageBuildAnswerSchema` says.
 * - `POST /types` `{ lock, types }`: the lock's types for the App's type
 *   check, as one object, at most `typesBytes`.
 * - `GET /health`: 200 once it serves.
 *
 * Each request goes through two phases (build.ts). First its lock is
 * fetched into the store, beside other organizations' fetches (at most
 * `fetchSlots`, one an organization), held to progress and its share of
 * the disk, never to a time: one that writes its whole share is refused,
 * whatever else the disk holds. Before a fetch, where the disk is low
 * (less free than `diskKeepFree` of the room the builder started with),
 * the least recently used packages no request uses are cleared until it
 * isn't (cache.ts); a request waits for what its own organization's last
 * fetch left to be deleted, never another's. Then, with the whole lock in
 * the store, it takes the build's turn, one build at a time, timed from
 * its turn. Where the disk stays low with nothing left to clear (space a
 * disk keeps after deleting), it says so (`/health` 503, `onExhausted`)
 * while idle, for its container to start again on a fresh disk. Both
 * places go round the organizations waiting, first come within each, so
 * one organization can't hold the others out. At most `requests` are in
 * the builder at once, `requestsPerOrganization` of one organization (the
 * `x-grasp-organization` header the gateway sets).
 *
 * Anything else is 404. A whole request that can't be done answers 422
 * with why, the same every time. 503 answers only what may pass: `busy`
 * (the builder holds its share of requests already, or a place or turn
 * didn't come within `waitMs`), or `unavailable` (the registry failed or
 * stalled, the disk is full of what other requests use now, a disk error,
 * a process stopped by the host). Either is asked again later.
 */
import { statfsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";

import {
  graspLockSchema,
  packageEntrySchema,
  packageTypesLockSchema,
} from "@grasp-os/shared/packages";
import type { GraspLock } from "@grasp-os/shared/packages";
import { z } from "zod";

import {
  BuildError,
  buildPackages,
  childLimitsOf,
  discardOwn,
  diskOf,
  fetchStep,
  nearestExisting,
  openWritten,
  ownFolder,
  refusedFor,
} from "./build.ts";
import type { BuildPlace } from "./build.ts";
import { clearRoom } from "./cache.ts";
import { laneOf } from "./lanes.ts";
import { runChild } from "./run.ts";
import { storeAt } from "./store.ts";

const buildRequestSchema = z.strictObject({
  lock: graspLockSchema,
  target: z.enum(["browser", "worker"]),
  imports: z.record(packageEntrySchema, z.array(z.string().min(1))),
});

const typesRequestSchema = z.strictObject({
  lock: graspLockSchema,
  types: packageTypesLockSchema,
});

const json = (status: number, body: unknown): Response =>
  Response.json(body, { status });

/** Why a lock is refused that doesn't fit the builder's disk with nothing else on it. */
const tooLargeTogether =
  "The App's packages are too large to use together. Choose fewer or smaller packages.";

/** Why a lock's types can't be given, the same every time. */
const typesRefusal = "The App's packages' types can't be read.";

/** A lock and its types lock, as one lock to fetch. */
const withTypes = (request: z.infer<typeof typesRequestSchema>) => ({
  ...request.lock,
  direct: { ...request.types.direct, ...request.lock.direct },
  packages: { ...request.types.packages, ...request.lock.packages },
});

/** The lock's types as one object, written in the build's turn by a process of the build's user, its store fetched, and streamed from its file. */
const typesOf = async (
  place: BuildPlace,
  request: z.infer<typeof typesRequestSchema>,
  started: number
): Promise<Response> => {
  const deadline = started + place.limits.buildMs;
  const { lock, types } = request;
  const folder = await ownFolder(place, place.buildUser);
  const outFile = path.join(folder, "types");
  let kept = false;
  try {
    const ran = await runChild(
      {
        mode: "types",
        storeDir: place.storeDir,
        outFile,
        lock,
        types,
        // Reads the store only: no share of the disk.
        limits: childLimitsOf(place.limits),
      },
      {
        deadline,
        rssBytes: place.limits.rssBytes,
        user: place.buildUser,
        killAll: true,
      }
    );
    if (ran.kind !== "answer") {
      return ran.kind === "limit"
        ? json(422, { refusal: typesRefusal })
        : json(503, { unavailable: true });
    }
    if ("refusal" in ran.answer) {
      return json(422, { refusal: ran.answer.refusal });
    }
    if (!ran.answer.ok) {
      return json(503, { unavailable: true });
    }
    const opened = await openWritten(outFile, place.limits.typesBytes);
    if (opened === "output") {
      return json(503, { unavailable: true });
    }
    const { handle, size } = opened;
    const file = handle.createReadStream()[Symbol.asyncIterator]();
    const body = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        const next: IteratorResult<unknown> = await file.next();
        if (next.done === true) {
          controller.close();
          await discardOwn(place, folder);
        } else if (Buffer.isBuffer(next.value)) {
          controller.enqueue(new Uint8Array(next.value));
        }
      },
      cancel: async () => {
        await file.return?.();
        await discardOwn(place, folder);
      },
    });
    kept = true;
    return new Response(body, {
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(size),
      },
    });
  } finally {
    if (!kept) {
      await discardOwn(place, folder);
    }
  }
};

/** The handler of the builder whose builds run at `place`. */
export const builderServer = (place: BuildPlace) => {
  const fetches = laneOf(place.limits.fetchSlots, place.limits.waitMs);
  const turns = laneOf(1, place.limits.waitMs);
  /** The requests in the builder, each with its organization and the store folders it uses. */
  const inBuilder = new Map<
    symbol,
    { organization: string; uses: Set<string> }
  >();
  /** Where the store keeps a lock's versions and layout. */
  const paths = storeAt(place.storeDir, "", childLimitsOf(place.limits));
  /** The clearing of room before the next one's turn. */
  let lastClearing: Promise<boolean> = Promise.resolve(true);
  /** `clear` run after any clearing before it: one at a time. */
  const oneAtATime = async (
    clear: () => Promise<boolean>
  ): Promise<boolean> => {
    const before = lastClearing;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    lastClearing = promise;
    await before;
    try {
      return await clear();
    } finally {
      resolve(true);
    }
  };

  /** The room the builder had as it started: its store's disk's free bytes, if it can read them. */
  let room: number | undefined;
  try {
    const disk = statfsSync(nearestExisting(place.storeDir));
    room = disk.bavail * disk.bsize;
  } catch {
    // A store it can't read: every request answers unavailable.
  }
  /** Whether the disk is low: less free than `diskKeepFree` of the room. */
  const low = async (): Promise<boolean> => {
    if (room === undefined) {
      return false;
    }
    const disk = await diskOf(place.storeDir);
    return disk.freeBytes < room * place.limits.diskKeepFree;
  };
  /** Where the disk was low, the least recently used packages no request uses cleared until it isn't. */
  const roomMade = async (): Promise<void> => {
    if (!(await low())) {
      return;
    }
    const inUse = new Set(
      [...inBuilder.values()].flatMap((each) => [...each.uses])
    );
    await oneAtATime(
      async () => await clearRoom(place, inUse, async () => !(await low()))
    );
  };
  /** What each organization's last fetch left, while it is being deleted: its next request waits for it. */
  const deletions = new Map<string, Promise<unknown>>();
  /** Whether the builder can't make room any more: idle, low, nothing kept and nothing being deleted. */
  let exhausted = false;
  const checkedWhenIdle = async (): Promise<void> => {
    if (inBuilder.size > 0) {
      return;
    }
    await roomMade();
    // What the last fetches left, deleted first.
    await Promise.all(deletions.values());
    if (inBuilder.size === 0 && (await low())) {
      let deleting: string[] = [];
      try {
        deleting = await readdir(path.join(place.storeDir, "trash"));
      } catch {
        // None.
      }
      if (deleting.length === 0) {
        // Space the disk keeps after deleting (folder metadata, measured
        // on Cloudflare): a fresh container gets a fresh disk.
        exhausted = true;
        console.error(
          "builder.exhausted: the disk stays low with nothing to clear"
        );
        place.onExhausted?.();
      }
    }
  };
  /** Whether `deleting` ended within the wait. */
  const endedInTime = async (deleting: Promise<unknown>): Promise<boolean> => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const timer = setTimeout(() => {
      resolve(false);
    }, place.limits.waitMs);
    const ended = async (): Promise<void> => {
      await deleting;
      clearTimeout(timer);
      resolve(true);
    };
    void ended();
    return await promise;
  };

  /**
   * `lock` fetched into the store, room made first where the disk is low;
   * one that writes its whole share is refused, whatever else the disk
   * holds.
   */
  const fetched = async (
    organization: string,
    lock: GraspLock,
    options: { layout: boolean; optional: readonly string[] }
  ): Promise<Awaited<ReturnType<typeof fetchStep>>> => {
    await roomMade();
    const got = await fetchStep(place, lock, {
      ...options,
      leftovers: (deleting) => {
        deletions.set(organization, deleting);
      },
    });
    if ("full" in got) {
      throw new BuildError(tooLargeTogether, "refused");
    }
    return got;
  };

  /**
   * One request of `organization` for `lock`: let in, fetched beside
   * others, then `work` in the build's turn, from when the turn came;
   * `onLimit` answers a fetch stopped by its memory. Failures answered as
   * above.
   */
  const handled = async (
    organization: string,
    lock: GraspLock,
    options: { layout: boolean; optional: readonly string[] },
    work: (appDir: string, started: number) => Promise<Response>,
    onLimit: (limit: "time" | "memory" | "output") => Response
  ): Promise<Response> => {
    const ofOrganization = [...inBuilder.values()].filter(
      (each) => each.organization === organization
    ).length;
    if (
      inBuilder.size >= place.limits.requests ||
      ofOrganization >= place.limits.requestsPerOrganization
    ) {
      return json(503, { busy: true });
    }
    const id = Symbol(organization);
    const uses = new Set(
      Object.values(lock.packages).map((locked) => paths.keptAt(locked))
    );
    inBuilder.set(id, { organization, uses });
    try {
      uses.add(await paths.layoutAt(lock));
      // What this organization's last fetch left, deleted first: never
      // another organization's.
      const leftover = deletions.get(organization);
      if (leftover !== undefined && !(await endedInTime(leftover))) {
        return json(503, { busy: true });
      }
      if (!(await fetches.acquire(organization))) {
        return json(503, { busy: true });
      }
      const fetchStarted = Date.now();
      let got: Awaited<ReturnType<typeof fetchStep>>;
      try {
        got = await fetched(organization, lock, options);
      } finally {
        fetches.release(organization);
      }
      console.info(
        `builder.fetched: ${Object.keys(lock.packages).length} versions in ${Date.now() - fetchStarted} ms`
      );
      if (!("appDir" in got)) {
        return onLimit("limit" in got ? got.limit : "memory");
      }
      if (!(await turns.acquire(organization))) {
        return json(503, { busy: true });
      }
      const started = Date.now();
      try {
        return await work(got.appDir, started);
      } finally {
        turns.release(organization);
        console.info(`builder.built: in ${Date.now() - started} ms`);
      }
    } catch (error) {
      if (error instanceof BuildError) {
        if (error.kind === "refused") {
          return json(422, { refusal: error.message });
        }
        // Why, in the builder's own log: nothing of whose build it was.
        console.error(`builder.unavailable: ${error.message}`);
        return json(503, { unavailable: true });
      }
      throw error;
    } finally {
      inBuilder.delete(id);
      // After the answer is given.
      setImmediate(() => {
        void checkedWhenIdle();
      });
    }
  };

  return async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/health") {
      return exhausted
        ? new Response("The disk stays low", { status: 503 })
        : new Response("ok");
    }
    if (
      request.method !== "POST" ||
      (pathname !== "/build" && pathname !== "/types")
    ) {
      return json(404, { error: "Not found." });
    }
    const organization = (
      request.headers.get("x-grasp-organization") ?? ""
    ).slice(0, 128);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json(400, { error: "The request isn't JSON." });
    }
    if (pathname === "/build") {
      const parsed = buildRequestSchema.safeParse(body);
      if (!parsed.success) {
        return json(400, {
          error: `The request isn't a build: ${z.prettifyError(parsed.error)}`,
        });
      }
      const { lock, imports, target } = parsed.data;
      return await handled(
        organization,
        lock,
        { layout: true, optional: [] },
        async (appDir, started) =>
          json(
            200,
            await buildPackages(place, lock, appDir, imports, target, started)
          ),
        (limit) => json(200, refusedFor(limit, lock, imports, place.limits))
      );
    }
    const parsed = typesRequestSchema.safeParse(body);
    if (!parsed.success) {
      return json(400, {
        error: `The request isn't a types request: ${z.prettifyError(parsed.error)}`,
      });
    }
    const { lock, types } = parsed.data;
    return await handled(
      organization,
      withTypes(parsed.data),
      {
        layout: false,
        optional: Object.keys(types.packages).filter(
          (key) => !Object.hasOwn(lock.packages, key)
        ),
      },
      async (_appDir, started) => await typesOf(place, parsed.data, started),
      () => json(422, { refusal: typesRefusal })
    );
  };
};
