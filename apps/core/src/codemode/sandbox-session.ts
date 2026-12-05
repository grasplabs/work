import type { CodemodeRemote } from "@earendil-works/pi-codemode/portable";

import { SandboxUnavailableError } from "../sandboxed.ts";

// On-prem, a script runs in a session of the sandbox supervisor, which
// kills its process at its deadline (sandbox-session.ts in core's src).
// WORK IN PROGRESS on this branch: the supervisor takes modules as text,
// and the sandbox needs QuickJS's WebAssembly beside its module.

/** The sandbox supervisor's session for one script, as pi's remote end. */
export const sessionRemote = (
  _host: Fetcher,
  _code: { source: string; quickjs: ArrayBuffer },
  _owner: string
): CodemodeRemote => ({
  execute: async () => {
    await Promise.resolve();
    throw new SandboxUnavailableError(
      "The sandbox that runs code isn't available right now.",
      { started: false }
    );
  },
});
