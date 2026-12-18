// The check a store passes as it first opens (open-check.ts): a store
// holding a version with no subject, which an erasure finds sources by,
// however it came to (an older release, a start cut off, damage). Its
// erasures would pass those versions by and be reported done, so it fails
// every call but its overview, staff's erasure lookup (`unavailable`) and
// its person's erasure whole, until its storage is replaced: nothing is
// filled in, and no call made again mends it.
import type { Access, PersonReader } from "@grasp-os/brain-next/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { fileGraceMs, storeUnsupported } from "../src/contract.ts";
import type { Store } from "./export-reads.ts";
import { copyOf, kill, restore } from "./store-copy.ts";
import type { Copy } from "./store-copy.ts";

const shared = (): Store => env.BRAIN_STORE.getByName("brain");
const own = (person: string): Store =>
  env.BRAIN_STORE.getByName(`person:${person}`);

/** How a call ended: its answer, or the words it was refused with. */
const outcome = async (
  call: Promise<unknown>
): Promise<{ answered: unknown } | { refused: string }> => {
  try {
    return { answered: await call };
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) };
  }
};

/**
 * `sources` left with no subject and the store's record of its check
 * gone, as a store a release before migration 0006 kept would open, and
 * the store started again.
 */
const asBeforeSubjects = async (
  store: Store,
  sources: readonly string[]
): Promise<void> => {
  await runInDurableObject(store, (_instance, state) => {
    state.storage.transactionSync(() => {
      for (const source of sources) {
        state.storage.sql.exec(
          "DELETE FROM source_subjects WHERE source = ?",
          source
        );
      }
      state.storage.kv.delete("brain.checked");
    });
  });
  await kill(store);
};

/** How many of `store`'s work items are marked running, as a cut-off start leaves them. */
const running = async (store: Store, mark = false): Promise<number> =>
  await runInDurableObject(store, (_instance, state) => {
    if (mark) {
      state.storage.sql.exec("UPDATE work_items SET running = 1");
    }
    return state.storage.sql
      .exec("SELECT 1 FROM work_items WHERE running = 1")
      .toArray().length;
  });

/** The sources of `store` with no subject, and whether it recorded a check. */
const leftUnfilled = async (
  store: Store
): Promise<{ unfilled: string[]; checked: boolean }> =>
  await runInDurableObject(store, (_instance, state) => ({
    unfilled: state.storage.sql
      .exec<{ source: string }>(
        `SELECT DISTINCT source FROM source_versions
        WHERE source NOT IN (SELECT source FROM source_subjects)
        ORDER BY source`
      )
      .toArray()
      .map(({ source }) => source),
    checked: state.storage.kv.get("brain.checked") !== undefined,
  }));

const sha256 = async (text: string): Promise<string> =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
    ),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/** The record of `person`'s erasure moved back past the grace, as time passing would. */
const aGraceLater = async (person: string): Promise<void> => {
  const key = `people/${await sha256(person)}/erased`;
  const record = await env.BRAIN_OBJECTS.get(key);
  const { reason, at } = z
    .object({ reason: z.string(), at: z.number() })
    .parse(JSON.parse((await record?.text()) ?? "null"));
  await env.BRAIN_OBJECTS.put(
    key,
    JSON.stringify({ reason, at: at - fileGraceMs - 1 })
  );
};

