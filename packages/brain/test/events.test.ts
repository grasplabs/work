// Events (events.ts, GRA-1763), at the store's own boundary: kept in the
// shared store alone, once per key and team, and an item only as a hash,
// so nothing readable of it is kept; a tag an erasure closed takes no
// later event until none could still arrive; and a call under another of
// the host's keys drops everything made under the old one. An export holds
// neither events nor closed tags: events are short-lived activity, and
// restoring one could bring back an erased person's; and a restore of an
// export clears neither, so an erasure still holds through it. Their
// expiry on the host's clock is core's test
// (apps/core/test/brain-events.test.ts).
import { eventsKeptMs } from "@grasp-os/brain/contract";
import type { NewEvent } from "@grasp-os/brain/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { tagsPerStatement } from "../src/events.ts";
import { exportSettled, tick } from "./export-reads.ts";
import type { Store } from "./export-reads.ts";
import { copyOf, restore } from "./store-copy.ts";
import type { Copy } from "./store-copy.ts";

const shared = (): Store => env.BRAIN_STORE.getByName("brain");

/** The SHA-256 of `text`, in hex. */
const sha256 = async (text: string): Promise<string> =>
  [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
    ),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

/** What `call` answered, or its error's message. */
const outcome = async (call: () => Promise<unknown>): Promise<unknown> => {
  try {
    return await call();
  } catch (error) {
    return { refused: error instanceof Error ? error.message : String(error) };
  }
};

/** The events the shared store keeps for `team`: team, step and item. */
const keptFor = async (team: string) =>
  await runInDurableObject(shared(), (_instance, state) =>
    state.storage.sql
      .exec(
        "SELECT team, step, item FROM events WHERE team = ? ORDER BY row",
        team
      )
      .toArray()
  );

/** An id of the host's key, as it names one: 64 hex digits. */
const keyId = "a".repeat(64);

/** A tag of who took a step, as the host makes one: 64 hex digits. */
const aTag = (): string => crypto.randomUUID().replaceAll("-", "").repeat(2);

/**
 * A person's erasure in the shared store, of someone with no card, with
 * the events under `who` (their tag in one team), made under `under`.
 */
const erasedTags = async (
  who: string | string[],
  under = keyId
): Promise<void> => {
  await shared().erasePersonShared({
    person: `person-${crypto.randomUUID()}`,
    identifiers: [],
    reason: "person_erased",
    events: { keyId: under, who: typeof who === "string" ? [who] : who },
  });
};

/** How many working rows of erasures' event tags the shared store keeps. */
const workingTags = async (): Promise<number> =>
  await runInDurableObject(
    shared(),
    (_instance, state) =>
      state.storage.sql
        .exec<{ rows: number }>(
          "SELECT count(*) AS rows FROM person_erasure_events"
        )
        .one().rows
  );

/**
 * Where a held ledger write is (`ledgerHeld`): a plain object both sides
 * poll, so no promise is settled from another request's context.
 */
interface Hold {
  entered: boolean;
  released: boolean;
}

/** Waits until `ready` says so, polling, at most 10 s. */
const until = async (ready: () => boolean): Promise<void> => {
  for (let look = 0; !ready(); look += 1) {
    if (look === 1000) {
      throw new Error("Waited 10 s");
    }
    // oxlint-disable-next-line no-await-in-loop -- until it is ready
    await scheduler.wait(10);
  }
};

/**
 * The shared store's ledger writes held: a write of the entry whose key
 * ends in `held` marks `hold.entered` and waits until `hold.released`;
 * every other goes through. Each write's last body, by its key, in
 * `bodies`.
 */
