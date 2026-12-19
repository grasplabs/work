import type { OutboxedConnectorEvent } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";
import { z } from "zod";

import { audienceNow, chooseAudience } from "./brain-audiences.ts";
import { newTeam } from "./brain-leaks-harness.ts";
import {
  connectSharedLibraries,
  finds,
  idp,
  later,
  markerOf,
  pollMs,
  sharePointHolds,
  syncEvents,
  syncOn,
} from "./brain-sync-world.ts";
import type { Person } from "./brain-sync-world.ts";
import { sharePointListedAt } from "./sharepoint-libraries-fake.ts";
import type {
  LibraryEntry,
  SharePointWorld,
} from "./sharepoint-libraries-fake.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { connectDb, testBinding } from "./test-env.ts";

// The SharePoint libraries an admin picks on a shared Microsoft 365
// connection, as core's tests of the Brain's declared sync of them set
// them up and read them (brain-sync-libraries*.test.ts): through core's
// RPC and clock, the real connect and the Microsoft 365 connector, with
// Graph and SharePoint's storage mocked at their hosts.

export const feed = "libraries";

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

/**
 * One run of the sync on `given`, as core's clock runs it a poll after the
 * last, with connect's own sources of `connectionId` due as its minute
 * passes.
 */
export const runOnce = async (
  connectionId: string,
  given: Env = env
): Promise<void> => {
  await connectDb()
    .prepare("UPDATE event_sources SET poll_at = 0 WHERE connection_id = ?")
    .bind(connectionId)
    .run();
  later(pollMs);
  await syncOn(given);
};

/** Runs the sync until what the libraries hold now is read. */
export const settle = async (
  connectionId: string,
  given: Env = env
): Promise<void> => {
  for (let run = 0; run < 4; run += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one run after another, as the clock runs them
    await runOnce(connectionId, given);
  }
};

/** Connect's calls the sync makes, as a test may answer them instead. */
export interface ConnectCalls {
  takeBrainPages: () => Promise<OutboxedConnectorEvent[]>;
  ackBrainPages: (request: unknown) => Promise<void>;
  readSyncContent: (
    request: Parameters<Env["CONNECT"]["readSyncContent"]>[0]
  ) => Promise<unknown>;
  pickSyncPlaces: (
    request: Parameters<Env["CONNECT"]["pickSyncPlaces"]>[0]
  ) => Promise<unknown>;
  syncBrainSources: (
    request: Parameters<Env["CONNECT"]["syncBrainSources"]>[0]
  ) => Promise<unknown>;
  personalConnections: (
    request: Parameters<Env["CONNECT"]["personalConnections"]>[0]
  ) => Promise<unknown>;
  brainSyncStates: () => Promise<unknown>;
  connectionOwners: (
    request: Parameters<Env["CONNECT"]["connectionOwners"]>[0]
  ) => Promise<unknown>;
}

