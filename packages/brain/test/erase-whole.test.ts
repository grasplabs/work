// A person's own store erased whole (store.ts `#eraseWhole`) against
// writes that land late: one rule. Done only when no write of the instance
// is on its way (every put and delete, counted from when it is sent until
// R2 answers, whoever sent it and whether or not it still waits), the grace
// has passed since the record's moment, and the listing is empty. A write
// still on its way a grace on moves the moment and restarts the store: two
// graces at most. GRA-1839 (review round 5), GRA-1866.
import type { Access, WorkRequest } from "@grasp-os/brain/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { fileGraceMs, stillDeleting } from "../src/contract.ts";
import { ledgerRetryMs } from "../src/store.ts";
import { defineWork, enqueueWork } from "../src/work.ts";
import { kill } from "./store-copy.ts";

const unique = (): string => crypto.randomUUID();
const own = (person: string) => env.BRAIN_STORE.getByName(`person:${person}`);
const alone = (person: string): Access => ({ kind: "owner", person });

/**
 * An RPC call's answer as a plain promise, awaited: a refused call's
 * rejection is then the test's alone, never left unhandled.
 */
const called = async <T>(rpc: Promise<T>): Promise<T> => await rpc;

const sha256 = async (text: string): Promise<string> =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
    ),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/** What is under `person`'s prefix but the record of their erasure. */
const leftOf = async (person: string): Promise<string[]> => {
  const listed = await env.BRAIN_OBJECTS.list({
    prefix: `people/${await sha256(person)}/`,
  });
  return listed.objects
    .map(({ key }) => key)
    .filter((key) => !key.endsWith("/erased"));
};

/** The record of `person`'s erasure moved back past the grace, as time passing would. */
const aGraceLater = async (person: string): Promise<void> => {
  const key = `people/${await sha256(person)}/erased`;
  const record = await env.BRAIN_OBJECTS.get(key);
  const { reason, at } = z
    .object({ reason: z.string(), at: z.number() })
    .parse(JSON.parse((await record?.text()) ?? "null"));
  await env.BRAIN_OBJECTS.put(
    key,
    JSON.stringify({ reason, at: at - fileGraceMs - 1 })
  );
};

/** One call of `person`'s erasure: how it ended. */
const erase = async (person: string): Promise<string> => {
  const [outcome] = await Promise.allSettled([
    called(own(person).erasePerson({ person, reason: "person_erased" })),
  ]);
  return outcome?.status ?? "none";
};

/** How often `until` looks, and how many times before it gives up: 10 s. */
const untilEveryMs = 20;
const untilLooks = 500;

/** Waits until `open` says so, by the runtime's `scheduler.wait`, which faked timers leave real. */
const until = async (open: () => boolean, what: string): Promise<void> => {
  for (let look = 0; !open(); look += 1) {
    if (look === untilLooks) {
      throw new Error(`Waited 10 s for ${what}`);
    }
    // oxlint-disable-next-line no-await-in-loop -- until released
    await scheduler.wait(untilEveryMs);
  }
};

/** A write held on its way: R2 hasn't answered it. */
interface Held {
  held: boolean;
  released: boolean;
  write?: { key: string; value: ArrayBuffer | ArrayBufferView | string };
}

/**
 * Has `person`'s store reach the bucket through one that holds the first
 * write whose key `holds` picks: it moves the faked timers (the store's
 * too, in this isolate) on by `waitMs`, past the wait of whoever sent it,
 * and never answers. The test lands its bytes (`land`), as R2 completing
 * a request may, and releases it: then it fails, as its instance is gone.
 */
const holdWrite = async (
  person: string,
  holds: (key: string) => boolean,
  waitMs: number
): Promise<Held> => {
  const state: Held = { held: false, released: false };
  const real = env.BRAIN_OBJECTS;
  const bucket = {
    get: async (key: string) => await real.get(key),
    head: async (key: string) => await real.head(key),
    list: async (options?: R2ListOptions) => await real.list(options),
    delete: async (keys: string | string[]) => {
      await real.delete(keys);
    },
    put: async (
      key: string,
      value: ArrayBuffer | ArrayBufferView | string,
      options?: R2PutOptions
    ) => {
      if (state.held || !holds(key)) {
        return await real.put(key, value, options);
      }
      state.held = true;
      state.write = { key, value };
      await vi.advanceTimersByTimeAsync(waitMs);
      await until(() => state.released, "the test to release a write");
      throw new Error("Its instance was ended before R2 answered");
    },
  };
  await runInDurableObject(own(person), (instance) => {
    Reflect.set(instance, "env", { ...env, BRAIN_OBJECTS: bucket });
  });
  return state;
};

