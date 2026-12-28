/**
 * An App release's functions on the on-prem sandbox, on plain workerd: the
 * supervisor (src/supervisor.ts) keeps a process that holds an owner's
 * release loaded for that release's next call, as Cloudflare keeps its
 * isolate warm, never for another App, another release, a program or a
 * child session; and lets it go once a call on it crashed, was stopped
 * or failed, after its most calls, once idle, or for another call's place,
 * leaving no process behind. A stand-in core
 * (apps/core/test/workerd/releases-worker.ts) makes each call as core's
 * release runner does on-prem.
 *
 * The ways it could fail, each tested below: one App's or release's call
 * finds another's module state; a process a call broke serves the next;
 * kept processes outgrow the pool, or outlive the supervisor.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { serveStandIn } from "../../../scripts/workerd/workerd-stand-in.ts";
import { cleanUp } from "../../../scripts/workerd/workerd-test-server.ts";
import { nativeWorkerd } from "../src/host-files.ts";
import type { SandboxSupervisorOptions } from "../src/settings.ts";
import { startSandboxSupervisor } from "../src/supervisor.ts";
import type { SandboxSupervisor } from "../src/supervisor.ts";

const servedSchema = z.object({
  status: z.literal("ok"),
  value: z.object({ served: z.number(), poisoned: z.boolean() }),
});

const outcomeSchema = z.object({
  status: z.string(),
  value: z.unknown().optional(),
  message: z.string().optional(),
});

/** A supervisor and a stand-in core on it, with what the supervisor logged. */
const stack = async (
  options: Omit<SandboxSupervisorOptions, "workerd" | "log">
) => {
  const logged: Record<string, unknown>[] = [];
  const supervisor: SandboxSupervisor = await startSandboxSupervisor({
    workerd: nativeWorkerd,
    processes: 2,
    ...options,
    log: (event) => {
      logged.push(event);
    },
  });
  const core = await serveStandIn("releases-worker.ts", supervisor.socket);
  /** A call of `owner`'s release `key` (none: no release named): `method`, `serve` by default. */
  const call = async (
    owner: string,
    key?: string,
    method = "serve",
    bounds: { cpuMs?: number; wallMs?: number } = {}
  ) => {
    const url = new URL("release", core);
    url.searchParams.set("owner", owner);
    url.searchParams.set("method", method);
    if (key !== undefined) {
      url.searchParams.set("key", key);
    }
    for (const [name, value] of Object.entries(bounds)) {
      url.searchParams.set(name, String(value));
    }
    const response = await fetch(url, { method: "POST" });
    const outcome = outcomeSchema.parse(await response.json());
    // Its process kept or gone, as the supervisor settles it once core
    // said the call is over: what the next call finds is decided.
    await vi.waitFor(
      () => {
        expect(supervisor.stats().inFlight).toBe(0);
      },
      { timeout: 10_000 }
    );
    return outcome;
  };
  const served = async (owner: string, key: string, method = "serve") =>
    servedSchema.parse(await call(owner, key, method)).value;
  /** The process the supervisor kept last for `owner`'s release `key`. */
  const keptPid = (owner: string, key: string): number | undefined => {
    const kept = logged.findLast(
      (entry) =>
        entry.event === "sandbox.release_kept" &&
        entry.program === `release ${owner} ${key}`
    );
    return typeof kept?.pid === "number" ? kept.pid : undefined;
  };
  /** The process the supervisor keeps for `owner`'s release `key` now, its last call settled. */
  const kept = (owner: string, key: string): number => {
    const pid = keptPid(owner, key);
    if (pid === undefined) {
      throw new Error(`No process was kept for ${key}.`);
    }
    return pid;
  };
  return { supervisor, logged, call, served, kept };
};

/** A release key of this test's own, as core makes one: a SHA-256's hex. */
const keyOf = (): string => crypto.randomUUID().replaceAll("-", "").repeat(2);

/** An owner of this test's own: an App's ID. */
const ownerOf = (): string => `app-${crypto.randomUUID().slice(0, 8)}`;

/** Whether process `pid` still runs. */
const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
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

