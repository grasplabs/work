import type {
  BrainSyncPlaces,
  OutboxedConnectorEvent,
} from "@grasp-os/shared/connect";
import { sha256Hex, toBase64 } from "@grasp-os/shared/encoding";
import { syncAboutSchema } from "@grasp-os/shared/sync";
import type { SyncAbout, SyncContent } from "@grasp-os/shared/sync";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { drainAuditOutboxes } from "../src/audit-drains.ts";
import { ownSyncedReaderAs, recallAs } from "../src/brain-next.ts";
import { chooseAudience } from "./brain-audiences.ts";
import { ownStoreOf, sharedStore } from "./brain-next-leaks-harness.ts";
import { appliedOf, connectWith } from "./brain-sync-libraries-world.ts";
import {
  budget,
  connectDrive,
  connectSampleFeed,
  connectSharedGoogle,
  feedPage,
  finds,
  idp,
  later,
  markerOf,
  ownSourcesOnly,
  parkWorkerSources,
  pollMs,
  setUpTime,
  syncOn,
} from "./brain-sync-world.ts";
import type { Person } from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { testBinding } from "./test-env.ts";

mockIdpWith(idp);

// A person's own calendar in the Brain, from connect's declared sync of it
// (brain-sync.ts `applyBrainPages`, the threat model of the Brain's
// declared syncs): whose a page is comes from the connection, as connect
// says, never from the page or an address its events name, and all of it
// goes to its person's own store. The ways it can go wrong come first:
// one person's events reaching another person, the company's store, an
// App or a workflow; a page applied for a person whose erasure began, who
// may not act, or whose connection a disconnect closed; a person's own
// sync read at a place, such as a calendar shared with them; and the
// cut-over from the native calendar
// syncs losing or doubling an event. Through core's clock, with connect's
// pages and content reads answered at its RPC boundary, on a person's own
// connection connect really holds (test/sample-sync-fake.ts).

const type = "microsoft-365/calendar";
const feed = "calendar";

/** An event of a person's calendar as connect's page names it. */
const eventRecord = (
  id: string,
  readers: unknown[] = [],
  version = `${id}-1`
) => ({
  id,
  kind: "event",
  version,
  changedAt: "2026-11-10T09:00:00Z",
  title: id,
  readers,
  changedBy: null,
  partOf: null,
});

interface PageOf {
  connectionId: string;
  /** The sync's type and read action: the calendar's, else. */
  sync?: { type: string; action: string };
  place?: string;
  sequence: number;
  source: string;
  stream?: "listing" | "changes" | "deletions";
  complete?: boolean;
}

/** A part of a page of connect's source of a calendar, as an event of its outbox. */
const pageEvent = (
  of: PageOf,
  part: { part?: number; parts?: number; owner: string | null },
  records: unknown[],
  deleted: string[] = []
): OutboxedConnectorEvent => ({
  id: crypto.randomUUID(),
  event: JSON.stringify({
    id: `${unique()}.${part.part ?? 1}`,
    connection: of.connectionId,
    owner: part.owner,
    // A whole connection's source names no resource, as connect writes it.
    ...(of.place === undefined ? {} : { resource: of.place }),
    action: of.sync?.action ?? "me.calendarView.list",
    type: of.sync?.type ?? type,
    payload: {
      sequence: of.sequence,
      part: part.part ?? 1,
      parts: part.parts ?? 1,
      records,
      deleted,
      stream: of.stream ?? "changes",
      more: false,
      complete: of.complete ?? false,
      source: of.source,
    },
  }),
  createdAt: Date.parse("2026-11-10T09:00:00Z"),
  triggered: false,
});

/** A page's records, each read for its ID and version alone. */
const offeredSchema = z.object({
  payload: z.object({ records: z.array(z.unknown()) }),
});
const offeredRecordSchema = z.object({ id: z.string(), version: z.string() });

const ackSchema = z.object({
  done: z.array(z.string()),
  failed: z.array(z.string()),
  rejected: z.array(z.string()),
});

/**
 * Connect's outbox of the Brain's pages, as core reads it: what is
 * offered is taken at every run until core settles it done or rejected,
 * as connect hands a failed one again; each event's text read by its ID.
 */
const outbox = (texts: Record<string, string>) => {
  const facts = new Map<string, SyncAbout>();
  const files = new Map<string, Extract<SyncContent, { type: "file" }>>();
  const offered = new Map<string, OutboxedConnectorEvent>();
  const acks: z.infer<typeof ackSchema> = {
    done: [],
    failed: [],
    rejected: [],
  };
  const named: string[][] = [];
  let contentReads = 0;
  let failAck = false;
  let beforeTake: (() => Promise<void>) | undefined;
  let listed: BrainSyncPlaces[] | undefined;
  let picked: BrainSyncPlaces[] | undefined;
  let afterAnswer: (() => Promise<void>) | undefined;
  let nativeSyncs = true;
  let afterListing: (() => Promise<void>) | undefined;
  /** The version the pages offered name `id` at: what connect's read answers it read. */
  const versionOf = (id: string): string | undefined =>
    [...offered.values()]
      .flatMap(
        ({ event }) =>
          offeredSchema.safeParse(JSON.parse(event)).data?.payload.records ?? []
      )
      .flatMap((record) => offeredRecordSchema.safeParse(record).data ?? [])
      .findLast((record) => record.id === id)?.version;
  const given = connectWith({
    syncSources: async (request) =>
      nativeSyncs
        ? await env.CONNECT.syncSources(request)
        : { sources: [], next: null },
    personalConnections: async (request) => {
      const page = await env.CONNECT.personalConnections(request);
      const meanwhile = afterListing;
      afterListing = undefined;
      await meanwhile?.();
      return page;
    },
    takeBrainPages: async () => {
      const meanwhile = beforeTake;
      beforeTake = undefined;
      await meanwhile?.();
      return [...offered.values()];
    },
    ackBrainPages: async (request) => {
      if (failAck) {
        failAck = false;
        await Promise.reject(new Error("The run died before its ack"));
      }
      const ack = ackSchema.parse(request);
      acks.done.push(...ack.done);
      acks.failed.push(...ack.failed);
      acks.rejected.push(...ack.rejected);
      for (const id of [...ack.done, ...ack.rejected]) {
        offered.delete(id);
      }
      // Connect holds none of these: it settles nothing.
      await env.CONNECT.ackBrainPages(request);
    },
    readSyncContent: async (request) => {
      contentReads += 1;
      const { ids } = z.object({ ids: z.array(z.string()) }).parse(request);
      return await Promise.resolve({
        contents: ids.flatMap((id) => {
          const text = texts[id];
          const content =
            files.get(id) ??
            (text === undefined ? undefined : { type: "text", text });
          const version = versionOf(id);
          return content === undefined
            ? []
            : [
                {
                  id,
                  content,
                  about: facts.get(id),
                  ...(version === undefined ? {} : { version }),
                },
              ];
        }),
        notHeld: [],
      });
    },
    syncBrainSources: async (request) => {
      named.push(
        z.object({ connections: z.array(z.string()) }).parse(request)
          .connections
      );
      const held = await env.CONNECT.syncBrainSources(request);
      const meanwhile = afterAnswer;
      afterAnswer = undefined;
      await meanwhile?.();
      return {
        ...held,
        ...(listed === undefined ? {} : { listed }),
        ...(picked === undefined ? {} : { picks: picked }),
      };
    },
  });
  return {
    given,
    facts,
    files,
    texts,
    acks,
    named,
    offer: (...events: OutboxedConnectorEvent[]) => {
      for (const event of events) {
        offered.set(event.id, event);
      }
    },
    contentReads: () => contentReads,
    /** Runs `meanwhile` at the next take, before core applies what it took. */
    beforeNextTake: (meanwhile: () => Promise<void>) => {
      beforeTake = meanwhile;
    },
    /** The next ack fails, as a run that dies after its batch and before its ack. */
    failNextAck: () => {
      failAck = true;
    },
    /** Connect answers `places` as the places its accounts list from the next run on. */
    lists: (places: BrainSyncPlaces[]) => {
      listed = places;
    },
    /** Connect answers `places` as the places an admin picked from the next run on. */
    picks: (places: BrainSyncPlaces[]) => {
      picked = places;
    },
    /** Runs `meanwhile` once connect answered the next run's call, before core follows the answer. */
    afterNextAnswer: (meanwhile: () => Promise<void>) => {
      afterAnswer = meanwhile;
    },
    /** Connect lists no native sync from the next run on, as once the last is gone. */
    noNativeSyncs: () => {
      nativeSyncs = false;
    },
    /** Runs `meanwhile` once connect listed the people's own connections, before core writes what it listed. */
    afterNextListing: (meanwhile: () => Promise<void>) => {
      afterListing = meanwhile;
    },
  };
};

type Outbox = ReturnType<typeof outbox>;

/** One run of the sync, as core's clock runs it a poll after the last. */
const run = async (box: Outbox): Promise<void> => {
  later(pollMs);
  await syncOn(box.given);
};

/** `person`'s own connection, which connect holds and lists, its native mailbox empty. */
const personal = async (person: Person) =>
  await connectSampleFeed(person, {
    "": feedPage([], "n"),
    n: feedPage([], "n"),
  });

/** The rows core keeps of `connectionId`'s calendar, or its sync `of`. */
const rowsOf = async (connectionId: string, of = feed) => {
  const [sources, items, sequences] = await env.DB.batch([
    env.DB.prepare(
      "SELECT place, person_id AS personId, kind, dropped FROM brain_sync_sources WHERE connection_id = ? AND feed = ? ORDER BY place"
    ).bind(connectionId, of),
    env.DB.prepare(
      "SELECT item_id AS itemId, place, key, store FROM brain_sync_items WHERE connection_id = ? AND feed = ? ORDER BY item_id"
    ).bind(connectionId, of),
    env.DB.prepare(
      "SELECT place, sequence FROM brain_sync_sequences WHERE connection_id = ? AND feed = ? ORDER BY place"
    ).bind(connectionId, of),
  ]);
  return {
    sources: z
      .array(
        z.object({
          place: z.string(),
          personId: z.string().nullable(),
          kind: z.string().nullable(),
          dropped: z.number(),
        })
      )
      .parse(sources?.results ?? []),
    items: z
      .array(
        z.object({
          itemId: z.string(),
          place: z.string(),
          key: z.string(),
          store: z.string().nullable(),
        })
      )
      .parse(items?.results ?? []),
    sequences: z
      .array(z.object({ place: z.string(), sequence: z.number() }))
      .parse(sequences?.results ?? []),
  };
};

