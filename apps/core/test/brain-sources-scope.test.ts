import type {
  BrainSourceListed,
  BrainUploadReaders,
} from "@grasp-os/shared/brain-sources";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { addSource } from "../src/brain-next.ts";
import type { SourceReaders, SourceRef } from "../src/brain-next.ts";
import { brainSyncItems, brainSyncSources } from "../src/db/core/schema.ts";
import { chooseAudience } from "./brain-audiences.ts";
import { newTeam } from "./brain-next-leaks-harness.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// The Sources page's shelf by who a source answers for (Brain › Sources,
// All · Company · Teams · Only you), through core's RPC
// (`session.brainSources`). It starts from the ways it can fail: a
// person's own source listed for someone else under a filter; a synced
// file from a connected system labelled as everyone's in the company,
// when its readers are its system's own; a filter that reaches past what
// the Sources page lists (a chat's turns) or names a key under another
// connection; and a person told of the sync of a connection that is
// someone else's own, or of a shared one whose audience doesn't hold
// them, or shown why a sync failed in the service's own words.

const idp = mockIdp();

/** Signing people in and reading files can be slow on CI. */
const slow = { timeout: 60_000 };

type Person = Awaited<ReturnType<typeof signedInApi>>;

/** WebVTT captions saying `text`: a file the extractor reads. */
const fileOf = (text: string) => ({
  name: `Notes ${unique()}.vtt`,
  bytes: new TextEncoder().encode(
    `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n${text}\n`
  ),
});

/** Uploads a file saying `text` for `readers`, as `person`: its id. */
const uploaded = async (
  person: Person,
  text: string,
  readers: BrainUploadReaders
): Promise<string> => {
  const { source } = await person.api.brainSources.upload(
    fileOf(text),
    readers,
    crypto.randomUUID()
  );
  return source.id;
};

/** Adds `text` as an item synced through `connectionId`, read by `readers`. */
const synced = async (
  connectionId: string,
  text: string,
  readers: SourceReaders
): Promise<string> => {
  const source: SourceRef = {
    producer: "sync",
    id: `${connectionId}/1/${unique()}`,
  };
  await addSource(env, {
    source,
    change: crypto.randomUUID(),
    text,
    readers,
  });
  return source.id;
};

/** A connection in connect's registry: shared unless `owner` is named. */
const connection = async (owner: string | null = null): Promise<string> => {
  const id = `connection-hubspot-${unique()}`;
  const now = Date.now();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, composio_session_id, created_at, updated_at) VALUES (?, 'hubspot', ?, ?, 'active', 'composio', 'hubspot', 'trs_fixture', ?, ?)"
    )
    .bind(id, owner === null ? "shared" : "personal", owner, now, now)
    .run();
  return id;
};

/**
 * A sync of `connectionId` as core's queue holds it: a place of its
 * owner's (`personId`, null for a shared connection), when a read last
 * went through and when one last failed, with what code.
 */
const syncRow = async (
  connectionId: string,
  personId: string | null,
  {
    succeededAt,
    failed,
    listingOpen = false,
  }: {
    succeededAt: Date | null;
    failed?: { code: string; at: Date };
    listingOpen?: boolean;
  }
): Promise<void> => {
  const now = new Date();
  await drizzle(env.DB)
    .insert(brainSyncSources)
    .values({
      connectionId,
      feed: "files",
      place: "root",
      personId,
      provider: "hubspot",
      listing: 1,
      listingOpen,
      dueAt: now,
      lastSuccessAt: succeededAt,
      lastError: failed?.code ?? null,
      lastErrorAt: failed?.at ?? null,
      added: 0,
      changed: 0,
      removed: 0,
      relisting: false,
      relistAt: now,
      leavesOwed: false,
      kind: "file",
      dropped: false,
      relistCatchUp: false,
    });
};

/** `count` items the Brain holds of `connectionId`'s sync, in `store`. */
const heldItems = async (
  connectionId: string,
  count: number,
  store: "own" | "shared"
): Promise<void> => {
  await drizzle(env.DB)
    .insert(brainSyncItems)
    .values(
      Array.from({ length: count }, () => ({
        connectionId,
        feed: "files",
        itemId: unique(),
        place: "root",
        key: unique(),
        generation: 1,
        store,
        listing: 1,
      }))
    );
};

