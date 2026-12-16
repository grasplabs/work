import { httpServer, runExclusive } from "@grasp-os/runtime/connector";
import type { HttpCall } from "@grasp-os/runtime/connector";

/** Only platform code runs here. The network is disabled and the egress
 * belongs to this entrypoint alone, so a warm isolate never retains a credential. */
export interface ReadProps {
  call: HttpCall;
  egress: { fetch: (request: Request) => Promise<Response> };
  expiresAt: number;
}

export default {
  async fetch(
    request: Request,
    _env: unknown,
    { props }: Pick<ExecutionContext<ReadProps>, "props">
  ): Promise<Response> {
    return await runExclusive(
      props.expiresAt,
      async () =>
        await httpServer(
          props.call,
          async (outgoing) => await props.egress.fetch(outgoing)
        ).fetch(request)
    );
  },
};
