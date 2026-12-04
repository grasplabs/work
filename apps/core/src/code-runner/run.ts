import { EvalFlags, JSException, QuickJS } from "quickjs-wasi";
import type { JSValueHandle } from "quickjs-wasi";

import { preludeSource } from "./prelude.ts";
import quickjsWasm from "./quickjs.wasm";

// Code Mode's runner (core's code-mode.ts): the model's module runs in a
// JavaScript interpreter, QuickJS compiled to WebAssembly (`quickjs-wasi`,
// the engine pi's own code mode runs on), a fresh instance with memory of
// its own for every run, inside an isolate of core's that keeps nothing of
// a run once it ends: one run, as the runner (runner.ts) starts each. Core
// runs the runner in one kept Loader isolate on Cloudflare and in a
// session on the sandbox host on-prem, and hands it each run's code as an
// argument.
//
// What runs in the interpreter reaches nothing of this isolate's: the
// interpreter has no imports but the WASI clock and randomness and one
// host-call entry point, and the prelude (prelude.ts) holds the only
// function that reaches this file, in its closure. So the model's code
// has no network, no env, no bindings and no `fetch`: only `console`,
// `setTimeout` and the run's `env`, each call of which goes to core
// through `bridge` by its API's and method's names, its arguments and
// answer as JSON. What it logs, returns or throws comes back as text,
// bounded here.
//
// Bounds, each a run's own:
// - Memory: the interpreter's heap is capped (`memoryBytes`); past it an
//   allocation fails in the code as `InternalError: out of memory`. The
//   instance is dropped once the run ends.
// - Computation: QuickJS polls an interrupt handler as it runs, and this
//   counts the polls (`interruptPolls`), not time: a clock doesn't advance
//   while a Worker computes. Past them the run ends, uncatchably. Promise
//   jobs run one at a time, polled every `jobsPerPoll`, so `while (true)
//   await null` is bounded too. A built-in that never polls (a string
//   search over a long text) is bounded by the isolate's CPU limit, or the
//   sandbox's on-prem, which ends the call.
// - Waiting: the code goes on only when the host answers one of its calls
//   or timers. A run that waits with none owed waits for good: it ends at
//   once. Its timers are as many as its calls may be, none longer than its
//   wall-clock time.
// - Output: lines, characters and what was cut, counted here.
//
// The model's code is a complete ES module whose default export is an
// async function of `(self, env, ctx)`: `self` is null, `env` holds its
// APIs, and `ctx` holds nothing it needs.

/** What core hands a run besides its code: its bounds. */
export interface RunLimits {
  /** Most characters of each line, of the result and of the error. */
  readonly room: number;
  /** Most lines it may log. */
  readonly logLines: number;
  /** The interpreter's heap, in bytes. */
  readonly memoryBytes: number;
  /** Interrupt polls the run may take. */
  readonly interruptPolls: number;
  /** Most timers it may have waiting at once. */
  readonly timers: number;
  /** The longest a timer waits: the run's wall-clock time. */
  readonly timerMs: number;
}

/** The one capability a run reaches its APIs through (code-mode.ts `ApiBridge`). */
export interface Bridge {
  invoke: (api: string, method: string, args: unknown[]) => Promise<unknown>;
}

/** How a run ended, as the runner saw it. */
type Ended =
  | "returned"
  | "threw"
  | "load"
  | "stalled"
  | "interrupted"
  | "crashed";

/** What the code must export, as the model is told when it doesn't. */
const exportNeeded =
  "The module's default export must be an async function: export default async (self, env, ctx) => { ... }";

/**
 * QuickJS's stack guard, as pi's code mode sets it for an interpreter on
 * the caller's thread: deep recursion throws a catchable RangeError well
 * before the isolate's own stack runs out.
 */
const maxStackSize = 256 * 1024;

/** Promise jobs run between two interrupt polls (pi's code mode's figure). */
const jobsPerPoll = 50;

/**
 * QuickJS writes engine diagnostics to its stdout and stderr, which the
 * default shim forwards to the isolate's console: discarded here, every
 * byte reported as written so nothing retries.
 */
