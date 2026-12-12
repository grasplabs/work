import { sha256Hex } from "@grasp-os/shared/encoding";
import { env } from "cloudflare:workers";
import { expect } from "vite-plus/test";
import { z } from "zod";

import { audienceNow, chooseAudience } from "./brain-audiences.ts";
import { newTeam } from "./brain-next-leaks-harness.ts";
import { connectWith, runOnce } from "./brain-sync-libraries-world.ts";
import {
  connectSharedGoogle,
  doc,
  domain,
  driveHolds,
  finds,
  idp,
  markerOf,
} from "./brain-sync-world.ts";
import type { Person } from "./brain-sync-world.ts";
import type { DriveFile, DriveWorld, SharedDrives } from "./drive-sync-fake.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { connectDb, testBinding } from "./test-env.ts";

// The shared drives an admin picks on a shared Google connection, as
// core's tests of the Brain's declared sync of them set them up and read
// them (brain-sync-shared-drives*.test.ts): through core's RPC and clock,
// the real connect and the Google Workspace connector, with Drive mocked
// at its host (test/drive-sync-fake.ts).

export const feed = "shared-drives";

/** A shared drive as the fake holds it: one Drive, with its name. */
export type SharedDrive = DriveWorld & { name: string };

/** A Google Doc of the shared drive `drive`, at `version`. */
export const fileOf = (
  drive: string,
  id: string,
  version = "1",
  more: Record<string, unknown> = {}
): DriveFile => ({
  id,
  name: `${id} notes`,
  mimeType: doc,
  modifiedTime: "2026-11-10T09:00:00.000Z",
  version,
  trashed: false,
  driveId: drive,
  lastModifyingUser: { emailAddress: `editor@${domain}` },
  ...more,
});

/** A change of a drive's feed: `file` as it is now. */
export const changed = (file: DriveFile) => ({
  fileId: file.id,
  time: "2026-11-11T09:00:00.000Z",
  file,
});

/** A change of a drive's feed: the file `id` deleted, or out of reach. */
export const removed = (id: string) => ({
  fileId: id,
  removed: true,
  time: "2026-11-11T09:00:00.000Z",
});

/**
 * A shared drive holding `files`, whose texts are `contents`: listed whole
 * from where its feed stands, `start`, which nothing changes after.
 */
export const sharedDrive = (
  files: DriveFile[],
  contents: Record<string, string>,
  start = "10"
): SharedDrive => ({
  name: `Drive ${unique()}`,
  start,
  owned: files,
  changes: { [start]: { changes: [], newStartPageToken: start } },
  contents,
});

/** `drive` whose feed from `start` brings `changes`, then nothing more. */
export const withChanges = (
  drive: SharedDrive,
  changes: unknown[],
  contents: Record<string, string> = drive.contents
): SharedDrive => {
  const next = String(Number(drive.start) + 1);
  return {
    ...drive,
    contents,
    changes: {
      [drive.start]: { changes, newStartPageToken: next },
      [next]: { changes: [], newStartPageToken: next },
    },
  };
};

/** Has the Google account `subject` be in the shared drives `drives`. */
export const drivesHeld = async (
  subject: string,
  drives: Record<string, SharedDrive>,
  missing?: SharedDrives["missing"]
): Promise<void> => {
  await driveHolds(subject, {
    drives,
    ...(missing === undefined ? {} : { missing }),
  });
};

/**
 * A Google account `admin` connects for the company, in the shared drives
 * `drives`: its connection, one of the test's own, and its subject.
 */
export const connectSharedDrives = async (
  admin: Person,
  drives: Record<string, SharedDrive>
): Promise<{ connectionId: string; subject: string }> => {
  const subject = `shared-${unique()}`;
  await drivesHeld(subject, drives);
  return { connectionId: await connectSharedGoogle(admin, subject), subject };
};

/** `admin` picks `places` on `connectionId`, confirming the audience held now. */
export const pick = async (
  admin: Person,
  connectionId: string,
  places: string[]
): Promise<void> => {
  const held = await admin.api.connections.syncPlaces(connectionId);
  await admin.api.connections.pickSyncPlaces({
    connectionId,
    feed,
    from: held?.picks ?? [],
    places,
    acknowledged: await audienceNow(admin.api, connectionId),
  });
};

/** The key a file of `connectionId`'s shared drives has in its `generation`. */
export const keyOf = async (
  connectionId: string,
  itemId: string,
  generation: number
): Promise<string> =>
  `${connectionId}/${generation}/${await sha256Hex(JSON.stringify([feed, itemId]))}`;

/**
 * Core's env whose takes of the Brain's pages see each page as written
 * when a run of this test first took it, on the run's clock: connect
 * writes on its own clock, which core's fake one runs ahead of, so a
 * page's wait for content Drive answers behind (`behindWaitMs`) is
 * measured from that take.
 */
export const takenAsWritten = (): Env => {
  const written = new Map<string, number>();
  return connectWith({
    takeBrainPages: async () => {
      const taken = await env.CONNECT.takeBrainPages();
      return taken.map((event) => {
        const at = written.get(event.id) ?? Date.now();
        written.set(event.id, at);
        return { ...event, createdAt: at };
      });
    },
  });
};

/** Runs the sync on `given` until what the drives hold now is read. */
export const settleOn = async (
  connectionId: string,
  given: Env
): Promise<void> => {
  for (let run = 0; run < 4; run += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one run after another, as the clock runs them
    await runOnce(connectionId, given);
  }
};

