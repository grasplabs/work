import { whenAborted } from "@grasp-os/shared/deadline";
import { rpcArgumentDepth } from "@grasp-os/shared/pages";
import { heldPool } from "@grasp-os/shared/rpc-accounting";
import { RpcSession, RpcTarget, WebSocketTransport } from "capnweb";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { sandboxCpuHeader } from "../src/sandbox/headers.ts";
import { SandboxUnavailableError } from "../src/sandbox/host-client.ts";
import {
  capability,
  runInSession,
  sandboxVerdictOf,
  sessionForwarder,
} from "../src/sandbox/session.ts";
import type { NestedRun, SessionArgument } from "../src/sandbox/session.ts";

// What reaches a capability through a sandbox session (on-prem) arrives
// over Cap'n Web from the sandbox host, where App code runs: the forwarder
// core hands the session holds every argument to the session's bounds
// before the capability's own code runs, and refuses once its call is over.

/** A value `levels` deep. */
const deep = (levels: number): unknown =>
  levels <= 1 ? 1 : [deep(levels - 1)];

/** A capability counting what reached it. */
const counted = () => {
  const reached: unknown[] = [];
  const target = {
    take: (value: unknown): number => reached.push(value),
  };
  return { reached, target };
};

/** The forwarder's `take`, as the session calls it. */
const takeOf = (forwarder: object) => {
  const take: unknown = Reflect.get(forwarder, "take");
  if (typeof take !== "function") {
    throw new TypeError("The forwarder has no take");
  }
  return async (value: unknown): Promise<unknown> =>
    await Promise.resolve(Reflect.apply(take, forwarder, [value]));
};

describe("a session's forwarder to a capability", () => {
  it("refuses an argument deeper than a session's message lets one be", async () => {
    const { reached, target } = counted();
    const take = takeOf(
      sessionForwarder(capability(target, ["take"]), () => true)
    );
    await expect(take(deep(3))).resolves.toBe(1);
    await expect(take(deep(rpcArgumentDepth + 5))).rejects.toMatchObject({
      code: "request.too_deep",
    });
    expect(reached).toHaveLength(1);
  });

  it("refuses an argument of no kind a call takes", async () => {
    const { reached, target } = counted();
    const take = takeOf(
      sessionForwarder(capability(target, ["take"]), () => true)
    );
    const odd = { x: 1 };
    Object.setPrototypeOf(odd, { polluted: true });
    await expect(take(odd)).rejects.toMatchObject({
      code: "request.unsupported_value",
    });
    expect(reached).toHaveLength(0);
  });

  it("refuses every call once its call is over", async () => {
    const { reached, target } = counted();
    let live = true;
    const take = takeOf(
      sessionForwarder(capability(target, ["take"]), () => live)
    );
    await expect(take(1)).resolves.toBe(1);
    live = false;
    await expect(take(2)).rejects.toThrow("is over");
    expect(reached).toStrictEqual([1]);
  });
});

describe("why the sandbox ended a call", () => {
  it("is never what an error says of itself, as one App code throws may", () => {
    const forged = Object.assign(new Error("forged"), {
      sandboxVerdict: "cpu",
    });
    expect(sandboxVerdictOf(forged)).toBeUndefined();
  });
});

/** A capability the isolate was given, as a test's host calls it. */
interface Kept {
  ping: (n: number) => unknown;
  dup: () => { ping: (n: number) => unknown };
}

/** A test's sandbox host's session: its `run` does what `answer` does. */
class SessionMain extends RpcTarget {
  readonly #answer: (stubs: Record<string, Kept>) => unknown;

  constructor(answer: (stubs: Record<string, Kept>) => unknown) {
    super();
    this.#answer = answer;
  }

  run(_call: unknown, stubs: Record<string, Kept>): unknown {
    return this.#answer(stubs);
  }
}

/**
 * A sandbox host in this isolate, over a real WebSocket and Cap'n Web: its
 * call answers at once, and keeps the capability it was given to call it
 * `afterMs` later, as a timer of the isolate's may (plain workerd cancels
 * those when the call returns, so only a host of the test's own shows it).
 */
