import type { Identity } from "@grasp-os/shared/rpc";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { deleteWorkflowResource } from "../src/workflows/deletion.ts";
import {
  shareWorkflowResource,
  unshareWorkflowResource,
} from "../src/workflows/members.ts";
import { setWorkflowParams } from "../src/workflows/params.ts";
import { pauseWorkflow, resumeWorkflow } from "../src/workflows/pause.ts";
import {
  createWorkflowResource,
  setWorkflowAskable,
  setWorkflowProcess,
  setWorkflowTitle,
} from "../src/workflows/resources.ts";
import { resetWorkflowState } from "../src/workflows/state.ts";
import {
  createTriggerResource,
  deleteTriggerResource,
  setTriggerEnabled,
  updateTriggerResource,
} from "../src/workflows/trigger-resources.ts";
import { setRole } from "./apps.ts";
import { racingDb } from "./d1-faults.ts";
import { objectSchema } from "./json-workflow-apps.ts";
import { configuredLimits, withQuotas } from "./quota-limits.ts";
import { failure, person } from "./sealed-apps.ts";
import { auditedDuring, unique } from "./sign-in.ts";
import { webhookConfig } from "./source-config.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";

// Every change of a workflow and its triggers, asked by someone whose
// rights were taken away after their session was read: each write holds
// the right itself, so none lands, whatever the session still says, and it
// is refused as any call of theirs would be. A publish holds it too
// (workflow-publish.test.ts).

/** A definition with nothing to be given, and one parameter to set. */
const definition = JSON.stringify({
  $schema: workflowSchemaUrl,
  args: objectSchema({}),
  returns: objectSchema({ status: { kind: "string" } }),
  result: { status: "done" },
  params: {
    greeting: {
      label: "Greeting",
      type: { kind: "string", default: "Hello" },
      sensitive: false,
    },
  },
  bindings: {},
  steps: [idleStep],
});

const scheduleConfig = (cron: string) => ({
  schedule: { cron, timeZone: "UTC" },
  input: {},
  missedOccurrences: "coalesce",
});

/** A workflow with one of everything its builders change. */
const workflowWithEverything = async () => {
  const owner = await person("builder");
  const created = async () =>
    await createWorkflowResource(env, owner, `held-${unique()}`);
  // Unused: nothing keeps it from being deleted.
  const [{ id }, unused] = await Promise.all([created(), created()]);
  await publishDefinition(env, owner, id, definition);
  const [shared, other] = await Promise.all([person("user"), person("user")]);
  const member = { type: "person" as const, id: shared.userId };
  await shareWorkflowResource(env, owner, id, { ...member, role: "user" });
  const on = await createTriggerResource(env, owner, {
    kind: "webhook",
    workflowId: id,
    config: await webhookConfig(),
  });
  const off = await createTriggerResource(env, owner, {
    kind: "schedule",
    workflowId: id,
    config: scheduleConfig("0 6 * * *"),
  });
  await setTriggerEnabled(env, owner, off.id, false);
  await env.DB.prepare(
    "INSERT INTO workflow_state (workflow_resource_id, key, value, run_id, updated_at) VALUES (?, 'kept', '1', ?, ?)"
  )
    .bind(id, crypto.randomUUID(), Date.now())
    .run();
  return {
    owner,
    id,
    unused: unused.id,
    member,
    other: { type: "person" as const, id: other.userId },
    on: on.id,
    off: off.id,
  };
};

type Everything = Awaited<ReturnType<typeof workflowWithEverything>>;

/** The rows of `table` whose `column` is one of `values`, in a set order. */
const read = async (table: string, column: string, ...values: string[]) => {
  const { results } = await env.DB.prepare(
    `SELECT * FROM ${table} WHERE ${column} IN (${values.map(() => "?").join(", ")}) ORDER BY 1, 2, 3`
  )
    .bind(...values)
    .all();
  return results;
};

