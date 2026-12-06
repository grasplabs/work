import { runDurableObjectAlarm } from "cloudflare:test";
import { env } from "cloudflare:workers";

import { brainWorkOverview, workBrain } from "../src/brain-next.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { warmQuestionEmbedder } from "../src/embedder.ts";
import { noProducers } from "./no-producers.ts";

// Every passage embedded now, by running the Brain's work in the test
// rather than waiting for it: a test that asks a question after this
// asserts what recall finds with every passage embedded and the question
// embedded too, never what it finds depending on when a background tick
// happened to embed a passage.

/** Most ticks embedding every passage may take. */
const ticksMost = 50;

/**
 * Ticks of the shared store's work, an hour apart as core's clock would
 * run them, until every passage it holds is embedded
 * (brain-next-meaning.test.ts).
 */
const sharedEmbedded = async (): Promise<void> => {
  let at = Date.now();
  for (let tick = 0; tick < ticksMost; tick += 1) {
    at += 60 * 60 * 1000;
    // oxlint-disable-next-line no-await-in-loop -- one tick at a time, as core's clock
    await workBrain(env, new Date(at), noProducers);
    // oxlint-disable-next-line no-await-in-loop -- read after each tick
    const { embedding } = await brainWorkOverview(env);
    if (
      embedding.rebuilt &&
      embedding.embedded + embedding.unembeddable === embedding.chunks
    ) {
      return;
    }
  }
  throw new Error(`Not every passage was embedded in ${ticksMost} ticks`);
};

/**
 * `personId`'s own store's alarm run while it is set, then its overview
 * read: its work done and every passage of its own embedded
 * (brain-next-leaks-harness.ts `settledOwnStores`). Fails, naming the
 * store, when it still wakes or sleeps with a passage not embedded.
 */
const ownWorkedOut = async (personId: string): Promise<void> => {
  const store = inJurisdiction(env, env.BRAIN_STORE).getByName(
    `person:${personId}`
  );
  let awake = true;
  for (let run = 0; awake && run < ticksMost; run += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one alarm after the other
    awake = await runDurableObjectAlarm(store);
  }
  const { embedding } = await store.workOverview();
  const done =
    embedding.chunks === 0 ||
    (embedding.rebuilt &&
      embedding.embedded + embedding.unembeddable === embedding.chunks);
  if (awake || !done) {
    throw new Error(
      `person:${personId}'s own store wasn't embedded in ${ticksMost} alarms: ${JSON.stringify(embedding)}`
    );
  }
};

/**
 * Has the question embedder load its model, and every passage of the
 * shared store and of `people`'s own stores embedded.
 */
export const embeddedNow = async (...people: string[]): Promise<void> => {
  await warmQuestionEmbedder(env);
  await sharedEmbedded();
  for (const personId of people) {
    // oxlint-disable-next-line no-await-in-loop -- one store at a time
    await ownWorkedOut(personId);
  }
};