const discardOutput = (memory: WebAssembly.Memory) => ({
  fd_write: (
    _fd: number,
    iovsPtr: number,
    iovsLen: number,
    nwrittenPtr: number
  ): number => {
    const view = new DataView(memory.buffer);
    let written = 0;
    for (let index = 0; index < iovsLen; index += 1) {
      written += view.getUint32(iovsPtr + index * 8 + 4, true);
    }
    view.setUint32(nwrittenPtr, written, true);
    return 0;
  },
});

/** A rejection's message and name, as the code's error is made of them. */
const errorOf = (error: unknown): { message: string; name: string } =>
  error instanceof Error
    ? { message: error.message, name: error.name }
    : { message: String(error), name: "Error" };

/**
 * What else of an API's error the code reads, as JSON: its stable `code`
 * and its `details`, the own properties a coded error carries across RPC
 * (@grasp-os/shared/errors), as they crossed to the code before.
 */
const extrasOf = (error: unknown): string | undefined => {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const code: unknown = Reflect.get(error, "code");
  const details: unknown = Reflect.get(error, "details");
  try {
    return JSON.stringify({
      ...(typeof code === "string" ? { code } : {}),
      ...(details === undefined ? {} : { details }),
    });
  } catch {
    return typeof code === "string" ? JSON.stringify({ code }) : undefined;
  }
};

/** A handle's text, when it is a string; never runs the code's own `toString`. */
const textOf = (handle: JSValueHandle | undefined): string | undefined =>
  handle?.isString === true ? handle.toString() : undefined;

/** How a module that didn't compile reads: `Name: message` and its stack. */
const compileError = (error: JSException): string => {
  const head =
    error.message === "" ? error.name : `${error.name}: ${error.message}`;
  const stack = error.stack?.trimEnd();
  return stack === undefined || stack === "" ? head : `${head}\n${stack}`;
};

/** One run in its own interpreter, start to end. */
export class Run {
  readonly #limits: RunLimits;
  readonly #bridge: Bridge;
  readonly #output: (line: string) => unknown;
  readonly #logs: string[] = [];
  #left: number;
  #cut = false;
  /** Each line goes to core as it is written, in order, all before the outcome. */
  #sent: Promise<unknown> = Promise.resolve();
  #loaded = false;
  #ended: Ended | undefined;
  #text: string | undefined;
  #polls = 0;
  #exhausted = false;
  /** Calls and timers the host owes the code an answer for. */
  #owed = 0;
  /** Settles each time one is answered, for the run to go on. */
  #answered = Promise.withResolvers<true>();
  /** The timers waiting, by their number. */
  readonly #timers = new Map<number, ReturnType<typeof setTimeout>>();
  #vm: QuickJS | undefined;
  #prelude: JSValueHandle | undefined;

  constructor(
    limits: RunLimits,
    bridge: Bridge,
    output: (line: string) => unknown
  ) {
    this.#limits = limits;
    this.#bridge = bridge;
    this.#output = output;
    this.#left = limits.room;
  }

  /** Runs `code` with `names` as its APIs: its outcome as JSON text (code-mode.ts `outcomeSchema`). */
  async outcome(code: string, names: readonly string[]): Promise<string> {
    try {
      const vm = await QuickJS.create({
        wasm: quickjsWasm,
        memoryLimit: this.#limits.memoryBytes,
        maxStackSize,
        // UTC, as a Worker runs.
        timezoneOffset: 0,
        wasi: discardOutput,
        interruptHandler: () => this.#interrupted(),
      });
      this.#vm = vm;
      this.#start(vm, code, names);
      while (!this.#over()) {
        if (this.#owed === 0) {
          this.#end("stalled");
          break;
        }
        // oxlint-disable-next-line no-await-in-loop -- one answer at a time
        await this.#answered.promise;
        this.#answered = Promise.withResolvers<true>();
      }
    } catch (error) {
      this.#end(
        this.#exhausted ? "interrupted" : "crashed",
        errorOf(error).message
      );
    } finally {
      this.#close();
    }
    try {
      await this.#sent;
    } catch {
      // A line core didn't take is still in the outcome's logs.
    }
    const ended = this.#exhausted ? "interrupted" : this.#ended;
    const text = this.#exhausted ? undefined : this.#text;
    const field = ended === "returned" ? "result" : "error";
    return JSON.stringify({
      ended,
      loaded: this.#loaded,
      logs: this.#logs,
      cut: this.#cut,
      ...(text === undefined
        ? {}
        : { [field]: text.slice(0, this.#limits.room) }),
    });
  }

  /** Whether the run has ended, however it did. */
  #over(): boolean {
    return this.#ended !== undefined;
  }

  /** The interrupt handler: past its polls, or once over, the run stops. */
  #interrupted(): boolean {
    if (this.#exhausted || this.#over()) {
      return true;
    }
    this.#polls += 1;
    if (this.#polls <= this.#limits.interruptPolls) {
      return false;
    }
    this.#exhausted = true;
    return true;
  }

