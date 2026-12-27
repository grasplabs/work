import type { ConnectionLabel, Permission } from "@grasp-os/shared/permissions";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  triggerEventsRequest,
  triggerStartRequest,
} from "@grasp-os/shared/workflow-triggers";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { permissionsOpenTo } from "../src/permissions/open.ts";
import { grantPermission } from "../src/permissions/permissions.ts";
import { listenersOf } from "../src/workflows/connector-events.ts";
import { allEvents } from "./audit-events.ts";
import { shareTestConnection } from "./brain-audiences.ts";
import { delivered, ownOutbox } from "./connector-outbox.ts";
import { mockIdp } from "./idp.ts";
import { objectSchema } from "./json-workflow-apps.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { connectDb } from "./test-env.ts";
import { publishAs } from "./workflow-publishing.ts";

// An independent workflow's triggers over the session's `/rpc`
// (`workflowResources.triggers`), from workflows/trigger-resources.ts's threat
// model: a trigger starts runs on its own, acting for its creator, so only a
// builder of the workflow creates one; nobody but who manages it sees,
// disables or deletes it; only its owner, still a builder, enables it
// again; and it starts the workflow's live version, so another builder
// making one live is audited on it and its owner told. Each test makes
// its own people and workflows.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

const personApi = async (role: Role): Promise<Person> =>
  await signedInApi(idp, role);

/**
 * Version `version` of a workflow taking and handing back a `report`: a
 * step that never runs carries `version` as its title, so each version's
 * document differs.
 */
const definitionOf = (version: string): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: objectSchema({ report: { kind: "string" } }),
    returns: objectSchema({ report: { kind: "string" } }),
    result: { report: { $expr: "args.report" } },
    steps: [
      {
        id: "mark",
        title: `Version ${version}`,
        type: "raise",
        if: { $expr: "false" },
        error: { code: "test.never", message: "Failed." },
      },
    ],
  });

/** A workflow `builder` owns, with two published versions. */
const reporting = async (builder: Person): Promise<string> => {
  const { id } = await builder.api.workflowResources.create(
    `report-${unique()}`
  );
  await publishAs(builder, id, definitionOf("1"));
  await publishAs(builder, id, definitionOf("1.1"));
  return id;
};

const nightly = {
  schedule: { cron: "0 2 * * *", timeZone: "Europe/Amsterdam" },
  input: { report: "nightly" },
  missedOccurrences: "coalesce",
};

/** A nightly schedule trigger of `owner`'s on `workflowId`. */
const nightlyTrigger = async (owner: Person, workflowId: string) =>
  await owner.api.workflowResources.triggers.create({
    kind: "schedule",
    workflowId,
    config: nightly,
  });

/** A builder owning a workflow with a nightly trigger of theirs on it. */
const ownerWithTrigger = async () => {
  const owner = await personApi("builder");
  const workflow = await reporting(owner);
  const trigger = await nightlyTrigger(owner, workflow);
  return { owner, workflow, trigger };
};

/** The actions the log holds about trigger `id`, oldest first, with who took them. */
const loggedAbout = async (id: string) => {
  const logged = await allEvents();
  return logged
    .filter(({ target }) => target?.type === "trigger" && target.id === id)
    .map(({ action, actor }) => ({
      action,
      actor: actor.type === "person" ? actor.userId : actor.type,
    }));
};

/** What `person` is told of workflows changed under their triggers. */
const changedFor = async (person: Person) => {
  const { notifications } = await person.api.notifications.list();
  return notifications.flatMap((notification) =>
    notification.type === "trigger_workflow_changed"
      ? [{ trigger: notification.trigger, workflow: notification.workflow }]
      : []
  );
};

/** A Microsoft 365 connection core labels by `account`, its account. */
const namedAs = (account: string): ConnectionLabel => ({
  kind: "named",
  provider: "microsoft",
  account,
});

