import { createAuditEvent } from "@grasp-os/shared/audit";
import {
  brainReportPath,
  brainReportPurpose,
  brainReportSchema,
} from "@grasp-os/shared/brain-report";
import type {
  BrainReport,
  BrainSyncConnection,
} from "@grasp-os/shared/brain-report";
import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import { sha256Hex, toHex } from "@grasp-os/shared/encoding";
import type { EventsStoppedNotification } from "@grasp-os/shared/notifications";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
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

import { drainAuditOutboxes } from "../src/audit-drains.ts";
import { connectStatesWithinMs, syncForStaff } from "../src/brain-sync.ts";
import {
  noticesPerBatch,
  noticeSources,
} from "../src/connector-source-notices.ts";
import { chooseAudience } from "./brain-audiences.ts";
import {
  connectWith,
  feed,
  pick,
  pickedLibrary,
  runOnce,
  settle,
  worldOf,
} from "./brain-sync-libraries-world.ts";
import type { PickedLibrary } from "./brain-sync-libraries-world.ts";
import {
  connectSharedLibraries,
  idp,
  ownSourcesOnly,
  parkWorkerSources,
  setUpTime,
  sharePointHolds,
  signInShared,
} from "./brain-sync-world.ts";
import type { Person } from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { outcome, routed, signedInApi, unique } from "./sign-in.ts";
import { adminCallSecret, connectDb } from "./test-env.ts";

mockIdpWith(idp);

// A connector's declared sync (the SharePoint libraries an admin picks on
// a shared Microsoft 365 connection), which connect reads, as Grasp's
// staff see it in Brain health (src/brain-sync.ts `syncForStaff`, merged
// with connect's `brainSyncStates`), and who is told when connect stops
// reading it (src/connector-source-notices.ts). Through core's RPC and
// clock, the admin's signed read, the real connect and the Microsoft 365
// connector, with Graph mocked at its host
// (test/sharepoint-libraries-fake.ts).
//
// The ways it can fail, each held here:
//
// - Fine while it fails: a failing, rate-limited or behind declared sync
//   reads as fine, its rows here being never due. Each is named as a
//   native sync's state is. Its relist is never claimed either way:
//   connect keeps when it is due in each source's own object, which a
//   staff page doesn't read.
// - Fine while its sign-in is gone: connect counts no failure of a source
//   whose connection needs connecting again, and waits it out. It is named
//   as a native sync's is, `sync.inactive`.
// - Connect unreachable or slow: its places read as fine for want of an
//   answer. They are said to be unread instead, within core's deadline;
//   and the whole says connect didn't answer, also while core keeps no
//   row of any sync connect reads.
// - A place connect reads that core keeps no row of yet (a library
//   deleted before its first page) shows nowhere; and a place core keeps
//   that connect no longer reads shows as fine. The first is named with
//   its connection's sync, the second as not read by connect.
// - A vendor's message, which can name people, reaching staff or a
//   notice: only codes and times leave connect, and core names the codes.
// - Nobody told: a Brain sync has no trigger owners. Its stop tells the
//   company connection's admins, a personal connection's owner, never a
//   member who can't fix it, nor anyone for a connection disconnected.
// - Told on every poll, or twice for one stretch: once, by the stop's
//   event, however often a drain hands it over and however often the
//   source fails again in the stretch. A later stretch is told again, as
//   a notice of its own that an earlier one's dismissal doesn't hide.
// - Never told: connect says a stop once a stretch, so a drain that takes
//   it without telling anyone, or that can't tell just then, loses it.
//   Every drain of connect's outbox tells, the one an AI key's change
//   starts too; one that can't keeps the stop, and no other event.
// - Told of what is gone: the connection disconnected since, by a notice
//   written before it or one landing after; or, to an admin no more, of a
//   company connection they can't fix: neither listed nor counted, and
//   not theirs to set aside or mark read, whatever ID they send, so it
//   waits unread should they be an admin again.
// - Too many to tell at once: many libraries' stops, each to every admin,
//   in one write D1 refuses the same way at every drain. They are written
//   some at a time, and a write that fails midway is taken up again.
// - A member reading Brain health: the report is the admin's signed read
//   alone (brain-report.test.ts holds a member's session refused).

const staffEmail = "grace.hopper@grasp.test";

/**
 * The run whose failed read tells a declared sync's people, its failures
 * in a row reaching connect's bound (events.ts `syncFailedLimit`).
 */
