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
 * `fetchSlots`, one an organization), held to progress and a budget of
 * the disk that is the same for every fetch (`fetchBudgetBytes`), never
 * to a time; before it, where less than that budget is free, what
 * leftovers being deleted give back first, then everything no request
 * uses is cleared (cache.ts). An organization's fetch place comes free only once
 * what its fetch left is deleted. Then, with the whole lock in the store,
 * it takes the build's turn, one build at a time, timed from its turn.
 * Both places go round the organizations waiting, first come within each,
 * so one organization can't hold the others out. At most `requests` are
 * in the builder at once, `requestsPerOrganization` of one organization
 * (the `x-grasp-organization` header the gateway sets). Where the disk
 * stays short of a budget with nothing left to clear (space a disk keeps
 * after deleting), it says so while idle (`/health` 503, `onExhausted`),
 * for its container to start again on a fresh disk.
 *
 * Anything else is 404. A whole request that can't be done answers 422
 * with why, the same every time. 503 answers only what may pass: `busy`
 * (the builder holds its share of requests already, or a place or turn
 * didn't come within `waitMs`), or `unavailable` (the registry failed or
 * stalled, the disk filled by other fetches, a disk error,
 * a process stopped by the host). Either is asked again later.
 */
import { readdirSync } from "node:fs";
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
  fetchStep,
  freeBytesOf,
  openWritten,
  ownFolder,
  refusedFor,
  trashOf,
} from "./build.ts";
import type { BuildPlace } from "./build.ts";
import { cleared } from "./cache.ts";
import { emptyTrash } from "./discard.ts";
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
        heapMb: place.limits.buildHeapMb,
        user: place.buildUser,
        killAll: true,
        threads: place.limits.buildThreads,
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
          discardOwn(place, folder);
        } else if (Buffer.isBuffer(next.value)) {
          controller.enqueue(new Uint8Array(next.value));
        }
      },
      cancel: async () => {
        await file.return?.();
        discardOwn(place, folder);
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
      discardOwn(place, folder);
    }
  }
};

/** One record of the builder's log: its level, its `event` and its fields. */
export interface LogRecord {
  level: "info" | "warn" | "error";
  event: string;
  [field: string]: string | number | boolean | null;
}

/**
 * The header a request's answer carries its log records in, as JSON: the
 * gateway's builder object logs them as its own and strips them
 * (apps/gateway/src/builder-instance.ts), as a container's own output
 * doesn't reach Workers Logs (measured on staging, logs switched on for
 * the container). Elsewhere (on-prem) the builder's output is its log.
 */
export const logHeader = "x-builder-log";

/**
 * One line of the builder's log: one JSON object with its `event`, as the
 * platform's Workers log (`@grasp-os/shared/log`), so each field can be
 * searched. Kept in `records` too, where a request's answer carries it.
 * Never anything of whose request it was: no organization, package name,
 * path or child's output.
 */
const logged = (
  level: LogRecord["level"],
  event: string,
  fields: Readonly<Record<string, string | number | boolean | null>> = {},
  records?: LogRecord[]
): void => {
  console[level](JSON.stringify({ event, ...fields }));
  records?.push({ ...fields, level, event });
};

