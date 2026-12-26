import { env } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { drainAuditOutboxes } from "../src/audit-drains.ts";
import { runSync } from "../src/brain/sync/index.ts";
import { erasuresFailing } from "./brain-erasures-failing.ts";
import { oneDrivePages, run } from "./brain-sync-outbox.ts";
import {
  idp,
  setUpTime,
  pollMs,
  markerOf,
  connectMicrosoft,
  finds,
  syncEvents,
  clockAt,
  later,
  syncOn,
  deleteItemsStatement,
  sync,
  ownSourcesOnly,
} from "./brain-sync-world.ts";
import { interleaving } from "./d1-interleaving.ts";
import { mockIdpWith } from "./idp.ts";
import { loggedNowAndLater } from "./owed-erasures.ts";
import { acmeTenant } from "./sign-in-config.ts";
import { signedInApi } from "./sign-in.ts";

mockIdpWith(idp);

/** Everyone in the company's Microsoft tenant who proved they are. */
const tenant = [{ kind: "tenant", id: acmeTenant }];

type Owner = Awaited<ReturnType<typeof signedInApi>>;

const fileOf = (id: string, text: string, readers: unknown = null) => ({
  id,
  text,
  readers,
});

describe("erasing a person's OneDrive sync", () => {
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "finishes an erase a stopped run owed, without another provider read",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const marker = markerOf();
      const { connectionId, offer, box } = await oneDrivePages(owner);
      offer([fileOf("memo", `Memo ${marker}`)]);
      await run(box);
      offer([], ["memo"]);
      // Runs stopped at each step in turn, until one stops between the
      // removal's record and its erase: all at one time, so a source whose
      // page is done isn't due again, and each run's stop moves on by a call.
      // First in the file, so no other test's sources share these runs.
      let owed = false;
      later(pollMs);
      for (let left = 4; left < 80 && !owed; left += 1) {
        vi.useFakeTimers({ toFake: ["Date"], now: clockAt() });
        try {
          // oxlint-disable-next-line no-await-in-loop -- one run after another
          await runSync(box.given, { left });
        } finally {
          vi.useRealTimers();
        }
        // oxlint-disable-next-line no-await-in-loop -- read after each run
        const leaving = await env.DB.prepare(
          "SELECT count(*) AS count FROM brain_sync_items WHERE connection_id = ? AND leaving IS NOT NULL"
        )
          .bind(connectionId)
          .first<{ count: number }>();
        owed = (leaving?.count ?? 0) > 0;
      }
      const owedFound = await finds(owner.userId, marker);
      // The outbox holds the deletion, with no further provider content.
      await run(box);

      expect({
        owed,
        owedFound,
        after: await finds(owner.userId, marker),
      }).toStrictEqual({ owed: true, owedFound: true, after: false });
    }
  );

  it(
    "keeps nothing that names a person or their address past their erasure",
    setUpTime,
    async () => {
      const [admin, person] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "builder"),
      ]);
      const oid = String(person.person.oid);
      const email = `${oid}@acme.test`;
      const { offer, box } = await oneDrivePages(person);
      offer([
        fileOf("rota", `Rota ${markerOf()}`, [
          { kind: "account", id: oid },
          ...tenant,
        ]),
        fileOf("note", `Note ${markerOf()}`),
      ]);
      await run(box);
      await admin.api.members.remove(person.userId);

      const erased = await admin.api.members.erase(
        person.userId,
        String(person.person.name)
      );
      const naming = await env.DB.prepare(
        `SELECT
          (SELECT count(*) FROM brain_sync_sources WHERE person_id = ?1 OR lower(account) = lower(?2) OR account = ?3)
          + (SELECT count(*) FROM brain_sync_items WHERE instr(lower(coalesce(change, '') || item_id || key || coalesce(part_of, '')), lower(?2)) > 0 OR instr(lower(coalesce(change, '') || item_id || key || coalesce(part_of, '')), lower(?3)) > 0 OR instr(item_id || key, ?1) > 0)
          AS count`
      )
        .bind(person.userId, email, oid)
        .first<{ count: number }>();

      expect({
        connect: erased.areas.find(({ area }) => area === "connect")?.state,
        naming: naming?.count,
      }).toStrictEqual({ connect: "complete", naming: 0 });
    }
  );

  it(
    "keeps a disconnect's erase owed while the Brain is out of reach, logged as an error once it is overdue",
    setUpTime,
    async () => {
      const owner = await signedInApi(idp, "user");
      const { connectionId, box, offer } = await oneDrivePages(owner);
      // Read by the company, so kept in the shared store, whose erasing fails.
      offer([fileOf("memo", `Memo ${markerOf()}`, tenant)]);
      await run(box);
      await owner.api.connections.disconnect(connectionId);
      await drainAuditOutboxes(env);

      const logged = await loggedNowAndLater(
        "brain.sync.erasure_owed",
        { connectionId },
        async () => {
          await runSync(erasuresFailing());
        }
      );
      await runSync(env);
      const events = await syncEvents(connectionId);

      expect({
        logged,
        erased: events.filter(({ action }) => action === "brain.sync.erased"),
      }).toStrictEqual({
        logged: { now: ["warn"], later: ["error"] },
        erased: [{ action: "brain.sync.erased", detail: { sources: 1 } }],
      });
    }
  );

  it(
    "ends a disconnect's erase once, with one event, when a second run's erase overlaps it",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      // The colleague holds the company's Microsoft tenant by their own
      // connection.
      await connectMicrosoft(colleague);
      const [first, second] = [markerOf(), markerOf()];
      const { connectionId, box, offer } = await oneDrivePages(owner);
      offer([
        fileOf("first", `Plan ${first}`, tenant),
        fileOf("second", `Plan ${second}`, tenant),
      ]);
      await run(box);
      await owner.api.connections.disconnect(connectionId);
      await drainAuditOutboxes(env);
      later(pollMs);
      await syncOn(
        interleaving(
          { pattern: deleteItemsStatement, bound: connectionId },
          async () => {
            await runSync(env);
          }
        )
      );
      later(pollMs);
      await sync();
      const events = await syncEvents(connectionId);

      expect({
        found: [
          await finds(colleague.userId, first),
          await finds(colleague.userId, second),
        ],
        erased: events.filter(({ action }) => action === "brain.sync.erased"),
      }).toStrictEqual({
        found: [false, false],
        erased: [{ action: "brain.sync.erased", detail: { sources: 2 } }],
      });
    }
  );

  it.each([
    {
      ended: "disconnected",
      end: async (owner: Owner, connectionId: string) => {
        await owner.api.connections.disconnect(connectionId);
        await drainAuditOutboxes(env);
      },
    },
    {
      ended: "dropped",
      end: async (_owner: Owner, connectionId: string) => {
        await env.DB.prepare(
          "UPDATE brain_sync_sources SET dropped = 1 WHERE connection_id = ?"
        )
          .bind(connectionId)
          .run();
      },
    },
  ])(
    "applies other people's changes in a run that a large $ended drive's erase would fill",
    setUpTime,
    async ({ end }) => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const large = await oneDrivePages(owner);
      large.offer(
        Array.from({ length: 200 }, (_, index) =>
          fileOf(`file-${index}`, `Plan ${markerOf()}`, tenant)
        )
      );
      await run(large.box);
      const theirs = await oneDrivePages(colleague);
      const marker = markerOf();
      theirs.offer([fileOf("shared", `Shared ${marker}`)]);
      await run(theirs.box);
      await end(owner, large.connectionId);
      theirs.offer([], ["shared"]);

      later(pollMs);
      vi.useFakeTimers({ toFake: ["Date"], now: clockAt() });
      await runSync(theirs.box.given, { left: 200 });
      vi.useRealTimers();
      const left = await env.DB.prepare(
        "SELECT count(*) AS count FROM brain_sync_items WHERE connection_id = ?"
      )
        .bind(large.connectionId)
        .first<number>("count");

      expect({
        found: await finds(colleague.userId, marker),
        erasing: Number(left) > 0,
      }).toStrictEqual({ found: false, erasing: true });
    }
  );

  it(
    "answers a disconnect's erase that fails as failed, until a run finishes it",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectMicrosoft(colleague);
      const { connectionId, box, offer } = await oneDrivePages(owner);
      offer([fileOf("plan", `Plan ${markerOf()}`, tenant)]);
      await run(box);
      await owner.api.connections.disconnect(connectionId);
      await drainAuditOutboxes(env);
      const failed: number[] = [];
      for (const given of [
        interleaving(
          { pattern: deleteItemsStatement, bound: connectionId },
          async () => {
            await Promise.reject(new Error("held by the test"));
          }
        ),
        env,
      ]) {
        later(pollMs);
        // oxlint-disable-next-line no-await-in-loop -- one run after the other
        failed.push(await syncOn(given));
      }

      expect(failed).toStrictEqual([1, 0]);
    }
  );

  it(
    "erases everything a connection synced once it is disconnected, its own and the shared store's",
    setUpTime,
    async () => {
      const [owner, colleague] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      await connectMicrosoft(colleague);
      const [mine, everyones] = [markerOf(), markerOf()];
      const { connectionId, box, offer } = await oneDrivePages(owner);
      offer([
        fileOf("mine", `Notes ${mine}`),
        fileOf("everyones", `Guide ${everyones}`, tenant),
      ]);
      await run(box);
      const before = [
        await finds(owner.userId, mine),
        await finds(colleague.userId, everyones),
      ];

      await owner.api.connections.disconnect(connectionId);
      // connect's record of the disconnect drained: its own store's copies
      // erased at once.
      await drainAuditOutboxes(env);
      const atDrain = await finds(owner.userId, mine);
      later(pollMs);
      await sync();
      const erasedEvents = await syncEvents(connectionId);
      // Its event says who disconnected; nothing else keeps their ID.
      const naming = await env.DB.prepare(
        "SELECT count(*) AS count FROM brain_sync_disconnects WHERE instr(coalesce(actor, ''), ?) > 0"
      )
        .bind(owner.userId)
        .first<{ count: number }>();

      expect({
        before,
        atDrain,
        after: [
          await finds(owner.userId, mine),
          await finds(colleague.userId, everyones),
          await finds(owner.userId, everyones),
        ],
        erased: erasedEvents.filter(
          ({ action }) => action === "brain.sync.erased"
        ),
        naming: naming?.count,
      }).toStrictEqual({
        before: [true, true],
        atDrain: false,
        after: [false, false, false],
        erased: [{ action: "brain.sync.erased", detail: { sources: 2 } }],
        naming: 0,
      });
    }
  );
});
