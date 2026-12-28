import type { Embedders, HandOvers } from "@grasp-os/brain/contract";
import { defineWork, enqueueWork, workAttemptsMax } from "@grasp-os/brain/work";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { onTestFinished } from "vite-plus/test";
import { z } from "zod";

import { inJurisdiction } from "../../src/platform/durable-objects.ts";
import type { Answer } from "./probe.ts";
import { answer, unchecked } from "./probe.ts";
import { personalStore } from "./store-access.ts";

// Ticks of the Brain's work queue in the probes: what a tick is handed,
// and work that carries the markers.

/**
 * Times a tick is asked for, and with it the sweep it starts with: now,
 * far ahead, and long ago. The sweep runs as of `min(at, now)`, and no
 * file is left over past its grace while the harness runs, so these
 * sweeps delete nothing: they hold a sweep with nothing due to answer,
 * log and prompt nothing of a marker. A sweep that deletes is covered by
 * brain-host-sources.test.ts.
 */
export const sweepTimes = (): Date[] => [
  new Date(),
  new Date(Date.now() + 365 * 86_400_000),
  new Date(0),
];
/**
 * Work whose items carry the markers and whose handler fails with them in
 * its error, so the queue's surfaces show whether either gets out: its
 * overview keeps only its own codes, never a payload or a handler's words.
 * It never asks a model, so a marker in a prompt would be the queue's own.
 */
const markedWork = defineWork({
  kind: `probe.marked_${crypto.randomUUID().replaceAll("-", "")}`,
  payload: z.strictObject({ marked: z.string() }),
  timeLimitMs: 1000,
  run: async ({ marked }) => {
    await Promise.resolve();
    throw new Error(`Could not read ${marked}`);
  },
});

/**
 * Every item of `markedWork` taken out of the shared store's queue once
 * the test that put one there ends: its handler always fails, so an item
 * left behind would come back to the queue a day after it was parked, and
 * be waiting for the next test's ticks.
 */
const markedGoneAtEnd = (): void => {
  onTestFinished(async () => {
    await runInDurableObject(
      inJurisdiction(env, env.BRAIN_STORE).getByName("brain"),
      (_store, state) => {
        state.storage.sql.exec(
          "DELETE FROM work_items WHERE kind = ?",
          markedWork.kind
        );
      }
    );
  });
};

/** The queue's own time for the probes: only forward, a day a tick. */
const queueClock = { at: Date.now() };
export const nextDay = (): Date => {
  queueClock.at = Math.max(queueClock.at, Date.now()) + 24 * 60 * 60_000;
  return new Date(queueClock.at);
};

/**
 * Adds an item of `markedWork` that carries the markers (its key doesn't:
 * a key is an ID staff see), and works it through `tick` until it is
 * parked, its failure the handler's words.
 */
export const workMarked = async (
  markers: readonly string[],
  tick: (at: Date) => Promise<unknown>,
  name: string
): Promise<Answer[]> => {
  markedGoneAtEnd();
  await runInDurableObject(
    inJurisdiction(env, env.BRAIN_STORE).getByName("brain"),
    (_store, state) => {
      enqueueWork(state.storage, markedWork, {
        key: `probe-${crypto.randomUUID()}`,
        payload: { marked: markers.join(" ") },
        priority: "asked",
      });
    }
  );
  const ticked: Answer[] = [];
  for (let attempt = 0; attempt < workAttemptsMax; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one tick after another
    const answered = await answer(
      `${name}, tick ${attempt + 1}`,
      async () => await tick(nextDay())
    );
    ticked.push(answered);
  }
  return ticked;
};

/** The host's model, as a probe hands it: it answers, and holds nothing. */
export const quietModel = async () => {
  await Promise.resolve();
  return { kind: "answer" as const, text: "", model: "test/model" };
};

/**
 * The host's embedders as a probe hands them when embedding is not what it
 * probes: they run no model, so the store embeds nothing, and embedding's
 * items, its parked ones as they come back too, settle at once. A probe
 * whose subject is the queue or its overview ticks with these: ticking
 * with the failing ones instead (`leakyEmbedders`) would have every tick
 * walk the whole store onto the queue again and fail every passage, for
 * no case of its own.
 */
export const noEmbedders: Embedders = {
  model: null,
  embed: async () => {
    await Promise.resolve();
    return { kind: "unavailable" };
  },
};

/** No hand-overs: these tests hand nothing over. */
export const noHandOvers: HandOvers = {
  handOver: async (sources) => {
    await Promise.resolve();
    return sources.map(() => ({ kind: "nothing" as const }));
  },
};

/**
 * Adds an item of `markedWork` that carries the markers and parks it as
 * its last failure would, without a tick: its id. For the probes of
 * staff's surfaces, which read and put back parked items. Working it to
 * parking instead (`workMarked`) costs the harness a tick an attempt, each
 * of which works the whole store's queue, embedding's backlog with it,
 * and the harness runs every probe in every pass.
 */
export const parkMarked = async (
  markers: readonly string[]
): Promise<number> => {
  markedGoneAtEnd();
  return await runInDurableObject(
    inJurisdiction(env, env.BRAIN_STORE).getByName("brain"),
    (_store, state) => {
      const key = `probe-${crypto.randomUUID()}`;
      enqueueWork(state.storage, markedWork, {
        key,
        payload: { marked: markers.join(" ") },
        priority: "asked",
      });
      return state.storage.sql
        .exec<{ id: number }>(
          `UPDATE work_items SET parked_at = ?, parks = 1, attempts = ?,
            last_error = 'failed'
          WHERE kind = ? AND key = ? RETURNING id`,
          Date.now(),
          workAttemptsMax,
          markedWork.kind,
          key
        )
        .one().id;
    }
  );
};

/**
 * A marked item parked, then every way to put an item back: that item,
 * twice (the second finds it parked no more), an id nothing has, and ids
 * that aren't one, the markers among them. Only the item it parked:
 * putting back every parked item, embedding's among them, would have
 * each later tick of the harness work them all again.
 */
export const requeueMarked = async (
  markers: readonly string[],
  requeue: (id: number) => Promise<unknown>
): Promise<Answer[]> => {
  const id = await parkMarked(markers);
  return [
    await answer("a requeue of the marked item", async () => await requeue(id)),
    await answer(
      "a requeue of the marked item again",
      async () => await requeue(id)
    ),
    await answer(
      "a requeue of an id nothing has",
      async () => await requeue(Number.MAX_SAFE_INTEGER)
    ),
    await answer("a requeue of 0", async () => await requeue(0)),
    await answer(
      "a requeue named by the markers",
      async () => await requeue(unchecked(markers.join(" ")))
    ),
  ];
};

/**
 * Ticks `person`'s own store with a model that records what it is asked,
 * and a host that picks `picked` as the sources of any skill's draft: what
 * reached the model, for the harness to look for markers in.
 */
export const askedOnTick = async (
  person: string,
  picked: readonly string[] = []
): Promise<string[]> => {
  const asked: string[] = [];
  await personalStore(person).work({
    ask: async ({ system, input }) => {
      asked.push(system, input);
      return await quietModel();
    },
    at: new Date(),
    embedders: noEmbedders,
    handOvers: noHandOvers,
    contextTokens: null,
    proposalSources: async () => await Promise.resolve([...picked]),
  });
  return asked;
};
