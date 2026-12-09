import type { OutboxedConnectorEvent } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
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
import { recallAs } from "../src/brain-next.ts";
import { appliedOf, connectWith } from "./brain-sync-libraries-world.ts";
import {
  budget,
  connectSampleFeed,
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
    action: "me.calendarView.list",
    type,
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
  const given = connectWith({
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
          return text === undefined
            ? []
            : [{ id, content: { type: "text", text } }];
        }),
        notHeld: [],
      });
    },
    syncBrainSources: async (request) => {
      named.push(
        z.object({ connections: z.array(z.string()) }).parse(request)
          .connections
      );
      return await env.CONNECT.syncBrainSources(request);
    },
  });
  return {
    given,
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

/** The rows core keeps of `connectionId`'s calendar. */
const rowsOf = async (connectionId: string) => {
  const [sources, items, sequences] = await env.DB.batch([
    env.DB.prepare(
      "SELECT place, person_id AS personId, kind, dropped FROM brain_sync_sources WHERE connection_id = ? AND feed = ? ORDER BY place"
    ).bind(connectionId, feed),
    env.DB.prepare(
      "SELECT item_id AS itemId, place, key, store FROM brain_sync_items WHERE connection_id = ? AND feed = ? ORDER BY item_id"
    ).bind(connectionId, feed),
    env.DB.prepare(
      "SELECT place, sequence FROM brain_sync_sequences WHERE connection_id = ? AND feed = ? ORDER BY place"
    ).bind(connectionId, feed),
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

/** The key an event of `connectionId`'s calendar is first added under. */
const firstKeyOf = async (
  connectionId: string,
  itemId: string
): Promise<string> =>
  `${connectionId}/1/${await sha256Hex(JSON.stringify([feed, itemId]))}`;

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

/** Runs core's migration that moves the native calendars onto connect's sync. */
const cutOver = async (): Promise<void> => {
  const migrations = z
    .array(z.object({ name: z.string(), queries: z.array(z.string()) }))
    .parse(testBinding("CORE_MIGRATIONS"));
  const moving =
    migrations.find(({ name }) => name.endsWith("_calendars_cut_over.sql"))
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
    }
  );

  it(
    "erases an event the calendar deleted from its owner's store with the page that says so, holding nothing for a later page",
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
        "SELECT leaves_owed AS leavesOwed, (SELECT count(*) FROM brain_sync_items WHERE connection_id = ?1 AND feed = ?2 AND held_since IS NOT NULL) AS held FROM brain_sync_sources WHERE connection_id = ?1 AND feed = ?2"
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
        owed: [{ leavesOwed: 0, held: 0 }],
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
});
