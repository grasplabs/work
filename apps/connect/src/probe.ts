import { log } from "@grasp-os/shared/log";
import { quietLoader } from "@grasp-os/shared/quiet-loader";
import { isolateBase } from "@grasp-os/shared/runtime";
import { tracing } from "cloudflare:workers";

import { callWritesNamespace } from "./calls/call-writes.ts";
import { syncIndexNamespace } from "./sync/sync-index.ts";

// Connect's half of the admin's provisioning probe (core's
// src/provision-probe.ts, which asks it over the service binding): whether
// each of connect's private bindings answers a no-op, so the admin routes
// a client only once connect runs on its own resources too. Its clock
// answers through `ensureClock`. Only core can ask: connect has no public
// route to it. The answer is binding names, each with a yes or no.

/** A fresh isolate's one module: it answers a constant, and reaches nothing. */
const probeModule = `import { WorkerEntrypoint } from "cloudflare:workers";
export class Probe extends WorkerEntrypoint {
  answer() {
    return "probe";
  }
}
`;

/** Whether `call` settled; why it didn't is logged, by its error's kind only. */
const answers = async (
  binding: string,
  call: () => Promise<unknown>
): Promise<boolean> => {
  try {
    await call();
    return true;
  } catch (error) {
    log.warn("probe.binding_failed", {
      binding,
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return false;
  }
};

/** The Loader's no-op: an isolate with no env and no network answers its constant. */
const loader = (env: Env) => async () => {
  const entrypoint: unknown = quietLoader(env.LOADER, {
    tracing,
    purpose: "probe",
  })
    .load({
      ...isolateBase,
      mainModule: "probe.js",
      modules: { "probe.js": probeModule },
      env: {},
      globalOutbound: null,
    })
    .getEntrypoint("Probe");
  if (
    (typeof entrypoint !== "object" && typeof entrypoint !== "function") ||
    entrypoint === null
  ) {
    throw new TypeError("The Loader gave no entrypoint");
  }
  const call: unknown = Reflect.get(entrypoint, "answer");
  if (typeof call !== "function") {
    throw new TypeError("The entrypoint has no answer method");
  }
  const answer: unknown = await Reflect.apply(call, entrypoint, []);
  if (answer !== "probe") {
    throw new Error("The isolate answered something else");
  }
};

/**
 * The sync sources' indexes' no-op (sync/sync-index.ts): an object's ID in
 * connect's jurisdiction, made but never used, as core asks its own
 * namespaces (core's src/provision-probe.ts). A namespace the deploy didn't
 * bind, or can't restrict to the EU, throws here.
 */
const syncIndexes = (env: Env) => async () => {
  syncIndexNamespace(env).idFromName("platform/probe");
  await Promise.resolve();
};

/**
 * The runs' objects' no-op (calls/call-writes.ts), as the sync indexes': a
 * namespace that fails here would, unprobed, hold back every write of every
 * call.
 */
const callWrites = (env: Env) => async () => {
  callWritesNamespace(env).idFromName("platform/probe");
  await Promise.resolve();
};

/**
 * Every private binding connect has, by name, as typegen reads
 * wrangler.jsonc: each database, Durable Object namespace, sandbox and
 * service, the bindings the deployer has core answer for as
 * `connect.<name>` (apps/deployer's src/hosting/probe.ts,
 * `privateBindings`). Optional ones are set per topology, not by the
 * release.
 */
type PrivateBinding = {
  [Name in keyof Env]-?: undefined extends Env[Name]
    ? never
    : Env[Name] extends
          | D1Database
          | R2Bucket
          | DurableObjectNamespace<Rpc.DurableObjectBranded | undefined>
          | WorkerLoader
          | Fetcher
      ? Name
      : never;
}[keyof Env];

/**
 * Each private binding's no-op, but the clock's, which core answers for
 * as it arms it (`ensureClock`). Typed by every private binding connect
 * has, so a binding added to wrangler.jsonc and not here fails the type
 * check rather than the deploy.
 */
const noOps = (
  env: Env
): Record<Exclude<PrivateBinding, "CLOCK">, () => Promise<unknown>> => ({
  DB: async () => await env.DB.prepare("SELECT 1").first(),
  LOADER: loader(env),
  SYNC_INDEX: syncIndexes(env),
  CALL_WRITES: callWrites(env),
});

/** Each of connect's private bindings, by name: whether it answered its no-op. */
export const probeBindings = async (
  env: Env
): Promise<Record<string, boolean>> =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(noOps(env)).map(
        async ([name, check]): Promise<[string, boolean]> => [
          name,
          await answers(name, check),
        ]
      )
    )
  );