/** `rows` sorted by id. */
const byId = <T extends { id: string }>(rows: readonly T[]): T[] =>
  rows.toSorted((one, other) => (one.id < other.id ? -1 : 1));

/** Of `listed`, those of `ids`, each by id with its scope, sorted by id. */
const scopesOf = (
  listed: readonly BrainSourceListed[],
  ids: readonly string[]
) =>
  byId(
    listed
      .filter(({ source }) => ids.includes(source.id))
      .map(({ source, scope }) => ({ id: source.id, scope }))
  );

describe("the Brain's sources by who they answer for", () => {
  it(
    "labels each source with who else it answers for, a synced file as its system's, never as everyone's",
    slow,
    async () => {
      const [writer, mate] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const teamId = await newTeam(writer.userId, mate.userId);
      const sharedConnection = `connection-${unique()}`;
      const [own, team, everyone, file] = await Promise.all([
        uploaded(writer, `Just mine ${unique()}`, { kind: "me" }),
        uploaded(writer, `For the team ${unique()}`, { kind: "team", teamId }),
        uploaded(writer, `For everyone ${unique()}`, { kind: "everyone" }),
        synced(sharedConnection, `Synced file ${unique()}`, {
          kind: "everyone",
        }),
      ]);
      const ids = [own, team, everyone, file];

      const [writerSees, mateSees] = await Promise.all([
        writer.api.brainSources.list(),
        mate.api.brainSources.list(),
      ]);

      expect({
        writer: scopesOf(writerSees.sources, ids),
        mate: scopesOf(mateSees.sources, ids),
      }).toStrictEqual({
        writer: byId([
          { id: own, scope: { kind: "own" } },
          {
            id: team,
            scope: { kind: "team", teamId, teamName: `Team ${teamId}` },
          },
          { id: everyone, scope: { kind: "company" } },
          {
            id: file,
            scope: { kind: "synced", connectionId: sharedConnection },
          },
        ]),
        // The writer's own never shows for a team-mate.
        mate: byId([
          {
            id: team,
            scope: { kind: "team", teamId, teamName: `Team ${teamId}` },
          },
          { id: everyone, scope: { kind: "company" } },
          {
            id: file,
            scope: { kind: "synced", connectionId: sharedConnection },
          },
        ]),
      });
    }
  );

  it(
    "narrows a listing to one store, its producers or one connection, and never lists another person's own under any",
    slow,
    async () => {
      const [writer, other] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const mine = `connection-${unique()}`;
      const elsewhere = `connection-${unique()}`;
      const [own, everyone, ownSynced, sharedSynced, otherSynced] =
        await Promise.all([
          uploaded(writer, `Just mine ${unique()}`, { kind: "me" }),
          uploaded(writer, `For everyone ${unique()}`, { kind: "everyone" }),
          synced(mine, `My mail ${unique()}`, {
            kind: "owner",
            personId: writer.userId,
          }),
          synced(mine, `A shared file ${unique()}`, { kind: "everyone" }),
          synced(elsewhere, `Another file ${unique()}`, { kind: "everyone" }),
        ]);
      const ids = new Set([
        own,
        everyone,
        ownSynced,
        sharedSynced,
        otherSynced,
      ]);
      const idsIn = async (
        person: Person,
        filter: Parameters<Person["api"]["brainSources"]["list"]>[1]
      ) => {
        const { sources } = await person.api.brainSources.list(null, filter);
        return sources
          .map(({ source }) => source.id)
          .filter((id) => ids.has(id))
          .toSorted();
      };

      const seen = {
        own: await idsIn(writer, { scope: "own" }),
        shared: await idsIn(writer, { scope: "shared" }),
        uploads: await idsIn(writer, { producers: ["upload"] }),
        connection: await idsIn(writer, { connectionId: mine }),
        ownOfConnection: await idsIn(writer, {
          connectionId: mine,
          scope: "own",
        }),
        // Uploads are never keyed under a connection: none.
        uploadsOfConnection: await idsIn(writer, {
          connectionId: mine,
          producers: ["upload"],
        }),
        otherOwn: await idsIn(other, { scope: "own" }),
        otherConnection: await idsIn(other, { connectionId: mine }),
      };

      expect(seen).toStrictEqual({
        own: [own, ownSynced].toSorted(),
        shared: [everyone, sharedSynced, otherSynced].toSorted(),
        uploads: [own, everyone].toSorted(),
        connection: [ownSynced, sharedSynced].toSorted(),
        ownOfConnection: [ownSynced],
        uploadsOfConnection: [],
        otherOwn: [],
        otherConnection: [sharedSynced],
      });
    }
  );

  it(
    "refuses a filter past what the Sources page lists, or a connection's ID that would name another's keys",
    slow,
    async () => {
      const { api } = await signedInApi(idp, "user");
      const refused = await Promise.all(
        [
          { producers: ["chat"] },
          { producers: ["connected"] },
          { producers: [] },
          { scope: "everyone" },
          { connectionId: "one/two" },
          { connectionId: "" },
          { somethingElse: true },
        ].map(
          async (filter) =>
            await outcome(
              api.brainSources.list(
                null,
                // SAFETY: a client sending what the page never would; core checks it.
                // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a client sending what the page never would
                filter as Parameters<typeof api.brainSources.list>[1]
              )
            )
        )
      );
      expect(refused).toStrictEqual(
        Array.from({ length: 7 }, () => "brain.request_invalid")
      );
    }
  );
});