/** The tenant and account core keeps on each row of `connectionId`'s calendar, by place. */
const readerNamesOf = async (connectionId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT place, tenant, account FROM brain_sync_sources WHERE connection_id = ? AND feed = ? ORDER BY place"
  )
    .bind(connectionId, feed)
    .all();
  return z
    .array(
      z.object({
        place: z.string(),
        tenant: z.string().nullable(),
        account: z.string().nullable(),
      })
    )
    .parse(results);
};

/** Forgets the tenant and account of `connectionId`'s calendar rows, as rows added before core kept them. */
const forgetReaderNames = async (connectionId: string): Promise<void> => {
  await env.DB.prepare(
    "UPDATE brain_sync_sources SET tenant = NULL, account = NULL WHERE connection_id = ? AND feed = ?"
  )
    .bind(connectionId, feed)
    .run();
};

/** The key an item of `connectionId`'s calendar, or its sync `of`, is first added under. */
const firstKeyOf = async (
  connectionId: string,
  itemId: string,
  of = feed
): Promise<string> =>
  `${connectionId}/1/${await sha256Hex(JSON.stringify([of, itemId]))}`;

// Only the stored row can show which facts were kept. Ordinary Brain
// reads continue to return just the text.
const factsFor = async (
  at: { owner: Person; colleague: Person },
  key: string
) => {
  const read = async (store: ReturnType<typeof ownStoreOf>) =>
    await runInDurableObject(store, (_store, state) => {
      const { sql } = state.storage;
      // A colleague's personal store has no schema until its first write.
      // Once it has any tables of its own, require the full pointer query.
      const tables = sql
        .exec(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT GLOB '_cf_*' LIMIT 1"
        )
        .toArray();
      if (tables.length === 0) {
        return [];
      }
      return sql
        .exec<{ about: string | null }>(
          "SELECT about FROM current_versions WHERE source = ?",
          `sync:${key}`
        )
        .toArray()
        .map(({ about }) =>
          about === null ? null : syncAboutSchema.parse(JSON.parse(about))
        );
    });
  return {
    owner: await read(ownStoreOf(at.owner.userId)),
    colleague: await read(ownStoreOf(at.colleague.userId)),
    shared: await read(sharedStore()),
  };
};

const mailFacts = (sent: boolean | null) => ({
  at: "2026-11-10T09:00:00Z",
  thread: "thread",
  title: "Quote",
  sent,
  from: "sales@example.test",
  to: ["me@example.test"],
  automated: false,
});

/** Whether `personId` finds `marker` as an App's or a workflow's recall reads: at the company's reach. */
const findsAsCode = async (
  personId: string,
  marker: string
): Promise<boolean> => {
  const { items } = await recallAs(env, personId, {
    personal: false,
    company: true,
    question: marker,
    budget,
  });
  return items.some(({ text }) => text.includes(marker));
};

/** Whether `personId` finds `marker` outside their own chat: the shared store alone, as their teams read it. */
const findsShared = async (
  personId: string,
  marker: string
): Promise<boolean> => {
  const { items } = await recallAs(env, personId, {
    personal: false,
    question: marker,
    budget,
  });
  return items.some(({ text }) => text.includes(marker));
};

/** A person's own connection with one event of theirs offered on it, its text holding `marker`. */
const ownEvent = async (
  readers?: (owner: Person, colleague: Person) => unknown[]
) => {
  const [owner, colleague] = await Promise.all([
    signedInApi(idp, "user"),
    signedInApi(idp, "user"),
  ]);
  const { connectionId } = await personal(owner);
  const marker = markerOf();
  const eventId = `review-${unique()}`;
  const box = outbox({ [eventId]: `Review ${marker}` });
  const source = crypto.randomUUID();
  return {
    owner,
    colleague,
    connectionId,
    marker,
    eventId,
    box,
    source,
    record: eventRecord(eventId, readers?.(owner, colleague)),
  };
};

/** Starts `personId`'s erasure in core alone: connect still lists their connections. */
const erasureBegins = async (personId: string): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO person_erasures (user_id, name, email_hash, email_key_version, requested_by, requested_at) VALUES (?, 'Erased', NULL, 1, ?, ?)"
  )
    .bind(personId, personId, Date.now())
    .run();
};

/** Runs core's migration `name` that moves a native sync onto connect's: the calendars', else. */
const cutOver = async (migration = "calendars"): Promise<void> => {
  const migrations = z
    .array(z.object({ name: z.string(), queries: z.array(z.string()) }))
    .parse(testBinding("CORE_MIGRATIONS"));
  const moving =
    migrations.find(({ name }) => name.endsWith(`_${migration}_cut_over.sql`))
      ?.queries ?? [];
  expect(moving.length).toBeGreaterThan(0);
  await env.DB.batch(moving.map((query) => env.DB.prepare(query)));
};

