import {
  triggerIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { PermissionRequest } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  checkpointsOfObject,
  draftOfObject,
  restoreInObject,
} from "../src/object-drafts.ts";
import { requireResourceRole } from "../src/permission-resources.ts";
import { grantPermission, requestPermission } from "../src/permissions.ts";
import { check, publish, rollback } from "../src/publish.ts";
import {
  createTriggerResource,
  setTriggerEnabled,
} from "../src/trigger-resources.ts";
import {
  editWorkflowDraft,
  workflowDraft,
  workflowDrafted,
} from "../src/workflow-editor.ts";
import {
  workflowKind,
  createWorkflowResource,
  workflowVersions,
} from "../src/workflow-resources.ts";
import { startWorkflow } from "../src/workflow-starts.ts";
import { resourceRunFor } from "../src/workflows/resource-runs.ts";
import { allEvents } from "./audit-events.ts";
import { greetingOf } from "./json-workflow-apps.ts";
import { person } from "./sealed-run-harness.ts";
import { outcome, unique } from "./sign-in.ts";

// Publishing a workflow's draft and rolling back to one of its versions
// (publish.ts, workflow-publish.ts), from their threat model: a draft
// written over a stale read never lands, each write is a checkpoint to
// restore; what goes live is the draft the builder read; every trigger,
// a disabled one too, starts the version that goes live, audited on it
// with the batch that makes it live; a run keeps the version it started on; and a batch whose answer was
// lost, tried again, is answered as the roll back it is. Each test makes
// its own people and workflows.

/** Writes `text` into workflow `id`'s draft over the revision it is at. */
const saved = async (by: Identity, id: string, text: string) => {
  const { revision } = await workflowDraft(env, by, id);
  return await editWorkflowDraft(env, by, id, { revision, source: text });
};

/** A workflow of `by`'s, its draft written `text` and published. */
const publishedWorkflow = async (by: Identity, text: string) => {
  const workflow = await createWorkflowResource(env, by, `flow-${unique()}`);
  await saved(by, workflow.id, text);
  const { revision } = await workflowDraft(env, by, workflow.id);
  await publish(env, workflowKind, by, workflow.id, revision);
  return workflow;
};

/** Publishes workflow `id`'s draft as it is now. */
const published = async (by: Identity, id: string) => {
  const { revision } = await workflowDraft(env, by, id);
  return await publish(env, workflowKind, by, id, revision);
};

/**
 * Whether `statements` are the batch that makes a version live: the one
 * that records which draft revision it was made from.
 */
const activates = (statements: readonly D1PreparedStatement[]): boolean =>
  statements.some((statement) =>
    /^update "workflow_resource_versions" set "from_revision"/iu.test(
      String(Reflect.get(statement, "statement"))
    )
  );

/** The versions trigger `id` was audited starting from, oldest first. */
const followedBy = async (id: string): Promise<unknown[]> => {
  const events = await allEvents();
  return events.flatMap(({ action, target, detail }) =>
    action === "trigger.updated" && target?.id === id
      ? [detail.workflowVersion]
      : []
  );
};

/** A schedule trigger of workflow `id`, granted its start. */
const scheduled = async (admin: Identity, id: string): Promise<string> => {
  const trigger = await createTriggerResource(env, admin, {
    kind: "schedule",
    workflowId: id,
    config: {
      schedule: { cron: "0 0 1 1 *", timeZone: "UTC" },
      input: { who: "Ada" },
      missedOccurrences: "coalesce",
    },
  });
  const request: PermissionRequest = {
    subject: { type: "trigger", triggerId: triggerIdSchema.parse(trigger.id) },
    object: {
      type: "workflow",
      workflowId: workflowResourceIdSchema.parse(id),
    },
    actions: ["start"],
    binding: `START_${unique().toUpperCase().replaceAll("-", "_")}`,
  };
  const asked = await requestPermission(env, admin, request, {
    app: () => {
      throw new Error("No App here");
    },
    resource: async (ref, needed) => {
      await requireResourceRole(env, admin, ref, needed);
    },
  });
  await grantPermission(env, admin, asked.id, { version: null });
  return trigger.id;
};