describe("a store's check as it first opens", () => {
  let empty: Copy;

  beforeAll(async () => {
    empty = await copyOf(shared());
  });

  it("fails every call of a company store holding a version no subject reaches, erasures included, answers staff's lookup unavailable, alike when made again and after each start, until its storage is replaced", async () => {
    await restore(shared(), empty);
    const access: Access = { kind: "audience", group: "company" };
    const reader: PersonReader = { person: "reader", groups: ["company"] };
    const [old, current] = ["unchecked:old", "unchecked:current"];
    for (const source of [old, current]) {
      // oxlint-disable-next-line no-await-in-loop -- one add at a time
      await shared().addSource({
        source,
        change: "1",
        text: `Words of ${source}.`,
        access,
      });
    }
    // Work an earlier instance had under way, cut off: left as it was.
    const marked = await running(shared(), true);
    await asBeforeSubjects(shared(), [old]);

    const calls = async () => {
      const read = await outcome(
        shared().readVersion({ source: current, version: 1, reader })
      );
      const erase = await outcome(
        shared().eraseSource({ source: old, reason: "deleted" })
      );
      const status = await outcome(shared().erasureStatus({ source: old }));
      // Staff's actions answer as while the ledger can't be read: applied
      // nothing.
      const staff = await Promise.all([
        shared().reembed(),
        shared().requeueWork(1),
        shared().rebuildWords(),
      ]);
      const { ledgerReplay } = await shared().workOverview();
      return { read, erase, status, staff, replay: ledgerReplay };
    };
    const first = await calls();
    // Made again at once, and after a start: answered alike, read from
    // nothing new.
    const retried = await calls();
    await kill(shared());
    const again = await calls();
    const left = await leftUnfilled(shared());
    const stillRunning = await running(shared());
    // Its storage deleted and a current export restored, here none: it
    // answers again.
    await restore(shared(), empty);
    const replaced = await outcome(
      shared().readVersion({ source: current, version: 1, reader })
    );

    const refused = { refused: storeUnsupported };
    const refusedAll = {
      read: refused,
      erase: refused,
      // Staff's lookup answers as while the ledger can't be read: never
      // from a record erasures may have passed by, and never a failure.
      status: { answered: { state: "unavailable" } },
      staff: ["unavailable", "unavailable", "unavailable"],
      replay: "unreadable",
    };
    expect(marked).toBeGreaterThan(0);
    expect({
      first,
      retried,
      again,
      left,
      stillRunning,
      replaced,
    }).toStrictEqual({
      first: refusedAll,
      retried: refusedAll,
      again: refusedAll,
      // Nothing filled in, nothing recorded as checked.
      left: { unfilled: [old], checked: false },
      stillRunning: marked,
      replaced: { answered: null },
    });
  });

  it("refuses a person's own store holding a version no subject reaches, and erases it whole", async () => {
    const person = crypto.randomUUID();
    const reader = { person, groups: [] };
    const source = "unchecked:mine";
    await own(person).addSource({
      source,
      change: "1",
      text: "Words of mine alone.",
      access: { kind: "owner", person },
    });
    await asBeforeSubjects(own(person), [source]);

    const read = await outcome(
      own(person).readVersion({ source, version: 1, reader })
    );
    const erase = await outcome(
      own(person).eraseSource({ source, reason: "deleted" })
    );
    // Its files are listed and deleted once the grace is over.
    await outcome(own(person).erasePerson({ person, reason: "person_erased" }));
    await aGraceLater(person);
    const erasedWhole = await outcome(
      own(person).erasePerson({ person, reason: "person_erased" })
    );
    const afterwards = await outcome(
      own(person).readVersion({ source, version: 1, reader })
    );

    const refused = { refused: storeUnsupported };
    expect({ read, erase, erasedWhole, afterwards }).toStrictEqual({
      read: refused,
      erase: refused,
      erasedWhole: { answered: undefined },
      afterwards: { answered: null },
    });
  });

  it("records the check of a store that passes it, also of one restored from a copy made before it", async () => {
    await restore(shared(), empty);
    const access: Access = { kind: "audience", group: "company" };
    const reader: PersonReader = { person: "reader", groups: ["company"] };
    const source = "checked:kept";
    await shared().addSource({
      source,
      change: "1",
      text: "Words that stay.",
      access,
    });
    const opened = await leftUnfilled(shared());
    // A copy of its storage from before the check holds no record of it:
    // it is checked again.
    await restore(shared(), { ...(await copyOf(shared())), kv: [] });
    const version = await shared().readVersion({ source, version: 1, reader });
    const restored = await leftUnfilled(shared());

    expect({ opened, text: version?.text, restored }).toStrictEqual({
      opened: { unfilled: [], checked: true },
      text: "Words that stay.",
      restored: { unfilled: [], checked: true },
    });
  });
});
