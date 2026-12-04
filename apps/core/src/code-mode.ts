import piDurable from "@earendil-works/pi-durable/package.json" with { type: "json" };
import { agentErrors } from "@grasp-os/shared/agent";
import { deadline, whenAborted } from "@grasp-os/shared/deadline";
import { functionRequestMaxBytes } from "@grasp-os/shared/function-limits";
import { functionErrors } from "@grasp-os/shared/functions";
import { errorFields, log } from "@grasp-os/shared/log";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { redact } from "@grasp-os/shared/redact";
import { boundedRpcTarget } from "@grasp-os/shared/rpc-target";
import { compatibilityDate } from "@grasp-os/shared/runtime";
import { isolateArgumentDepth } from "@grasp-os/shared/stores";
import { unseenShown, unseenShownIn } from "@grasp-os/shared/unseen-shown";
import { RpcPromise, RpcStub } from "capnweb";
import type { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";

import { requestReadMs } from "./app-requests.ts";
import type { CodeRunStatus } from "./code-run-statuses.ts";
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
// code runs here, in a Dynamic Worker of its own, locked down like App code
// (sandbox.ts): no network (`globalOutbound: null`), no importable env or
// exports (`disallow_importable_env`), a CPU limit per run of its own
// (`codeLimits`), and on top a cap on its calls out. It has no Cache API
// (a cache shared between runs would let one chat hand data to another),
// and an empty env: its one way out is the capability its run is handed
// (`ApiBridge`), which calls the run's APIs where they are served, in the
// chat's own object that runs the turn (agent-scope.ts `RunApi`), as pi's
// code mode hands its remote sandbox one function back into the session.
// Never a raw binding, nor a stub into that object, whose every call
// would count as a request of its own (durable-objects.ts `withOwnObject`).
// What the code returns, logs or throws comes
// back as data, and core bounds it again: the code runs in the same
// isolate as the harness, so nothing the harness does is trusted.
//
// The code is a complete ES module whose default export is an async
// function of `(self, env, ctx)`: `self` is null (no originating-session
// capability is offered in this release), `env` holds its APIs, each
// method a call through the capability, and `ctx` is the run's own, with
// nothing of core's in it. Two modules load: the harness, which core
// wrote, and the code. The harness's `verify` imports the code, so what
// its module does as it loads (it is untrusted too) runs under the same
// limits and is told apart from a failure of the function; `run` then
// calls it (on-prem both in one `session`).
//
// The CPU limit is enforced by Cloudflare's runtime, not by plain workerd:
// on-prem, without that limit, a run could spin forever, so the agent
// needs a limit of its own there before it is used.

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
  subRequests: platformLimits.codeModeHostCalls,
  /** CPU time of one run, which the runtime (or the sandbox host) ends past it. */
  cpuMs: platformLimits.codeModeCpuMs,
  timeoutMs: platformLimits.codeModeWallMs,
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

/** A module's SHA-256, in hex: what its run's record keeps of it. */
export const sourceHash = async (code: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(code)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

/**
 * Most characters of each part of a run that core takes from the isolate:
 * at least what fits in the output budget, so it can be told what was cut.
 */
const room = codeLimits.outputBytes;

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

/** What the code must export, as the model is told when it doesn't. */
const exportNeeded =
  "The module's default export must be an async function: export default async (self, env, ctx) => { ... }";

/**
 * Runs in the isolate: takes what it needs of the language first, removes
 * the Cache API and takes over `console`, and only then loads the code,
 * which can't change what the harness already holds. `verify` imports the
 * code and checks its default export; `run` then calls it with
 * `(null, env, ctx)`. Both return what was logged so far, from the code's module and
 * function alike. An env name the code wasn't given is refused by name,
 * instead of failing later as `undefined`.
 */
const harness = `
import { WorkerEntrypoint } from "cloudflare:workers";

// Everything the harness uses of the language, taken before the code
// loads: the code can replace any global or prototype after, never these.
const room = ${room};
const lines = ${codeLimits.logLines};
const exportNeeded = ${JSON.stringify(exportNeeded)};
const call = Function.prototype.call;
const bind = (method) => call.bind(method);
const slice = bind(String.prototype.slice);
const map = bind(Array.prototype.map);
const join = bind(Array.prototype.join);
const keys = Object.keys;
const freeze = Object.freeze;
const has = Reflect.has;
const get = Reflect.get;
const stringify = JSON.stringify;
const toText = String;
const ProxyOf = Proxy;
const ErrorOf = Error;
const tooLarge = {};
const undescribable = "(an error that can't be described)";
const then = bind(Promise.prototype.then);
const resolve = Promise.resolve.bind(Promise);
const create = Object.create;
const define = Object.defineProperty;
const isPrototypeOf = bind(Object.prototype.isPrototypeOf);
const streamPrototype = ReadableStream.prototype;
const getReader = bind(ReadableStream.prototype.getReader);
const readChunk = bind(ReadableStreamDefaultReader.prototype.read);
const cancelReader = bind(ReadableStreamDefaultReader.prototype.cancel);
const BytesOf = Uint8Array;
const setBytes = bind(Uint8Array.prototype.set);
const push = bind(Array.prototype.push);
// The most of a stream an API call carries: a call of an App's function's
// own bound, and one byte more, for the API to refuse it as too large.
const streamBytes = ${functionRequestMaxBytes} + 1;
// How long it gives a stream to arrive in full, as the API does.
const readMs = ${requestReadMs};
const later = setTimeout;
const clearLater = clearTimeout;
const PromiseOf = Promise;
const race = Promise.race.bind(Promise);
const pastTimeMark = {};

Object.defineProperty(globalThis, "caches", { value: undefined });

// Whether the harness cut or replaced anything the run sent (a value too
// large, text past room, a log line past the limits): the outcome says so.
let cut = false;
const tooLargeText = "(a value too large to show, over " + room + " characters)";

// A value as text (\`tooLarge\` for one past room), never throwing, whatever the value does: serializing
// stops as soon as it would pass room, instead of building all of a huge
// value first.
const render = (value) => {
  if (typeof value === "string") {
    return value;
  }
  let size = 0;
  try {
    const json = stringify(value, (key, item) => {
      size += key.length + (typeof item === "string" ? item.length : 8);
      if (size > room) {
        throw tooLarge;
      }
      return item;
    });
    return json === undefined ? toText(value) : json;
  } catch (error) {
    if (error === tooLarge) {
      return tooLarge;
    }
    try {
      return toText(value);
    } catch {
      return "(a value that can't be shown)";
    }
  }
};

// Never longer than room, and never throwing, whatever the value makes
// of itself (a \`toString\` of its own, say): \`large\` for a value too
// large to show; anything cut or replaced noted as \`cut\`.
const shown = (value, large) => {
  try {
    const text = render(value);
    if (text === tooLarge) {
      cut = true;
      return large;
    }
    const whole = toText(text);
    if (whole.length > room) {
      cut = true;
      return slice(whole, 0, room);
    }
    return whole;
  } catch {
    return "(a value that can't be shown)";
  }
};
const show = (value) => shown(value, tooLargeText);

// What the code returned, as JSON, a string too, so core reads back the
// value it was (a string of JSON's text stays that string); a string
// whose JSON passes room, cut until it fits: each round keeps the share
// of it that room is of its JSON, always less, so it ends. A value too
// large to show is none, cut.
const returned = (value) => {
  if (typeof value !== "string") {
    return shown(value, undefined);
  }
  let part = value;
  let json = stringify(part);
  while (json.length > room) {
    cut = true;
    part = slice(part, 0, (part.length * room) / json.length);
    json = stringify(part);
  }
  return json;
};

// What the code threw, as text: its stack when it has one, never
// throwing (a thrown Proxy's traps may throw anything).
const describe = (error) => {
  try {
    const stack =
      typeof error === "object" && error !== null ? get(error, "stack") : undefined;
    return show(typeof stack === "string" ? stack : error);
  } catch {
    return undescribable;
  }
};

// A stream's bytes, no more than streamBytes of them: the rest is
// left unread, and the stream cancelled.
// Within as long as the API itself gives a request to arrive: past it,
// the stream is cancelled and the call refused as the API refuses it.
// What it answers says whether it did.
const bytesOf = async (stream) => {
  const reader = getReader(stream);
  const chunks = [];
  let total = 0;
  let unfinished = false;
  let timer;
  const pastTime = new PromiseOf((settle) => {
    timer = later(() => settle(pastTimeMark), readMs);
  });
  try {
    while (total < streamBytes) {
      const read = await race([readChunk(reader), pastTime]);
      if (read === pastTimeMark) {
        unfinished = true;
        break;
      }
      const { done, value } = read;
      if (done) {
        break;
      }
      if (typeof value !== "object" || value === null || !isPrototypeOf(BytesOf.prototype, value)) {
        throw new ErrorOf("A stream an API takes carries bytes only.");
      }
      push(chunks, value);
      total += value.byteLength;
    }
  } finally {
    clearLater(timer);
    // Not waited for: a stream that never ends may never finish cancelling.
    then(cancelReader(reader), undefined, () => undefined);
  }
  if (unfinished) {
    return { unfinished };
  }
  const bytes = new BytesOf(total < streamBytes ? total : streamBytes);
  let at = 0;
  for (let index = 0; index < chunks.length && at < bytes.length; index += 1) {
    const chunk = chunks[index];
    const room = bytes.length - at;
    setBytes(bytes, chunk.byteLength > room ? chunk.subarray(0, room) : chunk, at);
    at += chunk.byteLength > room ? room : chunk.byteLength;
  }
  return { bytes };
};

// What the code logs, as it loads and as it runs: one run per isolate.
// Kept as the JSON of its lines, built from strings only: no array or
// object of the harness's that a prototype the code changed could reach
// (a setter on \`Array.prototype[0]\` fires on an array's [[Set]]).
let logsJson = "";
let logCount = 0;
// Each line also goes to the host as it is written (\`out\`, core's own
// callback, which the code never sees), in order, one after another
// (\`sent\`), and all of them before a call returns.
let left = room;
let out;
let sent = resolve();
const delivered = async () => {
  try {
    await sent;
  } catch {
    // A line the host didn't take is still in the outcome's logs.
  }
};
const write = (...parts) => {
  if (left <= 0 || logCount >= lines) {
    cut = true;
  } else {
    let line = "";
    for (let index = 0; index < parts.length; index += 1) {
      const part = show(parts[index]);
      line = line === "" ? part : line + " " + part;
    }
    if (line.length > left) {
      cut = true;
      line = slice(line, 0, left);
    }
    left -= line.length + 1;
    const quoted = stringify(line);
    logsJson = logCount === 0 ? quoted : logsJson + "," + quoted;
    logCount += 1;
    if (out !== undefined) {
      const send = out;
      const next = () => send(line);
      // After the line before, however that went.
      sent = then(sent, next, next);
    }
  }
};

// An outcome as the one string a call returns: its fields are all
// primitives, put together as JSON by hand, so nothing the code changed
// runs as it is built or as the runtime sends it. A string can't make
// the call reject.
const outcome = (ok, loaded, field, text) => {
  try {
    return (
      '{"ok":' + (ok ? "true" : "false") +
      ',"loaded":' + (loaded ? "true" : "false") +
      ',"logs":[' + logsJson + "]" +
      ',"cut":' + (cut ? "true" : "false") +
      (typeof text === "string" ? "," + stringify(field) + ":" + stringify(text) : "") +
      "}"
    );
  } catch {
    return '{"ok":false,"loaded":' + (loaded ? "true" : "false") + ',"logs":[],"cut":true,"error":"(an outcome that could not be sent)"}';
  }
};
for (const level of ["log", "info", "warn", "error", "debug"]) {
  console[level] = write;
}

// The code's default export, once \`verify\` found it a function.
let code;

// Runs the code's function with \`raw\` as its env, once \`verify\` found it.
const runWith = async (own, raw, output) => {
  out = output;
  if (code === undefined) {
    return outcome(false, false, "error", exportNeeded);
  }
  try {
    const given = keys(raw);
    const env = new ProxyOf(raw, {
      get(target, name) {
        if (typeof name === "string" && name !== "then" && !has(target, name)) {
          throw new ErrorOf(
            "This chat has no API named env." + name + ". It has: " +
              (given.length === 0 ? "none" : join(map(given, (api) => "env." + api), ", ")) + "."
          );
        }
        return get(target, name);
      },
    });
    // The run's own context: waiting on more work extends nothing of
    // core's (the run's stubs answer only while the host keeps it open).
    const ctx = freeze({ waitUntil: (promise) => own.waitUntil(promise) });
    const value = await code(null, env, ctx);
    const result = value === undefined ? undefined : returned(value);
    await delivered();
    return outcome(true, true, "result", result);
  } catch (error) {
    await delivered();
    return outcome(false, true, "error", describe(error));
  }
};

// Every outcome is returned, never thrown: a call that rejects was ended
// by the runtime, so the code can't choose how its run ends. The call
// brings core's output callback and the bridge: a stub works only in the
// call that brought it.
class Harness extends WorkerEntrypoint {
  async verify(output) {
    out = output;
    try {
      const { default: found } = await import("code.js");
      if (typeof found !== "function") {
        await delivered();
        return outcome(false, false, "error", exportNeeded);
      }
      code = found;
      await delivered();
      return outcome(true, true);
    } catch (error) {
      await delivered();
      return outcome(false, false, "error", describe(error));
    }
  }

  // Calls the function \`verify\` found with the APIs as the call passes
  // them. Each API is a proxy whose methods go to core through
  // \`bridge\`, by the API's name: what the code may call is what the
  // API core serves for the run answers. Its outcome.
  async run(output, names, bridge) {
    out = output;
    const apis = create(null);
    for (let index = 0; index < names.length; index += 1) {
      const name = names[index];
      if (typeof name === "string") {
        const api = new ProxyOf(create(null), {
          get(target, method) {
            if (typeof method !== "string" || method === "then") {
              return undefined;
            }
            return async (...args) => {
              // A stream (an App call's request) crosses as its bytes, read
              // here no further than such a request may be: the bridge
              // takes no stream.
              const streamed = [];
              let unfinished = false;
              for (let at = 0; at < args.length; at += 1) {
                const arg = args[at];
                if (typeof arg === "object" && arg !== null && isPrototypeOf(streamPrototype, arg)) {
                  const read = await bytesOf(arg);
                  if (read.unfinished) {
                    unfinished = true;
                    args[at] = new BytesOf(0);
                  } else {
                    args[at] = read.bytes;
                  }
                  push(streamed, at);
                }
              }
              return await bridge.invoke(name, method, args, streamed, unfinished);
            };
          },
        });
        define(apis, name, { value: api, enumerable: true });
      }
    }
    return await runWith(this.ctx, apis, output);
  }

  // On-prem, one call in a sandbox session (sandbox-session.ts): verify,
  // then run. Both outcomes, as JSON.
  async session(output, names, bridge) {
    const verified = await this.verify(output);
    if (code === undefined) {
      return "[" + stringify(verified) + ",null]";
    }
    const ran = await this.run(output, names, bridge);
    return "[" + stringify(verified) + "," + stringify(ran) + "]";
  }
}

// Frozen before the code loads: it can't replace \`verify\` or \`run\`, even
// by importing this module.
freeze(Harness.prototype);
freeze(Harness);

export default Harness;
`;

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
 * What the isolate sends back, bounded here whatever the harness did: the
 * agent's code runs in the same isolate and can change anything there.
 */
const outcomeSchema = z
  .object({
    ok: z.boolean(),
    /** Whether the code's function was there to call (`verify` found it). */
    loaded: z.boolean(),
    logs: logsSchema,
    /** Whether the harness cut or replaced anything the run sent. */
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
 * The harness's entrypoint, as core calls it. What it says it returns is
 * checked, not trusted.
 */
interface Harness extends WorkerEntrypoint {
  verify: (output: (line: unknown) => void) => Promise<string>;
  run: (
    output: (line: unknown) => void,
    names: readonly string[],
    bridge: ApiBridge
  ) => Promise<string>;
}

/**
 * The message the runtime ends a run with when it used up its CPU time.
 * Matched only on a call that rejected, which the harness never makes
 * happen (it returns every outcome), and whole: the code can't make a
 * call reject, nor choose the message.
 */
const cpuExceeded = /^Worker exceeded CPU time limit\.?$/u;

/**
 * A message the runtime ends a run with when its code waits on nothing
 * that can ever settle (no timer, no call, no I/O): it would wait past its
 * wall-clock time, so it ends as if it had.
 */
const hung =
  "The Workers runtime canceled this request because it detected that your Worker's code had hung";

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
    return {
      status: "crashed",
      logs: [],
      error: "The sandbox that runs code isn't available right now.",
    };
  }
  const verdict = sandboxVerdictOf(error);
  if (verdict === undefined) {
    return undefined;
  }
  // Not the code's doing, nor an outage: its person runs as much code in the
  // sandbox as they may right now.
  if (verdict === "busy") {
    return {
      status: "crashed",
      logs: [],
      error:
        "The sandbox already runs as much of this person's code as it may. Try again shortly.",
    };
  }
  return {
    status: sandboxStatuses[verdict] ?? "crashed",
    logs: [],
    error: (error instanceof Error ? error.message : "").slice(0, room),
  };
};

/** Both of the harness's calls, as a run makes them. */
interface HarnessCalls {
  verify: () => Promise<unknown>;
  run: () => Promise<unknown>;
  /**
   * Settles once a run given up on (cancelled, past its time) has let go
   * of what it holds; on-prem, its sandbox process.
   */
  ended?: () => Promise<void>;
}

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

/** The one argument a stream may be passed as: an App call's request. */
const streamArguments: Readonly<Record<string, number>> = {
  "apps.call": 1,
};

/**
 * `args` with each argument `streamed` names, the bytes of a stream the
 * code passed (as the harness read it, no further than an App call's
 * request may be), a stream again: what the API takes. Only bytes become
 * one, and only where the API takes a stream (`streamArguments`); the
 * bridge itself takes no stream. A stream that didn't arrive in time
 * (`unfinished`) is one that fails as the API's own wait for it would
 * (`function.deadline_exceeded`), so the API refuses and records it.
 */
const asStreams = (
  call: string,
  args: unknown[],
  streamed: unknown,
  unfinished: boolean
): unknown[] => {
  const allowed = Object.hasOwn(streamArguments, call)
    ? streamArguments[call]
    : undefined;
  if (
    !Array.isArray(streamed) ||
    !streamed.every(
      (at: unknown): at is number =>
        typeof at === "number" &&
        at === allowed &&
        args[at] instanceof Uint8Array
    )
  ) {
    throw new TypeError("That isn't a call of one of this chat's APIs.");
  }
  return args.map((arg, at) => {
    if (!streamed.includes(at) || !(arg instanceof Uint8Array)) {
      return arg;
    }
    return unfinished
      ? new ReadableStream({
          start: (controller) => {
            controller.error(
              functionErrors.create("function.deadline_exceeded")
            );
          },
        })
      : new Blob([arg]).stream();
  });
};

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

  async invoke(
    api: unknown,
    method: unknown,
    args: unknown,
    streamed: unknown = [],
    unfinished: unknown = false
  ): Promise<unknown> {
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
    if (!ownMethod(target, method)) {
      throw new TypeError(`env.${String(api)} has no method ${method}.`);
    }
    const request = asStreams(
      `${String(api)}.${method}`,
      args,
      streamed,
      unfinished === true
    );
    const fn: unknown = Reflect.get(target, method);
    if (typeof fn !== "function") {
      throw new TypeError(`env.${String(api)} has no method ${method}.`);
    }
    const answer: unknown = await Reflect.apply(fn, target, request);
    return answer;
  }
}

/** The harness's answer to a session: its two outcomes, as text. */
const sessionAnswerSchema = z.tuple([z.string(), z.string().nullable()]);

/**
 * Both outcomes of a session's answer; none at all when it isn't the
 * harness's, as the code changed it.
 */
const answerOf = (
  answer: unknown
): readonly [string | undefined, string | null | undefined] => {
  let json: unknown;
  try {
    json = typeof answer === "string" ? JSON.parse(answer) : undefined;
  } catch {
    json = undefined;
  }
  const pair = sessionAnswerSchema.safeParse(json);
  return pair.success ? pair.data : ([undefined, undefined] as const);
};

/**
 * Both calls on one Loader isolate of core's own, each its own, so a run
 * the runtime stops is told apart from code that didn't load.
 */
const loaderCalls = (
  loader: WorkerLoader,
  code: string,
  apis: RunApis,
  stream: (line: unknown) => void
): HarnessCalls => {
  const worker = loader.load({
    ...sandbox,
    mainModule: "harness.js",
    modules: { "harness.js": harness, "code.js": code },
    limits: { cpuMs: codeLimits.cpuMs, subRequests: codeLimits.subRequests },
  });
  const entry = worker.getEntrypoint<Harness>();
  return {
    verify: async () => await entry.verify(stream),
    run: async () =>
      await entry.run(stream, Object.keys(apis), new ApiBridge(apis)),
  };
};

/** Both calls in one sandbox session, on-prem (sandbox-session.ts). */
const sessionCalls = (
  host: Fetcher,
  code: string,
  apis: RunApis,
  stream: (line: unknown) => void,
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
): HarnessCalls => {
  // Held only once the session is open.
  let letGoOfSession: (() => void) | undefined;
  const both = (async () => {
    const answer = await runInSession(
      host,
      {
        mainModule: "harness.js",
        modules: { "harness.js": harness, "code.js": code },
        entrypoint: "default",
        method: "session",
        args: [
          { capability: functionCapability(stream) },
          { value: Object.keys(apis) },
          { capability: capability(new ApiBridge(apis), ["invoke"]) },
        ],
        owner,
        cpuMs: codeLimits.cpuMs,
        wallMs: timeoutMs,
      },
      // A cancel or the run's wall-clock limit ends the session, and frees
      // its process at once. The App functions the run calls run in its
      // children (run-sessions.ts), named by its ID while it's open.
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
    ).finally(() => {
      letGoOfSession?.();
    });
    return answerOf(answer);
  })();
  return {
    verify: async () => {
      const [verified] = await both;
      return verified;
    },
    run: async () => {
      const [, ran] = await both;
      return ran;
    },
    ended: async () => {
      try {
        await both;
      } catch {
        // How it ended is the run's outcome, set already.
      }
    },
  };
};

/** Both calls where the run goes: its sandbox on-prem, else the loader. */
const harnessCalls = (
  where: {
    loader: WorkerLoader;
    sandbox: RunOptions["sandbox"];
    timeoutMs: number;
    signal: AbortSignal;
    owner: string;
    sessionKey?: string;
  },
  code: string,
  apis: RunApis,
  stream: (line: unknown) => void
): HarnessCalls => {
  const host = where.sandbox?.();
  return host === undefined
    ? loaderCalls(where.loader, code, apis, stream)
    : sessionCalls(host, code, apis, stream, where);
};

const ended = (status: CodeRunStatus, error: string): CodeRun => ({
  status,
  logs: [],
  error,
});

/**
 * The longest outcome string the harness can send for output within its
 * limits: every character of the logs and the result or error escaped as
 * JSON at its worst (six characters, as for \u0001 or a lone surrogate),
 * each log line's quotes and comma, and the field names and punctuation.
 * Past it, the string isn't the harness's; the decoded limits are checked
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

/** Waits for a run given up on to let go of what it holds. */
const letGo = async (
  calls: HarnessCalls | undefined,
  signal: AbortSignal
): Promise<void> => {
  if (signal.aborted) {
    await calls?.ended?.();
  }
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
   * runs in a Loader isolate of core's own (`sessionHost`, which refuses
   * where neither may run it: the run then ends as `crashed`). On-prem,
   * both of the harness's calls run in one session, its process killed
   * past the run's CPU time, which plain workerd's Loader doesn't bound.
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

/**
 * Runs `code`, an ES module whose default export is an async function of
 * `(self, env, ctx)`, in a fresh locked isolate whose only way out is
 * `apis`, its env, each reached through the run's bridge (`ApiBridge`). Never throws: every way a run can end is a {@link CodeRunStatus}.
 * The wall-clock limit is set before the isolate is asked to load the
 * code, and covers loading it, its module's own code and the call.
 */
export const runCode = async (
  loader: WorkerLoader,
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
  // The phase it is in, for a failure the runtime throws: a module that
  // doesn't compile fails as it loads, before `run` is ever called.
  let phase: "load" | "run" = "load";
  let calls: HarnessCalls | undefined;
  try {
    if (code.length > codeLimits.sourceChars) {
      return ended(
        "refused",
        `The module is ${code.length} characters long; a run takes at most ${codeLimits.sourceChars}.`
      );
    }
    calls = harnessCalls(
      {
        loader,
        sandbox: sandboxOf,
        timeoutMs,
        signal: limit.signal,
        owner: owner ?? "code-mode",
        ...(sessionKey === undefined ? {} : { sessionKey }),
      },
      code,
      apis,
      stream
    );
    const verified = parsed(
      await Promise.race([calls.verify(), whenAborted(limit.signal)])
    );
    // An outcome that isn't one the harness returns came from the code,
    // which may change anything in its isolate: it didn't load (verify)
    // or threw (run), never a status the host sets.
    if (verified === undefined) {
      return ended("load_failed", notAResult);
    }
    if (!verified.ok) {
      return {
        status: "load_failed",
        logs: verified.logs,
        cut: verified.cut,
        error: verified.error ?? exportNeeded,
      };
    }
    phase = "run";
    const ran = parsed(
      await Promise.race([calls.run(), whenAborted(limit.signal)])
    );
    if (ran === undefined) {
      return ended("threw", notAResult);
    }
    const { ok, loaded, ...output } = ran;
    if (ok) {
      return { status: "completed", ...output };
    }
    // Its function wasn't there to call (the isolate started over since
    // `verify`): it never ran.
    return { status: loaded ? "threw" : "load_failed", ...output };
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
    // A rejection is the runtime's, never the code's (the harness returns
    // every outcome): the module didn't compile (a syntax error, say) as
    // it loaded, or the runtime stopped it (CPU time, memory, a hang).
    // Its message is about the code, never core.
    const message = (
      error instanceof Error ? error.message : String(error)
    ).slice(0, room);
    if (cpuExceeded.test(message)) {
      return ended("cpu_exceeded", message);
    }
    if (message.startsWith(hung)) {
      return ended(
        "wall_expired",
        "The run waits for something that can never come, so it was stopped."
      );
    }
    return ended(phase === "load" ? "load_failed" : "crashed", message);
  } finally {
    over = true;
    limit.clear();
    // A run given up on is answered only once its session has asked the
    // supervisor to free its process: past the answer, the request that
    // would ask may itself be cancelled.
    await letGo(calls, limit.signal);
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
 * describe, such as a function, or `[redacted]`). `text` comes from
 * `redact`, which hands on no JSON nested past its bound
 * (`jsonMaxDepth`), so walking and writing it back fit the stack.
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
