import {
  AppError,
  defineApp,
  defineSchema,
  defineTable,
  v,
} from "@grasp-os/runtime/app";
import {
  inspectApp,
  manifestText,
  registerApp,
  runFunction,
} from "@grasp-os/runtime/host";
import { serverModule } from "@grasp-os/runtime/server";
import {
  releaseFormatVersion,
  releaseManifestSchema,
} from "@grasp-os/shared/app-releases";
import { sha256Hex } from "@grasp-os/shared/encoding";
import type { FunctionResult } from "@grasp-os/shared/functions";
import {
  appIdSchema,
  chatIdSchema,
  workspaceIdSchema,
} from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { canonicalText } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { appNotificationsPerHour } from "@grasp-os/shared/notifications";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { invocationFor } from "../src/app-functions.ts";
import {
  appPeopleNotifications,
  dispatchAppNotifyIntent,
} from "../src/app-notifications.ts";
import type { Release } from "../src/app-releases.ts";
import { setConnectionAudience } from "../src/connection-audiences.ts";
import { openStore } from "../src/data-stores.ts";
import type { OpenStore } from "../src/data-stores.ts";
import { hostFunctionCall } from "../src/function-host.ts";
import type { HostedApp, Invocation } from "../src/function-host.ts";
import {
  listNotifications,
  waitingNotifications,
} from "../src/notifications.ts";
import { StoreHost } from "../src/store-host.ts";
import { storeOutboxConsumers } from "../src/store-outbox-consumers.ts";
import { admittedCallOf } from "./admitted-call.ts";
import { storeOfNewApp } from "./app-stores.ts";
import { racingDb, standInLive } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { grantSharedMail } from "./mail-connection.ts";
import { applied } from "./store-schemas.ts";
import { connectionOwnerOutage, goneFromConnect } from "./test-env.ts";

// Apps telling people (app-notifications.ts): an action's
// `ctx.notifyPeople` and a mutation's, staged with its commit, through the real function host,
// a real business store and its outbox, into the person's notifications
// as their inbox lists them. App code runs as the SDK's runner runs it.

const schema = defineSchema({
  orders: defineTable({ title: v.string() }).access({
    read: "appMembers",
    write: "appMembers",
  }),
});

const { mutation, action } = serverModule(schema);

const receiptSchema = v.object({ delivered: v.number().integer() });

/** Tells `to` now. */
const tell = action({
  args: { to: v.string(), title: v.string() },
  returns: receiptSchema,
  handler: async (ctx, args) =>
    await ctx.notifyPeople(args.to, {
      title: args.title,
      body: "Order 42 waits for your approval.",
    }),
});

/** Records an order, and tells `to` once it commits. */
const place = mutation({
  args: { to: v.string(), fail: v.boolean().default(false) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.insert("orders", { title: "Order" });
    await ctx.notifyPeople(args.to, {
      title: "An order was placed",
    });
    if (args.fail) {
      throw new AppError("orders.refused", "The order was refused.");
    }
    return null;
  },
});

const ordersApp = registerApp({
  config: defineApp({}),
  schema,
  modules: { orders: { tell, place } },
  migrations: [],
});

const { manifest } = inspectApp(ordersApp);

const hosted: HostedApp = {
  manifest,
  run: async (path, args, channel) =>
    await runFunction(ordersApp, path, args, channel),
};

const kinds = {
  "orders.tell": "action",
  "orders.place": "mutation",
} as const;

/** A member of the organization in `role`. */
const person = async (role: Role): Promise<Identity> => {
  const userId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)"
    ).bind(userId, "Person", `${userId}@acme.test`, Date.now(), Date.now()),
    env.DB.prepare(
      "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES (?, 'organization', ?, ?, ?)"
    ).bind(crypto.randomUUID(), userId, role, Date.now()),
  ]);
  return {
    userId,
    email: `${userId}@acme.test`,
    name: "Person",
    role,
    teams: [],
    staff: false,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
};

