import {
  graspLockSchema,
  packageEntrySchema,
  packageTypesLockSchema,
} from "@grasp-os/shared/packages";
/**
 * The builder's one way in, as a fetch handler: the same in its container
 * on Cloudflare (main.ts behind the gateway's `Builder` entrypoint) and
 * wherever else it runs.
 *
 * - `POST /build` `{ lock, target, imports }`: the entries `imports` takes
 *   of the lock, built (build.ts), as `packageBuildAnswerSchema` says.
 * - `POST /types` `{ lock, types }`: the lock's types for the App's type
 *   check, as one object (types.ts).
 * - `GET /health`: 200 once it serves.
 *
 * Anything else is 404. A request that can't be done answers 422 with
 * why, the same every time (a tarball that doesn't match the lock, say);
 * 503 when it may pass later (its turn didn't come in time, or a package
 * couldn't be fetched now), to be asked again. One build runs at a time;
 * up to `builderLimits.waiting` wait their turn, at most
 * `waitingPerOwner` of one owner (the `x-grasp-owner` header, an App), so
 * one owner's builds can't hold everyone else's out.
 */
import { z } from "zod";

import { buildPackages } from "./build.ts";
import { builderLimits } from "./settings.ts";
import { StoreError } from "./store.ts";
import type { Store } from "./store.ts";
import { packageTypes } from "./types.ts";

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

/** The handler of the builder whose packages are in `store`. */
export const builderServer = (store: Store) => {
  let running = false;
  const waiting: {
    owner: string;
    resolve: (now: boolean) => void;
    timer?: NodeJS.Timeout;
  }[] = [];
  /** Whether the caller's turn came: at once, after those before it, or never (full, or past the wait). */
  const turn = async (owner: string): Promise<boolean> => {
    if (!running) {
      running = true;
      return true;
    }
    if (
      waiting.length >= builderLimits.waiting ||
      waiting.filter((each) => each.owner === owner).length >=
        builderLimits.waitingPerOwner
    ) {
      return false;
    }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const waiter: (typeof waiting)[number] = { owner, resolve };
    waiter.timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(waiter), 1);
      resolve(false);
    }, builderLimits.waitMs);
    waiting.push(waiter);
    return await promise;
  };
  /** The next caller's turn, or none running. */
  const done = (): void => {
    const next = waiting.shift();
    if (next === undefined) {
      running = false;
    } else {
      clearTimeout(next.timer);
      next.resolve(true);
    }
  };
  /** `work` in its turn, its refusals and waits answered as above. */
  const inTurn = async (
    owner: string,
    work: () => Promise<Response>
  ): Promise<Response> => {
    if (!(await turn(owner))) {
      return json(503, { busy: true });
    }
    try {
      return await work();
    } catch (error) {
      if (error instanceof StoreError) {
        return error.kind === "refused"
          ? json(422, { refusal: error.message })
          : json(503, { busy: true });
      }
      throw error;
    } finally {
      done();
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
    const owner = (request.headers.get("x-grasp-owner") ?? "").slice(0, 128);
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
      const started = Date.now();
      return await inTurn(owner, async () =>
        json(200, await buildPackages(store, lock, imports, target, started))
      );
    }
    const parsed = typesRequestSchema.safeParse(body);
    if (!parsed.success) {
      return json(400, {
        error: `The request isn't a types request: ${z.prettifyError(parsed.error)}`,
      });
    }
    const { lock, types } = parsed.data;
    return await inTurn(
      owner,
      async () =>
        new Response(await packageTypes(store, lock, types), {
          headers: { "content-type": "application/octet-stream" },
        })
    );
  };
};