const ledgerHeld = async (
  held: string,
  hold: Hold,
  bodies: Map<string, string>
): Promise<void> => {
  const bucket = env.BRAIN_OBJECTS;
  await runInDurableObject(shared(), (instance) => {
    const objectEnv: unknown = Reflect.get(instance, "env");
    if (typeof objectEnv !== "object" || objectEnv === null) {
      throw new TypeError("The store has no env");
    }
    Reflect.set(instance, "env", {
      ...objectEnv,
      BRAIN_OBJECTS: new Proxy(bucket, {
        get: (target, name): unknown =>
          name === "put"
            ? async (key: string, body: string) => {
                if (key.endsWith(held)) {
                  hold.entered = true;
                  await until(() => hold.released);
                }
                bodies.set(key, body);
                return await target.put(key, body);
              }
            : Reflect.get(target, name, target),
      }),
    });
  });
};

/** The keys of the person erasures the shared store hasn't confirmed, oldest first. */
const unconfirmed = async (): Promise<string[]> =>
  await runInDurableObject(shared(), (_instance, state) =>
    state.storage.sql
      .exec<{ key: string }>(
        "SELECT key FROM erasures WHERE kind = 'person' AND confirmed = 0 ORDER BY key"
      )
      .toArray()
      .map(({ key }) => key)
  );

/** The shared store's ledger writes failing (`broken`), or working again. */
const ledgerBroken = async (broken: boolean): Promise<void> => {
  const bucket = env.BRAIN_OBJECTS;
  await runInDurableObject(shared(), (instance) => {
    const objectEnv: unknown = Reflect.get(instance, "env");
    if (typeof objectEnv !== "object" || objectEnv === null) {
      throw new TypeError("The store has no env");
    }
    Reflect.set(instance, "env", {
      ...objectEnv,
      BRAIN_OBJECTS: broken
        ? new Proxy(bucket, {
            get: (target, name): unknown =>
              name === "put"
                ? async () => {
                    await Promise.resolve();
                    throw new Error("Broken by the test");
                  }
                : Reflect.get(target, name, target),
          })
        : bucket,
    });
  });
};

/** The steps of the events the shared store keeps for `team`, in order. */
const stepsFor = async (team: string): Promise<unknown[]> => {
  const rows = await keptFor(team);
  return rows.map(({ step }) => step);
};

const eventOf = (
  team: string,
  step: string,
  key = crypto.randomUUID(),
  who = "0".repeat(64)
) =>
  ({
    key,
    team,
    step,
    system: "crm",
    writes: false,
    item: null,
    who,
    at: new Date().toISOString(),
  }) satisfies NewEvent;

/** Every file of the done export `id`, its manifest first, as text. */
const exportTextOf = async (id: string): Promise<string> => {
  const manifest =
    (await shared().exportFile({ id, file: "manifest.json" })) ?? "";
  const { parts } = z
    .object({ parts: z.array(z.object({ file: z.string() })) })
    .parse(JSON.parse(manifest));
  const texts = [manifest];
  for (const { file } of parts) {
    // oxlint-disable-next-line no-await-in-loop -- a part at a time
    texts.push((await shared().exportFile({ id, file })) ?? "");
  }
  return texts.join("\n");
};

/** Ticks the shared store until its restore of `id` no longer runs: its state. */
const restoredState = async (id: string): Promise<string | undefined> => {
  for (let ticks = 0; ticks < 20; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    await tick(shared());
    // oxlint-disable-next-line no-await-in-loop -- a tick at a time
    const status = await shared().restoreStatus(id);
    if (status?.state !== "running") {
      return status?.state;
    }
  }
  return "running";
};

