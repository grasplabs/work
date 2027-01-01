import { sha256Hex } from "@grasp-os/shared/encoding";
import type {
  ClaimInput,
  Commit,
  Committed,
  Held,
} from "@grasp-os/shared/stores";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import type { Acting } from "../src/auth/identity.ts";
import { openStore } from "../src/data-stores/data-stores.ts";
import type { OpenStore } from "../src/data-stores/data-stores.ts";
import { StoreHost } from "../src/data-stores/host.ts";
import {
  defaultMaxAttempts,
  UnconfirmedDeliveryError,
} from "../src/platform/outbox-delivery.ts";
import type {
  OutboxConsumer,
  OutboxConsumers,
  OutboxEntry,
} from "../src/platform/outbox-delivery.ts";
import { storeOfNewApp } from "./app-stores.ts";
import { gatedConsumer } from "./gated-consumer.ts";
import { seedResourceRun } from "./runs.ts";
import { holdStoreAlarms } from "./store-alarms.ts";
import {
  applied,
  manifestHash,
  memberRoles,
  newRecordId,
  tablesManifest,
} from "./store-schemas.ts";

/** Who creates the stores these tests use: a builder of the organization. */
const builder: Acting = {
  userId: "ada",
  role: "builder",
  teams: [],
  staff: false,
};

// A data store's receipts and outbox (data-stores/data-store.ts), from the
// threat model in its header: what a mutation's attempts rely on to commit
// once, never late or stale, and to tell others what they committed exactly
// once. Each test makes stores of its own.

const dayMs = 24 * 60 * 60 * 1000;
const schemaHash = await manifestHash(tablesManifest("notes"));

const scope = {
  principal: "ada",
  resource: "notes-app",
  binding: "NOTES",
  contractId: "notes.create",
  contractVersion: 1,
  functionKind: "mutation",
} as const;

/** A new store with a `notes` table. */
const newStore = async (): Promise<OpenStore> => {
  const store = await openStore(env, await storeOfNewApp(env, builder));
  await store.applySchema(applied(tablesManifest("notes")));
  return store;
};

const objectOf = (store: OpenStore) => env.DATA_STORES.getByName(store.id);

/** The hash of `input`, as the caller hashes a mutation's normalized input. */
const hashOf = async (input: unknown): Promise<string> =>
  await sha256Hex(JSON.stringify(input));

/** A claim under `key`, for input `input`, of a call ending in a minute. */
const claimOf = async (
  key: string,
  input: unknown,
  more: Partial<Omit<ClaimInput, "storeId">> = {}
): Promise<Omit<ClaimInput, "storeId">> => ({
  scope,
  key: ["call", key],
  inputHash: await hashOf(input),
  runId: null,
  deadline: Date.now() + 60_000,
  ...more,
});

/** The receipt a claim must have taken. */
const heldBy = (claimed: { held: Held } | { outcome: Committed }): Held => {
  if (!("held" in claimed)) {
    throw new Error("The mutation had committed already");
  }
  return claimed.held;
};

/** A commit inserting one note titled `title`, under `receipt`. */
const insertOf = (
  receipt: Held,
  title: string,
  more: Partial<Omit<Commit, "storeId">> = {}
): Omit<Commit, "storeId"> => ({
  principal: { userId: "ada" },
  actor: { type: "person", userId: "ada" },
  roles: memberRoles,
  stagedAt: Date.now(),
  schemaHash,
  receipt,
  writes: [
    { op: "insert", id: newRecordId(), table: "notes", fields: { title } },
  ],
  ...more,
});

/** The store's rows of one internal table. */
const rowsOf = async (
  store: OpenStore,
  table: "sdk_records" | "sdk_change_outbox" | "sdk_mutation_receipts"
): Promise<Record<string, unknown>[]> =>
  await runInDurableObject(objectOf(store), (_instance, state) =>
    state.storage.sql.exec(`SELECT * FROM ${table} ORDER BY rowid`).toArray()
  );

/** The ID of the one receipt `store` keeps: its commit wrote it. */
const onlyReceiptOf = async (store: OpenStore): Promise<string> => {
  const [receipt, ...more] = await rowsOf(store, "sdk_mutation_receipts");
  if (receipt === undefined || more.length > 0) {
    throw new Error("The store keeps no receipt, or more than one");
  }
  return String(receipt.receipt_id);
};

/** A consumer that takes every entry, and keeps what it took. */
const taker =
  (taken: OutboxEntry[]): OutboxConsumer =>
  async (entry) => {
    taken.push(entry);
    return await Promise.resolve("delivered");
  };

/** A consumer that never takes an entry. */
const refusing: OutboxConsumer = async () => {
  await Promise.resolve();
  throw new Error("Down");
};

/** Runs `work` on the store's host, inside its object. */
const inHost = async <T>(
  store: OpenStore,
  work: (host: StoreHost) => Promise<T>
): Promise<T> =>
  await runInDurableObject(
    objectOf(store),
    async (_instance, state) => await work(new StoreHost(state, env))
  );

/**
 * Commits `commit` with `consumers` taking its intents, inside the object.
 * The drains are the test's own: `storage.setAlarm` is stubbed at the
 * storage boundary so the commit sets no alarm.
 */