const toldBy = 48;

/** Reads the report as the admin does, signed for a read, at core's clock now. */
const readReport = async (): Promise<{
  text: string;
  report: BrainReport | null;
}> => {
  const body = JSON.stringify({
    sentAt: new Date().toISOString(),
    staff: { email: staffEmail },
  });
  const key = await hkdfHmacKey(adminCallSecret(), brainReportPurpose, [
    "sign",
  ]);
  const signature = toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))
    )
  );
  const response = await routed(brainReportPath, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [platformUpdateSignatureHeader]: signature,
    },
    body,
  });
  const text = await response.text();
  const parsed = brainReportSchema.safeParse(
    response.ok ? JSON.parse(text) : null
  );
  return { text, report: parsed.success ? parsed.data : null };
};

/**
 * Reads the report as the admin does with core's clock `aheadMs` on from
 * now, as though no run had read anything meanwhile: connect's times are
 * its own clock's, which a test can't move.
 */
const readReportLater = async (aheadMs: number) => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + aheadMs });
  try {
    return await readReport();
  } finally {
    vi.useRealTimers();
  }
};

/** The libraries sync of `connectionId` as `report` shows it. */
const librariesOf = async (
  report: BrainReport | null,
  connectionId: string
): Promise<BrainSyncConnection> => {
  const digest = await sha256Hex(connectionId);
  const hash = digest.slice(0, 12);
  const row = (report?.sync?.connections ?? []).find(
    (each) => each.connection === hash && each.feed === feed
  );
  if (row === undefined) {
    throw new Error(`Expected the libraries sync of ${connectionId}`);
  }
  return row;
};

/** What staff read of a sync's state: all but its counts and times. */
const stateOf = ({
  failing,
  error,
  behindSince,
  relistOverdue,
  unread,
}: BrainSyncConnection) => ({
  failing,
  code: error?.code ?? null,
  behind: behindSince !== null,
  relistOverdue,
  unread: unread ?? null,
});

const fine = {
  failing: false,
  code: null,
  behind: false,
  relistOverdue: false,
  unread: null,
};

/** `library`'s Graph failing every call of its drive as `failing` says. */
const failsWith = async (
  library: PickedLibrary,
  failing: NonNullable<ReturnType<typeof worldOf>["failing"]>
): Promise<void> => {
  await sharePointHolds(library.subject, {
    ...worldOf({ [library.docs]: library.files }, library.contents),
    failing,
  });
};

/** A message a vendor might answer with, naming someone. */
const vendorSays = "The item of jane.doe@acme.test was not found";

/**
 * An admin's shared connection with one library picked whose delta never
 * answers, from its first read on (deleted as it was picked, say): core
 * gets no page of it. Its connection's ID.
 */
const unreadLibrary = async (): Promise<{ connectionId: string }> => {
  const admin = await signedInApi(idp, "admin");
  const docs = `b!docs-${unique()}`;
  const { connectionId } = await connectSharedLibraries(admin, {
    ...worldOf({ [docs]: [] }, {}),
    failing: { status: 404, message: vendorSays, tokens: ["latest", ""] },
  });
  await chooseAudience(admin.api, connectionId, { kind: "everyone" });
  await pick(admin, connectionId, [docs]);
  return { connectionId };
};

/** The stops of sources the Brain syncs that `person` is told of, as listed. */
const brainStopsToldTo = async (
  person: Person
): Promise<EventsStoppedNotification[]> => {
  const { notifications } = await person.api.notifications.list();
  return notifications.flatMap((notification) =>
    notification.type === "events_stopped" && notification.readFor === "brain"
      ? [notification]
      : []
  );
};

/** A connection connect holds, inserted as its tests insert one: shared, or `owner`'s. */
const connectionAtConnect = async ({
  owner,
  status = "active",
}: {
  owner?: string;
  status?: string;
} = {}): Promise<string> => {
  const id = `connection-${unique()}`;
  const account = `synced-${unique()}@acme.test`;
  const now = Date.now();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_name, account_email, created_at, updated_at) VALUES (?, 'microsoft', ?, ?, ?, 'native', 'microsoft-365', ?, ?, ?, ?)"
    )
    .bind(
      id,
      owner === undefined ? "shared" : "personal",
      owner ?? null,
      status,
      account,
      account,
      now,
      now
    )
    .run();
  return id;
};