const hostCallingLater = (afterMs: number): Fetcher => {
  const main = new SessionMain((stubs) => {
    const kept = stubs.c0?.dup();
    setTimeout(() => {
      void Promise.resolve(kept?.ping(7)).catch(() => {
        // Refused, as it should be.
      });
    }, afterMs);
    return "returned";
  });
  return {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (!request.url.endsWith("/session")) {
        return await Promise.resolve(new Response("{}", { status: 404 }));
      }
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      const _session = new RpcSession(new WebSocketTransport(server), main);
      return new Response(null, {
        status: 101,
        webSocket: client,
        headers: {
          [sandboxCpuHeader]: request.headers.get(sandboxCpuHeader) ?? "",
        },
      });
    },
    connect: () => {
      throw new Error("Not a socket host");
    },
  };
};

describe("a call in a session that stays open for what it nested", () => {
  it("refuses its capabilities once it answered", async () => {
    const reached: unknown[] = [];
    const probe = {
      ping: (value: unknown): unknown => reached.push(value),
    };
    const answer = await runInSession(
      hostCallingLater(100),
      {
        mainModule: "m.js",
        modules: { "m.js": "" },
        entrypoint: "E",
        method: "go",
        args: [{ capability: capability(probe, ["ping"]) }],
        owner: "app-test",
        cpuMs: 1000,
        wallMs: 5000,
      },
      {
        nesting: {
          open: () => {
            // Nothing is nested here.
          },
          answered: () => {
            // The answer is what the call returns.
          },
          drain: async () => {
            await scheduler.wait(500);
          },
          idle: () => false,
        },
      }
    );
    expect(answer).toBe("returned");
    expect(reached).toStrictEqual([]);
  });
});

/**
 * A sandbox host whose call answers at once, after `answer` ran with the
 * capabilities it was given, as a test's host keeps them: records how core
 * said each session ended (`end` or `cancel`).
 */
const hostTold = (
  answer: (stubs: Record<string, Kept>) => void = () => {
    // Nothing more than the answer.
  }
) => {
  const told: string[] = [];
  const main = new SessionMain((stubs) => {
    answer(stubs);
    return "returned";
  });
  const host: Fetcher = {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const [, how = ""] = new URL(request.url).pathname.split("/");
      if (how === "end" || how === "cancel") {
        told.push(how);
      }
      if (how !== "session") {
        return await Promise.resolve(new Response("{}", { status: 404 }));
      }
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      const _session = new RpcSession(new WebSocketTransport(server), main);
      return new Response(null, {
        status: 101,
        webSocket: client,
        headers: {
          [sandboxCpuHeader]: request.headers.get(sandboxCpuHeader) ?? "",
        },
      });
    },
    connect: () => {
      throw new Error("Not a socket host");
    },
  };
  return { host, told };
};

/** A release's call, `args` given, as core sends one to keep its process. */
const releaseCall = (args: SessionArgument[] = []) => ({
  mainModule: "m.js",
  modules: { "m.js": "" },
  entrypoint: "E",
  method: "go",
  args,
  owner: "app-test",
  cpuMs: 1000,
  wallMs: 5000,
  release: "a".repeat(64),
});

/** How `run` settled: its answer, or that it failed. */
const settledOf = async (run: Promise<unknown>): Promise<unknown> => {
  try {
    return await run;
  } catch {
    return "failed";
  }
};