const commitWith = async (
  store: OpenStore,
  commit: Omit<Commit, "storeId">,
  consumers: OutboxConsumers
): Promise<Committed> =>
  await runInDurableObject(objectOf(store), async (_instance, state) => {
    const setAlarm = vi.spyOn(state.storage, "setAlarm").mockResolvedValue();
    try {
      return await new StoreHost(state, env).commit(
        { ...commit, storeId: store.id },
        consumers
      );
    } finally {
      setAlarm.mockRestore();
    }
  });

describe("receipts", () => {
  it("commit once: a retry answers the outcome, and other input under the key is refused", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    const held = heldBy(await store.claim(await claimOf("k1", input)));
    const committed = await store.commit(insertOf(held, "Launch"));

    // The answer was lost; the caller retries under the same key.
    const retried = await store.claim(await claimOf("k1", input));
    expect(retried).toMatchObject({ outcome: committed });
    await expect(
      store.claim(await claimOf("k1", { title: "Other" }))
    ).rejects.toMatchObject({ code: "submission.key_conflict" });
    await expect(rowsOf(store, "sdk_records")).resolves.toHaveLength(1);
  });

  it("write nothing before the commit: an attempt that never commits leaves no receipt, and each has a seed of its own", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    const seedOf = async (): Promise<unknown> =>
      Reflect.get(await store.claim(await claimOf("k1", input)), "seed");
    const first = await seedOf();
    const again = await seedOf();
    expect({
      receipts: await rowsOf(store, "sdk_mutation_receipts"),
      alarm: await runInDurableObject(
        objectOf(store),
        async (_instance, state) => await state.storage.getAlarm()
      ),
      seeded: [first, again].every(
        (seed) => typeof seed === "string" && /^[0-9a-f]{64}$/u.test(seed)
      ),
      shared: first === again,
    }).toStrictEqual({
      receipts: [],
      alarm: null,
      seeded: true,
      shared: false,
    });
  });

  it("refuse other input under a key before its mutation commits too, at the commit of an attempt that ran beside it", async () => {
    const store = await newStore();
    const launch = heldBy(
      await store.claim(await claimOf("k1", { title: "Launch" }))
    );
    const other = heldBy(
      await store.claim(await claimOf("k1", { title: "Other" }))
    );
    await store.commit(insertOf(launch, "Launch"));
    await expect(store.commit(insertOf(other, "Other"))).rejects.toMatchObject({
      code: "submission.key_conflict",
    });
    await expect(
      store.claim(await claimOf("k1", { title: "Other" }))
    ).rejects.toMatchObject({ code: "submission.key_conflict" });
    await expect(rowsOf(store, "sdk_records")).resolves.toHaveLength(1);
  });

  it("don't cross callers, resources, bindings or contracts: the same key elsewhere is another receipt", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    const held = heldBy(await store.claim(await claimOf("k1", input)));
    await store.commit(insertOf(held, "Launch"));

    const elsewhere = await Promise.all(
      [
        { ...scope, principal: "grace" },
        { ...scope, resource: "crm-app" },
        { ...scope, binding: null },
        { ...scope, contractVersion: 2 },
      ].map(
        async (other) =>
          await store.claim(await claimOf("k1", input, { scope: other }))
      )
    );
    expect(elsewhere.every((claimed) => "held" in claimed)).toBeTruthy();
  });

  it("never let a commit use a receipt its principal didn't claim", async () => {
    const store = await newStore();
    const held = heldBy(
      await store.claim(
        await claimOf("k1", {}, { scope: { ...scope, principal: "grace" } })
      )
    );
    await expect(store.commit(insertOf(held, "Taken"))).rejects.toMatchObject({
      code: "data.receipt_invalid",
    });
    await expect(rowsOf(store, "sdk_records")).resolves.toHaveLength(0);
  });

  it("commit one of two attempts of a submission, and answer the other with its outcome", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    // A resend while the first attempt still runs: both run.
    const first = heldBy(await store.claim(await claimOf("k1", input)));
    const resent = heldBy(await store.claim(await claimOf("k1", input)));
    const committed = await store.commit(insertOf(first, "Launch"));
    // The resend staged its own insert; it commits nothing of it.
    await expect(
      store.commit(insertOf(resent, "Launch"))
    ).resolves.toStrictEqual(committed);
    await expect(rowsOf(store, "sdk_records")).resolves.toHaveLength(1);
  });

  it("commit once when two attempts of a submission commit at once", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    const attempts = [
      heldBy(await store.claim(await claimOf("k1", input))),
      heldBy(await store.claim(await claimOf("k1", input))),
    ];
    const [one, other] = await Promise.all(
      attempts.map(async (held) => await store.commit(insertOf(held, "Launch")))
    );
    expect(other).toStrictEqual(one);
    await expect(rowsOf(store, "sdk_records")).resolves.toHaveLength(1);
    await expect(rowsOf(store, "sdk_mutation_receipts")).resolves.toHaveLength(
      1
    );
  });

  it("don't commit once the call's deadline passed, and let the next attempt commit once", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    const late = heldBy(
      await store.claim(
        await claimOf("k1", input, { deadline: Date.now() - 1 })
      )
    );
    await expect(store.commit(insertOf(late, "Launch"))).rejects.toMatchObject({
      code: "submission.deadline_passed",
    });
    await expect(rowsOf(store, "sdk_records")).resolves.toHaveLength(0);

    const next = heldBy(await store.claim(await claimOf("k1", input)));
    await store.commit(insertOf(next, "Launch"));
    await expect(rowsOf(store, "sdk_records")).resolves.toHaveLength(1);
  });

  it("commit an attempt whose object restarted while it ran, once", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    const held = heldBy(await store.claim(await claimOf("k1", input)));
    // A deploy restarts the object; the attempt runs on in core.
    await runInDurableObject(objectOf(store), (_instance, state) => {
      state.abort("restarted");
    }).catch(() => {});

    const reopened = await openStore(env, store.id);
    const committed = await reopened.commit(insertOf(held, "Launch"));
    // Its answer was lost too: the resend answers the outcome.
    await expect(
      reopened.claim(await claimOf("k1", input))
    ).resolves.toMatchObject({ outcome: committed });
    await expect(rowsOf(reopened, "sdk_records")).resolves.toHaveLength(1);
  });

  it("write nothing for an attempt killed after its claim, and commit its retry once", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    await store.claim(await claimOf("k1", input));
    // The attempt's isolate dies before it commits.
    await runInDurableObject(objectOf(store), (_instance, state) => {
      state.abort("killed");
    }).catch(() => {});

    const reopened = await openStore(env, store.id);
    const retry = heldBy(await reopened.claim(await claimOf("k1", input)));
    const committed = await reopened.commit(insertOf(retry, "Launch"));
    await expect(
      reopened.claim(await claimOf("k1", input))
    ).resolves.toMatchObject({
      outcome: committed,
    });
    await expect(rowsOf(reopened, "sdk_records")).resolves.toHaveLength(1);
  });

  it("keep a conflicted commit's receipt open, so the retry runs again", async () => {
    const store = await newStore();
    const setup = heldBy(await store.claim(await claimOf("setup", {})));
    const {
      inserted: [id = ""],
    } = await store.commit(insertOf(setup, "Draft"));
    const edit = heldBy(await store.claim(await claimOf("edit", { id })));
    await expect(
      store.commit({
        principal: { userId: "ada" },
        actor: { type: "person", userId: "ada" },
        roles: memberRoles,
        stagedAt: Date.now(),
        schemaHash,
        receipt: edit,
        writes: [
          {
            op: "patch",
            table: "notes",
            // A record that isn't there: the commit conflicts.
            id: newRecordId(),
            fields: { title: "X" },
          },
        ],
      })
    ).rejects.toMatchObject({ code: "data.conflict" });

    await expect(
      store.claim(await claimOf("edit", { id }))
    ).resolves.toHaveProperty("held");
  });

  it("commit a no-op's receipt, and still refuse it once what it read moved on", async () => {
    const store = await newStore();
    const setup = heldBy(await store.claim(await claimOf("setup", {})));
    const {
      inserted: [id = ""],
    } = await store.commit(insertOf(setup, "Rate"));
    const read = await store.generations(["notes"]);
    const check = async (key: string) =>
      await store.commit({
        principal: { userId: "ada" },
        actor: { type: "person", userId: "ada" },
        roles: memberRoles,
        stagedAt: Date.now(),
        schemaHash,
        receipt: heldBy(await store.claim(await claimOf(key, { id }))),
        readSet: read,
        writes: [],
      });

    const noop = await check("noop");
    await expect(
      store.claim(await claimOf("noop", { id }))
    ).resolves.toMatchObject({
      outcome: noop,
    });
    const bump = heldBy(await store.claim(await claimOf("bump", {})));
    await store.commit({
      principal: { userId: "ada" },
      actor: { type: "person", userId: "ada" },
      roles: memberRoles,
      stagedAt: Date.now(),
      schemaHash,
      receipt: bump,
      writes: [
        {
          op: "patch",
          table: "notes",
          id,
          fields: { title: "New" },
        },
      ],
    });
    await expect(check("stale")).rejects.toMatchObject({
      code: "data.reads_changed",
    });
  });

  it("order commits, and give each outcome its place", async () => {
    const store = await newStore();
    const first = await store.commit(
      insertOf(heldBy(await store.claim(await claimOf("a", {}))), "A")
    );
    const second = await store.commit(
      insertOf(heldBy(await store.claim(await claimOf("b", {}))), "B")
    );
    expect(second.commit).toBe(first.commit + 1);
  });
});

