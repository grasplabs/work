import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { eraseSource } from "../src/brain/index.ts";
import { runSync, syncForStaff } from "../src/brain/sync.ts";
import { appliedOf } from "./brain-sync-libraries-world.ts";
import { oneDrivePages, run } from "./brain-sync-outbox.ts";
import {
  clockAt,
  connectMicrosoft,
  finds,
  idp,
  later,
  markerOf,
  pollMs,
  setUpTime,
} from "./brain-sync-world.ts";
import { countingBinds } from "./counting-binds.ts";
import { mockIdpWith } from "./idp.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { signedInApi } from "./sign-in.ts";

mockIdpWith(idp);

const readers = [{ kind: "tenant", id: acmeTenant }];

describe("applying OneDrive pages", setUpTime, () => {
  it("applies additions once across budget stops and removes lost readers before adding anything", async () => {
    const [owner, colleague] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    await connectMicrosoft(colleague);
    const { box, offer, connectionId } = await oneDrivePages(owner);
    const old = { id: "old", text: markerOf() };
    const fresh = { id: "fresh", text: markerOf(), readers };
    offer([{ ...old, readers }]);
    await run(box);
    await expect(finds(colleague.userId, old.text)).resolves.toBeTruthy();
    offer([fresh, old]);
    const both: number[] = [];
    // Retry the same page with one more call each time. The budget can
    // expire between any Brain write and the statement that records it.
    for (let left = 5; left < 40; left += 1) {
      later(pollMs);
      vi.useFakeTimers({ toFake: ["Date"], now: clockAt() });
      try {
        // oxlint-disable-next-line no-await-in-loop -- one interruption at a time
        await runSync(box.given, { left });
      } finally {
        vi.useRealTimers();
      }
      // oxlint-disable-next-line no-await-in-loop -- check visibility after every interruption
      const visible = await Promise.all([
        finds(colleague.userId, old.text),
        finds(colleague.userId, fresh.text),
      ]);
      if (visible.every(Boolean)) {
        both.push(left);
      }
      if (box.acks.done.length === 2) {
        break;
      }
    }
    await run(box);
    const { connections } = await syncForStaff(box.given);
    expect({
      both,
      old: await finds(colleague.userId, old.text),
      fresh: await finds(colleague.userId, fresh.text),
      owner: await finds(owner.userId, old.text),
      applied: await appliedOf(connectionId),
      errors: connections.flatMap((row) => row.error ?? []),
    }).toStrictEqual({
      both: [],
      old: false,
      fresh: true,
      owner: true,
      applied: [
        { feed: "drive", added: 1, changed: 0, removed: 0, skipped: 0 },
        { feed: "drive", added: 2, changed: 0, removed: 1, skipped: 0 },
      ],
      errors: [],
    });
  });

  it("adds a changed file again under its next key when the Brain erased the old one", async () => {
    const owner = await signedInApi(idp, "user");
    const { box, offer, connectionId } = await oneDrivePages(owner);
    const text = markerOf();
    offer([{ id: "memo", text }]);
    await run(box);
    const keyOf = async () =>
      await env.DB.prepare(
        "SELECT key FROM brain_sync_items WHERE connection_id = ? AND item_id = 'memo'"
      )
        .bind(connectionId)
        .first<string>("key");
    const key = await keyOf();
    await eraseSource(env, {
      source: { producer: "sync", id: key ?? "" },
      readers: { kind: "owner", personId: owner.userId },
      reason: "deleted",
    });
    const changed = markerOf();
    offer([{ id: "memo", text: changed, version: "v2" }]);
    await run(box);
    expect({
      changed: await finds(owner.userId, changed),
      replaced: (await keyOf()) !== key,
    }).toStrictEqual({ changed: true, replaced: true });
  });

  it("stays within D1's bind limit when reapplying a whole listing", async () => {
    const owner = await signedInApi(idp, "user");
    const { box, offer } = await oneDrivePages(owner);
    const files = Array.from({ length: 100 }, (_, i) => ({
      id: `f-${i}`,
      text: markerOf(),
    }));
    const { db, bound } = countingBinds();
    const given = { ...box.given, DB: db };
    const first = offer(files, [], { listing: true });
    await runSync(given, { left: 5000 });
    const second = offer(files, [], { listing: true });
    await runSync(given, { left: 5000 });
    expect(box.acks.done).toStrictEqual([first.id, second.id]);
    expect(Math.max(...bound)).toBeLessThanOrEqual(100);
  });

  it("reads on to a source's last page in one run", async () => {
    const owner = await signedInApi(idp, "user");
    const { box, offer } = await oneDrivePages(owner);
    const texts = [markerOf(), markerOf(), markerOf()];
    // Connect reads the next page when core asks again, the one before settled.
    const offersFrom = (at: number): void => {
      box.afterNextAnswer(async () => {
        const text = texts[at];
        if (text !== undefined) {
          const more = at + 1 < texts.length;
          offer([{ id: `f-${at}`, text }], [], { more });
          offersFrom(at + 1);
        }
        await Promise.resolve();
      });
    };
    offersFrom(0);
    await run(box);
    expect({
      asked: box.named.length,
      settled: box.acks.done.length,
      found: await Promise.all(
        texts.map(async (text) => await finds(owner.userId, text))
      ),
    }).toStrictEqual({ asked: 3, settled: 3, found: [true, true, true] });
  });

  it("starts no other round once the clock's next minute has come", async () => {
    const owner = await signedInApi(idp, "user");
    const { box, offer } = await oneDrivePages(owner);
    // A source with no end, each of whose pages takes 25 s to read.
    const offersOn = (): void => {
      box.afterNextAnswer(async () => {
        vi.setSystemTime(Date.now() + 25_000);
        offer([{ id: crypto.randomUUID(), text: markerOf() }], [], {
          more: true,
        });
        offersOn();
        await Promise.resolve();
      });
    };
    offersOn();
    await run(box);
    expect(box.acks.done).toHaveLength(3);
  });

  it("applies the pages of a run that began with a minute of other work", async () => {
    const owner = await signedInApi(idp, "user");
    const { box, offer } = await oneDrivePages(owner);
    offer([{ id: "memo", text: markerOf() }]);
    box.afterNextListing(async () => {
      vi.setSystemTime(Date.now() + pollMs + 1);
      await Promise.resolve();
    });
    await run(box);
    expect(box.acks.done).toHaveLength(1);
  });

  it("leaves the pages it has no time for to the next run", async () => {
    const owner = await signedInApi(idp, "user");
    const { box, offer } = await oneDrivePages(owner);
    for (let page = 0; page < 6; page += 1) {
      offer([{ id: `f-${page}`, text: markerOf() }]);
    }
    // Every page's content takes a minute to read.
    const given = {
      ...box.given,
      CONNECT: new Proxy(box.given.CONNECT, {
        get: (target, name): unknown => {
          if (name === "readSyncContent") {
            vi.setSystemTime(Date.now() + pollMs);
          }
          return Reflect.get(target, name);
        },
      }),
    };
    await run({ ...box, given });
    const first = box.acks.done.length;
    await run({ ...box, given });
    await run({ ...box, given });
    expect({
      first,
      all: box.acks.done.length,
      failed: box.acks.failed,
    }).toStrictEqual({ first: 2, all: 6, failed: [] });
  });
});