describe("a person's own calendar in the Brain", () => {
  beforeAll(parkWorkerSources, setUpTime.timeout);
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "puts an owner's events in their own store alone, whoever the event names, so no colleague, shared chat, App or workflow finds them",
    setUpTime,
    async () => {
      const at = await ownEvent((owner, colleague) => [
        { kind: "account", id: String(owner.person.oid) },
        { kind: "account", id: String(colleague.person.oid) },
        { kind: "tenant", id: acmeTenant },
      ]);
      const invitation = {
        at: "2026-11-10T09:00:00Z",
        title: "Review",
        pending: true,
      };
      at.box.facts.set(at.eventId, invitation);
      at.box.offer(
        pageEvent(
          { connectionId: at.connectionId, sequence: 1, source: at.source },
          { owner: at.owner.userId },
          [at.record]
        )
      );
      await run(at.box);

      expect({
        rows: await rowsOf(at.connectionId),
        owner: await finds(at.owner.userId, at.marker),
        ownerShared: await findsShared(at.owner.userId, at.marker),
        ownerAsCode: await findsAsCode(at.owner.userId, at.marker),
        colleague: await finds(at.colleague.userId, at.marker),
        colleagueAsCode: await findsAsCode(at.colleague.userId, at.marker),
        // Counts alone: no title, no ID, no person.
        applied: await appliedOf(at.connectionId),
      }).toStrictEqual({
        rows: {
          sources: [
            { place: "", personId: at.owner.userId, kind: null, dropped: 0 },
          ],
          items: [
            {
              itemId: at.eventId,
              place: "",
              key: await firstKeyOf(at.connectionId, at.eventId),
              store: "own",
            },
          ],
          sequences: [{ place: "", sequence: 1 }],
        },
        owner: true,
        ownerShared: false,
        ownerAsCode: false,
        colleague: false,
        colleagueAsCode: false,
        applied: [{ feed, added: 1, changed: 0, removed: 0, skipped: 0 }],
      });
      const key = await firstKeyOf(at.connectionId, at.eventId);
      await expect(factsFor(at, key)).resolves.toStrictEqual({
        owner: [invitation],
        colleague: [],
        shared: [],
      });
      const accepted = { ...invitation, pending: false };
      at.box.facts.set(at.eventId, accepted);
      at.box.offer(
        pageEvent(
          { connectionId: at.connectionId, sequence: 2, source: at.source },
          { owner: at.owner.userId },
          [{ ...at.record, version: "accepted" }]
        )
      );
      await run(at.box);
      await expect(factsFor(at, key)).resolves.toStrictEqual({
        owner: [accepted],
        colleague: [],
        shared: [],
      });
    }
  );

  it(
    "erases an event the calendar deleted from its owner's store with the page that says so, leaving nothing for a later page",
    setUpTime,
    async () => {
      const at = await ownEvent();
      const of = { connectionId: at.connectionId, source: at.source };
      at.box.offer(
        pageEvent({ ...of, sequence: 1 }, { owner: at.owner.userId }, [
          at.record,
        ])
      );
      await run(at.box);
      const found = await finds(at.owner.userId, at.marker);
      at.box.offer(
        pageEvent(
          { ...of, sequence: 2 },
          { owner: at.owner.userId },
          [],
          [at.eventId]
        )
      );
      await run(at.box);

      const owed = await env.DB.prepare(
        "SELECT leaves_owed AS leavesOwed FROM brain_sync_sources WHERE connection_id = ?1 AND feed = ?2"
      )
        .bind(at.connectionId, feed)
        .all();
      const { items } = await rowsOf(at.connectionId);
      const firstKey = await firstKeyOf(at.connectionId, at.eventId);

      expect({
        found,
        owner: await finds(at.owner.userId, at.marker),
        items,
        owed: owed.results,
        applied: await appliedOf(at.connectionId),
      }).toStrictEqual({
        found: true,
        owner: false,
        // In no store, under its next key, which a later add uses.
        items: [
          {
            itemId: at.eventId,
            place: "",
            key: firstKey.replace("/1/", "/2/"),
            store: null,
          },
        ],
        owed: [{ leavesOwed: 0 }],
        applied: [
          { feed, added: 1, changed: 0, removed: 0, skipped: 0 },
          { feed, added: 0, changed: 0, removed: 1, skipped: 0 },
        ],
      });
    }
  );

  it(
    "rejects unread a page whose owner isn't its connection's, or none on a person's own connection, and adds no place for it",
    setUpTime,
    async () => {
      const at = await ownEvent();
      const pages = [
        pageEvent(
          { connectionId: at.connectionId, sequence: 1, source: at.source },
          { owner: at.colleague.userId },
          [at.record]
        ),
        pageEvent(
          { connectionId: at.connectionId, sequence: 2, source: at.source },
          { owner: null },
          [at.record]
        ),
      ];
      at.box.offer(...pages);
      await run(at.box);

      expect({
        rejected: at.box.acks.rejected.toSorted(),
        rows: await rowsOf(at.connectionId),
        contentReads: at.box.contentReads(),
        owner: await finds(at.owner.userId, at.marker),
        colleague: await finds(at.colleague.userId, at.marker),
      }).toStrictEqual({
        rejected: pages.map(({ id }) => id).toSorted(),
        rows: { sources: [], items: [], sequences: [] },
        contentReads: 0,
        owner: false,
        colleague: false,
      });
    }
  );

  it(
    "rejects unread a page whose parts name different owners, or one an owner and one none",
    setUpTime,
    async () => {
      const at = await ownEvent();
      const of = { connectionId: at.connectionId, source: at.source };
      const pages = [
        pageEvent(
          { ...of, sequence: 1 },
          { part: 1, parts: 2, owner: at.owner.userId },
          [at.record]
        ),
        pageEvent(
          { ...of, sequence: 1 },
          { part: 2, parts: 2, owner: at.colleague.userId },
          []
        ),
        pageEvent(
          { ...of, sequence: 2 },
          { part: 1, parts: 2, owner: at.owner.userId },
          [at.record]
        ),
        pageEvent(
          { ...of, sequence: 2 },
          { part: 2, parts: 2, owner: null },
          []
        ),
      ];
      at.box.offer(...pages);
      await run(at.box);

      expect({
        rejected: at.box.acks.rejected.toSorted(),
        rows: await rowsOf(at.connectionId),
        owner: await finds(at.owner.userId, at.marker),
      }).toStrictEqual({
        rejected: pages.map(({ id }) => id).toSorted(),
        rows: { sources: [], items: [], sequences: [] },
        owner: false,
      });
    }
  );

  it(
    "applies a later page only for the person its place was added for: one naming another person is rejected and the owner's store is unchanged",
    setUpTime,
    async () => {
      const at = await ownEvent();
      at.box.offer(
        pageEvent(
          { connectionId: at.connectionId, sequence: 1, source: at.source },
          { owner: at.owner.userId },
          [at.record]
        )
      );
      await run(at.box);
      const other = markerOf();
      const otherId = `other-${unique()}`;
      at.box.texts[otherId] = `Other ${other}`;
      const late = pageEvent(
        { connectionId: at.connectionId, sequence: 2, source: at.source },
        { owner: at.colleague.userId },
        [eventRecord(otherId)],
        [at.eventId]
      );
      at.box.offer(late);
      await run(at.box);

      const after = await rowsOf(at.connectionId);

      expect({
        rejected: at.box.acks.rejected,
        owner: [
          await finds(at.owner.userId, at.marker),
          await finds(at.owner.userId, other),
        ],
        colleague: await finds(at.colleague.userId, other),
        sequences: after.sequences,
      }).toStrictEqual({
        rejected: [late.id],
        owner: [true, false],
        colleague: false,
        sequences: [{ place: "", sequence: 1 }],
      });
    }
  );

  it(
    "adds no place for a person whose erasure began, nor applies their page, and erases every row of theirs with them",
    setUpTime,
    async () => {
      const at = await ownEvent();
      const admin = await signedInApi(idp, "admin");
      // A page applied before, so their erasure finds what it must erase.
      at.box.offer(
        pageEvent(
          { connectionId: at.connectionId, sequence: 1, source: at.source },
          { owner: at.owner.userId },
          [at.record]
        )
      );
      await run(at.box);
      const before = await rowsOf(at.connectionId);
      // A second person's place, before their erasure: no row ever comes.
      const late = await ownEvent();
      await erasureBegins(late.owner.userId);
      late.box.offer(
        pageEvent(
          { connectionId: late.connectionId, sequence: 1, source: late.source },
          { owner: late.owner.userId },
          [late.record]
        )
      );
      await run(late.box);

      await admin.api.members.remove(at.owner.userId);
      const erased = await admin.api.members.erase(
        at.owner.userId,
        String(at.owner.person.name)
      );

      expect({
        before: before.items.length,
        late: {
          rows: await rowsOf(late.connectionId),
          applied: late.box.acks.done,
          contentReads: late.box.contentReads(),
        },
        connect: erased.areas.find(({ area }) => area === "connect")?.state,
        after: await rowsOf(at.connectionId),
      }).toStrictEqual({
        before: 1,
        late: {
          rows: { sources: [], items: [], sequences: [] },
          applied: [],
          contentReads: 0,
        },
        connect: "complete",
        after: { sources: [], items: [], sequences: [] },
      });
    }
  );

  it(
    "erases a person's events at their disconnect, and applies nothing of a page taken before it nor of one after",
    setUpTime,
    async () => {
      const at = await ownEvent();
      at.box.offer(
        pageEvent(
          { connectionId: at.connectionId, sequence: 1, source: at.source },
          { owner: at.owner.userId },
          [at.record]
        )
      );
      await run(at.box);
      const before = await finds(at.owner.userId, at.marker);
      const laterMarker = markerOf();
      const laterId = `later-${unique()}`;
      at.box.texts[laterId] = `Later ${laterMarker}`;
      // Taken by a run that named the connection before the disconnect,
      // and applied after it landed.
      const taken = pageEvent(
        { connectionId: at.connectionId, sequence: 2, source: at.source },
        { owner: at.owner.userId },
        [eventRecord(laterId)]
      );
      at.box.offer(taken);
      at.box.beforeNextTake(async () => {
        // The person acts now, not at the run's clock.
        vi.useRealTimers();
        await at.owner.api.connections.disconnect(at.connectionId);
        await drainAuditOutboxes(env);
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      });
      await run(at.box);
      const atDisconnect = await finds(at.owner.userId, at.marker);
      at.box.offer(
        pageEvent(
          { connectionId: at.connectionId, sequence: 3, source: at.source },
          { owner: at.owner.userId },
          [eventRecord(laterId)]
        )
      );
      await run(at.box);
      const { sources } = await rowsOf(at.connectionId);

      expect({
        before,
        atDisconnect,
        found: await finds(at.owner.userId, laterMarker),
        rows: sources,
        named: at.box.named.at(-1)?.includes(at.connectionId),
      }).toStrictEqual({
        before: true,
        atDisconnect: false,
        found: false,
        rows: [],
        named: false,
      });
    }
  );

  it(
    "rejects unread a page of a person's own sync at a place, such as a calendar shared with them",
    setUpTime,
    async () => {
      const at = await ownEvent();
      const shared = pageEvent(
        {
          connectionId: at.connectionId,
          place: String(at.colleague.person.email),
          sequence: 1,
          source: at.source,
        },
        { owner: at.owner.userId },
        [at.record]
      );
      at.box.offer(shared);
      await run(at.box);

      expect({
        rejected: at.box.acks.rejected,
        rows: await rowsOf(at.connectionId),
        contentReads: at.box.contentReads(),
        found: await finds(at.owner.userId, at.marker),
      }).toStrictEqual({
        rejected: [shared.id],
        rows: { sources: [], items: [], sequences: [] },
        contentReads: 0,
        found: false,
      });
    }
  );

  it(
    "holds a page of a person who may not act until they may, then applies it",
    setUpTime,
    async () => {
      const at = await ownEvent();
      await env.DB.prepare(
        "UPDATE members SET role = 'guest' WHERE user_id = ?"
      )
        .bind(at.owner.userId)
        .run();
      const page = pageEvent(
        { connectionId: at.connectionId, sequence: 1, source: at.source },
        { owner: at.owner.userId },
        [at.record]
      );
      at.box.offer(page);
      await run(at.box);
      const whileGuest = await rowsOf(at.connectionId);
      const held = {
        items: whileGuest.items,
        contentReads: at.box.contentReads(),
        failed: at.box.acks.failed.includes(page.id),
      };
      await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
        .bind(at.owner.userId)
        .run();
      await run(at.box);

      expect({
        held,
        done: at.box.acks.done,
        found: await finds(at.owner.userId, at.marker),
      }).toStrictEqual({
        held: { items: [], contentReads: 0, failed: true },
        done: [page.id],
        found: true,
      });
    }
  );

  it(
    "applies a page once when its run dies after the batch and before the ack, or its content read fails",
    setUpTime,
    async () => {
      const at = await ownEvent();
      const page = pageEvent(
        { connectionId: at.connectionId, sequence: 1, source: at.source },
        { owner: at.owner.userId },
        [at.record]
      );
      at.box.offer(page);
      at.box.failNextAck();
      await expect(run(at.box)).rejects.toThrow("The run died before its ack");
      await run(at.box);
      // A content read that fails: the page waits whole, and comes again.
      const second = markerOf();
      const secondId = `second-${unique()}`;
      const next = pageEvent(
        { connectionId: at.connectionId, sequence: 2, source: at.source },
        { owner: at.owner.userId },
        [eventRecord(secondId)]
      );
      at.box.offer(next);
      await run(at.box);
      const failedFirst = at.box.acks.failed.includes(next.id);
      at.box.texts[secondId] = `Second ${second}`;
      await run(at.box);
      const { items } = await rowsOf(at.connectionId);

      expect({
        failedFirst,
        done: at.box.acks.done,
        items: items.length,
        applied: await appliedOf(at.connectionId),
        found: [
          await finds(at.owner.userId, at.marker),
          await finds(at.owner.userId, second),
        ],
      }).toStrictEqual({
        failedFirst: true,
        done: [page.id, next.id],
        items: 2,
        applied: [
          { feed, added: 1, changed: 0, removed: 0, skipped: 0 },
          { feed, added: 1, changed: 0, removed: 0, skipped: 0 },
        ],
        found: [true, true],
      });
    }
  );

  it(
    "moves the native calendar's rows and events onto connect's place under their keys, and its first complete listing takes out what the native sync left",
    setUpTime,
    async () => {
      const at = await ownEvent();
      const left = markerOf();
      const leftId = `left-${unique()}`;
      at.box.texts[leftId] = `Left ${left}`;
      const leftRecord = eventRecord(leftId);
      at.box.offer(
        pageEvent(
          { connectionId: at.connectionId, sequence: 1, source: at.source },
          { owner: at.owner.userId },
          [at.record, leftRecord]
        )
      );
      await run(at.box);
      const { items: keys } = await rowsOf(at.connectionId);
      // As the native sync kept them before the cut-over: the account's
      // own place, a kind, a cursor and a relist's catch-up; no page of
      // connect's applied. Beside it, a Google one's.
      const google = `g-${unique()}`;
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE brain_sync_sources SET place = 'own', kind = 'event', cursor = 'delta-1', provider = 'microsoft', listing_open = 0, due_at = 0, relist_at = 0, added = 3, changed = 2, removed = 1, throttled = 1 WHERE connection_id = ? AND feed = ?"
        ).bind(at.connectionId, feed),
        env.DB.prepare(
          "UPDATE brain_sync_items SET place = 'own' WHERE connection_id = ? AND feed = ?"
        ).bind(at.connectionId, feed),
        env.DB.prepare(
          "DELETE FROM brain_sync_sequences WHERE connection_id = ? AND feed = ?"
        ).bind(at.connectionId, feed),
        env.DB.prepare(
          "INSERT INTO brain_sync_catch_ups (connection_id, feed, place, item_id) VALUES (?, ?, 'own', ?)"
        ).bind(at.connectionId, feed, leftId),
        env.DB.prepare(
          "INSERT INTO brain_sync_sources (connection_id, feed, place, person_id, provider, tenant, account, cursor, listing, listing_open, due_at, added, changed, removed, relisting, relist_at, leaves_owed, kind, dropped, relist_catch_up, throttled) SELECT ?1, feed, place, person_id, 'google', tenant, 'owner@acme.test', cursor, listing, listing_open, due_at, added, changed, removed, relisting, relist_at, leaves_owed, kind, dropped, relist_catch_up, throttled FROM brain_sync_sources WHERE connection_id = ?2 AND feed = ?3"
        ).bind(google, at.connectionId, feed),
        env.DB.prepare(
          "INSERT INTO brain_sync_items (connection_id, feed, item_id, place, key, generation, store, listing) VALUES (?, ?, 'e', 'own', ?, 0, 'own', 1)"
        ).bind(google, feed, `${google}/0/e`),
      ]);
      await cutOver();
      const [moved, googleRows, catchUps] = await env.DB.batch([
        env.DB.prepare(
          "SELECT place, kind, cursor, due_at AS dueAt, relist_at AS relistAt, added, changed, removed, throttled, listing_open AS listingOpen, dropped FROM brain_sync_sources WHERE connection_id = ? AND feed = ?"
        ).bind(at.connectionId, feed),
        env.DB.prepare(
          "SELECT s.place, s.kind, s.dropped, i.place AS itemPlace, i.key FROM brain_sync_sources AS s JOIN brain_sync_items AS i ON i.connection_id = s.connection_id AND i.feed = s.feed WHERE s.connection_id = ?"
        ).bind(google),
        env.DB.prepare(
          "SELECT count(*) AS count FROM brain_sync_catch_ups WHERE connection_id = ?"
        ).bind(at.connectionId),
      ]);
      // The made-up Google connection leaves with what the test read.
      await env.DB.batch([
        env.DB.prepare(
          "DELETE FROM brain_sync_sources WHERE connection_id = ?"
        ).bind(google),
        env.DB.prepare(
          "DELETE FROM brain_sync_items WHERE connection_id = ?"
        ).bind(google),
      ]);
      // A first listing of connect's source of it that names nothing, as
      // an outage answers one: nothing taken out.
      const after = crypto.randomUUID();
      at.box.offer(
        pageEvent(
          {
            connectionId: at.connectionId,
            sequence: 1,
            source: after,
            stream: "listing",
          },
          { owner: at.owner.userId },
          []
        )
      );
      await run(at.box);
      const afterEmpty = await finds(at.owner.userId, left);
      const readsBefore = at.box.contentReads();
      // Its first complete listing: the event deleted since the native
      // sync's last read is left out.
      at.box.offer(
        pageEvent(
          {
            connectionId: at.connectionId,
            sequence: 2,
            source: after,
            stream: "listing",
            complete: true,
          },
          { owner: at.owner.userId },
          [at.record]
        )
      );
      await run(at.box);
      const cutOverRows = await rowsOf(at.connectionId);

      expect({
        moved: moved?.results,
        google: googleRows?.results,
        catchUps: catchUps?.results,
        afterEmpty,
        found: [
          await finds(at.owner.userId, at.marker),
          await finds(at.owner.userId, left),
        ],
        // The kept event under its key, its content not read again.
        items: cutOverRows.items.filter(({ itemId }) => itemId === at.eventId),
        contentReads: at.box.contentReads() - readsBefore,
      }).toStrictEqual({
        moved: [
          {
            place: "",
            kind: null,
            cursor: null,
            dueAt: 8_640_000_000_000_000,
            relistAt: 8_640_000_000_000_000,
            added: 0,
            changed: 0,
            removed: 0,
            throttled: 0,
            listingOpen: 0,
            dropped: 0,
          },
        ],
        google: [
          {
            place: "",
            kind: null,
            dropped: 0,
            itemPlace: "",
            key: `${google}/0/e`,
          },
        ],
        catchUps: [{ count: 0 }],
        afterEmpty: true,
        found: [true, false],
        items: keys
          .filter(({ itemId }) => itemId === at.eventId)
          .map((row) => ({ ...row, place: "" })),
        contentReads: 0,
      });
    }
  );

  it(
    "names a person's own connection to connect while it is active, and no longer once it is disconnected",
    setUpTime,
    async () => {
      const at = await ownEvent();
      await run(at.box);
      const active = at.box.named.at(-1)?.includes(at.connectionId);
      await at.owner.api.connections.disconnect(at.connectionId);
      await drainAuditOutboxes(env);
      await run(at.box);

      expect({
        active,
        disconnected: at.box.named.at(-1)?.includes(at.connectionId),
      }).toStrictEqual({ active: true, disconnected: false });
    }
  );

  it(
    "names a person's own connection to connect, and keeps its calendar, when connect lists no native sync of it",
    setUpTime,
    async () => {
      const at = await ownEvent();
      at.box.noNativeSyncs();
      at.box.offer(
        pageEvent(
          { connectionId: at.connectionId, sequence: 1, source: at.source },
          { owner: at.owner.userId },
          [at.record]
        )
      );
      await run(at.box);

      expect({
        named: at.box.named.at(-1)?.includes(at.connectionId),
        owner: await finds(at.owner.userId, at.marker),
        colleague: await finds(at.colleague.userId, at.marker),
      }).toStrictEqual({ named: true, owner: true, colleague: false });
    }
  );

  it(
    "keeps on each person's own calendar rows their connection's tenant and own account, written again at every run, never another's",
    setUpTime,
    async () => {
      const [anna, ben] = await Promise.all([ownEvent(), ownEvent()]);
      for (const at of [anna, ben]) {
        at.box.offer(
          pageEvent(
            { connectionId: at.connectionId, sequence: 1, source: at.source },
            { owner: at.owner.userId },
            [at.record]
          )
        );
        // oxlint-disable-next-line no-await-in-loop -- one person's run at a time
        await run(at.box);
      }
      const added = {
        anna: await readerNamesOf(anna.connectionId),
        ben: await readerNamesOf(ben.connectionId),
      };
      await Promise.all(
        [anna, ben].map(async (at) => {
          await forgetReaderNames(at.connectionId);
        })
      );
      await run(anna.box);

      const own = (at: typeof anna) => [
        { place: "", tenant: acmeTenant, account: String(at.owner.person.oid) },
      ];
      expect({
        added,
        again: {
          anna: await readerNamesOf(anna.connectionId),
          ben: await readerNamesOf(ben.connectionId),
        },
      }).toStrictEqual({
        added: { anna: own(anna), ben: own(ben) },
        again: { anna: own(anna), ben: own(ben) },
      });
    }
  );

  it(
    "writes no tenant or account onto the rows of someone whose erasure began after connect listed their connection",
    setUpTime,
    async () => {
      const at = await ownEvent();
      at.box.offer(
        pageEvent(
          { connectionId: at.connectionId, sequence: 1, source: at.source },
          { owner: at.owner.userId },
          [at.record]
        )
      );
      await run(at.box);
      await forgetReaderNames(at.connectionId);
      at.box.afterNextListing(async () => {
        await erasureBegins(at.owner.userId);
      });
      await run(at.box);

      await expect(readerNamesOf(at.connectionId)).resolves.toStrictEqual([
        { place: "", tenant: null, account: null },
      ]);
    }
  );
});

