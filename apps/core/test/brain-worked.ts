import type { WorkOverview } from "@grasp-os/brain/contract";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";

import { brainWorkOverview } from "../src/brain/index.ts";
import { warmQuestionEmbedder } from "../src/models/embedder.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import {
  alarmsRunByTests,
  brainWorkTasks,
  ownStoresMade,
} from "./brain-held.ts";
import { clockTasks } from "./maintenance.ts";

// The Brain's work, run by the test that needs it done: in core's tests
// nothing works the Brain's data by itself (brain-held.ts), so a test that
// needs a passage embedded, a memory extracted, a hand-over taken or an
// erasure finished runs it here, before it looks, and asserts what holds
// once it is done.

/** Only queue tests need to identify an item by source. Production
 * overviews carry just the queue id needed to requeue it. */
export const parkedWithKeys = async ({ parked }: WorkOverview) => {
  const keys = await runInDurableObject(
    inJurisdiction(env, env.BRAIN_STORE).getByName("brain"),
    (_instance, state) =>
      new Map(
        state.storage.sql
          .exec<{ id: number; key: string }>(
            "SELECT id, key FROM work_items WHERE parked_at IS NOT NULL"
          )
          .toArray()
          .map(({ id, key }) => [id, key])
      )
  );
  return parked.flatMap((item) => {
    const key = keys.get(item.id);
    return key === undefined ? [] : [{ ...item, key }];
  });
};

/** Most ticks of the Brain's work everything may take. */
const ticksMost = 50;

/** The clock's tasks that work the Brain's data, as core's clock runs them. */
const brainTasks = clockTasks.filter(({ name }) => brainWorkTasks.has(name));

/**
 * The time each tick runs at: an hour after the last, never before now,
 * so an item that failed is due again at once, as core's clock would find
 * it in time.
 */
let tickAt = 0;

/**
 * What earlier tests left of the Brain's work forgotten: each person's own
 * store made so far disarmed (its alarm deleted) and no longer worked, and
 * the time the ticks reached, which a test that moved the clock on would
 * leave ahead. A store disarmed doesn't wake later, mid-test, to be made
 * again and counted as one of the next test's stores. As each file starts
 * from empty storage (start-each-file.ts), or a test starts from the Brain
 * as it was before its file (brain-leaks-meaning.test.ts).
 */
export const brainWorkForgotten = async (): Promise<void> => {
  const forgotten = [...ownStoresMade];
  await Promise.all(
    forgotten.map(async (name) => {
      await runInDurableObject(
        inJurisdiction(env, env.BRAIN_STORE).getByName(name),
        async (_object, state) => {
          await state.storage.deleteAlarm();
        }
      );
    })
  );
  // After the disarming, which makes each store again: none is the next
  // test's.
  ownStoresMade.clear();
  tickAt = 0;
};

/**
 * Runs the alarm of `store`, a person's own Brain store, as Cloudflare
 * runs one (`runDurableObjectAlarm`): whether it was set. Core's tests
 * hold a store's alarm (held-objects.ts) but while a test runs it here;
 * runs of one store at once are each counted, so one ending lets none
 * through that another still runs.
 */
export const ownAlarmRun = async (
  store: DurableObjectStub<Rpc.DurableObjectBranded | undefined>
): Promise<boolean> => {
  const name = store.id.name ?? "";
  alarmsRunByTests.set(name, (alarmsRunByTests.get(name) ?? 0) + 1);
  try {
    return await runDurableObjectAlarm(store);
  } finally {
    const left = (alarmsRunByTests.get(name) ?? 1) - 1;
    if (left === 0) {
      alarmsRunByTests.delete(name);
    } else {
      alarmsRunByTests.set(name, left);
    }
  }
};

/** One tick of the clock's Brain tasks, one after the other, as the clock lists them. */
const brainTick = async (): Promise<void> => {
  tickAt = Math.max(tickAt, Date.now()) + 60 * 60 * 1000;
  for (const task of brainTasks) {
    // oxlint-disable-next-line no-await-in-loop -- in the clock's order
    await task.run(env, new Date(tickAt));
  }
};

