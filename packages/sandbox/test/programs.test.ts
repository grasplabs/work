/**
 * Grasp's own platform programs on the on-prem sandbox, on plain workerd:
 * the supervisor (src/supervisor.ts) keeps a process that holds a
 * program loaded for that program's next call, one call at a time, never
 * for another program or for untrusted code, and replaces it after a stop,
 * after its most calls, past its memory once a call ended, or when idle.
 * A stand-in core (apps/core/test/workerd/programs-worker.ts) runs the
 * program as core runs its compiler, type checker and Ultracite.
 */
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import {
  serveStandIn,
  serveStandInProcess,
} from "../../../scripts/workerd/workerd-stand-in.ts";
import {
  cleanUp,
  tempDir,
} from "../../../scripts/workerd/workerd-test-server.ts";
import { nativeWorkerd } from "../src/host-files.ts";
import { startSandboxSupervisor } from "../src/supervisor.ts";
import type { SandboxSupervisor } from "../src/supervisor.ts";
import type { UsageProbe } from "../src/usage.ts";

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
  processes?: number;
  programMaxCalls?: number;
  programIdleMs?: number;
  programMaxRssBytes?: number;
  memoryPollMs?: number;
  usageProbe?: UsageProbe;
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
  const program = async (
    name: string,
    key?: string,
    method = "serve",
    { whose, signal }: { whose?: string; signal?: AbortSignal } = {}
  ) => {
    const url = new URL("program", core);
    url.searchParams.set("name", name);
    url.searchParams.set("method", method);
    if (whose !== undefined) {
      url.searchParams.set("whose", whose);
    }
    if (key !== undefined) {
      url.searchParams.set("key", key);
    }
    if (method === "spin") {
      url.searchParams.set("wallMs", "3000");
    }
    const response = await fetch(url, {
      method: "POST",
      ...(signal === undefined ? {} : { signal }),
    });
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
  `test-${name}-${crypto.randomUUID().slice(0, 8)}:release`;

/**
 * A `ps` that holds every read of a process after its first while the
 * returned `hold` file exists, and notes each read it was asked for in
 * `dir` (`read-<pid>-<read>`): a call's first read is its guard's, the next
 * the supervisor's once the call ended, which a test can hold.
 */
const heldPs = (): { probe: UsageProbe; dir: string; hold: string } => {
  const dir = tempDir();
  const hold = path.join(dir, "hold");
  const ps = path.join(dir, "ps");
  writeFileSync(
    ps,
    `#!/bin/sh
dir=${JSON.stringify(dir)}
pid="$4"
seen=0
for read in "$dir"/read-"$pid"-*; do [ -e "$read" ] && seen=$((seen + 1)); done
: > "$dir/read-$pid-$$"
if [ "$seen" -ge 1 ]; then
  while [ -e "$dir/hold" ]; do sleep 0.02; done
fi
exec ps "$@"
`,
    { mode: 0o755 }
  );
  writeFileSync(hold, "");
  return { probe: { procRoot: "/proc", ps, platform: "darwin" }, dir, hold };
};

/** How many processes the held `ps` in `dir` was asked to read `reads` times or more. */
const readAtLeast = (dir: string, reads: number): number => {
  const counts = new Map<string, number>();
  for (const name of readdirSync(dir)) {
    const pid = /^read-(?<pid>\d+)-/u.exec(name)?.groups?.pid;
    if (pid !== undefined && pid !== String(process.pid)) {
      counts.set(pid, (counts.get(pid) ?? 0) + 1);
    }
  }
  return [...counts.values()].filter((count) => count >= reads).length;
};

/** Whether `logged` holds an event `event` with every field of `fields`. */
const saw = (
  logged: readonly Record<string, unknown>[],
  event: string,
  fields: Record<string, unknown>
): boolean =>
  logged.some(
    (entry) =>
      entry.event === event &&
      Object.entries(fields).every(([name, value]) => entry[name] === value)
  );

describe("Grasp's own programs on the on-prem sandbox", () => {
  let on: Awaited<ReturnType<typeof stack>>;

  beforeAll(async () => {
    on = await stack({ processes: 4, programMaxCalls: 3 });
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

  it("replaces a program's process whose caller went away mid-call, as the call may still run on it", async () => {
    const key = keyOf("a");
    // Another core, killed while its call runs: its end of the session
    // drops, unended, as when core's host crashes or a deploy ends it.
    const lost = await serveStandInProcess(
      "programs-worker.ts",
      on.supervisor.socket
    );
    const url = new URL("program", lost.url);
    url.searchParams.set("name", "a");
    url.searchParams.set("key", key);
    url.searchParams.set("method", "slow");
    const started = on.logged.length;
    const call = fetch(url, { method: "POST" }).catch(() => "gone");
    // Its process taken: the pool starts its successor.
    await vi.waitFor(
      () => {
        expect(
          on.logged
            .slice(started)
            .some(({ event }) => event === "sandbox.process_started")
        ).toBeTruthy();
      },
      { timeout: 10_000 }
    );
    await lost.kill();
    await call;
    await vi.waitFor(
      () => {
        expect(on.supervisor.stats().inFlight).toBe(0);
      },
      { timeout: 10_000 }
    );

    const next = await on.served("a", key);

    expect(next.served).toBe(1);
  }, 60_000);

  it("keeps one process of a program whose two calls ran at once, the other's going, even with their last checks at once", async () => {
    // Each call's process read once by its guard as it starts (no poll
    // after), then held at the read once its call ended, until both are.
    const { probe, dir, hold } = heldPs();
    const own = await stack({
      processes: 4,
      memoryPollMs: 60_000,
      usageProbe: probe,
    });
    try {
      const key = keyOf("a");
      const calls = Promise.all([
        own.program("a", key, "slow", { whose: "one" }),
        own.program("a", key, "slow", { whose: "two" }),
      ]);
      await vi.waitFor(
        () => {
          expect(readAtLeast(dir, 2)).toBe(2);
        },
        { timeout: 30_000 }
      );
      rmSync(hold);
      await calls;

      // The other let go once the first was kept: logged as held.
      await vi.waitFor(
        () => {
          expect(
            saw(own.logged, "sandbox.program_replaced", {
              program: key,
              why: "held",
            })
          ).toBeTruthy();
        },
        { timeout: 10_000 }
      );

      const next = await own.served("a", key);

      expect(next.served).toBe(2);
    } finally {
      await own.supervisor.stop();
    }
  }, 60_000);

  it("loads a program afresh once its kept process died while idle", async () => {
    const key = keyOf("a");
    await on.served("a", key);
    await vi.waitFor(
      () => {
        expect(
          saw(on.logged, "sandbox.program_kept", { program: key })
        ).toBeTruthy();
      },
      { timeout: 10_000 }
    );
    const kept = on.logged.find(
      (entry) => entry.event === "sandbox.program_kept" && entry.program === key
    );
    const pid = Number(kept?.pid);
    process.kill(-pid, "SIGKILL");
    await vi.waitFor(
      () => {
        expect(saw(on.logged, "sandbox.process_exited", { pid })).toBeTruthy();
      },
      { timeout: 10_000 }
    );

    const after = await on.served("a", key);

    expect(after.served).toBe(1);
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

describe("the pool's places, kept processes holding some", () => {
  let on: Awaited<ReturnType<typeof stack>>;

  beforeAll(async () => {
    // Two places: two kept processes fill them.
    on = await stack({ processes: 2 });
  }, 120_000);

  afterAll(async () => {
    await on.supervisor.stop();
    cleanUp();
  });

  /** Keeps a process for `key`, as its call ends. */
  const keepOne = async (key: string): Promise<void> => {
    await on.served("a", key);
    await vi.waitFor(
      () => {
        expect(
          saw(on.logged, "sandbox.program_kept", { program: key })
        ).toBeTruthy();
      },
      { timeout: 10_000 }
    );
  };

  /** Keeps a process for `first`, then one for `second`. */
  const keepFor = async (first: string, second: string): Promise<void> => {
    await keepOne(first);
    await keepOne(second);
  };

  it("starts App code at once with every place held by an idle kept process, which gives its place up", async () => {
    const first = keyOf("a");
    const second = keyOf("b");
    await keepFor(first, second);

    const app = await on.app();

    expect({
      app: app.status,
      gaveUp: saw(on.logged, "sandbox.program_replaced", {
        program: first,
        why: "place",
      }),
    }).toStrictEqual({ app: "ok", gaveUp: true });
  }, 60_000);

  it("never gives up a kept process while it serves its program's call", async () => {
    const serving = keyOf("a");
    const idle = keyOf("b");
    await keepFor(serving, idle);

    const calling = on.served("a", serving, "slow");
    // On its kept process, before the App's code asks for a place.
    await vi.waitFor(
      () => {
        expect(
          saw(on.logged, "sandbox.program_reused", { program: serving })
        ).toBeTruthy();
      },
      { timeout: 10_000 }
    );
    const app = await on.app();
    const call = await calling;

    expect({
      app: app.status,
      served: call.served,
      idleGaveUp: saw(on.logged, "sandbox.program_replaced", {
        program: idle,
        why: "place",
      }),
    }).toStrictEqual({ app: "ok", served: 2, idleGaveUp: true });
  }, 60_000);
});
