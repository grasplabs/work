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
  connectSharedGoogle,
  driveContentReads,
  finds,
  idp,
  later,
  markerOf,
  ownSourcesOnly,
  parkWorkerSources,
  placesGone,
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
    "drops a picked shared drive once Drive answers the drive itself as gone for the account, in its own words, as it does for one deleted and one the account left: its files hidden, then erased, its pick removed, with one event saying so; a read that fails, is rate limited or is answered 404 in any other words drops nothing and is read again",
    setUpTime,
    async () => {
      const picked = await pickedDrive();
      const { connectionId, subject, drive, held, plan, notes } = picked;
      await settle(connectionId);
      /** What the member finds, what connect holds picked, and how many reads of the drive failed in a row. */
      const state = async () => {
        const found = await foundBy(picked, { plan, notes });
        const picks = await connectDb()
          .prepare("SELECT place FROM sync_picks WHERE connection_id = ?")
          .bind(connectionId)
          .all();
        const failures = await connectDb()
          .prepare(
            "SELECT failures FROM event_sources WHERE connection_id = ? AND resource = ? AND consumer = 'brain'"
          )
          .bind(connectionId, drive)
          .first("failures");
        return {
          found,
          picks: picks.results.map(({ place }) => place),
          failures,
        };
      };
      const before = await state();
      await drivesHeld(subject, { [drive]: { ...held, failing: true } });
      await runOnce(connectionId);
      const failing = await state();
      await drivesHeld(subject, { [drive]: { ...held, throttle: "unnamed" } });
      await runOnce(connectionId);
      const throttled = await state();
      // The rate limit's pause of the connection over.
      await connectDb()
        .prepare(
          "UPDATE connection_tokens SET paused_until = NULL WHERE connection_id = ?"
        )
        .bind(connectionId)
        .run();
      // A 404 for the drive in other words than Drive's own: with no body,
      // an HTML page's, or a status alone. Each is a read failed, no more.
      const readAnswered = async (missing: "bare" | "html" | "status") => {
        await drivesHeld(subject, {}, missing);
        await runOnce(connectionId);
        return await state();
      };
      const otherwise = {
        bare: await readAnswered("bare"),
        html: await readAnswered("html"),
        status: await readAnswered("status"),
      };

      // Drive answers 404 `notFound` for the drive itself, as for a
      // shared drive deleted and for one the account is no longer a
      // member of. Connect drops the pick at its read, core hides the
      // place at the run that learns of it.
      await drivesHeld(subject, {});
      await runOnce(connectionId);
      await runOnce(connectionId);
      const hidden = await state();
      await settle(connectionId);
      const after = await state();
      const kept = await heldOf(connectionId);

      const keptAll = { found: { plan: true, notes: true }, picks: [drive] };
      expect({
        before,
        failing,
        throttled,
        otherwise,
        hidden: { found: hidden.found, picks: hidden.picks },
        after: { found: after.found, picks: after.picks },
        stored: kept.filter(({ store }) => store !== null),
        gone: await placesGone(connectionId),
      }).toStrictEqual({
        before: { ...keptAll, failures: 0 },
        failing: { ...keptAll, failures: 1 },
        throttled: { ...keptAll, failures: 1 },
        otherwise: {
          bare: { ...keptAll, failures: 2 },
          html: { ...keptAll, failures: 3 },
          status: { ...keptAll, failures: 4 },
        },
        hidden: { found: { plan: false, notes: false }, picks: [] },
        after: { found: { plan: false, notes: false }, picks: [] },
        stored: [],
        gone: [{ actor: { type: "system" }, detail: { feed, place: drive } }],
      });
    }
  );

  it(
    "hides a picked shared drive from everyone while Google refuses the connection's grant, erases nothing, and shows it again once the same account signs in again",
    setUpTime,
    async () => {
      const picked = await pickedDrive();
      const { admin, connectionId, subject, plan, notes } = picked;
      await settle(connectionId);
      const before = await foundBy(picked, { plan, notes });
      // Google refused the grant: connect lets its tokens go and marks the
      // connection as needing someone to sign in again (connect's
      // tokens.ts `markDead`).
      await connectDb().batch([
        connectDb()
          .prepare("DELETE FROM connection_tokens WHERE connection_id = ?")
          .bind(connectionId),
        connectDb()
          .prepare(
            "UPDATE connections SET status = 'needs_reauth' WHERE id = ?"
          )
          .bind(connectionId),
      ]);
      const whileRefused = await foundBy(picked, { plan, notes });
      await settle(connectionId);
      const settledRefused = await foundBy(picked, { plan, notes });
      const againId = await connectSharedGoogle(admin, subject);
      const listed = await admin.api.connections.list();
      const again = listed
        .filter(({ id }) => id === againId)
        .map(({ id, status }) => ({ id, status }));
      await settle(connectionId);
      const held = await heldOf(connectionId);

      expect({
        before,
        whileRefused,
        settledRefused,
        again,
        after: await foundBy(picked, { plan, notes }),
        stored: held.filter(({ store }) => store !== null).length,
      }).toStrictEqual({
        before: { plan: true, notes: true },
        whileRefused: { plan: false, notes: false },
        settledRefused: { plan: false, notes: false },
        again: [{ id: connectionId, status: "active" }],
        after: { plan: true, notes: true },
        stored: 2,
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
    "has connect hand again a file whose content read answers no version, reading it once each time it is handed, and takes it once Drive answers its version",
    setUpTime,
    async () => {
      const picked = await pickedDrive();
      const { connectionId, subject, drive, held, notesId, notes } = picked;
      await settle(connectionId);
      const edited = markerOf();
      const notesAgain = fileOf(drive, notesId, "2");
      const contents = {
        ...picked.contents,
        [notesId]: `The notes, again: ${edited}`,
      };
      /** The feed naming the notes, as edited, `times` times, as the daily relist names a file again. */
      const named = (times: number) => {
        const changes: Record<string, Record<string, unknown>> = {};
        for (let at = 0; at < times; at += 1) {
          changes[String(10 + at)] = {
            changes: [changed(notesAgain)],
            newStartPageToken: String(11 + at),
          };
        }
        changes[String(10 + times)] = {
          changes: [],
          newStartPageToken: String(10 + times),
        };
        return { [drive]: { ...held, contents, changes } };
      };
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
      const readsBefore = await driveContentReads(subject);
      await drivesHeld(subject, named(1));
      await settleOn(connectionId, unversioned);
      const once = {
        found: await foundBy(picked, { notes, edited }),
        reads: (await driveContentReads(subject)) - readsBefore,
      };
      // Named again, still answered without its version: read once more.
      await drivesHeld(subject, named(2));
      await settleOn(connectionId, unversioned);
      const twice = {
        found: await foundBy(picked, { notes, edited }),
        reads: (await driveContentReads(subject)) - readsBefore,
      };
      // Named again, answered at its version.
      await drivesHeld(subject, named(3));
      await settle(connectionId);

      expect({
        once,
        twice,
        after: {
          found: await foundBy(picked, { notes, edited }),
          reads: (await driveContentReads(subject)) - readsBefore,
        },
      }).toStrictEqual({
        once: { found: { notes: true, edited: false }, reads: 1 },
        twice: { found: { notes: true, edited: false }, reads: 2 },
        after: { found: { notes: false, edited: true }, reads: 3 },
      });
    }
  );

  it(
    "keeps the shared drives the native sync kept through the cut-over to connect's sync: each file held under its key at the version the native sync read, only one changed since read again, what the drive lost meanwhile taken out, an erase the native sync owed finished, and a drive it was erasing erased",
    setUpTime,
    async () => {
      const [admin, seller, outsider] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const sales = await newTeam(seller.userId);
      const [plan, notes, old, edited, draft, memo] = [
        markerOf(),
        markerOf(),
        markerOf(),
        markerOf(),
        markerOf(),
        markerOf(),
      ];
      // Named so the archive's row sorts first.
      const [docs, archive] = [`drive-${unique()}`, `archive-${unique()}`];
      const [planId, notesId, oldId, draftId, memoId] = [
        `plan-${unique()}`,
        `notes-${unique()}`,
        `old-${unique()}`,
        `draft-${unique()}`,
        `memo-${unique()}`,
      ];
      const contents = {
        [planId]: `The plan: ${plan}`,
        [notesId]: `The notes: ${notes}`,
        [oldId]: `The old file: ${old}`,
        [draftId]: `The draft: ${draft}`,
      };
      const archiveDrive = sharedDrive([fileOf(archive, memoId)], {
        [memoId]: `The memo: ${memo}`,
      });
      const { connectionId, subject } = await connectSharedDrives(admin, {
        [docs]: sharedDrive(
          [
            fileOf(docs, planId),
            fileOf(docs, notesId),
            fileOf(docs, oldId),
            fileOf(docs, draftId),
          ],
          contents
        ),
        [archive]: archiveDrive,
      });
      await chooseAudience(admin.api, connectionId, {
        kind: "team",
        teamId: sales,
      });
      await pick(admin, connectionId, [docs, archive]);
      await settle(connectionId);
      const markers = { plan, notes, old, edited, draft, memo };
      const seen = async () => ({
        seller: await foundBy({ member: seller }, markers),
        outsider: await foundBy({ member: outsider }, markers),
      });
      const before = {
        held: await versionsOf(connectionId),
        seen: await seen(),
      };
      // The native sync kept each file's marker as the SHA-256 of Drive's
      // `version` it read the file's text at: here "1".
      const nativeMarker = await sha256Hex("1");

      // The deployment before the cut-over: the archive un-picked, its
      // place dropped and its copies not yet erased; the old file and the
      // draft deleted and the notes edited after the native sync last read
      // the drive, the draft's erase owed by a run that stopped, a relist
      // of the drive under way, and a run's lease on it still live.
      await pick(admin, connectionId, [docs]);
      const told = await syncEvents(connectionId);
      await asNativeKeptIt(connectionId);
      const now = Date.now();
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE brain_sync_sources SET listing_open = 1, relisting = 1, relist_cursor = 'c.7.0', relist_catch_up = 1, relist_since = ?, seen_in = 3, lease_id = 'native-run', lease_until = ?, leaves_owed = 1 WHERE connection_id = ? AND place = ?"
        ).bind(now, now + 86_400_000, connectionId, docs),
        env.DB.prepare(
          "UPDATE brain_sync_items SET leaving = key, leaving_store = store, key = ?, generation = generation + 1, store = NULL, change = NULL, version = NULL, marker = NULL WHERE connection_id = ? AND item_id = ?"
        ).bind(await keyOf(connectionId, draftId, 2), connectionId, draftId),
      ]);
      const notesAgain = fileOf(docs, notesId, "2");
      await drivesHeld(subject, {
        [docs]: sharedDrive([fileOf(docs, planId), notesAgain], {
          ...contents,
          [notesId]: `The notes, again: ${edited}`,
        }),
        [archive]: archiveDrive,
      });
      const native = await seen();
      const readsBefore = await driveContentReads(subject);
      await cutOver();
      const sourcesOf = async () => {
        const { results } = await env.DB.prepare(
          "SELECT place, kind, cursor, listing_open AS listingOpen, relisting, relist_cursor AS relistCursor, relist_catch_up AS relistCatchUp, relist_since AS relistSince, seen_in AS seenIn, lease_id AS leaseId, lease_until AS leaseUntil, leaves_owed AS leavesOwed, dropped, due_at AS dueAt, relist_at AS relistAt, added, changed, removed, throttled FROM brain_sync_sources WHERE connection_id = ? ORDER BY place"
        )
          .bind(connectionId)
          .all();
        return results;
      };
      const migrated = await sourcesOf();
      const notedAfter = await env.DB.prepare(
        "SELECT count(*) AS count FROM brain_sync_catch_ups WHERE connection_id = ?"
      )
        .bind(connectionId)
        .first("count");
      await settle(connectionId);
      const toldAfter = await syncEvents(connectionId);
      const held = await versionsOf(connectionId);
      const ofDocs = new Set<unknown>([planId, notesId, oldId, draftId]);
      const after = {
        held: held.filter(({ itemId }) => ofDocs.has(itemId)).length,
        archiveHeld: held.filter(({ itemId }) => itemId === memoId).length,
        seen: await seen(),
        contentReads: (await driveContentReads(subject)) - readsBefore,
        events: toldAfter
          .slice(told.length)
          .filter(({ action }) => action === "brain.sync.applied"),
        sources: await sourcesOf(),
        leaving: await env.DB.prepare(
          "SELECT count(*) AS count FROM brain_sync_items WHERE connection_id = ? AND leaving IS NOT NULL"
        )
          .bind(connectionId)
          .first("count"),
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
      const afterNotes = held.find(({ itemId }) => itemId === notesId);
      const noneFound = {
        plan: false,
        notes: false,
        old: false,
        edited: false,
        draft: false,
        memo: false,
      };
      /** A row as the cut-over leaves it: a declared sync's, never due, nothing under way. */
      const declaredRow = {
        kind: null,
        cursor: null,
        listingOpen: 0,
        relisting: 0,
        relistCursor: null,
        relistCatchUp: 0,
        relistSince: null,
        seenIn: null,
        leaseId: null,
        leaseUntil: null,
        dueAt: 8_640_000_000_000_000,
        relistAt: 8_640_000_000_000_000,
        added: 0,
        changed: 0,
        removed: 0,
        throttled: 0,
      };
      expect({
        markers: [planRow.marker, notesRow.marker, oldRow.marker],
        migrated,
        notedAfter,
        before: before.seen,
        native,
        after,
        plan: held.find(({ itemId }) => itemId === planId),
        notes: {
          key: afterNotes?.key,
          version: afterNotes?.version,
          marker: afterNotes?.marker,
        },
        old: held.find(({ itemId }) => itemId === oldId),
        draft: held.find(({ itemId }) => itemId === draftId),
      }).toStrictEqual({
        markers: [nativeMarker, nativeMarker, nativeMarker],
        // Each place's row a declared sync's, the archive still dropped and
        // the draft's erase still owed; the native listing of places gone,
        // and what a relist noted to fetch.
        migrated: [
          { place: archive, ...declaredRow, leavesOwed: 0, dropped: 1 },
          { place: docs, ...declaredRow, leavesOwed: 1, dropped: 0 },
        ],
        notedAfter: 0,
        before: {
          seller: {
            ...noneFound,
            plan: true,
            notes: true,
            old: true,
            draft: true,
            memo: true,
          },
          outsider: noneFound,
        },
        // The archive hidden since its un-pick; the draft's old key still
        // held, owed.
        native: {
          seller: {
            ...noneFound,
            plan: true,
            notes: true,
            old: true,
            draft: true,
          },
          outsider: noneFound,
        },
        after: {
          held: 4,
          archiveHeld: 0,
          seen: {
            seller: { ...noneFound, plan: true, edited: true },
            outsider: noneFound,
          },
          // The edited notes alone: the plan is held at its version.
          contentReads: 1,
          events: [
            {
              action: "brain.sync.applied",
              detail: { feed, added: 0, changed: 1, removed: 1, skipped: 0 },
            },
          ],
          // The archive's row erased with what it held; the drive's listing
          // closed by the end of its first complete listing, the erase it
          // owed done, no lease left.
          sources: [{ place: docs, ...declaredRow, leavesOwed: 0, dropped: 0 }],
          leaving: 0,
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
        draft: {
          itemId: draftId,
          key: await keyOf(connectionId, draftId, 2),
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
