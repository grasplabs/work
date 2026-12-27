import { connectionErrors } from "@grasp-os/shared/connections-api";
import { roleErrors } from "@grasp-os/shared/roles";
import { syncErrors } from "@grasp-os/shared/sync";
import type { PickSyncPlaces, SyncPlacesRequest } from "@grasp-os/shared/sync";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { connections } from "../src/db/schema.ts";
import { pickSyncPlaces } from "../src/sync/sync.ts";
import {
  addConnection,
  auditEvents,
  heldPicks,
  someone,
  classesNow,
} from "./connect.ts";
import { samplePlacesHost } from "./fixtures/sample-places-connector.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// A declared sync's places (src/sync/sync.ts), as a release's connector says
// how they are found (runtime/connector's event.ts `sync`, `places` and
// `choices`): `folders` of `sample-places` (test/fixtures), which it lists
// of the connection's own account, and `sites`, which an admin picks from
// those it offers. Picks are kept in `sync_picks` by the sync's name.
// The ways it can fail come first: a listing that reaches
// inside a place, whatever its code sends; a place that steps out of one
// path segment; a pick of a place the connector never offered, or by
// someone other than an admin; a planted name shown as something else; a
// listing's failure passed on as something else; a concurrent edit
// overwritten or a change made without an audit event.

// Registered first: the internet hands sign-in's own requests on to them.
fakeProviders();

/**
 * What the sample app answers, for each test to set: its folders and its
 * sites, a page of them a read, by where the last page ended; or, once,
 * another answer for its next request.
 */
const app: {
  folders: Record<string, unknown>;
  sites: Record<string, unknown>;
  teams: string[];
  next: Response | undefined;
} = { folders: {}, sites: {}, teams: [], next: undefined };

/**
 * The account a key signs in to: each connection another, with the
 * address of whoever connects it, so a personal one is that person's own.
 */
const account = { id: 0, email: "" };

const internet = fakeInternet((_request, url) => {
  if (url.hostname !== samplePlacesHost) {
    return new Response("Taken");
  }
  if (url.pathname === "/v1/me") {
    account.id += 1;
    return Response.json({
      id: `account-${account.id}`,
      email: account.email,
    });
  }
  const { next } = app;
  app.next = undefined;
  if (next !== undefined) {
    return next;
  }
  const from = url.searchParams.get("from") ?? "";
  if (url.pathname === "/v1/folders") {
    return Response.json(app.folders[from] ?? { folders: [], next: null });
  }
  if (url.pathname === "/v1/sites") {
    return Response.json(app.sites[from] ?? { sites: [], next: null });
  }
  if (url.pathname === "/v1/teams") {
    return Response.json({ teams: app.teams });
  }
  const team = /^\/v1\/teams\/(?<team>[^/]+)\/boards$/u.exec(url.pathname);
  if (team?.groups?.team !== undefined) {
    return Response.json({ boards: [`${team.groups.team}-board`] });
  }
  return Response.json({ items: [] });
});

/** What reached the sample app since `since` requests, but its account lookups. */
const sentToApp = (since = 0) =>
  internet.sent
    .slice(since)
    .filter(({ host, path }) => host === samplePlacesHost && path !== "/v1/me")
    .map(({ path }) => path);

/** A connection to the sample app, made by `person`, in `scope`. */
const connected = async (
  person: ReturnType<typeof someone>,
  scope: "personal" | "shared"
): Promise<string> => {
  account.email = person.email;
  const { connectionId } = await exports.default.connectWithKey({
    classes: classesNow.classes,
    person,
    provider: "sample-places",
    scope,
    key: "a-places-key",
  });
  return connectionId;
};

/** The code a call was refused with, or "ok". */
const outcomeOf = async (call: () => Promise<unknown>): Promise<string> => {
  try {
    await call();
    return "ok";
  } catch (error) {
    return (
      syncErrors.codeOf(error) ??
      roleErrors.codeOf(error) ??
      connectionErrors.codeOf(error) ??
      String(error)
    );
  }
};

const places = async (request: SyncPlacesRequest) =>
  await exports.default.listSyncPlaces(request);