/** Sweeps `store`'s receipts as at `days` from now. */
const sweep = async (store: OpenStore, days: number) => {
  await inHost(store, async (host) => {
    await host.receipts.sweep(new Date(Date.now() + days * dayMs));
  });
};

describe("retention", () => {
  it("keep receipts their retention, then refuse their key as expired until the tombstone goes", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    await store.commit(
      insertOf(heldBy(await store.claim(await claimOf("k1", input))), "Launch")
    );

    await sweep(store, 29);
    await expect(
      store.claim(await claimOf("k1", input))
    ).resolves.toHaveProperty("outcome");
    // A retry within the retention extended nothing past the commit's.
    await sweep(store, 31);
    await expect(store.claim(await claimOf("k1", input))).rejects.toMatchObject(
      {
        code: "submission.expired",
      }
    );
    await sweep(store, 62);
    // Past every trace of the key, it is a new one.
    await expect(
      store.claim(await claimOf("k1", input))
    ).resolves.toHaveProperty("held");
  });

  it("keep a live run's receipts past their retention, without stalling the others", async () => {
    const store = await newStore();
    const workflow = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO workflow_resources (id, name, owner_id, created_at) VALUES (?, ?, 'ada', ?)"
    )
      .bind(workflow, `Saver ${workflow}`, Date.now())
      .run();
    const runId = await seedResourceRun({
      workflow,
      principal: "ada",
      status: "running",
      createdAt: Date.now(),
    });
    const input = { title: "Step" };
    await store.commit(
      insertOf(
        heldBy(await store.claim(await claimOf("step", input, { runId }))),
        "Step"
      )
    );
    await store.commit(
      insertOf(heldBy(await store.claim(await claimOf("call", input))), "Call")
    );

    await sweep(store, 31);
    await expect(
      store.claim(await claimOf("step", input, { runId }))
    ).resolves.toHaveProperty("outcome");
    await expect(
      store.claim(await claimOf("call", input))
    ).rejects.toMatchObject({
      code: "submission.expired",
    });
  });

  it("keep a receipt while its outbox owes an entry", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    const held = heldBy(await store.claim(await claimOf("k1", input)));
    await commitWith(
      store,
      insertOf(held, "Launch", {
        intents: [{ kind: "workflow.start", data: { run: "r1" } }],
      }),
      { "workflow.start": taker([]) }
    );
    await sweep(store, 31);
    await expect(
      store.claim(await claimOf("k1", input))
    ).resolves.toHaveProperty("outcome");
  });

  it("set the alarm once a receipt is kept", async () => {
    const store = await newStore();
    await store.commit(
      insertOf(heldBy(await store.claim(await claimOf("k1", {}))), "Launch")
    );
    const alarm = await runInDurableObject(
      objectOf(store),
      async (_instance, state) => await state.storage.getAlarm()
    );
    expect(alarm).toBeGreaterThan(Date.now() + 29 * dayMs);
  });
});

