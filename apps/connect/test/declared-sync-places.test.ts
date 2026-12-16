import { connectionErrors } from "@grasp-os/shared/connect";
import { roleErrors } from "@grasp-os/shared/roles";
import { syncErrors } from "@grasp-os/shared/sync";
import type { PickSyncPlaces, SyncPlacesRequest } from "@grasp-os/shared/sync";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { auditEvents, heldPicks, someone, classesNow } from "./connect.ts";
import { samplePlacesHost } from "./fixtures/sample-places-connector.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// A declared sync's places (src/sync.ts), as a release's connector says
// how they are found (runtime/connector's event.ts `sync`, `places` and
// `choices`): `folders` of `sample-places` (test/fixtures), which it lists
// of the connection's own account, and `sites`, which an admin picks from
// those it offers. Listed, offered and picked exactly as a native sync's
// places are (sync-places.test.ts), the picks kept in `sync_picks` by the
// sync's name. The ways it can fail come first: a listing that reaches
// inside a place, whatever its code sends; a place that steps out of one
// path segment; a pick of a place the connector never offered, or by
// someone other than an admin; a planted name shown as something else; a
// listing's failure passed on as something else; and the sync's pages
// read through the native syncs' read, which isn't how a declared sync's
// are.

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

  it("lists no place of a shared connection's own account, nor reads a page through the native syncs' read", async () => {
    const shared = await connected(someone("admin"), "shared");
    const own = await connected(someone(), "personal");
    const before = internet.sent.length;
    const outcomes = {
      shared: await places({
        connectionId: shared,
        feed: "folders",
        cursor: null,
      }),
      page: await outcomeOf(
        async () =>
          await exports.default.readSyncPage({
            connectionId: own,
            feed: "folders",
            place: "inbox",
            cursor: null,
          })
      ),
    };
    expect({ outcomes, sent: sentToApp(before) }).toStrictEqual({
      outcomes: {
        shared: { places: [], cursor: null },
        page: "sync.not_found",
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
  picked: string[]
) =>
  await exports.default.pickSyncPlaces({
    person,
    connectionId,
    feed: "sites",
    from: await heldPicks(connectionId, "sites"),
    places: picked,
    audience: everyone,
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

  it("lets only the company's admins pick, on a shared connection, recording each change once and every refusal", async () => {
    app.sites = {
      "": { sites: [{ id: "sales", name: "Sales", hub: null }], next: null },
    };
    const admin = someone("admin");
    const member = someone();
    const connectionId = await connected(admin, "shared");
    const own = await connected(member, "personal");

    const refused = {
      member: await outcomeOf(
        async () => await pick(member, connectionId, ["sales"])
      ),
      personal: await outcomeOf(
        async () => await pick(someone("admin"), own, ["sales"])
      ),
      personalChoices: await exports.default.syncPlaceChoices({
        person: someone("admin"),
        connectionId: own,
        cursor: null,
      }),
    };
    await pick(admin, connectionId, ["sales"]);
    // The same places again change nothing and record nothing.
    await pick(admin, connectionId, ["sales"]);

    expect({
      refused,
      recorded: await picksRecorded(connectionId),
    }).toStrictEqual({
      refused: {
        member: "role.forbidden",
        personal: "sync.not_shared",
        personalChoices: null,
      },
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
            places: 1,
            added: 1,
            removed: 0,
            who: "everyone",
          },
        },
      ],
    });
  });
});
