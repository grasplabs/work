import { auditActorSchema, auditEventSchema } from "@grasp-os/shared/audit";
import { auditExportPath } from "@grasp-os/shared/audit-log";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import { z } from "zod";

import { appendAuditEvent } from "../src/audit-outbox.ts";
import { builtins, fingerprintOf, thisRelease } from "../src/builtins-start.ts";
import endedStaysOff from "../src/db/core/migrations/0316_staff_access_ended_off.sql";
import { grantPermission, listPermissions } from "../src/permissions.ts";
import { retryErasures } from "../src/person-erasure.ts";
import { approvalContract } from "../src/release-contracts.ts";
import { startDueScheduleTriggers } from "../src/workflows/schedule-triggers.ts";
import { mockIdp } from "./idp.ts";
import {
  definitionOf,
  endedRun,
  greetingTasks,
  jsonWorkflowAppsOf,
  publishedWorkflow,
} from "./json-workflow-apps.ts";
import { signInConfig } from "./sign-in-config.ts";
import {
  auditedDuring,
  keepStaffOut,
  onlyAdmins,
  openRpc,
  outcome,
  routed,
  signedIn,
  signedInApi,
  staffPerson,
  unique,
  whoami,
  withSignIn,
} from "./sign-in.ts";

// Grasp's staff on a client's deployment (Nick, 2 December 2026: "staff
// access is staff access"): while the organization lets them in, a staff
// member signed in through Grasp's Workspace is an admin there, each
// thing they do on record as staff; the organization's own admins, and
// they alone, keep them out with one switch (core's staff-access.ts). The
// ways it can fail, tried here:
//
// - Staff erasing a person, which only the company's own admins do.
// - Staff otherwise reaching less than an admin, over `/rpc`, a route of
//   core's own or a write that checks who acts as it lands.
// - Staff acting without a trace, or as someone else.
// - A deployment that never set the switch keeping staff out.
// - Staff flipping the switch themselves.
// - Staff staying in once it is off, or once the deployment names another
//   staff Workspace or none.
// - Staff taking the company's last admin of its own, after which nobody
//   could keep them out.
// - What staff did, or an agent did for them, missing from the audit
//   log's "Only Grasp staff".

const idp = mockIdp();

/** Whether `rows` of an action and its actor's type hold `action` by `type`. */
const has = (rows: string[][], action: string, type: string): boolean =>
  rows.some(([one, by]) => one === action && by === type);

/** An export's records, as far as this file reads them. */
const exportSchema = z.object({
  filter: z.record(z.string(), z.unknown()),
  records: z.array(z.object({ eventJson: z.string() })),
});

/** Staff, on a connection of their own. */
const staffOn = async () => {
  const session = await signedIn(idp, "grasp-staff", staffPerson());
  const { core } = await openRpc(session);
  return { session, api: core.authenticate() };
};

const { signedIn: signedInPerson } = jsonWorkflowAppsOf(idp);

/** A builder's workflow that finishes, shared with `userId` as its user. */
const sharedWorkflow = async (userId: string) => {
  const builder = await signedInPerson("builder");
  await builder.api.apps.create({ name: "Reports" });
  const { id } = await publishedWorkflow(builder, greetingTasks());
  await builder.api.workflowResources.members.add(id, {
    type: "person",
    id: userId,
    role: "user",
  });
  return { builder, workflow: id };
};

/** A start of version 1, under a key of its own, as a session starts one. */
const startOf = () => ({ expected: 1, args: { who: "Ada" }, key: unique() });

describe("a Grasp staff session", () => {
  it("is an admin's, over /rpc, core's routes and the writes that check who acts, each on record as staff", async () => {
    const { session, api } = await staffOn();
    const who = await api.whoami();
    // Never shared with them: they reach it as an admin.
    const builder = await signedInPerson("builder");
    await builder.api.apps.create({ name: "Reports" });
    const { id: workflow } = await publishedWorkflow(builder, greetingTasks());
    const audit = await routed(`${auditExportPath}?format=csv`, {
      headers: { cookie: session },
    });
    await audit.body?.cancel();
    let runId = "";
    const events = await auditedDuring(async () => {
      await api.apps.create({ name: "Staff's" });
      ({ runId } = await api.workflowResources.start(workflow, startOf()));
    });
    const { status } = await endedRun(builder, workflow, runId);

    expect({
      who: { staff: who.staff, role: who.role },
      reads: {
        members: await outcome(api.members.list()),
        chats: await outcome(api.chats.list()),
        brain: await outcome(api.brain.read()),
        auditLog: await outcome(api.audit.search()),
        waiting: await outcome(api.waiting.list()),
        onboarding: await outcome(api.onboarding.view()),
      },
      audit: audit.status,
      run: status,
      created: events
        .filter(({ action }) => action === "app.created")
        .map(({ actor }) => actor),
    }).toStrictEqual({
      who: { staff: true, role: "admin" },
      reads: {
        members: "ok",
        chats: "ok",
        brain: "ok",
        auditLog: "ok",
        waiting: "ok",
        onboarding: "ok",
      },
      audit: 200,
      run: "completed",
      created: [{ type: "staff", userId: who.userId }],
    });
  });
});