// A person's own Gmail mailbox, by connect's declared sync of it (no
// place, as the calendars'): a message and each attachment kept (`partOf`
// it) go to its owner's own store alone, a message deleted goes with its
// attachments at once, a listing takes out only what it left out once it
// is complete, and the native sync's rows carry over under their keys.
const gmail = {
  type: "google-workspace/gmail",
  action: "gmail.users.me.messages.list",
};
const mailFeed = "gmail";

/** A message of a person's mailbox, or an attachment of one (`partOf`), as connect's page names it. */
const mailRecord = (
  id: string,
  address: string,
  partOf: string | null = null
) => ({
  id,
  kind: "mail",
  version: partOf ?? id,
  changedAt: "2026-11-10T09:00:00Z",
  title: id,
  readers: [{ kind: "account", id: address }],
  changedBy: "sales@supplier.test",
  partOf,
});

/** A person's own connection with one message of theirs and its attachment, each one's text holding a marker of its own. */
const ownMail = async () => {
  const [owner, colleague] = await Promise.all([
    signedInApi(idp, "user"),
    signedInApi(idp, "user"),
  ]);
  const { connectionId } = await personal(owner);
  const address = String(owner.person.email);
  const message = { id: `m-${unique()}`, marker: markerOf() };
  const attachment = { id: `${message.id}/1`, marker: markerOf() };
  const box = outbox({
    [message.id]: `Quote ${message.marker}`,
    [attachment.id]: `Prices ${attachment.marker}`,
  });
  return {
    owner,
    colleague,
    connectionId,
    address,
    message,
    attachment,
    box,
    source: crypto.randomUUID(),
    records: [
      mailRecord(message.id, address),
      mailRecord(attachment.id, address, message.id),
    ],
  };
};

/** A page of `at`'s mailbox, as its owner's. */
const mailPage = (
  at: Awaited<ReturnType<typeof ownMail>>,
  of: Omit<PageOf, "connectionId" | "source" | "sync"> & { source?: string },
  records: unknown[],
  deleted: string[] = []
) =>
  pageEvent(
    {
      connectionId: at.connectionId,
      source: at.source,
      sync: gmail,
      ...of,
    },
    { owner: at.owner.userId },
    records,
    deleted
  );

/** Whether `personId` finds each of `markers`, in order. */
const findsEach = async (personId: string, markers: readonly string[]) => {
  const found: boolean[] = [];
  for (const marker of markers) {
    // oxlint-disable-next-line no-await-in-loop -- one recall at a time
    found.push(await finds(personId, marker));
  }
  return found;
};