describe("a declared sync's own places", () => {
  it("lists the places of a person's own account through its listing, a read at a time", async () => {
    app.folders = {
      "": { folders: ["inbox", "archive"], next: "2" },
      "2": { folders: ["sent"], next: null },
    };
    const connectionId = await connected(someone(), "personal");
    const before = internet.sent.length;

    const first = await places({ connectionId, feed: "folders", cursor: null });
    const second = await places({
      connectionId,
      feed: "folders",
      cursor: first.cursor,
    });

    expect({ first, second, sent: sentToApp(before) }).toStrictEqual({
      first: { places: ["inbox", "archive"], cursor: "2" },
      second: { places: ["sent"], cursor: null },
      sent: ["/v1/folders", "/v1/folders?from=2"],
    });
  });

  it("finishes a listing that keeps to its room over several reads, each within the requests one call may send", async () => {
    // A request a team: 60 teams and their list are more than one call's 50.
    app.teams = Array.from({ length: 60 }, (_, index) => `team-${index + 1}`);
    const connectionId = await connected(someone(), "personal");
    const reads: { places: number; cursor: string | null; sent: number }[] = [];
    const listed: string[] = [];
    let cursor: string | null = null;
    do {
      const before = internet.sent.length;
      // oxlint-disable-next-line no-await-in-loop -- each read goes on from the last
      const read = await places({ connectionId, feed: "boards", cursor });
      reads.push({
        places: read.places.length,
        cursor: read.cursor,
        sent: sentToApp(before).length,
      });
      listed.push(...read.places);
      ({ cursor } = read);
    } while (cursor !== null);
    expect({ reads, listed }).toStrictEqual({
      reads: [
        { places: 49, cursor: "49", sent: 50 },
        { places: 11, cursor: null, sent: 12 },
      ],
      listed: app.teams.map((team) => `${team}-board`),
    });
  });

  it("lets a listing reach nothing inside a place, whatever its code sends", async () => {
    const connectionId = await connected(someone(), "personal");
    const before = internet.sent.length;
    // Its code fetches a folder, then the folder's own items, past the
    // SDK's `api`: the egress holds the listing to its own routes, whose
    // parameter takes one segment, never more.
    const probed = await places({
      connectionId,
      feed: "folders",
      cursor: "probe",
    });
    expect({ probed, sent: sentToApp(before) }).toStrictEqual({
      probed: { places: [], cursor: null },
      sent: ["/v1/folders/inbox"],
    });
  });

  it("refuses a listing whole that names one place that isn't one", async () => {
    const connectionId = await connected(someone(), "personal");
    const refused: string[] = [];
    for (const place of ["../admin", "own", "a%2Fb"]) {
      app.folders = { "": { folders: ["inbox", place], next: null } };
      refused.push(
        // oxlint-disable-next-line no-await-in-loop -- one app's answer at a time
        await outcomeOf(
          async () =>
            await places({ connectionId, feed: "folders", cursor: null })
        )
      );
    }
    expect(refused).toStrictEqual([
      "sync.provider_failed",
      "sync.provider_failed",
      "sync.provider_failed",
    ]);
  });

  it("passes the app's rate limit on with its wait, a minute at least", async () => {
    const refusals: unknown[] = [];
    for (const wait of ["120", "0"]) {
      // A connection each: the egress pauses one its app rate limits.
      // oxlint-disable-next-line no-await-in-loop -- one rate limit at a time
      const connectionId = await connected(someone(), "personal");
      app.next = new Response(null, {
        status: 429,
        headers: { "retry-after": wait },
      });
      // oxlint-disable-next-line no-await-in-loop -- one rate limit at a time
      const refusal = await places({
        connectionId,
        feed: "folders",
        cursor: null,
      }).catch((error: unknown) => error);
      refusals.push({
        code: syncErrors.codeOf(refusal),
        details:
          refusal instanceof Error && "details" in refusal
            ? refusal.details
            : undefined,
      });
    }
    expect(refusals).toStrictEqual([
      { code: "sync.throttled", details: { retryAfterMs: 120_000 } },
      { code: "sync.throttled", details: { retryAfterMs: 60_000 } },
    ]);
  });

  it("lists personal folders and shared sites only on connections of the right scope", async () => {
    const shared = await connected(someone("admin"), "shared");
    const own = await connected(someone(), "personal");
    const before = internet.sent.length;
    const outcomes = {
      shared: await places({
        connectionId: shared,
        feed: "folders",
        cursor: null,
      }),
      personal: await places({
        connectionId: own,
        feed: "sites",
        cursor: null,
      }),
      absent: await outcomeOf(
        async () =>
          await places({ connectionId: own, feed: "unknown", cursor: null })
      ),
    };
    expect({ outcomes, sent: sentToApp(before) }).toStrictEqual({
      outcomes: {
        shared: { places: [], cursor: null },
        personal: { places: [], cursor: null },
        absent: "sync.not_found",
      },
      sent: [],
    });
  });
});

