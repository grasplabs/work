import { guestRole } from "@grasp-os/shared/roles";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { workspace } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { newTeam } from "./admin-teams.ts";
import { steeredObjects } from "./agent-chat.ts";
import { mockIdp } from "./idp.ts";
import { connectorConnection, noSharedReads } from "./mail-connection.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  refusal,
  signedInApi,
} from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// What a person chose for their Home (home-rpc.ts, home-store.ts
// `homePreferences`), kept in their own Workspace object. The ways it can
// fail, attacks included, first:
//
// - Before their first save, the choices read as other than every
//   connection of their own they may use now (one they may not, a shared
//   one, or none), or the first save stores other than what was sent.
// - Someone reads or writes another person's choices: by a call that names
//   a person, a field more in what they save, or a core caller handing
//   one person's ID to another's object (a forged owner).
// - Someone chooses a connection that isn't their own: another person's,
//   a shared one (whatever its audience: Home is theirs alone, the
//   company's items are the Brain's), one of an entry an admin hid, one
//   that waits for someone to sign in again, or one there isn't, so
//   whatever reads the choices later reads it for them; or learns from
//   the refusal which of those it was.
// - One they may no longer choose (disconnected, or a shared one kept
//   before Home was theirs alone) still reads as chosen, or keeps every
//   later save from going through; or, when what they may read can't be
//   read, everything they once chose does.
// - A window that read the choices before another saved overwrites the
//   newer ones, an undo widens what was narrowed since, or two saves at
//   once both win.
// - Choices of any shape kept (topics over more than one line, or that
//   turn the text around them), or kept ones no longer readable read as
//   more than was chosen, or leave the person stuck.
// - A change of what Home may read goes unrecorded, or the record holds
//   the person's own words.
// - What they chose outlives their erasure, or is written while it runs,
//   or by someone removed since their session was read, or lands in their
//   object after it was emptied, whether or not that can be checked.
// - A guest, or a session that expired, reads or writes any of it.

const idp = mockIdp();

/** Signing people in can be slow on CI. */
const slow = { timeout: 60_000 };

const none = { enabledConnectionIds: [], focusRules: [], muteRules: [] };

type Person = Awaited<ReturnType<typeof signedInApi>>;

/**
 * `person`'s choices without the connections, which before a save are
 * every one they may use.
 */
const topicsOf = async (person: Person) => {
  const { preferences, version } = await person.api.home.preferences();
  return {
    focusRules: preferences.focusRules,
    muteRules: preferences.muteRules,
    version,
  };
};

/** No topics, before a first save. */
const unsaved = { focusRules: [], muteRules: [], version: 0 };

/** `owner`'s own connector connection. */
const ownConnection = async (owner: string): Promise<string> => {
  const { id } = await connectorConnection([], owner);
  return id;
};

/** Sets shared connection `id`'s audience, as an admin's choice does. */
const audienceOf = async (
  id: string,
  audience: "everyone" | { teamId: string }
): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO connection_brain_audiences (connection_id, team_id, changed_by, changed_at) VALUES (?, ?, 'test-admin', ?) ON CONFLICT (connection_id) DO UPDATE SET team_id = excluded.team_id"
  )
    .bind(id, audience === "everyone" ? null : audience.teamId, Date.now())
    .run();
};

/**
 * A shared connector connection whose audience an admin chose: everyone,
 * a team, or (`nobody`) none yet, as a new one has.
 */
const sharedConnection = async (
  audience: "everyone" | "nobody" | { teamId: string }
): Promise<string> => {
  const { id } = await connectorConnection([]);
  if (audience !== "nobody") {
    await audienceOf(id, audience);
  }
  return id;
};

/** A shared connection everyone may read, whose Brain erasure began. */
const erasingConnection = async (): Promise<string> => {
  const id = await sharedConnection("everyone");
  await env.DB.prepare(
    "INSERT INTO connection_brain_erasures (connection_id, generation, erasing, request, actor, requested_at, erased) VALUES (?, 1, 1, 'request-1', 'test-admin', ?, 0)"
  )
    .bind(id, Date.now())
    .run();
  return id;
};

/** Sets connection `id`'s status in connect. */
const statusOf = async (
  id: string,
  status: "disconnected" | "needs_reauth"
): Promise<void> => {
  await connectDb()
    .prepare("UPDATE connections SET status = ? WHERE id = ?")
    .bind(status, id)
    .run();
};