  #end(how: Ended, said?: string): void {
    if (this.#ended === undefined) {
      this.#ended = how;
      this.#text = said;
    }
  }

  /** The prelude, the model's module, and what that queued. */
  #start(vm: QuickJS, code: string, names: readonly string[]): void {
    const host = vm.newFunction("host", (kind, ...args) =>
      this.#hostCall(vm, textOf(kind), args)
    );
    this.#prelude = vm.withScope((scope) =>
      scope.escape(
        vm.callFunction(
          vm.evalCode(preludeSource, "prelude.js"),
          vm.undefined,
          host,
          vm.newNumber(this.#limits.room),
          vm.newString(exportNeeded),
          vm.hostToHandle([...names]),
          vm.newNumber(this.#limits.timers)
        )
      )
    );
    host.dispose();
    let module: JSValueHandle;
    try {
      module = vm.evalCode(code, "code.js", EvalFlags.TYPE_MODULE);
    } catch (error) {
      if (!(error instanceof JSException) || this.#exhausted) {
        throw error;
      }
      this.#end("load", compileError(error));
      return;
    }
    this.#resume("start", () => [module]);
    module.dispose();
  }

  /**
   * Calls the prelude's `method` with `args` and runs what it queued: how
   * the host hands the code an answer.
   */
  #resume(method: string, args: () => JSValueHandle[]): void {
    const vm = this.#vm;
    const prelude = this.#prelude;
    if (this.#over() || vm === undefined || prelude === undefined) {
      return;
    }
    try {
      vm.withScope(() => {
        vm.callFunction(prelude.getProp(method), vm.undefined, ...args());
      });
      this.#drain(vm);
    } catch (error) {
      this.#end(
        this.#exhausted ? "interrupted" : "crashed",
        errorOf(error).message
      );
    }
  }

  /**
   * Runs the promise jobs queued, one at a time through the engine's own
   * exports, as pi's code mode runs them (quickjs-wasi is pinned exactly):
   * `executePendingJobs()` runs the queue to its end without a poll.
   */
  #drain(vm: QuickJS): void {
    const jobs = vm._getExports();
    let ran = 0;
    while (!this.#over() && jobs.qjs_is_job_pending() !== 0) {
      // A job fails only for what the code can't catch: an interrupt.
      if (jobs.qjs_execute_pending_job() < 0) {
        throw new Error("A promise job failed");
      }
      ran += 1;
      if (ran % jobsPerPoll === 0 && this.#interrupted()) {
        throw new Error("Interrupted");
      }
    }
  }

  /** What the prelude asks of the host, by `kind`: only ever primitives. */
  #hostCall(
    vm: QuickJS,
    kind: string | undefined,
    [first, second, third, fourth]: JSValueHandle[]
  ): JSValueHandle {
    switch (kind ?? "") {
      case "out": {
        const line = textOf(first);
        if (line !== undefined) {
          this.#write(line);
        }
        return vm.undefined;
      }
      case "call": {
        this.#callOf(vm, [first, second, third, fourth]);
        return vm.undefined;
      }
      case "timer": {
        return this.#timer(first?.toNumber(), second?.toNumber())
          ? vm.true
          : vm.false;
      }
      case "cancel": {
        this.#cancel(first?.toNumber());
        return vm.undefined;
      }
      case "loaded": {
        this.#loaded = true;
        return vm.undefined;
      }
      case "cut": {
        this.#cut = true;
        return vm.undefined;
      }
      case "done": {
        const how = textOf(first);
        if (how === "returned" || how === "threw" || how === "load") {
          this.#end(how, textOf(second));
        }
        return vm.undefined;
      }
      default: {
        return vm.undefined;
      }
    }
  }

  /** A call the prelude asks for, its number, API, method and arguments' JSON. */
  #callOf(
    vm: QuickJS,
    [id, api, method, json]: (JSValueHandle | undefined)[]
  ): void {
    const named = textOf(api);
    const called = textOf(method);
    const args = textOf(json);
    if (
      id !== undefined &&
      named !== undefined &&
      called !== undefined &&
      args !== undefined
    ) {
      void this.#call(vm, id.toNumber(), named, called, args);
    }
  }

  #write(line: string): void {
    if (this.#left <= 0 || this.#logs.length >= this.#limits.logLines) {
      this.#cut = true;
      return;
    }
    let kept = line;
    if (kept.length > this.#left) {
      this.#cut = true;
      kept = kept.slice(0, this.#left);
    }
    this.#left -= kept.length + 1;
    this.#logs.push(kept);
    const sent = this.#sent;
    this.#sent = (async () => {
      try {
        await sent;
      } catch {
        // Each line on its own.
      }
      await this.#output(kept);
    })();
  }

  /** Call `id` of the code's: `method` of API `api`, through the bridge. */
  async #call(
    vm: QuickJS,
    id: number,
    api: string,
    method: string,
    json: string
  ): Promise<void> {
    this.#owed += 1;
    let ok = true;
    let payload: string | undefined;
    let name = "";
    let extras: string | undefined;
    try {
      const parsed: unknown = JSON.parse(json);
      const answer = await this.#bridge.invoke(
        api,
        method,
        Array.isArray(parsed) ? parsed : []
      );
      payload = answer === undefined ? undefined : JSON.stringify(answer);
    } catch (error) {
      ok = false;
      ({ message: payload, name } = errorOf(error));
      extras = extrasOf(error);
    }
    this.#owed -= 1;
    this.#resume("settle", () => [
      vm.newNumber(id),
      ok ? vm.true : vm.false,
      payload === undefined ? vm.undefined : vm.newString(payload),
      vm.newString(name),
      extras === undefined ? vm.undefined : vm.newString(extras),
    ]);
    this.#answered.resolve(true);
  }

  /** Timer `id` of `delay` ms: refused past the run's timers. */
  #timer(id: number | undefined, delay: number | undefined): boolean {
    if (id === undefined || this.#timers.size >= this.#limits.timers) {
      return false;
    }
    const wait = Math.min(
      Math.max(delay !== undefined && Number.isFinite(delay) ? delay : 0, 0),
      this.#limits.timerMs
    );
    this.#owed += 1;
    this.#timers.set(
      id,
      setTimeout(() => {
        this.#timers.delete(id);
        this.#owed -= 1;
        const vm = this.#vm;
        if (vm !== undefined) {
          this.#resume("fire", () => [vm.newNumber(id)]);
        }
        this.#answered.resolve(true);
      }, wait)
    );
    return true;
  }

  #cancel(id: number | undefined): void {
    const timer = id === undefined ? undefined : this.#timers.get(id);
    if (id !== undefined && timer !== undefined) {
      clearTimeout(timer);
      this.#timers.delete(id);
      this.#owed -= 1;
      this.#answered.resolve(true);
    }
  }

  /** Lets go of the interpreter and everything the run started. */
  #close(): void {
    for (const timer of this.#timers.values()) {
      clearTimeout(timer);
    }
    this.#timers.clear();
    this.#prelude?.dispose();
    this.#vm?.dispose();
    this.#prelude = undefined;
    this.#vm = undefined;
  }
}
