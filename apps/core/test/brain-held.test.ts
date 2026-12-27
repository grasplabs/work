import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { addSource } from "../src/brain/index.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import {
  brainWorkTasks,
  heldClockTasks,
  runningClockTasks,
} from "./brain-held.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { clockTasks } from "./maintenance.ts";

// Core's tests hold the Brain's work (brain-held.ts, core-worker.ts): a
// store's own alarm, fired by the runtime, works nothing, and core's clock
// runs no Brain task (provision-probe.test.ts reads its tasks), so a
// passage is embedded only once a test runs the Brain's work
// (brain-worked.ts).

/** Adds a passage only `personId` may read, to their own store: that store. */
const ownPassage = async (personId: string) => {
  await addSource(env, {
    source: { producer: "upload", id: crypto.randomUUID() },
    change: crypto.randomUUID(),
    text: "The depot opens at seven every weekday morning.",
    readers: { kind: "owner", personId },
  });
  return inJurisdiction(env, env.BRAIN_STORE).getByName(`person:${personId}`);
};

describe("the Brain's work in core's tests", () => {
  it("knows of every task of core's clock whether core's tests hold it or let it run, and of none that core's clock lacks", () => {
    const names = clockTasks.map(({ name }) => name);
    const listed = [...heldClockTasks, ...runningClockTasks];

    expect({
      unlisted: names.filter((name) => !listed.includes(name)),
      both: names.filter(
        (name) => heldClockTasks.has(name) && runningClockTasks.has(name)
      ),
      stale: listed.filter((name) => !names.includes(name)),
      // What `brainWorkedNow` runs is held: native sync and Home brief
      // auto-refresh are held too and left to the tests that run them.
      heldNotRun: [...heldClockTasks].filter(
        (name) => !brainWorkTasks.has(name)
      ),
      runNotHeld: [...brainWorkTasks].filter(
        (name) => !heldClockTasks.has(name)
      ),
    }).toStrictEqual({
      unlisted: [],
      both: [],
      stale: [],
      heldNotRun: ["brain.sync", "home.auto_refresh"],
      runNotHeld: [],
    });
  });

  it("embeds nothing when a person's own store's alarm fires on its own, and everything once a test runs the Brain's work", async () => {
    const store = await ownPassage(`person-${crypto.randomUUID()}`);
    // Due now: the runtime fires it.
    const due = Date.now();
    await runInDurableObject(store, async (_object, state) => {
      await state.storage.setAlarm(due);
    });
    // Fired: it set itself again, later, and worked nothing.
    await vi.waitFor(
      async () => {
        const next = await runInDurableObject(
          store,
          async (_object, state) => await state.storage.getAlarm()
        );
        expect(next).toBeGreaterThan(due);
      },
      { timeout: 20_000, interval: 50 }
    );
    const held = await store.workOverview();

    const shared = await brainWorkedNow();
    const worked = await store.workOverview();

    expect({
      held: held.embedding.embedded,
      worked: [worked.embedding.embedded, worked.embedding.chunks],
      shared: [shared.waiting, shared.erasing],
    }).toStrictEqual({ held: 0, worked: [1, 1], shared: [[], 0] });
  });
});