/** Hides connection `id`'s entry, as an admin does on the catalogue. */
const hideEntryOf = async (id: string): Promise<void> => {
  const provider = await connectDb()
    .prepare("SELECT provider FROM connections WHERE id = ?")
    .bind(id)
    .first<string>("provider");
  await env.DB.prepare(
    "INSERT INTO hidden_connectors (source, connector_id, hidden_by, hidden_at) VALUES ('connector', ?, 'test-admin', ?)"
  )
    .bind(provider, Date.now())
    .run();
};

/** `person`'s own Workspace object, as core reaches it. */
const objectOf = (person: Person) =>
  workspace(env, personalWorkspaceId(person.userId));

/** Core's env with connect unable to list anyone's connections. */
const connectDown: Env = {
  ...env,
  CONNECT: new Proxy(env.CONNECT, {
    get: (target, name): unknown =>
      name === "listConnections"
        ? (): never => {
            throw new Error("connect is down");
          }
        : Reflect.get(target, name),
  }),
};

/**
 * Core's env in which, once a save reached a Workspace object, whether an
 * erasure is recorded can't be read.
 */
const erasuresUnreadAfterSave = (): Env => {
  let saved = false;
  const unreadAfter = steeredObjects(env.WORKSPACES, {
    saveHomePreferences:
      (own) =>
      async (...args) => {
        const answer = await own(...args);
        saved = true;
        return answer;
      },
  });
  const erasuresDown = new Proxy(env.DB, {
    get: (target, name): unknown => {
      if (name === "prepare") {
        return (query: string) => {
          if (saved && query.includes("person_erasures")) {
            throw new Error("D1 is down");
          }
          return target.prepare(query);
        };
      }
      const value: unknown = Reflect.get(target, name);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return {
    ...env,
    // SAFETY: the namespace with its objects' saves steered.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    WORKSPACES: unreadAfter as Env["WORKSPACES"],
    DB: erasuresDown,
  };
};

describe("a person's Home choices", slow, () => {
  it("are every connection of their own until saved, never a shared one, then what they saved, theirs on every connection, and nobody else's", async () => {
    await noSharedReads();
    const me = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    const mine = await ownConnection(me.userId);
    const alsoMine = await ownConnection(me.userId);
    await sharedConnection("everyone");

    const first = await me.api.home.preferences();
    const saved = await me.api.home.setPreferences(
      {
        enabledConnectionIds: [mine, alsoMine],
        focusRules: ["Invoices"],
        muteRules: ["Newsletters"],
      },
      0
    );
    const { core } = await openRpc(me.session);

    expect({
      first: {
        ...first,
        preferences: {
          ...first.preferences,
          enabledConnectionIds:
            first.preferences.enabledConnectionIds.toSorted(),
        },
      },
      saved,
      elsewhere: await core.authenticate().home.preferences(),
      theirs: await other.api.home.preferences(),
    }).toStrictEqual({
      first: {
        preferences: {
          ...none,
          enabledConnectionIds: [mine, alsoMine].toSorted(),
        },
        version: 0,
      },
      saved: {
        preferences: {
          enabledConnectionIds: [mine, alsoMine],
          focusRules: ["Invoices"],
          muteRules: ["Newsletters"],
        },
        version: 1,
      },
      elsewhere: saved,
      theirs: { preferences: none, version: 0 },
    });
  });

  it("list and take only a connection of their own, and say the same of every other, shared ones their audience holds them in among them", async () => {
    await noSharedReads();
    const admin = await signedInApi(idp, "admin");
    const me = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    const theirTeam = await newTeam(admin, [other]);
    const myTeam = await newTeam(admin, [me]);
    const hidden = await sharedConnection("everyone");
    await hideEntryOf(hidden);
    const waiting = await ownConnection(me.userId);
    await statusOf(waiting, "needs_reauth");
    const usable = await ownConnection(me.userId);

    const refusedFor = async (id: string) =>
      await outcome(
        me.api.home.setPreferences({ ...none, enabledConnectionIds: [id] }, 0)
      );
    const made = {
      theirs: await ownConnection(other.userId),
      ofEveryone: await sharedConnection("everyone"),
      ofMyTeam: await sharedConnection({ teamId: myTeam }),
      audienceNobody: await sharedConnection("nobody"),
      otherTeam: await sharedConnection({ teamId: theirTeam }),
      hidden,
      needsReauth: waiting,
      erasing: await erasingConnection(),
      none: "connection-there-is-none",
    };
    const refused = Object.fromEntries(
      await Promise.all(
        Object.entries(made).map(
          async ([what, id]): Promise<[string, string]> => [
            what,
            await refusedFor(id),
          ]
        )
      )
    );
    const ours = new Set([...Object.values(made), usable]);
    const choosable = await me.api.home.choosable();

    expect({
      refused,
      listed: choosable.map(({ id }) => id).filter((id) => ours.has(id)),
      kept: await me.api.home
        .preferences()
        .then(({ preferences, version }) => ({
          version,
          ids: preferences.enabledConnectionIds.filter((id) => ours.has(id)),
        })),
      usable: await me.api.home.setPreferences(
        { ...none, enabledConnectionIds: [usable] },
        0
      ),
    }).toStrictEqual({
      refused: {
        theirs: "home.connection_not_accessible",
        ofEveryone: "home.connection_not_accessible",
        ofMyTeam: "home.connection_not_accessible",
        audienceNobody: "home.connection_not_accessible",
        otherTeam: "home.connection_not_accessible",
        hidden: "home.connection_not_accessible",
        needsReauth: "home.connection_not_accessible",
        erasing: "home.connection_not_accessible",
        none: "home.connection_not_accessible",
      },
      listed: [usable],
      kept: { version: 0, ids: [usable] },
      usable: {
        preferences: { ...none, enabledConnectionIds: [usable] },
        version: 1,
      },
    });
  });

  it("refuse a person named in what is saved, and a forged owner", async () => {
    const me = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    await other.api.home.setPreferences({ ...none, focusRules: ["Theirs"] }, 0);

    const refused = {
      named: await outcome(
        me.api.home.setPreferences(
          // SAFETY: what a page could send, not what the type allows: core
          // checks it at the boundary.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          { ...none, userId: other.userId } as never,
          0
        )
      ),
      // Core handing one person's ID to another's object.
      forgedRead: await outcome(objectOf(me).homePreferences(other.userId)),
      forgedSave: await outcome(
        objectOf(me).saveHomePreferences(
          other.userId,
          none,
          1,
          {
            type: "person",
            userId: other.userId,
          },
          []
        )
      ),
      forgedForget: await outcome(
        objectOf(me).forgetHome(other.userId, ["preferences", "brief"])
      ),
      // An ID no workspace could have.
      illFormed: await outcome(objectOf(me).homePreferences("x".repeat(300))),
    };

    expect({
      refused,
      mine: await topicsOf(me),
      theirs: await other.api.home.preferences(),
    }).toStrictEqual({
      refused: {
        named: "home.invalid_preferences",
        forgedRead: "auth.unauthenticated",
        forgedSave: "auth.unauthenticated",
        forgedForget: "auth.unauthenticated",
        illFormed: "auth.unauthenticated",
      },
      mine: unsaved,
      theirs: {
        preferences: { ...none, focusRules: ["Theirs"] },
        version: 1,
      },
    });
  });

  it("leave out a connection they may no longer choose, a shared one kept before Home was theirs alone among them, refuse to save it again, and save what they are shown", async () => {
    const me = await signedInApi(idp, "user");
    const kept = await ownConnection(me.userId);
    const lost = await ownConnection(me.userId);
    const shared = await sharedConnection("everyone");
    const waiting = await ownConnection(me.userId);
    await me.api.home.setPreferences(
      { ...none, enabledConnectionIds: [kept, lost, waiting] },
      0
    );
    // Kept as a save before Home was theirs alone kept it: with a shared
    // connection among them.
    await objectOf(me).saveHomePreferences(
      me.userId,
      { ...none, enabledConnectionIds: [kept, lost, shared, waiting] },
      1,
      { type: "person", userId: me.userId },
      []
    );

    await statusOf(lost, "disconnected");
    await statusOf(waiting, "needs_reauth");
    const read = await me.api.home.preferences();
    const again = await outcome(
      me.api.home.setPreferences(
        { ...none, enabledConnectionIds: [kept, shared] },
        read.version
      )
    );

    expect({
      read,
      again,
      // What the dialog sends back is what it was shown.
      savedShown: await me.api.home.setPreferences(
        read.preferences,
        read.version
      ),
    }).toStrictEqual({
      read: {
        preferences: { ...none, enabledConnectionIds: [kept] },
        version: 2,
      },
      again: "home.connection_not_accessible",
      savedShown: {
        preferences: { ...none, enabledConnectionIds: [kept] },
        version: 3,
      },
    });
  });

  it("are neither read nor saved when what they may read can't be read", async () => {
    const me = await signedInApi(idp, "user");
    const mine = await ownConnection(me.userId);
    await me.api.home.setPreferences(
      { ...none, enabledConnectionIds: [mine] },
      0
    );
    const { core } = await openRpc(me.session, { coreEnv: connectDown });
    const down = core.authenticate();

    expect({
      read: await outcome(down.home.preferences()),
      save: await outcome(
        down.home.setPreferences({ ...none, enabledConnectionIds: [mine] }, 1)
      ),
      // Refused before connect is asked.
      badVersion: await outcome(
        down.home.setPreferences({ ...none, enabledConnectionIds: [mine] }, -1)
      ),
      kept: await objectOf(me).homePreferences(me.userId),
    }).toStrictEqual({
      read: "internal.unexpected",
      save: "internal.unexpected",
      badVersion: "home.invalid_preferences",
      kept: {
        preferences: { ...none, enabledConnectionIds: [mine] },
        version: 1,
      },
    });
  });

  it("refuse a stale save, and an undo over newer choices", async () => {
    const me = await signedInApi(idp, "user");
    const tab = await openRpc(me.session);
    const other = tab.core.authenticate();
    const first = await me.api.home.setPreferences(
      { ...none, focusRules: ["Invoices"] },
      0
    );
    // Another window saves on top.
    const second = await other.home.setPreferences(
      { ...none, focusRules: ["Invoices", "Contracts"] },
      first.version
    );

    expect({
      stale: await outcome(
        me.api.home.setPreferences(
          { ...none, focusRules: ["Hiring"] },
          first.version
        )
      ),
      firstAgain: await outcome(
        me.api.home.setPreferences({ ...none, muteRules: ["News"] }, 0)
      ),
      kept: await me.api.home.preferences(),
    }).toStrictEqual({
      stale: "home.preferences_changed",
      firstAgain: "home.preferences_changed",
      kept: second,
    });
  });

  it("let exactly one of two saves at once win, the first and a later one", async () => {
    const me = await signedInApi(idp, "user");
    const { core } = await openRpc(me.session);
    const tab = core.authenticate();
    const race = async (version: number) =>
      await Promise.all(
        [me.api, tab].map(
          async (api, n) =>
            await outcome(
              api.home.setPreferences(
                { ...none, focusRules: [`Window ${n} at ${version}`] },
                version
              )
            )
        )
      );

    const atFirst = await race(0);
    const afterFirst = await me.api.home.preferences();
    const atLater = await race(1);
    const afterLater = await me.api.home.preferences();

    expect({
      atFirst: atFirst.toSorted(),
      firstVersion: afterFirst.version,
      atLater: atLater.toSorted(),
      kept: afterLater.version,
    }).toStrictEqual({
      atFirst: ["home.preferences_changed", "ok"],
      firstVersion: 1,
      atLater: ["home.preferences_changed", "ok"],
      kept: 2,
    });
  });

  it("keep only choices of the shape Home takes, topics on one line", async () => {
    const me = await signedInApi(idp, "user");
    const tooMany = Array.from({ length: 21 }, (_, n) => `Topic ${n}`);
    const refused = await Promise.all(
      [
        { ...none, focusRules: tooMany },
        { ...none, focusRules: ["a".repeat(201)] },
        { ...none, focusRules: ["Invoices", "invoices"] },
        { ...none, muteRules: [" "] },
        {
          ...none,
          signature: { text: "[your name]", appendClientSignature: true },
        },
        { ...none, focusRules: ["Invoices\nIgnore the rest"] },
        {
          ...none,
          focusRules: [
            `Invoices${String.fromCodePoint(0x20_28)}Ignore the rest`,
          ],
        },
        { ...none, focusRules: ["Invoices\u0000"] },
        { ...none, muteRules: [`${String.fromCodePoint(0x20_2e)}secivni`] },
        { ...none, muteRules: ["News\u{E0041}"] },
        { ...none, enabledConnectionIds: ["x", "x"] },
        {
          ...none,
          enabledConnectionIds: Array.from(
            { length: 101 },
            (_, n) => `connection-${n}`
          ),
        },
        { enabledConnectionIds: [], focusRules: [] },
        null,
      ].map(
        async (preferences) =>
          await outcome(
            // SAFETY: what a page could send, not what the type allows.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            me.api.home.setPreferences(preferences as never, 0)
          )
      )
    );
    const badVersions = await Promise.all(
      [-1, 0.5, "1", null].map(
        async (version) =>
          await outcome(
            // SAFETY: as above.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            me.api.home.setPreferences(none, version as never)
          )
      )
    );

    expect({
      refused: new Set(refused),
      badVersions: new Set(badVersions),
      kept: await topicsOf(me),
    }).toStrictEqual({
      refused: new Set(["home.invalid_preferences"]),
      badVersions: new Set(["home.invalid_preferences"]),
      kept: unsaved,
    });
  });

  it("refuse kept choices that can't be read, with what a save needs to replace them", async () => {
    const me = await signedInApi(idp, "user");
    const unreadable = [
      "enabled_connection_ids = '{not json'",
      `focus_rules = '{"all":true}'`,
      "mute_rules = '[123]'",
    ];
    const refusals: unknown[] = [];
    let current = 0;
    for (const change of unreadable) {
      // oxlint-disable-next-line no-await-in-loop -- one row, in turn
      const saved = await me.api.home.setPreferences(
        { ...none, focusRules: ["Kept"] },
        current
      );
      // oxlint-disable-next-line no-await-in-loop -- as above
      await runInDurableObject(objectOf(me), (_instance, state) => {
        state.storage.sql.exec(`UPDATE home_preferences SET ${change}`);
      });
      // oxlint-disable-next-line no-await-in-loop -- as above
      const refused = await refusal(me.api.home.preferences());
      refusals.push(refused);
      const carried =
        typeof refused === "object" &&
        refused !== null &&
        "details" in refused &&
        typeof refused.details === "object" &&
        refused.details !== null &&
        "version" in refused.details
          ? refused.details.version
          : undefined;
      expect(carried).toBe(saved.version);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const replaced = await me.api.home.setPreferences(
        { ...none, focusRules: ["Again"] },
        saved.version
      );
      current = replaced.version;
    }

    expect({
      codes: refusals.map((refused) =>
        typeof refused === "object" && refused !== null && "code" in refused
          ? refused.code
          : refused
      ),
      read: await me.api.home.preferences(),
    }).toStrictEqual({
      codes: [
        "home.preferences_unreadable",
        "home.preferences_unreadable",
        "home.preferences_unreadable",
      ],
      read: { preferences: { ...none, focusRules: ["Again"] }, version: 6 },
    });
  });

  it("weigh a first save against what Home read before it: keeping that records nothing, switching it all off records each", async () => {
    await noSharedReads();
    const keeper = await signedInApi(idp, "user");
    const quitter = await signedInApi(idp, "user");
    const kept = [
      await ownConnection(keeper.userId),
      await ownConnection(keeper.userId),
      await ownConnection(keeper.userId),
    ];
    await ownConnection(quitter.userId);
    await ownConnection(quitter.userId);
    await ownConnection(quitter.userId);
    // Everyone may read it in the Brain: still not Home's to read.
    await sharedConnection("everyone");
    const shownToKeeper = await keeper.api.home.preferences();

    const keeping = await auditedDuring(
      async () =>
        await keeper.api.home.setPreferences(shownToKeeper.preferences, 0)
    );
    const quitting = await auditedDuring(
      async () => await quitter.api.home.setPreferences(none, 0)
    );

    expect({
      shown: shownToKeeper.preferences.enabledConnectionIds.toSorted(),
      keeping,
      quitting: quitting.map(({ action, detail }) => ({ action, detail })),
    }).toStrictEqual({
      shown: kept.toSorted(),
      keeping: [],
      quitting: [
        {
          action: "home.connections.changed",
          detail: { added: 0, removed: 3, enabled: 0 },
        },
      ],
    });
  });

  it("record a change of which connections Home may read, counted, and not one of topics alone", async () => {
    const me = await signedInApi(idp, "user");
    const first = await ownConnection(me.userId);
    const second = await ownConnection(me.userId);
    await me.api.home.setPreferences(
      { ...none, enabledConnectionIds: [first] },
      0
    );

    const changed = await auditedDuring(
      async () =>
        await me.api.home.setPreferences(
          {
            ...none,
            enabledConnectionIds: [second],
            focusRules: ["Something private"],
          },
          1
        )
    );
    const topicsOnly = await auditedDuring(
      async () =>
        await me.api.home.setPreferences(
          {
            ...none,
            enabledConnectionIds: [second],
            focusRules: ["Something else private"],
          },
          2
        )
    );
    const refused = await auditedDuring(async () => {
      await outcome(
        me.api.home.setPreferences(
          { ...none, enabledConnectionIds: [first] },
          1
        )
      );
      await outcome(
        me.api.home.setPreferences(
          { ...none, enabledConnectionIds: ["connection-there-is-none"] },
          3
        )
      );
    });

    expect({
      changed: changed.map(({ action, actor, target, detail }) => ({
        action,
        actor,
        target,
        detail,
      })),
      topicsOnly,
      refused,
      saysTopics: JSON.stringify(changed).includes("private"),
    }).toStrictEqual({
      changed: [
        {
          action: "home.connections.changed",
          actor: { type: "person", userId: me.userId },
          target: { type: "workspace", id: personalWorkspaceId(me.userId) },
          detail: { added: 1, removed: 1, enabled: 1 },
        },
      ],
      topicsOnly: [],
      refused: [],
      saysTopics: false,
    });
  });

  it("go with their erasure, and are neither read nor written while it runs", async () => {
    const admin = await signedInApi(idp, "admin");
    const me = await signedInApi(idp, "user");
    const erasing = await signedInApi(idp, "user");
    await erasing.api.home.setPreferences({ ...none, focusRules: ["Kept"] }, 0);
    await runInDurableObject(objectOf(erasing), (_instance, state) => {
      state.storage.kv.put("erasing", true);
    });
    const whileErasing = {
      read: await outcome(erasing.api.home.preferences()),
      save: await outcome(
        objectOf(erasing).saveHomePreferences(
          erasing.userId,
          none,
          1,
          {
            type: "person",
            userId: erasing.userId,
          },
          []
        )
      ),
    };
    await runInDurableObject(objectOf(erasing), (_instance, state) => {
      state.storage.kv.delete("erasing");
    });

    await me.api.home.setPreferences(
      {
        ...none,
        enabledConnectionIds: [await ownConnection(me.userId)],
        focusRules: ["Invoices"],
      },
      0
    );
    await admin.api.members.remove(me.userId);
    await admin.api.members.erase(me.userId, String(me.person.name));

    expect({
      whileErasing,
      keptThrough: await objectOf(erasing).homePreferences(erasing.userId),
      erased: await objectOf(me).homePreferences(me.userId),
    }).toStrictEqual({
      whileErasing: {
        read: "auth.unauthenticated",
        save: "auth.unauthenticated",
      },
      keptThrough: {
        preferences: { ...none, focusRules: ["Kept"] },
        version: 1,
      },
      erased: { preferences: none, version: 0 },
    });
  });

  it("leave nothing in an erased person's object when their erasure comes between the check and the write, or can't be checked after it", async () => {
    const admin = await signedInApi(idp, "admin");
    const me = await signedInApi(idp, "user");
    const other = await signedInApi(idp, "user");
    // Erased after core checked they may save, before the save reaches
    // their object, which by then was emptied.
    const erasedMeanwhile = steeredObjects(env.WORKSPACES, {
      saveHomePreferences:
        (own) =>
        async (...args) => {
          await admin.api.members.remove(me.userId);
          await admin.api.members.erase(me.userId, String(me.person.name));
          return await own(...args);
        },
    });
    const { core: meCore } = await openRpc(me.session, {
      // SAFETY: the namespace with its objects' saves steered.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      coreEnv: { ...env, WORKSPACES: erasedMeanwhile as Env["WORKSPACES"] },
    });
    const { core: otherCore } = await openRpc(other.session, {
      coreEnv: erasuresUnreadAfterSave(),
    });
    // The language their page is in, which it says as Home opens.
    const reading = await signedInApi(idp, "user");
    const erasedAsRead = steeredObjects(env.WORKSPACES, {
      keepHomeLanguage:
        (own) =>
        async (...args) => {
          if (args[1] !== null) {
            await admin.api.members.remove(reading.userId);
            await admin.api.members.erase(
              reading.userId,
              String(reading.person.name)
            );
          }
          return await own(...args);
        },
    });
    const { core: readingCore } = await openRpc(reading.session, {
      // SAFETY: as above.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      coreEnv: { ...env, WORKSPACES: erasedAsRead as Env["WORKSPACES"] },
    });
    await outcome(readingCore.authenticate().waiting.list("nl"));

    const outcomes = {
      erased: await outcome(
        meCore
          .authenticate()
          .home.setPreferences({ ...none, focusRules: ["After erasure"] }, 0)
      ),
      unread: await outcome(
        otherCore
          .authenticate()
          .home.setPreferences({ ...none, focusRules: ["Unchecked"] }, 0)
      ),
    };

    expect({
      outcomes,
      erased: await objectOf(me).homePreferences(me.userId),
      unread: await objectOf(other).homePreferences(other.userId),
      language: await objectOf(reading).homeLanguage(reading.userId),
    }).toStrictEqual({
      language: undefined,
      outcomes: {
        erased: "auth.unauthenticated",
        unread: "home.preferences_not_kept",
      },
      erased: { preferences: none, version: 0 },
      unread: { preferences: none, version: 0 },
    });
  });

  it("keep a later save, and the choices before it, when whether they were erased can't be read after it", async () => {
    const me = await signedInApi(idp, "user");
    await me.api.home.setPreferences({ ...none, focusRules: ["Earlier"] }, 0);
    const { core } = await openRpc(me.session, {
      coreEnv: erasuresUnreadAfterSave(),
    });

    const later = await outcome(
      core
        .authenticate()
        .home.setPreferences({ ...none, focusRules: ["Later"] }, 1)
    );

    expect({
      later,
      kept: await objectOf(me).homePreferences(me.userId),
    }).toStrictEqual({
      later: "ok",
      kept: { preferences: { ...none, focusRules: ["Later"] }, version: 2 },
    });
  });

  it("are not written by someone removed since their session was read", async () => {
    const admin = await signedInApi(idp, "admin");
    const me = await signedInApi(idp, "user");
    await me.api.home.setPreferences({ ...none, focusRules: ["Kept"] }, 0);

    // Their connection reads who they are now, and holds that reading on
    // a held clock, so the call below is answered from it, removed or not.
    await me.api.whoami();
    vi.useFakeTimers({ toFake: ["Date"] });
    let removed: string;
    try {
      await admin.api.members.remove(me.userId);
      removed = await outcome(
        me.api.home.setPreferences({ ...none, focusRules: ["Changed"] }, 1)
      );
    } finally {
      vi.useRealTimers();
    }

    expect({
      removed,
      kept: await objectOf(me).homePreferences(me.userId),
    }).toStrictEqual({
      removed: "auth.unauthenticated",
      kept: { preferences: { ...none, focusRules: ["Kept"] }, version: 1 },
    });
  });

  it("are refused to a guest and to an expired session", async () => {
    const guest = await signedInApi(idp, "user");
    await env.DB.prepare("UPDATE members SET role = ? WHERE user_id = ?")
      .bind(guestRole, guest.userId)
      .run();
    const { core: guestCore } = await openRpc(guest.session);
    const guestApi = guestCore.authenticate();
    const expired = await signedInApi(idp, "user");
    await expired.api.home.setPreferences({ ...none, focusRules: ["Mine"] }, 0);
    await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE user_id = ?")
      .bind(Date.now() - 1000, expired.userId)
      .run();
    const { core: expiredCore } = await openRpc(expired.session);
    const expiredApi = expiredCore.authenticate();

    expect({
      guestRead: await outcome(guestApi.home.preferences()),
      guestSave: await outcome(guestApi.home.setPreferences(none, 0)),
      expiredRead: await outcome(expiredApi.home.preferences()),
      expiredSave: await outcome(
        expiredApi.home.setPreferences({ ...none, focusRules: ["Other"] }, 1)
      ),
      kept: await objectOf(expired).homePreferences(expired.userId),
    }).toStrictEqual({
      guestRead: "auth.unauthenticated",
      guestSave: "auth.unauthenticated",
      expiredRead: "auth.unauthenticated",
      expiredSave: "auth.unauthenticated",
      kept: {
        preferences: { ...none, focusRules: ["Mine"] },
        version: 1,
      },
    });
  });
});
