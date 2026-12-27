import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { runSync } from "../src/brain/sync/index.ts";
import { oneDrivePages, run } from "./brain-sync-outbox.ts";
import {
  connectMicrosoft,
  finds,
  idp,
  markerOf,
  setUpTime,
} from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { signedInApi } from "./sign-in.ts";

mockIdpWith(idp);

describe("a OneDrive deletion and a later return", setUpTime, () => {
  it("finishes interrupted removals, keeps unchanged files and accepts returning files under new keys", async () => {
    const [owner, colleague] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    await connectMicrosoft(colleague);
    const { box, offer, connectionId } = await oneDrivePages(owner);
    const own = { id: "private", text: markerOf() };
    const shared = {
      id: "shared",
      text: markerOf(),
      readers: [{ kind: "tenant", id: acmeTenant }],
    };
    const held = { id: "kept", text: markerOf() };
    offer([own, shared, held]);
    await run(box);
    const visible = async () =>
      await Promise.all([
        finds(owner.userId, own.text),
        finds(colleague.userId, shared.text),
        finds(owner.userId, held.text),
      ]);
    const before = await visible();
    const deletion = offer([held], [own.id, shared.id]);
    let stoppedBetween = false;
    for (
      let left = 6;
      left < 40 && !box.acks.done.includes(deletion.id);
      left += 1
    ) {
      // oxlint-disable-next-line no-await-in-loop -- stop at each boundary in order
      await runSync(box.given, { left });
      // oxlint-disable-next-line no-await-in-loop -- what each stop left
      const [ownLeft, sharedLeft] = await visible();
      if (ownLeft !== sharedLeft) {
        stoppedBetween = true;
      }
    }
    const removed = await visible();
    offer([own, { ...shared, version: "v2" }]);
    await run(box);
    const { results } = await env.DB.prepare(
      "SELECT item_id, generation FROM brain_sync_items WHERE connection_id = ? ORDER BY item_id"
    )
      .bind(connectionId)
      .all();
    expect({
      before,
      stoppedBetween,
      removed,
      returned: await visible(),
      results,
    }).toStrictEqual({
      before: [true, true, true],
      // Some run stopped with one of the two removed and the other not yet.
      stoppedBetween: true,
      removed: [false, false, true],
      returned: [true, true, true],
      results: [
        { item_id: "kept", generation: 1 },
        { item_id: "private", generation: 2 },
        { item_id: "shared", generation: 2 },
      ],
    });
  });
});