/** A team of the organization with `members` in it. */
const teamOf = async (members: readonly Identity[]): Promise<string> => {
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, 'Sales', 'organization', ?)"
    ).bind(id, Date.now()),
    ...members.map((member) =>
      env.DB.prepare(
        "INSERT INTO team_members (id, team_id, user_id, created_at) VALUES (?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), id, member.userId, Date.now())
    ),
  ]);
  return id;
};

const zeros = "0".repeat(64);

interface Fixture {
  /** Builds the App. */
  readonly ada: Identity;
  /** Uses the App. */
  readonly bob: Identity;
  /** A member of the organization the App isn't shared with. */
  readonly carol: Identity;
  readonly app: AppId;
  readonly store: OpenStore;
  readonly release: Release;
}

/** Ada's published App, version 1 sealed, with its store, shared with Bob. */
const fixture = async (): Promise<Fixture> => {
  const ada = await person("builder");
  const bob = await person("user");
  const carol = await person("user");
  const app = appIdSchema.parse(crypto.randomUUID());
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?, 'Orders', '', ?, ?)"
    ).bind(app, ada.userId, Date.now()),
    env.DB.prepare(
      "INSERT INTO app_versions (app_id, version, tree, definition, definition_hash, files, author_id, created_at) VALUES (?, 1, 'tree', '{}', 'hash', 0, ?, ?)"
    ).bind(app, ada.userId, Date.now()),
    env.DB.prepare(
      "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'person', ?, 'user', ?, ?)"
    ).bind(app, bob.userId, ada.userId, Date.now()),
  ]);
  // Live at version 1, as publishing leaves it.
  await standInLive(app);
  const sealed = releaseManifestSchema.parse({
    formatVersion: releaseFormatVersion,
    resourceId: app,
    resourceVersion: 1,
    sourceTreeHash: zeros,
    definitionHash: zeros,
    schemaHash: zeros,
    contractHash: zeros,
    sdkVersion: "1.0.0",
    uiVersion: "1.0.0",
    compilerVersion: "1.0.0",
    dataStoreBindings: [],
    artifacts: [{ path: "server.js", sha256: zeros, bytes: 0 }],
    verificationReportHash: zeros,
    migrationEvidence: [],
    pages: [],
  });
  const text = canonicalText(sealed);
  const hash = await sha256Hex(text);
  await env.DB.prepare(
    "INSERT INTO sdk_release_manifests (app_id, version, manifest_hash, manifest, sealed_at, revoked_at) VALUES (?, 1, ?, ?, ?, NULL)"
  )
    .bind(app, hash, text, Date.now())
    .run();
  const storeId = await storeOfNewApp(env, ada);
  const store = await openStore(env, storeId);
  await store.applySchema(applied(manifestText(manifest.schema)));
  return {
    ada,
    bob,
    carol,
    app,
    store,
    release: {
      manifest: sealed,
      manifestHash: hash,
      app: manifest,
      fingerprints: {},
      modules: {},
      sdk: {},
      packages: [],
      testPackages: [],
      packageGraph: null,
      readPackages: async () =>
        await Promise.reject(new Error("The stand-in imports no packages")),
      store: {
        alias: "orders",
        storeId,
        schemaVersion: 1,
        schemaHash: zeros,
        functionManifestHash: zeros,
      },
      workflows: [],
    },
  };
};

/** Calls `path` through `invocation`, as a page would. */
const callWith = async (
  invocation: Invocation,
  path: keyof typeof kinds,
  args: Json,
  key?: string
): Promise<FunctionResult> =>
  await hostFunctionCall(
    hosted,
    invocation,
    { path, kind: kinds[path] },
    args,
    key === undefined ? {} : { idempotencyKey: key }
  );

