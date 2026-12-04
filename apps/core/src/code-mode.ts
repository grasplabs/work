import piDurable from "@earendil-works/pi-durable/package.json" with { type: "json" };
import { agentErrors } from "@grasp-os/shared/agent";
import { deadline, whenAborted } from "@grasp-os/shared/deadline";
import { errorFields, log } from "@grasp-os/shared/log";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import type { QuietLoader } from "@grasp-os/shared/quiet-loader";
import { redact } from "@grasp-os/shared/redact";
import { boundedRpcTarget } from "@grasp-os/shared/rpc-target";
import { compatibilityDate } from "@grasp-os/shared/runtime";
import { isolateArgumentDepth } from "@grasp-os/shared/stores";
import { unseenShown, unseenShownIn } from "@grasp-os/shared/unseen-shown";
import { RpcPromise, RpcStub } from "capnweb";
import { z } from "zod";

import type { CodeRunStatus } from "./code-run-statuses.ts";
import { codeRunnerAssets, codeRunnerModules } from "./code-runner/asset.ts";
import type CodeRunner from "./code-runner/runner.ts";
import type { RunLimits } from "./code-runner/runner.ts";
import type { OutsideTextNote } from "./outside-text.ts";
import { browserMessageSize } from "./rpc-target.ts";
import { holdRunSession } from "./run-sessions.ts";
import {
  capability,
  functionCapability,
  runInSession,
  sandboxVerdictOf,
} from "./sandbox-session.ts";
import { sandbox } from "./sandbox.ts";
import { SandboxUnavailableError } from "./sandboxed.ts";

// Code Mode: the agent acts by writing code against typed APIs, and the
// code runs in a JavaScript interpreter (QuickJS compiled to WebAssembly,
// code-runner/runner.ts), a fresh instance for every run, its memory its
// own. The interpreter runs in an isolate of core's own, never in core's:
// on Cloudflare one Loader isolate, kept by the runner's content
// (`codeRunnerName`), whose CPU limit (`codeLimits.cpuMs`) ends a call
// that a built-in the interpreter can't interrupt holds, and whose memory
// is not core's; on-prem a session on the sandbox host
// (sandbox-session.ts), whose supervisor kills its process past its CPU
// time. The code is an argument of the run's call, never a module: the
// isolate is the same for every run, so it is one Dynamic Worker a day,
// not one per run.
//
// What the code reaches is what the interpreter hands it: `console`, and
// its env, each API a set of methods whose calls go through the one
// capability its run is handed (`ApiBridge`), which calls the run's APIs
// where they are served, in the chat's own object that runs the turn
// (agent-scope.ts `RunApi`), as pi's code mode hands its sandbox one
// function back into the session. Never a raw binding, nor a stub into
// that object, whose every call would count as a request of its own
// (durable-objects.ts `withOwnObject`). No network, no timers, no env of
// the isolate's. What the code returns, logs or throws comes back as
// text, and core bounds it again.
//
// Threat model, and how each is closed (the code is untrusted, and may be
// steered by what it read):
// - It reaches anything but its APIs: the network, the isolate's env or
//   bindings, core. The interpreter imports nothing but WASI's clock and
//   randomness and one host-call entry point; the isolate has no env, no
//   outbound and no network either (`runnerSettings`). Its calls are
//   checked here as they arrive (`ApiBridge`) and by each API.
// - It reads another run's data, or leaves something for the next one.
//   Every run is a fresh interpreter instance, with WebAssembly memory of
//   its own, dropped as the run ends; the runner keeps nothing of a run.
//   Runs of the organization's people can share the kept isolate at the
//   same time, each in its own instance.
// - It loops, or floods memory. Its interpreter's interrupt ends it past
//   `interruptPolls`, deterministically; its heap is capped
//   (`codeLimits.memoryBytes`). A built-in that never polls (a string
//   search over a long text) runs until the isolate's CPU limit, or the
//   sandbox's, ends its call: the run's failure. Accepted: such a call,
//   or one that exhausts the isolate's memory, can end another run that
//   shares the isolate at that moment, which then fails as `crashed`.
// - It floods output or calls: what it logs, returns and throws shares
//   one budget, cut in the runner and again here (`outcomeSchema`,
//   `describeRun`); its calls are counted by the chat's object on every
//   call (`callFromCodeRun`), and by the runtime where it caps them.

/**
 * How far one run may go: the source the model may send, calls out of
 * the isolate (its API calls, which the chat's object counts on every
 * call, `callFromCodeRun`; the runtime's own cap too, where it enforces
 * one: plain workerd doesn't), CPU time, the interpreter's heap, and
 * wall-clock time, which also ends a run that waits forever, counted from
 * before the code loads.
 */