describe("an App release's functions on the on-prem sandbox", () => {
  let on: Awaited<ReturnType<typeof stack>>;

  beforeAll(async () => {
    on = await stack({ processes: 4, releaseMaxCalls: 3 });
  }, 120_000);

  afterAll(async () => {
    await on.supervisor.stop();
    cleanUp();
  });

  it("serves a release's next call on the process that kept it loaded", async () => {
    const owner = ownerOf();
    const key = keyOf();

    const first = await on.served(owner, key);
    const pid = on.kept(owner, key);
    const second = await on.served(owner, key);

    expect({
      served: [first.served, second.served],
      reused: saw(on.logged, "sandbox.release_reused", {
        pid,
        program: `release ${owner} ${key}`,
      }),
    }).toStrictEqual({ served: [1, 2], reused: true });
  }, 60_000);

  it("never runs another App's call, another release's or one naming none on a release's process", async () => {
    const owner = ownerOf();
    const key = keyOf();
    await on.served(owner, key, "poison");
    on.kept(owner, key);

    // The same key from another App: bound to its own owner.
    const otherApp = await on.served(ownerOf(), key);
    const otherRelease = await on.served(owner, keyOf());
    const none = await on.call(owner);
    const again = await on.served(owner, key);

    expect({ otherApp, otherRelease, none: none.value, again }).toStrictEqual({
      otherApp: { served: 1, poisoned: false },
      otherRelease: { served: 1, poisoned: false },
      none: { served: 1, poisoned: false },
      // Its own process still: what its earlier call left is its own, as
      // in its warm isolate on Cloudflare.
      again: { served: 2, poisoned: true },
    });
  }, 60_000);

  it("lets a release's process go once a call on it ran past its CPU time, its deadline or failed, and the next call starts afresh", async () => {
    const owner = ownerOf();
    const key = keyOf();
    const outcomes: Record<string, unknown> = {};
    for (const [name, method, bounds] of [
      ["cpu", "spin", { cpuMs: 200, wallMs: 10_000 }],
      ["deadline", "slow", { wallMs: 500 }],
      ["failed", "fail", {}],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other, on one key
      await on.served(owner, key, "poison");
      const pid = on.kept(owner, key);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const stopped = await on.call(owner, key, method, bounds);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const after = await on.served(owner, key);
      outcomes[name] = { stopped: stopped.status, after, gone: !running(pid) };
    }

    expect(outcomes).toStrictEqual({
      cpu: {
        stopped: "error",
        after: { served: 1, poisoned: false },
        gone: true,
      },
      deadline: {
        stopped: "error",
        after: { served: 1, poisoned: false },
        gone: true,
      },
      failed: {
        stopped: "error",
        after: { served: 1, poisoned: false },
        gone: true,
      },
    });
  }, 120_000);

  it("lets a release's process go after as many calls as one may serve", async () => {
    const owner = ownerOf();
    const key = keyOf();
    const calls = [];
    for (let call = 0; call < 4; call += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one call after the other
      const { served } = await on.served(owner, key);
      calls.push(served);
    }

    expect(calls).toStrictEqual([1, 2, 3, 1]);
  }, 60_000);

  it("loads a release afresh once its kept process died while idle", async () => {
    const owner = ownerOf();
    const key = keyOf();
    await on.served(owner, key);
    const pid = on.kept(owner, key);
    process.kill(-pid, "SIGKILL");
    await vi.waitFor(
      () => {
        expect(saw(on.logged, "sandbox.process_exited", { pid })).toBeTruthy();
      },
      { timeout: 10_000 }
    );

    await expect(on.served(owner, key)).resolves.toStrictEqual({
      served: 1,
      poisoned: false,
    });
  }, 60_000);
});

describe("a release's process idle, or in another call's place", () => {
  afterAll(() => {
    cleanUp();
  });

  it("is let go once idle for longer than a release's process waits", async () => {
    const on = await stack({ releaseIdleMs: 50 });
    try {
      const owner = ownerOf();
      const key = keyOf();
      await on.served(owner, key);
      const pid = on.kept(owner, key);
      await vi.waitFor(
        () => {
          expect(
            saw(on.logged, "sandbox.release_replaced", { pid, why: "idle" })
          ).toBeTruthy();
          expect(running(pid)).toBeFalsy();
        },
        { timeout: 10_000 }
      );

      await expect(on.served(owner, key)).resolves.toStrictEqual({
        served: 1,
        poisoned: false,
      });
    } finally {
      await on.supervisor.stop();
    }
  }, 120_000);

  it("is replaced once a call ended with it holding more than it may keep", async () => {
    const on = await stack({ releaseMaxRssBytes: 1 });
    try {
      const owner = ownerOf();
      const key = keyOf();
      const { served: first } = await on.served(owner, key);
      const { served: next } = await on.served(owner, key);
      const calls = [first, next];

      expect(calls).toStrictEqual([1, 1]);
    } finally {
      await on.supervisor.stop();
    }
  }, 120_000);

  it("gives the place of the release kept longest to a call that needs one, and leaves no process behind once stopped", async () => {
    // Two places: two kept processes fill them.
    const on = await stack({ processes: 2 });
    const owner = ownerOf();
    const [first, second] = [keyOf(), keyOf()];
    await on.served(owner, first);
    const firstPid = on.kept(owner, first);
    await on.served(owner, second);
    const secondPid = on.kept(owner, second);

    const third = await on.served(owner, keyOf());
    await vi.waitFor(
      () => {
        expect(running(firstPid)).toBeFalsy();
      },
      { timeout: 10_000 }
    );
    const kept = {
      third,
      firstGaveUp: saw(on.logged, "sandbox.release_replaced", {
        pid: firstPid,
        why: "place",
      }),
      secondKept: running(secondPid),
      again: await on.served(owner, second),
    };
    const started = on.logged.flatMap((entry) =>
      entry.event === "sandbox.process_started" && typeof entry.pid === "number"
        ? [entry.pid]
        : []
    );
    await on.supervisor.stop();

    expect({
      ...kept,
      left: started.filter((pid) => running(pid)),
      stats: on.supervisor.stats().releaseProcesses,
    }).toStrictEqual({
      third: { served: 1, poisoned: false },
      firstGaveUp: true,
      secondKept: true,
      again: { served: 2, poisoned: false },
      left: [],
      stats: 0,
    });
  }, 120_000);
});
