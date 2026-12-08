import { once } from "node:events";
/**
 * The npm registry and the package builder in core's tests, in Node:
 *
 * - One npm registry for the run: connect's strict fake of it (connect's
 *   test/npm-registry-fake.ts), which the stand-in internet behind connect
 *   reaches through its `NPM` service (`npmService`, for metadata,
 *   advisories and the tests' controls) and the package builder over HTTP
 *   on a local port (`npmRegistryUrl`), so both read one copy. Tests
 *   publish packages with names of their own (test/npm.ts), so files
 *   running at once never reach each other's.
 * - Core's `PACKAGE_BUILDER`: the real builder (packages/builder), its
 *   builds in a folder of the run's own outside the repo, answering its
 *   version and naming it as the gateway does (`versioned`). Each runtime
 *   (a Vitest worker's Miniflare) has its own controls
 *   (`PACKAGE_BUILDER_CONTROL`, test/package-builder.ts): the version it
 *   answers, an answer in place of a build's, and how many builds and
 *   types it was asked for.
 *
 * The on-prem project binds `PACKAGE_BUILDER` to the sandbox supervisor's
 * own builder instead (test/sandbox-setup.ts), which reads the same
 * registry. Imported by vite.config.ts and the setups (Node) alone.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";

import { ownVersion, versioned } from "../../../packages/builder/src/serve.ts";
import { builderServer } from "../../../packages/builder/src/server.ts";
import { builderLimits } from "../../../packages/builder/src/settings.ts";
import { npmRegistryFake } from "../../connect/test/npm-registry-fake.ts";
import {
  npmAdviseUrl,
  npmAdvisoriesAnswerUrl,
  npmAskedUrl,
  npmPublishUrl,
} from "./connect-providers.ts";

/** The run's registry, and where the builder reaches it. */
interface RunRegistry {
  npm: ReturnType<typeof npmRegistryFake>;
  url: string;
}

declare global {
  var coreNpmRegistry: Promise<RunRegistry> | undefined;
}

/**
 * The run's npm registry, served on a local port as well: started on
 * first use, once for the run (the config and the setups share this
 * process), and closed as the process ends.
 */
