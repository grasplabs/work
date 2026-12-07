import type { EventListener } from "@grasp-os/shared/connect";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { recordHash, syncIndex } from "../src/sync-index.ts";
import { auditEvents, heldPicks, someone } from "./connect.ts";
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
// - A person erased whose Brain sources' indexes live on.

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

/** The tables of `connection`'s index of the Brain's notes that hold a row. */
const heldIn = async (connection: string): Promise<string[]> =>
  await runInDurableObject(
    syncIndex(env, { connectionId: connection, feed: notes, place: "" }),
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
    // Each acks the other's events as done.
    await exports.default.ackConnectorEvents({
      done: forBrain.map(({ id }) => id),
      failed: [],
    });
    await exports.default.ackBrainPages({ done: [workflowEvent], failed: [] });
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
    const workflows = crypto.randomUUID();
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO event_sources (id, connection_id, type, resource, poll_at, created_at, updated_at, consumer) VALUES (?, ?, ?, '', ?, ?, ?, 'workflows')"
    )
      .bind(workflows, personal, notes, now, now, now)
      .run();
    const index = syncIndex(env, {
      connectionId: personal,
      feed: notes,
      place: "",
    });
    const at = await index.checkpoint("listing");
    const staged = await index.stage({
      source: workflows,
      stream: "listing",
      from: at.checkpoint,
      after: at.after,
      records: await Promise.all(
        ["n1", "n2"].map(async (id) => ({
          id,
          hash: await recordHash(noteRecord(id)),
        }))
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
      recorded: [
        ["connection.events.started", { type: notes }],
        ["connection.events.stopped", { type: notes, dropped: 1 }],
        ["connection.events.started", { type: notes }],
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