export const codeLimits = {
  sourceChars: platformLimits.codeModeSourceCharacters,
  subRequests: platformLimits.codeModeHostCalls,
  /** CPU time of one run, which the runtime (or the sandbox host) ends past it. */
  cpuMs: platformLimits.codeModeCpuMs,
  timeoutMs: platformLimits.codeModeWallMs,
  /** The interpreter's heap: past it, an allocation fails in the code. */
  memoryBytes: platformLimits.codeModeMemoryBytes,
  /**
   * Most UTF-8 bytes of output a run may have, shared by what it logs (as
   * it streams to the chat and as the model reads it), what it returns
   * and its error: one budget, so a flood of one leaves no room unbounded
   * for the others.
   */
  outputBytes: platformLimits.codeModeOutputBytes,
  /** Of {@link outputBytes}, kept for how the run ended, whatever it logged. */
  diagnosticBytes: 1024,
  /** Most log lines a run may send back. */
  logLines: 1000,
} as const;

/**
 * The interrupt polls one run may take: QuickJS polls about once every
 * ten thousand jumps and calls, whatever the code does between them, so
 * this bounds a loop of the language's own, not time. Set so a busy loop
 * ends well inside {@link codeLimits}' `cpuMs`, which stays the bound of a
 * built-in that never polls: about 4 s of a busy loop on Cloudflare
 * (measured December 2026).
 */
const interruptPolls = 40_000;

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
 * date, and whether the runtime enforces the isolate's CPU limit, which
 * bounds what the interpreter's interrupt can't. Only a deployment that
 * says `RUNTIME_PROFILE=cloudflare` is taken to, or one that binds
 * `SANDBOX_HOST`, whose supervisor ends a run past its CPU time
 * (sandbox-session.ts): anything else (unset, plain workerd in tests,
 * local development, a typo) records `cpu_limit_unsupported`, so a record
 * never claims a limit nobody vouched for.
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

/** A text's SHA-256, in hex. */
const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

/** A module's SHA-256, in hex: what its run's record keeps of it. */
export const sourceHash = async (code: string): Promise<string> =>
  await sha256Hex(new TextEncoder().encode(code));

/**
 * Most characters of each part of a run that core takes from the isolate:
 * at least what fits in the output budget, so it can be told what was cut.
 */
const room = codeLimits.outputBytes;

