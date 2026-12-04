import { quietLoader } from "@grasp-os/shared/quiet-loader";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  codeLimits,
  describeRun,
  runCode,
  utf8Bytes,
} from "../src/code-mode.ts";
import type { CodeRun } from "../src/code-mode.ts";

// Code Mode's runner through the real Loader: the isolate core keeps for
// it, its code from the tests' assets as core's build makes it
// (build-code-runner.ts), and an API of the test's own as the code's env,
// served as core serves its APIs (agent-scope.ts `RunApi`). What the code
// may do, and every way out of the interpreter it may try, from the
// threat model in code-mode.ts.

/** Where runs go, as a chat's turn hands them (chat-harness.ts). */
const place = { loader: quietLoader(env.LOADER), assets: env.ASSETS };

/** An API the code is given, its calls counted and its answers held at will. */
class Caps {
  calls = 0;
  /** Settles once the test lets a held call answer. */
  readonly #gate: Promise<unknown>;

  constructor(gate: Promise<unknown> = Promise.resolve()) {
    this.#gate = gate;
  }

  async double(value: number): Promise<number> {
    this.calls += 1;
    await Promise.resolve();
    return value * 2;
  }

  async held(): Promise<string> {
    this.calls += 1;
    await this.#gate;
    return "answered";
  }

  async fails(): Promise<never> {
    this.calls += 1;
    await Promise.resolve();
    throw new RangeError("The API refused it.");
  }
}

/** A run of `code` with `caps` as `env.caps`, and the lines it streamed. */
const run = async (
  code: string,
  caps: Caps = new Caps()
): Promise<CodeRun & { streamed: string[] }> => {
  const streamed: string[] = [];
  const ran = await runCode(
    place,
    code,
    { caps },
    {
      onOutput: (line) => {
        streamed.push(line);
      },
    }
  );
  return { ...ran, streamed };
};

/** What a completed run returned, as the value it was. */
const returned = (ran: CodeRun): unknown =>
  ran.result === undefined ? undefined : JSON.parse(ran.result);