describe("the organization's switch", () => {
  it("lets staff in on a deployment that never set it, only its own admins turn it off, on record, and off signs staff out at once", async () => {
    const { api: admin } = await signedInApi(idp, "admin");
    const { session, api: staff } = await staffOn();
    const before = await admin.orgSettings.staffAccess();
    const byStaff = await outcome(
      staff.orgSettings.updateStaffAccess({ on: false })
    );
    const events = await auditedDuring(async () => {
      await keepStaffOut(admin);
    });
    const { core } = await openRpc(session);
    const after = await outcome(core.authenticate().whoami());

    expect({
      before,
      byStaff,
      changed: events.map(({ action, actor }) => [action, actor.type]),
      after,
    }).toStrictEqual({
      before: { offered: true, on: true },
      byStaff: "role.forbidden",
      changed: [["org_settings.staff_access.updated", "person"]],
      after: "auth.unauthenticated",
    });
  });
});

describe("an organization that ended the staff window before the switch", () => {
  it("keeps staff out once migrated, while one that never ended it keeps them in", async () => {
    const { api: admin } = await signedInApi(idp, "admin");
    const gate = await env.DB.prepare(
      "SELECT staff_ended_at AS ended FROM onboarding_gate WHERE id = 'gate'"
    ).first<{ ended: number | null }>();
    onTestFinished(async () => {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM org_settings WHERE kind = 'staff_access'"),
        gate === null
          ? env.DB.prepare("DELETE FROM onboarding_gate WHERE id = 'gate'")
          : env.DB.prepare(
              "UPDATE onboarding_gate SET staff_ended_at = ? WHERE id = 'gate'"
            ).bind(gate.ended),
      ]);
    });
    const migratedWith = async (endedAt: number | null) => {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM org_settings WHERE kind = 'staff_access'"),
        env.DB.prepare(
          `INSERT INTO onboarding_gate (id, threshold, staff_ended_at)
           VALUES ('gate', 1, ?1)
           ON CONFLICT (id) DO UPDATE SET staff_ended_at = ?1`
        ).bind(endedAt),
      ]);
      await env.DB.prepare(endedStaysOff).run();
      const { on } = await admin.orgSettings.staffAccess();
      return on;
    };

    expect({
      neverEnded: await migratedWith(null),
      ended: await migratedWith(Date.now()),
    }).toStrictEqual({ neverEnded: true, ended: false });
  });
});