describe("a workflow's draft", () => {
  it("is checked as publishing checks it, at the revision read, saying where it fails", async () => {
    const ada = await person("builder");
    const workflow = await publishedWorkflow(ada, greetingOf(undefined, "v1"));
    const { revision } = await saved(ada, workflow.id, "{ not json");
    const failing = await check(env, workflowKind, ada, workflow.id);
    await saved(ada, workflow.id, greetingOf(undefined, "v2"));
    const passing = await check(env, workflowKind, ada, workflow.id);

    expect({
      failing: {
        revision: failing.revision,
        passed: failing.passed,
        some: failing.problems.length > 0,
      },
      passing,
      refused: await outcome(
        publish(env, workflowKind, ada, workflow.id, revision)
      ),
    }).toStrictEqual({
      failing: { revision, passed: false, some: true },
      passing: { revision: revision + 1, passed: true, problems: [] },
      // Moved on since: what was checked is what a publish names.
      refused: "draft.conflict",
    });
  });

  it("keeps each edit as a checkpoint, restores one as a new checkpoint, and refuses a write over a stale revision", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    const first = greetingOf(undefined, "First");
    const second = greetingOf(undefined, "Second");
    await saved(ada, workflow.id, first);
    await saved(ada, workflow.id, second);
    const stale = await outcome(
      editWorkflowDraft(env, ada, workflow.id, { revision: 1, source: first })
    );
    const before = await checkpointsOfObject(
      await workflowDrafted(env, ada, workflow.id),
      ada
    );
    const oldest = before.at(-1);
    if (oldest === undefined) {
      throw new Error("No checkpoint kept");
    }
    const restored = await restoreInObject(
      await workflowDrafted(env, ada, workflow.id),
      ada,
      oldest.number,
      2
    );
    const now = await workflowDraft(env, ada, workflow.id);
    const staleRestore = await outcome(
      restoreInObject(await workflowDrafted(env, ada, workflow.id), ada, 1, 2)
    );

    expect({
      stale,
      kept: before.map(({ number, touched, personId }) => ({
        number,
        touched,
        personId,
      })),
      restored: {
        number: restored.number,
        restoredFrom: restored.restoredFrom,
      },
      now: { revision: now.revision, source: now.source },
      staleRestore,
    }).toStrictEqual({
      stale: "draft.conflict",
      kept: [
        { number: 2, touched: ["workflow.json"], personId: ada.userId },
        { number: 1, touched: ["workflow.json"], personId: ada.userId },
      ],
      restored: { number: 3, restoredFrom: 1 },
      now: { revision: 3, source: first },
      staleRestore: "draft.conflict",
    });
  });

  it("is no change where it is written as the version live has it", async () => {
    const ada = await person("builder");
    const first = greetingOf(undefined, "v1");
    const workflow = await publishedWorkflow(ada, first);
    await saved(ada, workflow.id, greetingOf(undefined, "Mine"));
    await saved(ada, workflow.id, first);
    const { revision } = await workflowDraft(env, ada, workflow.id);
    const draft = await draftOfObject(
      await workflowDrafted(env, ada, workflow.id),
      ada
    );

    expect({
      changed: draft.changed,
      published: await outcome(
        publish(env, workflowKind, ada, workflow.id, revision)
      ),
    }).toStrictEqual({ changed: [], published: "draft.empty" });
  });
});

