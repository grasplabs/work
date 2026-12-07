import type { EventListener } from "@grasp-os/shared/connect";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { maxDeliveryAttempts, outboxMax } from "../src/events.ts";
import { recordHash, syncIndex } from "../src/sync-index.ts";
import { addConnection, auditEvents, heldPicks, someone } from "./connect.ts";
import { samplePlacesHost } from "./fixtures/sample-places-connector.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// The Brain's sources (events.ts `syncBrainSources`, `takeBrainPages`,
// `ackBrainPages`), through connect's public path as core's clock will
// drive it, the app faked at the network's edge. The ways it can go wrong
// come first:
//
// - The Brain reading where connect's rules don't let it: a sync that
//   isn't one of Brain items, one whose read reaches others, a place no
//   admin picked, a place an admin picks read on a personal connection,
//   or a connection core no longer names.
// - A workflow starting, stopping or reading a source of the Brain's, or
//   its events, or the Brain a workflow's.
// - One consumer's index handed to the other, as a release makes a sync
//   one of Brain items: the Brain would then hear only what changed since
//   the workflows' last page, never the items read before.
// - A page counted as the Brain's before core has it: taken and never
//   acked, acked twice, or acked once its source stopped.
// - One consumer's full lane of the outbox holding the other's reads back,
//   or one's drop of a disconnected connection's events taking the
//   other's, or recorded twice.
// - A person erased whose Brain sources' indexes live on, or whose
//   sources go on reading, or hand over what they read, once their
//   erasure began.
// - A connection the Brain reads that connect's own rules refuse: a
//   client's connector named as a release's, or one disconnected.

// Registered first: the internet hands sign-in's own requests on to them.
fakeProviders();

/** Who connects every account here, as an admin: a personal one is theirs. */
const owner = someone("admin");

/** The account a key signs in to: each connection another. */
let accounts = 0;

/** Whose the account a key signs in to is, by their address. */
let signingIn = owner.email;

/** The app's notes, a page of them from each cursor (`from`), and the next. */
const notePages: Record<string, { ids: string[]; next: string | null }> = {
  first: { ids: ["n1", "n2"], next: "2" },
  "2": { ids: ["n3"], next: null },
};

const { sent } = fakeInternet((_request, url) => {
  if (url.hostname === samplePlacesHost && url.pathname === "/v1/me") {
    accounts += 1;
    return Response.json({ id: `account-${accounts}`, email: signingIn });
  }
  if (url.hostname === samplePlacesHost && url.pathname === "/v1/notes") {
    const page = notePages[url.searchParams.get("from") ?? "first"];
    return Response.json({
      notes: (page?.ids ?? []).map((id) => ({
        id,
        version: "v1",
        title: `Note ${id}`,
      })),
      next: page?.next ?? null,
    });
  }
  return Response.json({ items: [] });
});

const audit = auditEvents();

const notes = "sample-places/brain-notes";

/** The same notes as `notes`, read the same way, but none of the Brain's items. */
const notesPages = "sample-places/notes-pages";

/** A connection to the sample app, `scope`, made by `person`. */
const connected = async (
  scope: "personal" | "shared",
  person = owner
): Promise<string> => {
  signingIn = person.email;
  const { connectionId } = await exports.default.connectWithKey({
    person,
    provider: "sample-places",
    scope,
    key: "a-key",
  });
  return connectionIdSchema.parse(connectionId);
};

/** `owner` picks exactly `places` of the sample app's sites on `connection`, for the Brain's sync of them. */
const pickSites = async (
  connection: string,
  places: string[]
): Promise<void> => {
  await exports.default.pickSyncPlaces({
    person: owner,
    connectionId: connection,
    feed: "brain-sites",
    from: await heldPicks(connection, "brain-sites"),
    places,
    audience: { kind: "everyone" },
  });
};

/** Each source connect has, as `<consumer> <connection>:<type>:<resource>`. */
const sources = async (): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT consumer, connection_id, type, resource FROM event_sources ORDER BY consumer, connection_id, type, resource"
  ).all<{
    consumer: string;
    connection_id: string;
    type: string;
    resource: string;
  }>();
  return results.map(
    (row) => `${row.consumer} ${row.connection_id}:${row.type}:${row.resource}`
  );
};

