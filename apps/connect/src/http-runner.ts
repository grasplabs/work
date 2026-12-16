import { httpServer } from "@grasp-os/runtime/connector";
import type { HttpCall } from "@grasp-os/runtime/connector";

/** Only platform code runs here. The network is disabled and the egress
 * belongs to this entrypoint alone, so a warm isolate never retains a credential. */
export interface ReadProps {
  call: HttpCall;
  egress: Fetcher;
}
export default {
  async fetch(
    request: Request,
    _env: unknown,
    { props }: ExecutionContext<ReadProps>
  ): Promise<Response> {
    return await httpServer(
      props.call,
      async (outgoing) => await props.egress.fetch(outgoing)
    ).fetch(request);
  },
};
