import { httpServer } from "@grasp-os/runtime/connector";
import type { HttpCall } from "@grasp-os/runtime/connector";

/** Only platform code runs here. The network is disabled and the egress
 * belongs to this entrypoint alone, so a warm isolate never retains a credential. */
export interface ReadProps {
  call: HttpCall;
  egress: Fetcher;
}

export const httpRunnerBusy = "x-grasp-http-runner-busy";

// A provider response and its parsed and encoded copies can take most of
// an isolate's memory. Claim it before reading even the MCP message.
let busy = false;

export default {
  async fetch(
    request: Request,
    _env: unknown,
    { props }: ExecutionContext<ReadProps>
  ): Promise<Response> {
    if (busy) {
      return new Response(null, {
        status: 503,
        headers: { [httpRunnerBusy]: "1" },
      });
    }
    busy = true;
    try {
      // The server buffers the entire answer before returning Response.json.
      return await httpServer(
        props.call,
        async (outgoing) => await props.egress.fetch(outgoing)
      ).fetch(request);
    } finally {
      busy = false;
    }
  },
};