/** The ID of each source connect has, by the key `sources` names it by. */
const sourceIds = async (): Promise<Record<string, string>> => {
  const { results } = await env.DB.prepare(
    "SELECT id, consumer, connection_id, type, resource FROM event_sources"
  ).all<{
    id: string;
    consumer: string;
    connection_id: string;
    type: string;
    resource: string;
  }>();
  return Object.fromEntries(
    results.map((row) => [
      `${row.consumer} ${row.connection_id}:${row.type}:${row.resource}`,
      row.id,
    ])
  );
};

/** The listener of `owner`'s trigger on `type` at `connection`. */
const listener = (
  connection: string,
  type: string,
  action: string
): EventListener => ({
  type,
  connection: connectionIdSchema.parse(connection),
  resource: null,
  owner: owner.userId,
  action,
});

const pageEventSchema = z.looseObject({
  type: z.string(),
  payload: z.looseObject({
    records: z.array(z.looseObject({ id: z.string() })),
  }),
});

/** The IDs of the records the events `taken` carry, in order. */
const recordsOf = (taken: readonly { event: string }[]): string[] =>
  taken.flatMap(({ event }) =>
    pageEventSchema.parse(JSON.parse(event)).payload.records.map(({ id }) => id)
  );

/** The paths of the requests for the app's notes that left connect, as sent. */
const noteReads = (): string[] =>
  sent
    .filter(({ path }) => path.startsWith("/v1/notes"))
    .map(({ path }) => path);

/** The tables of `connection`'s index of `feed` (the Brain's notes, unless said) that hold a row. */
const heldIn = async (connection: string, feed = notes): Promise<string[]> =>
  await runInDurableObject(
    syncIndex(env, { connectionId: connection, feed, place: "" }),
    (_instance, state) =>
      state.storage.sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name NOT IN ('state', 'erased_sources', '__drizzle_migrations') ORDER BY name"
        )
        .toArray()
        .map(({ name }) => name)
        .filter(
          (name) =>
            state.storage.sql.exec(`SELECT 1 FROM "${name}" LIMIT 1`).toArray()
              .length > 0
        )
  );

/** A note of the app's as the Brain's sync reads it. */
const noteRecord = (id: string) => ({
  id,
  kind: "file",
  version: "v1",
  changedAt: "2026-12-01T09:00:00Z",
  title: `Note ${id}`,
  readers: null,
  changedBy: null,
  partOf: null,
});

/**
 * A source of `consumer`'s on `connection`'s `feed`, as a release
 * before this one had it, its index holding the notes `ids` as read, its
 * page committed. Its ID.
 */
const readBefore = async (
  consumer: "workflows" | "brain",
  connection: string,
  feed: string,
  ids: readonly string[]
): Promise<string> => {
  const source = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO event_sources (id, connection_id, type, resource, poll_at, created_at, updated_at, consumer) VALUES (?, ?, ?, '', ?, ?, ?, ?)"
  )
    .bind(source, connection, feed, now, now, now, consumer)
    .run();
  const index = syncIndex(env, { connectionId: connection, feed, place: "" });
  const at = await index.checkpoint("listing");
  const staged = await index.stage({
    source,
    stream: "listing",
    from: at.checkpoint,
    after: at.after,
    records: await Promise.all(
      ids.map(async (id) => ({ id, hash: await recordHash(noteRecord(id)) }))
    ),
    deleted: [],
    checkpoint: "2",
    hasMore: true,
    leaseEnds: Date.now() + 60_000,
  });
  if (staged.outcome !== "staged") {
    throw new Error(`Not staged: ${staged.outcome}`);
  }
  await index.commit(staged.pageId);
  return source;
};

/** Puts `count` events in the outbox for `connection`, as read by `source`. */
const fillOutbox = async (
  connection: string,
  source: string,
  count: number
): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO connector_events (id, key, connection_id, event, retry_at, created_at) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) SELECT 'filler-' || i, json_array(?, i), ?, '{}', 0, 0 FROM n"
  )
    .bind(count, source, connection)
    .run();
};

