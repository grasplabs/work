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
import { describe, expect, it } from "vite-plus/test";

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
});