describe("Grasp's staff as admins", () => {
  it("never take the company's last admin of its own: they remove admins until one is left, which stays", async () => {
    const [first, second] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "admin"),
    ]);
    await onlyAdmins(first.userId, second.userId);
    const { api: staff } = await staffOn();

    const removed = {
      first: await outcome(staff.members.remove(first.userId)),
      last: await outcome(staff.members.remove(second.userId)),
    };
    const { role: stays } = await whoami(second.session);

    expect({ ...removed, stays }).toStrictEqual({
      first: "ok",
      last: "member.last_admin",
      stays: "admin",
    });
  });

  it("demoting the company's last two admins at once leave it one: the second is told it needs an admin", async () => {
    const [first, second, one, other] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "admin"),
      staffOn(),
      staffOn(),
    ]);
    await onlyAdmins(first.userId, second.userId);
    const outcomes = await Promise.all([
      outcome(one.api.members.setRole(first.userId, "user")),
      outcome(other.api.members.setRole(second.userId, "user")),
    ]);
    const roles = await Promise.all([
      whoami(first.session),
      whoami(second.session),
    ]);
    expect({
      outcomes: outcomes.toSorted(),
      admins: roles.filter(({ role }) => role === "admin").length,
    }).toStrictEqual({ outcomes: ["member.last_admin", "ok"], admins: 1 });
  });

  it("are out at their next request once the deployment names another staff Workspace, or none", async () => {
    const session = await signedIn(idp, "grasp-staff", staffPerson());
    // The deployment's sign-in as the request finds it: no global changed.
    const outWith = async (staff?: unknown): Promise<string> =>
      await outcome(whoami(session, withSignIn({ staff })));

    expect({
      another: await outWith({
        ...signInConfig.staff,
        hostedDomain: "elsewhere.test",
      }),
      none: await outWith(),
    }).toStrictEqual({
      another: "auth.unauthenticated",
      none: "auth.unauthenticated",
    });
  });

  it("are named to answer no decision, nor shared with, since they answer and own nothing of the company's: someone of its own is", async () => {
    const admin = await signedInPerson("admin");
    const builder = await signedInPerson("builder");
    const { userId: staff } = await staffOn().then(
      async ({ api }) => await api.whoami()
    );
    await builtins(env).ensureInstalled(await fingerprintOf(thisRelease));
    const workflow = await publishedWorkflow(builder, () =>
      definitionOf(
        [
          {
            id: "check",
            type: "decide",
            decision: "check",
            recipients: ["role:admin"],
            prompt: "Go on?",
            input: {},
          },
        ],
        {
          status: { $expr: '"done"' },
          bindings: { decisions: { check: { contract: approvalContract } } },
        }
      )
    );
    const deciding = async (person: string) =>
      await outcome(
        admin.api.bindingApprovals.approve(
          { type: "workflow", id: workflow.id },
          {
            alias: "check",
            target: { kind: "decision", deciders: [`person:${person}`] },
            reviewed: { version: 1 },
          }
        )
      );
    const sharing = async (person: string) =>
      await outcome(
        builder.api.workflowResources.members.add(workflow.id, {
          type: "person",
          id: person,
          role: "user",
        })
      );

    expect({
      decider: {
        staff: await deciding(staff),
        member: await deciding(admin.userId),
      },
      shared: {
        staff: await sharing(staff),
        member: await sharing(admin.userId),
      },
    }).toStrictEqual({
      decider: { staff: "binding.invalid", member: "ok" },
      shared: { staff: "workflow.resource_invalid", member: "ok" },
    });
  });

  it("never answer for an App nor are whom one is made for, while someone of the company's own is", async () => {
    const admin = await signedInPerson("admin");
    const { id: app } = await admin.api.apps.create({ name: "Answered" });
    const { userId: staff } = await staffOn().then(
      async ({ api }) => await api.whoami()
    );
    const member = await signedInPerson("admin");
    const named = async (person: string) => ({
      responsible: await outcome(
        admin.api.apps.update(app, { responsible: person })
      ),
      audience: await outcome(
        admin.api.apps.update(app, {
          audience: { type: "person", id: person },
        })
      ),
    });

    expect({
      staff: await named(staff),
      member: await named(member.userId),
    }).toStrictEqual({
      staff: {
        responsible: "app.responsible_invalid",
        audience: "app.audience_invalid",
      },
      member: { responsible: "ok", audience: "ok" },
    });
  });

  it("add triggers of every kind as an admin does, and what one starts is on record as theirs, while they may be here", async () => {
    const admin = await signedInPerson("admin");
    const { workflow } = await sharedWorkflow(admin.userId);
    const { api: staff } = await staffOn();
    const kinds = {
      schedule: {
        schedule: { cron: "* * * * *", timeZone: "UTC" },
        input: { who: "Ada" },
        missedOccurrences: "coalesce",
      },
      email: { input: { fields: { who: "/subject" } } },
      webhook: { source: "source-none", type: "order.created" },
      connector: {
        connection: { connectionId: crypto.randomUUID() },
        event: "m365.mail.received",
        input: { fields: { who: "/payload/subject" } },
      },
    };
    const adding = async (api: typeof staff) =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(kinds).map(
            async ([kind, config]): Promise<[string, string]> => [
              kind,
              await outcome(
                api.workflowResources.triggers.create({
                  kind,
                  workflowId: workflow,
                  config,
                })
              ),
            ]
          )
        )
      );
    const byStaff = await adding(staff);
    const byAdmin = await adding(admin.api);
    // Staff's schedule, allowed to start the workflow, at its time.
    const triggers = await admin.api.workflowResources.triggers.list(workflow);
    const schedule = triggers.find(
      (trigger) => trigger.kind === "schedule" && trigger.owner !== admin.userId
    );
    const adminIdentity = await admin.api.whoami();
    const [asked] = await listPermissions(
      env,
      adminIdentity,
      { type: "trigger", triggerId: schedule?.id ?? "" },
      undefined,
      "requested"
    );
    await grantPermission(env, adminIdentity, asked?.id ?? "", {
      version: null,
    });
    await env.DB.prepare(
      "UPDATE trigger_schedules SET next_at = ? WHERE trigger_id = ?"
    )
      .bind(Date.now() - 60_000, schedule?.id ?? "")
      .run();
    const started = await auditedDuring(async () => {
      await startDueScheduleTriggers(env);
    });

    expect({
      byStaff,
      sameAsAdmin: JSON.stringify(byStaff) === JSON.stringify(byAdmin),
      startedAs: started
        .filter(({ action }) => action === "workflow.start.admitted")
        .map(({ actor }) => actor.type),
    }).toStrictEqual({
      byStaff: {
        schedule: "ok",
        email: "ok",
        // As for an admin: no event source or connection here.
        webhook: "workflow.resource_invalid",
        connector: "workflow.resource_invalid",
      },
      sameAsAdmin: true,
      startedAs: ["staff"],
    });
  });

  it("see a removed person and let an erased address in again as an admin does, but never erase anyone", async () => {
    const { api: admin } = await signedInApi(idp, "admin");
    const { api: removedOne, userId } = await signedInApi(idp, "user");
    const { name } = await removedOne.whoami();
    await admin.members.remove(userId);
    const { api: staff } = await staffOn();
    const events = await auditedDuring(async () => {
      await expect(outcome(staff.members.erase(userId, name))).resolves.toBe(
        "role.forbidden"
      );
    });
    const { removed, erasure } = await staff.members.erasure(userId);

    expect({
      removed,
      erasure,
      recorded: events.filter(({ actor }) => actor.type === "staff"),
      released: await outcome(staff.members.releaseAddress("gone@acme.test")),
    }).toStrictEqual({
      removed: true,
      erasure: null,
      recorded: [],
      released: "ok",
    });
  });

  it("stay named as staff once an erasure they asked for, when they still could, is done", async () => {
    const { api: admin } = await signedInApi(idp, "admin");
    const { userId } = await signedInApi(idp, "user");
    await admin.members.remove(userId);
    const { api: staff } = await staffOn();
    const { userId: staffId } = await staff.whoami();
    await env.DB.prepare(
      "INSERT INTO person_erasures (user_id, name, email_key_version, requested_by, requested_at) VALUES (?, 'Gone', 1, ?, ?)"
    )
      .bind(userId, staffId, Date.now())
      .run();
    const events = await auditedDuring(async () => {
      await retryErasures(env);
    });
    expect(
      events
        .filter(({ action }) => action === "member.erased")
        .map(({ actor }) => actor)
    ).toStrictEqual([{ type: "staff", userId: staffId }]);
  });

  it('are found by the audit log\'s "Only Grasp staff", with what an agent did for them', async () => {
    const { api: admin, session: adminSession } = await signedInApi(
      idp,
      "admin"
    );
    const { api: staff } = await staffOn();
    const { userId } = await staff.whoami();
    const { id: app } = await staff.apps.create({ name: "Staff's own" });
    // What the chat's agent did for them in a turn of theirs.
    await appendAuditEvent(env, {
      actor: { type: "agent", agentId: "agent-chat", onBehalfOf: userId },
      action: "agent.call",
      target: { type: "app", id: app },
    });
    // What a teammate of theirs did.
    const teammateId = `tm_${crypto.randomUUID()}`;
    await appendAuditEvent(env, {
      actor: auditActorSchema.parse({
        type: "teammate",
        teammateId,
        ownerId: userId,
        generation: 1,
      }),
      action: "teammate.draft.written",
      target: { type: "teammate", id: teammateId },
    });
    const { records } = await admin.audit.search({ actorType: "staff" });
    const found = records.flatMap(({ event }) =>
      event === null ? [] : [[event.action, event.actor.type]]
    );
    // The export to the company's own tools carries the same rows, each
    // staff member's own as staff, never as a person of the company's.
    const exportResponse = await routed(
      `${auditExportPath}?format=json&actorType=staff`,
      { headers: { cookie: adminSession } }
    );
    const { filter, records: exported } = exportSchema.parse(
      JSON.parse(await exportResponse.text())
    );
    const inExport = exported.map(({ eventJson }) => {
      const { action, actor } = auditEventSchema.parse(JSON.parse(eventJson));
      return [action, actor.type];
    });

    expect({
      found: {
        own: has(found, "app.created", "staff"),
        agent: has(found, "agent.call", "agent"),
        teammate: has(found, "teammate.draft.written", "teammate"),
      },
      exported: {
        own: has(inExport, "app.created", "staff"),
        agent: has(inExport, "agent.call", "agent"),
        teammate: has(inExport, "teammate.draft.written", "teammate"),
        asPerson: inExport.filter(([, type]) => type === "person"),
      },
      filter,
    }).toStrictEqual({
      // As it was asked, not as the log runs it.
      filter: { actorType: "staff" },
      found: { own: true, agent: true, teammate: true },
      exported: { own: true, agent: true, teammate: true, asPerson: [] },
    });
  });
});