describe("events", () => {
  /** The shared store before any test added to it: empty. */
  let empty: Copy = { tables: [], others: [] };

  beforeAll(async () => {
    empty = await copyOf(shared());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("closes retired teams to late drains, even across a key rotation", async () => {
    const retired = `team:${crypto.randomUUID()}`;
    const live = `team:${crypto.randomUUID()}`;
    const events = [eventOf(retired, "read"), eventOf(live, "send")];
    await shared().addEvents({ keyId, events });
    await shared().retireEventTeams([retired]);
    await shared().retireEventTeams([retired]);
    await expect(keptFor(retired)).resolves.toStrictEqual([]);
    await expect(keptFor(live)).resolves.toHaveLength(1);
    await shared().addEvents({ keyId: aTag(), events });
    await expect(keptFor(retired)).resolves.toStrictEqual([]);
    await expect(keptFor(live)).resolves.toHaveLength(1);
  });

  it("are kept once per key and team, and only by the shared store", async () => {
    const sales = `team:${crypto.randomUUID()}`;
    const finance = `team:${crypto.randomUUID()}`;
    const key = crypto.randomUUID();
    const twice = [eventOf(sales, "deals.update", key)];
    await shared().addEvents({ keyId, events: twice });
    await shared().addEvents({
      keyId,
      events: [...twice, eventOf(finance, "deals.update", key)],
    });
    const own = env.BRAIN_STORE.getByName(`person:${crypto.randomUUID()}`);
    const refused = {
      refused: "The Brain refused it: only the shared store takes this",
    };

    expect({
      sales: await keptFor(sales),
      finance: await keptFor(finance),
      ownAdd: await outcome(async () => {
        await own.addEvents({ keyId, events: twice });
      }),
      ownExpiry: await outcome(async () => {
        await own.expireEvents();
      }),
      ownRoutines: await outcome(async () => await own.observedRoutines()),
    }).toStrictEqual({
      sales: [{ team: sales, step: "deals.update", item: null }],
      finance: [{ team: finance, step: "deals.update", item: null }],
      ownAdd: refused,
      ownExpiry: refused,
      ownRoutines: refused,
    });
  });

  it("keep an item only by its hash: an ID as its system names it is refused, nothing kept", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const hashed = await sha256("invoice-7");
    const readable = await outcome(async () => {
      await shared().addEvents({
        keyId,
        events: [{ ...eventOf(team, "invoice.read"), item: "invoice-7" }],
      });
    });
    await shared().addEvents({
      keyId,
      events: [{ ...eventOf(team, "invoice.read"), item: hashed }],
    });

    expect({
      readable: readable !== undefined,
      kept: await keptFor(team),
    }).toStrictEqual({
      readable: true,
      kept: [{ team, step: "invoice.read", item: hashed }],
    });
  });

  it("take no event under a tag an erasure closed, as a drain that read a person's teams before their erasure would add one after it", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const [erased, other] = [aTag(), aTag()];
    await shared().addEvents({
      keyId,
      events: [
        eventOf(team, "deals.update", undefined, erased),
        eventOf(team, "deals.read", undefined, other),
      ],
    });
    await erasedTags(erased);
    // The late write: the same person's step, made from teams read
    // before the erasure.
    await shared().addEvents({
      keyId,
      events: [
        eventOf(team, "deals.late", undefined, erased),
        eventOf(team, "deals.late", undefined, other),
      ],
    });

    await expect(stepsFor(team)).resolves.toStrictEqual([
      "deals.read",
      "deals.late",
    ]);
  });

  it("expires person tags after 90 days while retired teams stay closed", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const retired = `team:${crypto.randomUUID()}`;
    await shared().retireEventTeams([retired]);
    // Exercise pruning even for permanent tags stored with an old closure time.
    await runInDurableObject(shared(), (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE closed_event_tags SET at = ? WHERE who = ?",
        Date.now(),
        `group:${retired}`
      );
    });
    const erased = aTag();
    await erasedTags(erased);
    const later = Date.now() + eventsKeptMs + 60_000;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(later);
    await shared().expireEvents();
    await shared().addEvents({
      keyId,
      events: [
        eventOf(team, "deals.update", undefined, erased),
        eventOf(retired, "deals.update", undefined, erased),
      ],
    });

    await expect(stepsFor(retired)).resolves.toStrictEqual([]);
    await expect(stepsFor(team)).resolves.toStrictEqual(["deals.update"]);
  });

  it("drop every event and closed tag made under another of the host's keys before a call under a new one", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const [kept, closed] = [aTag(), aTag()];
    await shared().addEvents({
      keyId,
      events: [eventOf(team, "deals.old", undefined, kept)],
    });
    await erasedTags(closed);
    const before = await keptFor(team);
    await shared().addEvents({
      keyId: "b".repeat(64),
      events: [eventOf(team, "deals.new", undefined, closed)],
    });

    expect({
      before: before.map(({ step }) => step),
      after: await stepsFor(team),
    }).toStrictEqual({ before: ["deals.old"], after: ["deals.new"] });
  });

  it("are never in an export, and a restore of one clears neither them nor the tags an erasure closed", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const [kept, closed] = [aTag(), aTag()];
    const step = `marker.${crypto.randomUUID().slice(0, 8)}`;
    const source = `test:${crypto.randomUUID()}`;
    // An export of the company's content, taken before any event.
    await restore(shared(), empty);
    await shared().addSource({
      source,
      change: crypto.randomUUID(),
      text: "The company's handbook",
      access: { kind: "audience", group: "company" },
    });
    const { id: before } = await shared().startExport("test");
    await exportSettled(shared, before);
    // The store's storage lost, then events kept and a tag closed, then
    // that export restored.
    await restore(shared(), empty);
    await shared().addEvents({
      keyId,
      events: [eventOf(team, step, undefined, kept)],
    });
    await erasedTags(closed);
    await shared().startRestore(before, "test");
    const restored = await restoredState(before);
    await shared().addEvents({
      keyId,
      events: [eventOf(team, "deals.late", undefined, closed)],
    });
    // An export of the store now, events and a closed tag in it.
    const { id: after } = await shared().startExport("test");
    await exportSettled(shared, after);
    const exported = await exportTextOf(after);

    expect({
      restored,
      source: await shared().keyState(source),
      steps: await stepsFor(team),
      exported: [step, kept, closed].filter((part) => exported.includes(part)),
    }).toStrictEqual({
      restored: "done",
      source: "held",
      steps: [step],
      exported: [],
    });
  });

  it("stay erased through a restore of the store's storage to before the erasure: the replay takes the person's events again and closes their tag", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const [erased, other] = [aTag(), aTag()];
    await shared().addEvents({
      keyId,
      events: [
        eventOf(team, "deals.update", undefined, erased),
        eventOf(team, "deals.read", undefined, other),
      ],
    });
    const before = await copyOf(shared());
    await erasedTags(erased);
    // An older copy of the storage comes back: the store replays the
    // ledger as it starts.
    await restore(shared(), before);
    await shared().addEvents({
      keyId,
      events: [
        eventOf(team, "deals.late", undefined, erased),
        eventOf(team, "deals.late", undefined, other),
      ],
    });

    await expect(stepsFor(team)).resolves.toStrictEqual([
      "deals.read",
      "deals.late",
    ]);
  });

  it("leave nothing of an erased person after a restore to before a rotation of the host's key: the replay drops what the old key made", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const [oldTag, newTag, other] = [aTag(), aTag(), aTag()];
    const rotated = "c".repeat(64);
    // The person's and a colleague's events under the key before.
    await shared().addEvents({
      keyId,
      events: [
        eventOf(team, "deals.update", undefined, oldTag),
        eventOf(team, "deals.read", undefined, other),
      ],
    });
    const before = await copyOf(shared());
    // The key rotated, then the person erased under the new one: their old
    // tag is one no erasure can compute any more.
    await shared().addEvents({
      keyId: rotated,
      events: [eventOf(team, "deals.new", undefined, other)],
    });
    await erasedTags(newTag, rotated);
    await restore(shared(), before);
    const replayed = await stepsFor(team);
    await shared().addEvents({
      keyId: rotated,
      events: [
        eventOf(team, "deals.late", undefined, newTag),
        eventOf(team, "deals.kept", undefined, other),
      ],
    });

    expect({ replayed, after: await stepsFor(team) }).toStrictEqual({
      replayed: [],
      after: ["deals.kept"],
    });
  });

  it("erase as many tags as the company has teams, past what one statement binds, keep none of them once the erasure is written, and replay them all after a restore", async () => {
    const team = `team:${crypto.randomUUID()}`;
    // Past what one statement binds twice over: as one list, more than
    // Durable Object SQLite's 2 MB string.
    const tags = Array.from({ length: tagsPerStatement * 2 + 2 }, () => aTag());
    const first = tags[0] ?? "";
    const last = tags.at(-1) ?? "";
    await shared().addEvents({
      keyId,
      events: [
        eventOf(team, "deals.first", undefined, first),
        eventOf(team, "deals.last", undefined, last),
      ],
    });
    const before = await copyOf(shared());
    await erasedTags(tags);
    const left = await workingTags();
    await restore(shared(), before);
    await shared().addEvents({
      keyId,
      events: [
        eventOf(team, "deals.late", undefined, first),
        eventOf(team, "deals.late", undefined, last),
      ],
    });

    expect({ left, steps: await stepsFor(team) }).toStrictEqual({
      left: 0,
      steps: [],
    });
  });

  it("keep an erasure's tags until its ledger entry is written, and write them from those when the first write failed", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const erased = aTag();
    await shared().addEvents({
      keyId,
      events: [eventOf(team, "deals.update", undefined, erased)],
    });
    const before = await copyOf(shared());
    await ledgerBroken(true);
    let failed: unknown;
    try {
      await erasedTags(erased);
    } catch (error) {
      failed = error instanceof Error ? error.message : error;
    } finally {
      await ledgerBroken(false);
    }
    const whileUnwritten = await workingTags();
    // The tick writes the entry the erasure couldn't, from those rows.
    await tick(shared());
    const written = await workingTags();
    await restore(shared(), before);
    await shared().addEvents({
      keyId,
      events: [eventOf(team, "deals.late", undefined, erased)],
    });

    expect({
      failed,
      whileUnwritten,
      written,
      steps: await stepsFor(team),
    }).toStrictEqual({
      failed: "The Brain could not record the erasure: erase it again",
      whileUnwritten: 1,
      written: 0,
      steps: [],
    });
  });

  it("keep a retried erasure's events in its ledger entry when the retry confirms it while the tick waits on an earlier one", async () => {
    const team = `team:${crypto.randomUUID()}`;
    const [tagA, tagB] = [aTag(), aTag()];
    const [annaId, benId] = [
      `person-${crypto.randomUUID()}`,
      `person-${crypto.randomUUID()}`,
    ];
    const erase = async (person: string, who: string) => {
      await shared().erasePersonShared({
        person,
        identifiers: [],
        reason: "person_erased",
        events: { keyId, who: [who] },
      });
    };
    await shared().addEvents({
      keyId,
      events: [
        eventOf(team, "deals.anna", undefined, tagA),
        eventOf(team, "deals.ben", undefined, tagB),
      ],
    });
    const before = await copyOf(shared());
    // Both erasures recorded, neither written to the ledger.
    await ledgerBroken(true);
    for (const [person, tag] of [
      [annaId, tagA],
      [benId, tagB],
    ] as const) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one erasure at a time
        await erase(person, tag);
      } catch {
        // Recorded, its entry not written: the tick or a retry writes it.
      }
    }
    const [annaKey = "", benKey = ""] = await unconfirmed();
    const owed = await shared().workOverview();
    // The tick takes both, and waits on Anna's write; meanwhile Ben's
    // erasure is retried and written; then Anna's write goes on.
    const hold: Hold = { entered: false, released: false };
    const bodies = new Map<string, string>();
    await ledgerHeld(annaKey, hold, bodies);
    const ticking = tick(shared());
    await until(() => hold.entered);
    await erase(benId, tagB);
    hold.released = true;
    await ticking;
    await ledgerBroken(false);
    const benBody = [...bodies].find(([key]) => key.endsWith(benKey))?.[1];
    await restore(shared(), before);
    await shared().addEvents({
      keyId,
      events: [
        eventOf(team, "deals.late", undefined, tagA),
        eventOf(team, "deals.late", undefined, tagB),
      ],
    });

    expect({
      owed: owed.erasures.person.unwritten,
      benBody: benBody?.includes(tagB),
      steps: await stepsFor(team),
    }).toStrictEqual({ owed: 2, benBody: true, steps: [] });
  });
});