describe("a person's own Gmail mailbox in the Brain", () => {
  beforeAll(parkWorkerSources, setUpTime.timeout);
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "reads UTF-8 text and Markdown attachments directly and sandboxes HTML and legacy encodings",
    setUpTime,
    async () => {
      const at = await ownMail();
      const { id } = at.message;
      const utf8 = new TextEncoder();
      const files = [
        {
          contentType: "text/html",
          bytes: utf8.encode("<b>Quote</b><script>hidden</script>"),
        },
        { contentType: "text/plain", bytes: utf8.encode("\uFEFF  Café ☕\n") },
        {
          contentType: "text/markdown",
          bytes: utf8.encode("  # Prices\n\n*Today*  "),
        },
        {
          contentType: "text/plain",
          bytes: new Uint8Array([0x43, 0x61, 0x66, 0xe9]),
        },
      ];
      const records = files.map(({ contentType, bytes }, index) => {
        const itemId = index === 0 ? id : `${id}/${index}`;
        at.box.files.set(itemId, {
          type: "file",
          contentType,
          base64: toBase64(bytes),
        });
        return mailRecord(itemId, at.address, index === 0 ? null : id);
      });
      at.box.offer(mailPage(at, { sequence: 1 }, records));
      const loading = vi.spyOn(at.box.given.LOADER, "load");
      let extractions;
      try {
        await run(at.box);
        extractions = loading.mock.calls.filter(([code]) =>
          Object.hasOwn(code.modules, "extractor.js")
        ).length;
      } finally {
        loading.mockRestore();
      }
      const reader = await ownSyncedReaderAs(env, at.owner.userId);
      const texts = await Promise.all(
        records.map(async (record) => {
          const key = await firstKeyOf(at.connectionId, record.id, mailFeed);
          const stored = await reader.version({
            source: { producer: "sync", id: key },
            version: 1,
          });
          return stored?.text;
        })
      );
      expect({ extractions, texts }).toStrictEqual({
        extractions: 2,
        texts: [
          `${id}\n\nQuote`,
          `${id}/1\n\nCafé ☕`,
          `${id}/2\n\n# Prices\n\n*Today*`,
          `${id}/3\n\nCafé`,
        ],
      });
    }
  );

  it(
    "puts a listing's messages and their attachments in the owner's own store alone, so no colleague, shared chat, App or workflow finds them",
    setUpTime,
    async () => {
      const at = await ownMail();
      at.box.offer(
        mailPage(
          at,
          { sequence: 1, stream: "listing", complete: true },
          at.records
        )
      );
      const facts = mailFacts(false);
      at.box.facts.set(at.message.id, facts);
      at.box.facts.set(at.attachment.id, facts);
      await run(at.box);
      await expect(
        factsFor(at, await firstKeyOf(at.connectionId, at.message.id, mailFeed))
      ).resolves.toStrictEqual({ owner: [facts], colleague: [], shared: [] });
      await expect(
        factsFor(
          at,
          await firstKeyOf(at.connectionId, at.attachment.id, mailFeed)
        )
      ).resolves.toStrictEqual({ owner: [null], colleague: [], shared: [] });
      const markers = [at.message.marker, at.attachment.marker];

      expect({
        rows: await rowsOf(at.connectionId, mailFeed),
        owner: await findsEach(at.owner.userId, markers),
        ownerShared: await findsShared(at.owner.userId, at.message.marker),
        ownerAsCode: await findsAsCode(at.owner.userId, at.message.marker),
        colleague: await findsEach(at.colleague.userId, markers),
        colleagueAsCode: await findsAsCode(
          at.colleague.userId,
          at.message.marker
        ),
        applied: await appliedOf(at.connectionId),
      }).toStrictEqual({
        rows: {
          sources: [
            { place: "", personId: at.owner.userId, kind: null, dropped: 0 },
          ],
          items: [
            {
              itemId: at.message.id,
              place: "",
              key: await firstKeyOf(at.connectionId, at.message.id, mailFeed),
              store: "own",
            },
            {
              itemId: at.attachment.id,
              place: "",
              key: await firstKeyOf(
                at.connectionId,
                at.attachment.id,
                mailFeed
              ),
              store: "own",
            },
          ],
          sequences: [{ place: "", sequence: 1 }],
        },
        owner: [true, true],
        ownerShared: false,
        ownerAsCode: false,
        colleague: [false, false],
        colleagueAsCode: false,
        applied: [
          { feed: mailFeed, added: 2, changed: 0, removed: 0, skipped: 0 },
        ],
      });
    }
  );

  it(
    "erases a deleted message from its owner's store with the page that says so, its attachments with it, keeping nothing",
    setUpTime,
    async () => {
      const at = await ownMail();
      at.box.offer(mailPage(at, { sequence: 1 }, at.records));
      await run(at.box);
      const markers = [at.message.marker, at.attachment.marker];
      const before = await findsEach(at.owner.userId, markers);
      at.box.offer(mailPage(at, { sequence: 2 }, [], [at.message.id]));
      await run(at.box);

      const owed = await env.DB.prepare(
        "SELECT leaves_owed AS leavesOwed, (SELECT count(*) FROM brain_sync_items WHERE connection_id = ?1 AND feed = ?2 AND store IS NOT NULL) AS kept FROM brain_sync_sources WHERE connection_id = ?1 AND feed = ?2"
      )
        .bind(at.connectionId, mailFeed)
        .all();

      expect({
        before,
        after: await findsEach(at.owner.userId, markers),
        owed: owed.results,
        applied: await appliedOf(at.connectionId),
      }).toStrictEqual({
        before: [true, true],
        after: [false, false],
        owed: [{ leavesOwed: 0, kept: 0 }],
        applied: [
          { feed: mailFeed, added: 2, changed: 0, removed: 0, skipped: 0 },
          { feed: mailFeed, added: 0, changed: 0, removed: 2, skipped: 0 },
        ],
      });
    }
  );

  it(
    "takes out nothing while connect's listing of the mailbox read again from nothing is under way, and what it left out once it is complete",
    setUpTime,
    async () => {
      const at = await ownMail();
      const left = { id: `left-${unique()}`, marker: markerOf() };
      at.box.texts[left.id] = `Left ${left.marker}`;
      at.box.offer(
        mailPage(at, { sequence: 1 }, [
          ...at.records,
          mailRecord(left.id, at.address),
        ])
      );
      await run(at.box);
      const markers = [at.message.marker, at.attachment.marker, left.marker];
      // Connect reads the mailbox again from nothing, by a source of its
      // own, which tells nothing deleted: its listing does.
      const again = crypto.randomUUID();
      at.box.offer(
        mailPage(
          at,
          { sequence: 2, source: again, stream: "listing" },
          at.records
        )
      );
      await run(at.box);
      const underWay = await findsEach(at.owner.userId, markers);
      at.box.offer(
        mailPage(
          at,
          { sequence: 3, source: again, stream: "listing", complete: true },
          []
        )
      );
      await run(at.box);

      expect({
        underWay,
        complete: await findsEach(at.owner.userId, markers),
      }).toStrictEqual({
        underWay: [true, true, true],
        complete: [true, true, false],
      });
    }
  );

  it(
    "refuses unread a page of a shared connection's mailbox, as a whole, and one of a person's own at a place",
    setUpTime,
    async () => {
      const at = await ownMail();
      const admin = await signedInApi(idp, "admin");
      const shared = await connectSharedGoogle(admin);
      await chooseAudience(admin.api, shared, { kind: "everyone" });
      const pages = [
        pageEvent(
          { connectionId: shared, sequence: 1, source: at.source, sync: gmail },
          { owner: null },
          at.records
        ),
        mailPage(at, { sequence: 1, place: "INBOX" }, at.records),
      ];
      at.box.offer(...pages);
      await run(at.box);

      expect({
        rejected: at.box.acks.rejected.toSorted(),
        rows: [
          await rowsOf(shared, mailFeed),
          await rowsOf(at.connectionId, mailFeed),
        ],
        contentReads: at.box.contentReads(),
        found: [
          await findsEach(at.owner.userId, [at.message.marker]),
          await findsEach(admin.userId, [at.message.marker]),
          await findsAsCode(admin.userId, at.message.marker),
        ],
      }).toStrictEqual({
        rejected: pages.map(({ id }) => id).toSorted(),
        rows: [
          { sources: [], items: [], sequences: [] },
          { sources: [], items: [], sequences: [] },
        ],
        contentReads: 0,
        found: [[false], [false], false],
      });
    }
  );

  it(
    "moves the native mailbox's rows, messages and attachments onto connect's place under their keys, and its first complete listing takes out what the native sync left",
    setUpTime,
    async () => {
      const at = await ownMail();
      const left = { id: `left-${unique()}`, marker: markerOf() };
      const leftPart = { id: `${left.id}/1`, marker: markerOf() };
      at.box.texts[left.id] = `Left ${left.marker}`;
      at.box.texts[leftPart.id] = `Left prices ${leftPart.marker}`;
      at.box.offer(
        mailPage(at, { sequence: 1 }, [
          ...at.records,
          mailRecord(left.id, at.address),
          mailRecord(leftPart.id, at.address, left.id),
        ])
      );
      await run(at.box);
      const itemsOf = async () => {
        const { results } = await env.DB.prepare(
          "SELECT item_id AS itemId, place, key, store, part_of AS partOf FROM brain_sync_items WHERE connection_id = ? AND feed = ? ORDER BY item_id"
        )
          .bind(at.connectionId, mailFeed)
          .all();
        return results;
      };
      const kept = await itemsOf();
      // As the native sync kept them before the cut-over: the account's
      // own place, a kind, a cursor and a relist's catch-up; no page of
      // connect's applied.
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE brain_sync_sources SET place = 'own', kind = 'mail', cursor = 'history-1', provider = 'google', listing_open = 0, due_at = 0, relist_at = 0, added = 4, changed = 0, removed = 1, throttled = 1 WHERE connection_id = ? AND feed = ?"
        ).bind(at.connectionId, mailFeed),
        env.DB.prepare(
          "UPDATE brain_sync_items SET place = 'own' WHERE connection_id = ? AND feed = ?"
        ).bind(at.connectionId, mailFeed),
        env.DB.prepare(
          "DELETE FROM brain_sync_sequences WHERE connection_id = ? AND feed = ?"
        ).bind(at.connectionId, mailFeed),
        env.DB.prepare(
          "INSERT INTO brain_sync_catch_ups (connection_id, feed, place, item_id) VALUES (?, ?, 'own', ?)"
        ).bind(at.connectionId, mailFeed, left.id),
      ]);
      await cutOver("gmail");
      const [moved, catchUps] = await env.DB.batch([
        env.DB.prepare(
          "SELECT place, kind, cursor, due_at AS dueAt, relist_at AS relistAt, added, changed, removed, throttled, listing_open AS listingOpen, dropped FROM brain_sync_sources WHERE connection_id = ? AND feed = ?"
        ).bind(at.connectionId, mailFeed),
        env.DB.prepare(
          "SELECT count(*) AS count FROM brain_sync_catch_ups WHERE connection_id = ?"
        ).bind(at.connectionId),
      ]);
      const movedItems = await itemsOf();
      // A first listing of connect's source of it that names nothing, as
      // an outage answers one: nothing taken out.
      const after = crypto.randomUUID();
      at.box.offer(
        mailPage(at, { sequence: 1, source: after, stream: "listing" }, [])
      );
      await run(at.box);
      const markers = [
        at.message.marker,
        at.attachment.marker,
        left.marker,
        leftPart.marker,
      ];
      const afterEmpty = await findsEach(at.owner.userId, markers);
      const readsBefore = at.box.contentReads();
      // Its first complete listing: the message deleted since the native
      // sync's last read is left out, and its attachment goes with it.
      at.box.offer(
        mailPage(
          at,
          { sequence: 2, source: after, stream: "listing", complete: true },
          at.records
        )
      );
      await run(at.box);
      const cutOverItems = await itemsOf();

      expect({
        moved: moved?.results,
        catchUps: catchUps?.results,
        movedItems,
        afterEmpty,
        found: await findsEach(at.owner.userId, markers),
        // The kept message and attachment under their keys, their content
        // not read again.
        items: cutOverItems.filter(
          (row) =>
            row.itemId === at.message.id || row.itemId === at.attachment.id
        ),
        contentReads: at.box.contentReads() - readsBefore,
      }).toStrictEqual({
        moved: [
          {
            place: "",
            kind: null,
            cursor: null,
            dueAt: 8_640_000_000_000_000,
            relistAt: 8_640_000_000_000_000,
            added: 0,
            changed: 0,
            removed: 0,
            throttled: 0,
            listingOpen: 0,
            dropped: 0,
          },
        ],
        catchUps: [{ count: 0 }],
        movedItems: kept,
        afterEmpty: [true, true, true, true],
        found: [true, true, false, false],
        items: kept.filter(
          (row) =>
            row.itemId === at.message.id || row.itemId === at.attachment.id
        ),
        contentReads: 0,
      });
    }
  );

  it(
    "names a person's own Google connection to connect, though no native sync of it is left",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const { connectionId } = await connectDrive(owner);
      const box = outbox({});
      await run(box);

      expect({ named: box.named.at(-1)?.includes(connectionId) }).toStrictEqual(
        { named: true }
      );
    }
  );
});