describe("a release's call, whose process the supervisor keeps only on core's word", () => {
  it("is ended as over once it answered and all it nested answered", async () => {
    const { host, told } = hostTold();
    let nested: Promise<unknown> = Promise.resolve();
    const answer = await runInSession(host, releaseCall(), {
      nesting: {
        open: (run) => {
          nested = run({
            mainModule: "m.js",
            modules: { "m.js": "" },
            entrypoint: "E",
            method: "go",
            args: [],
          });
        },
        answered: () => {
          // The answer is what the call returns.
        },
        drain: async () => {
          await nested;
        },
        idle: () => true,
      },
    });

    expect({ answer, told }).toStrictEqual({
      answer: "returned",
      told: ["end"],
    });
  });

  it("is given up on, its process never kept, when a call nested in it failed after it answered", async () => {
    const { host, told } = hostTold();
    let run: NestedRun | undefined;
    let nested: Promise<unknown> = Promise.resolve();
    const answer = await runInSession(host, releaseCall(), {
      nesting: {
        open: (given) => {
          run = given;
        },
        answered: () => {
          // A call it left running, stopped at its deadline once it answered.
          nested = settledOf(
            run?.(
              {
                mainModule: "m.js",
                modules: { "m.js": "" },
                entrypoint: "E",
                method: "go",
                args: [],
              },
              AbortSignal.abort()
            ) ?? Promise.resolve()
          );
        },
        drain: async () => {
          await nested;
        },
        idle: () => true,
      },
    });

    expect({ answer, nested: await nested, told }).toStrictEqual({
      answer: "returned",
      nested: "failed",
      told: ["cancel"],
    });
  });

  it("is given up on, its process never kept, when a message the session refused came after it answered", async () => {
    const pool = heldPool(4 * 1024 * 1024);
    const probe = { ping: (): number => 1 };
    const { host, told } = hostTold((stubs) => {
      const kept = stubs.c0?.dup();
      setTimeout(() => {
        void Promise.resolve(kept?.ping(7)).catch(() => {
          // Refused, as it should be.
        });
      }, 50);
    });
    const outcome = await settledOf(
      runInSession(
        host,
        releaseCall([{ capability: capability(probe, ["ping"]) }]),
        {
          held: pool,
          nesting: {
            open: () => {
              // Nothing is nested here.
            },
            answered: () => {
              // The isolate's pool full from now: its next message refused.
              pool.held = pool.limit;
            },
            drain: async () => {
              await scheduler.wait(500);
            },
            idle: () => false,
          },
        }
      )
    );

    expect({ outcome, told }).toStrictEqual({
      outcome: "failed",
      told: ["cancel"],
    });
  });
});

/** How a test's supervisor speaks of a session whose call failed. */
type Said =
  /** Its process is ending; its verdict is kept `afterMs` after core first asks, or never. */
  | { state: "ending"; afterMs?: number }
  /** It still runs: the App's code threw. */
  | { state: "running" }
  /** It doesn't answer at all, until core gives up on the request. */
  | { state: "stalled" };

/**
 * A sandbox host whose isolate fails its call: the call's error reaches
 * core over a socket still open, and the supervisor answers for the
 * session as `said` says (it judges a crash only once its process has
 * exited). Counts how often core asked.
 */
const hostFailing = (said: Said) => {
  let firstAsked: number | undefined;
  let asked = 0;
  const main = new SessionMain(() => {
    throw new Error("internal error; the isolate's process is exiting");
  });
  const verdictAnswer = async (signal: AbortSignal): Promise<Response> => {
    asked += 1;
    if (said.state === "stalled") {
      return await whenAborted(signal);
    }
    firstAsked ??= Date.now();
    if (
      said.state === "ending" &&
      said.afterMs !== undefined &&
      Date.now() - firstAsked >= said.afterMs
    ) {
      return Response.json({
        verdict: "crashed",
        message: "The App's code crashed its sandbox.",
      });
    }
    return Response.json({ verdict: null, state: said.state });
  };
  const host: Fetcher = {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname.startsWith("/verdict/")) {
        return await verdictAnswer(request.signal);
      }
      if (pathname !== "/session") {
        return await Promise.resolve(new Response("{}", { status: 200 }));
      }
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      const _session = new RpcSession(new WebSocketTransport(server), main);
      return new Response(null, {
        status: 101,
        webSocket: client,
        headers: {
          [sandboxCpuHeader]: request.headers.get(sandboxCpuHeader) ?? "",
        },
      });
    },
    connect: () => {
      throw new Error("Not a socket host");
    },
  };
  return { host, asked: () => asked };
};

/** A call that fails on `host`: how it ended, and its verdict. */
const failedOn = async (host: Fetcher, signal?: AbortSignal) => {
  try {
    await runInSession(
      host,
      {
        mainModule: "m.js",
        modules: { "m.js": "" },
        entrypoint: "E",
        method: "go",
        args: [],
        owner: "app-test",
        cpuMs: 1000,
        wallMs: 5000,
      },
      { signal }
    );
  } catch (error) {
    return {
      message: error instanceof Error ? error.message : String(error),
      verdict: sandboxVerdictOf(error) ?? null,
    };
  }
  return { message: "answered", verdict: null };
};