/** What each run hands the runner besides its code. */
const runLimits: RunLimits = {
  room,
  logLines: codeLimits.logLines,
  memoryBytes: codeLimits.memoryBytes,
  interruptPolls,
  // As many as the calls it may make: each a host's answer it waits on.
  timers: codeLimits.subRequests,
  timerMs: codeLimits.timeoutMs,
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

/**
 * How the runner's isolate runs: no bindings, no importable env, no
 * network, and a run's CPU time and calls out per call.
 */
const runnerSettings = {
  ...sandbox,
  env: {},
  limits: { cpuMs: codeLimits.cpuMs, subRequests: codeLimits.subRequests },
} satisfies Omit<WorkerLoaderWorkerCode, "mainModule" | "modules">;

/** The Loader the runner's isolate is kept in: core's `LOADER` through `quietLoader`. */
export type CodeLoader = Pick<
  QuietLoader<WorkerLoaderWorkerCode, WorkerStub>,
  "kept"
>;

/** The runner and its interpreter, as core's static assets hold them. */
interface RunnerCode {
  readonly runner: Uint8Array;
  readonly wasm: Uint8Array;
  /** The SHA-256 of both: the release's runner, whatever else changed. */
  readonly hash: string;
}

/**
 * One of the runner's files, from core's static assets. They answer
 * unknown paths with the frontend's index.html, so anything but the type
 * the file is means it is missing: a deployment built without it.
 */
const runnerFile = async (
  assets: Fetcher,
  file: string,
  type: string
): Promise<Uint8Array> => {
  const response = await assets.fetch(`https://assets/${file}`);
  if (
    !(
      response.ok && (response.headers.get("content-type") ?? "").includes(type)
    )
  ) {
    log.error("code_mode.runner_missing", { file, status: response.status });
    throw new SandboxUnavailableError("Core's build has no code runner.");
  }
  return new Uint8Array(await response.arrayBuffer());
};

/**
 * The runner's code, read once per isolate from each assets binding: it
 * is the release's, as the static assets are. Only code read is kept,
 * never a failure.
 */
const runnerCodes = new WeakMap<Fetcher, RunnerCode>();

const runnerCodeOf = async (assets: Fetcher): Promise<RunnerCode> => {
  const known = runnerCodes.get(assets);
  if (known !== undefined) {
    return known;
  }
  const [runner, wasm] = await Promise.all([
    runnerFile(assets, codeRunnerAssets.runner, "javascript"),
    runnerFile(assets, codeRunnerAssets.wasm, "wasm"),
  ]);
  const both = new Uint8Array(runner.byteLength + wasm.byteLength);
  both.set(runner, 0);
  both.set(wasm, runner.byteLength);
  const read = { runner, wasm, hash: await sha256Hex(both) };
  runnerCodes.set(assets, read);
  return read;
};

/**
 * The name the runner's isolate is kept under: the same for every run of
 * the organization's, so it is one Dynamic Worker a day (an unnamed
 * isolate is a new one each time), and safe to share, as nothing of a run
 * outlives it. `quietLoader`'s `kept` adds the runner's content hash and a
 * digest of its settings, so a release that changes either starts
 * another.
 */
const codeRunnerName = "code-runner";

const ended = (status: CodeRunStatus, error: string): CodeRun => ({
  status,
  logs: [],
  error,
});

/** How the runner says a run ended (code-runner/runner.ts `Ended`). */
const endings = [
  "returned",
  "threw",
  "load",
  "stalled",
  "interrupted",
  "crashed",
] as const;

const logsSchema = z.array(z.string().max(room)).max(codeLimits.logLines);

/** All of what the isolate sends: the logs share one room, the rest another. */
const withinRoom = ({
  logs,
  result,
  error,
}: {
  logs: string[];
  result?: string;
  error?: string;
}): boolean =>
  logs.reduce((total, line) => total + line.length, 0) +
    (result?.length ?? 0) +
    (error?.length ?? 0) <=
  2 * room;

/**
 * What the runner sends back, bounded here whatever it did: it runs in an
 * isolate of its own, beside the code's interpreter.
 */
const outcomeSchema = z
  .object({
    ended: z.enum(endings),
    /** Whether the code's function was there to call. */
    loaded: z.boolean(),
    logs: logsSchema,
    /** Whether the runner cut or replaced anything the run sent. */
    cut: z.boolean(),
    result: z.string().max(room).optional(),
    error: z.string().max(room).optional(),
  })
  .refine(withinRoom, { message: "More than a run may send back" });

/** One run of the agent's code, as the host ended it. */
export interface CodeRun {
  status: CodeRunStatus;
  logs: string[];
  result?: string;
  error?: string;
  /** Whether part of what it sent was cut or replaced before core read it. */
  cut?: boolean;
}

/**
 * The message the runtime ends a call with when it used up its CPU time.
 * Matched only on a call that rejected, which the runner never makes
 * happen (it returns every outcome), and whole: the code can't make the
 * call reject, nor choose the message.
 */
const cpuExceeded = /^Worker exceeded CPU time limit\.?$/u;

/** What a run that computed past its bound reads, however it was stopped. */
const cpuSpent =
  "The run computed for longer than a run may, so it was stopped.";

/** What a run that waits on nothing that can ever answer reads. */
const waitsForever =
  "The run waits for something that can never come, so it was stopped.";

/** How a run the sandbox ended ends, by the sandbox's verdict. */
const sandboxStatuses: Readonly<Record<string, CodeRunStatus>> = {
  cpu: "cpu_exceeded",
  deadline: "wall_expired",
  memory: "crashed",
  crashed: "crashed",
  // What the code sent that a session doesn't take: the code's failure.
  refused: "threw",
  // Its person already runs as much code in the sandbox as they may.
  busy: "crashed",
};

/** What a run reads that couldn't run, for nothing its code did. */
const unavailable = "The sandbox that runs code isn't available right now.";

/**
 * How a run ends that the on-prem sandbox ended, and said why; or that it
 * couldn't run, which ends it as a crash, not as anything its code did.
 * Undefined for any other failure.
 */
const sandboxEnded = (error: unknown): CodeRun | undefined => {
  if (error instanceof SandboxUnavailableError) {
    // How the deployment is wrong is for its operators' logs, never for a
    // run record people and the model read.
    log.error("code_mode.sandbox_unavailable", errorFields(error));
    return ended("crashed", unavailable);
  }
  const verdict = sandboxVerdictOf(error);
  if (verdict === undefined) {
    return undefined;
  }
  // Not the code's doing, nor an outage: its person runs as much code in the
  // sandbox as they may right now.
  if (verdict === "busy") {
    return ended(
      "crashed",
      "The sandbox already runs as much of this person's code as it may. Try again shortly."
    );
  }
  if (verdict === "cpu") {
    return ended("cpu_exceeded", cpuSpent);
  }
  return ended(
    sandboxStatuses[verdict] ?? "crashed",
    (error instanceof Error ? error.message : "").slice(0, room)
  );
};

/** A method name the code may call on an API: never one every object has. */
const apiMethod = /^[a-zA-Z][a-zA-Z0-9_]{0,99}$/u;

/**
 * Whether `name` is one a stub or any object answers itself (`then`,
 * `dup`, `hasOwnProperty`, ...), never an API's: read from the classes, so
 * a name either gains is refused too.
 */
const notApiMethod = (name: string): boolean =>
  name in Object.prototype ||
  name in RpcPromise.prototype ||
  name in RpcStub.prototype ||
  name === "connect" ||
  name === "dispose";

/** A run's APIs by name (agent-scope.ts `RunApi`), as core serves them for it. */
export type RunApis = Readonly<Record<string, object>>;

/**
 * Whether `method` is one of `api`'s own methods: its class's, never one
 * every object has, nor a field it keeps.
 */
const ownMethod = (api: object, method: string): boolean => {
  for (
    let proto: unknown = Object.getPrototypeOf(api);
    typeof proto === "object" && proto !== null && proto !== Object.prototype;
    proto = Object.getPrototypeOf(proto)
  ) {
    if (
      Object.hasOwn(proto, method) &&
      typeof Reflect.get(proto, method) === "function"
    ) {
      return true;
    }
  }
  return false;
};

/**
 * What the bridge's method takes, bounded as each call arrives: as deep
 * and big as one message of an on-prem sandbox session makes it
 * (sandbox-session.ts), wherever the run goes.
 */
const BridgeTarget = boundedRpcTarget({
  depth: isolateArgumentDepth,
  size: browserMessageSize,
});

/**
 * The one capability a run reaches its APIs through: a call of `method`
 * on the API named `api`, as core serves it for the run, which answers
 * only while the run is open. Its calls run where the bridge was made, in
 * the chat's object, as the run's own: never a request into that object.
 */
class ApiBridge extends BridgeTarget {
  readonly #apis: RunApis;

  constructor(apis: RunApis) {
    super();
    this.#apis = apis;
  }

  async invoke(api: unknown, method: unknown, args: unknown): Promise<unknown> {
    const target =
      typeof api === "string" && Object.hasOwn(this.#apis, api)
        ? this.#apis[api]
        : undefined;
    if (
      target === undefined ||
      typeof method !== "string" ||
      !apiMethod.test(method) ||
      notApiMethod(method) ||
      !Array.isArray(args)
    ) {
      throw new TypeError("That isn't a call of one of this chat's APIs.");
    }
    const fn: unknown = ownMethod(target, method)
      ? Reflect.get(target, method)
      : undefined;
    if (typeof fn !== "function") {
      throw new TypeError(`env.${String(api)} has no method ${method}.`);
    }
    const answer: unknown = await Reflect.apply(fn, target, args);
    return answer;
  }
}

/** A run's call where it goes, and how to wait for it to let go. */
interface RunnerCall {
  readonly outcome: Promise<unknown>;
  /**
   * Settles once a run given up on (cancelled, past its time) has let go
   * of what it holds; on-prem, its sandbox process.
   */
  readonly ended?: () => Promise<void>;
}

/** The run in the runner's isolate, kept in core's Loader. */
const loaderCall = (
  loader: CodeLoader,
  runner: RunnerCode,
  code: string,
  apis: RunApis,
  stream: (line: string) => void
): RunnerCall => {
  const entry = loader
    .kept(codeRunnerName, runner.hash, runnerSettings, async () => {
      await Promise.resolve();
      return {
        mainModule: codeRunnerModules.runner,
        modules: {
          [codeRunnerModules.runner]: new TextDecoder().decode(runner.runner),
          // Compiled as the isolate loads; the isolate itself can't.
          [codeRunnerModules.wasm]: { wasm: runner.wasm },
        },
      };
    })
    .getEntrypoint<CodeRunner>();
  return {
    outcome: entry.run(
      code,
      Object.keys(apis),
      runLimits,
      new ApiBridge(apis),
      stream
    ),
  };
};

/** The run in a session on the sandbox host, on-prem (sandbox-session.ts). */
const sessionCall = (
  host: Fetcher,
  runner: RunnerCode,
  code: string,
  apis: RunApis,
  stream: (line: string) => void,
  {
    timeoutMs,
    signal,
    owner,
    sessionKey,
  }: {
    timeoutMs: number;
    signal: AbortSignal;
    owner: string;
    sessionKey?: string;
  }
): RunnerCall => {
  // Held only once the session is open.
  let letGoOfSession: (() => void) | undefined;
  const outcome = (async () => {
    try {
      return await runInSession(
        host,
        {
          mainModule: codeRunnerModules.runner,
          modules: {},
          platformModules: {
            [codeRunnerModules.runner]: { type: "js", bytes: runner.runner },
            [codeRunnerModules.wasm]: { type: "wasm", bytes: runner.wasm },
          },
          entrypoint: "default",
          method: "run",
          args: [
            { value: code },
            { value: Object.keys(apis) },
            { value: runLimits },
            { capability: capability(new ApiBridge(apis), ["invoke"]) },
            { capability: functionCapability(stream) },
          ],
          owner,
          cpuMs: codeLimits.cpuMs,
          wallMs: timeoutMs,
        },
        // A cancel or the run's wall-clock limit ends the session, and
        // frees its process at once. The App functions the run calls run
        // in its children (run-sessions.ts), named by its ID while it's
        // open.
        {
          signal,
          ...(sessionKey === undefined
            ? {}
            : {
                opened: (callId: string) => {
                  letGoOfSession = holdRunSession(sessionKey, callId);
                },
              }),
        }
      );
    } finally {
      letGoOfSession?.();
    }
  })();
  return {
    outcome,
    ended: async () => {
      try {
        await outcome;
      } catch {
        // How it ended is the run's outcome, set already.
      }
    },
  };
};

/**
 * The longest outcome string the runner can send for output within its
 * limits: every character of the logs and the result or error escaped as
 * JSON at its worst (six characters, as for \u0001 or a lone surrogate),
 * each log line's quotes and comma, and the field names and punctuation.
 * Past it, the string isn't the runner's; the decoded limits are checked
 * again once it is parsed (`outcomeSchema`).
 */
const maxOutcomeChars = 6 * 2 * room + 3 * codeLimits.logLines + 256;

/** What the isolate sent, or `undefined` for anything it may not send. */
const parsed = (
  outcome: unknown
): z.infer<typeof outcomeSchema> | undefined => {
  if (typeof outcome !== "string" || outcome.length > maxOutcomeChars) {
    return undefined;
  }
  let json: unknown;
  try {
    json = JSON.parse(outcome);
  } catch {
    return undefined;
  }
  const checked = outcomeSchema.safeParse(json);
  return checked.success ? checked.data : undefined;
};

/** How each way the runner says a run ended reads as its status. */
const statusOf: Readonly<
  Record<z.infer<typeof outcomeSchema>["ended"], CodeRunStatus>
> = {
  returned: "completed",
  threw: "threw",
  load: "load_failed",
  stalled: "wall_expired",
  interrupted: "cpu_exceeded",
  crashed: "crashed",
};

/** A run's outcome as the runner sent it, as its record keeps it. */
const runOf = ({
  ended: how,
  logs,
  cut,
  result,
  error,
}: z.infer<typeof outcomeSchema>): CodeRun => {
  const status = statusOf[how];
  if (status === "completed") {
    return { status, logs, cut, ...(result === undefined ? {} : { result }) };
  }
  if (how === "stalled" || how === "interrupted") {
    return {
      status,
      logs,
      cut,
      error: how === "stalled" ? waitsForever : cpuSpent,
    };
  }
  return { status, logs, cut, error: error ?? "The run failed." };
};

const notAResult = "The run returned more than it may, or not a result.";

/** How a run is limited and followed, besides its code and env. */
export interface RunOptions {
  /** Cancels the run. */
  signal?: AbortSignal;
  /** Its wall-clock limit ({@link codeTimeoutMs}). */
  timeoutMs?: number;
  /**
   * Gets each line the code logs as it is written, until the run ends:
   * a line after that is dropped, whenever the isolate sends it.
   */
  onOutput?: (line: string) => void;
  /**
   * The sandbox supervisor the run goes to on-prem, or undefined where it
   * runs in the runner's isolate in core's Loader (`sessionHost`, which
   * refuses where neither may run it: the run then ends as `crashed`).
   */
  sandbox?: () => Fetcher | undefined;
  /** Whose run it is, which the sandbox caps per owner: `person:` and an ID. */
  owner?: string;
  /**
   * The run's ID, under which its session is named while it's open, so
   * the App functions it calls run in its children (run-sessions.ts).
   */
  sessionKey?: string;
}

/** Where runs go: core's Loader, and its static assets, which hold the runner. */
export interface CodePlace {
  loader: CodeLoader;
  assets: Fetcher;
}

/**
 * Runs `code`, an ES module whose default export is an async function of
 * `(self, env, ctx)`, in a fresh interpreter whose only way out is
 * `apis`, its env, each reached through the run's bridge (`ApiBridge`).
 * Never throws: every way a run can end is a {@link CodeRunStatus}. The
 * wall-clock limit is set before the runner is asked to load the code,
 * and covers loading it, its module's own code and the call.
 */
export const runCode = async (
  { loader, assets }: CodePlace,
  code: string,
  apis: RunApis,
  {
    signal,
    timeoutMs = codeLimits.timeoutMs,
    onOutput,
    sandbox: sandboxOf,
    owner,
    sessionKey,
  }: RunOptions = {}
): Promise<CodeRun> => {
  const limit = deadline(timeoutMs, signal);
  let over = false;
  // What the isolate streams is checked like what it returns: a string,
  // no longer than a line may be, and only while the run is open.
  const stream = (line: unknown): void => {
    if (!over && typeof line === "string" && line.length <= room) {
      onOutput?.(line);
    }
  };
  let call: RunnerCall | undefined;
  try {
    if (code.length > codeLimits.sourceChars) {
      return ended(
        "refused",
        `The module is ${code.length} characters long; a run takes at most ${codeLimits.sourceChars}.`
      );
    }
    const host = sandboxOf?.();
    const runner = await Promise.race([
      runnerCodeOf(assets),
      whenAborted(limit.signal),
    ]);
    call =
      host === undefined
        ? loaderCall(loader, runner, code, apis, stream)
        : sessionCall(host, runner, code, apis, stream, {
            timeoutMs,
            signal: limit.signal,
            owner: owner ?? "code-mode",
            ...(sessionKey === undefined ? {} : { sessionKey }),
          });
    const outcome = parsed(
      await Promise.race([call.outcome, whenAborted(limit.signal)])
    );
    // An outcome that isn't one the runner returns: not a result.
    return outcome === undefined ? ended("threw", notAResult) : runOf(outcome);
  } catch (error) {
    if (limit.stopped() === "cancelled") {
      return ended("cancelled", "The run was cancelled.");
    }
    if (limit.stopped() === "timeout") {
      return ended(
        "wall_expired",
        `The run took longer than ${timeoutMs / 1000} seconds, so it was stopped.`
      );
    }
    const sandboxed = sandboxEnded(error);
    if (sandboxed !== undefined) {
      return sandboxed;
    }
    // A rejection is the runtime's, never the code's (the runner returns
    // every outcome): it stopped the call (CPU time, memory). Its message
    // is about the run, never core.
    const message = (
      error instanceof Error ? error.message : String(error)
    ).slice(0, room);
    if (cpuExceeded.test(message)) {
      return ended("cpu_exceeded", cpuSpent);
    }
    return ended("crashed", message);
  } finally {
    over = true;
    limit.clear();
    // A run given up on is answered only once its session has asked the
    // supervisor to free its process: past the answer, the request that
    // would ask may itself be cancelled.
    if (limit.signal.aborted) {
      await call?.ended?.();
    }
  }
};

const encoder = new TextEncoder();

/** The UTF-8 bytes of `text`. */
export const utf8Bytes = (text: string): number => encoder.encode(text).length;

/** `text` cut to at most `bytes` UTF-8 bytes, never inside a character. */
export const cutToBytes = (text: string, bytes: number): string => {
  if (bytes <= 0) {
    return "";
  }
  // Text no longer than this in characters can't be longer in bytes:
  // only longer text is measured, at most four bytes a character.
  if (text.length * 3 <= bytes) {
    return text;
  }
  const { read } = encoder.encodeInto(text, new Uint8Array(bytes));
  return text.slice(0, read);
};

/** The marker where output was cut, saying where. */
export const cutMarker = `\n… (cut: over ${codeLimits.outputBytes} bytes of output)`;

/** How a connection's own words a run handed over read to the model, beside what it read of it. */
const outsideTextNames: Record<"tools" | "account", string> = {
  tools: "its tools' names, descriptions and schemas",
  account: "its account's name",
};

/**
 * How what reached a run from a connection through something else it
 * read (an App's answer, the Brain's copy) reads to the model: named by
 * what carried it, never `connection <id>` first, which names a
 * connection the run read itself, as the person's "Read from" lists them
 * (apps/web's step-result.ts). Where the platform can't name the
 * connection, it still says it came from outside.
 */
const carriedNames: Record<"app" | "brain", (from: string) => string> = {
  app: (from) => `what an App returned, which may hold data from ${from}`,
  brain: (from) => `what the Brain kept from ${from}`,
};

/** Where carried data came from, when the platform can't name it. */
const unplaced = "a source Grasp can't place";

/**
 * The most connections named for each way data reached a run through
 * something else (an App granted many people's mailboxes): the rest are
 * counted, so other people's connections never crowd out what it returned.
 */
const carriedNamedMax = 5;

/**
 * An outside system a run read from: a connection, and the action of the
 * grant it read under (`null` for a read with no grant); or what a
 * connection gave that the run handed over without calling it, as an API
 * call noted it (`OutsideTextNote`), or what the Brain kept of it
 * (`brain`, from the run's pins: history-access.ts `outsideReadOf`), each
 * with no connection where the platform can't name one.
 */
export type OutsideRead =
  | { connectionId: string; action: string | null }
  | OutsideTextNote
  | { connectionId: string | null; told: "brain" };

/**
 * The outside systems a run read from, as the model reads them: each
 * connection it read once, with the actions it was read by and what of
 * its own words the run handed over; then those that reached it through
 * something else it read (`carriedNames`): up to `carriedNamedMax` named
 * for each way, the rest counted, and what the platform can't place.
 */
const outsideNames = (readFrom: readonly OutsideRead[]): string[] => {
  const actions = new Map<string, Set<string>>();
  const carried = {
    app: new Set<string | null>(),
    brain: new Set<string | null>(),
  };
  for (const read of readFrom) {
    if ("told" in read && (read.told === "app" || read.told === "brain")) {
      carried[read.told].add(read.connectionId);
      continue;
    }
    const connection = `connection ${read.connectionId}`;
    const of = actions.get(connection) ?? new Set();
    if ("told" in read) {
      of.add(outsideTextNames[read.told]);
    } else if (read.action !== null) {
      of.add(read.action);
    }
    actions.set(connection, of);
  }
  const carriedFrom = (["app", "brain"] as const).flatMap((way) => {
    const connections = [...carried[way]].filter(
      (id): id is string => id !== null
    );
    const more = connections.length - carriedNamedMax;
    return [
      ...connections
        .slice(0, carriedNamedMax)
        .map((id) => carriedNames[way](`connection ${id}`)),
      ...(more > 0
        ? [
            carriedNames[way](
              `${more} more ${more === 1 ? "connection" : "connections"}`
            ),
          ]
        : []),
      ...(carried[way].has(null) ? [carriedNames[way](unplaced)] : []),
    ];
  });
  return [
    ...[...actions].map(([connection, of]) =>
      of.size === 0 ? connection : `${connection} (${[...of].join(", ")})`
    ),
    ...carriedFrom,
  ];
};

/**
 * How a run, or a call run as one, ended, as {@link describeRun} reads it:
 * its result (the JSON text of what it returned) only when it completed,
 * its error only when it didn't.
 */
export interface RunEnd {
  status: CodeRunStatus;
  logs?: readonly string[];
  result?: string | undefined;
  error?: string | undefined;
  /** Whether part of it was cut or replaced before (`CodeRun.cut`). */
  cut?: boolean | undefined;
}

/** A result as the model reads it, by field (`describeRun`). */
interface RunResult {
  readFrom?: string[];
  logs?: string[];
  returned?: unknown;
  status?: CodeRunStatus;
  error?: string;
  /** The calls its step held for the person, each with how it ended. */
  held?: readonly object[];
  cut?: true;
}

/** The UTF-8 bytes of `value` written as JSON. */
const jsonBytes = (value: unknown): number => utf8Bytes(JSON.stringify(value));

/**
 * The longest start of `text` that takes at most `bytes` UTF-8 bytes
 * written as a JSON string, never half a character nor half the escape
 * of one nobody sees (unseen-shown.ts): JSON's escapes counted, so the
 * cut is the value's, never the JSON's.
 */
const cutForJson = (text: string, bytes: number): string => {
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (jsonBytes(text.slice(0, mid)) <= bytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  // A character past U+FFFF starting at the last unit kept is cut in two.
  const split = (text.codePointAt(low - 1) ?? 0) > 0xff_ff;
  const kept = text.slice(0, split ? low - 1 : low);
  // An escape cut short, `\u{E00`, would read as another character: its
  // one backslash goes, and what of `u{` and its digits follows, never
  // the written backslashes before it.
  return kept.length === text.length
    ? kept
    : kept.replace(/\\(?:u(?:\{[0-9A-F]*)?)?$/u, "");
};

/**
 * What a run returned, as a JSON value with every text in it shown as
 * the model reads it (unseen-shown.ts): the value its JSON text is, or
 * the text itself when it is none (a value the isolate could only
 * describe, such as a function) or one too deep to walk or write back.
 */
const returnedValue = (text: string): unknown => {
  try {
    const value = unseenShownIn(JSON.parse(text));
    JSON.stringify(value);
    return value;
  } catch {
    return unseenShown(text);
  }
};

/** `fields` as a result, without what is empty. */
const resultOf = ({
  readFrom = [],
  logs = [],
  returned,
  status,
  error,
  held = [],
  cut,
}: RunResult): RunResult => ({
  ...(readFrom.length === 0 ? {} : { readFrom }),
  ...(logs.length === 0 ? {} : { logs }),
  ...(returned === undefined ? {} : { returned }),
  ...(status === undefined || error === undefined ? {} : { status, error }),
  ...(held.length === 0 ? {} : { held }),
  ...(cut === true ? { cut } : {}),
});

/**
 * `held`, each answer's `output` within its share of half the result's
 * bytes: one past it becomes the start of its JSON text, and says so
 * (`cut`), so the answers never crowd out the rest and the result stays
 * whole JSON.
 */
const heldWithin = (held: readonly object[]): object[] => {
  const share = Math.floor(
    codeLimits.outputBytes / 2 / Math.max(held.length, 1)
  );
  return held.map((answer) => {
    // Its action's name and what it said are an outside system's words.
    const told = Object.fromEntries(
      Object.entries(answer).map(([key, value]: [string, unknown]) => [
        key,
        typeof value === "string" ? unseenShown(value) : value,
      ])
    );
    const said: unknown = Reflect.get(answer, "output");
    if (said === undefined) {
      return told;
    }
    // Redacted as what the run returned is: an outside system's answer.
    const output = returnedValue(redact(JSON.stringify(said)));
    return jsonBytes(output) <= share
      ? { ...told, output }
      : {
          ...told,
          output: cutForJson(
            typeof output === "string" ? output : JSON.stringify(output),
            share
          ),
          cut: true,
        };
  });
};

/**
 * `whole` within `outputBytes` UTF-8 bytes, cut where it passes them,
 * and saying so (`cut`): what it returned first (a value cut becomes the
 * start of its JSON text), then its logs, within everything but its
 * error's share, at most `diagnosticBytes`, so a flood of logs never
 * hides what a run returned nor how it ended; then its error in what is
 * left. Each part is measured as JSON writes it, so the result is always
 * whole JSON.
 */
const cutResult = (whole: RunResult): RunResult => {
  const { outputBytes, diagnosticBytes } = codeLimits;
  const { logs = [], returned, error } = whole;
  // The result with each part that may be cut an empty string: what a
  // part takes beyond that is its text's.
  const frame = jsonBytes(
    resultOf({
      ...whole,
      logs: [""],
      ...(returned === undefined ? {} : { returned: "" }),
      ...(error === undefined ? {} : { error: "" }),
      cut: true,
    })
  );
  const errorShare =
    error === undefined ? 0 : Math.min(jsonBytes(error) - 2, diagnosticBytes);
  let left = outputBytes - frame - errorShare;
  let returnedKept = returned;
  if (returned !== undefined) {
    if (jsonBytes(returned) - 2 > left) {
      const start = cutForJson(
        typeof returned === "string" ? returned : JSON.stringify(returned),
        Math.max(left, 0) + 2
      );
      returnedKept = start === "" ? undefined : start;
    }
    left -= returnedKept === undefined ? 0 : jsonBytes(returnedKept) - 2;
  }
  const logsKept: string[] = [];
  for (const line of logs) {
    // A line after the first takes its comma and its quotes too.
    const extra = logsKept.length === 0 ? 0 : 3;
    const takes = jsonBytes(line) - 2 + extra;
    if (takes > left) {
      if (left > extra) {
        logsKept.push(cutForJson(line, left - extra + 2));
      }
      break;
    }
    logsKept.push(line);
    left -= takes;
  }
  const kept = resultOf({
    ...whole,
    logs: logsKept,
    returned: returnedKept,
    ...(error === undefined ? {} : { error: "" }),
    cut: true,
  });
  return error === undefined
    ? kept
    : {
        ...kept,
        error: cutForJson(error, outputBytes - jsonBytes(kept) + 2),
      };
};

// The rule: a result that carries what a run read, from outside systems
// above all, reaches the model as one JSON object (`describeRun`); only a
// tool's text that read nothing from outside, such as a file's lines the
// agent edits by, reaches it as that text (`describeText`).

/**
 * A tool's text that read nothing from outside, such as a file's lines,
 * as the model reads it: itself, redacted, cut past {@link codeLimits}'
 * `outputBytes` UTF-8 bytes with {@link cutMarker}, so the agent quotes it
 * exactly as it is, unescaped.
 */
export const describeText = (text: string): string => {
  const shown = redact(text);
  const { outputBytes } = codeLimits;
  return utf8Bytes(shown) <= outputBytes
    ? shown
    : `${cutToBytes(shown, outputBytes - utf8Bytes(cutMarker))}${cutMarker}`;
};

/**
 * A run's result as the model reads it: one JSON object, whatever its
 * run read, so nothing in it can pass for anything but the value it is
 * (JSON escapes every string: no text can end its place early). What
 * tells the model how to take it is its instructions' (agent.ts), never
 * the result's own. Of a run that read from outside systems, `readFrom`
 * names them, from what the run's calls recorded, never from anything
 * it read; then what it logged (`logs`), and what it returned
 * (`returned`) or, for a run that didn't complete, how it ended and why
 * (`status`, `error`), redacted. Every character in it nobody sees as
 * text shows as an escape, but what text people read needs
 * (unseen-shown.ts): the person sees the step as the model reads it.
 * At most {@link codeLimits}' `outputBytes` UTF-8 bytes, cut by
 * `cutResult` past them. A run a revocation closed hands on nothing of
 * what it did: not what it returned, nor what it logged, which could
 * carry what return can't.
 */
export const describeRun = (
  run: RunEnd,
  readFrom: readonly OutsideRead[] = [],
  held: readonly object[] = []
): string => {
  const { status } = run;
  if (status === "revoked") {
    return JSON.stringify({
      status,
      error: agentErrors.create("agent.run_revoked").message,
    });
  }
  const completed = status === "completed";
  const whole = resultOf({
    readFrom: outsideNames(readFrom),
    logs:
      run.logs === undefined || run.logs.length === 0
        ? []
        : unseenShown(redact(run.logs.join("\n"))).split("\n"),
    ...(completed && run.result !== undefined
      ? { returned: returnedValue(redact(run.result)) }
      : {}),
    ...(completed
      ? {}
      : {
          status,
          error: unseenShown(redact(run.error ?? "The run failed.")),
        }),
    held: heldWithin(held),
    ...(run.cut === true ? { cut: true as const } : {}),
  });
  const text = JSON.stringify(whole);
  return utf8Bytes(text) <= codeLimits.outputBytes
    ? text
    : JSON.stringify(cutResult(whole));
};
