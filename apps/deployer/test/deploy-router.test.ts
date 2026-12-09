import type { CoreAddress } from "@grasp-os/shared/deployer/core-address";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { coreAddressOf } from "../src/deploy/core-address.ts";
import {
  answeringVersion,
  registerHostname,
  waitFor,
} from "../src/deploy/router.ts";
import type { RouterHosts, SmokeOptions } from "../src/deploy/router.ts";
import { smoke } from "./hosting.ts";

/** Acme's core in the clients' namespace, its script answering as `answer` does. */
const acmeCore = (answer: typeof fetch): CoreAddress => {
  const core = coreAddressOf("acme-core", "acme.grasp.test", {
    get: () => ({ fetch: answer }),
  });
  if (core === undefined) {
    throw new Error("Acme's core should be reachable through the namespace");
  }
  return core;
};

/** A `fetch` to core that never answers until its signal aborts. */
const hanging = async (
  _: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> => {
  const stalled = Promise.withResolvers<Response>();
  init?.signal?.addEventListener("abort", () => {
    stalled.reject(new Error("aborted"));
  });
  return await stalled.promise;
};

/**
 * A core whose every answer comes 5 s after the one before on a clock
 * the check reads (`now`), as its default wait between tries spaces
 * them: version-1, the one it replaced, until `oldUntilMs`, then
 * version-2. When each try started, on that clock.
 */
const spacedCore = (oldUntilMs: number) => {
  let clock = 0;
  const started: number[] = [];
  const core = acmeCore(async () => {
    started.push(clock);
    const version = clock < oldUntilMs ? "version-1" : "version-2";
    clock += 5000;
    return await Promise.resolve(Response.json({ ok: true, version }));
  });
  return { core, started, now: () => clock };
};

/** Asks `core`'s health check until it names a version `settles` takes, as the probe's wait does. */
const waitForVersion = async (
  core: CoreAddress,
  settles: (version: string | undefined) => boolean,
  options: SmokeOptions
) =>
  await waitFor(
    async (timeoutMs) =>
      await answeringVersion(core.fetch, core.origin, "secret", timeoutMs),
    settles,
    options
  );

/** Any version answering. */
const answers = (version: string | undefined): boolean => version !== undefined;

/** A version other than the one it replaced answering. */
const newAnswers = (version: string | undefined): boolean =>
  answers(version) && version !== "version-1";

describe("a wait for core's health check", () => {
  it("gives each try its own deadline, so a stalled one moves on to the next", async () => {
    let tries = 0;
    const core = acmeCore(async (input, init) => {
      tries += 1;
      return tries === 1
        ? await hanging(input, init)
        : Response.json({ ok: true, version: "version-2" });
    });
    const { attempts } = await waitForVersion(core, answers, {
      retryDelayMs: 0,
      attemptTimeoutMs: 5,
    });

    expect(attempts).toBe(2);
  });

  it("keeps trying while the version it replaced goes on answering for over 72 s, as staging's core did after an upload, and takes the new one inside its 2 minutes", async () => {
    const { core, started, now } = spacedCore(75_000);
    const answered = await waitForVersion(core, newAnswers, {
      retryDelayMs: 0,
      now,
    });

    expect({ answered, at: started.at(-1) }).toStrictEqual({
      answered: { last: "version-2", attempts: 16 },
      at: 75_000,
    });
  });

  it("tries no more once its window is up, however quickly each try is refused, and gives what it answered last", async () => {
    const { core, started, now } = spacedCore(Infinity);
    const answered = await waitForVersion(core, newAnswers, {
      retryDelayMs: 0,
      now,
    });

    // A try every 5 s from 0 for its 120 s: the last at 115 s, none at 120.
    expect({
      last: answered.last,
      tries: started.length,
      at: started.at(-1),
    }).toStrictEqual({ last: "version-1", tries: 24, at: 115_000 });
  });

  it("gives no version when every try stalls until its time is up", async () => {
    const { last } = await waitForVersion(acmeCore(hanging), answers, {
      ...smoke,
      attemptTimeoutMs: 5,
    });

    expect(last).toBeUndefined();
  });
});

/** The router's map, as the admin binds it (wrangler.jsonc). */
const kv = env.ROUTER_HOSTS;

/**
 * The hostname map in the test pool's KV, whose reads after a write can be
 * made to answer `readBack` instead, as another writer's entry landing
 * after this one would.
 */
const hostsWith = (readBack?: string): RouterHosts & { writes: number } => {
  const hosts = {
    writes: 0,
    get: async (key: string): Promise<unknown> => {
      const stored: unknown = await kv.get(key, "json");
      const lagging: unknown =
        readBack === undefined ? undefined : JSON.parse(readBack);
      return hosts.writes > 0 && lagging !== undefined ? lagging : stored;
    },
    put: async (key: string, value: string) => {
      hosts.writes += 1;
      await kv.put(key, value);
    },
    delete: async (key: string) => {
      await kv.delete(key);
    },
  };
  return hosts;
};

const entry = {
  clientId: "acme",
  script: "acme-core",
  generation: 2,
};

describe("registering a hostname", () => {
  it("checks the deploy is still the latest as the last thing before it writes", async () => {
    const hostname = `${crypto.randomUUID().slice(0, 8)}.grasp.test`;
    const hosts = hostsWith();
    const seen: unknown[] = [];

    await registerHostname(hosts, hostname, entry, async () => {
      seen.push(await kv.get(hostname));
    });

    expect({ seen, writes: hosts.writes }).toStrictEqual({
      seen: [null],
      writes: 1,
    });
  });

  it("fails loudly when the entry reads back at a lower generation than it wrote", async () => {
    const hostname = `${crypto.randomUUID().slice(0, 8)}.grasp.test`;
    const hosts = hostsWith(JSON.stringify({ ...entry, generation: 1 }));

    await expect(
      registerHostname(hosts, hostname, entry, async () => {
        await kv.get(hostname);
      })
    ).rejects.toMatchObject({ code: "generation_behind" });
  });
});