describe("publishing a workflow", { timeout: 60_000 }, () => {
  it("has its triggers start the version it makes live, a disabled one too, leaves a running run where it was, and labels the version", async () => {
    const admin = await person("admin");
    const workflow = await publishedWorkflow(
      admin,
      greetingOf("1 hour", "Version 1")
    );
    const [enabled, disabled] = await Promise.all([
      scheduled(admin, workflow.id),
      scheduled(admin, workflow.id),
    ]);
    await setTriggerEnabled(env, admin, disabled, false);
    const run = await startWorkflow(
      env,
      { type: "person", person: admin },
      workflow.id,
      { expected: 1, args: { who: "Ada" }, key: `key-${unique()}` }
    );
    await saved(admin, workflow.id, greetingOf("1 hour", "Version 2"));
    const live = await published(admin, workflow.id);
    const running = await resourceRunFor(env, admin, workflow.id, run.id);
    const versions = await workflowVersions(env, admin, workflow.id);
    const draft = await workflowDraft(env, admin, workflow.id);
    const events = await allEvents();

    expect({
      live: {
        version: live.version,
        label: /^\d\d\.\d\d\.\d+$/u.test(live.label),
      },
      triggers: [await followedBy(enabled), await followedBy(disabled)],
      run: { version: running.version, ended: running.endedAt !== null },
      labelled: versions.map(({ version, label }) => ({
        version,
        labelled: label !== null,
      })),
      // The draft is over the version live, changing nothing.
      draft: draft.source,
      audited: events
        .filter(
          ({ action, target }) =>
            action === "version.published" && target?.id === workflow.id
        )
        .map(({ detail }) => detail.version),
    }).toStrictEqual({
      live: { version: 2, label: true },
      triggers: [[2], [2]],
      run: { version: 1, ended: false },
      labelled: [
        { version: 2, labelled: true },
        { version: 1, labelled: true },
      ],
      draft: greetingOf("1 hour", "Version 2"),
      audited: [1, 2],
    });
  });

  it("carries a write that lands while the publish goes live onto the version it made, as a checkpoint, audited once", async () => {
    const ada = await person("builder");
    const workflow = await publishedWorkflow(ada, greetingOf(undefined, "v1"));
    await saved(ada, workflow.id, greetingOf(undefined, "v2"));
    const { revision } = await workflowDraft(env, ada, workflow.id);
    // A builder writes the draft as the batch that makes version 2 live is
    // sent: it lands over the revision the publish read.
    const racing: Env = {
      ...env,
      DB: new Proxy(env.DB, {
        get: (target, name): unknown => {
          if (name !== "batch") {
            const value: unknown = Reflect.get(target, name);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return async (statements: D1PreparedStatement[]) => {
            if (activates(statements)) {
              await saved(ada, workflow.id, greetingOf(undefined, "Mine"));
            }
            return await target.batch(statements);
          };
        },
      }),
    };

    const live = await publish(
      racing,
      workflowKind,
      ada,
      workflow.id,
      revision
    );
    const drafted = await workflowDrafted(env, ada, workflow.id);
    const draft = await draftOfObject(drafted, ada);
    const [newest] = await checkpointsOfObject(drafted, ada);
    const events = await allEvents(drafted.subject);
    const { source } = await workflowDraft(env, ada, workflow.id);

    expect({
      live: live.version,
      draft: { base: draft.base, changed: draft.changed },
      source,
      newest: { base: newest?.base, touched: newest?.touched },
      carried: events.filter(
        ({ action, target, detail }) =>
          action === "draft.saved" &&
          target?.id === workflow.id &&
          detail.base === 2
      ).length,
    }).toStrictEqual({
      live: 2,
      draft: { base: 2, changed: ["workflow.json"] },
      source: greetingOf(undefined, "Mine"),
      newest: { base: 2, touched: ["workflow.json"] },
      carried: 1,
    });
  });

  it("rolls back to an earlier version, its label kept, its triggers starting it and its draft moved onto it", async () => {
    const admin = await person("admin");
    const workflow = await publishedWorkflow(
      admin,
      greetingOf(undefined, "Version 1")
    );
    const trigger = await scheduled(admin, workflow.id);
    const [first] = await workflowVersions(env, admin, workflow.id);
    await saved(admin, workflow.id, greetingOf(undefined, "Version 2"));
    await published(admin, workflow.id);
    // Unpublished work, discarded by the roll back the builder confirms.
    await saved(admin, workflow.id, greetingOf(undefined, "Unpublished"));
    const { revision } = await workflowDraft(env, admin, workflow.id);
    const unseen = await outcome(
      rollback(env, workflowKind, admin, workflow.id, 1, revision - 1)
    );
    const back = await rollback(
      env,
      workflowKind,
      admin,
      workflow.id,
      1,
      revision
    );
    const draft = await workflowDraft(env, admin, workflow.id);

    expect({
      unseen,
      back: { version: back.version, label: back.label },
      trigger: await followedBy(trigger),
      draft: draft.source,
    }).toStrictEqual({
      unseen: "draft.conflict",
      back: { version: 1, label: first?.label },
      trigger: [2, 1],
      draft: greetingOf(undefined, "Version 1"),
    });
  });

  it("answers a roll back whose batch landed but whose answer was lost as made, when the batch is tried again", async () => {
    const admin = await person("admin");
    const workflow = await publishedWorkflow(
      admin,
      greetingOf(undefined, "Version 1")
    );
    const trigger = await scheduled(admin, workflow.id);
    await saved(admin, workflow.id, greetingOf(undefined, "Version 2"));
    await published(admin, workflow.id);
    await saved(admin, workflow.id, greetingOf(undefined, "Unpublished"));
    const { revision } = await workflowDraft(env, admin, workflow.id);
    // D1 commits the batch that makes the version live, and the answer is
    // lost on its way back: the batch is tried again (`retriedBatch`).
    let lost = false;
    const lossy: Env = {
      ...env,
      DB: new Proxy(env.DB, {
        get: (target, name): unknown => {
          if (name !== "batch") {
            // Called on D1 itself: its private fields aren't the proxy's.
            const value: unknown = Reflect.get(target, name);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return async (statements: D1PreparedStatement[]) => {
            const result = await target.batch(statements);
            if (!lost && activates(statements)) {
              lost = true;
              throw new Error("Network connection lost.");
            }
            return result;
          };
        },
      }),
    };
    const back = await outcome(
      rollback(lossy, workflowKind, admin, workflow.id, 1, revision)
    );
    const draft = await workflowDraft(env, admin, workflow.id);
    const events = await allEvents({ kind: "workflow", id: workflow.id });
    const discarded = events.filter(
      ({ action, target }) =>
        action === "draft.discarded" && target?.id === workflow.id
    );

    expect({
      lost,
      back,
      // Each audited once, though the roll back's batch ran twice.
      trigger: await followedBy(trigger),
      draft: draft.source,
      discarded: discarded.length,
    }).toStrictEqual({
      lost: true,
      back: "ok",
      trigger: [2, 1],
      draft: greetingOf(undefined, "Version 1"),
      discarded: 1,
    });
  });

  it("keeps a write that lands between a roll back's lost answer and its retry", async () => {
    const admin = await person("admin");
    const workflow = await publishedWorkflow(
      admin,
      greetingOf(undefined, "Version 1")
    );
    await saved(admin, workflow.id, greetingOf(undefined, "Version 2"));
    await published(admin, workflow.id);
    await saved(admin, workflow.id, greetingOf(undefined, "Unpublished"));
    const { revision } = await workflowDraft(env, admin, workflow.id);
    // D1 commits the roll back's batch and loses its answer; a builder
    // writes the draft before the batch is tried again.
    let lost = false;
    const lossy: Env = {
      ...env,
      DB: new Proxy(env.DB, {
        get: (target, name): unknown => {
          if (name !== "batch") {
            // Called on D1 itself: its private fields aren't the proxy's.
            const value: unknown = Reflect.get(target, name);
            return typeof value === "function" ? value.bind(target) : value;
          }
          return async (statements: D1PreparedStatement[]) => {
            const result = await target.batch(statements);
            if (!lost && activates(statements)) {
              lost = true;
              await saved(
                admin,
                workflow.id,
                greetingOf(undefined, "Written meanwhile")
              );
              throw new Error("Network connection lost.");
            }
            return result;
          };
        },
      }),
    };
    const back = await outcome(
      rollback(lossy, workflowKind, admin, workflow.id, 1, revision)
    );
    const draft = await workflowDraft(env, admin, workflow.id);
    const events = await allEvents({ kind: "workflow", id: workflow.id });
    const discarded = events.filter(
      ({ action, target }) =>
        action === "draft.discarded" && target?.id === workflow.id
    );

    expect({
      lost,
      back,
      draft: draft.source,
      discarded: discarded.length,
    }).toStrictEqual({
      lost: true,
      back: "ok",
      draft: greetingOf(undefined, "Written meanwhile"),
      discarded: 1,
    });
  });
});
