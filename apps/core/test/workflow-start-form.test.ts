import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { shareWorkflowResource } from "../src/workflow-members.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import {
  workflowStartForm,
  workflowStartPeople,
} from "../src/workflow-start-form.ts";
import { startWorkflow } from "../src/workflow-starts.ts";
import { auditedDuring, outcome, unique } from "./sign-in.ts";
import { publishDefinition, republish } from "./workflow-publishing.ts";

// Starting an independent workflow by hand from its page (GRA-1305): what
// the page reads to start one (src/workflow-start-form.ts), and that the
// start it then makes goes through for those, and only those, who may
// start the workflow. From the ways it can fail: someone with no role
// learning of the workflow or starting it; a form for a version other
// than the one a start should run; a form whose input the start then
// refuses, or one that lets through input the workflow doesn't take.

/** A member of the organization in `role`, as their session has them. */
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

/**
 * A grasp-workflow/2 definition whose input is an object of `fields`, its
 * one step titled `version`, so each version's document differs.
 */
const definitionOf = (
  version: string,
  fields: Record<string, unknown>
): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: { kind: "object", fields },
    returns: { kind: "object", fields: { status: { kind: "string" } } },
    result: { status: "done" },
    steps: [{ id: "pause", title: version, type: "wait", for: "1 second" }],
  });

/** The input `version` takes: who to greet, and how many times. */
const greeting = {
  who: { kind: "string" },
  times: { kind: "number", integer: true },
};

/** Ada's workflow, published once, Uma its user; Carl a member with no role in it. */
const greetingWorkflow = async () => {
  const [ada, uma, carl] = await Promise.all([
    person("builder"),
    person("user"),
    person("user"),
  ]);
  const workflow = await createWorkflowResource(env, ada, `greet-${unique()}`);
  await publishDefinition(
    env,
    ada,
    workflow.id,
    definitionOf("1.0.0", greeting)
  );
  await shareWorkflowResource(env, ada, workflow.id, {
    type: "person",
    id: uma.userId,
    role: "user",
  });
  return { ada, uma, carl, workflow };
};

/** What starting `id` by hand as `by` with the form's version and `input` answers. */
const started = async (
  by: Identity,
  id: string,
  version: number | null,
  input: unknown
): Promise<string> =>
  await outcome(
    startWorkflow(env, { type: "person", person: by }, id, {
      expected: version,
      args: input,
      key: `key-${unique()}`,
    })
  );

