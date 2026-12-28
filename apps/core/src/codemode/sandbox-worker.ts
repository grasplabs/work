import { serveCodemodeRemote } from "@earendil-works/pi-codemode/portable";
import type {
  CodemodeRemoteExchange,
  CodemodeRemoteRequest,
} from "@earendil-works/pi-codemode/portable";
import { WorkerEntrypoint } from "cloudflare:workers";

// QuickJS's WebAssembly: a module of the isolate's own, which core hands
// it beside this one (sandbox-host.ts), compiled as the isolate loads.
import quickjs from "./quickjs.wasm";

// pi's code mode sandbox: the one module of the Dynamic Worker each
// person's chats run their scripts in (sandbox-host.ts), built into core's
// static assets (build-codemode-sandbox.ts). pi's own remote end, as pi
// ships it: it runs a script's VM and hands each of its tool calls back
// to the chat through `exchange`. It has no bindings, no network and a
// CPU limit, so a script that computes forever ends here, never in the
// chat's object.

/** pi's default budget of a script's interrupt polls, and its VM's memory. */
const maxInterruptBudget = 100_000;
const maxMemoryLimitBytes = 32 * 1024 * 1024;

/** Runs one script, as pi's `RemoteCodemodeSandbox` asks. */
export default class CodemodeSandbox extends WorkerEntrypoint {
  // Cap'n Web-style RPC exposes prototype methods only.
  // oxlint-disable-next-line class-methods-use-this
  async execute(
    request: CodemodeRemoteRequest,
    exchange: CodemodeRemoteExchange
  ): Promise<void> {
    await serveCodemodeRemote(request, exchange, {
      wasm: quickjs,
      maxInterruptBudget,
      maxMemoryLimitBytes,
    });
  }
}