describe("outbox", () => {
  it("commits entries with the records and the receipt, once, and nothing with a failed commit", async () => {
    const store = await newStore();
    const consumers = { "workflow.start": taker([]) };
    const held = heldBy(await store.claim(await claimOf("k1", {})));
    const staged = await commitWith(
      store,
      insertOf(held, "Launch", {
        intents: [
          { kind: "workflow.start", data: { run: "r1" } },
          { kind: "workflow.start", data: { run: "r2" } },
        ],
      }),
      consumers
    );
    // A retry of the committed mutation stages nothing more.
    await commitWith(store, insertOf(held, "Launch"), consumers);

    const failing = heldBy(await store.claim(await claimOf("k2", {})));
    await expect(
      commitWith(
        store,
        insertOf(failing, "Lost", {
          intents: [{ kind: "workflow.start", data: { run: "r3" } }],
          writes: [
            {
              op: "insert",
              id: newRecordId(),
              table: "notes",
              fields: { title: "Lost" },
            },
            { op: "delete", table: "notes", id: newRecordId() },
          ],
        }),
        consumers
      )
    ).rejects.toMatchObject({ code: "data.conflict" });

    const entries = await rowsOf(store, "sdk_change_outbox");
    expect(entries.map(({ id }) => id)).toStrictEqual([
      `${await onlyReceiptOf(store)}:${staged.commit}:0`,
      `${await onlyReceiptOf(store)}:${staged.commit}:1`,
    ]);
    await expect(rowsOf(store, "sdk_records")).resolves.toHaveLength(1);
  });

  it("refuses an intent nothing takes before anything is written", async () => {
    const store = await newStore();
    const held = heldBy(await store.claim(await claimOf("k1", {})));
    // A deployment that takes starts only, as one rolled back past
    // sent events would.
    await expect(
      commitWith(
        store,
        insertOf(held, "Launch", {
          intents: [{ kind: "workflow.send_event", data: {} }],
        }),
        { "workflow.start": taker([]) }
      )
    ).rejects.toMatchObject({ code: "submission.intent_unsupported" });
    await expect(rowsOf(store, "sdk_records")).resolves.toHaveLength(0);
    await expect(rowsOf(store, "sdk_change_outbox")).resolves.toHaveLength(0);
  });

  it("answers a committed mutation's retry, though its intent's consumer has gone since", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    const held = heldBy(await store.claim(await claimOf("k1", input)));
    const committed = await commitWith(
      store,
      insertOf(held, "Launch", {
        intents: [{ kind: "workflow.start", data: {} }],
      }),
      { "workflow.start": taker([]) }
    );
    // Nothing in this deployment takes starts now.
    holdStoreAlarms();
    await expect(
      store.claim(await claimOf("k1", input))
    ).resolves.toMatchObject({
      outcome: committed,
    });
    await expect(store.commit(insertOf(held, "Launch"))).resolves.toMatchObject(
      committed
    );
  });

  it("hands entries over until taken, under the same ID, without committing again", async () => {
    const store = await newStore();
    const held = heldBy(await store.claim(await claimOf("k1", {})));
    const staged = await commitWith(
      store,
      insertOf(held, "Launch", {
        intents: [{ kind: "workflow.start", data: { run: "r1" } }],
      }),
      { "workflow.start": taker([]) }
    );
    const seen: string[] = [];
    let fail = true;
    const flaky: OutboxConsumer = async ({ id }) => {
      seen.push(id);
      if (fail) {
        throw new Error("Not now");
      }
      return await Promise.resolve("delivered");
    };
    const drain = async (at: number) => {
      await inHost(store, async (host) => {
        await host.outbox.drain(
          { "workflow.start": flaky },
          { now: new Date(at) }
        );
      });
    };

    await drain(Date.now());
    // Not handed over again before its backoff.
    await drain(Date.now());
    fail = false;
    await drain(Date.now() + dayMs);
    await drain(Date.now() + 2 * dayMs);

    expect(seen).toStrictEqual([
      `${await onlyReceiptOf(store)}:${staged.commit}:0`,
      `${await onlyReceiptOf(store)}:${staged.commit}:0`,
    ]);
    const [entry] = await rowsOf(store, "sdk_change_outbox");
    expect(entry).toMatchObject({ attempts: 1, undeliverable: null });
    expect(entry?.settled_at).not.toBeNull();
    await expect(rowsOf(store, "sdk_records")).resolves.toHaveLength(1);
  });

  it("hands each entry over once to drains running at once", async () => {
    const store = await newStore();
    const held = heldBy(await store.claim(await claimOf("k1", {})));
    const staged = await commitWith(
      store,
      insertOf(held, "Launch", {
        intents: [
          { kind: "workflow.start", data: { run: "r1" } },
          { kind: "workflow.start", data: { run: "r2" } },
        ],
      }),
      { "workflow.start": taker([]) }
    );
    const taken: string[] = [];
    const slow: OutboxConsumer = async ({ id }) => {
      taken.push(id);
      await scheduler.wait(20);
      return "delivered";
    };
    await inHost(store, async (host) => {
      await Promise.all([
        host.outbox.drain({ "workflow.start": slow }),
        host.outbox.drain({ "workflow.start": slow }),
      ]);
    });
    expect(taken.toSorted()).toStrictEqual([
      `${await onlyReceiptOf(store)}:${staged.commit}:0`,
      `${await onlyReceiptOf(store)}:${staged.commit}:1`,
    ]);
  });

  it("hands over what a commit starts at once, and keeps the gap between the alarm's rounds for a retry that starts nothing more", async () => {
    const store = await newStore();
    const held = heldBy(await store.claim(await claimOf("k1", {})));
    const commit = {
      ...insertOf(held, "Launch", {
        intents: [{ kind: "workflow.start" as const, data: { n: 1 } }],
      }),
      storeId: store.id,
    };
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now });
    let set: unknown[];
    try {
      set = await runInDurableObject(
        objectOf(store),
        async (_instance, state) => {
          await state.storage.deleteAlarm();
          // Recorded only, so none fires: the entry stays owed.
          const setAlarm = vi
            .spyOn(state.storage, "setAlarm")
            .mockResolvedValue();
          try {
            const host = new StoreHost(state, env);
            await host.commit(commit, { "workflow.start": taker([]) });
            await host.commit(commit, { "workflow.start": taker([]) });
            return setAlarm.mock.calls.flat();
          } finally {
            setAlarm.mockRestore();
          }
        }
      );
    } finally {
      vi.useRealTimers();
    }

    expect(set).toStrictEqual([now, now + 1000]);
  });

  it("leases each entry when its turn comes, so a drain started meanwhile hands none over again", async () => {
    const store = await newStore();
    const held = heldBy(await store.claim(await claimOf("k1", {})));
    const staged = await commitWith(
      store,
      insertOf(held, "Launch", {
        intents: Array.from({ length: 6 }, (_, n) => ({
          kind: "workflow.start" as const,
          data: { n },
        })),
      }),
      { "workflow.start": taker([]) }
    );
    const receiptId = await onlyReceiptOf(store);
    const ids = Array.from(
      { length: 6 },
      (_, n) => `${receiptId}:${staged.commit}:${n}`
    );
    // The drains' clock and their hand-overs' time limits are the test's
    // to move, so no lease runs out unless the test moves the clock past
    // it: a busy machine changes nothing here.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const first = gatedConsumer();
    const second = gatedConsumer();
    const timeoutMs = 1000;
    // Every drain started, to wait out however the test ends.
    const drains: Promise<void>[] = [];
    try {
      await inHost(store, async (host) => {
        const firstDrain = host.outbox.drain(
          { "workflow.start": first.consumer },
          { timeoutMs }
        );
        drains.push(firstDrain);
        // The first drain hands three entries over, one limit each: each
        // fails, and is put back for later.
        for (let n = 0; n < 3; n += 1) {
          // oxlint-disable-next-line no-await-in-loop -- one after the other
          await first.entered(n);
          // oxlint-disable-next-line no-await-in-loop -- one after the other
          await vi.advanceTimersByTimeAsync(timeoutMs);
        }
        // Its fourth hand-over is going, all but done: that entry's lease,
        // taken when its turn came, holds yet; one taken as the drain
        // started (two limits long) would have run out about two limits ago.
        await first.entered(3);
        await vi.advanceTimersByTimeAsync(timeoutMs - 1);
        // Another drain starts meanwhile, and is handing over the first
        // entry it finds due when the first drain's hand-over runs out.
        const secondDrain = host.outbox.drain(
          { "workflow.start": second.consumer },
          { timeoutMs }
        );
        drains.push(secondDrain);
        await second.entered(0);
        await vi.advanceTimersByTimeAsync(1);
        // The first drain goes on past the entry the other one holds.
        await first.entered(4);
        await vi.advanceTimersByTimeAsync(timeoutMs);
        // Every hand-over here has run out by now. Let go of any that
        // hasn't (an entry handed over twice), so the drains end either way.
        first.release();
        second.release();
        await Promise.all([firstDrain, secondDrain]);
      });
    } finally {
      first.release();
      second.release();
      await Promise.allSettled(drains);
      vi.useRealTimers();
    }
    // Each drain hands over only entries no other drain holds: never one
    // twice, however they overlap.
    expect({ first: first.handed, second: second.handed }).toStrictEqual({
      first: [...ids.slice(0, 4), ids[5]],
      second: [ids[4]],
    });
  });

  it("refuses a drain whose hand-over limit is not above 0 ms, handing nothing over", async () => {
    const store = await newStore();
    const held = heldBy(await store.claim(await claimOf("k1", {})));
    await commitWith(
      store,
      insertOf(held, "Launch", {
        intents: [{ kind: "workflow.start", data: {} }],
      }),
      { "workflow.start": taker([]) }
    );
    const taken: OutboxEntry[] = [];
    const refused = await inHost(store, async (host) => {
      try {
        await host.outbox.drain(
          { "workflow.start": taker(taken) },
          { timeoutMs: 0 }
        );
        return "drained";
      } catch (error) {
        return error instanceof RangeError ? error.message : String(error);
      }
    });
    const [entry] = await rowsOf(store, "sdk_change_outbox");
    expect({
      refused,
      taken: taken.length,
      settled: entry?.settled_at,
    }).toStrictEqual({
      refused: "A hand-over's limit must be above 0 ms, not 0.",
      taken: 0,
      settled: null,
    });
  });

  it("keeps the original intent for reconciliation after an uncertain final hand-over", async () => {
    const store = await newStore();
    const held = heldBy(await store.claim(await claimOf("k1", {})));
    const intent = { kind: "workflow.start" as const, data: { run: "r1" } };
    await commitWith(store, insertOf(held, "Launch", { intents: [intent] }), {
      "workflow.start": taker([]),
    });
    const taken: OutboxEntry[] = [];
    const consumer: OutboxConsumer = async (entry) => {
      taken.push(entry);
      if (entry.attempts === 0) {
        throw new UnconfirmedDeliveryError("Receipt unavailable", {
          pendingRefusal: "workflow.start_denied",
        });
      }
      return await Promise.resolve("delivered");
    };
    await inHost(store, async (host) => {
      const consumers = { "workflow.start": consumer };
      await host.outbox.drain(consumers, { maxAttempts: 1 });
      // A release without the consumer cannot discard a saved refusal.
      await host.outbox.drain(
        {},
        {
          maxAttempts: 1,
          now: new Date(Date.now() + dayMs),
        }
      );
      await host.outbox.drain(consumers, {
        maxAttempts: 1,
        now: new Date(Date.now() + 2 * dayMs),
      });
    });
    expect(taken).toHaveLength(2);
    expect(taken[1]).toMatchObject({
      id: taken[0]?.id,
      intent,
      attempts: 2,
      maxAttempts: 1,
      pendingRefusal: "workflow.start_denied",
    });
    const [entry] = await rowsOf(store, "sdk_change_outbox");
    expect(entry?.settled_at).not.toBeNull();
    expect(entry?.undeliverable).toBeNull();
  });

  it("settles an entry undeliverable only after its attempts, never dropping it", async () => {
    const store = await newStore();
    const held = heldBy(await store.claim(await claimOf("k1", {})));
    await commitWith(
      store,
      insertOf(held, "Launch", {
        intents: [{ kind: "workflow.start", data: {} }],
      }),
      { "workflow.start": taker([]) }
    );
    await inHost(store, async (host) => {
      for (let attempt = 0; attempt < defaultMaxAttempts; attempt += 1) {
        // One drain after the other, each past the last one's backoff.
        // oxlint-disable-next-line no-await-in-loop -- see above
        await host.outbox.drain(
          { "workflow.start": refusing },
          { now: new Date(Date.now() + attempt * 2 * 60 * 60 * 1000) }
        );
      }
    });
    const [entry] = await rowsOf(store, "sdk_change_outbox");
    expect(entry).toMatchObject({
      attempts: defaultMaxAttempts,
      undeliverable: "outbox.attempts_exhausted",
    });
  });

  it("hands an entry over again, under the same ID, after a drain died holding it", async () => {
    const store = await newStore();
    const held = heldBy(await store.claim(await claimOf("k1", {})));
    const staged = await commitWith(
      store,
      insertOf(held, "Launch", {
        intents: [{ kind: "workflow.start", data: {} }],
      }),
      { "workflow.start": taker([]) }
    );
    // Keep the object's wake-up alarm held after the abort below.
    holdStoreAlarms();
    const seen: string[] = [];
    // The object dies after the hand-over, before the drain settles it.
    await runInDurableObject(objectOf(store), async (_instance, state) => {
      await new StoreHost(state, env).outbox.drain(
        {
          "workflow.start": async ({ id, rememberRefusal }) => {
            seen.push(id);
            rememberRefusal?.("workflow.start_denied");
            // As when the refusal audit reaches D1 before the object dies.
            await state.storage.sync();
            state.abort("killed");
            // Never reached: the object is gone.
            await scheduler.wait(60_000);
            return "delivered";
          },
        },
        { timeoutMs: 1000 }
      );
    }).catch(() => {});
    // Past the dead drain's lease (if it was kept at all), the entry is
    // handed over again under the same ID, and the hand-over that died
    // doesn't count as a failed attempt.
    const taken: OutboxEntry[] = [];
    await inHost(store, async (host) => {
      await host.outbox.drain(
        { "workflow.start": taker(taken) },
        { now: new Date(Date.now() + 2 * 1000 + 1) }
      );
    });

    expect(seen).toStrictEqual([
      `${await onlyReceiptOf(store)}:${staged.commit}:0`,
    ]);
    expect(taken).toMatchObject([
      { id: seen[0], attempts: 0, pendingRefusal: "workflow.start_denied" },
    ]);
  });

  it("lets only the drain holding an entry's lease settle it", async () => {
    const store = await newStore();
    const held = heldBy(await store.claim(await claimOf("k1", {})));
    await commitWith(
      store,
      insertOf(held, "Launch", {
        intents: [{ kind: "workflow.start", data: {} }],
      }),
      { "workflow.start": taker([]) }
    );
    await inHost(store, async (host) => {
      let handedOver = false;
      // A slow drain whose hand-over outlives its lease, then fails.
      const slow = host.outbox.drain(
        {
          "workflow.start": async () => {
            handedOver = true;
            await scheduler.wait(200);
            throw new Error("Too late");
          },
        },
        { timeoutMs: 100 }
      );
      // The consumer sets it, between awaits.
      // oxlint-disable-next-line no-unmodified-loop-condition -- see above
      while (!handedOver) {
        // oxlint-disable-next-line no-await-in-loop -- until the slow drain hands it over
        await scheduler.wait(5);
      }
      // Another drain, past the slow one's lease, takes it over.
      await host.outbox.drain(
        { "workflow.start": taker([]) },
        { now: new Date(Date.now() + 60_000) }
      );
      await slow;
    });
    const [entry] = await rowsOf(store, "sdk_change_outbox");
    expect(entry).toMatchObject({ attempts: 0, undeliverable: null });
    expect(entry?.settled_at).not.toBeNull();
  });
});

