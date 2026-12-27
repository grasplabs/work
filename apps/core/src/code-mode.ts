import piDurable from "@earendil-works/pi-durable/package.json" with { type: "json" };
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { compatibilityDate } from "@grasp-os/shared/runtime";

// Code Mode's limits, and what a run runs on: the agent acts by writing
// scripts against its capabilities (agent-capabilities.ts), which pi's
// code mode runs in a person's sandbox (codemode/sandbox-host.ts): no
// network (`globalOutbound: null`), no bindings, a CPU limit of its own
// (`codeLimits`), and a cap on its calls, which the chat's object counts
// (code-runs.ts). What the model reads of a run is run-result.ts.

/**
 * How far one run may go beyond App code's CPU limit: the source the
 * model may send, calls out of the isolate (its API calls, which the
 * chat's object counts on every call, `callFromCodeRun`; the runtime's
 * own cap too, where it enforces one: plain workerd doesn't), and
 * wall-clock time, which also ends a run that waits forever, counted from
 * before the code loads. Memory is the runtime's per-isolate limit; Worker
 * Loader has no setting for less.
 */
export const codeLimits = {
  sourceChars: platformLimits.codeModeSourceCharacters,
  /** Characters of one call's input, as its JSON text, before anything reads it. */
  inputChars: platformLimits.codeModeInputCharacters,
  /** How deep one call's input may nest, before anything reads it. */
  inputDepth: 64,
  subRequests: platformLimits.codeModeHostCalls,
  /** CPU time of one run, which the runtime (or the sandbox host) ends past it. */
  cpuMs: platformLimits.codeModeCpuMs,
  timeoutMs: platformLimits.codeModeWallMs,
  /**
   * Most UTF-8 bytes of output a run may have, shared by what it outputs (as
   * the model reads it), what it returns and its error: one budget, so a
   * flood of one leaves no room unbounded for the others.
   */
  outputBytes: platformLimits.codeModeOutputBytes,
  /** Of {@link outputBytes}, kept for how the run ended, whatever it logged. */
  diagnosticBytes: 1024,
  /**
   * Characters a run's sandbox may send the chat in all: what it prints,
   * text and images alike, what it returns and stores, and its error. As
   * much as pi's code tool keeps of a result (4 MiB, its `OUTPUT_LIMITS`),
   * all of which the chat's object holds while the run lasts. Past it the
   * run is stopped (codemode/sandbox-host.ts).
   */
  outputChars: 4 * 1024 * 1024,
  /**
   * What each item a run prints counts against {@link outputChars} on top
   * of its characters: the chat holds an object for every item, an empty
   * one too, so at most 32,768 empty items fit.
   */
  outputItemChars: 128,
} as const;

/**
 * pi's bound on a chat tool's result (`outputLimits`): every tool bounds
 * its own result to a run's output budget, saying where it cut, so pi's
 * is that same budget in bytes and none in lines (its own default is
 * 50 KB and 2,000 lines). A result is never cut twice, nor shorter than
 * its tool kept it.
 */
export const resultLimits = {
  maxBytes: codeLimits.outputBytes,
  maxLines: Number.POSITIVE_INFINITY,
} as const;

/**
 * What a run ran on, kept with its record (`code_runs`): the agent
 * loop's exact version (pi-ai is pinned to the same one in the catalog,
 * and exports no version of its own to read), the runtime's compatibility
 * date, and whether the runtime enforces the isolate's CPU limit. Only a
 * deployment that says `RUNTIME_PROFILE=cloudflare` is taken to, or one
 * that binds `SANDBOX_HOST`, whose supervisor ends a run past its CPU time
 * (sandbox-session.ts): anything else (unset, plain workerd in tests,
 * local development, a typo) records `cpu_limit_unsupported`, so a record
 * never claims a limit nobody vouched for. On plain workerd without the
 * sandbox, a synchronous busy loop isn't even bounded by the wall clock:
 * it holds the thread the host's timer needs.
 */
export const codeRuntime = (
  env: Pick<Env, "RUNTIME_PROFILE" | "SANDBOX_HOST">
) => {
  const cloudflare = env.RUNTIME_PROFILE === "cloudflare";
  return {
    agent: `${piDurable.name}@${piDurable.version}`,
    compatibilityDate,
    runtime: cloudflare ? ("cloudflare" as const) : ("workerd" as const),
    // On-prem, the sandbox supervisor ends a run past its CPU time.
    cpuLimit:
      cloudflare || env.SANDBOX_HOST !== undefined
        ? ("enforced" as const)
        : ("cpu_limit_unsupported" as const),
  };
};

/**
 * A run's wall-clock limit: {@link codeLimits}' `timeoutMs`, or less where
 * tests set `CODE_RUN_TIMEOUT_MS`; it is never set in wrangler.jsonc, and
 * never by the model.
 */
export const codeTimeoutMs = (
  env: Pick<Env, "CODE_RUN_TIMEOUT_MS">
): number => {
  const set = Number(env.CODE_RUN_TIMEOUT_MS);
  return Number.isInteger(set) && set > 0 && set < codeLimits.timeoutMs
    ? set
    : codeLimits.timeoutMs;
};