/** The IDs of the events in the outbox, whoever's. */
const outboxed = async (): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT id FROM connector_events ORDER BY id"
  ).all<{ id: string }>();
  return results.map(({ id }) => id);
};

/** The types the events `taken` are of, in order. */
const typesOf = (taken: readonly { event: string }[]): string[] =>
  taken.map(({ event }) => pageEventSchema.parse(JSON.parse(event)).type);

describe("the Brain's sources", () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM event_sources"),
      env.DB.prepare("DELETE FROM connector_events"),
    ]);
  });

  it("reads the Brain's syncs only on the connections core names, at the places connect's rules allow, and stops where core no longer names one", async () => {
    const personal = await connected("personal");
    const shared = await connected("shared");
    await pickSites(shared, ["s1"]);
    await exports.default.syncBrainSources([personal, shared]);
    const both = await sources();
    await exports.default.syncBrainSources([personal]);
    expect({ both, one: await sources() }).toStrictEqual({
      // Never a sync of no Brain items, nor one whose read reaches others,
      // nor sites on the personal connection, where nobody picks them.
      both: [
        `brain ${personal}:${notes}:`,
        `brain ${shared}:${notes}:`,
        `brain ${shared}:sample-places/brain-sites:s1`,
      ].toSorted(),
      one: [`brain ${personal}:${notes}:`],
    });
  });

  it("never lets a workflow's listener start, stop, take or settle what the Brain reads, nor the Brain a workflow's", async () => {
    const personal = await connected("personal");
    const plainNotes = listener(personal, "sample-places/notes", "notes.list");
    await exports.default.syncEventSources([plainNotes]);
    await exports.default.syncBrainSources([personal]);
    const started = await sourceIds();
    // A workflow's event, waiting in the outbox beside the Brain's page.
    const workflowEvent = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO connector_events (id, key, connection_id, event, attempts, retry_at, created_at) VALUES (?, ?, ?, ?, 0, 0, 0)"
    )
      .bind(
        workflowEvent,
        JSON.stringify([
          started[`workflows ${personal}:sample-places/notes:`],
          "w1",
        ]),
        personal,
        JSON.stringify({ type: "sample-places/notes" })
      )
      .run();
    // A workflow's listener naming the Brain's sync, as core's would.
    await exports.default.syncEventSources([
      plainNotes,
      listener(personal, notes, "notes.list"),
    ]);
    const forWorkflows = await exports.default.takeConnectorEvents();
    const forBrain = await exports.default.takeBrainPages();
    // Each acks the other's events as failed, as never to be taken, and as
    // done, the last try of each counted already.
    await env.DB.prepare("UPDATE connector_events SET attempts = ?")
      .bind(maxDeliveryAttempts - 1)
      .run();
    const brainIds = forBrain.map(({ id }) => id);
    const crossed = async (as: "done" | "failed" | "rejected") => {
      await exports.default.ackConnectorEvents({
        done: [],
        failed: [],
        [as]: brainIds,
      });
      await exports.default.ackBrainPages({
        done: [],
        failed: [],
        [as]: [workflowEvent],
      });
    };
    await crossed("failed");
    await crossed("rejected");
    await crossed("done");
    const workflowsAgain = await exports.default.takeConnectorEvents();
    const afterAcks = {
      forWorkflows: workflowsAgain.map(({ id }) => id),
      forBrain: recordsOf(await exports.default.takeBrainPages()),
    };
    const kept = await sourceIds();
    await exports.default.syncBrainSources([]);
    expect({
      kept,
      forWorkflows: forWorkflows.map(({ id }) => id),
      forBrain: recordsOf(forBrain),
      afterAcks,
      left: await sources(),
    }).toStrictEqual({
      kept: started,
      forWorkflows: [workflowEvent],
      forBrain: ["n1", "n2"],
      afterAcks: { forWorkflows: [workflowEvent], forBrain: ["n1", "n2"] },
      left: [`workflows ${personal}:sample-places/notes:`],
    });
  });

  it("takes a sync's place over from the workflows only once their source stopped, its index erased, and lists it from the start", async () => {
    const personal = await connected("personal");
    // Read for the workflows under an earlier release, which declared the
    // sync as a plain one: its index holds the two notes as read.
    await readBefore("workflows", personal, notes, ["n1", "n2"]);
    await exports.default.syncBrainSources([personal]);
    const whileHeld = await sources();
    // The workflows' reconcile stops it: no listener may read the Brain's
    // items.
    await exports.default.syncEventSources([]);
    await exports.default.syncBrainSources([personal]);
    expect({
      whileHeld,
      read: recordsOf(await exports.default.takeBrainPages()),
      reads: noteReads(),
    }).toStrictEqual({
      whileHeld: [`workflows ${personal}:${notes}:`],
      read: ["n1", "n2"],
      reads: ["/v1/notes"],
    });
  });

  it("hands a sync's place back to the workflows only once the Brain's source stopped, its index erased, and lists it from the start", async () => {
    const personal = await connected("personal");
    // Read for the Brain under an earlier release, which declared the
    // sync as one of Brain items.
    await readBefore("brain", personal, notesPages, ["n1", "n2"]);
    const pages = listener(personal, notesPages, "notes.list");
    await exports.default.syncEventSources([pages]);
    const whileHeld = await sources();
    // The Brain's reconcile stops it: it reads no sync of plain items.
    await exports.default.syncBrainSources([personal]);
    const indexLeft = await heldIn(personal, notesPages);
    await exports.default.syncEventSources([pages]);
    expect({
      whileHeld,
      indexLeft,
      forWorkflows: recordsOf(await exports.default.takeConnectorEvents()),
      forBrain: typesOf(await exports.default.takeBrainPages()),
      left: await sources(),
    }).toStrictEqual({
      whileHeld: [`brain ${personal}:${notesPages}:`],
      indexLeft: [],
      forWorkflows: ["n1", "n2"],
      forBrain: [notes],
      left: [
        `brain ${personal}:${notes}:`,
        `workflows ${personal}:${notesPages}:`,
      ],
    });
  });

  it("gives each consumer its own room in the outbox: a full lane holds back only its own consumer's reads", async () => {
    const personal = await connected("personal");
    // The workflows' lane full: events of a source that ended since.
    await fillOutbox(personal, "ended-source", outboxMax);
    await exports.default.syncBrainSources([personal]);
    const forBrain = recordsOf(await exports.default.takeBrainPages());
    // Then the Brain's lane full instead.
    await env.DB.prepare(
      "DELETE FROM connector_events WHERE id GLOB 'filler-*'"
    ).run();
    const ids = await sourceIds();
    await fillOutbox(
      personal,
      ids[`brain ${personal}:${notes}:`] ?? "",
      outboxMax
    );
    await exports.default.syncEventSources([
      listener(personal, notesPages, "notes.list"),
    ]);
    expect({
      forBrain,
      forWorkflows: recordsOf(await exports.default.takeConnectorEvents()),
    }).toStrictEqual({ forBrain: ["n1", "n2"], forWorkflows: ["n1", "n2"] });
  });

  it("drops a disconnected connection's events lane by lane, the workflows' recorded once with what went, the Brain's as its source stops", async () => {
    const personal = await connected("personal");
    await exports.default.syncBrainSources([personal]);
    const [page] = await exports.default.takeBrainPages();
    // A workflow's event of a source that ended since.
    await fillOutbox(personal, "ended-source", 1);
    await exports.default.disconnect({ person: owner, connectionId: personal });
    // Two of the workflows' syncs at once.
    await Promise.all([
      exports.default.syncEventSources([]),
      exports.default.syncEventSources([]),
    ]);
    const afterWorkflows = await outboxed();
    await exports.default.syncBrainSources([personal]);
    const events = await audit.events();
    expect({
      afterWorkflows,
      left: await outboxed(),
      recorded: events
        .filter(({ action }) =>
          ["connection.events.dropped", "connection.events.stopped"].includes(
            action
          )
        )
        .map(({ action, detail }) => [action, detail]),
    }).toStrictEqual({
      afterWorkflows: [page?.id],
      left: [],
      recorded: [
        ["connection.events.dropped", { reason: "disconnected", count: 1 }],
        [
          "connection.events.stopped",
          { type: notes, consumer: "brain", dropped: 1 },
        ],
      ],
    });
  });

  it("starts nothing on a client's connector named as a release's, a disconnected connection, or a person's whose erasure began, and hands over nothing they read", async () => {
    const erasing = someone("admin");
    const theirs = await connected("personal", erasing);
    const gone = await connected("personal");
    const client = await addConnection({
      provider: "sample-places",
      serverKind: "connector",
      server: "sample-places",
    });
    await exports.default.syncBrainSources([theirs, gone]);
    const read = await sources();
    // A workflow's event of theirs, of a source that ended since.
    await fillOutbox(theirs, "ended-source", 1);
    await exports.default.disconnect({ person: owner, connectionId: gone });
    await exports.default.beginErasure({ ownerUserId: erasing.userId });
    const taken = {
      forBrain: await exports.default.takeBrainPages(),
      forWorkflows: await exports.default.takeConnectorEvents(),
    };
    await exports.default.syncBrainSources([theirs, gone, client]);
    expect({
      read,
      taken,
      left: await sources(),
      index: await heldIn(theirs),
    }).toStrictEqual({
      read: [`brain ${theirs}:${notes}:`, `brain ${gone}:${notes}:`].toSorted(),
      taken: { forBrain: [], forWorkflows: [] },
      left: [],
      index: [],
    });
  });

  it("commits a page only once core acked it: taken again until then, read on once, however often acked", async () => {
    const personal = await connected("personal");
    await exports.default.syncBrainSources([personal]);
    const first = await exports.default.takeBrainPages();
    const again = await exports.default.takeBrainPages();
    // A sync before the ack reads nothing more.
    await exports.default.syncBrainSources([personal]);
    const beforeAck = noteReads();
    const done = { done: first.map(({ id }) => id), failed: [] };
    await exports.default.ackBrainPages(done);
    await exports.default.ackBrainPages(done);
    await exports.default.syncBrainSources([personal]);
    const next = await exports.default.takeBrainPages();
    expect({
      first: recordsOf(first),
      again: again.map(({ id }) => id),
      beforeAck,
      next: recordsOf(next),
      reads: noteReads(),
    }).toStrictEqual({
      first: ["n1", "n2"],
      again: first.map(({ id }) => id),
      beforeAck: ["/v1/notes"],
      next: ["n3"],
      reads: ["/v1/notes", "/v1/notes?from=2"],
    });
  });

  it("commits nothing of a page whose source stopped between its take and its ack, and lists from the start where the Brain reads again", async () => {
    const personal = await connected("personal");
    await exports.default.syncBrainSources([personal]);
    const taken = await exports.default.takeBrainPages();
    await exports.default.syncBrainSources([]);
    await exports.default.ackBrainPages({
      done: taken.map(({ id }) => id),
      failed: [],
    });
    const stopped = await sources();
    await exports.default.syncBrainSources([personal]);
    const events = await audit.events();
    expect({
      stopped,
      relisted: recordsOf(await exports.default.takeBrainPages()),
      reads: noteReads(),
      recorded: events
        .filter(({ action }) => action.startsWith("connection.events.st"))
        .map(({ action, detail }) => [action, detail]),
    }).toStrictEqual({
      stopped: [],
      relisted: ["n1", "n2"],
      reads: ["/v1/notes", "/v1/notes"],
      // Each the Brain's, for core to tell no trigger's owner of it.
      recorded: [
        ["connection.events.started", { type: notes, consumer: "brain" }],
        [
          "connection.events.stopped",
          { type: notes, consumer: "brain", dropped: 1 },
        ],
        ["connection.events.started", { type: notes, consumer: "brain" }],
      ],
    });
  });

  it("erases the index of every Brain source of a person erased, with their sources", async () => {
    const erased = someone("admin");
    const personal = await connected("personal", erased);
    await exports.default.syncBrainSources([personal]);
    const taken = await exports.default.takeBrainPages();
    await exports.default.ackBrainPages({
      done: taken.map(({ id }) => id),
      failed: [],
    });
    const held = await heldIn(personal);
    await exports.default.erasePersonal({ ownerUserId: erased.userId });
    expect({
      held: held.includes("records"),
      left: await heldIn(personal),
      sources: await sources(),
    }).toStrictEqual({ held: true, left: [], sources: [] });
  });
});