/** The held write landed in the bucket as it was sent, and released. */
const land = async (held: Held): Promise<void> => {
  if (held.write === undefined) {
    throw new Error("No write was held");
  }
  held.released = true;
  await env.BRAIN_OBJECTS.put(held.write.key, held.write.value);
};

const quietAsk = async () => {
  await Promise.resolve();
  return { kind: "answer" as const, text: "", model: "test/model" };
};

const tickRequest = (): WorkRequest => ({
  ask: quietAsk,
  at: new Date(),
  embedders: {
    model: null,
    embed: async () => {
      await Promise.resolve();
      return { kind: "unavailable" };
    },
  },
  handOvers: {
    handOver: async (sources) => {
      await Promise.resolve();
      return sources.map(() => ({ kind: "nothing" as const }));
    },
  },
  contextTokens: null,
});

const tick = async (person: string): Promise<void> => {
  await own(person).work(tickRequest());
};

/**
 * The erasure of `person`, a write held on its way: not done while it is,
 * and past the grace it moves the moment and restarts the store; the write
 * lands; the next instance is done a grace on, with nothing left.
 */
const erasedPastHeldWrite = async (person: string, held: Held) => {
  const recorded = await erase(person);
  await aGraceLater(person);
  const whileOnItsWay = await erase(person);
  await land(held);
  const afterLanding = await leftOf(person);
  const withinTheNewGrace = await erase(person);
  await aGraceLater(person);
  const done = await erase(person);
  return {
    held: held.held,
    recorded,
    whileOnItsWay,
    landed: afterLanding.length > 0,
    withinTheNewGrace,
    done,
    left: await leftOf(person),
  };
};

const expected = {
  held: true,
  recorded: "rejected",
  whileOnItsWay: "rejected",
  landed: true,
  withinTheNewGrace: "rejected",
  done: "fulfilled",
  left: [],
};

/** The record of `person`'s erasure: its moment. */
const momentOf = async (person: string): Promise<number> => {
  const record = await env.BRAIN_OBJECTS.get(
    `people/${await sha256(person)}/erased`
  );
  return z
    .object({ at: z.number() })
    .parse(JSON.parse((await record?.text()) ?? "null")).at;
};

/** Gates a handler of `writeLate` waits at, by its key. */
const gates = new Map<
  string,
  { reached: () => void; open: Promise<boolean> }
>();

/**
 * Work that waits at its gate, then puts an object under its store's
 * prefix without reading the store first: what a writer that doesn't ask
 * whether its store was erased would do.
 */
const writeLate = defineWork({
  kind: `test.write_late_${crypto.randomUUID().replaceAll("-", "")}`,
  payload: z.strictObject({ key: z.string() }),
  timeLimitMs: 60_000,
  run: async ({ key }, { bucket }) => {
    const gate = gates.get(key);
    gate?.reached();
    await gate?.open;
    await bucket.put(`sources/${key}`, "written late");
  },
});

