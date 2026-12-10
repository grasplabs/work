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
import { chooseAudience } from "./brain-audiences.ts";
import { newTeam } from "./brain-next-leaks-harness.ts";
import {
  connectWith,
  heldOf,
  lateAfter,
  runOnce,
  settle,
  versionsOf,
} from "./brain-sync-libraries-world.ts";
import {
  asNativeKeptIt,
  changed,
  connectSharedDrives,
  cutOver,
  drivesHeld,
  feed,
  fileOf,
  foundBy,
  handAgain,
  keyOf,
  notesEdited,
  pick,
  pickedDrive,
  removed,
  settleOn,
  sharedDrive,
  takenAsWritten,
  withChanges,
} from "./brain-sync-shared-drives-world.ts";
import {
  driveContentReads,
  finds,
  idp,
  later,
  markerOf,
  ownSourcesOnly,
  parkWorkerSources,
  setUpTime,
  signInShared,
  syncEvents,
} from "./brain-sync-world.ts";
import { mockIdpWith } from "./idp.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

mockIdpWith(idp);

// What the Brain keeps of the shared drives an admin picked on a shared
// Google connection, through core's RPC and clock, the real connect and
// the Google Workspace connector's declared sync of them, with Drive
// mocked at its host (test/drive-sync-fake.ts). Who may read what is the
// point: each file is kept for the connection's audience alone (its
// place's group), never for whoever connected it or is a member of the
// drive at Google, another connection's audience, anyone while the
// audience is nobody, or anyone once the drive deletes it, the admin
// un-picks it or the connection is disconnected; text is kept only at the
// version its page named, and a mismatch erases nothing. Shared drives a
// deployment synced before connect's declared sync took them over
// (`*_shared_drives_cut_over.sql`) are as they were after it: nothing
// added again or erased, and only what the drive lost meanwhile taken
// out.

