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
 * Anything else is 404. A whole request that can't be done answers 422
 * with why, the same every time (a tarball that doesn't match the lock,
 * say); 503 when it may pass later (`busy`: its turn didn't come in time;
 * `unavailable`: the disk, the registry, a stopped process), to be asked
 * again. One build runs at a time, its limits counted from its turn; up
 * to `waiting` wait, at most `waitingPerOrganization` of one organization
 * (the `x-grasp-organization` header the gateway sets), and when a build
 * ends the turn goes to another organization's where one waits, first
 * come within each: one organization's builds can't hold the others out.
 * After each build, where the disk runs low (`diskFreeBytes`), the
 * store's packages are cleared, to be fetched again.
 */
import { statfs } from "node:fs/promises";
import path from "node:path";

import {
  graspLockSchema,
  packageEntrySchema,
  packageTypesLockSchema,
} from "@grasp-os/shared/packages";
import { z } from "zod";

import {
  BuildError,
  buildPackages,
  childLimitsOf,
  discardOwn,
  openWritten,
  ownFolder,
  storeStep,
  trashOf,
} from "./build.ts";
import type { BuildPlace } from "./build.ts";
import { discard } from "./discard.ts";
import { runChild } from "./run.ts";

const buildRequestSchema = z.strictObject({
  lock: graspLockSchema,
  target: z.enum(["browser", "worker"]),
  imports: z.record(
    packageEntrySchema,
    z.array(z.string().min(1).max(256)).max(4096)
  ),
});

const typesRequestSchema = z.strictObject({
  lock: graspLockSchema,
  types: packageTypesLockSchema,
});

const json = (status: number, body: unknown): Response =>
  Response.json(body, { status });

/** The lock's types as one object, written by a process of the build's user and streamed from its file. */
const typesOf = async (
  place: BuildPlace,
  request: z.infer<typeof typesRequestSchema>,
  started: number
): Promise<Response> => {
  const deadline = started + place.limits.buildMs;
  const { lock, types } = request;
  const both = {
    ...lock,
    direct: { ...types.direct, ...lock.direct },
    packages: { ...types.packages, ...lock.packages },
  };
  const stored = await storeStep(place, both, deadline, {
    layout: false,
    optional: Object.keys(types.packages).filter(
      (key) => !Object.hasOwn(lock.packages, key)
    ),
  });
  if ("limit" in stored) {
    return json(422, { refusal: "The App's packages' types can't be read." });
  }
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
        limits: childLimitsOf(place.limits),
      },
      { deadline, rssBytes: place.limits.rssBytes, user: place.buildUser }
    );
    if (ran.kind !== "answer") {
      return ran.kind === "limit"
        ? json(422, { refusal: "The App's packages' types can't be read." })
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

/**
 * The store's packages (`files/`, `locks/`) moved aside and deleted in the
 * background where the disk has less than `diskFreeBytes` free: all of
 * them can be fetched again, and a full disk would answer every build
 * unavailable until the container restarts.
 */
const trimmed = async (place: BuildPlace): Promise<void> => {
  let free: number;
  try {
    const disk = await statfs(place.storeDir);
    free = disk.bavail * disk.bsize;
  } catch {
    return;
  }
  if (free >= place.limits.diskFreeBytes) {
    return;
  }
  for (const kept of ["files", "locks"]) {
    // oxlint-disable-next-line no-await-in-loop -- one rename after another
    await discard(
      path.join(place.storeDir, kept),
      trashOf(place).store,
      place.storeUser
    );
  }
};

/** The handler of the builder whose builds run at `place`. */
export const builderServer = (place: BuildPlace) => {
  let running = false;
  const waiting: {
    organization: string;
    resolve: (now: boolean) => void;
    timer?: NodeJS.Timeout;
  }[] = [];
  /** Whether the caller's turn came: at once, after those before it, or never (full, or past the wait). */
  const turn = async (organization: string): Promise<boolean> => {
    if (!running) {
      running = true;
      return true;
    }
    if (
      waiting.length >= place.limits.waiting ||
      waiting.filter((each) => each.organization === organization).length >=
        place.limits.waitingPerOrganization
    ) {
      return false;
    }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const waiter: (typeof waiting)[number] = { organization, resolve };
    waiter.timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(waiter), 1);
      resolve(false);
    }, place.limits.waitMs);
    waiting.push(waiter);
    return await promise;
  };
  /**
   * The next caller's turn, after a build of `organization`: the first
   * of another organization's waiting, else the first waiting, else none
   * running.
   */
  const done = (organization: string): void => {
    const other = waiting.findIndex(
      (each) => each.organization !== organization
    );
    const [next] = waiting.splice(other === -1 ? 0 : other, 1);
    if (next === undefined) {
      running = false;
    } else {
      clearTimeout(next.timer);
      next.resolve(true);
    }
  };
  /** `work` in its turn, from when the turn came, its failures answered as above. */
  const inTurn = async (
    organization: string,
    work: (started: number) => Promise<Response>
  ): Promise<Response> => {
    if (!(await turn(organization))) {
      return json(503, { busy: true });
    }
    try {
      return await work(Date.now());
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
      await trimmed(place);
      done(organization);
    }
  };
  return async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/health") {
      return new Response("ok");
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
      return await inTurn(organization, async (started) =>
        json(200, await buildPackages(place, lock, imports, target, started))
      );
    }
    const parsed = typesRequestSchema.safeParse(body);
    if (!parsed.success) {
      return json(400, {
        error: `The request isn't a types request: ${z.prettifyError(parsed.error)}`,
      });
    }
    return await inTurn(
      organization,
      async (started) => await typesOf(place, parsed.data, started)
    );
  };
};