/** Whether `embedding` holds no passage left to embed. */
const allEmbedded = (embedding: WorkOverview["embedding"]): boolean =>
  embedding.chunks === 0 ||
  (embedding.rebuilt &&
    embedding.embedded + embedding.unembeddable === embedding.chunks);

/**
 * Whether a store whose work overview is `overview` has nothing left to
 * do: its erasures' ledger read through, every passage embedded, nothing
 * waiting and no erasure under way.
 */
const settled = (overview: WorkOverview): boolean =>
  overview.ledgerReplay === "through" &&
  allEmbedded(overview.embedding) &&
  overview.waiting.length === 0 &&
  overview.erasing === 0;

/**
 * Person `name`'s own store's alarm run while it is set and the store has
 * work left: whether it is settled then, and its overview. A store may
 * keep its alarm set with nothing left to embed, wait for or erase (a tick
 * that fails sets it again a minute on): settled is what its overview
 * says.
 */
const ownWorked = async (
  name: string
): Promise<{ done: boolean; overview: WorkOverview }> => {
  const store = inJurisdiction(env, env.BRAIN_STORE).getByName(name);
  let overview = await store.workOverview();
  for (let run = 0; !settled(overview) && run < ticksMost; run += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one alarm after the other
    const awake = await ownAlarmRun(store);
    // oxlint-disable-next-line no-await-in-loop -- read after each alarm
    overview = await store.workOverview();
    if (!awake) {
      break;
    }
  }
  return { done: settled(overview), overview };
};

/**
 * Person `personId`'s own store's alarm run until nothing is left for it
 * to do: every passage of its own embedded, nothing waiting and no
 * erasure under way. Fails, naming the store, when that takes more than
 * `ticksMost` alarms or it sleeps with work left. For a test that must
 * have one person's store settled between two questions, the shared store
 * left as it is.
 */
export const ownStoreSettled = async (personId: string): Promise<void> => {
  const name = `person:${personId}`;
  const { done, overview } = await ownWorked(name);
  if (!done) {
    throw new Error(
      `${name}'s own store wasn't settled in ${ticksMost} alarms: ${JSON.stringify({ ...overview.embedding, waiting: overview.waiting.map(({ kind, count }) => `${kind}: ${count}`), erasing: overview.erasing })}`
    );
  }
};

/**
 * The Brain's work done now: the question embedder loaded, then tick after
 * tick of the clock's Brain tasks and every person's own store's alarm,
 * until every store has every passage embedded, nothing waiting and no
 * erasure under way. Fails, naming what is left, when that takes more than
 * `ticks` ticks (`ticksMost` unless a test with much to embed names more).
 * Answers the shared store's overview.
 */
export const brainWorkedNow = async ({
  ticks = ticksMost,
}: { ticks?: number } = {}): Promise<WorkOverview> => {
  await warmQuestionEmbedder(env);
  let left: unknown = null;
  for (let tick = 0; tick < ticks; tick += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one tick at a time, as core's clock
    await brainTick();
    // oxlint-disable-next-line no-await-in-loop -- every own store after the tick
    const own = await Promise.all(
      [...ownStoresMade].map(async (name) => ({
        name,
        ...(await ownWorked(name)),
      }))
    );
    // oxlint-disable-next-line no-await-in-loop -- read after each tick
    const shared = await brainWorkOverview(env);
    const unsettled = own.filter(({ done }) => !done);
    if (settled(shared) && unsettled.length === 0) {
      return shared;
    }
    left = {
      shared: {
        ...shared.embedding,
        waiting: shared.waiting.map(({ kind, count }) => `${kind}: ${count}`),
        erasing: shared.erasing,
      },
      own: unsettled.map(({ name, overview }) => ({
        name,
        ...overview.embedding,
        waiting: overview.waiting.map(({ kind, count }) => `${kind}: ${count}`),
        erasing: overview.erasing,
      })),
    };
  }
  throw new Error(
    `The Brain's work wasn't done in ${ticks} ticks: ${JSON.stringify(left)}`
  );
};