describe("the sync of the connections a person may see", () => {
  it(
    "shows a person their own connections' and their shared ones' sync, never another's own or a shared one outside its audience",
    slow,
    async () => {
      const [admin, owner, outsider] = await Promise.all([
        signedInApi(idp, "admin"),
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const [ownConnection, sharedConnection, outsiderConnection] =
        await Promise.all([
          connection(owner.userId),
          connection(),
          connection(outsider.userId),
        ]);
      await chooseAudience(admin.api, sharedConnection, {
        kind: "team",
        teamId: await newTeam(owner.userId),
      });
      const day = 24 * 60 * 60 * 1000;
      const lastSuccess = new Date(Date.now() - 2 * day);
      await Promise.all([
        // Stopped since its last read: connect it again.
        syncRow(ownConnection, owner.userId, {
          succeededAt: lastSuccess,
          failed: { code: "sync.inactive", at: new Date(Date.now() - day) },
        }),
        heldItems(ownConnection, 3, "own"),
        // Still copying for the first time, a throttle it reads past.
        syncRow(sharedConnection, null, {
          succeededAt: null,
          failed: { code: "sync.throttled", at: new Date() },
          listingOpen: true,
        }),
        heldItems(sharedConnection, 2, "shared"),
        syncRow(outsiderConnection, outsider.userId, {
          succeededAt: lastSuccess,
        }),
      ]);
      const ours = new Set([
        ownConnection,
        sharedConnection,
        outsiderConnection,
      ]);
      const statusOf = async (person: Person) => {
        const statuses = await person.api.brainSources.syncStatus();
        return statuses
          .filter(({ connectionId }) => ours.has(connectionId))
          .toSorted((one, other) => Number(other.own) - Number(one.own));
      };

      expect({
        owner: await statusOf(owner),
        outsider: await statusOf(outsider),
        // An admin outside the shared one's audience is told nothing of it.
        admin: await statusOf(admin),
      }).toStrictEqual({
        owner: [
          {
            connectionId: ownConnection,
            name: "HubSpot",
            account: null,
            own: true,
            state: "syncing",
            attention: "reconnect",
            items: 3,
            syncedAt: lastSuccess.toISOString(),
          },
          {
            connectionId: sharedConnection,
            name: "HubSpot",
            account: null,
            own: false,
            state: "listing",
            attention: null,
            items: 2,
            syncedAt: null,
          },
        ],
        outsider: [
          {
            connectionId: outsiderConnection,
            name: "HubSpot",
            account: null,
            own: true,
            state: "syncing",
            attention: null,
            items: 0,
            syncedAt: lastSuccess.toISOString(),
          },
        ],
        admin: [],
      });
    }
  );
});