/** Calls `path` as `by`, a member, through the App's invocation. */
const call = async (
  fx: Fixture,
  by: Identity,
  path: keyof typeof kinds,
  args: Json,
  options: { key?: string; runEnv?: Env } = {}
): Promise<FunctionResult> =>
  await callWith(
    invocationFor(options.runEnv ?? env, fx.release, {
      by,
      kind: kinds[path],
      origin: "page",
      admitted: await admittedCallOf(options.runEnv ?? env, by, fx.release),
      requestId: crypto.randomUUID(),
      deadline: Date.now() + 30_000,
    }),
    path,
    args,
    options.key
  );

/** What a call answered, or the code it failed with. */
const answerOf = (result: FunctionResult): unknown =>
  result.ok ? result.value : result.error.code;

/** What `by`'s notifications list says the App told them. */
const toldTo = async (by: Identity) => {
  const page = await listNotifications(env, by);
  return page.notifications.flatMap((notification) =>
    notification.type === "app_message"
      ? [
          {
            app: notification.app,
            appName: notification.appName,
            title: notification.title,
            body: notification.body,
            read: notification.read,
          },
        ]
      : []
  );
};

const messageFeeds = async (recipient: Identity, runEnv: Env = env) => {
  const both = await Promise.all([
    listNotifications(runEnv, recipient),
    waitingNotifications(runEnv, recipient),
  ]);
  return both.map(({ notifications, unread }) => ({
    titles: notifications.map((item) =>
      item.type === "app_message" ? item.title : item.type
    ),
    unread,
  }));
};

/** Hands the store's outbox over, as its alarm does. */
const drain = async (fx: Fixture): Promise<void> => {
  await runDurableObjectAlarm(env.DATA_STORES.getByName(fx.store.id));
};

/** The audit events of `name` on App `app`, oldest first: actor and detail. */
const auditedOf = async (name: string, app: AppId) => {
  const logged = await allEvents();
  return logged
    .filter((event) => event.action === name && event.target?.id === app)
    .map(({ actor, detail }) => ({ actor, detail }));
};

/** The details alone of `name`'s audit events on App `app`. */
const detailsOf = async (name: string, app: AppId) => {
  const audited = await auditedOf(name, app);
  return audited.map(({ detail }) => detail);
};

/** How many `name` audit events App `app` has. */
const countOf = async (name: string, app: AppId): Promise<number> => {
  const details = await detailsOf(name, app);
  return details.length;
};

/** The titles of what the App told `by`, latest first. */
const titlesTo = async (by: Identity): Promise<string[]> => {
  const told = await toldTo(by);
  return told.map(({ title }) => title);
};

/** The store's outbox entries as settled: whether they are, and as what. */
const settledOf = async (store: OpenStore) =>
  await runInDurableObject(
    env.DATA_STORES.getByName(store.id),
    (_instance, state) =>
      state.storage.sql
        .exec<{ settled_at: number | null; undeliverable: string | null }>(
          "SELECT settled_at, undeliverable FROM sdk_change_outbox ORDER BY rowid"
        )
        .toArray()
        .map(({ settled_at, undeliverable }) => ({
          settled: settled_at !== null,
          undeliverable,
        }))
  );

/** People in the organization, `count` of them, in one team shared with the App. */
const sharedTeam = async (fx: Fixture, count: number): Promise<string> => {
  const people = await Promise.all(
    Array.from({ length: count }, async () => await person("user"))
  );
  const team = await teamOf(people);
  await env.DB.prepare(
    "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'team', ?, 'user', ?, ?)"
  )
    .bind(fx.app, team, fx.ada.userId, Date.now())
    .run();
  return team;
};

/** What the App sent this hour already, to others: `count` notifications. */
const sentEarlier = async (fx: Fixture, count: number): Promise<void> => {
  const now = Date.now();
  await env.DB.batch(
    Array.from({ length: count }, () =>
      env.DB.prepare(
        "INSERT INTO notifications (id, person_id, type, app_id, title, created_at, updated_at) VALUES (?, ?, 'app_message', ?, 'Earlier', ?, ?)"
      ).bind(crypto.randomUUID(), crypto.randomUUID(), fx.app, now, now)
    )
  );
};