/** Connect's record that it stopped reading a source of the Brain's on `connectionId`, as events.ts writes it. */
const brainStop = (connectionId: string, resource: string) =>
  createAuditEvent(
    {
      actor: { type: "system" },
      action: "connection.events.failed",
      target: { type: "connection", id: connectionId },
      detail: {
        type: "microsoft-365/libraries",
        resource,
        consumer: "brain",
        status: 404,
        failures: 48,
        // Never recorded by connect; not read here if it were.
        message: vendorSays,
      },
    },
    "connect"
  );

/** Puts `event` in connect's outbox, as connect writes one with what it records. */
const inConnectOutbox = async (
  event: ReturnType<typeof createAuditEvent>
): Promise<void> => {
  await connectDb()
    .prepare(
      "INSERT INTO audit_outbox (id, event, created_at) VALUES (?, ?, ?)"
    )
    .bind(event.id, JSON.stringify(event), Date.now())
    .run();
};

/** Which of `events` connect's outbox still holds, by their IDs. */
const heldInOutbox = async (
  events: readonly { id: string }[]
): Promise<string[]> => {
  const { results } = await connectDb()
    .prepare(
      "SELECT id FROM audit_outbox WHERE id IN (SELECT value FROM json_each(?))"
    )
    .bind(JSON.stringify(events.map(({ id }) => id)))
    .all<{ id: string }>();
  return results.map(({ id }) => id);
};

/** The connections of the Brain stops `person` is told of, those in `among` alone. */
const toldOfAmong = async (
  person: Person,
  among: readonly string[]
): Promise<string[]> => {
  const told = await brainStopsToldTo(person);
  return told
    .map(({ connection }) => connection)
    .filter((connection) => among.includes(connection))
    .toSorted();
};