const audit = auditEvents();

/** The audience a test's picks are made under. */
const everyone: PickSyncPlaces["audience"] = { kind: "everyone" };

const pick = async (
  person: ReturnType<typeof someone>,
  connectionId: string,
  picked: string[],
  audience: PickSyncPlaces["audience"] = everyone
) =>
  await exports.default.pickSyncPlaces({
    person,
    connectionId,
    feed: "sites",
    from: await heldPicks(connectionId, "sites"),
    places: picked,
    audience,
  });

/** What an admin's pick, or its refusal, recorded, for one connection. */
const picksRecorded = async (connectionId: string) => {
  const events = await audit.events();
  return events
    .filter(
      ({ action, target }) =>
        action === "connection.sync_places" && target?.id === connectionId
    )
    .map(({ actor, detail }) => ({
      actor: "userId" in actor ? actor.userId : actor.type,
      detail,
    }));
};

const sales = { id: "sales", name: "Sales", hub: null };
const legal = { id: "legal", name: "Legal", hub: null };
const board = { id: "board", name: "Board", hub: null };
const longName = `Board ${"minutes ".repeat(60)}2026`;

const sharedConnection = async () => {
  app.sites = { "": { sites: [sales, legal, board], next: null } };
  const admin = someone("admin");
  return { admin, connectionId: await connected(admin, "shared") };
};

