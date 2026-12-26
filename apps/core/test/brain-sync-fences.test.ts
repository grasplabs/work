import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { runSync } from "../src/brain/sync/index.ts";
import {
  pick,
  pickedLibrary,
  runOnce,
  settle,
  heldOf,
  foundBy,
} from "./brain-sync-libraries-world.ts";
import {
  clockAt,
  claimStatement,
  deleteItemsStatement,
  idp,
  placeGoneStatement,
  setUpTime,
  takeKeysStatement,
} from "./brain-sync-world.ts";
import { interleaving } from "./d1-interleaving.ts";
import { mockIdpWith } from "./idp.ts";

mockIdpWith(idp);

// Every write is fenced by a lease. An unpick must invalidate an old
// page, and a re-pick must wait for erasure and a fresh Connect index.
describe("overlapping syncs of picked places", setUpTime, () => {
  it("takes a place away while a page is claiming its first item", async () => {
    const library = await pickedLibrary();
    const { admin, connectionId } = library;
    let dropped = false;
    const dropping = interleaving(
      { pattern: claimStatement, bound: connectionId },
      async () => {
        vi.useRealTimers();
        await pick(admin, connectionId, []);
        dropped = true;
        vi.useFakeTimers({ toFake: ["Date"], now: clockAt() });
      }
    );
    await runOnce(connectionId, dropping);
    await runOnce(connectionId, dropping);
    expect({ dropped, held: await heldOf(connectionId) }).toStrictEqual({
      dropped: true,
      held: [],
    });
    await settle(connectionId);
    await expect(heldOf(connectionId)).resolves.toStrictEqual([]);
  });

  it("answers a place's erase that fails as failed, until a run finishes it", async () => {
    const { admin, connectionId } = await pickedLibrary();
    await settle(connectionId);
    await pick(admin, connectionId, []);
    const failing = interleaving(
      { pattern: takeKeysStatement, bound: connectionId },
      async () => {
        await Promise.reject(new Error("held by the test"));
      }
    );
    const failed = [
      await runOnce(connectionId, failing),
      await runOnce(connectionId),
    ];
    expect({ failed, held: await heldOf(connectionId) }).toStrictEqual({
      failed: [1, 0],
      held: [],
    });
  });

  it.each([
    { step: "claiming keys", pattern: takeKeysStatement },
    { step: "deleting rows", pattern: deleteItemsStatement },
    { step: "deleting the source", pattern: placeGoneStatement },
  ])(
    "reads a restored place afresh when picked during $step",
    async ({ pattern }) => {
      const library = await pickedLibrary();
      const { admin, connectionId, docs, plan, notes } = library;
      await settle(connectionId);
      await pick(admin, connectionId, []);
      let restored = false;
      await runOnce(
        connectionId,
        interleaving({ pattern, bound: connectionId }, async () => {
          vi.useRealTimers();
          await pick(admin, connectionId, [docs]);
          restored = true;
          vi.useFakeTimers({ toFake: ["Date"], now: clockAt() });
          await runSync(env);
        })
      );
      await settle(connectionId);
      expect({
        restored,
        found: await foundBy(library, { plan, notes }),
      }).toStrictEqual({ restored: true, found: { plan: true, notes: true } });
    }
  );
});