/** Everything the changes below write of `on`'s workflows. */
const storedOf = async ({ id, unused, owner }: Everything) => {
  const triggers = await read("trigger_resources", "workflow_resource_id", id);
  const triggerIds = triggers.map((trigger) => String(trigger.id));
  return {
    workflows: await read("workflow_resources", "id", id, unused),
    owned: await read("workflow_resources", "owner_id", owner.userId),
    processes: await read(
      "workflow_resource_processes",
      "workflow_resource_id",
      id
    ),
    params: await read("workflow_resource_params", "workflow_resource_id", id),
    pauses: await read(
      "workflow_resource_lifecycles",
      "workflow_resource_id",
      id
    ),
    members: await read(
      "workflow_resource_members",
      "workflow_resource_id",
      id
    ),
    state: await read("workflow_state", "workflow_resource_id", id),
    triggers,
    schedules: await read("trigger_schedules", "trigger_id", ...triggerIds),
    permissions: await read("permissions", "subject_id", ...triggerIds),
  };
};

/** Each change of the workflow a builder of it may make, as `by` asks it. */
const buildersChanges: Record<
  string,
  (by: Identity, on: Everything) => Promise<unknown>
> = {
  title: async (by, { id }) => await setWorkflowTitle(env, by, id, "Taken"),
  process: async (by, { id }) => await setWorkflowProcess(env, by, id, "o2c"),
  params: async (by, { id }) =>
    await setWorkflowParams(env, by, id, {
      values: { greeting: "Taken over" },
      expectedRevision: 0,
    }),
  pause: async (by, { id }) => await pauseWorkflow(env, by, id),
  resetState: async (by, { id }) => await resetWorkflowState(env, by, id),
  share: async (by, { id, other }) =>
    await shareWorkflowResource(env, by, id, { ...other, role: "user" }),
  unshare: async (by, { id, member }) => {
    await unshareWorkflowResource(env, by, id, member);
  },
  delete: async (by, { unused }) => {
    await deleteWorkflowResource(env, by, unused);
  },
  createTrigger: async (by, { id }) =>
    await createTriggerResource(env, by, {
      kind: "schedule",
      workflowId: id,
      config: scheduleConfig("0 7 * * *"),
    }),
};

/** What each of `changes` answers `by`, asked one at a time. */
const answers = async (
  changes: typeof buildersChanges,
  by: Identity,
  on: Everything
): Promise<Record<string, string>> => {
  const answered: Record<string, string> = {};
  for (const [name, change] of Object.entries(changes)) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time
    answered[name] = await failure(async () => await change(by, on));
  }
  return answered;
};

/** The same answer for each of `changes`. */
const each = (changes: typeof buildersChanges, answer: string) =>
  Object.fromEntries(Object.keys(changes).map((name) => [name, answer]));

