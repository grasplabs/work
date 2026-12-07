import type { Replayed } from "@grasp-os/compiler/fixtures";
import { fixtureVendor } from "@grasp-os/runtime/connector";
import type { Exchange } from "@grasp-os/runtime/connector";
import { isolateBase } from "@grasp-os/shared/runtime";
import type { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";

// One replayed call's vendor (draft-replay.ts), as its recordings make it:
// an isolate of its own, kept by the Loader under a name made for the call,
// running the runtime's `fixtureVendor` on that call's recordings alone,
// and reaching nothing. A call's requests share what it was sent and what
// it repeated, so that is kept where all of them land: connect's egress
// entrypoints may run in any of connect's isolates, so it can't be held
// there, nor in an RPC target their props would carry, which the Loader
// doesn't take; nor can the draft's isolate send to this one directly,
// which the runtime refuses. The call's egress (`ReplayEgress`) finds the
// vendor by its name for each request, and the replay reads what it saw
// by the same name once the call is answered.
//
// `fixtureVendor` is self-contained, nothing from outside the function, so
// its own source is this isolate's (as core's tests embed it).

/** What a request the recordings don't hold is answered with. */
const notRecordedStatus = 501;

/** What a replayed call's vendor saw, as its `seen` answers. */
const seenSchema = z.strictObject({
  unrecorded: z.array(z.string()),
  repeated: z.array(z.string()),
  unsent: z.array(z.string()),
});

/** The vendor's one module: `fixtureVendor` on `exchanges`. */
const vendorModule = (exchanges: readonly Exchange[]): string => `
import { WorkerEntrypoint } from "cloudflare:workers";

const vendor = (${fixtureVendor.toString()})(${JSON.stringify(exchanges)});
const unrecorded = [];

export default class RecordedVendor extends WorkerEntrypoint {
  async fetch(request) {
    const answered = await vendor.answer(request);
    if (answered !== undefined) {
      return answered;
    }
    unrecorded.push(request.method + " " + request.url);
    return new Response("Not recorded", { status: ${notRecordedStatus} });
  }

  seen() {
    return {
      unrecorded: [...unrecorded],
      repeated: [...vendor.repeated],
      unsent: vendor.unsent(),
    };
  }
}
`;

/** The vendor's entrypoint, as `vendorModule` defines it. */
interface VendorEntrypoint extends WorkerEntrypoint {
  seen: () => z.infer<typeof seenSchema>;
}

/**
 * The replayed call's vendor named `name`, answering only as `exchanges`
 * say: the one the Loader keeps under that name, loaded when it keeps
 * none.
 */
export const vendorNamed = (
  loader: WorkerLoader,
  name: string,
  exchanges: readonly Exchange[]
) =>
  // Loaded as it is, not quieted (connector-isolate.ts): it is connect's
  // own code, which prints nothing.
  loader
    .get(name, () => ({
      ...isolateBase,
      mainModule: "vendor.js",
      modules: { "vendor.js": vendorModule(exchanges) },
      env: {},
      globalOutbound: null,
    }))
    .getEntrypoint<VendorEntrypoint>();

/** What the vendor named `name` saw, as the replay reads it (`Replayed`). */
export const seenBy = async (
  loader: WorkerLoader,
  name: string,
  exchanges: readonly Exchange[]
): Promise<Omit<Replayed, "answer">> => {
  const seen: unknown = await vendorNamed(loader, name, exchanges).seen();
  return seenSchema.parse(seen);
};