// A person's own Outlook mailbox in the Brain, from connect's declared sync
// of it, read a folder at a time: a place per folder, which connect's last
// whole listing of the person's folders names (`listed`), followed by its
// version as an admin's picks are. The ways it can go wrong come first: a
// folder of another person's or another connection's taken for theirs; a
// page at a folder the listing doesn't name, of the whole mailbox, or of a
// shared connection; an older listing followed after a newer one; a folder
// that left the list kept, or one erased while connect has no whole
// listing of them; a page racing the person's erasure or disconnect; a
// deleted message kept past its page; and the cut-over from the native
// sync losing or doubling a message.
const outlook = {
  type: "microsoft-365/mail",
  action: "me.mailFolders.messages.list",
};
const outlookFeed = "mail";

/** A person's own connection with a message of theirs and its attachment in their inbox, each one's text holding a marker of its own. */
const ownOutlook = async () => {
  const [owner, colleague] = await Promise.all([
    signedInApi(idp, "user"),
    signedInApi(idp, "user"),
  ]);
  const { connectionId } = await personal(owner);
  const address = String(owner.person.email);
  const message = { id: `inbox/m-${unique()}`, marker: markerOf() };
  const attachment = { id: `${message.id}/a1`, marker: markerOf() };
  const box = outbox({
    [message.id]: `Quote ${message.marker}`,
    [attachment.id]: `Prices ${attachment.marker}`,
  });
  return {
    owner,
    colleague,
    connectionId,
    address,
    message,
    attachment,
    box,
    source: crypto.randomUUID(),
    records: [
      mailRecord(message.id, address),
      mailRecord(attachment.id, address, message.id),
    ],
  };
};

type OwnOutlook = Awaited<ReturnType<typeof ownOutlook>>;

/** A page of `at`'s folder `place`, as its owner's. */
const folderPage = (
  at: OwnOutlook,
  of: Omit<PageOf, "connectionId" | "source" | "sync"> & {
    place: string;
    source?: string;
  },
  records: unknown[],
  deleted: string[] = []
) =>
  pageEvent(
    { connectionId: at.connectionId, source: at.source, sync: outlook, ...of },
    { owner: at.owner.userId },
    records,
    deleted
  );

/** Connect's whole listing `version` of `at`'s folders: `places`. */
const foldersOf = (
  at: Pick<OwnOutlook, "connectionId">,
  version: number,
  places: string[]
): BrainSyncPlaces => ({
  connectionId: at.connectionId,
  feed: outlookFeed,
  version,
  places,
});

/** The places core keeps as listed or picked for each sync of `connectionId`. */
const listingsOf = async (connectionId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT feed, places FROM brain_sync_picks WHERE connection_id = ? ORDER BY feed"
  )
    .bind(connectionId)
    .all();
  return z
    .array(z.object({ feed: z.string(), places: z.string() }))
    .parse(results)
    .map(({ feed: of, places }) => ({
      feed: of,
      places: z.array(z.string()).parse(JSON.parse(places)),
    }));
};

/** `at`'s message `name` in `folder`, its text holding a new marker. */
const messageIn = (at: OwnOutlook, folder: string, name: string) => {
  const id = `${folder}/${name}-${unique()}`;
  const marker = markerOf();
  at.box.texts[id] = `${name} ${marker}`;
  return { id, marker, record: mailRecord(id, at.address) };
};