describe("a connector's declared sync in Brain health, and who is told when it stops", () => {
  beforeAll(parkWorkerSources, setUpTime.timeout);
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "says connect didn't answer while core keeps no row of a library connect reads, and shows it once connect does",
    setUpTime,
    async () => {
      const { connectionId } = await unreadLibrary();
      await runOnce(connectionId);
      const digest = await sha256Hex(connectionId);
      const hash = digest.slice(0, 12);
      const saidIn = (
        sync:
          | Pick<
              NonNullable<BrainReport["sync"]>,
              "connections" | "connectAnswered"
            >
          | undefined
      ) => ({
        answered: sync?.connectAnswered,
        shown: sync?.connections?.some(({ connection }) => connection === hash),
      });

      const unanswered = await syncForStaff(
        connectWith({
          brainSyncStates: async () => {
            await Promise.resolve();
            throw new Error("Connect didn't answer");
          },
        })
      );
      const { report } = await readReport();

      expect({
        unanswered: saidIn(unanswered),
        answered: saidIn(report?.sync),
      }).toStrictEqual({
        unanswered: { answered: false, shown: false },
        answered: { answered: true, shown: true },
      });
    }
  );

  it(
    "says a declared sync that reads on is fine, one behind once a run of the clock went by without reading it, and never that its relist is past its day, which connect doesn't say",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      await settle(library.connectionId);

      const now = await readReport();
      const behind = await readReportLater(20 * 60_000);
      const days = await readReportLater(3 * 24 * 60 * 60_000);

      expect({
        now: stateOf(await librariesOf(now.report, library.connectionId)),
        behind: stateOf(await librariesOf(behind.report, library.connectionId)),
        days: stateOf(await librariesOf(days.report, library.connectionId)),
      }).toStrictEqual({
        now: fine,
        behind: { ...fine, behind: true },
        days: { ...fine, behind: true },
      });
    }
  );

  it(
    "names a declared sync whose reads fail, or that the vendor rate limits, by a code alone, never what the vendor said",
    setUpTime,
    async () => {
      const [failing, limited] = await Promise.all([
        pickedLibrary(),
        pickedLibrary(),
      ]);
      await Promise.all([
        settle(failing.connectionId),
        settle(limited.connectionId),
      ]);
      // Its drive deleted, say; and a vendor that asks to wait a minute.
      await failsWith(failing, { status: 404, message: vendorSays });
      await failsWith(limited, {
        status: 429,
        message: vendorSays,
        retryAfter: 60,
      });
      await runOnce(failing.connectionId);
      await runOnce(limited.connectionId);

      const { text, report } = await readReport();

      expect({
        failing: stateOf(await librariesOf(report, failing.connectionId)),
        limited: stateOf(await librariesOf(report, limited.connectionId)),
        said: text.includes("jane.doe"),
      }).toStrictEqual({
        failing: { ...fine, failing: true, code: "sync.failed" },
        limited: { ...fine, failing: true, code: "sync.throttled" },
        said: false,
      });
    }
  );

  it(
    "names a declared sync whose connection's sign-in the provider refused as one to connect again, as a native sync's, over a failure from before, and fine once connected again",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      await settle(library.connectionId);
      await failsWith(library, { status: 404, message: vendorSays });
      await runOnce(library.connectionId);
      const failing = await readReport();
      // Its access ran out, and the provider refuses to renew it: connect
      // finds so as it reads (tokens.ts `markDead`).
      await connectDb()
        .prepare(
          "UPDATE connection_tokens SET access_expires_at = 0 WHERE connection_id = ?"
        )
        .bind(library.connectionId)
        .run();
      await runOnce(library.connectionId);
      await runOnce(library.connectionId);
      const refused = await readReport();
      await sharePointHolds(
        library.subject,
        worldOf({ [library.docs]: library.files }, library.contents)
      );
      const again = await signInShared(library.admin, library.subject);
      await settle(library.connectionId);
      const connected = await readReport();

      expect({
        failing: stateOf(
          await librariesOf(failing.report, library.connectionId)
        ),
        refused: stateOf(
          await librariesOf(refused.report, library.connectionId)
        ),
        again,
        connected: stateOf(
          await librariesOf(connected.report, library.connectionId)
        ),
      }).toStrictEqual({
        failing: { ...fine, failing: true, code: "sync.failed" },
        refused: { ...fine, failing: true, code: "sync.inactive" },
        again: { id: library.connectionId, status: "active" },
        connected: fine,
      });
    }
  );

  it(
    "names a place connect reads that core keeps nothing of yet with its connection's sync, and a place core keeps that connect doesn't read as not read",
    setUpTime,
    async () => {
      const [unseen, kept] = await Promise.all([
        unreadLibrary(),
        pickedLibrary(),
      ]);
      await settle(kept.connectionId);
      await runOnce(unseen.connectionId);
      const before = await readReport();
      // Connect stops reading every place of the Brain's, as core naming
      // none of its connections has it (the next run names them again).
      await env.CONNECT.syncBrainSources({
        connections: [],
        syncs: [],
        dropped: [],
      });
      const after = await readReport();
      const unseenRow = await librariesOf(before.report, unseen.connectionId);

      expect({
        unseen: {
          ...stateOf(unseenRow),
          phase: unseenRow.phase,
          items: unseenRow.items,
          syncedAt: unseenRow.syncedAt,
          provider: unseenRow.provider,
        },
        keptBefore: stateOf(
          await librariesOf(before.report, kept.connectionId)
        ),
        keptAfter: stateOf(await librariesOf(after.report, kept.connectionId)),
      }).toStrictEqual({
        unseen: {
          ...fine,
          failing: true,
          code: "sync.failed",
          phase: "listing",
          items: 0,
          syncedAt: null,
          provider: "microsoft",
        },
        keptBefore: fine,
        keptAfter: { ...fine, unread: "not_read" },
      });
    }
  );

  it(
    "says connect couldn't be reached or didn't answer in time, never that its places are fine",
    setUpTime,
    async () => {
      const library = await pickedLibrary();
      await settle(library.connectionId);
      const digest = await sha256Hex(library.connectionId);
      const hash = digest.slice(0, 12);
      const stateIn = (sync: Awaited<ReturnType<typeof syncForStaff>>) => {
        const row = sync.connections.find(
          (each) => each.connection === hash && each.feed === feed
        );
        return row === undefined ? null : stateOf(row);
      };

      const unreachable = await syncForStaff(
        connectWith({
          brainSyncStates: async () => {
            await Promise.resolve();
            throw new Error("Connect didn't answer");
          },
        })
      );
      // A connect that never answers: core's clock runs on to its deadline.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const waiting = syncForStaff(
        connectWith({
          brainSyncStates: async () =>
            await Promise.withResolvers<never>().promise,
        })
      );
      await vi.advanceTimersByTimeAsync(connectStatesWithinMs);
      const slow = await waiting;
      vi.useRealTimers();

      expect({
        unreachable: stateIn(unreachable),
        slow: stateIn(slow),
      }).toStrictEqual({
        unreachable: { ...fine, unread: "unreachable" },
        slow: { ...fine, unread: "unreachable" },
      });
    }
  );

  it(
    "tells a company connection's admins once when connect stops reading its declared sync, however often it is handed over or fails again, and no member",
    // Some hundred runs of the clock, most of them refused.
    { timeout: 300_000 },
    async () => {
      const library = await pickedLibrary();
      await settle(library.connectionId);
      // Its drive deleted: every read refused, run after run, until connect
      // reads it only daily and says so, at its bound (events.ts
      // `syncFailedLimit`, some two days of tries); then a few runs more,
      // each read refused again, and every drain handing it over again.
      await failsWith(library, { status: 404, message: vendorSays });
      let runs = 0;
      let toldAt = 0;
      while (runs < toldBy + 3) {
        // oxlint-disable-next-line no-await-in-loop -- one run after another, as the clock runs them
        await runOnce(library.connectionId);
        // oxlint-disable-next-line no-await-in-loop -- each run's events drained before the next
        await drainAuditOutboxes(env);
        runs += 1;
        if (toldAt === 0) {
          // oxlint-disable-next-line no-await-in-loop -- whether this run told it
          const so = await brainStopsToldTo(library.admin);
          toldAt = so.length > 0 ? runs : 0;
        }
      }
      await drainAuditOutboxes(env);
      const told = await brainStopsToldTo(library.admin);
      const { report } = await readReport();
      // On Home, as a notice the admin can mark done.
      const cardsOf = async () => {
        const waiting = await library.admin.api.waiting.list();
        return {
          waiting,
          cards: waiting.items.flatMap((item) =>
            item.kind === "stoppedEvents" &&
            item.notification.readFor === "brain"
              ? [item.id]
              : []
          ),
        };
      };
      const before = await cardsOf();
      const [card] = before.cards;
      if (card === undefined) {
        throw new Error("Expected the Brain stop on Home");
      }
      await library.admin.api.waiting.dismiss({
        itemId: card,
        kind: "stoppedEvents",
      });
      const done = await cardsOf();
      // Its drive back: a page of its changes ends the stretch (connect's
      // sync-reads.test.ts holds when). Then every read refused again, run
      // after run, as long: another stretch, whose stop connect writes and
      // a drain hands over as it did the first.
      await sharePointHolds(
        library.subject,
        worldOf({ [library.docs]: library.files }, library.contents)
      );
      await settle(library.connectionId);
      await drainAuditOutboxes(env);
      const recovered = await brainStopsToldTo(library.admin);
      await failsWith(library, { status: 404, message: vendorSays });
      let againAt = 0;
      for (let run = 1; run <= toldBy + 3 && againAt === 0; run += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one run after another, as the clock runs them
        await runOnce(library.connectionId);
        // oxlint-disable-next-line no-await-in-loop -- each run's events drained before the next
        await drainAuditOutboxes(env);
        // oxlint-disable-next-line no-await-in-loop -- whether this run told it
        const so = await brainStopsToldTo(library.admin);
        againAt = so.length > 1 ? run : 0;
      }
      const again = await brainStopsToldTo(library.admin);
      const after = await cardsOf();

      expect({
        toldAt,
        admin: told.map(({ connection, event, resource, reason }) => ({
          connection,
          event,
          resource,
          reason,
        })),
        member: await brainStopsToldTo(library.member),
        state: stateOf(await librariesOf(report, library.connectionId)),
        home: {
          before: before.cards.length,
          dismissed: done.waiting.itemStates[card]?.status,
          recovered: recovered.length,
          againAt,
          again: again.length,
          shown: after.cards.filter(
            (each) => after.waiting.itemStates[each] === undefined
          ).length,
        },
      }).toStrictEqual({
        toldAt: toldBy,
        admin: [
          {
            connection: library.connectionId,
            event: "microsoft-365/libraries",
            resource: library.docs,
            // The connector's refusal reaches connect as a failure.
            reason: "failed",
          },
        ],
        member: [],
        state: { ...fine, failing: true, code: "sync.failed" },
        home: {
          before: 1,
          dismissed: "dismissed",
          recovered: 1,
          againAt: toldBy,
          again: 2,
          // The second stretch's notice, never hidden by the first's
          // dismissal.
          shown: 1,
        },
      });
    }
  );

  it(
    "tells a personal connection's owner alone, a company connection's admins alone, and nobody of a connection disconnected since, once each",
    setUpTime,
    async () => {
      const [owner, admin, member] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
      ]);
      const [personal, shared, gone] = await Promise.all([
        connectionAtConnect({ owner: owner.userId }),
        connectionAtConnect(),
        connectionAtConnect({ status: "disconnected" }),
      ]);
      const events = [
        brainStop(personal, "folder-1"),
        brainStop(shared, "b!docs"),
        brainStop(gone, "b!gone"),
      ];
      await noticeSources(env, events);
      // A drain cut short hands the same events over again.
      await noticeSources(env, events);

      const toldOf = async (person: Person) => {
        const told = await brainStopsToldTo(person);
        return told
          .filter(({ connection }) =>
            [personal, shared, gone].includes(connection)
          )
          .map(({ connection, reason, resource }) => ({
            connection,
            reason,
            resource,
          }));
      };

      expect({
        owner: await toldOf(owner),
        admin: await toldOf(admin),
        member: await toldOf(member),
      }).toStrictEqual({
        owner: [
          { connection: personal, reason: "failed", resource: "folder-1" },
        ],
        admin: [{ connection: shared, reason: "failed", resource: "b!docs" }],
        member: [],
      });
    }
  );

  it(
    "tells of a stop the drain an AI key's change starts takes from connect's outbox, as the clock's does",
    setUpTime,
    async () => {
      const admin = await signedInApi(idp, "admin");
      const shared = await connectionAtConnect();
      // What other tests left first: the drain takes one batch.
      await drainAuditOutboxes(env);
      await inConnectOutbox(brainStop(shared, "b!docs"));

      await admin.api.aiProviders.add({
        provider: "anthropic",
        key: `key-${unique()}`,
      });

      await vi.waitFor(async () => {
        await expect(toldOfAmong(admin, [shared])).resolves.toStrictEqual([
          shared,
        ]);
      });
    }
  );

  it(
    "keeps a stop nobody could be told of for the next drain, which tells it once, and holds no other event",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const personal = await connectionAtConnect({ owner: owner.userId });
      const stop = brainStop(personal, "folder-1");
      const other = createAuditEvent(
        {
          actor: { type: "system" },
          action: "connection.events.read",
          target: { type: "connection", id: personal },
          detail: { type: "microsoft-365/mail", count: 1 },
        },
        "connect"
      );
      await inConnectOutbox(stop);
      await inConnectOutbox(other);

      await drainAuditOutboxes(
        connectWith({
          connectionOwners: async () => {
            await Promise.resolve();
            throw new Error("Connect didn't answer");
          },
        })
      );
      const failed = {
        held: await heldInOutbox([stop, other]),
        told: await toldOfAmong(owner, [personal]),
      };
      await drainAuditOutboxes(env);
      await drainAuditOutboxes(env);

      expect({
        failed,
        held: await heldInOutbox([stop, other]),
        told: await toldOfAmong(owner, [personal]),
      }).toStrictEqual({
        failed: { held: [stop.id], told: [] },
        held: [],
        told: [personal],
      });
    }
  );

  it(
    "takes a connection's stop notices with its disconnect, writes none after it, and leaves every other's",
    setUpTime,
    async () => {
      const [admin, owner] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
      ]);
      const [shared, kept, personal] = await Promise.all([
        connectionAtConnect(),
        connectionAtConnect(),
        connectionAtConnect({ owner: owner.userId }),
      ]);
      const all = [shared, kept, personal];
      await Promise.all(
        all.map(async (id) => {
          await inConnectOutbox(brainStop(id, "place"));
        })
      );
      await drainAuditOutboxes(env);
      const before = {
        admin: await toldOfAmong(admin, all),
        owner: await toldOfAmong(owner, all),
      };
      const owners = await env.CONNECT.connectionOwners([shared, personal]);

      await admin.api.connections.disconnect(shared);
      await owner.api.connections.disconnect(personal);
      await drainAuditOutboxes(env);
      // A drain that asked connect whose they were before the disconnects,
      // and writes after them.
      await noticeSources(
        connectWith({
          connectionOwners: async () => await Promise.resolve(owners),
        }),
        [brainStop(shared, "place"), brainStop(personal, "place")]
      );

      expect({
        before,
        admin: await toldOfAmong(admin, all),
        owner: await toldOfAmong(owner, all),
      }).toStrictEqual({
        before: { admin: [shared, kept].toSorted(), owner: [personal] },
        admin: [kept],
        owner: [],
      });
    }
  );

  it(
    "tells of more stops than one write takes, each once, though a write fails midway",
    setUpTime,
    async () => {
      const admin = await signedInApi(idp, "admin");
      const shared = await connectionAtConnect();
      const stops = Array.from({ length: noticesPerBatch + 20 }, (_, at) =>
        brainStop(shared, `b!docs-${at}`)
      );
      // The second write of them refused, once.
      let writes = 0;
      const failing: D1Database = {
        prepare: (query) => env.DB.prepare(query),
        batch: async <T>(statements: D1PreparedStatement[]) => {
          writes += 1;
          if (writes === 2) {
            throw new Error("D1 refused the batch");
          }
          return await env.DB.batch<T>(statements);
        },
        exec: async (query) => await env.DB.exec(query),
        // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
        dump: async () => await env.DB.dump(),
        withSession: (constraint) => env.DB.withSession(constraint),
      };
      const unread = async () => {
        const listed = await admin.api.notifications.list();
        return listed.unread;
      };

      const failed = await noticeSources({ ...env, DB: failing }, stops);
      const partly = await unread();
      const again = await noticeSources(env, stops);
      const whole = await unread();
      await noticeSources(env, stops);

      expect({
        held: failed.ids.length,
        partly: partly > 0 && partly < stops.length,
        again,
        whole,
        repeated: await unread(),
      }).toStrictEqual({
        held: stops.length,
        partly: true,
        again: { ids: [], errors: [] },
        whole: stops.length,
        repeated: stops.length,
      });
    }
  );

  it(
    "keeps a company connection's stop from an admin made a member since, on Home, in the count, and from setting it aside or marking it read, never their own connection's",
    setUpTime,
    async () => {
      const [admin, demoted] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "admin"),
      ]);
      const [shared, own] = await Promise.all([
        connectionAtConnect(),
        connectionAtConnect({ owner: demoted.userId }),
      ]);
      const seen = async (person: Person) => {
        const feedNow = await person.api.waiting.list();
        return {
          told: await toldOfAmong(person, [shared, own]),
          cards: feedNow.items
            .flatMap((item) =>
              item.kind === "stoppedEvents" &&
              [shared, own].includes(item.notification.connection) &&
              feedNow.itemStates[item.id] === undefined
                ? [item.notification.connection]
                : []
            )
            .toSorted(),
          unread: feedNow.unreadNotifications,
        };
      };
      await noticeSources(env, [
        brainStop(shared, "b!docs"),
        brainStop(own, "folder-1"),
      ]);
      const before = await seen(demoted);
      const stops = await brainStopsToldTo(demoted);
      const idOf = (connection: string) =>
        stops.find((stop) => stop.connection === connection)?.id ?? "";
      const dismiss = async (id: string) =>
        await outcome(
          demoted.api.waiting.dismiss({
            itemId: `stoppedEvents:${id}`,
            kind: "stoppedEvents",
          })
        );

      await admin.api.members.setRole(demoted.userId, "user");
      const asMember = await seen(demoted);
      const dismissed = {
        shared: await dismiss(idOf(shared)),
        none: await dismiss(crypto.randomUUID()),
      };
      await demoted.api.notifications.markRead(
        [idOf(shared), idOf(own)],
        new Date().toISOString()
      );
      const marked = await seen(demoted);
      await admin.api.members.setRole(demoted.userId, "admin");
      const adminAgain = await seen(demoted);

      expect({
        before,
        asMember,
        dismissed,
        marked,
        adminAgain,
        dismissedAsAdmin: await dismiss(idOf(shared)),
        admin: await toldOfAmong(admin, [shared, own]),
      }).toStrictEqual({
        before: {
          told: [shared, own].toSorted(),
          cards: [shared, own].toSorted(),
          unread: 2,
        },
        asMember: { told: [own], cards: [own], unread: 1 },
        dismissed: {
          shared: "waiting.invalid_item",
          none: "waiting.invalid_item",
        },
        marked: { told: [own], cards: [own], unread: 0 },
        // Still unread and never set aside.
        adminAgain: {
          told: [shared, own].toSorted(),
          cards: [shared, own].toSorted(),
          unread: 1,
        },
        dismissedAsAdmin: "ok",
        admin: [shared],
      });
    }
  );
});
