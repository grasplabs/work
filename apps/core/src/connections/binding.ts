import type { ConnectResult } from "@grasp-os/shared/connect";
import type { Authority } from "@grasp-os/shared/permissions";
import { WorkerEntrypoint } from "cloudflare:workers";

import type { ConnectionGrant } from "../bindings/bindings.ts";

/**
 * A connection, as an agent holds it:
 * `await env.OUTLOOK.call(...)`. It acts for the one person in its props
 * (bindings/bindings.ts `bindingsFor`).
 *
 * Exported by index.ts as it is, so it loads its work as its first call
 * runs: an entrypoint is made for each call, and its method looked up at
 * once, with no place to load a class before (platform/lazy-object.ts), so its
 * method is where it loads.
 */
export class ConnectionBinding extends WorkerEntrypoint<
  Env,
  ConnectionGrant & { authority: Authority }
> {
  /**
   * Runs one of the connection's actions. A side effect of an agent
   * working for a person (a read that visits a web address too, connect's
   * calls/call.ts `visitsOf`) is held for the person to confirm: the answer
   * then has `pending` set, `output` is the JSON text `"null"` and `provenance`
   * is empty. It needs no `idempotencyKey`: connect makes one as it holds the
   * call, and the same call without one made again finds the same held action
   * while it waits, and is a new action once that one is decided. With a key
   * of the caller's, repeating the call finds the same held action, and
   * later the action's result once it ran. A workflow's side effect needs
   * its step's key: without one it is refused
   * (`connect.idempotency_key_required`), not held.
   */
  async call(
    action: unknown,
    input: unknown,
    options?: unknown
  ): Promise<ConnectResult> {
    const { authority, ...grant } = this.ctx.props;
    const { runStubCall } = await import("../bindings/bindings.ts");
    return await runStubCall(this.env, authority, grant, [
      action,
      input,
      options,
    ]);
  }
}