describe("a shared connection's picked shared drives in the Brain", () => {
  beforeAll(parkWorkerSources, setUpTime.timeout);
  beforeEach(ownSourcesOnly);
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    "keeps each file of a picked shared drive for the connection's audience alone, none of a drive nobody picked, and follows an edit, a deletion, the bin and a move out of the drive",
    setUpTime,
    async () => {
      const [admin, seller, outsider, lawyer] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const [sales, legal] = await Promise.all([
        newTeam(seller.userId),
        newTeam(lawyer.userId),
      ]);
      const [plan, notes, brief, old, contract, edited] = [
        markerOf(),
        markerOf(),
        markerOf(),
        markerOf(),
        markerOf(),
        markerOf(),
      ];
      const [docs, contracts] = [`drive-${unique()}`, `drive-${unique()}`];
      const [planId, notesId, briefId, oldId, contractId] = [
        `plan-${unique()}`,
        `notes-${unique()}`,
        `brief-${unique()}`,
        `old-${unique()}`,
        `contract-${unique()}`,
      ];
      const contents = {
        [planId]: `The plan: ${plan}`,
        [notesId]: `The notes: ${notes}`,
        [briefId]: `The brief: ${brief}`,
        [oldId]: `The old file: ${old}`,
      };
      const docsDrive = sharedDrive(
        [
          fileOf(docs, planId),
          fileOf(docs, notesId),
          fileOf(docs, briefId),
          fileOf(docs, oldId),
        ],
        contents
      );
      const contractsDrive = sharedDrive([fileOf(contracts, contractId)], {
        [contractId]: `The contract: ${contract}`,
      });
      // The admin connects an account that is a member of both drives at
      // Google, and is in neither audience.
      const { connectionId, subject } = await connectSharedDrives(admin, {
        [docs]: docsDrive,
        [contracts]: contractsDrive,
      });
      // Another shared connection, read by another team: its audience
      // reads nothing of this one's.
      const other = await signInShared(admin, `shared-${unique()}`);
      await chooseAudience(admin.api, other.id, {
        kind: "team",
        teamId: legal,
      });
      await chooseAudience(admin.api, connectionId, {
        kind: "team",
        teamId: sales,
      });
      await pick(admin, connectionId, [docs]);
      await settle(connectionId);

      /** Who finds each marker now. */
      const seen = async (markers: Record<string, string>) =>
        Object.fromEntries(
          await Promise.all(
            Object.entries(markers).map(
              async ([name, marker]): Promise<
                [string, Record<string, boolean>]
              > => [
                name,
                {
                  seller: await finds(seller.userId, marker),
                  outsider: await finds(outsider.userId, marker),
                  admin: await finds(admin.userId, marker),
                  lawyer: await finds(lawyer.userId, marker),
                },
              ]
            )
          )
        );
      const listed = {
        held: await heldOf(connectionId),
        seen: await seen({ plan, notes, brief, old, contract }),
      };

      // The notes edited, the plan deleted, the brief moved to the other
      // drive and the old file put in the bin.
      await drivesHeld(subject, {
        [docs]: withChanges(
          docsDrive,
          [
            changed(fileOf(docs, notesId, "2")),
            removed(planId),
            changed(fileOf(contracts, briefId, "2")),
            changed(fileOf(docs, oldId, "2", { trashed: true })),
          ],
          { ...contents, [notesId]: `The notes, again: ${edited}` }
        ),
        [contracts]: contractsDrive,
      });
      await settle(connectionId);

      const nobody = {
        seller: false,
        outsider: false,
        admin: false,
        lawyer: false,
      };
      const sellerOnly = { ...nobody, seller: true };
      const row = async (
        itemId: string,
        generation: number
      ): Promise<{
        feed: string;
        itemId: string;
        place: string;
        key: string;
        generation: number;
        store: string | null;
      }> => ({
        feed,
        itemId,
        place: docs,
        key: await keyOf(connectionId, itemId, generation),
        generation,
        store: "shared",
      });
      const gone = async (itemId: string) => ({
        ...(await row(itemId, 2)),
        store: null,
      });
      const byId = (rows: Awaited<ReturnType<typeof row>>[]) =>
        rows.toSorted((a, b) => a.itemId.localeCompare(b.itemId));
      expect({
        listed,
        changed: {
          held: await heldOf(connectionId),
          seen: await seen({ plan, notes, brief, old, edited }),
        },
      }).toStrictEqual({
        listed: {
          held: byId(
            await Promise.all([
              row(planId, 1),
              row(notesId, 1),
              row(briefId, 1),
              row(oldId, 1),
            ])
          ),
          seen: {
            plan: sellerOnly,
            notes: sellerOnly,
            brief: sellerOnly,
            old: sellerOnly,
            contract: nobody,
          },
        },
        changed: {
          held: byId(
            await Promise.all([
              gone(planId),
              row(notesId, 1),
              gone(briefId),
              gone(oldId),
            ])
          ),
          seen: {
            plan: nobody,
            notes: nobody,
            brief: nobody,
            old: nobody,
            edited: sellerOnly,
          },
        },
      });
    }
  );

  it(
    "keeps nothing of a picked shared drive while the connection's audience is nobody, and nothing for anyone once it is nobody again",
    setUpTime,
    async () => {
      const [admin, member] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
      ]);
      const teamId = await newTeam(member.userId);
      const drive = `drive-${unique()}`;
      const [plan, planId] = [markerOf(), `plan-${unique()}`];
      const { connectionId } = await connectSharedDrives(admin, {
        [drive]: sharedDrive([fileOf(drive, planId)], {
          [planId]: `The plan: ${plan}`,
        }),
      });
      await chooseAudience(admin.api, connectionId, { kind: "nobody" });
      await pick(admin, connectionId, [drive]);
      await settle(connectionId);
      const whileNobody = {
        member: await finds(member.userId, plan),
        admin: await finds(admin.userId, plan),
        held: await heldOf(connectionId),
        sources: await connectDb()
          .prepare(
            "SELECT count(*) AS count FROM event_sources WHERE connection_id = ? AND consumer = 'brain'"
          )
          .bind(connectionId)
          .first("count"),
      };
      await chooseAudience(admin.api, connectionId, { kind: "team", teamId });
      await settle(connectionId);
      const read = await finds(member.userId, plan);
      await chooseAudience(admin.api, connectionId, { kind: "nobody" });

      expect({
        whileNobody,
        read,
        nobodyAgain: {
          member: await finds(member.userId, plan),
          admin: await finds(admin.userId, plan),
        },
      }).toStrictEqual({
        whileNobody: { member: false, admin: false, held: [], sources: 0 },
        read: true,
        nobodyAgain: { member: false, admin: false },
      });
    }
  );

  it(
    "erases an un-picked shared drive, and a page read before the un-pick never brings any of it back",
    setUpTime,
    async () => {
      const picked = await pickedDrive();
      const { admin, connectionId, plan, notes } = picked;
      await settle(connectionId);
      const before = await foundBy(picked, { plan, notes });
      const edited = await notesEdited(picked);
      await runOnce(
        connectionId,
        lateAfter(connectionId, async () => {
          await pick(admin, connectionId, []);
        })
      );
      await settle(connectionId);
      const held = await heldOf(connectionId);

      expect({
        before,
        after: await foundBy(picked, { plan, notes, edited }),
        held: held.filter(({ store }) => store !== null),
        sources: await env.DB.prepare(
          "SELECT count(*) AS count FROM brain_sync_sources WHERE connection_id = ?"
        )
          .bind(connectionId)
          .first("count"),
      }).toStrictEqual({
        before: { plan: true, notes: true },
        after: { plan: false, notes: false, edited: false },
        held: [],
        sources: 0,
      });
    }
  );

  it(
    "erases what a shared drive synced when its connection is disconnected, and a late page brings none of it back",
    setUpTime,
    async () => {
      const picked = await pickedDrive();
      const { admin, connectionId, plan, notes } = picked;
      await settle(connectionId);
      const before = await foundBy(picked, { plan, notes });
      const edited = await notesEdited(picked);
      await runOnce(
        connectionId,
        lateAfter(connectionId, async () => {
          await admin.api.connections.disconnect(connectionId);
          await drainAuditOutboxes(env);
        })
      );
      await settle(connectionId);

      expect({
        before,
        after: await foundBy(picked, { plan, notes, edited }),
        held: await heldOf(connectionId),
        closed: await env.DB.prepare(
          "SELECT erasing, erased FROM brain_sync_disconnects WHERE connection_id = ?"
        )
          .bind(connectionId)
          .first(),
      }).toStrictEqual({
        before: { plan: true, notes: true },
        after: { plan: false, notes: false, edited: false },
        held: [],
        closed: { erasing: 0, erased: 2 },
      });
    }
  );

  it(
    "reads again a page whose content Drive answers at a version before the one the page names, keeping what the Brain holds meanwhile, and takes each file, held or new, once Drive catches up",
    setUpTime,
    async () => {
      const picked = await pickedDrive();
      const taken = takenAsWritten();
      const { connectionId, subject, drive, held, notesId, notes } = picked;
      await settleOn(connectionId, taken);
      const [edited, fresh] = [markerOf(), markerOf()];
      const freshId = `fresh-${unique()}`;
      const caughtUp = withChanges(
        held,
        [
          changed(fileOf(drive, notesId, "2")),
          changed(fileOf(drive, freshId, "2")),
        ],
        {
          ...picked.contents,
          [notesId]: `The notes, again: ${edited}`,
          [freshId]: `The brief: ${fresh}`,
        }
      );
      // Drive's answer for each file still gives the version before.
      await drivesHeld(subject, {
        [drive]: {
          ...caughtUp,
          now: [fileOf(drive, notesId), fileOf(drive, freshId)],
        },
      });
      await settleOn(connectionId, taken);
      const behind = await foundBy(picked, { notes, edited, fresh });

      // Drive caught up, and connect hands the page again once its wait
      // after a failed take is over.
      await drivesHeld(subject, { [drive]: caughtUp });
      await handAgain(connectionId);
      await settleOn(connectionId, taken);

      expect({
        behind,
        after: await foundBy(picked, { notes, edited, fresh }),
      }).toStrictEqual({
        behind: { notes: true, edited: false, fresh: false },
        after: { notes: false, edited: true, fresh: true },
      });
    }
  );

  it(
    "erases nothing of a file that changed while its bytes came, and takes it once the page is read again",
    setUpTime,
    async () => {
      const picked = await pickedDrive();
      const taken = takenAsWritten();
      const { connectionId, subject, drive, held, notesId, notes } = picked;
      await settleOn(connectionId, taken);
      const edited = markerOf();
      const before = fileOf(drive, notesId);
      const after = fileOf(drive, notesId, "2");
      await drivesHeld(subject, {
        [drive]: {
          ...withChanges(held, [changed(after)], {
            ...picked.contents,
            [notesId]: `The notes, again: ${edited}`,
          }),
          // Before its bytes, the version before the page's; after them,
          // the page's.
          answers: { [notesId]: [before, after] },
        },
      });
      await settleOn(connectionId, taken);
      const moving = await foundBy(picked, { notes, edited });
      await handAgain(connectionId);
      await settleOn(connectionId, taken);

      expect({
        moving,
        after: await foundBy(picked, { notes, edited }),
      }).toStrictEqual({
        moving: { notes: true, edited: false },
        after: { notes: false, edited: true },
      });
    }
  );

  it(
    "stops holding its source back for a file Drive keeps answering at a version before its page's, applies the next page, and takes the file once the feed names it again and Drive answers its version",
    setUpTime,
    async () => {
      const picked = await pickedDrive();
      const taken = takenAsWritten();
      const { connectionId, subject, drive, held, notesId, planId } = picked;
      const { notes, plan } = picked;
      await settleOn(connectionId, taken);
      const edited = markerOf();
      const notesAgain = fileOf(drive, notesId, "2");
      const contents = {
        ...picked.contents,
        [notesId]: `The notes, again: ${edited}`,
      };
      // The notes edited, Drive's answers for them stuck at the version
      // before; the next page deletes the plan.
      const changes = {
        "10": { changes: [changed(notesAgain)], newStartPageToken: "11" },
        "11": { changes: [removed(planId)], newStartPageToken: "12" },
        "12": { changes: [], newStartPageToken: "12" },
      };
      await drivesHeld(subject, {
        [drive]: { ...held, changes, contents, now: [fileOf(drive, notesId)] },
      });
      await settleOn(connectionId, taken);
      const waiting = await foundBy(picked, { notes, plan });

      // Past the wait, connect handing the page again: it goes on without
      // the notes, and the next page is read and applied.
      later(31 * 60_000);
      await handAgain(connectionId);
      await settleOn(connectionId, taken);
      const goneOn = await foundBy(picked, { notes, edited, plan });

      // Drive answers the notes' version; the feed names them again,
      // unchanged, as the daily relist would.
      await drivesHeld(subject, {
        [drive]: {
          ...held,
          contents,
          changes: {
            ...changes,
            "12": { changes: [changed(notesAgain)], newStartPageToken: "13" },
            "13": { changes: [], newStartPageToken: "13" },
          },
        },
      });
      await settleOn(connectionId, taken);

      expect({
        waiting,
        goneOn,
        after: await foundBy(picked, { notes, edited }),
      }).toStrictEqual({
        waiting: { notes: true, plan: true },
        goneOn: { notes: true, edited: false, plan: false },
        after: { notes: false, edited: true },
      });
    }
  );

  it(
    "stores no text a content read answers without the version it read, and erases nothing the Brain holds for it",
    setUpTime,
    async () => {
      const picked = await pickedDrive();
      const { connectionId, subject, drive, held, notesId, notes } = picked;
      await settle(connectionId);
      const [edited, fresh] = [markerOf(), markerOf()];
      const freshId = `fresh-${unique()}`;
      await drivesHeld(subject, {
        [drive]: withChanges(
          held,
          [
            changed(fileOf(drive, notesId, "2")),
            changed(fileOf(drive, freshId, "2")),
          ],
          {
            ...picked.contents,
            [notesId]: `The notes, again: ${edited}`,
            [freshId]: `The brief: ${fresh}`,
          }
        ),
      });
      // Connect's answers, each without the version it was read at.
      const unversioned = connectWith({
        readSyncContent: async (request) => {
          const answer = await env.CONNECT.readSyncContent(request);
          return {
            ...answer,
            contents: answer.contents.map(({ id, content }) => ({
              id,
              content,
            })),
          };
        },
      });
      for (let run = 0; run < 4; run += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one run after another, as the clock runs them
        await runOnce(connectionId, unversioned);
      }

      await expect(
        foundBy(picked, { notes, edited, fresh })
      ).resolves.toStrictEqual({
        notes: true,
        edited: false,
        fresh: false,
      });
    }
  );

  it(
    "keeps the shared drives the native sync kept through the cut-over to connect's sync: each file held under its key at the version the native sync read, only one changed since read again, and what the drive lost meanwhile taken out",
    setUpTime,
    async () => {
      const [admin, seller, outsider] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const sales = await newTeam(seller.userId);
      const [plan, notes, old, edited] = [
        markerOf(),
        markerOf(),
        markerOf(),
        markerOf(),
      ];
      const docs = `drive-${unique()}`;
      const [planId, notesId, oldId] = [
        `plan-${unique()}`,
        `notes-${unique()}`,
        `old-${unique()}`,
      ];
      const contents = {
        [planId]: `The plan: ${plan}`,
        [notesId]: `The notes: ${notes}`,
        [oldId]: `The old file: ${old}`,
      };
      const files = [fileOf(docs, planId), fileOf(docs, notesId)];
      const { connectionId, subject } = await connectSharedDrives(admin, {
        [docs]: sharedDrive([...files, fileOf(docs, oldId)], contents),
      });
      await chooseAudience(admin.api, connectionId, {
        kind: "team",
        teamId: sales,
      });
      await pick(admin, connectionId, [docs]);
      await settle(connectionId);
      const seen = async () => ({
        seller: {
          plan: await finds(seller.userId, plan),
          notes: await finds(seller.userId, notes),
          old: await finds(seller.userId, old),
          edited: await finds(seller.userId, edited),
        },
        outsider: {
          plan: await finds(outsider.userId, plan),
          notes: await finds(outsider.userId, notes),
          old: await finds(outsider.userId, old),
          edited: await finds(outsider.userId, edited),
        },
      });
      const before = {
        held: await versionsOf(connectionId),
        seen: await seen(),
      };
      // The native sync kept each file's marker as the SHA-256 of Drive's
      // `version` it read the file's text at: here "1".
      const nativeMarker = await sha256Hex("1");
      const told = await syncEvents(connectionId);

      // The deployment before the cut-over, the old file deleted and the
      // notes edited after the native sync last read the drive.
      await asNativeKeptIt(connectionId);
      const notesAgain = fileOf(docs, notesId, "2");
      await drivesHeld(subject, {
        [docs]: sharedDrive([fileOf(docs, planId), notesAgain], {
          ...contents,
          [notesId]: `The notes, again: ${edited}`,
        }),
      });
      const readsBefore = await driveContentReads(subject);
      await cutOver();
      const migrated = await env.DB.prepare(
        "SELECT place, kind, cursor, listing_open AS listingOpen, due_at AS dueAt, added, changed, removed, throttled FROM brain_sync_sources WHERE connection_id = ? ORDER BY place"
      )
        .bind(connectionId)
        .all();
      const notedAfter = await env.DB.prepare(
        "SELECT count(*) AS count FROM brain_sync_catch_ups WHERE connection_id = ?"
      )
        .bind(connectionId)
        .first("count");
      await settle(connectionId);
      const toldAfter = await syncEvents(connectionId);
      const after = {
        held: await versionsOf(connectionId),
        seen: await seen(),
        contentReads: (await driveContentReads(subject)) - readsBefore,
        events: toldAfter.slice(told.length),
        listingOpen: await env.DB.prepare(
          "SELECT listing_open FROM brain_sync_sources WHERE connection_id = ?"
        )
          .bind(connectionId)
          .first("listing_open"),
      };

      const rowOf = (itemId: string) =>
        z
          .object({
            key: z.string(),
            version: z.number(),
            change: z.string(),
            marker: z.string(),
          })
          .loose()
          .parse(before.held.find((row) => row.itemId === itemId));
      const planRow = rowOf(planId);
      const notesRow = rowOf(notesId);
      const oldRow = rowOf(oldId);
      const afterNotes = after.held.find(({ itemId }) => itemId === notesId);
      expect({
        markers: [planRow.marker, notesRow.marker, oldRow.marker],
        migrated: migrated.results,
        notedAfter,
        before: before.seen,
        after: { ...after, held: after.held.length },
        plan: after.held.find(({ itemId }) => itemId === planId),
        notes: {
          key: afterNotes?.key,
          version: afterNotes?.version,
          marker: afterNotes?.marker,
        },
        old: after.held.find(({ itemId }) => itemId === oldId),
      }).toStrictEqual({
        markers: [nativeMarker, nativeMarker, nativeMarker],
        // Its place's row a declared sync's; the native listing of places
        // gone, and what a relist noted to fetch.
        migrated: [
          {
            place: docs,
            kind: null,
            cursor: null,
            listingOpen: 0,
            dueAt: 8_640_000_000_000_000,
            added: 0,
            changed: 0,
            removed: 0,
            throttled: 0,
          },
        ],
        notedAfter: 0,
        before: {
          seller: { plan: true, notes: true, old: true, edited: false },
          outsider: { plan: false, notes: false, old: false, edited: false },
        },
        after: {
          held: 3,
          seen: {
            seller: { plan: true, notes: false, old: false, edited: true },
            outsider: { plan: false, notes: false, old: false, edited: false },
          },
          // The edited notes alone: the plan is held at its version.
          contentReads: 1,
          events: [
            {
              action: "brain.sync.applied",
              detail: { feed, added: 0, changed: 1, removed: 1, skipped: 0 },
            },
          ],
          // Closed by the end of its first complete listing.
          listingOpen: 0,
        },
        plan: before.held.find(({ itemId }) => itemId === planId),
        notes: {
          key: notesRow.key,
          version: notesRow.version + 1,
          marker: await sha256Hex("2"),
        },
        old: {
          itemId: oldId,
          key: await keyOf(connectionId, oldId, 2),
          generation: 2,
          store: null,
          version: null,
          change: null,
          marker: null,
        },
      });
    }
  );
});
