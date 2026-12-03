/**
 * Grasp's own platform programs on the on-prem sandbox, on plain workerd:
 * the supervisor (workerd-sandbox.ts) keeps a process that holds a
 * program loaded for that program's next call, one call at a time, never
 * for another program or for untrusted code, and replaces it after a stop,
 * after its most calls, past its memory once a call ended, or when idle.
 * A stand-in core (apps/core/test/workerd/programs-worker.ts) runs the
 * program as core runs its compiler, type checker and Ultracite.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { nativeWorkerd, startSandboxSupervisor } from "./workerd-sandbox.ts";
import type { SandboxSupervisor } from "./workerd-sandbox.ts";
import { serveStandIn } from "./workerd-stand-in.ts";
import { cleanUp } from "./workerd-test-server.ts";

const servedSchema = z.object({
  status: z.literal("ok"),
  value: z.object({
    program: z.string(),
    served: z.number(),
    poisoned: z.boolean(),
  }),
});

const outcomeSchema = z.object({
  status: z.string(),
  value: z.unknown().optional(),
  verdict: z.string().optional(),
  message: z.string().optional(),
});

/** A supervisor and a stand-in core on it, with what the supervisor logged. */
const stack = async (options: {
  programMaxCalls?: number;
  programIdleMs?: number;
  programMaxRssBytes?: number;
}) => {
  const logged: Record<string, unknown>[] = [];
  const supervisor: SandboxSupervisor = await startSandboxSupervisor({
    workerd: nativeWorkerd,
    processes: 2,
    ...options,
    log: (event) => {
      logged.push(event);
    },
  });
  const core = await serveStandIn("programs-worker.ts", supervisor.socket);
  /** A call of program `name` kept under `key`: `method` (`serve` by default). */
  const program = async (name: string, key?: string, method = "serve") => {
    const url = new URL("program", core);
    url.searchParams.set("name", name);
    url.searchParams.set("method", method);
    if (key !== undefined) {
      url.searchParams.set("key", key);
    }
    if (method === "spin") {
      url.searchParams.set("wallMs", "3000");
    }
    const response = await fetch(url, { method: "POST" });
    return outcomeSchema.parse(await response.json());
  };
  const served = async (name: string, key: string, method = "serve") =>
    servedSchema.parse(await program(name, key, method)).value;
  /** How many calls the isolate answering program `name` under `key` served. */
  const count = async (name: string, key?: string): Promise<number> => {
    const outcome = await program(name, key);
    return servedSchema.parse(outcome).value.served;
  };
  const app = async (key?: string) => {
    const url = new URL("app", core);
    if (key !== undefined) {
      url.searchParams.set("key", key);
    }
    const response = await fetch(url, { method: "POST" });
    return outcomeSchema.parse(await response.json());
  };
  return { supervisor, logged, program, served, count, app };
};

/** A program's key of this test's own, so no two tests share a process. */
const keyOf = (name: string): string =>
  `test-program:${name}:${crypto.randomUUID().slice(0, 8)}`;

describe("Grasp's own programs on the on-prem sandbox", () => {
  let on: Awaited<ReturnType<typeof stack>>;

  beforeAll(async () => {
    on = await stack({ programMaxCalls: 3 });
  }, 120_000);

  afterAll(async () => {
    await on.supervisor.stop();
    cleanUp();
  });

  it("serves a program's next call on the process that kept it loaded", async () => {
    const key = keyOf("a");

    const first = await on.served("a", key);
    const second = await on.served("a", key);

    expect([first.served, second.served]).toStrictEqual([1, 2]);
  }, 60_000);

  it("never runs another program, or App code, on a program's process", async () => {
    const a = keyOf("a");
    const b = keyOf("b");
    await on.served("a", a, "poison");

    const other = await on.served("b", b);
    const app = await on.app();
    const again = await on.served("a", a);

    expect({ other, app: app.value, again }).toStrictEqual({
      other: { program: "b", served: 1, poisoned: false },
      app: { poisoned: false },
      // Its own process still, kept through the other program's call and
      // the App's: what its earlier call left is its own, as in a warm
      // isolate of its own on Cloudflare.
      again: { program: "a", served: 2, poisoned: true },
    });
  }, 60_000);

  it("replaces a program's process once a call of it is stopped, and what it left goes with it", async () => {
    const key = keyOf("a");
    await on.served("a", key, "poison");

    const stopped = await on.program("a", key, "spin");
    const after = await on.served("a", key);

    expect({ stopped: stopped.status, after }).toStrictEqual({
      stopped: "error",
      after: { program: "a", served: 1, poisoned: false },
    });
  }, 60_000);

  it("replaces a program's process after as many calls as one may serve", async () => {
    const key = keyOf("a");
    const calls = [];
    for (let call = 0; call < 4; call += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      calls.push(await on.count("a", key));
    }

    expect(calls).toStrictEqual([1, 2, 3, 1]);
  }, 60_000);

  it("refuses a program's key from a session that isn't a platform owner's", async () => {
    const refused = await on.app(keyOf("a"));

    expect(refused).toMatchObject({ status: "error" });
    expect(refused.message).toContain("400");
  }, 60_000);

  it("loads a program afresh on every call that names no key, as untrusted code runs", async () => {
    const calls = [await on.count("a"), await on.count("a")];

    expect(calls).toStrictEqual([1, 1]);
  }, 60_000);
});

describe("a program's process past its memory, or idle", () => {
  afterAll(() => {
    cleanUp();
  });

  it("is replaced once a call ended with it holding more than it may keep", async () => {
    const on = await stack({ programMaxRssBytes: 1 });
    try {
      const key = keyOf("a");
      const calls = [await on.count("a", key), await on.count("a", key)];

      expect(calls).toStrictEqual([1, 1]);
    } finally {
      await on.supervisor.stop();
    }
  }, 120_000);

  it("is let go once idle for longer than a program's process waits", async () => {
    const on = await stack({ programIdleMs: 50 });
    try {
      const key = keyOf("a");
      await on.served("a", key);
      await vi.waitFor(
        () => {
          expect(
            on.logged.some(
              (event) =>
                event.event === "sandbox.program_replaced" &&
                event.program === key &&
                event.why === "idle"
            )
          ).toBeTruthy();
        },
        { timeout: 10_000 }
      );

      const after = await on.served("a", key);

      expect(after.served).toBe(1);
    } finally {
      await on.supervisor.stop();
    }
  }, 120_000);
});
