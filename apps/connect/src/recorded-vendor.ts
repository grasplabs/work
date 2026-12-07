import type { Replayed } from "@grasp-os/compiler/fixtures";
import type { Exchange } from "@grasp-os/runtime/connector";
import { isolateBase } from "@grasp-os/shared/runtime";
import type { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";

import { recordedVendor } from "#connectors";

// One replayed call's vendor (draft-replay.ts), as its recordings make it:
// an isolate of its own, kept by the Loader under a name made for the call,
// running the vendor connect's build bundled for it
// (recorded-vendor-isolate.ts) on that call's recordings alone, and
// reaching nothing. A call's requests share what it was sent and what it
// repeated, so that is kept where all of them land: connect's egress
// entrypoints may run in any of connect's isolates, so it can't be held
// there, nor in an RPC target their props would carry, which the Loader
// doesn't take; nor can the draft's isolate send to this one directly,
// which the runtime refuses. The replay loads the vendor before the call;
// the call's egress (`ReplayEgress`) finds it by its name for each
// request, and the replay reads what it saw by the same name once the call
// is answered. Where the Loader no longer keeps it, both find the lost
// vendor instead, and the case fails: a vendor loaded again would have
// forgotten what the call sent.

/**
 * The vendor's isolate's limits: no request of its own, and CPU enough to
 * match a call's requests against its recordings, as a connector's
 * isolate has for its call (connector-isolate.ts).
 */
const vendorLimits = { cpuMs: 10_000, subRequests: 0 };

/** What a replayed call's vendor saw, as its `seen` answers. */
const seenSchema = z.union([
  z.strictObject({
    unrecorded: z.array(z.string()),
    repeated: z.array(z.string()),
    unsent: z.array(z.string()),
  }),
  z.strictObject({ lost: z.literal(true) }),
]);

/**
 * The vendor a name the Loader no longer keeps gets: it answers every
 * request "Not recorded" and says it was lost. Written as text, as it
 * runs: nothing of connect's bundle in it.
 */
const lostVendor = `import { WorkerEntrypoint } from "cloudflare:workers";

export default class LostVendor extends WorkerEntrypoint {
  fetch() {
    return new Response("Not recorded", { status: 501 });
  }

  refused() {}

  seen() {
    return { lost: true };
  }
}
`;

/** A vendor's entrypoint, as recorded-vendor-isolate.ts defines it. */
interface VendorEntrypoint extends WorkerEntrypoint {
  refused: (request: string) => void;
  seen: () => z.input<typeof seenSchema>;
}

/** The vendor's isolate, its module `code` given `env`. */
const vendorCode = (code: string, env: Record<string, string>) => ({
  ...isolateBase,
  limits: vendorLimits,
  mainModule: "vendor.js",
  modules: { "vendor.js": code },
  env,
  globalOutbound: null,
});

/**
 * Loads the vendor of a replayed call, named `name`, answering only as
 * `exchanges` say: the replay does, before the call. Given as JSON text,
 * which the vendor parses, so a key such as `__proto__` stays a key.
 */
export const loadVendor = (
  loader: WorkerLoader,
  name: string,
  exchanges: readonly Exchange[]
): void => {
  // Loaded as it is, not quieted (connector-isolate.ts): it is connect's
  // own code, which prints nothing.
  loader.get(name, () =>
    vendorCode(recordedVendor, { RECORDINGS: JSON.stringify(exchanges) })
  );
};

/**
 * The replayed call's vendor named `name`, as the Loader keeps it: the
 * lost vendor where it keeps none.
 */
export const vendorNamed = (loader: WorkerLoader, name: string) =>
  loader
    .get(name, () => vendorCode(lostVendor, {}))
    .getEntrypoint<VendorEntrypoint>();

/**
 * What the vendor named `name` saw, as the replay reads it (`Replayed`),
 * or "lost" where the Loader lost it.
 */
export const seenBy = async (
  loader: WorkerLoader,
  name: string
): Promise<Omit<Replayed, "answer"> | "lost"> => {
  const seen: unknown = await vendorNamed(loader, name).seen();
  const parsed = seenSchema.parse(seen);
  return "lost" in parsed ? "lost" : parsed;
};
