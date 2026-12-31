/**
 * The reset each test file starts with (start-each-file.ts): whatever an
 * earlier file left behind, and in whatever state, the next file finds
 * none of it.
 */
import {
  abortAllDurableObjects,
  listDurableObjectIds,
  runInDurableObject,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { inJurisdiction } from "../src/platform/durable-objects.ts";
import { backgroundCallsStarted } from "./background-calls.ts";
import { restoreConfiguredEnv } from "./configured-env.ts";
import {
  alarmClearConcurrency,
  clearAlarms,
  resetStorage,
} from "./reset-storage.ts";

type Ledger = DurableObjectStub;

/** A plain object named `name`, as most of core's objects are reached. */
const namedLedger = (name: string): Ledger => env.CHAT_STATE.getByName(name);

/** A plain object reached by ID, as the workflow engine reaches its runs. */
const ledgerById = (id: DurableObjectId): Ledger => env.CHAT_STATE.get(id);

const leaveNote = async (ledger: Ledger): Promise<void> => {
  await runInDurableObject(ledger, (_object, state) => {
    state.storage.kv.put("note", "left behind");
  });
};

/** Whether the object `id` was ever made in this process: the test pool lists it. */
const made = async (id: DurableObjectId): Promise<boolean> => {
  const listed = await listDurableObjectIds(env.CHAT_STATE);
  return listed.some((each) => each.equals(id));
};

/** The note `ledger` keeps, if any. */
const noteOf = async (ledger: Ledger): Promise<unknown> =>
  await runInDurableObject(ledger, (_object, state) =>
    state.storage.kv.get("note")
  );

/** How long the busy object below goes on writing after it answered. */
const busyMs = 500;

describe("the reset between test files", () => {
  it("empties objects, databases and buckets that went quiet", async () => {
    const name = crypto.randomUUID();
    const id = env.CHAT_STATE.newUniqueId();
    await leaveNote(namedLedger(name));
    await leaveNote(ledgerById(id));
    await env.DB.exec("CREATE TABLE left_behind (note TEXT)");
    await env.AUDIT_ARCHIVE.put("left-behind", "note");

    // As workerd leaves an object 10 seconds after its last request, local
    // databases and buckets too: its instance gone, its storage on disk.
    await abortAllDurableObjects();
    await resetStorage();

    // New stubs: the reset breaks those of the objects it reached.
    await expect(noteOf(namedLedger(name))).resolves.toBeUndefined();
    await expect(noteOf(ledgerById(id))).resolves.toBeUndefined();
    await expect(
      env.DB.prepare(
        "SELECT name FROM sqlite_master WHERE name = 'left_behind'"
      ).first()
    ).resolves.toBeNull();
    await expect(env.AUDIT_ARCHIVE.head("left-behind")).resolves.toBeNull();
  });

  it("empties an object that is still writing", async () => {
    const name = crypto.randomUUID();
    await runInDurableObject(namedLedger(name), (_object, state) => {
      state.storage.kv.put("note", "first");
      // Work the object goes on with after answering, as an audit drain does.
      state.waitUntil(
        (async () => {
          await scheduler.wait(busyMs);
          state.storage.kv.put("note", "second");
        })()
      );
    });

    await resetStorage();
    await scheduler.wait(busyMs * 2);

    // A new stub: the reset breaks those of the objects it reached.
    await expect(noteOf(namedLedger(name))).resolves.toBeUndefined();
  });

  it("empties an object that never answers, without waiting for it", async () => {
    const name = crypto.randomUUID();
    await runInDurableObject(namedLedger(name), (_object, state) => {
      state.storage.kv.put("note", "left behind");
      // Then holds every later request, as a hung request can.
      state.waitUntil(
        (async () => {
          await scheduler.wait(busyMs);
          await state.blockConcurrencyWhile(
            async () => await Promise.withResolvers<never>().promise
          );
        })()
      );
    });
    await scheduler.wait(busyMs * 2);
    // A call into it, which it never answers.
    const asked = runInDurableObject(namedLedger(name), () => "answered").catch(
      () => "aborted"
    );

    // Returns, though the object never answers: a reset that waited for it
    // would wait for ever, and the test end at its timeout.
    await resetStorage();

    await expect(asked).resolves.toBe("aborted");
    await expect(noteOf(namedLedger(name))).resolves.toBeUndefined();
  });

  it("makes no object a test only made a stub of, as a file ends or the next one starts", async () => {
    const id = env.CHAT_STATE.idFromName(crypto.randomUUID());
    // A stub, never called.
    env.CHAT_STATE.get(id);

    await clearAlarms();
    await resetStorage();

    await expect(made(id)).resolves.toBeFalsy();
  });

  it("clears the alarm of an object that keeps nothing else, as a file ends", async () => {
    const ledger = namedLedger(crypto.randomUUID());
    await runInDurableObject(ledger, async (_object, state) => {
      await state.storage.setAlarm(Date.now() + 60_000);
    });

    await clearAlarms();

    await expect(
      runInDurableObject(
        ledger,
        async (_object, state) => await state.storage.getAlarm()
      )
    ).resolves.toBeNull();
  });

  it("resets and ends a file whose test left a namespace replaced in the env", async () => {
    const name = crypto.randomUUID();
    await leaveNote(namedLedger(name));
    await runInDurableObject(namedLedger(name), async (_object, state) => {
      await state.storage.setAlarm(Date.now() + 60_000);
    });
    // As a test cut off at its timeout leaves it.
    Reflect.set(env, "CHAT_STATE", new Proxy(env.CHAT_STATE, {}));

    restoreConfiguredEnv();
    await clearAlarms();
    await resetStorage();

    await expect(noteOf(namedLedger(name))).resolves.toBeUndefined();
  });

  it("empties an evicted object behind a full batch of objects that never answer", async () => {
    const blockedNames = Array.from({ length: alarmClearConcurrency }, () =>
      crypto.randomUUID()
    );
    const evictedName = crypto.randomUUID();
    for (const name of blockedNames) {
      namedLedger(name);
    }
    await leaveNote(namedLedger(evictedName));
    await abortAllDurableObjects();

    await Promise.all(
      blockedNames.map(async (name) => {
        await runInDurableObject(namedLedger(name), (_object, state) => {
          state.storage.kv.put("note", "blocked");
          state.waitUntil(
            (async () => {
              await scheduler.wait(busyMs);
              await state.blockConcurrencyWhile(
                async () => await Promise.withResolvers<never>().promise
              );
            })()
          );
        });
      })
    );
    await scheduler.wait(busyMs * 2);
    const asked = blockedNames.map(
      async (name) =>
        await runInDurableObject(namedLedger(name), () => "answered").catch(
          () => "aborted"
        )
    );

    await resetStorage();

    await expect(Promise.all(asked)).resolves.toStrictEqual(
      blockedNames.map(() => "aborted")
    );
    await expect(noteOf(namedLedger(evictedName))).resolves.toBeUndefined();
  });

  it("clears alarms across multiple batches and rejects with an unreached object's ID when clean-up cannot finish", async () => {
    const manyNames = Array.from({ length: alarmClearConcurrency + 2 }, () =>
      crypto.randomUUID()
    );
    await Promise.all(
      manyNames.map(async (name) => {
        await runInDurableObject(namedLedger(name), async (_object, state) => {
          await state.storage.setAlarm(Date.now() + 60_000);
        });
      })
    );

    await clearAlarms();

    const cleared = await Promise.all(
      manyNames.map(
        async (name) =>
          await runInDurableObject(
            namedLedger(name),
            async (_object, state) => await state.storage.getAlarm()
          )
      )
    );
    expect(cleared).toStrictEqual(manyNames.map(() => null));

    const blocked = namedLedger(crypto.randomUUID());
    try {
      await runInDurableObject(blocked, async (_object, state) => {
        await state.storage.setAlarm(Date.now() + 60_000);
        state.waitUntil(
          (async () => {
            await scheduler.wait(busyMs);
            await state.blockConcurrencyWhile(
              async () => await Promise.withResolvers<never>().promise
            );
          })()
        );
      });
      await scheduler.wait(busyMs * 2);

      await expect(clearAlarms()).rejects.toThrow(blocked.id.toString());
    } finally {
      await abortAllDurableObjects();
      await resetStorage();
    }
  });

  it("never wakes blocked objects that hold no alarm while clearing an armed object", async () => {
    const blockedNames = Array.from({ length: alarmClearConcurrency }, () =>
      crypto.randomUUID()
    );
    const alarmed = namedLedger(crypto.randomUUID());
    let entered = 0;
    let release = false;
    const isReleased = (): boolean => release;
    const holders = blockedNames.map(async (name) => {
      await runInDurableObject(namedLedger(name), async (_object, state) => {
        state.storage.kv.put("note", "no alarm");
        await state.blockConcurrencyWhile(async () => {
          entered += 1;
          while (!isReleased()) {
            // oxlint-disable-next-line no-await-in-loop -- DO-local wait avoids resolving a promise across DO contexts
            await scheduler.wait(10);
          }
        });
      });
    });
    try {
      await vi.waitFor(
        () => {
          expect(entered).toBe(blockedNames.length);
        },
        { timeout: 10_000, interval: 10 }
      );

      await runInDurableObject(alarmed, async (_object, state) => {
        await state.storage.setAlarm(Date.now() + 60_000);
      });

      await clearAlarms();

      await expect(
        runInDurableObject(
          alarmed,
          async (_object, state) => await state.storage.getAlarm()
        )
      ).resolves.toBeNull();
    } finally {
      release = true;
      await Promise.allSettled(holders);
    }
  });

  it("wakes only the few objects that armed alarms when hundreds of stored objects were touched", async () => {
    const quietCount = 200;
    const armedCount = 3;
    const quietNames = Array.from({ length: quietCount }, () =>
      crypto.randomUUID()
    );
    const armedNames = Array.from({ length: armedCount }, () =>
      crypto.randomUUID()
    );

    // Clear any alarms left by earlier tests in this file first.
    await clearAlarms();

    for (let start = 0; start < quietNames.length; start += 25) {
      // oxlint-disable-next-line no-await-in-loop -- bounded setup batches
      await Promise.all(
        quietNames.slice(start, start + 25).map(async (name) => {
          await leaveNote(namedLedger(name));
        })
      );
    }
    await Promise.all(
      armedNames.map(async (name) => {
        await runInDurableObject(namedLedger(name), async (_object, state) => {
          await state.storage.setAlarm(Date.now() + 60_000);
        });
      })
    );
    await abortAllDurableObjects();

    // Each Durable Object wake invokes `moduleRunner.import` once (background-calls.ts).
    const before = backgroundCallsStarted();
    await clearAlarms();
    const wakes = backgroundCallsStarted() - before;

    const beforeSecond = backgroundCallsStarted();
    await clearAlarms();
    const secondWakes = backgroundCallsStarted() - beforeSecond;

    const remaining = await Promise.all(
      armedNames.map(
        async (name) =>
          await runInDurableObject(
            namedLedger(name),
            async (_object, state) => await state.storage.getAlarm()
          )
      )
    );
    expect({ wakes, secondWakes, remaining }).toStrictEqual({
      wakes: armedCount,
      secondWakes: 0,
      remaining: armedNames.map(() => null),
    });
  });

  it("clears an object re-armed while clean-up is already under way", async () => {
    const held = namedLedger(crypto.randomUUID());
    const rearmed = namedLedger(crypto.randomUUID());
    let entered = false;
    let release = false;
    const isReleased = (): boolean => release;

    await runInDurableObject(held, async (_object, state) => {
      await state.storage.setAlarm(Date.now() + 60_000);
    });
    await runInDurableObject(rearmed, async (_object, state) => {
      await state.storage.setAlarm(Date.now() + 60_000);
    });

    const holding = runInDurableObject(held, async (_object, state) => {
      await state.blockConcurrencyWhile(async () => {
        entered = true;
        while (!isReleased()) {
          // oxlint-disable-next-line no-await-in-loop -- DO-local wait avoids resolving a promise across DO contexts
          await scheduler.wait(10);
        }
      });
    });
    try {
      await vi.waitFor(
        () => {
          expect(entered).toBeTruthy();
        },
        { timeout: 10_000, interval: 10 }
      );
      const clearing = clearAlarms();
      await vi.waitFor(
        async () => {
          const alarm = await runInDurableObject(
            rearmed,
            async (_object, state) => await state.storage.getAlarm()
          );
          expect(alarm).toBeNull();
        },
        { timeout: 10_000, interval: 10 }
      );
      await runInDurableObject(rearmed, async (_object, state) => {
        await state.storage.setAlarm(Date.now() + 60_000);
      });
      release = true;
      await holding;
      await clearing;

      const after = await Promise.all([
        runInDurableObject(
          held,
          async (_object, state) => await state.storage.getAlarm()
        ),
        runInDurableObject(
          rearmed,
          async (_object, state) => await state.storage.getAlarm()
        ),
      ]);
      expect(after).toStrictEqual([null, null]);
    } finally {
      release = true;
      await holding.catch(() => {
        // Settled on cleanup.
      });
    }
  });

  it("clears an evicted personal BrainStore alarm, keeps its data on later use, and resets cleanly", async () => {
    const personId = `person-${crypto.randomUUID()}`;
    const storeFor = () =>
      inJurisdiction(env, env.BRAIN_STORE).getByName(`person:${personId}`);
    await storeFor().addSource({
      source: `upload:${crypto.randomUUID()}`,
      change: "1",
      text: "Evicted store note.",
      access: { kind: "owner", person: personId },
    });
    await abortAllDurableObjects();

    await clearAlarms();

    const storeAfterClear = storeFor();
    const alarm = await runInDurableObject(
      storeAfterClear,
      async (_instance, state) => await state.storage.getAlarm()
    );
    const overviewAfterClear = await storeAfterClear.workOverview();

    await abortAllDurableObjects();
    await resetStorage();

    const overviewAfterReset = await storeFor().workOverview();

    expect({
      alarm,
      chunksBeforeReset: overviewAfterClear.embedding.chunks,
      chunksAfterReset: overviewAfterReset.embedding.chunks,
    }).toStrictEqual({
      alarm: null,
      chunksBeforeReset: 1,
      chunksAfterReset: 0,
    });
  });
});