describe("a person's own store erased whole, against writes that land late", () => {
  it("stops claiming work when the person erases their store between claims", async () => {
    const person = unique();
    await own(person).addSource({
      source: `test:${unique()}`,
      change: unique(),
      text: "Mine alone",
      access: alone(person),
    });
    // Finish the initial bucket sweep before measuring work without I/O.
    await tick(person);
    let ran = 0;
    const immediate = defineWork({
      kind: `test.immediate_${unique().replaceAll("-", "")}`,
      payload: z.null(),
      run: async () => {
        await Promise.resolve();
        ran += 1;
      },
    });
    const total = 64;
    const { before: completed, alarm } = await runInDurableObject(
      own(person),
      async (instance, { storage }) => {
        for (let i = 0; i < total; i += 1) {
          enqueueWork(storage, immediate, {
            key: String(i),
            priority: "asked",
            payload: null,
          });
        }
        const ticking = instance.work(tickRequest());
        await scheduler.wait(0);
        const before = ran;
        await expect(
          instance.erasePerson({ person, reason: "person_erased" })
        ).rejects.toThrow(stillDeleting);
        await ticking;
        return { before, alarm: await storage.getAlarm() };
      }
    );
    expect(completed).toBeGreaterThan(0);
    expect(completed).toBeLessThan(total);
    expect(ran).toBe(completed);
    expect(alarm).toBeNull();
    await aGraceLater(person);
    await expect(erase(person)).resolves.toBe("fulfilled");
  });

  // The reviewer's probe: a ledger write the store stopped waiting for
  // (erasure.ts `inTime`, 10 s) is counted until R2 answers it.
  it("isn't done while a ledger write the store stopped waiting for is on its way", async () => {
    const person = unique();
    const source = `test:${unique()}`;
    await own(person).addSource({
      source,
      change: unique(),
      text: "Mine alone",
      access: alone(person),
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const held = await holdWrite(
        person,
        (key) => key.includes("/erasures/"),
        11_000
      );
      await Promise.allSettled([
        called(own(person).eraseSource({ source, reason: "retention" })),
      ]);
      await Promise.allSettled([tick(person)]);
      await expect(erasedPastHeldWrite(person, held)).resolves.toStrictEqual(
        expected
      );
    } finally {
      vi.useRealTimers();
    }
  });

  // A write that never answers: two graces, the restart the store's own.
  it("is done two graces on though a write never answers, restarting the store itself", async () => {
    const person = unique();
    const source = `test:${unique()}`;
    await own(person).addSource({
      source,
      change: unique(),
      text: "Mine alone",
      access: alone(person),
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const held = await holdWrite(
        person,
        (key) => key.includes("/erasures/"),
        11_000
      );
      await Promise.allSettled([
        called(own(person).eraseSource({ source, reason: "retention" })),
      ]);
      const recorded = await erase(person);
      await aGraceLater(person);
      const firstGrace = await erase(person);
      const withinTheSecond = await erase(person);
      await aGraceLater(person);
      const done = await erase(person);
      expect({
        held: held.held,
        recorded,
        firstGrace,
        withinTheSecond,
        done,
        left: await leftOf(person),
      }).toStrictEqual({
        held: true,
        recorded: "rejected",
        firstGrace: "rejected",
        withinTheSecond: "rejected",
        done: "fulfilled",
        left: [],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  // Review finding 2: the instance a restart makes can't read the record
  // as it starts, writes it again, and finds no schema. It is no store
  // that was never written (an erasure was recorded before), and while it
  // can't read whether it was erased it is never done.
  it.each([
    ["can't read the record as it starts", 1],
    ["can't read whether it was erased at all", Number.POSITIVE_INFINITY],
  ])(
    "isn't done by the instance a restart made, which finds no schema and %s",
    async (_case, failing) => {
      const person = unique();
      const source = `test:${unique()}`;
      await own(person).addSource({
        source,
        change: unique(),
        text: "Mine alone",
        access: alone(person),
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        const held = await holdWrite(
          person,
          (key) => key.includes("/erasures/"),
          11_000
        );
        await Promise.allSettled([
          called(own(person).eraseSource({ source, reason: "retention" })),
        ]);
        await erase(person);
        await aGraceLater(person);
        // Past the grace, the write still on its way: the store restarts.
        const restarting = await erase(person);
        await land(held);
        await kill(own(person));
        // The next instance's reads of whether it was erased fail.
        const bucket = env.BRAIN_OBJECTS;
        let heads = 0;
        Reflect.set(env, "BRAIN_OBJECTS", {
          get: async (key: string) => await bucket.get(key),
          list: async (options?: R2ListOptions) => await bucket.list(options),
          put: async (
            key: string,
            value: ArrayBuffer | string,
            options?: R2PutOptions
          ) => await bucket.put(key, value, options),
          delete: async (keys: string | string[]) => {
            await bucket.delete(keys);
          },
          head: async (key: string) => {
            heads += 1;
            if (heads <= failing) {
              await Promise.resolve();
              throw new Error("R2 out of reach");
            }
            return await bucket.head(key);
          },
        });
        let fresh = "";
        let aGraceOn = "";
        try {
          fresh = await erase(person);
          await aGraceLater(person);
          aGraceOn =
            failing === 1 ? "not asked: it can read it" : await erase(person);
        } finally {
          Reflect.set(env, "BRAIN_OBJECTS", bucket);
        }
        await aGraceLater(person);
        // R2 answers again: the store reads it once its wait after a
        // failed read is over.
        vi.setSystemTime(Date.now() + ledgerRetryMs);
        const done = await erase(person);
        expect({
          restarting,
          fresh,
          aGraceOn,
          done,
          left: await leftOf(person),
        }).toStrictEqual({
          restarting: "rejected",
          fresh: "rejected",
          aGraceOn: failing === 1 ? "not asked: it can read it" : "rejected",
          done: "fulfilled",
          left: [],
        });
      } finally {
        vi.useRealTimers();
      }
    }
  );

  // Review finding 3: no rule of an instance's own time. One evicted
  // between every call still finishes, by the record's moment alone.
  it("is done though its instance is evicted between every call", async () => {
    const person = unique();
    await own(person).addSource({
      source: `test:${unique()}`,
      change: unique(),
      text: "Mine alone",
      access: alone(person),
    });
    const recorded = await erase(person);
    await kill(own(person));
    const withinTheGrace = await erase(person);
    await kill(own(person));
    await aGraceLater(person);
    await kill(own(person));
    const done = await erase(person);
    expect({
      recorded,
      withinTheGrace,
      done,
      left: await leftOf(person),
    }).toStrictEqual({
      recorded: "rejected",
      withinTheGrace: "rejected",
      done: "fulfilled",
      left: [],
    });
  });

  // Review round 6, finding 1: an erasure's own delete is no write that may
  // never answer. Two calls overlapping: the second neither restarts the
  // store nor moves the moment, and both end done.
  it("isn't held up or restarted by another call's delete, when two of its calls overlap", async () => {
    const person = unique();
    await own(person).addSource({
      source: `test:${unique()}`,
      change: unique(),
      text: "Mine alone",
      access: alone(person),
    });
    await erase(person);
    await aGraceLater(person);
    const moment = await momentOf(person);
    await env.BRAIN_OBJECTS.put(
      `people/${await sha256(person)}/sources/late`,
      "landed late"
    );
    // The first call's delete is held on its way.
    const reached = Promise.withResolvers<boolean>();
    const released = Promise.withResolvers<boolean>();
    const real = env.BRAIN_OBJECTS;
    let deletes = 0;
    await runInDurableObject(own(person), (instance) => {
      Reflect.set(instance, "env", {
        ...env,
        BRAIN_OBJECTS: {
          get: async (key: string) => await real.get(key),
          head: async (key: string) => await real.head(key),
          list: async (options?: R2ListOptions) => await real.list(options),
          put: async (
            key: string,
            value: ArrayBuffer | string,
            options?: R2PutOptions
          ) => await real.put(key, value, options),
          delete: async (keys: string | string[]) => {
            deletes += 1;
            if (deletes === 1) {
              reached.resolve(true);
              await released.promise;
            }
            await real.delete(keys);
          },
        },
      });
    });
    const first = Promise.allSettled([
      called(own(person).erasePerson({ person, reason: "person_erased" })),
    ]);
    await reached.promise;
    const second = await erase(person);
    released.resolve(true);
    const [firstOutcome] = await first;
    expect({
      first: firstOutcome?.status,
      second,
      moment: (await momentOf(person)) === moment,
      left: await leftOf(person),
    }).toStrictEqual({
      first: "fulfilled",
      second: "fulfilled",
      moment: true,
      left: [],
    });
  });

  // Review round 6, finding 2: once the store forgot itself, its bucket
  // refuses every put but its erasure's record, whatever the writer read.
  it("sends no put of a handler that was still running when the store was erased", async () => {
    const person = unique();
    await own(person).addSource({
      source: `test:${unique()}`,
      change: unique(),
      text: "Mine alone",
      access: alone(person),
    });
    const key = `late-${unique()}`;
    const reached = Promise.withResolvers<boolean>();
    const open = Promise.withResolvers<boolean>();
    gates.set(key, {
      reached: () => {
        reached.resolve(true);
      },
      open: open.promise,
    });
    await runInDurableObject(own(person), (_instance, state) => {
      enqueueWork(state.storage, writeLate, {
        key,
        payload: { key },
        priority: "asked",
      });
    });
    const ticking = Promise.allSettled([tick(person)]);
    await reached.promise;
    const recorded = await erase(person);
    open.resolve(true);
    await ticking;
    // Before any later call of the erasure could delete it.
    const landed = await env.BRAIN_OBJECTS.head(
      `people/${await sha256(person)}/sources/${key}`
    );
    await aGraceLater(person);
    const done = await erase(person);
    expect({
      recorded,
      done,
      landed,
      left: await leftOf(person),
    }).toStrictEqual({
      recorded: "rejected",
      done: "fulfilled",
      landed: null,
      left: [],
    });
  });
});