describe("a declared sync's picked places", () => {
  it("offers an admin the places a shared connection can see, by the sync's name, each with its name on one line", async () => {
    app.sites = {
      "": {
        sites: [
          { id: "sales", name: "Sales\nteam", hub: "Acme‮ hub" },
          { id: "legal", name: "  Legal  ", hub: null },
        ],
        next: null,
      },
    };
    const admin = someone("admin");
    const connectionId = await connected(admin, "shared");
    await pick(admin, connectionId, ["legal"]);

    await expect(
      exports.default.syncPlaceChoices({
        person: admin,
        connectionId,
        cursor: null,
      })
    ).resolves.toStrictEqual({
      feed: "sites",
      choices: [
        {
          place: "sales",
          title: "Sales team",
          within: "Acme hub",
          picked: false,
        },
        { place: "legal", title: "Legal", within: null, picked: true },
      ],
      picks: ["legal"],
      cursor: null,
    });
  });

  it("lists only the picked places its connector still offers, never one it didn't", async () => {
    app.sites = {
      "": {
        sites: [
          { id: "sales", name: "Sales", hub: null },
          { id: "board", name: "Board", hub: null },
        ],
        next: "2",
      },
      "2": { sites: [{ id: "legal", name: "Legal", hub: null }], next: null },
    };
    const admin = someone("admin");
    const connectionId = await connected(admin, "shared");
    // `ghost` is a place, but the connector never offered it.
    await pick(admin, connectionId, ["legal", "sales", "ghost"]);

    const first = await places({ connectionId, feed: "sites", cursor: null });
    const second = await places({
      connectionId,
      feed: "sites",
      cursor: first.cursor,
    });
    const held = await heldPicks(connectionId, "sites");
    expect({
      held: held.toSorted(),
      first,
      second,
    }).toStrictEqual({
      held: ["ghost", "legal", "sales"],
      first: { places: ["sales"], cursor: "2" },
      second: { places: ["legal"], cursor: null },
    });
  });

  it("lets only the company's admins pick, recording each change once and every refusal", async () => {
    const { admin, connectionId } = await sharedConnection();
    const member = someone();

    const refused = await outcomeOf(
      async () => await pick(member, connectionId, ["sales"])
    );
    await pick(admin, connectionId, ["sales", "legal"]);
    // The same places again change nothing and record nothing.
    await pick(admin, connectionId, ["legal", "sales"]);
    await pick(admin, connectionId, ["board"], {
      kind: "team",
      teamId: "team-sales",
    });

    expect({
      refused,
      listed: await places({ connectionId, feed: "sites", cursor: null }),
      recorded: await picksRecorded(connectionId),
    }).toStrictEqual({
      refused: "role.forbidden",
      listed: { places: ["board"], cursor: null },
      recorded: [
        {
          actor: member.userId,
          detail: {
            feed: "sites",
            outcome: "refused",
            reason: "role.forbidden",
          },
        },
        {
          actor: admin.userId,
          detail: {
            feed: "sites",
            outcome: "ok",
            places: 2,
            added: 2,
            removed: 0,
            who: "everyone",
          },
        },
        {
          actor: admin.userId,
          detail: {
            feed: "sites",
            outcome: "ok",
            places: 1,
            added: 1,
            removed: 2,
            who: "team",
            team: "team-sales",
          },
        },
      ],
    });
  });

  it("refuses a save from a page another admin's pick made stale, changing nothing, and records both", async () => {
    const { admin, connectionId } = await sharedConnection();
    await pick(admin, connectionId, ["sales", "legal"]);
    const other = someone("admin");
    // The other admin's pick lands after this one's checks, right before
    // its write.
    let raced = false;
    const racing: Env = {
      ...env,
      DB: new Proxy(env.DB, {
        get: (target, name): unknown => {
          const member: unknown = Reflect.get(target, name);
          if (typeof member !== "function") {
            return member;
          }
          if (name === "batch" && !raced) {
            raced = true;
            return async (
              statements: D1PreparedStatement[]
            ): Promise<unknown> => {
              await pick(other, connectionId, ["board"]);
              return await target.batch(statements);
            };
          }
          return (...given: unknown[]): unknown =>
            Reflect.apply(member, target, given);
        },
      }),
    };
    const { length: before } = await picksRecorded(connectionId);

    // This admin's page started from Sales and Legal.
    const from = await heldPicks(connectionId, "sites");
    const outcome = await outcomeOf(
      async () =>
        await pickSyncPlaces(racing, {
          person: admin,
          connectionId,
          feed: "sites",
          from,
          places: ["sales"],
          audience: { kind: "everyone" },
        })
    );

    const recordedAfter = await picksRecorded(connectionId);
    expect({
      raced,
      outcome,
      listed: await places({ connectionId, feed: "sites", cursor: null }),
      recorded: recordedAfter.slice(before),
    }).toStrictEqual({
      raced: true,
      outcome: "sync.picks_changed",
      // The other admin's Board stays: the stale page undid nothing.
      listed: { places: ["board"], cursor: null },
      recorded: [
        {
          actor: other.userId,
          detail: {
            feed: "sites",
            outcome: "ok",
            places: 1,
            added: 1,
            removed: 2,
            who: "everyone",
          },
        },
        {
          actor: admin.userId,
          detail: {
            feed: "sites",
            outcome: "refused",
            reason: "sync.picks_changed",
          },
        },
      ],
    });
  });

  it("keeps a picked place a page didn't show when a save leaves it alone, and refuses a save from picks that aren't held", async () => {
    const { admin, connectionId } = await sharedConnection();
    await pick(admin, connectionId, ["sales", "legal"]);
    // Legal is no longer listed, but still picked: a page starts from
    // every pick, ticks Board, and leaves Legal as it was.
    app.sites = { "": { sites: [sales, board], next: null } };
    const shown = await exports.default.syncPlaceChoices({
      person: admin,
      connectionId,
      feed: "sites",
      cursor: null,
    });
    await exports.default.pickSyncPlaces({
      person: admin,
      connectionId,
      feed: "sites",
      from: shown?.picks ?? [],
      places: [...(shown?.picks ?? []), "board"],
      audience: { kind: "everyone" },
    });
    const stale = await outcomeOf(
      async () =>
        await exports.default.pickSyncPlaces({
          person: admin,
          connectionId,
          feed: "sites",
          from: ["sales"],
          places: ["sales"],
          audience: { kind: "everyone" },
        })
    );
    const held = await heldPicks(connectionId, "sites");
    expect({
      started: [...(shown?.picks ?? [])].toSorted(),
      held: held.toSorted(),
      stale,
    }).toStrictEqual({
      started: ["legal", "sales"],
      held: ["board", "legal", "sales"],
      stale: "sync.picks_changed",
    });
  });

  it("records a pick refused for its connection or its sync, as one refused for its person", async () => {
    const { admin, connectionId } = await sharedConnection();
    const own = await connected(someone(), "personal");
    const refused = {
      personal: await outcomeOf(async () => await pick(admin, own, ["sales"])),
      notPicked: await outcomeOf(
        async () =>
          await exports.default.pickSyncPlaces({
            person: admin,
            connectionId,
            feed: "folders",
            from: [],
            places: ["inbox"],
            audience: { kind: "everyone" },
          })
      ),
    };
    expect({
      refused,
      recorded: {
        personal: await picksRecorded(own),
        shared: await picksRecorded(connectionId),
      },
    }).toStrictEqual({
      refused: { personal: "sync.not_shared", notPicked: "sync.place_refused" },
      recorded: {
        personal: [
          {
            actor: admin.userId,
            detail: {
              feed: "sites",
              outcome: "refused",
              reason: "sync.not_shared",
            },
          },
        ],
        shared: [
          {
            actor: admin.userId,
            detail: {
              feed: "folders",
              outcome: "refused",
              reason: "sync.place_refused",
            },
          },
        ],
      },
    });
  });

  it("shows an admin what they may pick, with what is picked, and names only as data", async () => {
    const { admin, connectionId } = await sharedConnection();
    app.sites = {
      "": {
        sites: [
          sales,
          // A name planted to show as something else: a bidirectional
          // override and a line break.
          { id: "legal", hub: null, name: "Le\u202Egal\nTeam  " },
          // A name longer than any bound Grasp could invent: shown whole.
          { id: "board", hub: null, name: longName },
        ],
        next: null,
      },
    };
    await pick(admin, connectionId, ["legal"]);
    const member = someone();

    expect({
      choices: await exports.default.syncPlaceChoices({
        person: admin,
        connectionId,
        feed: "sites",
        cursor: null,
      }),
      member: await outcomeOf(
        async () =>
          await exports.default.syncPlaceChoices({
            person: member,
            connectionId,
            feed: "sites",
            cursor: null,
          })
      ),
    }).toStrictEqual({
      choices: {
        feed: "sites",
        choices: [
          { place: "sales", title: "Sales", within: null, picked: false },
          { place: "legal", title: "Legal Team", within: null, picked: true },
          { place: "board", title: longName, within: null, picked: false },
        ],
        picks: ["legal"],
        cursor: null,
      },
      member: "role.forbidden",
    });
  });

  it("finds a connection's sync of picked places for a page that names none, and answers none where there is none", async () => {
    const { admin, connectionId } = await sharedConnection();
    const own = await connected(someone(), "personal");
    const connector = await addConnection();
    // Disconnected: nothing to pick, so the page shows nothing.
    const { connectionId: disconnected } = await sharedConnection();
    await drizzle(env.DB)
      .update(connections)
      .set({ status: "disconnected" })
      .where(eq(connections.id, disconnected));
    const choicesOf = async (id: string) =>
      await exports.default.syncPlaceChoices({
        person: admin,
        connectionId: id,
        cursor: null,
      });
    expect({
      shared: await choicesOf(connectionId),
      own: await choicesOf(own),
      connector: await choicesOf(connector),
      disconnected: await choicesOf(disconnected),
    }).toStrictEqual({
      shared: {
        feed: "sites",
        choices: [
          { place: "sales", title: "Sales", within: null, picked: false },
          { place: "legal", title: "Legal", within: null, picked: false },
          { place: "board", title: "Board", within: null, picked: false },
        ],
        picks: [],
        cursor: null,
      },
      own: null,
      connector: null,
      disconnected: null,
    });
  });

  it("refuses a pick that steps out of one place, whole", async () => {
    const { admin, connectionId } = await sharedConnection();
    await pick(admin, connectionId, ["sales"]);
    const refused = await Promise.all(
      [["../admin"], ["own"], ["sales", "sales"], ["a/b"]].map(
        async (picked) =>
          await outcomeOf(async () => await pick(admin, connectionId, picked))
      )
    );
    expect({
      refused,
      listed: await places({ connectionId, feed: "sites", cursor: null }),
    }).toStrictEqual({
      refused: Array.from({ length: 4 }, () => "sync.invalid"),
      listed: { places: ["sales"], cursor: null },
    });
  });
});