/** The trigger holding a permission, if a trigger does. */
const triggerOf = ({ subject }: Pick<Permission, "subject">): string =>
  subject.type === "trigger" ? subject.triggerId : "";

ownOutbox();

describe("an independent workflow's triggers over /rpc", () => {
  it("are created by a builder of the workflow, acting for them, shown with their configuration, and audited", async () => {
    const { owner, workflow, trigger } = await ownerWithTrigger();

    const listed = await owner.api.workflowResources.triggers.list(workflow);

    expect({
      trigger: { ...trigger, createdAt: "", nextAt: "" },
      nextAtIsAhead: Date.parse(trigger.nextAt ?? "") > Date.now(),
      listed,
      logged: await loggedAbout(trigger.id),
    }).toStrictEqual({
      trigger: {
        id: trigger.id,
        kind: "schedule",
        owner: owner.userId,
        workflowId: workflow,
        principal: owner.userId,
        enabled: true,
        createdAt: "",
        config: nightly,
        nextAt: "",
        address: null,
        source: null,
        stopped: false,
        // It asks an admin for its start as it is created.
        start: "requested",
        // It hears no connection.
        events: null,
        eventAction: null,
        eventDescription: null,
        eventChanged: false,
      },
      nextAtIsAhead: true,
      listed: [trigger],
      logged: [{ action: "trigger.created", actor: owner.userId }],
    });
  });

  it("can't be created by anyone who doesn't build the workflow", async () => {
    const owner = await personApi("builder");
    const workflow = await reporting(owner);
    const [member, outsider, user] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
      personApi("user"),
    ]);
    await owner.api.workflowResources.members.add(workflow, {
      type: "person",
      id: member.userId,
      role: "user",
    });
    await owner.api.workflowResources.members.add(workflow, {
      type: "person",
      id: user.userId,
      role: "user",
    });

    const refused = await Promise.all(
      [member, outsider, user].map(
        async (person) => await outcome(nightlyTrigger(person, workflow))
      )
    );

    expect({
      refused,
      listed: await owner.api.workflowResources.triggers.list(workflow),
    }).toStrictEqual({
      refused: [
        "role.forbidden",
        "workflow.resource_unavailable",
        "role.forbidden",
      ],
      listed: [],
    });
  });

  it("are hidden from, and can't be disabled or deleted by, anyone who doesn't manage them", async () => {
    const { owner, workflow, trigger } = await ownerWithTrigger();
    const [member, outsider] = await Promise.all([
      personApi("user"),
      personApi("builder"),
    ]);
    await owner.api.workflowResources.members.add(workflow, {
      type: "person",
      id: member.userId,
      role: "user",
    });

    const tries = await Promise.all(
      [member, outsider].map(async ({ api }) => ({
        listed: await api.workflowResources.triggers.list(workflow),
        disable: await outcome(
          api.workflowResources.triggers.setEnabled(trigger.id, false)
        ),
        delete: await outcome(
          api.workflowResources.triggers.delete(trigger.id)
        ),
      }))
    );

    const refused = {
      listed: [],
      disable: "workflow.trigger_unavailable",
      delete: "workflow.trigger_unavailable",
    };
    expect({
      tries,
      listed: await owner.api.workflowResources.triggers.list(workflow),
    }).toStrictEqual({ tries: [refused, refused], listed: [trigger] });
  });

  it("go with their workflow in its listing, the enabled ones, to whoever manages them, without an email trigger's address or a source's token", async () => {
    const { owner, workflow, trigger } = await ownerWithTrigger();
    const [user, admin] = await Promise.all([
      personApi("user"),
      personApi("admin"),
    ]);
    await owner.api.workflowResources.members.add(workflow, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    const disabled = await nightlyTrigger(owner, workflow);
    await owner.api.workflowResources.triggers.setEnabled(disabled.id, false);
    const mail = { fields: { report: "/subject" }, defaults: {} };
    const email = await owner.api.workflowResources.triggers.create({
      kind: "email",
      workflowId: workflow,
      config: { input: mail, name: "Reports" },
    });
    const { source } = await admin.api.workflowResources.sources.create({
      name: `Shop ${unique()}`,
    });
    await owner.api.workflowResources.triggers.create({
      kind: "webhook",
      workflowId: workflow,
      config: { source: source.id, type: "report.ready" },
    });
    // A workflow they manage whose one trigger is disabled: nothing starts it.
    const quiet = await reporting(owner);
    const off = await nightlyTrigger(owner, quiet);
    await owner.api.workflowResources.triggers.setEnabled(off.id, false);

    // What the listing must never carry: the address mail reaches the
    // email trigger at, and the token in the source's delivery URL.
    const secrets = [email.address ?? "", source.delivery?.token ?? ""];
    const listedTo = async ({ api }: Person) => {
      const listed = await api.workflowResources.list();
      const triggersOf = (id: string) =>
        listed.find((each) => each.id === id)?.triggers;
      return {
        triggers: triggersOf(workflow),
        quiet: triggersOf(quiet),
        args: [workflow, quiet].map(
          (id) => listed.find((each) => each.id === id)?.args
        ),
        leaks: secrets.filter((secret) =>
          JSON.stringify(listed).includes(secret)
        ).length,
      };
    };
    const requested = {
      nextAt: null,
      source: null,
      stopped: false,
      start: "requested",
      events: null,
    };
    const enabled = [
      {
        ...requested,
        kind: "schedule",
        config: nightly,
        nextAt: trigger.nextAt,
      },
      {
        ...requested,
        kind: "email",
        config: { input: mail, name: "Reports" },
      },
      {
        ...requested,
        kind: "webhook",
        config: { source: source.id, type: "report.ready" },
        source: { id: source.id, name: source.name, deleted: false },
      },
    ];

    const toUser = await listedTo(user);
    // What its triggers fill in, as its form has it; nothing fills in the
    // other's.
    const { args } = await owner.api.workflowResources.startForm(workflow);
    const asked = [args, null];

    expect({
      secrets: secrets.map((secret) => secret.length > 0),
      owner: await listedTo(owner),
      admin: await listedTo(admin),
      user: [toUser.triggers, ...toUser.args],
      form: args === null,
    }).toStrictEqual({
      secrets: [true, true],
      owner: { triggers: enabled, quiet: [], args: asked, leaks: 0 },
      admin: { triggers: enabled, quiet: [], args: asked, leaks: 0 },
      // The other isn't shared with them, so it isn't listed at all.
      user: [null, null, undefined],
      form: false,
    });
  });

  it("are disabled and deleted by the workflow's other builders and admins, but enabled again only by their owner", async () => {
    const { owner, workflow, trigger } = await ownerWithTrigger();
    const [coBuilder, admin] = await Promise.all([
      personApi("builder"),
      personApi("admin"),
    ]);
    await owner.api.workflowResources.members.add(workflow, {
      type: "person",
      id: coBuilder.userId,
      role: "builder",
    });
    const { triggers } = coBuilder.api.workflowResources;

    const seen = await triggers.list(workflow);
    const disabled = await triggers.setEnabled(trigger.id, false);
    const reEnable = await outcome(triggers.setEnabled(trigger.id, true));
    const enabled = await owner.api.workflowResources.triggers.setEnabled(
      trigger.id,
      true
    );
    const seenByAdmin =
      await admin.api.workflowResources.triggers.list(workflow);
    // The `start` it asked for as it was created, as the admin's pending
    // list shows it: there until the trigger is deleted.
    const asked = async () => {
      const { items } = await admin.api.waiting.list();
      return items.filter(
        (item) =>
          item.kind === "permissionRequest" &&
          item.request.subject.type === "trigger" &&
          item.request.subject.triggerId === trigger.id
      ).length;
    };
    const askedBefore = await asked();
    await admin.api.workflowResources.triggers.delete(trigger.id);

    expect({
      seen,
      disabled: disabled.enabled,
      reEnable,
      enabled: enabled.enabled,
      seenByAdmin,
      afterDelete: await owner.api.workflowResources.triggers.list(workflow),
      asked: { before: askedBefore, afterDelete: await asked() },
      deleteAgain: await outcome(
        owner.api.workflowResources.triggers.delete(trigger.id)
      ),
      logged: await loggedAbout(trigger.id),
    }).toStrictEqual({
      seen: [trigger],
      disabled: false,
      reEnable: "workflow.trigger_unavailable",
      enabled: true,
      seenByAdmin: [{ ...trigger, nextAt: enabled.nextAt }],
      afterDelete: [],
      asked: { before: 1, afterDelete: 0 },
      deleteAgain: "workflow.trigger_unavailable",
      logged: [
        { action: "trigger.created", actor: owner.userId },
        { action: "trigger.disabled", actor: coBuilder.userId },
        { action: "trigger.enabled", actor: owner.userId },
        { action: "trigger.deleted", actor: admin.userId },
      ],
    });
  });

  it("follow the live version: each publish, an earlier version's published again too, is audited on them, and their owner told when someone else made it", async () => {
    const { owner, workflow, trigger } = await ownerWithTrigger();
    const coBuilder = await personApi("builder");
    await owner.api.workflowResources.members.add(workflow, {
      type: "person",
      id: coBuilder.userId,
      role: "builder",
    });
    const subject = { kind: "workflow", id: workflow } as const;

    await publishAs(owner, workflow, definitionOf("2"));
    const toldOfOwn = await changedFor(owner);
    await publishAs(coBuilder, workflow, definitionOf("3"));
    const { revision } = await coBuilder.api.drafts.get(subject);
    const restored = await coBuilder.api.versions.restore(subject, 2, revision);
    await coBuilder.api.drafts.publish(subject, restored.revision);
    const events = await allEvents();
    const updates = events.flatMap(({ action, actor, target, detail }) =>
      action === "trigger.updated" && target?.id === trigger.id
        ? [
            {
              actor: actor.type === "person" ? actor.userId : actor.type,
              detail,
            },
          ]
        : []
    );

    expect({
      toldOfOwn,
      told: await changedFor(owner),
      coBuilderTold: await changedFor(coBuilder),
      updates,
      listed: await owner.api.workflowResources.triggers.list(workflow),
    }).toStrictEqual({
      toldOfOwn: [],
      // Once, however often it changed while unread.
      told: [{ trigger: trigger.id, workflow }],
      coBuilderTold: [],
      updates: [
        {
          actor: owner.userId,
          detail: { workflowVersion: 3, previous: 2 },
        },
        {
          actor: coBuilder.userId,
          detail: { workflowVersion: 4, previous: 3 },
        },
        {
          actor: coBuilder.userId,
          detail: { workflowVersion: 5, previous: 4 },
        },
      ],
      // Its configuration as it was.
      listed: [trigger],
    });
  });

  it("refuse a configuration their kind doesn't take, and an enabled state that isn't true or false", async () => {
    const { owner, workflow, trigger } = await ownerWithTrigger();
    const { triggers } = owner.api.workflowResources;

    const refused = {
      unknownKind: await outcome(
        triggers.create({ kind: "email", workflowId: workflow })
      ),
      noSchedule: await outcome(
        triggers.create({
          kind: "schedule",
          workflowId: workflow,
          config: { ...nightly, schedule: { cron: "never", timeZone: "UTC" } },
        })
      ),
      wrongInput: await outcome(
        triggers.create({
          kind: "schedule",
          workflowId: workflow,
          config: { ...nightly, input: { job: "nightly" } },
        })
      ),
      notABoolean: await outcome(
        // SAFETY: not a boolean, as a client could send it.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        triggers.setEnabled(trigger.id, "false" as never)
      ),
    };

    expect({ refused, listed: await triggers.list(workflow) }).toStrictEqual({
      refused: {
        unknownKind: "workflow.resource_invalid",
        noSchedule: "workflow.resource_invalid",
        wrongInput: "workflow.resource_invalid",
        notABoolean: "workflow.resource_invalid",
      },
      listed: [trigger],
    });
  });

  it("stay listed, and can be disabled and deleted, but not enabled, by an owner who no longer builds the workflow", async () => {
    const owner = await personApi("builder");
    const workflow = await reporting(owner);
    const coBuilder = await personApi("builder");
    await owner.api.workflowResources.members.add(workflow, {
      type: "person",
      id: coBuilder.userId,
      role: "builder",
    });
    const ownersTrigger = await nightlyTrigger(owner, workflow);
    const theirs = await nightlyTrigger(coBuilder, workflow);
    await owner.api.workflowResources.members.remove(workflow, {
      type: "person",
      id: coBuilder.userId,
    });
    const { triggers } = coBuilder.api.workflowResources;

    const listed = await triggers.list(workflow);
    const disabled = await triggers.setEnabled(theirs.id, false);
    const enable = await outcome(triggers.setEnabled(theirs.id, true));
    const othersDelete = await outcome(triggers.delete(ownersTrigger.id));
    await triggers.delete(theirs.id);

    expect({
      listed,
      disabled: disabled.enabled,
      enable,
      othersDelete,
      left: await owner.api.workflowResources.triggers.list(workflow),
    }).toStrictEqual({
      listed: [theirs],
      disabled: false,
      enable: "workflow.resource_unavailable",
      othersDelete: "workflow.trigger_unavailable",
      left: [ownersTrigger],
    });
  });

  it("show a connector trigger's connection, event and mapping as created", async () => {
    const owner = await personApi("builder");
    const workflow = await reporting(owner);
    const connectionId = `connection-${unique()}`;
    const now = Date.now();
    await connectDb()
      .prepare(
        "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_name, account_email, created_at, updated_at) VALUES (?, 'microsoft', 'personal', ?, 'active', 'native', 'microsoft-365', ?, ?, ?, ?)"
      )
      .bind(connectionId, owner.userId, "Mail", "mail@acme.test", now, now)
      .run();
    const config = {
      connection: { connectionId, resource: "reports@acme.test" },
      event: "m365.mail.received",
      input: { fields: { report: "/payload/subject" }, defaults: {} },
    };

    const trigger = await owner.api.workflowResources.triggers.create({
      kind: "connector",
      workflowId: workflow,
      config,
    });

    expect({
      config: trigger.config,
      nextAt: trigger.nextAt,
      listed: await owner.api.workflowResources.triggers.list(workflow),
    }).toStrictEqual({ config, nextAt: null, listed: [trigger] });
  });

  it("label a connector trigger's connection in its requests as each reader may see it, and list them while connect is down", async () => {
    const owner = await personApi("builder");
    const [coBuilder, admin, outsider] = await Promise.all([
      personApi("builder"),
      personApi("admin"),
      personApi("builder"),
    ]);
    const workflow = await reporting(owner);
    await owner.api.workflowResources.members.add(workflow, {
      type: "person",
      id: coBuilder.userId,
      role: "builder",
    });
    // The owner's own mailbox, whose account is their address, and the
    // company's shared one.
    const mailConnection = async (owned: boolean, account: string) => {
      const connectionId = `connection-${unique()}`;
      const now = Date.now();
      await connectDb()
        .prepare(
          "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_name, account_email, created_at, updated_at) VALUES (?, 'microsoft', ?, ?, 'active', 'native', 'microsoft-365', ?, ?, ?, ?)"
        )
        .bind(
          connectionId,
          owned ? "personal" : "shared",
          owned ? owner.userId : null,
          account,
          account,
          now,
          now
        )
        .run();
      return connectionId;
    };
    const ownAccount = `owner-${unique()}@acme.test`;
    const sharedAccount = `sales-${unique()}@acme.test`;
    const own = await mailConnection(true, ownAccount);
    const shared = await mailConnection(false, sharedAccount);
    await shareTestConnection(shared);
    const triggerOn = async (connectionId: string) =>
      await owner.api.workflowResources.triggers.create({
        kind: "connector",
        workflowId: workflow,
        config: {
          connection: { connectionId },
          event: "m365.mail.received",
          input: { fields: { report: "/payload/subject" }, defaults: {} },
        },
      });
    const [onOwn, onShared] = [await triggerOn(own), await triggerOn(shared)];
    const ours = (listed: Permission[]) =>
      listed
        .filter(({ subject }) =>
          [onOwn.id, onShared.id].includes(triggerOf({ subject }))
        )
        .map(({ subject, binding, connectionLabels }) => ({
          on: triggerOf({ subject }) === onOwn.id ? "own" : "shared",
          binding,
          connectionLabels,
        }))
        .toSorted(
          (one, other) =>
            one.on.localeCompare(other.on) ||
            one.binding.localeCompare(other.binding)
        );
    // Each request of these triggers `reader` sees, with core's labels.
    const seenBy = async (reader: Person) =>
      ours(await reader.api.permissions.list());
    // Each trigger's two requests, with `ownLabel` and `sharedLabel` for
    // their connections (none: unlabelled).
    const both = (ownLabel?: ConnectionLabel, sharedLabel?: ConnectionLabel) =>
      (
        [
          ["own", own, ownLabel],
          ["shared", shared, sharedLabel],
        ] as const
      ).flatMap(([on, id, label]) =>
        ["EVENTS", "START"].map((binding) => ({
          on,
          binding,
          connectionLabels: label === undefined ? undefined : { [id]: label },
        }))
      );
    // Another person's own mailbox, by its owner, who asked: never by its
    // account.
    const owners = { kind: "personal", ownerUserId: owner.userId } as const;
    const someone = { kind: "personal", ownerUserId: null } as const;
    const gone = { kind: "disconnected" } as const;

    const before = {
      owner: await seenBy(owner),
      coBuilder: await seenBy(coBuilder),
      admin: await seenBy(admin),
      outsider: await seenBy(outsider),
    };
    await connectDb()
      .prepare("UPDATE connections SET status = 'disconnected' WHERE id = ?")
      .bind(shared)
      .run();
    const disconnected = {
      owner: await seenBy(owner),
      admin: await seenBy(admin),
    };
    // The mailbox now the co-builder's own, who didn't ask: a reader other
    // than its owner reads it as someone's, never by who owns it. And the
    // shared one gone from connect: an ID connect doesn't know.
    await connectDb()
      .prepare("UPDATE connections SET owner_user_id = ? WHERE id = ?")
      .bind(coBuilder.userId, own)
      .run();
    await connectDb()
      .prepare("DELETE FROM connections WHERE id = ?")
      .bind(shared)
      .run();
    const elsewhere = {
      owner: await seenBy(owner),
      coBuilder: await seenBy(coBuilder),
      admin: await seenBy(admin),
    };
    // Connect down: the requests list, unlabelled, and are decided.
    const down: Env = new Proxy(env, {
      get: (target, key, receiver): unknown => {
        if (key === "CONNECT") {
          throw new Error("connect isn't answering");
        }
        return Reflect.get(target, key, receiver);
      },
    });
    const deciding: Identity = {
      userId: admin.userId,
      email: `${admin.userId}@acme.test`,
      name: "Admin",
      role: "admin",
      teams: [],
      staff: false,
      expiresAt: new Date(Date.UTC(2100, 0)).toISOString(),
    };
    const listedDown = await permissionsOpenTo(down, deciding);
    const unreached = ours(listedDown);
    const start = listedDown.find(
      ({ subject, binding }) =>
        triggerOf({ subject }) === onShared.id && binding === "START"
    );
    const granted = await grantPermission(down, deciding, start?.id, {
      version: null,
    });

    expect({
      before,
      disconnected,
      elsewhere,
      unreached,
      granted: granted.status,
    }).toStrictEqual({
      before: {
        owner: both(namedAs(ownAccount), namedAs(sharedAccount)),
        coBuilder: both(owners, namedAs(sharedAccount)),
        admin: both(owners, namedAs(sharedAccount)),
        outsider: [],
      },
      disconnected: {
        owner: both(namedAs(ownAccount), gone),
        admin: both(owners, gone),
      },
      elsewhere: {
        owner: both(someone, gone),
        coBuilder: both(namedAs(ownAccount), gone),
        admin: both(someone, gone),
      },
      unreached: both(),
      granted: "active",
    });
  });

  it("list their permissions in as many reads however many a builder has", async () => {
    const { owner } = await ownerWithTrigger();
    const by: Identity = {
      userId: owner.userId,
      email: `${owner.userId}@acme.test`,
      name: "Builder",
      role: "builder",
      teams: [],
      staff: false,
      expiresAt: new Date(Date.UTC(2100, 0)).toISOString(),
    };
    /** What the builder is listed, and the statements reading it took. */
    const listed = async () => {
      let statements = 0;
      const counting: Env = {
        ...env,
        DB: new Proxy(env.DB, {
          get: (db, key): unknown => {
            const value: unknown = Reflect.get(db, key, db);
            if (typeof value !== "function") {
              return value;
            }
            return (...args: unknown[]): unknown => {
              statements += key === "prepare" ? 1 : 0;
              return Reflect.apply(value, db, args);
            };
          },
        }),
      };
      const permissions = await permissionsOpenTo(counting, by);
      const triggers = new Set(permissions.map(triggerOf));
      return { triggers: triggers.size, statements };
    };

    const one = await listed();
    for (let more = 0; more < 2; more += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one workflow after another
      await nightlyTrigger(owner, await reporting(owner));
    }

    await expect(listed()).resolves.toStrictEqual({
      triggers: 3,
      statements: one.statements,
    });
  });

  it("ask an admin, as a connector trigger is created, to start and to read its event on exactly its connection, named by what they are, and once granted hear and start", async () => {
    const owner = await personApi("builder");
    const decider = await personApi("admin");
    const workflow = await reporting(owner);
    const connectionId = `connection-${unique()}`;
    const now = Date.now();
    await connectDb()
      .prepare(
        "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_name, account_email, created_at, updated_at) VALUES (?, 'microsoft', 'personal', ?, 'active', 'native', 'microsoft-365', ?, ?, ?, ?)"
      )
      .bind(connectionId, owner.userId, "Mail", "mail@acme.test", now, now)
      .run();
    const mailbox = "reports@acme.test";
    const { triggers } = owner.api.workflowResources;
    const trigger = await triggers.create({
      kind: "connector",
      workflowId: workflow,
      config: {
        connection: { connectionId, resource: mailbox },
        event: "m365.mail.received",
        input: { fields: { report: "/payload/subject" }, defaults: {} },
      },
    });
    const schedule = await nightlyTrigger(owner, workflow);
    const standing = async () => {
      const listed = await triggers.list(workflow);
      return listed.map(({ id, start, events }) => ({
        id,
        start,
        events,
      }));
    };
    // What the admin's pending list shows of these triggers' requests.
    const waitingFor = async () => {
      const { items } = await decider.api.waiting.list();
      return items.flatMap((item) =>
        item.kind === "permissionRequest" &&
        item.request.subject.type === "trigger" &&
        [trigger.id, schedule.id].includes(item.request.subject.triggerId)
          ? [item.request]
          : []
      );
    };
    const settle = async (id: string, verdict: "grant" | "reject") => {
      await decider.api.waiting.settle(
        verdict === "grant"
          ? {
              kind: "permissionRequest",
              id,
              verdict,
              reviewed: { version: null },
            }
          : { kind: "permissionRequest", id, verdict }
      );
    };
    const listening = async () => {
      const listeners = await listenersOf(env);
      return listeners.some(
        (listener) =>
          listener.connection === connectionId &&
          listener.resource === mailbox &&
          listener.owner === owner.userId
      );
    };
    const event = (id: string) => ({
      id,
      connection: connectionId,
      owner: owner.userId,
      resource: mailbox,
      action: "users.messages.list",
      type: "m365.mail.received",
      payload: { subject: "Weekly" },
    });

    const asked = await waitingFor();
    const created = {
      standing: await standing(),
      // In the feed's order, which this test doesn't decide: the
      // connector trigger's first, each start before its events.
      shown: asked
        .map(({ subject, object, actions, binding, trigger: what }) => ({
          subject,
          object,
          actions,
          binding,
          trigger: what,
        }))
        .toSorted(
          (one, other) =>
            Number(triggerOf(one) === schedule.id) -
              Number(triggerOf(other) === schedule.id) ||
            other.binding.localeCompare(one.binding)
        ),
      listening: await listening(),
    };
    // Refused its events, then asked again for them as the tab does.
    const events = asked.find(({ binding }) => binding === "EVENTS");
    await settle(events?.id ?? "", "reject");
    const refused = await standing();
    const [listed] = await triggers.list(workflow);
    const eventAction = listed?.eventAction;
    if (typeof eventAction !== "string") {
      throw new TypeError("Expected the trigger to keep its event's action");
    }
    await owner.api.permissions.request(
      triggerEventsRequest(
        trigger.id,
        { connectionId, resource: mailbox },
        eventAction
      )
    );
    for (const each of await waitingFor()) {
      if (triggerOf(each) === trigger.id) {
        // oxlint-disable-next-line no-await-in-loop -- one decision after another
        await settle(each.id, "grant");
      }
    }
    const granted = {
      standing: await standing(),
      listening: await listening(),
      delivered: await delivered(event(crypto.randomUUID())),
      started: await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM workflow_start_receipts WHERE invoker_type = 'trigger' AND invoker_id = ?"
      )
        .bind(trigger.id)
        .first<number>("count"),
    };

    const subject = { type: "trigger", triggerId: trigger.id };
    const summary = {
      kind: "connector",
      schedule: null,
      event: "m365.mail.received",
      connection: { connectionId, resource: mailbox },
      source: null,
      eventAction: "users.messages.list",
      eventDescription: "New mail arrives in a mailbox",
    };
    expect({ created, refused, granted }).toStrictEqual({
      created: {
        standing: [
          { id: trigger.id, start: "requested", events: "requested" },
          { id: schedule.id, start: "requested", events: null },
        ],
        shown: [
          { ...triggerStartRequest(trigger.id, workflow), trigger: summary },
          {
            subject,
            object: { type: "connection", connectionId, resource: mailbox },
            actions: ["users.messages.list"],
            binding: "EVENTS",
            trigger: summary,
          },
          {
            ...triggerStartRequest(schedule.id, workflow),
            trigger: {
              kind: "schedule",
              schedule: nightly.schedule,
              event: null,
              connection: null,
              source: null,
              eventAction: null,
              eventDescription: null,
            },
          },
        ],
        listening: false,
      },
      refused: [
        { id: trigger.id, start: "requested", events: "revoked" },
        { id: schedule.id, start: "requested", events: null },
      ],
      granted: {
        standing: [
          { id: trigger.id, start: "active", events: "active" },
          { id: schedule.id, start: "requested", events: null },
        ],
        listening: true,
        delivered: "done",
        started: 1,
      },
    });
  });
});