describe("a person's own Outlook mailbox in the Brain", () => {
  beforeAll(parkWorkerSources, setUpTime.timeout);
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "puts the messages of a folder its listing names, with their attachments, in the owner's own store alone, so no colleague, shared chat, App or workflow finds them",
    setUpTime,
    async () => {
      const at = await ownOutlook();
      at.box.lists([foldersOf(at, 1, ["inbox"])]);
      at.box.offer(
        folderPage(
          at,
          { place: "inbox", sequence: 1, stream: "listing", complete: true },
          at.records
        )
      );
      const facts = mailFacts(null);
      at.box.facts.set(at.message.id, facts);
      at.box.facts.set(at.attachment.id, facts);
      await run(at.box);
      await expect(
        factsFor(
          at,
          await firstKeyOf(at.connectionId, at.message.id, outlookFeed)
        )
      ).resolves.toStrictEqual({ owner: [facts], colleague: [], shared: [] });
      await expect(
        factsFor(
          at,
          await firstKeyOf(at.connectionId, at.attachment.id, outlookFeed)
        )
      ).resolves.toStrictEqual({ owner: [null], colleague: [], shared: [] });
      const markers = [at.message.marker, at.attachment.marker];

      expect({
        rows: await rowsOf(at.connectionId, outlookFeed),
        owner: await findsEach(at.owner.userId, markers),
        ownerShared: await findsShared(at.owner.userId, at.message.marker),
        ownerAsCode: await findsAsCode(at.owner.userId, at.message.marker),
        colleague: await findsEach(at.colleague.userId, markers),
      }).toStrictEqual({
        rows: {
          sources: [
            {
              place: "inbox",
              personId: at.owner.userId,
              kind: null,
              dropped: 0,
            },
          ],
          items: [
            {
              itemId: at.message.id,
              place: "inbox",
              key: await firstKeyOf(
                at.connectionId,
                at.message.id,
                outlookFeed
              ),
              store: "own",
            },
            {
              itemId: at.attachment.id,
              place: "inbox",
              key: await firstKeyOf(
                at.connectionId,
                at.attachment.id,
                outlookFeed
              ),
              store: "own",
            },
          ],
          sequences: [{ place: "inbox", sequence: 1 }],
        },
        owner: [true, true],
        ownerShared: false,
        ownerAsCode: false,
        colleague: [false, false],
      });
    }
  );

  it(
    "applies nothing at a folder the person's listing doesn't name, another person's or another connection's of theirs included, and refuses a page of the whole mailbox or of a shared connection",
    setUpTime,
    async () => {
      const at = await ownOutlook();
      const theirOther = await personal(at.owner);
      const colleagues = await personal(at.colleague);
      const admin = await signedInApi(idp, "admin");
      const shared = await connectSharedGoogle(admin);
      await chooseAudience(admin.api, shared, { kind: "everyone" });
      at.box.lists([
        foldersOf(at, 1, ["inbox"]),
        foldersOf(theirOther, 1, ["projects"]),
        foldersOf(colleagues, 1, ["their-inbox"]),
        // Connect lists no shared connection's folders: were it to, a page
        // of one is refused all the same.
        foldersOf({ connectionId: shared }, 1, ["inbox"]),
        // Nor as the places of a sync whose places aren't listed.
        { ...foldersOf(at, 1, ["inbox"]), feed },
      ]);
      // Nor as an admin's picks on a person's own connection.
      at.box.picks([foldersOf(at, 2, ["projects"])]);
      const waiting = [
        folderPage(at, { place: "projects", sequence: 1 }, at.records),
        folderPage(at, { place: "their-inbox", sequence: 1 }, at.records),
        folderPage(at, { place: "unlisted", sequence: 1 }, at.records),
      ];
      const refused = [
        folderPage(at, { place: "", sequence: 1 }, at.records),
        pageEvent(
          {
            connectionId: shared,
            place: "inbox",
            sequence: 1,
            source: at.source,
            sync: outlook,
          },
          { owner: null },
          at.records
        ),
      ];
      at.box.offer(...waiting, ...refused);
      await run(at.box);

      expect({
        rejected: at.box.acks.rejected.toSorted(),
        failed: at.box.acks.failed.toSorted(),
        rows: [
          await rowsOf(at.connectionId, outlookFeed),
          await rowsOf(shared, outlookFeed),
        ],
        contentReads: at.box.contentReads(),
        found: [
          await findsEach(at.owner.userId, [at.message.marker]),
          await findsEach(admin.userId, [at.message.marker]),
        ],
        listings: [await listingsOf(at.connectionId), await listingsOf(shared)],
      }).toStrictEqual({
        rejected: refused.map(({ id }) => id).toSorted(),
        failed: waiting.map(({ id }) => id).toSorted(),
        rows: [
          { sources: [], items: [], sequences: [] },
          { sources: [], items: [], sequences: [] },
        ],
        contentReads: 0,
        found: [[false], [false]],
        listings: [[{ feed: outlookFeed, places: ["inbox"] }], []],
      });
    }
  );

  it(
    "drops a folder its listing no longer names and erases what it kept, never for an older listing that lands after a newer one, nor while connect has no whole listing of them",
    setUpTime,
    async () => {
      const at = await ownOutlook();
      const archived = messageIn(at, "archive", "Archived");
      at.box.lists([foldersOf(at, 1, ["inbox", "archive"])]);
      at.box.offer(
        folderPage(at, { place: "inbox", sequence: 1 }, at.records),
        folderPage(at, { place: "archive", sequence: 1 }, [archived.record])
      );
      await run(at.box);
      const markers = [
        at.message.marker,
        at.attachment.marker,
        archived.marker,
      ];
      const before = await findsEach(at.owner.userId, markers);

      // No whole listing of them (one failed part-way, which connect never
      // answers): nothing is dropped.
      at.box.lists([]);
      await run(at.box);
      await run(at.box);
      const unlisted = await findsEach(at.owner.userId, markers);

      // The archive deleted: dropped at the next run, erased at the one after.
      at.box.lists([foldersOf(at, 2, ["inbox"])]);
      await run(at.box);
      await run(at.box);
      const dropped = await findsEach(at.owner.userId, markers);
      const droppedRows = await rowsOf(at.connectionId, outlookFeed);

      // Back again, read from nothing by a source of connect's own.
      at.box.lists([foldersOf(at, 3, ["inbox", "archive"])]);
      await run(at.box);
      at.box.offer(
        folderPage(
          at,
          { place: "archive", sequence: 1, source: crypto.randomUUID() },
          [archived.record]
        )
      );
      await run(at.box);
      const back = await findsEach(at.owner.userId, markers);

      // The listing it replaced, answered late: nothing dropped.
      at.box.lists([foldersOf(at, 2, ["inbox"])]);
      await run(at.box);
      await run(at.box);
      const lateRows = await rowsOf(at.connectionId, outlookFeed);

      expect({
        before,
        unlisted,
        dropped,
        droppedPlaces: droppedRows.sources.map(({ place }) => place),
        droppedItems: droppedRows.items.map(({ itemId }) => itemId).toSorted(),
        back,
        late: await findsEach(at.owner.userId, markers),
        places: lateRows.sources,
      }).toStrictEqual({
        before: [true, true, true],
        unlisted: [true, true, true],
        dropped: [true, true, false],
        droppedPlaces: ["inbox"],
        droppedItems: [at.message.id, at.attachment.id].toSorted(),
        back: [true, true, true],
        late: [true, true, true],
        places: [
          {
            place: "archive",
            personId: at.owner.userId,
            kind: null,
            dropped: 0,
          },
          { place: "inbox", personId: at.owner.userId, kind: null, dropped: 0 },
        ],
      });
    }
  );

  it(
    "erases a deleted message from its owner's store with the page of its folder that says so, its attachments with it",
    setUpTime,
    async () => {
      const at = await ownOutlook();
      at.box.lists([foldersOf(at, 1, ["inbox"])]);
      at.box.offer(folderPage(at, { place: "inbox", sequence: 1 }, at.records));
      await run(at.box);
      const markers = [at.message.marker, at.attachment.marker];
      const before = await findsEach(at.owner.userId, markers);
      at.box.offer(
        folderPage(at, { place: "inbox", sequence: 2 }, [], [at.message.id])
      );
      await run(at.box);
      const { items } = await rowsOf(at.connectionId, outlookFeed);

      expect({
        before,
        after: await findsEach(at.owner.userId, markers),
        kept: items.map(({ store }) => store),
      }).toStrictEqual({
        before: [true, true],
        after: [false, false],
        kept: [null, null],
      });
    }
  );

  it(
    "adds no folder for a person whose erasure began, nor applies their page, and erases their folders and the listing of them with them",
    setUpTime,
    async () => {
      const at = await ownOutlook();
      const admin = await signedInApi(idp, "admin");
      const late = await ownOutlook();
      at.box.lists([
        foldersOf(at, 1, ["inbox"]),
        foldersOf(late, 1, ["inbox"]),
      ]);
      at.box.offer(folderPage(at, { place: "inbox", sequence: 1 }, at.records));
      await run(at.box);
      const before = await rowsOf(at.connectionId, outlookFeed);
      await erasureBegins(late.owner.userId);
      at.box.offer(
        folderPage(late, { place: "inbox", sequence: 1 }, late.records)
      );
      await run(at.box);
      const listedBefore = await listingsOf(at.connectionId);

      await admin.api.members.remove(at.owner.userId);
      const erased = await admin.api.members.erase(
        at.owner.userId,
        String(at.owner.person.name)
      );

      expect({
        before: before.items.length,
        late: await rowsOf(late.connectionId, outlookFeed),
        lateFound: await finds(late.owner.userId, late.message.marker),
        listedBefore,
        connect: erased.areas.find(({ area }) => area === "connect")?.state,
        after: await rowsOf(at.connectionId, outlookFeed),
        listedAfter: await listingsOf(at.connectionId),
      }).toStrictEqual({
        before: 2,
        late: { sources: [], items: [], sequences: [] },
        lateFound: false,
        listedBefore: [{ feed: outlookFeed, places: ["inbox"] }],
        connect: "complete",
        after: { sources: [], items: [], sequences: [] },
        listedAfter: [],
      });
    }
  );

  it(
    "keeps no listing of a person's folders that their disconnect or erasure overtook between connect's answer and core's copy of it",
    setUpTime,
    async () => {
      const disconnected = await ownOutlook();
      disconnected.box.lists([foldersOf(disconnected, 1, ["inbox"])]);
      disconnected.box.afterNextAnswer(async () => {
        // The person acts now, not at the run's clock.
        vi.useRealTimers();
        await disconnected.owner.api.connections.disconnect(
          disconnected.connectionId
        );
        await drainAuditOutboxes(env);
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      });
      await run(disconnected.box);
      const erased = await ownOutlook();
      erased.box.lists([foldersOf(erased, 1, ["inbox"])]);
      erased.box.afterNextAnswer(async () => {
        await erasureBegins(erased.owner.userId);
      });
      await run(erased.box);

      expect({
        disconnected: await listingsOf(disconnected.connectionId),
        erased: await listingsOf(erased.connectionId),
      }).toStrictEqual({ disconnected: [], erased: [] });
    }
  );

  it(
    "erases the listing of a person's folders with them while core keeps no source of the connection",
    setUpTime,
    async () => {
      const at = await ownOutlook();
      const admin = await signedInApi(idp, "admin");
      at.box.lists([foldersOf(at, 1, ["inbox"])]);
      await run(at.box);
      // Their folders listed, none read yet, and no other source of the
      // connection kept.
      await env.DB.prepare(
        "DELETE FROM brain_sync_sources WHERE connection_id = ?"
      )
        .bind(at.connectionId)
        .run();
      const listedBefore = await listingsOf(at.connectionId);

      await admin.api.members.remove(at.owner.userId);
      const erasure = await admin.api.members.erase(
        at.owner.userId,
        String(at.owner.person.name)
      );

      expect({
        listedBefore,
        connect: erasure.areas.find(({ area }) => area === "connect")?.state,
        listedAfter: await listingsOf(at.connectionId),
      }).toStrictEqual({
        listedBefore: [{ feed: outlookFeed, places: ["inbox"] }],
        connect: "complete",
        listedAfter: [],
      });
    }
  );

  it(
    "erases a person's mail at their disconnect, applying nothing of a page taken before it, and forgets the listing of their folders",
    setUpTime,
    async () => {
      const at = await ownOutlook();
      at.box.lists([foldersOf(at, 1, ["inbox"])]);
      at.box.offer(folderPage(at, { place: "inbox", sequence: 1 }, at.records));
      await run(at.box);
      const before = await finds(at.owner.userId, at.message.marker);
      const laterMessage = messageIn(at, "inbox", "Later");
      at.box.offer(
        folderPage(at, { place: "inbox", sequence: 2 }, [laterMessage.record])
      );
      at.box.beforeNextTake(async () => {
        // The person acts now, not at the run's clock.
        vi.useRealTimers();
        await at.owner.api.connections.disconnect(at.connectionId);
        await drainAuditOutboxes(env);
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      });
      await run(at.box);
      const { sources } = await rowsOf(at.connectionId, outlookFeed);

      expect({
        before,
        after: await findsEach(at.owner.userId, [
          at.message.marker,
          laterMessage.marker,
        ]),
        rows: sources,
        listed: await listingsOf(at.connectionId),
      }).toStrictEqual({
        before: true,
        after: [false, false],
        rows: [],
        listed: [],
      });
    }
  );

  it(
    "moves the native mailbox's folders, messages and attachments onto connect's folders under their keys, and erases what the native sync kept that connect's first listings no longer name",
    setUpTime,
    async () => {
      const at = await ownOutlook();
      const left = messageIn(at, "inbox", "Left");
      const archived = messageIn(at, "archive", "Archived");
      at.box.lists([foldersOf(at, 1, ["inbox", "archive"])]);
      at.box.offer(
        folderPage(at, { place: "inbox", sequence: 1 }, [
          ...at.records,
          left.record,
        ]),
        folderPage(at, { place: "archive", sequence: 1 }, [archived.record])
      );
      await run(at.box);
      const itemsOf = async () => {
        const { results } = await env.DB.prepare(
          "SELECT item_id AS itemId, place, key, store, part_of AS partOf FROM brain_sync_items WHERE connection_id = ? AND feed = ? ORDER BY item_id"
        )
          .bind(at.connectionId, outlookFeed)
          .all();
        return results;
      };
      const kept = await itemsOf();
      // As the native sync kept them before the cut-over: a row per folder
      // with a kind, a cursor and a relist's catch-up, and its listing of
      // the folders; no page of connect's applied, no listing of the
      // folders followed.
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE brain_sync_sources SET kind = 'mail', cursor = 'delta-1', provider = 'microsoft', listing_open = 0, due_at = 0, relist_at = 0, seen_in = 1, added = 4, changed = 0, removed = 1, throttled = 1 WHERE connection_id = ? AND feed = ?"
        ).bind(at.connectionId, outlookFeed),
        env.DB.prepare(
          "INSERT INTO brain_sync_sources (connection_id, feed, place, person_id, provider, kind, cursor, listing, listing_open, due_at, added, changed, removed, relisting, relist_at, leaves_owed, dropped, relist_catch_up) VALUES (?, ?, ':places', ?, 'microsoft', 'mail', 'folders-1', 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)"
        ).bind(at.connectionId, outlookFeed, at.owner.userId),
        env.DB.prepare(
          "DELETE FROM brain_sync_sequences WHERE connection_id = ? AND feed = ?"
        ).bind(at.connectionId, outlookFeed),
        env.DB.prepare(
          "DELETE FROM brain_sync_picks WHERE connection_id = ?"
        ).bind(at.connectionId),
        env.DB.prepare(
          "INSERT INTO brain_sync_catch_ups (connection_id, feed, place, item_id) VALUES (?, ?, 'inbox', ?)"
        ).bind(at.connectionId, outlookFeed, left.id),
      ]);
      await cutOver("outlook_mail");
      const [moved, catchUps] = await env.DB.batch([
        env.DB.prepare(
          "SELECT place, kind, cursor, due_at AS dueAt, relist_at AS relistAt, added, changed, removed, throttled, listing_open AS listingOpen, seen_in AS seenIn, dropped FROM brain_sync_sources WHERE connection_id = ? AND feed = ? ORDER BY place"
        ).bind(at.connectionId, outlookFeed),
        env.DB.prepare(
          "SELECT count(*) AS count FROM brain_sync_catch_ups WHERE connection_id = ?"
        ).bind(at.connectionId),
      ]);
      const movedItems = await itemsOf();
      const declared = {
        kind: null,
        cursor: null,
        dueAt: 8_640_000_000_000_000,
        relistAt: 8_640_000_000_000_000,
        added: 0,
        changed: 0,
        removed: 0,
        throttled: 0,
        listingOpen: 0,
        seenIn: null,
        dropped: 0,
      };
      // Connect's first whole listing of the folders no longer names the
      // archive; its first complete listing of the inbox, by a source of
      // its own, leaves out the message deleted since the native sync's
      // last read.
      at.box.lists([foldersOf(at, 1, ["inbox"])]);
      const readsBefore = at.box.contentReads();
      at.box.offer(
        folderPage(
          at,
          {
            place: "inbox",
            sequence: 1,
            source: crypto.randomUUID(),
            stream: "listing",
            complete: true,
          },
          at.records
        )
      );
      await run(at.box);
      await run(at.box);
      const cutOverItems = await itemsOf();

      expect({
        moved: moved?.results,
        catchUps: catchUps?.results,
        movedItems,
        found: await findsEach(at.owner.userId, [
          at.message.marker,
          at.attachment.marker,
          left.marker,
          archived.marker,
        ]),
        // The kept message and attachment under their keys, their content
        // not read again.
        items: cutOverItems.filter((row) => row.store !== null),
        contentReads: at.box.contentReads() - readsBefore,
      }).toStrictEqual({
        moved: [
          { place: "archive", ...declared },
          { place: "inbox", ...declared },
        ],
        catchUps: [{ count: 0 }],
        movedItems: kept,
        found: [true, true, false, false],
        items: kept.filter(
          (row) =>
            row.itemId === at.message.id || row.itemId === at.attachment.id
        ),
        contentReads: 0,
      });
    }
  );
});