/** How many folders wait in `place`'s trash folders to be deleted. */
const trashEntriesOf = (place: BuildPlace): number => {
  let entries = 0;
  for (const trash of Object.values(trashOf(place))) {
    try {
      entries += readdirSync(trash).length;
    } catch {
      // No trash there yet.
    }
  }
  return entries;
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
  const inUse = (): Set<string> =>
    new Set([...inBuilder.values()].flatMap((each) => [...each.uses]));
  /** Where the store keeps a lock's versions and layout. */
  const paths = storeAt(place.storeDir, "", childLimitsOf(place.limits));
  const budget = place.limits.fetchBudgetBytes;
  /** Whether a fetch's budget is free on the disk now. */
  const roomy = async (): Promise<boolean> => {
    try {
      return (await freeBytesOf(place.storeDir)) >= budget;
    } catch {
      return false;
    }
  };
  // A disk that can't hold one fetch: it says so (`/health` 503) from the
  // start, and never starts again on its own (it would only find the same).
  let exhausted = false;
  void (async () => {
    if (!(await roomy())) {
      exhausted = true;
      // The disk holds less than one fetch.
      logged("error", "builder.exhausted", { when: "start" });
    }
  })();
  /**
   * Room for a fetch: first, what leftovers still being deleted give back;
   * then, only if still short, everything no request uses cleared. Idle
   * and still short, the space is one the disk keeps after deleting
   * (folder metadata, measured on Cloudflare): `/health` says so, and
   * `onExhausted` starts it again on a fresh disk.
   */
  const roomMade = async (): Promise<void> => {
    if (await roomy()) {
      return;
    }
    // What leftovers being deleted give back, waited for a few seconds at
    // most: they may be another organization's, as large as a budget.
    const { promise: waited, resolve } = Promise.withResolvers<boolean>();
    const timer = setTimeout(() => {
      resolve(false);
    }, place.limits.leftoverWaitMs);
    const deleting = async (): Promise<void> => {
      await emptyTrash(trashOf(place).store, place.storeUser).deleting;
      resolve(true);
    };
    void deleting();
    const deleted = await waited;
    clearTimeout(timer);
    // Still being deleted: the room comes back on its own, so nothing
    // anyone keeps is cleared for it; a disk that does fill meanwhile
    // answers unavailable.
    if (!deleted || (await roomy())) {
      return;
    }
    const { deleting: clearing } = cleared(place, inUse);
    // A fetch goes on while what it cleared is deleted; idle, it waits, to
    // tell whether the disk stays short.
    if (inBuilder.size > 0) {
      return;
    }
    await clearing;
    if (inBuilder.size === 0 && !(await roomy())) {
      exhausted = true;
      // The disk stays low with nothing to clear.
      logged("error", "builder.exhausted", { when: "idle" });
      place.onExhausted?.();
    }
  };

  /**
   * One request of `organization` for `lock`: let in, fetched beside
   * others, then `work` in the build's turn, from when the turn came;
   * `onLimit` answers a fetch stopped by its memory. Failures answered as
   * above. Its organization's fetch place is given up only once what its
   * fetch left is deleted, so its next request waits for that, never
   * another organization's.
   */
  const answered = async (
    records: LogRecord[],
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
    /** What the fetch gave, once it has: until then, a failure is the fetch's. */
    let got: Awaited<ReturnType<typeof fetchStep>> | undefined;
    try {
      uses.add(await paths.layoutAt(lock));
      if (!(await fetches.acquire(organization))) {
        return json(503, { busy: true });
      }
      const fetchStarted = Date.now();
      let left: Promise<unknown> = Promise.resolve();
      let came = { refetched: 0, wrongLength: 0 };
      try {
        await roomMade();
        got = await fetchStep(place, lock, {
          ...options,
          budget,
          leftovers: (deleting) => {
            left = deleting;
          },
          downloads: (counts) => {
            came = counts;
          },
        });
      } finally {
        const released = async (): Promise<void> => {
          await left;
          fetches.release(organization);
        };
        void released();
        // Each fetch, kept or refused, with the disk as it left it (what
        // is free, what waits in the trash to be deleted, a fetch's budget
        // beside them) and its downloads that came wrong, a warning when
        // there are any: a fault on the way in that a second download or a
        // later request hid.
        logged(
          came.refetched + came.wrongLength > 0 ? "warn" : "info",
          "builder.fetched",
          {
            ok: got !== undefined && !("limit" in got),
            versions: Object.keys(lock.packages).length,
            ms: Date.now() - fetchStarted,
            refetched: came.refetched,
            wrongLength: came.wrongLength,
            freeBytes: await freeBytesOf(place.storeDir).catch(() => null),
            trashEntries: trashEntriesOf(place),
            budgetBytes: budget,
          },
          records
        );
      }
      if ("limit" in got) {
        return onLimit(got.limit);
      }
      if (!(await turns.acquire(organization))) {
        return json(503, { busy: true });
      }
      const started = Date.now();
      try {
        return await work(got.appDir, started);
      } finally {
        turns.release(organization);
        logged("info", "builder.built", { ms: Date.now() - started }, records);
      }
    } catch (error) {
      if (error instanceof BuildError) {
        if (error.kind === "refused") {
          return json(422, { refusal: error.message });
        }
        // Which step, and how large a lock: its message may name packages,
        // store paths or a process's output, so it stays out.
        logged(
          "error",
          "builder.unavailable",
          {
            step: got === undefined ? "fetch" : "build",
            versions: Object.keys(lock.packages).length,
          },
          records
        );
        return json(503, { unavailable: true });
      }
      throw error;
    } finally {
      inBuilder.delete(id);
      if (inBuilder.size === 0) {
        // After the answer is given.
        setImmediate(() => {
          void roomMade();
        });
      }
    }
  };

  /** `answered`, its log records in the answer's `logHeader`. */
  const handled = async (
    organization: string,
    lock: GraspLock,
    options: { layout: boolean; optional: readonly string[] },
    work: (appDir: string, started: number) => Promise<Response>,
    onLimit: (limit: "time" | "memory" | "output") => Response
  ): Promise<Response> => {
    const records: LogRecord[] = [];
    const response = await answered(
      records,
      organization,
      lock,
      options,
      work,
      onLimit
    );
    if (records.length > 0) {
      response.headers.set(logHeader, JSON.stringify(records));
    }
    return response;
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