describe("starting an independent workflow by hand", () => {
  it("gives anyone with a role the version a start runs and the exact schema of its args, which the start takes", async () => {
    const { ada, uma, workflow } = await greetingWorkflow();

    const [byBuilder, byUser] = await Promise.all([
      workflowStartForm(env, ada, workflow.id),
      workflowStartForm(env, uma, workflow.id),
    ]);
    // No field takes a person: nobody to pick, and nobody read.
    const nobody = await auditedDuring(async () => {
      await workflowStartPeople(env, uma, workflow.id);
    });

    expect({
      byBuilder,
      byUser,
      nobody: {
        people: await workflowStartPeople(env, uma, workflow.id),
        recorded: nobody.filter(({ target }) => target?.id === workflow.id),
      },
      // The form's input, as a person fills it in, starts a run.
      starts: await started(uma, workflow.id, byUser.version, {
        who: "Ada",
        times: 2,
      }),
      // What the form says the start won't take, it doesn't.
      missing: await started(uma, workflow.id, byUser.version, { who: "Ada" }),
      extra: await started(uma, workflow.id, byUser.version, {
        who: "Ada",
        times: 2,
        also: true,
      }),
      wrongType: await started(uma, workflow.id, byUser.version, {
        who: "Ada",
        times: "two",
      }),
    }).toStrictEqual({
      byBuilder: byUser,
      byUser: {
        version: 1,
        args: {
          type: "object",
          properties: {
            who: { type: "string" },
            times: { type: "integer" },
          },
          required: ["times", "who"],
          additionalProperties: false,
        },
      },
      nobody: { people: null, recorded: [] },
      starts: "ok",
      missing: "workflow.start_invalid",
      extra: "workflow.start_invalid",
      wrongType: "workflow.start_invalid",
    });
  });

  it("marks a field that takes a person, offers the organization's people and teams by name to pick only when asked, and takes a person, team or role", async () => {
    const { ada, uma } = await greetingWorkflow();
    const workflow = await createWorkflowResource(env, ada, `ask-${unique()}`);
    await publishDefinition(
      env,
      ada,
      workflow.id,
      definitionOf("1.0.0", {
        approver: { kind: "person" },
        note: { kind: "string" },
      })
    );
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: uma.userId,
      role: "user",
    });
    // The page loads its form, and Add trigger reads it again: nobody read.
    let form = await workflowStartForm(env, uma, workflow.id);
    const loaded = await auditedDuring(async () => {
      form = await workflowStartForm(env, uma, workflow.id);
      await workflowStartForm(env, uma, workflow.id);
    });
    // Its Run dialog opens on it: everyone it may name, read once.
    let people = await workflowStartPeople(env, uma, workflow.id);
    const recorded = await auditedDuring(async () => {
      people = await workflowStartPeople(env, uma, workflow.id);
    });
    const startWith = async (approver: string): Promise<string> =>
      await started(uma, workflow.id, form.version, { approver, note: "" });

    expect({
      properties: form.args?.properties,
      loaded: loaded.filter(({ target }) => target?.id === workflow.id),
      // Uma, a user, picks from everyone, by name and ID alone.
      offersAda: people?.people.find(({ id }) => id === ada.userId),
      // Each read on the record: how many, never whom. Only this
      // workflow's: runs elsewhere in the worker record their steps too.
      recorded: recorded
        .filter(({ target }) => target?.id === workflow.id)
        .map(({ action, actor, target, detail }) => ({
          action,
          actor,
          target,
          counts:
            detail.people === people?.people.length &&
            detail.teams === people?.teams.length,
        })),
      teams: Array.isArray(people?.teams),
      person: await startWith(`person:${ada.userId}`),
      role: await startWith("role:admin"),
    }).toStrictEqual({
      properties: {
        approver: { type: "string", "x-grasp-value": { kind: "person" } },
        note: { type: "string" },
      },
      loaded: [],
      offersAda: { id: ada.userId, name: "Person" },
      recorded: [
        {
          action: "workflow.people.read",
          actor: { type: "person", userId: uma.userId },
          target: { type: "workflow_resource", id: workflow.id },
          counts: true,
        },
      ],
      teams: true,
      person: "ok",
      role: "ok",
    });
  });

  it("tells someone with no role in it nothing, and lets them start nothing", async () => {
    const { carl, workflow } = await greetingWorkflow();

    expect({
      form: await outcome(workflowStartForm(env, carl, workflow.id)),
      people: await outcome(workflowStartPeople(env, carl, workflow.id)),
      start: await started(carl, workflow.id, 1, { who: "Ada", times: 1 }),
      unknown: await outcome(workflowStartForm(env, carl, crypto.randomUUID())),
    }).toStrictEqual({
      form: "workflow.resource_unavailable",
      people: "workflow.resource_unavailable",
      start: "workflow.resource_unavailable",
      // As for a workflow that doesn't exist.
      unknown: "workflow.resource_unavailable",
    });
  });

  it("runs the live version, the earlier one published again rather than the one before it, and none before any is published", async () => {
    const { ada, uma, workflow } = await greetingWorkflow();
    // Version 2 takes other input; version 1 is published again over it.
    await publishDefinition(
      env,
      ada,
      workflow.id,
      definitionOf("1.1.0", {
        who: { kind: "string" },
      })
    );
    await republish(env, ada, workflow.id, 1);
    const empty = await createWorkflowResource(env, ada, `new-${unique()}`);
    const live = await workflowStartForm(env, uma, workflow.id);

    expect({
      live: { version: live.version, fields: live.args?.required },
      starts: await started(uma, workflow.id, live.version, {
        who: "Ada",
        times: 1,
      }),
      unpublished: await workflowStartForm(env, ada, empty.id),
    }).toStrictEqual({
      live: { version: 3, fields: ["times", "who"] },
      starts: "ok",
      unpublished: { version: null, args: null },
    });
  });
});
