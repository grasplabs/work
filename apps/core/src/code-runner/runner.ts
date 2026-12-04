import { WorkerEntrypoint } from "cloudflare:workers";

import { Run } from "./run.ts";
import type { Bridge, RunLimits } from "./run.ts";

// Code Mode's runner (core's code-mode.ts): the isolate's one entrypoint,
// which runs each module in an interpreter of its own (run.ts). Built
// into core's static assets (build-code-runner.ts).

export type { RunLimits } from "./run.ts";

/**
 * The isolate's one entrypoint: `run` runs one module in a fresh
 * interpreter and returns its outcome. Every outcome of the code is
 * returned, never thrown: a call that rejects was ended by the runtime
 * (its CPU time, its memory) or the sandbox.
 */
export default class CodeRunner extends WorkerEntrypoint {
  // oxlint-disable-next-line class-methods-use-this -- an entrypoint's method, called over RPC
  async run(
    code: string,
    names: readonly string[],
    limits: RunLimits,
    bridge: Bridge,
    output: (line: string) => unknown
  ): Promise<string> {
    return await new Run(limits, bridge, output).outcome(code, names);
  }
}
