import type { CodemodeRemote } from "@earendil-works/pi-codemode/portable";

import { codeLimits } from "../code-mode.ts";
import { holdRunSession } from "../run-sessions.ts";
import { functionCapability, runInSession } from "../sandbox-session.ts";
import { quickjsModule } from "./asset.ts";

// On-prem, where the runtime bounds no CPU, a script runs in a session of
// the sandbox supervisor (sandbox-session.ts in core's src): a process of
// its own, which the supervisor kills at the script's deadline, holding
// pi's sandbox module and QuickJS's WebAssembly as core's own platform
// code. Its one way back into the chat is pi's `exchange`, a function the
// session hands the isolate.

/** The sandbox's code, as core's static assets hold it. */
interface SandboxModules {
  source: string;
  quickjs: ArrayBuffer;
}

/**
 * pi's remote end of a script of `owner`'s (`person:` and an ID), in a
 * session of the sandbox supervisor `host` that may take `wallMs`, held as
 * the session of the run `runId()` names while it is open: an App function
 * the script calls runs in a child of it (run-sessions.ts).
 */
export const sessionRemote = (
  host: Fetcher,
  code: SandboxModules,
  owner: string,
  wallMs: number,
  runId: () => Promise<string | undefined>
): CodemodeRemote => ({
  execute: async (request, exchange) => {
    const run = await runId();
    // Held only once the session is open.
    let letGo: (() => void) | undefined;
    try {
      await runInSession(
        host,
        {
          mainModule: "sandbox.js",
          modules: { "sandbox.js": code.source },
          platformModules: {
            [quickjsModule]: {
              type: "wasm",
              bytes: new Uint8Array(code.quickjs),
            },
          },
          entrypoint: "default",
          method: "execute",
          args: [
            { value: request },
            {
              capability: functionCapability(
                async (messages) => await exchange(messages)
              ),
            },
          ],
          owner,
          cpuMs: codeLimits.cpuMs,
          wallMs,
        },
        run === undefined
          ? {}
          : {
              opened: (callId: string) => {
                letGo = holdRunSession(run, callId);
              },
            }
      );
    } finally {
      letGo?.();
    }
  },
});