// Who a person's own items reach, sync by sync: only the files of their
// own Google Drive go where their readers say (a file shared with a
// colleague to the company's store, for exactly its readers); a message
// of Gmail or Outlook and an event of either calendar stay their owner's
// own, whoever else they name.
/** The store item `id` of `connectionId` is in. */
const storeOf = async (connectionId: string, id: string) =>
  await env.DB.prepare(
    "SELECT store FROM brain_sync_items WHERE connection_id = ? AND item_id = ?"
  )
    .bind(connectionId, id)
    .first("store");

describe("who what a person's own syncs bring reaches", () => {
  beforeAll(parkWorkerSources, setUpTime.timeout);
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "routes a Drive file by its readers, and keeps a Gmail or Outlook message and a Google or Microsoft calendar event naming the same colleague for their owner alone",
    setUpTime,
    async () => {
      const [owner, calendarOwner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      // The colleague proves their account by their own connection.
      await personal(colleague);
      const mine = await personal(owner);
      // A Google calendar of another person's: a connection has one
      // calendar sync.
      const googleCalendars = await personal(calendarOwner);
      const syncs = [
        {
          name: "drive",
          owner,
          connectionId: mine.connectionId,
          sync: {
            type: "google-workspace/drive",
            action: "drive.changes.list",
          },
          kind: "file",
        },
        {
          name: "gmail",
          owner,
          connectionId: mine.connectionId,
          sync: gmail,
          kind: "mail",
        },
        {
          name: "outlook",
          owner,
          connectionId: mine.connectionId,
          sync: outlook,
          kind: "mail",
          place: "inbox",
        },
        {
          name: "microsoftCalendar",
          owner,
          connectionId: mine.connectionId,
          sync: { type, action: "me.calendarView.list" },
          kind: "event",
        },
        {
          name: "googleCalendar",
          owner: calendarOwner,
          connectionId: googleCalendars.connectionId,
          sync: {
            type: "google-workspace/calendar",
            action: "calendar.calendars.primary.events.list",
          },
          kind: "event",
        },
      ] as const;
      const items = syncs.map((each) => ({
        ...each,
        id: `${each.name}-${unique()}`,
        marker: markerOf(),
        // A file the sync hands over on its own, part of nothing, naming
        // the colleague as well: only the Drive's goes by its readers.
        file: { id: `${each.name}-file-${unique()}`, marker: markerOf() },
      }));
      type Item = (typeof items)[number];
      const box = outbox(
        Object.fromEntries(
          items.flatMap(({ id, name, marker, file }) => [
            [id, `${name} ${marker}`],
            [file.id, `${name} file ${file.marker}`],
          ])
        )
      );
      box.lists([foldersOf(mine, 1, ["inbox"])]);
      box.offer(
        ...items.map((item) =>
          pageEvent(
            {
              connectionId: item.connectionId,
              sync: item.sync,
              ...("place" in item ? { place: item.place } : {}),
              sequence: 1,
              source: crypto.randomUUID(),
            },
            { owner: item.owner.userId },
            [item.id, item.file.id].map((id, index) => ({
              id,
              kind: index === 0 ? item.kind : "file",
              version: "1",
              changedAt: "2026-11-10T09:00:00Z",
              title: item.name,
              // Its owner and the colleague.
              readers: [
                { kind: "account", id: String(item.owner.person.oid) },
                { kind: "account", id: String(colleague.person.oid) },
              ],
              changedBy: null,
              partOf: null,
            }))
          )
        )
      );
      await run(box);
      const reached = async (personOf: (item: Item) => Person) =>
        Object.fromEntries(
          await Promise.all(
            items.map(
              async (item) =>
                [
                  item.name,
                  [
                    await finds(personOf(item).userId, item.marker),
                    await finds(personOf(item).userId, item.file.marker),
                  ],
                ] as const
            )
          )
        );

      expect({
        stores: Object.fromEntries(
          await Promise.all(
            items.map(
              async ({ name, connectionId, id, file }) =>
                [
                  name,
                  [
                    await storeOf(connectionId, id),
                    await storeOf(connectionId, file.id),
                  ],
                ] as const
            )
          )
        ),
        owner: await reached((item) => item.owner),
        colleague: await reached(() => colleague),
        rejected: box.acks.rejected,
      }).toStrictEqual({
        stores: {
          drive: ["shared", "shared"],
          gmail: ["own", "own"],
          outlook: ["own", "own"],
          microsoftCalendar: ["own", "own"],
          googleCalendar: ["own", "own"],
        },
        owner: {
          drive: [true, true],
          gmail: [true, true],
          outlook: [true, true],
          microsoftCalendar: [true, true],
          googleCalendar: [true, true],
        },
        colleague: {
          drive: [true, true],
          gmail: [false, false],
          outlook: [false, false],
          microsoftCalendar: [false, false],
          googleCalendar: [false, false],
        },
        rejected: [],
      });
    }
  );

  it(
    "updates an unchanged calendar event in place under the same Brain item when its format version bumps, then writes nothing on a repeat",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const { connectionId } = await personal(owner);
      const source = crypto.randomUUID();
      const oldText =
        "Title: Weekly sync\nStart: 2026-11-20T10:00:00Z\nEnd: 2026-11-20T10:30:00Z\nAttendees: Sarah <sarah@acme.test>\n\nAgenda";
      const newText =
        "Format: calendar-v2\nTitle: Weekly sync\nStart: 2026-11-20T10:00:00Z\nEnd: 2026-11-20T10:30:00Z\nVideo call: https://meet.google.com/abc-defg-hij\nLink: https://www.google.com/calendar/event?eid=1\nYour response: accepted\nAttendee: Sarah <sarah@acme.test> (accepted)\n\nAgenda";
      const box = outbox({ "ev-1": oldText });
      box.offer(
        pageEvent(
          {
            connectionId,
            sequence: 1,
            source,
            stream: "listing",
            complete: true,
          },
          { owner: owner.userId },
          [eventRecord("ev-1", [], "etag-1")]
        )
      );
      await run(box);

      const readVersion = async () => {
        const result = await env.DB.prepare(
          "SELECT item_id AS itemId, key, version FROM brain_sync_items WHERE connection_id = ? AND feed = ?"
        )
          .bind(connectionId, feed)
          .all<{ itemId: string; key: string; version: number }>();
        return result.results;
      };

      const beforeRows = await readVersion();
      const beforeKey = beforeRows[0]?.key ?? "";
      const beforeReads = box.contentReads();

      // Next relist (connect delivers a daily relist on the wire as `stream: "listing"`,
      // which core's brain-sync.ts maps to `relist`) bumps the format version (`v2:etag-1`).
      box.texts["ev-1"] = newText;
      box.offer(
        pageEvent(
          {
            connectionId,
            sequence: 2,
            source,
            stream: "listing",
            complete: true,
          },
          { owner: owner.userId },
          [eventRecord("ev-1", [], "v2:etag-1")]
        )
      );
      await run(box);

      const afterFirstReads = box.contentReads();
      const afterRows = await readVersion();
      const reader = await ownSyncedReaderAs(env, owner.userId);
      const storedText = await reader.version({
        source: { producer: "sync", id: beforeKey },
        version: afterRows[0]?.version ?? 0,
      });

      // Repeating the same v2 version on a subsequent relist reads and writes nothing.
      box.offer(
        pageEvent(
          {
            connectionId,
            sequence: 3,
            source,
            stream: "listing",
            complete: true,
          },
          { owner: owner.userId },
          [eventRecord("ev-1", [], "v2:etag-1")]
        )
      );
      await run(box);

      const afterSecondReads = box.contentReads();
      const repeatRows = await readVersion();

      expect({
        beforeCount: beforeRows.length,
        beforeVersion: beforeRows[0]?.version,
        sameKey: afterRows[0]?.key === beforeKey,
        afterCount: afterRows.length,
        afterVersion: afterRows[0]?.version,
        repeatVersion: repeatRows[0]?.version,
        rewrittenHasNewHeaders:
          storedText?.text.startsWith("ev-1\n\nFormat: calendar-v2\n") ===
            true &&
          storedText.text.includes(
            "Video call: https://meet.google.com/abc-defg-hij"
          ) &&
          storedText.text.includes(
            "Attendee: Sarah <sarah@acme.test> (accepted)"
          ),
        firstRelistContentReads: afterFirstReads - beforeReads,
        secondRelistContentReads: afterSecondReads - afterFirstReads,
      }).toStrictEqual({
        beforeCount: 1,
        beforeVersion: 1,
        sameKey: true,
        afterCount: 1,
        afterVersion: 2,
        repeatVersion: 2,
        rewrittenHasNewHeaders: true,
        firstRelistContentReads: 1,
        secondRelistContentReads: 0,
      });
    }
  );
});
