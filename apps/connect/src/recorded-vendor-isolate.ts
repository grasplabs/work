import { fixtureVendor } from "@grasp-os/runtime/connector";
import type { Exchange } from "@grasp-os/runtime/connector";
import { WorkerEntrypoint } from "cloudflare:workers";

// The vendor of one replayed call of a client's draft (recorded-vendor.ts),
// as its own isolate runs it. Never part of connect's bundle: connect's
// build bundles this module with the runtime's `fixtureVendor` into one
// module of its own (build.ts `recordedVendorModule`), which connect
// imports as text and loads, so the isolate runs code built for it alone,
// never a function's source taken out of connect's bundle, which may call
// helpers only that bundle holds.

/** The call's recordings, as the replay gives them: JSON text. */
interface VendorEnv {
  RECORDINGS: string;
}

/** What a request the recordings don't hold is answered with. */
const notRecordedStatus = 501;

/** What the call's requests share: its vendor, and what no recording held. */
interface CallState {
  vendor: ReturnType<typeof fixtureVendor>;
  unrecorded: string[];
}

let state: CallState | undefined;

/**
 * The call's state, made once per isolate from `env`'s recordings, parsed
 * from text, so a key such as `__proto__` stays a key as recorded.
 */
const stateOf = (env: VendorEnv): CallState => {
  if (state === undefined) {
    // SAFETY: connect parsed these recordings with the fixtures' schema
    // before the replay, and wrote them as JSON for this isolate alone.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const exchanges = JSON.parse(env.RECORDINGS) as readonly Exchange[];
    state = { vendor: fixtureVendor(exchanges), unrecorded: [] };
  }
  return state;
};

export default class RecordedVendor extends WorkerEntrypoint<VendorEnv> {
  override async fetch(request: Request): Promise<Response> {
    const { vendor, unrecorded } = stateOf(this.env);
    const answered = await vendor.answer(request);
    if (answered !== undefined) {
      return answered;
    }
    unrecorded.push(`${request.method} ${request.url}`);
    return new Response("Not recorded", { status: notRecordedStatus });
  }

  /**
   * A request the call's egress refused, so never asked here: sent all
   * the same, and recorded nowhere, it fails the case as a request no
   * recording answers does.
   */
  refused(request: string): void {
    stateOf(this.env).unrecorded.push(request);
  }

  /** What the call sent that the recordings don't hold, sent again or left out. */
  seen(): { unrecorded: string[]; repeated: string[]; unsent: string[] } {
    const { vendor, unrecorded } = stateOf(this.env);
    return {
      unrecorded: [...unrecorded],
      repeated: [...vendor.repeated],
      unsent: vendor.unsent(),
    };
  }
}