/** Moves every receipt's retention into the past. */
const lapse = async (store: OpenStore): Promise<void> => {
  await runInDurableObject(objectOf(store), (_instance, state) => {
    state.storage.sql.exec(
      "UPDATE sdk_mutation_receipts SET retain_until = ?",
      Date.now() - 1
    );
  });
};

const alarmOf = async (store: OpenStore): Promise<number | null> =>
  await runInDurableObject(
    objectOf(store),
    async (_instance, state) => await state.storage.getAlarm()
  );

/**
 * The store's alarm firing in a deployment whose outbox takes nothing,
 * as one rolled back past what it holds would: the alarm due is
 * consumed, as firing does, before the host's alarm runs.
 */
const alarmTakingNothing = async (store: OpenStore): Promise<void> => {
  await runInDurableObject(objectOf(store), async (_instance, state) => {
    await state.storage.deleteAlarm();
    await new StoreHost(state, env).runAlarm({});
  });
};

describe("alarm", () => {
  it("retries an entry nothing takes now, settles it only once its attempts run out, then sleeps", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    const held = heldBy(await store.claim(await claimOf("k1", input)));
    // Staged while something took sent events; the deployment's alarm
    // takes none now, as one rolled back past them would.
    await commitWith(
      store,
      insertOf(held, "Launch", {
        intents: [{ kind: "workflow.send_event", data: {} }],
      }),
      { "workflow.send_event": taker([]) }
    );

    await alarmTakingNothing(store);
    const [waiting] = await rowsOf(store, "sdk_change_outbox");
    expect(waiting).toMatchObject({ attempts: 1, settled_at: null });
    // Waits its backoff, neither spinning nor dropping it.
    await expect(alarmOf(store)).resolves.toBeGreaterThan(Date.now() + 20_000);

    await inHost(store, async (host) => {
      for (let attempt = 1; attempt < defaultMaxAttempts; attempt += 1) {
        // One drain after the other, each past the last one's backoff.
        // oxlint-disable-next-line no-await-in-loop -- see above
        await host.outbox.drain(
          {},
          { now: new Date(Date.now() + attempt * 2 * 60 * 60 * 1000) }
        );
      }
    });
    const [settled] = await rowsOf(store, "sdk_change_outbox");
    expect(settled).toMatchObject({
      attempts: defaultMaxAttempts,
      undeliverable: "outbox.no_consumer",
    });
    await alarmTakingNothing(store);
    // The next thing due is the receipt's retention.
    await expect(alarmOf(store)).resolves.toBeGreaterThan(
      Date.now() + 29 * dayMs
    );
    await expect(
      store.claim(await claimOf("k1", input))
    ).resolves.toHaveProperty("outcome");
  });

  it("keeps an entry through drains with no consumer, and delivers it once one is back", async () => {
    const store = await newStore();
    const held = heldBy(await store.claim(await claimOf("k1", {})));
    const staged = await commitWith(
      store,
      insertOf(held, "Launch", {
        intents: [{ kind: "workflow.start", data: { run: "r1" } }],
      }),
      { "workflow.start": taker([]) }
    );
    const taken: OutboxEntry[] = [];
    await inHost(store, async (host) => {
      // A release without the consumer (a rollback, say)...
      await host.outbox.drain({});
      // ...then the consumer is back.
      await host.outbox.drain(
        { "workflow.start": taker(taken) },
        { now: new Date(Date.now() + dayMs) }
      );
    });
    expect(taken.map(({ id, attempts }) => ({ id, attempts }))).toStrictEqual([
      { id: `${await onlyReceiptOf(store)}:${staged.commit}:0`, attempts: 1 },
    ]);
    const [entry] = await rowsOf(store, "sdk_change_outbox");
    expect(entry).toMatchObject({ undeliverable: null });
    expect(entry?.settled_at).not.toBeNull();
  });

  it("gives a key that commits again after its tombstone went entries of their own", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    const commitOnce = async () => {
      const held = heldBy(await store.claim(await claimOf("k1", input)));
      await commitWith(
        store,
        insertOf(held, "Launch", {
          intents: [{ kind: "workflow.start", data: {} }],
        }),
        { "workflow.start": taker([]) }
      );
      // Delivered, so nothing keeps the receipt.
      await inHost(store, async (host) => {
        await host.outbox.drain({ "workflow.start": taker([]) });
      });
      const rows = await rowsOf(store, "sdk_change_outbox");
      return rows.map(({ id }) => String(id));
    };

    const first = await commitOnce();
    await inHost(store, async (host) => {
      await host.receipts.sweep(new Date(Date.now() + 31 * dayMs));
      await host.receipts.sweep(new Date(Date.now() + 62 * dayMs));
    });
    await expect(rowsOf(store, "sdk_mutation_receipts")).resolves.toHaveLength(
      0
    );
    const second = await commitOnce();
    expect(second).toHaveLength(1);
    expect(second).not.toStrictEqual(first);
  });

  it("sweeps receipts whose retention passed, then sleeps until their tombstones go", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    await store.commit(
      insertOf(heldBy(await store.claim(await claimOf("k1", input))), "Launch")
    );
    await lapse(store);

    await expect(runDurableObjectAlarm(objectOf(store))).resolves.toBeTruthy();
    await expect(store.claim(await claimOf("k1", input))).rejects.toMatchObject(
      {
        code: "submission.expired",
      }
    );
    await expect(alarmOf(store)).resolves.toBeGreaterThan(
      Date.now() + 29 * dayMs
    );
  });

  it("tries again a while later when its work fails, never left without an alarm", async () => {
    const store = await newStore();
    await store.commit(
      insertOf(
        heldBy(await store.claim(await claimOf("k1", {}, { runId: "run-1" }))),
        "Launch"
      )
    );
    await lapse(store);
    await inHost(store, async (host) => {
      await host.runAlarm(
        {},
        {
          live: async () => {
            await Promise.resolve();
            throw new Error("D1 is out");
          },
        }
      );
    });
    const alarm = await alarmOf(store);
    expect(alarm).toBeGreaterThan(Date.now() + 10_000);
    expect(alarm).toBeLessThan(Date.now() + 60_000);
  });

  it("sweeps receipts due and old tombstones in the same pass", async () => {
    const store = await newStore();
    const input = { title: "Launch" };
    await store.commit(
      insertOf(heldBy(await store.claim(await claimOf("old", input))), "Old")
    );
    await store.commit(
      insertOf(heldBy(await store.claim(await claimOf("due", input))), "Due")
    );
    // One receipt expired long ago; the other is just past its retention.
    await runInDurableObject(objectOf(store), (_instance, state) => {
      const { sql } = state.storage;
      const old = Date.now() - 31 * dayMs;
      sql.exec(
        'UPDATE sdk_mutation_receipts SET expired_at = ?, outcome = NULL, "commit" = NULL WHERE receipt_id = (SELECT receipt_id FROM sdk_mutation_receipts ORDER BY created_at LIMIT 1)',
        old
      );
      sql.exec(
        "UPDATE sdk_mutation_receipts SET retain_until = ? WHERE expired_at IS NULL",
        Date.now() - 1
      );
    });
    await inHost(store, async (host) => {
      await host.receipts.sweep(new Date());
    });
    const left = await rowsOf(store, "sdk_mutation_receipts");
    expect(left).toHaveLength(1);
    expect(left[0]?.expired_at).not.toBeNull();
  });

  it("settles an entry it can no longer read, and goes on with the rest", async () => {
    const store = await newStore();
    const held = heldBy(await store.claim(await claimOf("k1", {})));
    const staged = await commitWith(
      store,
      insertOf(held, "Launch", {
        intents: [
          { kind: "workflow.start", data: { run: "r1" } },
          { kind: "workflow.start", data: { run: "r2" } },
        ],
      }),
      { "workflow.start": taker([]) }
    );
    await runInDurableObject(objectOf(store), (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE sdk_change_outbox SET intent = 'not json' WHERE position = 0"
      );
    });
    const taken: OutboxEntry[] = [];
    await inHost(store, async (host) => {
      await host.outbox.drain({ "workflow.start": taker(taken) });
    });
    const entries = await rowsOf(store, "sdk_change_outbox");
    expect(entries.map(({ undeliverable }) => undeliverable)).toStrictEqual([
      "outbox.unreadable",
      null,
    ]);
    expect(taken.map(({ id }) => id)).toStrictEqual([
      `${await onlyReceiptOf(store)}:${staged.commit}:1`,
    ]);
  });
});