describe("a change of a workflow by someone whose rights were just taken away", () => {
  it("lands for nobody demoted since their session was read, its owner or an admin", async () => {
    const on = await workflowWithEverything();
    // Two, as the organization keeps one.
    const [admin] = await Promise.all([person("admin"), person("admin")]);
    const before = await storedOf(on);
    await setRole(on.owner.userId, "user");
    await setRole(admin.userId, "builder");
    const refused: Record<string, unknown> = {};
    const audited = await auditedDuring(async () => {
      refused.owner = await answers(buildersChanges, on.owner, on);
      refused.admin = await answers(buildersChanges, admin, on);
    });
    expect({ refused, audited, stored: await storedOf(on) }).toStrictEqual({
      refused: {
        // Still theirs to see and start, no longer to build.
        owner: each(buildersChanges, "role.forbidden"),
        admin: each(buildersChanges, "workflow.resource_unavailable"),
      },
      audited: [],
      stored: before,
    });
  });

  it("resumes no paused workflow, and creates none", async () => {
    const on = await workflowWithEverything();
    await pauseWorkflow(env, on.owner, on.id);
    const before = await storedOf(on);
    await setRole(on.owner.userId, "user");
    const changes: typeof buildersChanges = {
      resume: async (by, { id }) => await resumeWorkflow(env, by, id),
      create: async (by) =>
        await createWorkflowResource(env, by, `held-${unique()}`),
    };
    let refused: unknown;
    const audited = await auditedDuring(async () => {
      refused = await answers(changes, on.owner, on);
    });
    expect({ refused, audited, stored: await storedOf(on) }).toStrictEqual({
      refused: each(changes, "role.forbidden"),
      audited: [],
      stored: before,
    });
  });

  it("says a role taken away before a limit that is reached too", async () => {
    const on = await workflowWithEverything();
    await setRole(on.owner.userId, "user");
    const changes: typeof buildersChanges = {
      workflow: async (by) =>
        await createWorkflowResource(env, by, `held-${unique()}`),
      trigger: async (by, { id }) =>
        await createTriggerResource(env, by, {
          kind: "schedule",
          workflowId: id,
          config: scheduleConfig("0 7 * * *"),
        }),
    };
    // They have two of each already.
    const refused = await withQuotas(
      {
        ...configuredLimits,
        workflowResourcesPerPerson: 2,
        triggerResourcesPerPerson: 2,
      },
      async () => await answers(changes, on.owner, on)
    );
    expect(refused).toStrictEqual(each(changes, "role.forbidden"));
  });

  it("changes no trigger for its owner who builds no more, nor for an admin who is none", async () => {
    const on = await workflowWithEverything();
    const [admin] = await Promise.all([person("admin"), person("admin")]);
    const before = await storedOf(on);
    await setRole(on.owner.userId, "user");
    await setRole(admin.userId, "builder");
    const owners: typeof buildersChanges = {
      enable: async (by, { off }) => {
        await setTriggerEnabled(env, by, off, true);
      },
      update: async (by, { off }) => {
        await updateTriggerResource(env, by, off, scheduleConfig("0 8 * * *"));
      },
    };
    const managers: typeof buildersChanges = {
      disable: async (by, { on: trigger }) => {
        await setTriggerEnabled(env, by, trigger, false);
      },
      delete: async (by, { on: trigger }) => {
        await deleteTriggerResource(env, by, trigger);
      },
    };
    const refused: Record<string, unknown> = {};
    const audited = await auditedDuring(async () => {
      refused.owner = await answers(owners, on.owner, on);
      refused.admin = await answers(managers, admin, on);
    });
    expect({ refused, audited, stored: await storedOf(on) }).toStrictEqual({
      refused: {
        owner: each(owners, "role.forbidden"),
        admin: each(managers, "workflow.trigger_unavailable"),
      },
      audited: [],
      stored: before,
    });
  });

  it("does nothing an owner may in any role once they are suspended", async () => {
    const on = await workflowWithEverything();
    const before = await storedOf(on);
    await env.DB.prepare("UPDATE users SET banned = 1 WHERE id = ?")
      .bind(on.owner.userId)
      .run();
    const changes: typeof buildersChanges = {
      askable: async (by, { id }) => {
        await setWorkflowAskable(env, by, id, true);
      },
      disable: async (by, { on: trigger }) => {
        await setTriggerEnabled(env, by, trigger, false);
      },
      delete: async (by, { on: trigger }) => {
        await deleteTriggerResource(env, by, trigger);
      },
    };
    let refused: unknown;
    const audited = await auditedDuring(async () => {
      refused = await answers(changes, on.owner, on);
    });
    expect({ refused, audited, stored: await storedOf(on) }).toStrictEqual({
      refused: each(changes, "role.forbidden"),
      audited: [],
      stored: before,
    });
  });

  it("leaves a schedule alone when the same change landed a moment earlier", async () => {
    const { owner, off } = await workflowWithEverything();
    const config = scheduleConfig("0 8 * * *");
    const schedule = async () =>
      await read("trigger_schedules", "trigger_id", off);
    let before: unknown;
    const racing: Env = {
      ...env,
      // The very change, one failed start since, and then their role gone,
      // right before this one lands.
      DB: racingDb(async (db) => {
        await updateTriggerResource(env, owner, off, config);
        await db
          .prepare(
            "UPDATE trigger_schedules SET failed_starts = 1, next_at = next_at + 1 WHERE trigger_id = ?"
          )
          .bind(off)
          .run();
        await setRole(owner.userId, "user");
        before = await schedule();
      }),
    };
    const refused = await failure(async () => {
      await updateTriggerResource(racing, owner, off, config);
    });
    expect({ refused, schedule: await schedule() }).toStrictEqual({
      refused: "role.forbidden",
      schedule: before,
    });
  });

  it("lands on no workflow deleted a moment earlier", async () => {
    const owner = await person("builder");
    const { userId } = await person("user");
    const member = { type: "person" as const, id: userId };
    const changes: Record<
      string,
      (racing: Env, id: string) => Promise<unknown>
    > = {
      process: async (racing, id) =>
        await setWorkflowProcess(racing, owner, id, "o2c"),
      pause: async (racing, id) => await pauseWorkflow(racing, owner, id),
      resetState: async (racing, id) =>
        await resetWorkflowState(racing, owner, id),
      unshare: async (racing, id) => {
        await unshareWorkflowResource(racing, owner, id, member);
      },
    };
    const outcomes: Record<string, unknown> = {};
    for (const [name, change] of Object.entries(changes)) {
      // oxlint-disable no-await-in-loop -- one at a time
      const { id } = await createWorkflowResource(
        env,
        owner,
        `held-${unique()}`
      );
      await shareWorkflowResource(env, owner, id, { ...member, role: "user" });
      const racing: Env = {
        ...env,
        DB: racingDb(async () => {
          await deleteWorkflowResource(env, owner, id);
        }),
      };
      let refused: unknown;
      const audited = await auditedDuring(async () => {
        refused = await failure(async () => await change(racing, id));
      });
      // oxlint-enable no-await-in-loop
      outcomes[name] = {
        refused,
        audited: audited.map(({ action }) => action),
      };
    }
    const none = {
      refused: "workflow.resource_unavailable",
      audited: ["workflow.deleted"],
    };
    expect(outcomes).toStrictEqual({
      process: none,
      pause: none,
      resetState: none,
      unshare: none,
    });
  });

  it("answers a schedule started again as done, though their role goes right after", async () => {
    const { owner, off } = await workflowWithEverything();
    await setTriggerEnabled(env, owner, off, true);
    await env.DB.prepare(
      "UPDATE trigger_schedules SET next_at = NULL WHERE trigger_id = ?"
    )
      .bind(off)
      .run();
    const racing: Env = {
      ...env,
      DB: racingDb(
        () => {},
        async () => {
          await setRole(owner.userId, "user");
        }
      ),
    };
    const audited = await auditedDuring(async () => {
      await setTriggerEnabled(racing, owner, off, true);
    });
    expect(audited.map(({ action }) => action)).toStrictEqual([
      "trigger.schedule.restarted",
    ]);
  });

  it("records the role an unshared member had as they were unshared", async () => {
    const owner = await person("builder");
    const { id } = await createWorkflowResource(env, owner, `held-${unique()}`);
    const shared = await person("builder");
    const member = { type: "person" as const, id: shared.userId };
    await shareWorkflowResource(env, owner, id, { ...member, role: "user" });
    const racing: Env = {
      ...env,
      // Made a builder of it right before the unshare lands.
      DB: racingDb(async (db) => {
        await db
          .prepare(
            "UPDATE workflow_resource_members SET role = 'builder' WHERE workflow_resource_id = ?"
          )
          .bind(id)
          .run();
      }),
    };
    const audited = await auditedDuring(async () => {
      await unshareWorkflowResource(racing, owner, id, member);
    });
    expect(
      audited.map(({ action, detail }) => ({ action, detail }))
    ).toStrictEqual([
      {
        action: "workflow.member.removed",
        detail: { memberType: "person", member: member.id, role: "builder" },
      },
    ]);
  });
});