describe("a call that fails while its session looks open", () => {
  it("is the sandbox's verdict when the supervisor, its process ending, keeps one a moment later", async () => {
    const { host } = hostFailing({ state: "ending", afterMs: 300 });

    await expect(failedOn(host)).resolves.toStrictEqual({
      message: "The App's code crashed its sandbox.",
      verdict: "crashed",
    });
  });

  it("is the App's own error when its process ends with no verdict kept", async () => {
    const { host, asked } = hostFailing({ state: "ending" });

    await expect(failedOn(host)).resolves.toStrictEqual({
      message: "internal error; the isolate's process is exiting",
      verdict: null,
    });
    // Asked again while it waits.
    expect(asked()).toBeGreaterThanOrEqual(2);
  });

  it("is the App's own error at once when the supervisor says its session still runs", async () => {
    const { host, asked } = hostFailing({ state: "running" });

    await expect(failedOn(host)).resolves.toStrictEqual({
      message: "internal error; the isolate's process is exiting",
      verdict: null,
    });
    // Asked once, with no wait for a verdict.
    expect(asked()).toBe(1);
  });

  it("is the App's own error by the wait's end when the supervisor doesn't answer", async () => {
    const { host } = hostFailing({ state: "stalled" });
    const started = Date.now();
    const failed = await failedOn(host);

    expect(failed).toStrictEqual({
      message: "internal error; the isolate's process is exiting",
      verdict: null,
    });
    // About the 1 s wait, every ask included: not a request's timeout each.
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("ends at once when its caller gives up while it waits for a verdict", async () => {
    const { host, asked } = hostFailing({ state: "stalled" });
    // The wait's own limit never comes: only the caller can end it.
    const limit = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(new AbortController().signal);
    onTestFinished(() => {
      limit.mockRestore();
    });
    const caller = new AbortController();
    const failing = failedOn(host, caller.signal);
    await vi.waitFor(() => {
      expect(asked()).toBe(1);
    });
    caller.abort(new Error("The caller gave up."));

    await expect(failing).resolves.toStrictEqual({
      message: "The caller gave up.",
      verdict: null,
    });
  });
});

/**
 * A sandbox host that takes the session and ends it once a `run` arrived,
 * keeping no verdict. Counts the runs it got.
 */
const hostEndingOnRun = () => {
  let runs = 0;
  const host: Fetcher = {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (!request.url.endsWith("/session")) {
        // No verdict kept, and every end taken.
        return await Promise.resolve(new Response("{}", { status: 404 }));
      }
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      server.addEventListener("message", () => {
        runs += 1;
        server.close(1011, "The process went away.");
      });
      return new Response(null, {
        status: 101,
        webSocket: client,
        headers: {
          [sandboxCpuHeader]: request.headers.get(sandboxCpuHeader) ?? "",
        },
      });
    },
    connect: () => {
      throw new Error("Not a socket host");
    },
  };
  return { host, runs: () => runs };
};

/**
 * How a call of `args` on `host` failed: whether the sandbox says it may
 * have started.
 */
const startedOn = async (host: Fetcher, args: SessionArgument[] = []) => {
  try {
    await runInSession(host, {
      mainModule: "m.js",
      modules: { "m.js": "" },
      entrypoint: "E",
      method: "go",
      args,
      owner: "app-test",
      cpuMs: 1000,
      wallMs: 5000,
    });
  } catch (error) {
    return {
      unavailable: error instanceof SandboxUnavailableError,
      started: error instanceof SandboxUnavailableError && error.started,
    };
  }
  return { unavailable: false, started: true };
};

describe("a call in a session its socket took", () => {
  it("is surely not started when its run never went out", async () => {
    const { host, runs } = hostEndingOnRun();

    // An argument no session carries: the run fails as it's sent.
    await expect(
      startedOn(host, [{ value: new Map([["unsendable", true]]) }])
    ).resolves.toStrictEqual({ unavailable: true, started: false });
    expect(runs()).toBe(0);
  });

  it("may have started once its run went out", async () => {
    const { host, runs } = hostEndingOnRun();

    await expect(startedOn(host)).resolves.toStrictEqual({
      unavailable: true,
      started: true,
    });
    expect(runs()).toBe(1);
  });
});
