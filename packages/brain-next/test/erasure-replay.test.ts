// The erasure ledger's replay after a restore (erasure.ts `replayStep`):
// an older copy of the shared store comes back without the erasures made
// since, more of them than one page of the ledger's listing, and the store
// applies them all, a page a step, before it answers anything. Each entry
// is a real one, written as an erasure writes it (`confirm`).
//
// R2 answers the ledger's listing here in pages of `pageSize` keys, fewer
// than the store asks for, as R2 may: what the store does with a page
// doesn't depend on its length, and three pages then take 21 erasures. At
// R2's own page of 1,000 keys they took 2,001, whose writes were nearly all
// of the test's time: about 1.5 s on a laptop, 9 to 14 s on a CI shard,
// and over a minute on one beside the Brain's heaviest files, where it
// timed out (merge queue, December 2026).
import type { PersonReader } from "@grasp-os/brain-next/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import type { BrainStore } from "../src/store.ts";
import { copyOf, kill, restore } from "./store-copy.ts";

const shared = (): DurableObjectStub<BrainStore> =>
  env.BRAIN_STORE.getByName("brain");

/** The most keys a page of the ledger's listing holds here. */
const pageSize = 10;

/** Erasures made after the copy: two pages of the ledger's listing, and one. */
const backlog = 2 * pageSize + 1;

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
    // Each through the store's own call.
    await Promise.all(
      sources.map(
        async (source) =>
          await shared().eraseSource({ source, reason: "deleted" })
      )
    );
    const written = await erasuresAfter(mark);

    await restore(shared(), copy);
    // The keys each listing of the ledger hands the store, as R2 answers
    // it, in pages of `pageSize`.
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
        if (options.prefix !== "erasures/") {
          return await bucket.list(options);
        }
        const page = await bucket.list({
          ...options,
          limit: Math.min(options.limit ?? pageSize, pageSize),
        });
        pages.push(page.objects.map(({ key }) => key));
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
        pages: [pageSize, pageSize, 1],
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