/** Core's env with connect's calls `calls` names answered by them, the rest by connect. */
export const connectWith = (calls: Partial<ConnectCalls>): Env => {
  const connect = new Proxy(env.CONNECT, {
    get: (target, key) => {
      const call: unknown =
        typeof key === "string" ? Reflect.get(calls, key) : undefined;
      if (call !== undefined) {
        return call;
      }
      const value: unknown = Reflect.get(target, key);
      // An RPC stub's method, called on the stub: never its `bind`, which
      // the stub would take for a method of connect's.
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  return { ...env, CONNECT: connect };
};

/**
 * Core's env whose next take of the Brain's pages that holds one of
 * `connectionId`'s runs `meanwhile` before core applies what it took: a
 * page connect read before what `meanwhile` does, landing after it.
 */
export const lateAfter = (
  connectionId: string,
  meanwhile: () => Promise<void>
): Env => {
  let ran = false;
  return connectWith({
    takeBrainPages: async () => {
      const taken = await env.CONNECT.takeBrainPages();
      if (!ran && taken.some(({ event }) => event.includes(connectionId))) {
        ran = true;
        // The admin acts now, not at the run's clock.
        vi.useRealTimers();
        await meanwhile();
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      }
      return taken;
    },
  });
};

/** The counts of each page the sync applied of `connectionId`, in order. */
export const appliedOf = async (connectionId: string) => {
  const events = await syncEvents(connectionId);
  return events
    .filter(({ action }) => action === "brain.sync.applied")
    .map(({ detail }) => detail);
};

/** What the sync holds of `connectionId`'s files, by file. */
export const heldOf = async (connectionId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT feed, item_id AS itemId, place, key, generation, store FROM brain_sync_items WHERE connection_id = ? ORDER BY item_id"
  )
    .bind(connectionId)
    .all();
  return results;
};

/** The key a file of `connectionId`'s libraries has in its `generation`. */
export const keyOf = async (
  connectionId: string,
  itemId: string,
  generation: number
): Promise<string> =>
  `${connectionId}/${generation}/${await sha256Hex(JSON.stringify([feed, itemId]))}`;

/** What the sync holds of `connectionId`'s files, with the Brain's version and change of each. */
export const versionsOf = async (connectionId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT item_id AS itemId, key, generation, store, version, change, marker FROM brain_sync_items WHERE connection_id = ? ORDER BY item_id"
  )
    .bind(connectionId)
    .all();
  return results;
};

/**
 * Puts the picked places of every connection in the worker back as the native
 * sync kept them before the cut-over (the migration reads them all): each
 * place's row a native source of files, with its cursor, no sequence
 * and no picks of the declared sync's, beside the row of its listing of
 * places, which keeps the version of the picks last hidden; its counters
 * those of a read that stopped before its commit. Connect had no source
 * of the declared sync, so none is left.
 */
export const asNativeKeptIt = async (sync = feed): Promise<void> => {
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
    ).bind(sync),
    env.DB.prepare(
      "UPDATE brain_sync_sources SET kind = 'file', cursor = 'old-cursor', listing_open = 0, due_at = 0, relist_at = 0, added = 3, changed = 2, removed = 1, throttled = 1 WHERE feed = ? AND place <> ':places'"
    ).bind(sync),
    env.DB.prepare("DELETE FROM brain_sync_picks WHERE feed = ?").bind(sync),
    env.DB.prepare("DELETE FROM brain_sync_sequences WHERE feed = ?").bind(
      sync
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
 * Runs the selected data migration on rows kept by the previous sync.
 */
export const cutOver = async (migration = "libraries"): Promise<void> => {
  const migrations = z
    .array(z.object({ name: z.string(), queries: z.array(z.string()) }))
    .parse(testBinding("CORE_MIGRATIONS"));
  const moving =
    migrations.find(({ name }) => name.endsWith(`_${migration}_cut_over.sql`))
      ?.queries ?? [];
  expect(moving.length).toBeGreaterThan(0);
  await env.DB.batch(moving.map((query) => env.DB.prepare(query)));
};

/** A text file of the library `drive` holding `text`, in its `version`. */
export const fileIn = (
  drive: string,
  id: string,
  text: string,
  version = 1
): LibraryEntry => ({
  id,
  name: `${id}.txt`,
  eTag: `"{${id}},${version}"`,
  lastModifiedDateTime: "2026-11-10T09:00:00Z",
  size: new TextEncoder().encode(text).byteLength,
  file: { mimeType: "text/plain" },
  parentReference: { driveId: drive },
  lastModifiedBy: { user: { id: "5d33dd65-0000-4000-8000-000000000001" } },
});

/** The root folder of the library `drive`, as its delta names it first. */
export const rootOf = (drive: string): LibraryEntry => ({
  id: `${drive}-root`,
  name: "root",
  root: {},
  folder: {},
  parentReference: { driveId: drive },
});

/**
 * A site with two document libraries, and the connected account's own
 * OneDrive on its personal site: each library listed whole from no token,
 * and its changes from `t1` on, where its listing and `token=latest` end.
 */
export const worldOf = (
  libraries: Record<string, LibraryEntry[]>,
  contents: Record<string, string>
): SharePointWorld => {
  const ids = Object.keys(libraries);
  return {
    sites: [{ id: "acme.sharepoint.com,1111,2222", displayName: "Sales" }],
    drives: {
      "acme.sharepoint.com,1111,2222": ids.map((id) => ({
        id,
        name: id,
        driveType: "documentLibrary",
      })),
    },
    feeds: Object.fromEntries(
      Object.entries(libraries).map(([drive, files]) => [
        drive,
        {
          "": { entries: [rootOf(drive), ...files], end: "t1" },
          latest: { entries: [], end: "t1" },
          [sharePointListedAt]: { entries: [], end: "t1" },
          t1: { entries: [], end: "t1" },
        },
      ])
    ),
    contents,
  };
};

/**
 * `files` of the library `docs` as a relist reads them: its cursor no
 * longer answers (410), so connect lists the library again from the
 * start over the index it keeps, the listing ending on a page of nothing.
 */
export const relisted = (
  docs: string,
  files: LibraryEntry[],
  contents: Record<string, string>
): SharePointWorld => ({
  ...worldOf({ [docs]: files }, contents),
  feeds: {
    [docs]: {
      "": { entries: [rootOf(docs), ...files], next: "rest" },
      rest: { entries: [], end: "t2" },
      latest: { entries: [], end: "t2" },
      [sharePointListedAt]: { entries: [], end: "t2" },
      t2: { entries: [], end: "t2" },
    },
  },
});

/**
 * An admin's shared connection with one library, `docs`, picked, holding
 * a plan and notes, read by `member`'s team: not read yet.
 */
export const pickedLibrary = async () => {
  const [admin, member] = await Promise.all([
    signedInApi(idp, "admin"),
    signedInApi(idp, "user"),
  ]);
  const teamId = await newTeam(member.userId);
  const docs = `b!docs-${unique()}`;
  const [plan, notes] = [markerOf(), markerOf()];
  const [planId, notesId] = [`plan-${unique()}`, `notes-${unique()}`];
  const [planText, notesText] = [`The plan: ${plan}`, `The notes: ${notes}`];
  const contents = { [planId]: planText, [notesId]: notesText };
  const files = [
    fileIn(docs, planId, planText),
    fileIn(docs, notesId, notesText),
  ];
  const { connectionId, subject } = await connectSharedLibraries(
    admin,
    worldOf({ [docs]: files }, contents)
  );
  await chooseAudience(admin.api, connectionId, { kind: "team", teamId });
  await pick(admin, connectionId, [docs]);
  return {
    admin,
    member,
    teamId,
    docs,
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

export type PickedLibrary = Awaited<ReturnType<typeof pickedLibrary>>;

/** `library`'s notes changed at the source, in its delta from `t1`: what they now hold. */
export const notesChanged = async (library: PickedLibrary): Promise<string> => {
  const changed = markerOf();
  const text = `The notes, again: ${changed}`;
  // A fresh listing after an erase must name the same version as the
  // delta and the metadata on either side of the download.
  const edited = fileIn(library.docs, library.notesId, text, 2);
  const files = library.files.map((file) =>
    file.id === edited.id ? edited : file
  );
  const world = worldOf(
    { [library.docs]: files },
    { ...library.contents, [library.notesId]: text }
  );
  const pages = world.feeds[library.docs] ?? {};
  pages.t1 = {
    entries: [edited],
    end: "t2",
  };
  pages.t2 = { entries: [], end: "t2" };
  await sharePointHolds(library.subject, world);
  return changed;
};

/** Whether `library`'s member finds each of `markers`. */
export const foundBy = async (
  library: PickedLibrary,
  markers: Record<string, string>
): Promise<Record<string, boolean>> =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(markers).map(
        async ([name, marker]): Promise<[string, boolean]> => [
          name,
          await finds(library.member.userId, marker),
        ]
      )
    )
  );
