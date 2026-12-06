import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { addSource } from "../src/brain-next.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { brainWorkedNow } from "./brain-worked.ts";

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