/** An outbox entry of a commit of Bob's telling `to`, as the store hands it over. */
const entryOf = (
  fx: Fixture,
  to: string,
  agent: Parameters<typeof appPeopleNotifications>[2] = null
) => ({
  id: crypto.randomUUID(),
  intent: {
    kind: "app.notify" as const,
    data: appPeopleNotifications(
      env,
      {
        subject: { type: "app", appId: fx.app },
        onBehalfOf: fx.bob.userId,
        mode: "interactive",
        appVersion: 1,
      },
      agent
    ).intent(to, { title: "Dispatched" }),
  },
  attempts: 0,
  signal: new AbortController().signal,
});

describe("an action's ctx.notifyPeople", () => {
  it("reaches a member's notifications, opening the App, and audits the send without its words", async () => {
    const fx = await fixture();
    const sent = await call(fx, fx.bob, "orders.tell", {
      to: fx.bob.userId,
      title: "Approve order 42",
    });
    expect({
      answer: answerOf(sent),
      bob: await toldTo(fx.bob),
      audited: await auditedOf("app.notification.sent", fx.app),
    }).toStrictEqual({
      answer: { delivered: 1 },
      bob: [
        {
          app: fx.app,
          appName: "Orders",
          title: "Approve order 42",
          body: "Order 42 waits for your approval.",
          read: false,
        },
      ],
      audited: [
        {
          actor: { type: "app", appId: fx.app, part: "server" },
          detail: {
            appVersion: 1,
            principal: fx.bob.userId,
            via: "action",
            told: 1,
            skipped: 0,
          },
        },
      ],
    });
  });

  it("withholds stored messages and unread counts in both feeds after the App's connection audience narrows", async () => {
    const fx = await fixture();
    const admin = await person("admin");
    const shared = await grantSharedMail(fx.app);
    const recipients = await teamOf([fx.ada, admin, fx.bob]);
    const tellTeam = async () =>
      answerOf(
        await call(fx, fx.bob, "orders.tell", {
          to: recipients,
          title: "Approve order 42",
        })
      );
    const sent = await tellTeam();
    const before = await messageFeeds(admin);
    const team = { kind: "team", teamId: await teamOf([fx.bob]) };
    await setConnectionAudience(
      env,
      admin,
      shared.id,
      team,
      { kind: "everyone" },
      team
    );
    const shown = { titles: ["Approve order 42"], unread: 1 };
    const hidden = { titles: [], unread: 0 };
    expect({
      sent,
      before,
      admin: await messageFeeds(admin),
      owner: await messageFeeds(fx.ada),
      sentAfter: await tellTeam(),
    }).toStrictEqual({
      sent: { delivered: 3 },
      before: [shown, shown],
      admin: [hidden, hidden],
      owner: [hidden, hidden],
      sentAfter: { delivered: 1 },
    });
  });

  it("keeps other notices and their unread count in both feeds while Connect cannot verify App sources", async () => {
    const fx = await fixture();
    await grantSharedMail(fx.app);
    await call(fx, fx.bob, "orders.tell", {
      to: fx.bob.userId,
      title: "Approve order 42",
    });
    await env.DB.prepare(
      "INSERT INTO notifications (id, person_id, type, connection_id, event_type, created_at, updated_at) VALUES (?, ?, 'events_dropped', ?, 'new_mail', 1, 1)"
    )
      .bind(crypto.randomUUID(), fx.bob.userId, crypto.randomUUID())
      .run();
    const down = connectionOwnerOutage();
    const other = { titles: ["events_dropped"], unread: 1 };
    await expect(messageFeeds(fx.bob, down)).resolves.toStrictEqual([
      other,
      other,
    ]);
    await expect(messageFeeds(fx.bob)).resolves.toStrictEqual([
      { titles: ["Approve order 42", "events_dropped"], unread: 2 },
      { titles: ["events_dropped", "Approve order 42"], unread: 2 },
    ]);
  });

  it("fails the send when Connect cannot verify the recipient's sources, allowing a later retry", async () => {
    const fx = await fixture();
    await grantSharedMail(fx.app);
    const key = crypto.randomUUID();
    const args = { to: fx.ada.userId, title: "Approve order 42" };
    // Admit the caller at the start of the action and again at the send.
    const failed = await call(fx, fx.bob, "orders.tell", args, {
      key,
      runEnv: connectionOwnerOutage(2),
    });
    expect({
      answer: answerOf(failed),
      told: await titlesTo(fx.ada),
      sent: await countOf("app.notification.sent", fx.app),
    }).toStrictEqual({ answer: "internal.unexpected", told: [], sent: 0 });

    const retried = await call(fx, fx.bob, "orders.tell", args, { key });
    expect({
      answer: answerOf(retried),
      told: await titlesTo(fx.ada),
      sent: await countOf("app.notification.sent", fx.app),
    }).toStrictEqual({
      answer: { delivered: 1 },
      told: ["Approve order 42"],
      sent: 1,
    });
  });

  it("skips whoever can't open the App, never refusing the send", async () => {
    const fx = await fixture();
    const sales = await teamOf([fx.bob, fx.carol]);
    const toStranger = await call(fx, fx.bob, "orders.tell", {
      to: crypto.randomUUID(),
      title: "Hello",
    });
    const toCarol = await call(fx, fx.bob, "orders.tell", {
      to: fx.carol.userId,
      title: "Hello",
    });
    const toTeam = await call(fx, fx.bob, "orders.tell", {
      to: sales,
      title: "To the team",
    });
    expect({
      stranger: answerOf(toStranger),
      carol: answerOf(toCarol),
      team: answerOf(toTeam),
      carolTold: await toldTo(fx.carol),
      bobTold: await titlesTo(fx.bob),
    }).toStrictEqual({
      stranger: { delivered: 0 },
      carol: { delivered: 0 },
      team: { delivered: 1 },
      carolTold: [],
      bobTold: ["To the team"],
    });
  });

  it("tells nobody twice, and logs the send once, for a call made again under the same key after the log took the first", async () => {
    const fx = await fixture();
    const key = crypto.randomUUID();
    const args = { to: fx.bob.userId, title: "Once" };
    const first = await call(fx, fx.ada, "orders.tell", args, { key });
    // The audit outbox drained into the log between the two.
    await allEvents();
    const again = await call(fx, fx.ada, "orders.tell", args, { key });
    const logged = await allEvents();
    expect({
      first: answerOf(first),
      again: answerOf(again),
      told: await titlesTo(fx.bob),
      sent: await countOf("app.notification.sent", fx.app),
      gaps: logged.filter((event) => event.action === "audit.gap").length,
    }).toStrictEqual({
      first: { delivered: 1 },
      again: { delivered: 1 },
      told: ["Once"],
      sent: 1,
      gaps: 0,
    });
  });

  it("tells nobody, and says it reached nobody rather than the limit, when everyone it names leaves as it is sent", async () => {
    const fx = await fixture();
    const db = racingDb(async () => {
      await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
        .bind(fx.bob.userId)
        .run();
    }, /insert into "notifications"/iu);
    const sent = await call(
      fx,
      fx.ada,
      "orders.tell",
      { to: fx.bob.userId, title: "Gone" },
      { runEnv: { ...env, DB: db } }
    );
    expect({
      answer: answerOf(sent),
      refused: await countOf("app.notification.refused", fx.app),
      sent: await detailsOf("app.notification.sent", fx.app),
    }).toStrictEqual({
      answer: { delivered: 0 },
      refused: 0,
      sent: [
        {
          appVersion: 1,
          principal: fx.ada.userId,
          via: "action",
          told: 0,
          skipped: 1,
        },
      ],
    });
  });

  it("refuses a title past its limit, telling nobody", async () => {
    const fx = await fixture();
    const sent = await call(fx, fx.bob, "orders.tell", {
      to: fx.bob.userId,
      title: "x".repeat(121),
    });
    expect({
      answer: answerOf(sent),
      told: await toldTo(fx.bob),
    }).toStrictEqual({ answer: "permission.invalid_args", told: [] });
  });

  it("holds the App's hourly limit, refusing a send past it whole and auditing it", async () => {
    const fx = await fixture();
    const sales = await teamOf([fx.ada, fx.bob]);
    // One short of its limit.
    await sentEarlier(fx, appNotificationsPerHour - 1);
    const toTeam = await call(fx, fx.bob, "orders.tell", {
      to: sales,
      title: "Two would pass it",
    });
    const toBob = await call(fx, fx.bob, "orders.tell", {
      to: fx.bob.userId,
      title: "One fits",
    });
    const past = await call(fx, fx.bob, "orders.tell", {
      to: fx.bob.userId,
      title: "Past it",
    });
    expect({
      team: answerOf(toTeam),
      bob: answerOf(toBob),
      past: answerOf(past),
      told: await titlesTo(fx.bob),
      refused: await detailsOf("app.notification.refused", fx.app),
    }).toStrictEqual({
      team: "permission.limit_reached",
      bob: { delivered: 1 },
      past: "permission.limit_reached",
      told: ["One fits"],
      refused: [
        {
          appVersion: 1,
          principal: fx.bob.userId,
          via: "action",
          reason: "permission.limit_reached",
          named: 2,
        },
        {
          appVersion: 1,
          principal: fx.bob.userId,
          via: "action",
          reason: "permission.limit_reached",
          named: 1,
        },
      ],
    });
  });

  it("lets only one of two sends at once past the limit, the other refused whole", async () => {
    const fx = await fixture();
    const sales = await teamOf([fx.ada, fx.bob]);
    // Room for the team's two, until another send lands first.
    await sentEarlier(fx, appNotificationsPerHour - 2);
    const db = racingDb(async () => {
      await call(fx, fx.bob, "orders.tell", {
        to: fx.ada.userId,
        title: "Got there first",
      });
    }, /insert into "notifications"/iu);
    const raced = await call(
      fx,
      fx.bob,
      "orders.tell",
      { to: sales, title: "Two at once" },
      { runEnv: { ...env, DB: db } }
    );
    expect({
      answer: answerOf(raced),
      ada: await titlesTo(fx.ada),
      bob: await titlesTo(fx.bob),
      sent: await countOf("app.notification.sent", fx.app),
      refused: await countOf("app.notification.refused", fx.app),
    }).toStrictEqual({
      answer: "permission.limit_reached",
      ada: ["Got there first"],
      bob: [],
      sent: 1,
      refused: 1,
    });
  });

  it("tells at most 50 people a send, the rest of a team skipped", async () => {
    const fx = await fixture();
    const team = await sharedTeam(fx, 51);
    const sent = await call(fx, fx.bob, "orders.tell", {
      to: team,
      title: "To everyone",
    });
    expect({
      answer: answerOf(sent),
      audited: await detailsOf("app.notification.sent", fx.app),
    }).toStrictEqual({
      answer: { delivered: 50 },
      audited: [
        {
          appVersion: 1,
          principal: fx.bob.userId,
          via: "action",
          told: 50,
          skipped: 1,
        },
      ],
    });
  });
});