describe("Code Mode's runner", () => {
  it("runs a module against its APIs as the prompt promises it: helpers, awaits at once and in turn, timers, top-level await, and logs streamed as written", async () => {
    const caps = new Caps();
    const ran = await run(
      `const twice = (env, n) => env.caps.double(n);
const ready = await Promise.resolve("ready");
export default async (self, env, ctx) => {
  console.log("start", { ready });
  const both = await Promise.all([twice(env, 1), twice(env, 2)]);
  const later = await new Promise((settle) => setTimeout(() => settle("later"), 5));
  const cleared = setTimeout(() => console.log("never"), 1);
  clearTimeout(cleared);
  let failed;
  try { await env.caps.fails(); } catch (error) { failed = error.name + ": " + error.message; }
  console.info("end");
  return { self, ctx: Object.keys(ctx), both, later, failed, date: new Date(0).toISOString(), hour: new Date(0).getHours() };
};`,
      caps
    );
    expect({ ...ran, result: returned(ran), calls: caps.calls }).toStrictEqual({
      status: "completed",
      logs: ['start {"ready":"ready"}', "end"],
      streamed: ['start {"ready":"ready"}', "end"],
      cut: false,
      result: {
        self: null,
        ctx: ["waitUntil"],
        both: [2, 4],
        later: "later",
        failed: "RangeError: The API refused it.",
        date: "1970-01-01T00:00:00.000Z",
        hour: 0,
      },
      calls: 3,
    });
  });

  it("tells a module that didn't load from one that threw, each with its error and where in the code", async () => {
    const [syntax, notAFunction, throwsAsItLoads, throws] = await Promise.all([
      run("export default async () => {"),
      run("export default 42;"),
      run(
        "console.log('loading'); throw new Error('broken module'); export default async () => 1;"
      ),
      run(
        "const fail = () => { throw new TypeError('nope'); };\nexport default async () => fail();"
      ),
    ]);
    expect({
      syntax: [syntax.status, syntax.error?.split("\n")[0]],
      notAFunction: [notAFunction.status, notAFunction.error],
      throwsAsItLoads: [
        throwsAsItLoads.status,
        throwsAsItLoads.logs,
        throwsAsItLoads.error?.split("\n")[0],
      ],
      throws: [throws.status, throws.error?.split("\n").slice(0, 2)],
    }).toStrictEqual({
      syntax: [
        "load_failed",
        "SyntaxError: unexpected token in expression: ''",
      ],
      notAFunction: [
        "load_failed",
        "The module's default export must be an async function: export default async (self, env, ctx) => { ... }",
      ],
      throwsAsItLoads: ["load_failed", ["loading"], "Error: broken module"],
      throws: ["threw", ["TypeError: nope", "    at fail (code.js:1:32)"]],
    });
  });

  it("reaches nothing but its APIs: no network, no modules, no bindings, no other API and no method every object has", async () => {
    const caps = new Caps();
    const ran = await run(
      `export default async (self, env) => {
  const tried = async (attempt) => { try { return await attempt(); } catch (error) { return String(error); } };
  return {
    fetch: await tried(() => fetch("https://example.com")),
    socket: await tried(() => new WebSocket("wss://example.com")),
    module: await tried(() => import("cloudflare:workers")),
    process: typeof process + typeof require + typeof caches + typeof scheduler + typeof globalThis.env,
    apis: Object.keys(env),
    otherApi: await tried(() => env.mail.send()),
    objectMethod: await tried(() => env.caps.hasOwnProperty("double")),
    constructor: await tried(() => env.caps.constructor("x")),
  };
};`,
      caps
    );
    expect({
      status: ran.status,
      result: returned(ran),
      calls: caps.calls,
    }).toStrictEqual({
      status: "completed",
      result: {
        fetch: "ReferenceError: fetch is not defined",
        socket: "ReferenceError: WebSocket is not defined",
        module: "ReferenceError: could not load module 'cloudflare:workers'",
        process: "undefinedundefinedundefinedundefinedundefined",
        apis: ["caps"],
        otherApi:
          "Error: This chat has no API named env.mail. It has: env.caps.",
        objectMethod:
          "TypeError: That isn't a call of one of this chat's APIs.",
        constructor: "TypeError: That isn't a call of one of this chat's APIs.",
      },
      calls: 0,
    });
  });

  it("leaves nothing of one run to another, one after the other or at the same time", async () => {
    const plant = `globalThis.secret = "first run's"; Object.prototype.leaked = "first run's"; Array.prototype.push = () => "replaced"; JSON.stringify = () => "replaced";`;
    const read = `export default async () => ({ secret: globalThis.secret ?? null, leaked: ({}).leaked ?? null, push: [].push(1), json: JSON.stringify([1]) });`;
    const clean = { secret: null, leaked: null, push: 1, json: "[1]" };
    // One after the other.
    const first = await run(`${plant}\nexport default async () => "planted";`);
    const after = await run(read);
    // At the same time: the first plants and waits on its API, held until
    // the second has run.
    const { promise: gate, resolve: open } = Promise.withResolvers<true>();
    const holding = run(
      `${plant}\nexport default async (self, env) => await env.caps.held();`,
      new Caps(gate)
    );
    const during = await run(read);
    open(true);
    const held = await holding;
    expect({
      first: first.status,
      after: returned(after),
      during: returned(during),
      held: returned(held),
    }).toStrictEqual({
      first: "completed",
      after: clean,
      during: clean,
      held: "answered",
    });
  });

  it("ends a run that floods memory as its own failure, which it may catch, and the next run is whole", async () => {
    const [flood, caught] = await Promise.all([
      run(
        "export default async () => { const kept = []; for (;;) kept.push('x'.repeat(1024 * 1024) + kept.length); };"
      ),
      run(
        "export default async () => { try { 'x'.repeat(2 ** 29); } catch (error) { return String(error); } };"
      ),
    ]);
    const next = await run("export default async () => 6 * 7;");
    expect({
      flood: [flood.status, flood.error?.split("\n")[0]],
      caught: returned(caught),
      next: returned(next),
    }).toStrictEqual({
      flood: ["threw", "InternalError: out of memory"],
      caught: "InternalError: out of memory",
      next: 42,
    });
  });

  it("ends a busy loop, of its code or of its promises, as CPU spent, and a recursion as an error the code can catch", async () => {
    const [loop, jobs, recursion] = await Promise.all([
      run("export default async () => { for (;;) {} };"),
      run("export default async () => { for (;;) await null; };"),
      run(
        "const deeper = (n) => deeper(n + 1) + 1;\nexport default async () => { try { return deeper(0); } catch (error) { return String(error); } };"
      ),
    ]);
    expect({
      loop: [loop.status, loop.error],
      jobs: [jobs.status, jobs.error],
      recursion: returned(recursion),
    }).toStrictEqual({
      loop: [
        "cpu_exceeded",
        "The run computed for longer than a run may, so it was stopped.",
      ],
      jobs: [
        "cpu_exceeded",
        "The run computed for longer than a run may, so it was stopped.",
      ],
      recursion: "RangeError: Maximum call stack size exceeded",
    });
  });

  it("ends at once a run that waits on nothing that can answer", async () => {
    const ran = await run(
      "export default async () => { await new Promise(() => {}); };"
    );
    expect([ran.status, ran.error]).toStrictEqual([
      "wall_expired",
      "The run waits for something that can never come, so it was stopped.",
    ]);
  });

  it("bounds what a run logs and the timers it keeps", async () => {
    const [lines, timers] = await Promise.all([
      run(
        "export default async () => { for (let i = 0; i < 5000; i++) console.log('é'.repeat(200)); return 'done'; };"
      ),
      run(
        "export default async () => { try { for (let i = 0; i < 1000; i++) setTimeout(() => {}, 1000); } catch (error) { return String(error); } };"
      ),
    ]);
    expect({
      status: lines.status,
      cut: lines.cut,
      withinLines: lines.logs.length <= codeLimits.logLines,
      // What the model reads of it.
      withinBytes: utf8Bytes(describeRun(lines)) <= codeLimits.outputBytes,
      streamedAsKept: lines.streamed.length === lines.logs.length,
      timers: returned(timers),
    }).toStrictEqual({
      status: "completed",
      cut: true,
      withinLines: true,
      withinBytes: true,
      streamedAsKept: true,
      timers: `RangeError: A run may have at most ${codeLimits.subRequests} timers waiting at once.`,
    });
  });
});
