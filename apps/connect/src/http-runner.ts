import { httpServer } from "@grasp-os/runtime/connector";
import type { HttpCall } from "@grasp-os/runtime/connector";

/** Only platform code runs here. The network is disabled and the egress
 * belongs to this entrypoint alone, so a warm isolate never retains a credential. */
export interface ReadProps {
  call: HttpCall;
  egress: { fetch: (request: Request) => Promise<Response> };
  expiresAt: number;
}

export const httpRunnerBusy = "x-grasp-http-runner-busy";

// A provider response and its parsed and encoded copies can take most of
// an isolate's memory. Claim it before reading even the MCP message.
// A cancelled invocation may never resume. Its claim cannot outlive
// the call's egress deadline, and late cleanup cannot release a newer claim.
let busyUntil = 0;

export default {
  async fetch(
    request: Request,
    _env: unknown,
    { props }: Pick<ExecutionContext<ReadProps>, "props">
  ): Promise<Response> {
    const now = Date.now();
    if (props.expiresAt <= now) {
      return new Response(null, { status: 504 });
    }
    if (busyUntil > now) {
      return new Response(null, {
        status: 503,
        headers: { [httpRunnerBusy]: "1" },
      });
    }
    busyUntil = props.expiresAt;
    try {
      // The server buffers the entire answer before returning Response.json.
      return await httpServer(
        props.call,
        async (outgoing) => await props.egress.fetch(outgoing)
      ).fetch(request);
    } finally {
      if (busyUntil === props.expiresAt) {
        busyUntil = 0;
      }
    }
  },
};