describe("a mutation's ctx.notifyPeople", () => {
  it("tells a member once the commit lands and its outbox hands it over, audited", async () => {
    const fx = await fixture();
    const placed = await call(fx, fx.bob, "orders.place", {
      to: fx.ada.userId,
    });
    const before = await toldTo(fx.ada);
    await drain(fx);
    expect({
      answer: answerOf(placed),
      before,
      after: await toldTo(fx.ada),
      audited: await detailsOf("app.notification.sent", fx.app),
    }).toStrictEqual({
      answer: null,
      before: [],
      after: [
        {
          app: fx.app,
          appName: "Orders",
          title: "An order was placed",
          body: null,
          read: false,
        },
      ],
      audited: [
        {
          appVersion: 1,
          principal: fx.bob.userId,
          via: "mutation",
          told: 1,
          skipped: 0,
        },
      ],
    });
  });

  it.each([
    ["caller", 0],
    ["recipient", 1],
  ] as const)(
    "retries after Connect cannot verify the %s's sources",
    async (_, allowed) => {
      const fx = await fixture();
      await grantSharedMail(fx.app);
      await call(fx, fx.bob, "orders.place", { to: fx.ada.userId });
      const dispatch = async (runEnv: Env, now: Date) => {
        await runInDurableObject(
          env.DATA_STORES.getByName(fx.store.id),
          async (_instance, state) => {
            await new StoreHost(state, env).drainOutbox(
              storeOutboxConsumers(runEnv),
              { now }
            );
          }
        );
      };
      await dispatch(connectionOwnerOutage(allowed), new Date());
      expect({
        queued: await settledOf(fx.store),
        notified: await titlesTo(fx.ada),
        refused: await countOf("app.notification.refused", fx.app),
      }).toStrictEqual({
        queued: [{ settled: false, undeliverable: null }],
        notified: [],
        refused: 0,
      });
      await dispatch(env, new Date(Date.now() + 60_000));
      expect({
        outbox: await settledOf(fx.store),
        notified: await titlesTo(fx.ada),
        sent: await countOf("app.notification.sent", fx.app),
      }).toStrictEqual({
        outbox: [{ settled: true, undeliverable: null }],
        notified: ["An order was placed"],
        sent: 1,
      });
    }
  );

  it("settles a refusal once Connect confirms the App's source is gone", async () => {
    const fx = await fixture();
    const shared = await grantSharedMail(fx.app);
    await call(fx, fx.bob, "orders.place", { to: fx.ada.userId });
    await goneFromConnect(shared.id);
    await drain(fx);
    expect({
      outbox: await settledOf(fx.store),
      refused: await countOf("app.notification.refused", fx.app),
    }).toStrictEqual({
      outbox: [{ settled: true, undeliverable: "app.unreadable" }],
      refused: 1,
    });
  });

  it("tells for a guest the App is shared with, from a commit as from an action", async () => {
    const fx = await fixture();
    const outsider = await person("user");
    // A guest (GRA-2235): an App's user from outside the company, whose
    // identity only the routes open to guests make (guest-access.ts).
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE members SET role = 'guest' WHERE user_id = ?"
      ).bind(outsider.userId),
      env.DB.prepare(
        "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'person', ?, 'user', ?, ?)"
      ).bind(fx.app, outsider.userId, fx.ada.userId, Date.now()),
    ]);
    const guest: Identity = { ...outsider, role: "user", guest: true };

    const told = await call(fx, guest, "orders.tell", {
      to: fx.ada.userId,
      title: "From a guest's action",
    });
    const placed = await call(fx, guest, "orders.place", { to: fx.ada.userId });
    await drain(fx);
    const titles = await titlesTo(fx.ada);

    expect({
      told: answerOf(told),
      placed: answerOf(placed),
      titles: titles.toSorted(),
    }).toStrictEqual({
      told: { delivered: 1 },
      placed: null,
      titles: ["An order was placed", "From a guest's action"],
    });
  });

  it("tells nobody for a mutation that fails", async () => {
    const fx = await fixture();
    const placed = await call(fx, fx.bob, "orders.place", {
      to: fx.ada.userId,
      fail: true,
    });
    await drain(fx);
    expect({
      answer: answerOf(placed),
      told: await toldTo(fx.ada),
    }).toStrictEqual({ answer: "orders.refused", told: [] });
  });

  it("decides whom it tells as it is sent: someone unshared or removed since the commit is skipped", async () => {
    const fx = await fixture();
    const sales = await teamOf([fx.bob, fx.carol]);
    await env.DB.prepare(
      "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'person', ?, 'user', ?, ?)"
    )
      .bind(fx.app, fx.carol.userId, fx.ada.userId, Date.now())
      .run();
    const placed = await call(fx, fx.ada, "orders.place", { to: sales });
    await env.DB.batch([
      // Bob unshared, Carol out of the organization, after the commit.
      env.DB.prepare(
        "DELETE FROM app_members WHERE app_id = ? AND member_id = ?"
      ).bind(fx.app, fx.bob.userId),
      env.DB.prepare("DELETE FROM members WHERE user_id = ?").bind(
        fx.carol.userId
      ),
    ]);
    await drain(fx);
    expect({
      answer: answerOf(placed),
      bob: await toldTo(fx.bob),
      outbox: await settledOf(fx.store),
      audited: await detailsOf("app.notification.sent", fx.app),
    }).toStrictEqual({
      answer: null,
      bob: [],
      outbox: [{ settled: true, undeliverable: null }],
      audited: [
        {
          appVersion: 1,
          principal: fx.ada.userId,
          via: "mutation",
          told: 0,
          skipped: 2,
        },
      ],
    });
  });

  it("tells nobody once the person it acts for is out of the organization, audited", async () => {
    const fx = await fixture();
    const placed = await call(fx, fx.bob, "orders.place", {
      to: fx.ada.userId,
    });
    await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
      .bind(fx.bob.userId)
      .run();
    await drain(fx);
    expect({
      answer: answerOf(placed),
      ada: await toldTo(fx.ada),
      outbox: await settledOf(fx.store),
      refused: await detailsOf("app.notification.refused", fx.app),
    }).toStrictEqual({
      answer: null,
      ada: [],
      outbox: [{ settled: true, undeliverable: "app.not_found" }],
      refused: [
        {
          appVersion: 1,
          principal: fx.bob.userId,
          via: "mutation",
          reason: "app.not_found",
        },
      ],
    });
  });

  it("tells nobody once its release is revoked", async () => {
    const fx = await fixture();
    const placed = await call(fx, fx.bob, "orders.place", {
      to: fx.ada.userId,
    });
    await env.DB.prepare(
      "UPDATE sdk_release_manifests SET revoked_at = ? WHERE app_id = ?"
    )
      .bind(Date.now(), fx.app)
      .run();
    await drain(fx);
    expect({
      answer: answerOf(placed),
      ada: await toldTo(fx.ada),
      outbox: await settledOf(fx.store),
    }).toStrictEqual({
      answer: null,
      ada: [],
      outbox: [{ settled: true, undeliverable: "version.revoked" }],
    });
  });

  it("tells nobody for an agent's call once the agent no longer holds its permission", async () => {
    const fx = await fixture();
    const answer = await dispatchAppNotifyIntent(
      env,
      entryOf(fx, fx.ada.userId, {
        agentId: "agent",
        workspaceId: workspaceIdSchema.parse(crypto.randomUUID()),
        chatId: chatIdSchema.parse(crypto.randomUUID()),
      })
    );
    expect({ answer, ada: await toldTo(fx.ada) }).toStrictEqual({
      answer: { undeliverable: "workflow.start_denied" },
      ada: [],
    });
  });

  it("tells once, and logs once, when the same entry is dispatched twice at once", async () => {
    const fx = await fixture();
    const entry = entryOf(fx, fx.ada.userId);
    const db = racingDb(async () => {
      await dispatchAppNotifyIntent(env, entry);
    }, /insert into "notifications"/iu);
    const answer = await dispatchAppNotifyIntent({ ...env, DB: db }, entry);
    expect({
      answer,
      ada: await titlesTo(fx.ada),
      sent: await countOf("app.notification.sent", fx.app),
    }).toStrictEqual({ answer: "delivered", ada: ["Dispatched"], sent: 1 });
  });
});
