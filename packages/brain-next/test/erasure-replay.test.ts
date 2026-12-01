// The erasure ledger's replay after a restore (erasure.ts `replayStep`):
// an older copy of the shared store comes back without the erasures made
// since, more of them than one page of the ledger's listing (R2's 1,000
// keys), and the store applies them all, a page a step, before it answers
// anything. Each entry is a real one, written as an erasure writes it
// (`confirm`).
import type { PersonReader } from "@grasp-os/brain-next/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import type { BrainStore } from "../src/store.ts";
import { copyOf, kill, restore } from "./store-copy.ts";

const shared = (): DurableObjectStub<BrainStore> =>
  env.BRAIN_STORE.getByName("brain");

/** Erasures made after the copy: two pages of the ledger's listing, and one. */
const backlog = 2001;

/** Erasures asked at once, each through the store's own call. */
const erasingAtOnce = 50;

/** The store's erasures whose keys sort after `mark`, in the ledger's order. */
const erasuresAfter = async (mark: string) =>
  await runInDurableObject(shared(), (_instance, state) =>
    state.storage.sql
      .exec<{
        key: string;
        confirmed: number;
      }>("SELECT key, confirmed FROM erasures WHERE key > ? ORDER BY key", mark)
      .toArray()
  );

/**
 * What the RPC call `call` answered, or why it was refused: awaited, so a
 * refusal is the test's alone, never left unhandled.
 */
const outcome = async (
  call: Promise<unknown>
): Promise<{ answered: unknown } | { refused: string }> => {
  try {
    return { answered: await call };
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) };
  }
};

describe("a replay of the erasure ledger after a restore", () => {
  it("applies more entries than a page of its listing over several steps, each entry once, and answers nothing until it is through", async () => {
    const group = `team:${crypto.randomUUID()}`;
    const reader: PersonReader = {
      person: crypto.randomUUID(),
      groups: [group],
    };
    const kept = `test:${crypto.randomUUID()}`;
    await shared().addSource({
      source: kept,
      change: "1",
      text: "Back with an older copy",
      access: { kind: "audience", group },
    });
    const mark = await runInDurableObject(
      shared(),
      (_instance, state) =>
        state.storage.sql
          .exec<{ key: string | null }>("SELECT max(key) AS key FROM erasures")
          .one().key ?? ""
    );
    const copy = await copyOf(shared());
    const sources = [
      kept,
      ...Array.from(
        { length: backlog - 1 },
        () => `test:${crypto.randomUUID()}`
      ),
    ];
    for (let at = 0; at < sources.length; at += erasingAtOnce) {
      // oxlint-disable-next-line no-await-in-loop -- a batch at a time
      await Promise.all(
        sources
          .slice(at, at + erasingAtOnce)
          .map(
            async (source) =>
              await shared().eraseSource({ source, reason: "deleted" })
          )
      );
    }
    const written = await erasuresAfter(mark);

    await restore(shared(), copy);
    // The keys each listing of the ledger hands the store, as R2 answers.
    const bucket = env.BRAIN_OBJECTS;
    const pages: string[][] = [];
    Reflect.set(env, "BRAIN_OBJECTS", {
      head: async (key: string) => await bucket.head(key),
      get: async (key: string) => await bucket.get(key),
      put: async (key: string, value: string) => await bucket.put(key, value),
      delete: async (keys: string | string[]) => {
        await bucket.delete(keys);
      },
      list: async (options: R2ListOptions) => {
        const page = await bucket.list(options);
        if (options.prefix === "erasures/") {
          pages.push(page.objects.map(({ key }) => key));
        }
        return page;
      },
    });
    try {
      const outcomes: Awaited<ReturnType<typeof outcome>>[] = [];
      for (let call = 0; call < 5; call += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one call at a time
        const answer = await outcome(
          shared().readVersion({ source: kept, version: 1, reader })
        );
        outcomes.push(answer);
        if ("answered" in answer) {
          break;
        }
      }

      expect({
        outcomes,
        pages: pages.map((keys) => keys.length),
        listed: pages.flat(),
        applied: await erasuresAfter(mark),
      }).toStrictEqual({
        // As it starts, a step; then a step a call until it is through.
        outcomes: [
          {
            refused:
              "The Brain is applying its erasure ledger after a restore, so it answers nothing yet: try again shortly",
          },
          { answered: null },
        ],
        pages: [1000, 1000, 1],
        // Each entry handed to the store once, in the ledger's order...
        listed: written.map(({ key }) => key),
        // ...and each applied, recorded as in the ledger.
        applied: written.map(({ key }) => ({ key, confirmed: 1 })),
      });
    } finally {
      Reflect.set(env, "BRAIN_OBJECTS", bucket);
      await kill(shared());
    }
  });
});