/** Has connect hand `connectionId`'s pages that wait again now, its wait after a failed take over. */
export const handAgain = async (connectionId: string): Promise<void> => {
  await connectDb()
    .prepare("UPDATE connector_events SET retry_at = 0 WHERE connection_id = ?")
    .bind(connectionId)
    .run();
};

/**
 * Puts the shared drives of every connection in the worker back as the
 * native sync kept them before the cut-over (the migration reads them
 * all): each place's row a native source of files, with its change feed's
 * cursor, no sequence and no picks of the declared sync's, beside the row
 * of its listing of places, which keeps the version of the picks last
 * hidden, and a file a relist noted to fetch; its counters those of a
 * read that stopped before its commit. Connect had no source of the
 * declared sync, so none is left.
 */
export const asNativeKeptIt = async (connectionId: string): Promise<void> => {
  const { results } = await env.DB.prepare(
    "SELECT name FROM pragma_table_info('brain_sync_sources')"
  ).all();
  const columns = results.map((row) => String(row.name));
  const listingRow: Record<string, string> = {
    place: "':places'",
    cursor: "NULL",
    picks_version: "1",
  };
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO brain_sync_sources (${columns.join(", ")}) SELECT ${columns.map((column) => listingRow[column] ?? column).join(", ")} FROM brain_sync_sources WHERE feed = ? GROUP BY connection_id`
    ).bind(feed),
    env.DB.prepare(
      "UPDATE brain_sync_sources SET kind = 'file', cursor = 'c.10.0', listing_open = 0, due_at = 0, relist_at = 0, added = 3, changed = 2, removed = 1, throttled = 1 WHERE feed = ? AND place <> ':places'"
    ).bind(feed),
    env.DB.prepare(
      "INSERT INTO brain_sync_catch_ups (connection_id, feed, place, item_id) SELECT connection_id, feed, place, 'noted-' || place FROM brain_sync_sources WHERE connection_id = ? AND feed = ? AND place <> ':places'"
    ).bind(connectionId, feed),
    env.DB.prepare("DELETE FROM brain_sync_picks WHERE feed = ?").bind(feed),
    env.DB.prepare("DELETE FROM brain_sync_sequences WHERE feed = ?").bind(
      feed
    ),
  ]);
  // Connect reads for the Brain only what core names: naming none stops
  // its sources and erases their indexes, as at the cut-over, where the
  // declared sync had never read for the Brain.
  await env.CONNECT.syncBrainSources({
    connections: [],
    syncs: [],
    dropped: [],
  });
};

/**
 * Runs core's migration that moves the shared drives' rows to connect's
 * sync (`*_shared_drives_cut_over.sql`), as the tests applied it.
 */
export const cutOver = async (): Promise<void> => {
  const migrations = z
    .array(z.object({ name: z.string(), queries: z.array(z.string()) }))
    .parse(testBinding("CORE_MIGRATIONS"));
  const moving =
    migrations.find(({ name }) => name.endsWith("_shared_drives_cut_over.sql"))
      ?.queries ?? [];
  expect(moving.length).toBeGreaterThan(0);
  await env.DB.batch(moving.map((query) => env.DB.prepare(query)));
};

/**
 * An admin's shared connection in one shared drive, `drive`, picked,
 * holding a plan and notes, read by `member`'s team: not read yet.
 */
export const pickedDrive = async () => {
  const [admin, member] = await Promise.all([
    signedInApi(idp, "admin"),
    signedInApi(idp, "user"),
  ]);
  const teamId = await newTeam(member.userId);
  const drive = `drive-${unique()}`;
  const [plan, notes] = [markerOf(), markerOf()];
  const [planId, notesId] = [`plan-${unique()}`, `notes-${unique()}`];
  const contents = {
    [planId]: `The plan: ${plan}`,
    [notesId]: `The notes: ${notes}`,
  };
  const files = [fileOf(drive, planId), fileOf(drive, notesId)];
  const held = sharedDrive(files, contents);
  const { connectionId, subject } = await connectSharedDrives(admin, {
    [drive]: held,
  });
  await chooseAudience(admin.api, connectionId, { kind: "team", teamId });
  await pick(admin, connectionId, [drive]);
  return {
    admin,
    member,
    teamId,
    drive,
    held,
    plan,
    notes,
    planId,
    notesId,
    contents,
    files,
    connectionId,
    subject,
  };
};

export type PickedDrive = Awaited<ReturnType<typeof pickedDrive>>;

/** `picked`'s notes edited at Drive, in its feed: what they now hold. */
export const notesEdited = async (picked: PickedDrive): Promise<string> => {
  const edited = markerOf();
  const text = `The notes, again: ${edited}`;
  await drivesHeld(picked.subject, {
    [picked.drive]: withChanges(
      picked.held,
      [changed(fileOf(picked.drive, picked.notesId, "2"))],
      { ...picked.contents, [picked.notesId]: text }
    ),
  });
  return edited;
};

/** Whether `picked`'s member finds each of `markers`. */
export const foundBy = async (
  picked: Pick<PickedDrive, "member">,
  markers: Record<string, string>
): Promise<Record<string, boolean>> =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(markers).map(
        async ([name, marker]): Promise<[string, boolean]> => [
          name,
          await finds(picked.member.userId, marker),
        ]
      )
    )
  );