const runRegistry = async (): Promise<RunRegistry> => {
  globalThis.coreNpmRegistry ??= (async () => {
    const npm = npmRegistryFake();
    const server = createServer((incoming, outgoing) => {
      void (async () => {
        const answer = await npm.answer(
          new Request(`${npm.origin}${incoming.url ?? "/"}`, {
            method: incoming.method,
          })
        );
        outgoing.writeHead(answer.status, Object.fromEntries(answer.headers));
        outgoing.end(new Uint8Array(await answer.arrayBuffer()));
      })();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    server.unref();
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("The npm registry didn't listen on a port.");
    }
    return { npm, url: `http://127.0.0.1:${address.port}` };
  })();
  return await globalThis.coreNpmRegistry;
};

/** Where the package builder reaches the run's npm registry. */
export const npmRegistryUrl = async (): Promise<string> => {
  const { url } = await runRegistry();
  return url;
};

/**
 * The `NPM` service of the stand-in internet behind connect: the
 * registry's own answers, and the tests' controls of it (test/npm.ts).
 */
export const npmService = async (request: Request): Promise<Response> => {
  const { npm } = await runRegistry();
  const url = new URL(request.url);
  if (url.href === npmAskedUrl) {
    return Response.json(npm.asked.map(({ path: asked }) => asked));
  }
  if (request.method === "POST" && url.href === npmAdvisoriesAnswerUrl) {
    const { name, status } = z
      .object({ name: z.string(), status: z.number().nullable() })
      .parse(await request.json());
    npm.failAdvisoriesFor(
      name,
      status === null
        ? undefined
        : () => new Response("Unavailable", { status })
    );
    return new Response(null, { status: 204 });
  }
  if (request.method === "POST" && url.href === npmAdviseUrl) {
    const { name, advisory } = z
      .object({ name: z.string(), advisory: z.unknown() })
      .parse(await request.json());
    npm.advise(name, advisory);
    return new Response(null, { status: 204 });
  }
  if (request.method === "POST" && url.href === npmPublishUrl) {
    const published = z
      .looseObject({ name: z.string(), version: z.string() })
      .parse(await request.json());
    // SAFETY: the fake checks a version as it publishes it; what a test
    // sends is the fake's own `Published` (test/npm.ts `publish`).
    await npm.publish(published);
    return Response.json({
      integrity: npm.integrityOf(published.name, published.version),
    });
  }
  return await npm.answer(request);
};

/** A runtime's controls of its builder (test/package-builder.ts). */
const controlsSchema = z.object({
  version: z.string().optional(),
  versionStatus: z.number().nullable().optional(),
  build: z
    .object({ status: z.number(), body: z.unknown() })
    .nullable()
    .optional(),
  typesAnswer: z
    .object({ status: z.number(), body: z.unknown() })
    .nullable()
    .optional(),
  madeBy: z.string().nullable().optional(),
  hold: z.boolean().optional(),
});

/** An answer a test sets: its status and its body, as JSON, or as it is where it is text. */
interface Fixed {
  status: number;
  body: unknown;
}

/** `fixed`, named as made by builder version `version`. */
const answerOf = (fixed: Fixed, version: string): Response => {
  const headers = { "x-builder-version": version };
  return typeof fixed.body === "string"
    ? new Response(fixed.body, { status: fixed.status, headers })
    : Response.json(fixed.body, { status: fixed.status, headers });
};

/** What one runtime's builder answers and counts. */
interface BuilderState {
  version: string;
  /** `GET /version` answered with this status and nothing readable. */
  versionStatus: number | null;
  /** Each build answered with this instead of building. */
  build: Fixed | null;
  /** Each types request answered with this instead of gathering them. */
  typesAnswer: Fixed | null;
  /** The version each build's and types' answer names, other than `version`. */
  madeBy: string | null;
  /** Each build held until this is set false again. */
  hold: boolean;
  /** How many times the version was asked for, and builds and types. */
  asked: number;
  builds: number;
  types: number;
  /** How many builds asked for each entry, by its name. */
  entries: Map<string, number>;
  /** How many types requests named each package the App depends on, by its name. */
  typed: Map<string, number>;
  /** The builds held, each let go by its function. */
  held: (() => void)[];
  /** What waits for the counts to reach what it waits for (`waited`). */
  waiting: (() => void)[];
}

/** The real builder for the run, made on first use, its folder removed as the process ends. */
let runBuilder: Promise<(request: Request) => Promise<Response>> | undefined;

const builderOf = async (): Promise<
  (request: Request) => Promise<Response>
> => {
  runBuilder ??= (async () => {
    const workDir = mkdtempSync(path.join(tmpdir(), "grasp-core-builder-"));
    process.once("exit", () => {
      rmSync(workDir, { recursive: true, force: true });
    });
    return builderServer({
      workDir,
      packagesUrl: await npmRegistryUrl(),
      limits: builderLimits,
    });
  })();
  return await runBuilder;
};

/** The builder's version unless a test says otherwise. */
const runVersion = ownVersion();

const fresh = (): BuilderState => ({
  version: runVersion,
  versionStatus: null,
  build: null,
  typesAnswer: null,
  madeBy: null,
  hold: false,
  asked: 0,
  builds: 0,
  types: 0,
  entries: new Map(),
  typed: new Map(),
  held: [],
  waiting: [],
});

/** Each runtime's state, by its Miniflare. */
const states = new WeakMap<object, BuilderState>();

const stateOf = (runtime: object): BuilderState => {
  const state = states.get(runtime) ?? fresh();
  states.set(runtime, state);
  return state;
};

/** Tells what waits on `state` that it changed; lets the held builds go unless held. */
const changed = (state: BuilderState): void => {
  if (!state.hold) {
    for (const release of state.held.splice(0)) {
      release();
    }
  }
  for (const check of state.waiting.splice(0)) {
    check();
  }
};

/** Once `state`'s builds held and version asks reach `held` and `asked`. */
const waited = async (
  state: BuilderState,
  { held, asked }: { held: number; asked: number }
): Promise<void> => {
  while (state.held.length < held || state.asked < asked) {
    const { promise, resolve } = Promise.withResolvers<true>();
    state.waiting.push(() => {
      resolve(true);
    });
    // oxlint-disable-next-line no-await-in-loop -- until the next change
    await promise;
  }
};

/** Core's `PACKAGE_BUILDER`, for the runtime `runtime` (its Miniflare). */
export const packageBuilderService = async (
  request: Request,
  runtime: object
): Promise<Response> => {
  const state = stateOf(runtime);
  const { pathname } = new URL(request.url);
  if (pathname === "/version") {
    state.asked += 1;
    changed(state);
    return state.versionStatus === null
      ? Response.json({ version: state.version })
      : Response.json({ unavailable: true }, { status: state.versionStatus });
  }
  if (pathname === "/types") {
    state.types += 1;
    const { lock } = z
      .object({ lock: z.object({ direct: z.record(z.string(), z.string()) }) })
      .parse(await request.clone().json());
    for (const name of Object.keys(lock.direct)) {
      state.typed.set(name, (state.typed.get(name) ?? 0) + 1);
    }
    if (state.typesAnswer !== null) {
      await request.body?.cancel();
      return answerOf(state.typesAnswer, state.madeBy ?? state.version);
    }
  }
  if (pathname === "/build") {
    state.builds += 1;
    const { imports } = z
      .object({ imports: z.record(z.string(), z.unknown()) })
      .parse(await request.clone().json());
    for (const entry of Object.keys(imports)) {
      state.entries.set(entry, (state.entries.get(entry) ?? 0) + 1);
    }
    const { promise, resolve } = Promise.withResolvers<true>();
    state.held.push(() => {
      resolve(true);
    });
    changed(state);
    await promise;
    if (state.build !== null) {
      await request.body?.cancel();
      return answerOf(state.build, state.madeBy ?? state.version);
    }
  }
  return await versioned(
    await builderOf(),
    state.madeBy ?? state.version
  )(request);
};

/**
 * `PACKAGE_BUILDER_CONTROL`: POST sets a runtime's controls
 * (`controlsSchema`, `null` undoing one), DELETE undoes them all, GET
 * reads `{ builds, types, entryBuilds, entryTypes }` (the builds that
 * asked for entry `?entry=`, and the types requests whose App depends on
 * the package of that name), once as many builds are held and the version was
 * asked for as often as `?held=` and `?asked=` say.
 */
export const packageBuilderControl = async (
  request: Request,
  runtime: object
): Promise<Response> => {
  const state = stateOf(runtime);
  if (request.method === "DELETE") {
    states.set(runtime, fresh());
    // What a test before held goes on, as the builder it is now.
    state.hold = false;
    changed(state);
    return new Response(null, { status: 204 });
  }
  if (request.method === "POST") {
    Object.assign(
      state,
      Object.fromEntries(
        Object.entries(controlsSchema.parse(await request.json())).filter(
          ([, value]) => value !== undefined
        )
      )
    );
    changed(state);
    return new Response(null, { status: 204 });
  }
  const { searchParams } = new URL(request.url);
  await waited(state, {
    held: Number(searchParams.get("held") ?? 0),
    asked: Number(searchParams.get("asked") ?? 0),
  });
  return Response.json({
    builds: state.builds,
    types: state.types,
    entryBuilds: state.entries.get(searchParams.get("entry") ?? "") ?? 0,
    entryTypes: state.typed.get(searchParams.get("entry") ?? "") ?? 0,
  });
};
