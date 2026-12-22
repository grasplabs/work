import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { editWorkflowDraft, workflowDraft } from "../src/workflow-editor.ts";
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
// refuses, or one that lets through input the workflow doesn't take; and
// the organization's names read where the live input asks for nobody, by
// someone with no role, with more than a name, or without a record.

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
 * A workflow/1 definition whose input is an object of `fields`, its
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

  it("marks a person at any depth of its objects and lists, offers their names for it alone, and takes who is picked there", async () => {
    const { ada, uma, carl } = await greetingWorkflow();
    const workflow = await createWorkflowResource(env, ada, `team-${unique()}`);
    const publish = async (version: string, fields: Record<string, unknown>) =>
      await publishDefinition(
        env,
        ada,
        workflow.id,
        definitionOf(version, fields)
      );
    await publish("1.0.0", {
      review: {
        kind: "object",
        fields: {
          lead: { kind: "person" },
          backup: { kind: "person", nullable: true },
        },
      },
      steps: {
        kind: "array",
        item: {
          kind: "object",
          fields: { owners: { kind: "array", item: { kind: "person" } } },
        },
      },
      escalation: {
        kind: "object",
        nullable: true,
        fields: { to: { kind: "person" } },
      },
    });
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: uma.userId,
      role: "user",
    });
    const form = await workflowStartForm(env, uma, workflow.id);
    let people = await workflowStartPeople(env, uma, workflow.id);
    const recorded = await auditedDuring(async () => {
      people = await workflowStartPeople(env, uma, workflow.id);
    });
    const lead = `person:${ada.userId}`;
    const startWith = async (owner: string): Promise<string> =>
      await started(uma, workflow.id, form.version, {
        review: { lead, backup: null },
        steps: [{ owners: [lead, owner] }],
        escalation: null,
      });
    const picked = { type: "string", "x-grasp-value": { kind: "person" } };

    expect({
      properties: form.args?.properties,
      offersAda: people?.people.find(({ id }) => id === ada.userId),
      recorded: recorded
        .filter(({ target }) => target?.id === workflow.id)
        .map(({ action }) => action),
      noRole: await outcome(workflowStartPeople(env, carl, workflow.id)),
      role: await startWith("role:admin"),
      // As at the top: one word, whoever it names.
      unreadable: await startWith("Ada Lovelace"),
    }).toStrictEqual({
      properties: {
        review: {
          type: "object",
          properties: {
            lead: picked,
            backup: { anyOf: [{ type: "string" }, { type: "null" }] },
          },
          required: ["backup", "lead"],
          additionalProperties: false,
        },
        steps: {
          type: "array",
          items: {
            type: "object",
            properties: { owners: { type: "array", items: picked } },
            required: ["owners"],
            additionalProperties: false,
          },
        },
        escalation: {
          anyOf: [
            {
              type: "object",
              properties: { to: picked },
              required: ["to"],
              additionalProperties: false,
            },
            { type: "null" },
          ],
        },
      },
      offersAda: { id: ada.userId, name: "Person" },
      recorded: ["workflow.people.read"],
      noRole: "workflow.resource_unavailable",
      role: "ok",
      unreadable: "workflow.start_invalid",
    });

    // Live now: a person only where the form can't offer one to pick.
    await publish("1.1.0", {
      maybe: {
        kind: "object",
        fields: { who: { kind: "person", nullable: true } },
      },
      either: {
        kind: "array",
        item: {
          kind: "union",
          members: [{ kind: "person" }, { kind: "number" }],
        },
      },
      byName: { kind: "record", value: { kind: "person" } },
    });
    const later = await workflowStartForm(env, uma, workflow.id);
    let nobody: unknown;
    const read = await auditedDuring(async () => {
      nobody = await workflowStartPeople(env, uma, workflow.id);
    });
    expect({
      marked: JSON.stringify(later.args).includes("x-grasp-value"),
      nobody,
      recorded: read.filter(({ target }) => target?.id === workflow.id),
    }).toStrictEqual({ marked: false, nobody: null, recorded: [] });
  });

  it("marks an amount of money and a moment at any depth, one that may be empty too, leaves every other value's schema as it is, and reads nobody for them", async () => {
    const { ada, uma } = await greetingWorkflow();
    const workflow = await createWorkflowResource(env, ada, `pay-${unique()}`);
    await publishDefinition(
      env,
      ada,
      workflow.id,
      definitionOf("1.0.0", {
        total: { kind: "money" },
        tip: { kind: "money", nullable: true },
        lines: {
          kind: "array",
          item: {
            kind: "object",
            fields: {
              price: { kind: "money" },
              paid: { kind: "timestamp", nullable: true },
              due: { kind: "string", date: true, nullable: true },
            },
          },
        },
        sent: { kind: "timestamp" },
        repeats: { kind: "schedule" },
      })
    );
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: uma.userId,
      role: "user",
    });
    const form = await workflowStartForm(env, uma, workflow.id);
    let people: unknown;
    const read = await auditedDuring(async () => {
      people = await workflowStartPeople(env, uma, workflow.id);
    });
    const euros = { minorUnits: 1250, currency: "EUR" };
    const at = 1_790_000_000_000;
    const startWith = async (price: unknown, sent: unknown): Promise<string> =>
      await started(uma, workflow.id, form.version, {
        total: euros,
        tip: null,
        lines: [
          { price, paid: at, due: "2026-12-22" },
          { price, paid: null, due: null },
        ],
        sent,
        repeats: { cron: "0 8 * * 1", timeZone: "UTC" },
      });
    const money = {
      type: "object",
      properties: {
        minorUnits: { type: "integer" },
        currency: { type: "string", pattern: "^[A-Z]{3}$" },
      },
      required: ["minorUnits", "currency"],
      additionalProperties: false,
      "x-grasp-value": { kind: "money" },
    };
    const moment = {
      type: "integer",
      "x-grasp-value": { kind: "timestamp" },
    };

    expect({
      properties: form.args?.properties,
      people,
      recorded: read.filter(({ target }) => target?.id === workflow.id),
      starts: await startWith(euros, at),
      // Marked or not, each is still held to its own form.
      noCurrency: await startWith({ minorUnits: 1250, currency: "euro" }, at),
      asText: await startWith(euros, "2026-12-22T09:00:00Z"),
    }).toStrictEqual({
      properties: {
        total: money,
        tip: { anyOf: [money, { type: "null" }] },
        lines: {
          type: "array",
          items: {
            type: "object",
            properties: {
              price: money,
              paid: { anyOf: [moment, { type: "null" }] },
              due: {
                anyOf: [{ type: "string", format: "date" }, { type: "null" }],
              },
            },
            required: ["due", "paid", "price"],
            additionalProperties: false,
          },
        },
        sent: moment,
        repeats: {
          type: "object",
          properties: {
            cron: { type: "string" },
            timeZone: { type: "string" },
          },
          required: ["cron", "timeZone"],
          additionalProperties: false,
        },
      },
      people: null,
      recorded: [],
      starts: "ok",
      noCurrency: "workflow.start_invalid",
      asText: "workflow.start_invalid",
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

  it("gives the draft's input to its builders alone, whatever its steps are, and its people recorded, beside the live one", async () => {
    const { ada, uma, carl, workflow } = await greetingWorkflow();
    const draft = async (source: string) => {
      const { revision } = await workflowDraft(env, ada, workflow.id);
      await editWorkflowDraft(env, ada, workflow.id, { revision, source });
    };
    await draft(
      JSON.stringify({
        $schema: workflowSchemaUrl,
        args: {
          kind: "object",
          fields: { reviewer: { kind: "person" } },
        },
        // A step still being written.
        steps: [{ id: "half", type: "not-a-step-yet" }],
      })
    );

    const drafted = await workflowStartForm(env, ada, workflow.id, "draft");
    const live = await workflowStartForm(env, ada, workflow.id, "live");
    let people = await workflowStartPeople(env, ada, workflow.id);
    const recorded = await auditedDuring(async () => {
      people = await workflowStartPeople(env, ada, workflow.id, "draft");
    });
    const refused = {
      user: await outcome(workflowStartForm(env, uma, workflow.id, "draft")),
      users: await outcome(workflowStartPeople(env, uma, workflow.id, "draft")),
      noRole: await outcome(workflowStartForm(env, carl, workflow.id, "draft")),
      neither: await outcome(
        // SAFETY: neither of the two, as a client could send it.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        workflowStartForm(env, ada, workflow.id, "both" as never)
      ),
    };
    await draft("{ not JSON");

    expect({
      drafted: {
        version: drafted.version,
        properties: drafted.args?.properties,
      },
      live: live.args?.required,
      picks: people?.people.some(({ id }) => id === uma.userId),
      recorded: recorded.map(({ action }) => action),
      refused,
      unreadable: await workflowStartForm(env, ada, workflow.id, "draft"),
    }).toMatchObject({
      drafted: {
        version: null,
        properties: { reviewer: { "x-grasp-value": { kind: "person" } } },
      },
      live: ["times", "who"],
      picks: true,
      recorded: ["workflow.people.read"],
      refused: {
        user: "role.forbidden",
        users: "role.forbidden",
        noRole: "workflow.resource_unavailable",
        neither: "workflow.resource_invalid",
      },
      unreadable: { version: null, args: null },
    });
  });
});
