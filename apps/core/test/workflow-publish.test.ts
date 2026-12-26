import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  triggerIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { PermissionRequest } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  checkpointsOfObject,
  draftOfObject,
  restoreInObject,
} from "../src/object-drafts.ts";
import { requireResourceRole } from "../src/permission-resources.ts";
import { grantPermission, requestPermission } from "../src/permissions.ts";
import { check, publish, restoreVersion } from "../src/publish.ts";
import {
  createTriggerResource,
  setTriggerEnabled,
} from "../src/trigger-resources.ts";
import {
  editWorkflowDraft,
  workflowDraft,
  workflowDrafted,
} from "../src/workflow-editor.ts";
import { shareWorkflowResource } from "../src/workflow-members.ts";
import {
  createWorkflowResource,
  getWorkflowResource,
  listWorkflowResources,
} from "../src/workflow-resources.ts";
import { startWorkflow } from "../src/workflow-starts.ts";
import {
  workflowKind,
  starterDefinition,
  workflowVersions,
} from "../src/workflow-versions.ts";
import { resourceRunFor } from "../src/workflows/resource-runs.ts";
import { racingDb, setRole } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { greetingOf } from "./json-workflow-apps.ts";
import { person } from "./sealed-run-harness.ts";
import { outcome, unique } from "./sign-in.ts";

// Publishing a workflow's draft, and restoring one of its versions as the
// draft to publish again (publish.ts, workflow-publish.ts), from their
// threat model: a draft written over a stale read never lands, each write
// is a checkpoint to restore; what goes live is the draft the builder
// read; every trigger, a disabled one too, starts the version that goes
// live, audited on it with the batch that makes it live; a run keeps the
// version it started on; nothing but a publish changes what is live.
// Each test makes its own people and workflows.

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
    /^update "workflow_resources" set "draft_from_revision"/iu.test(
      String(Reflect.get(statement, "statement"))
    )
  );

/**
 * Has version 1 of workflow `id` sealed as an earlier generator built it:
 * a build this release no longer runs.
 */
const builtByEarlierGenerator = async (id: string): Promise<void> => {
  const row = await env.DB.prepare(
    "SELECT manifest FROM workflow_resource_versions WHERE workflow_resource_id = ? AND version = 1"
  )
    .bind(id)
    .first<{ manifest: string }>();
  const manifest = (row?.manifest ?? "").replace(
    /"generator":"[^"]+"/u,
    '"generator":"grasp-workflow-ts/0"'
  );
  expect(manifest).not.toBe(row?.manifest);
  await env.DB.batch([
    env.DB.prepare("DROP TRIGGER workflow_resource_versions_immutable_update"),
    env.DB.prepare(
      "UPDATE workflow_resource_versions SET manifest = ?, manifest_hash = ? WHERE workflow_resource_id = ? AND version = 1"
    ).bind(manifest, await sha256Hex(manifest), id),
    env.DB.prepare(
      // As migration 0346 left it: only a version's label changes.
      "CREATE TRIGGER workflow_resource_versions_immutable_update BEFORE UPDATE OF workflow_resource_id, version, contract_version, definition, definition_hash, contract, contract_hash, manifest, manifest_hash, author_id, created_at, seal_id ON workflow_resource_versions BEGIN SELECT RAISE(ABORT, 'workflow_resource_versions are immutable'); END"
    ),
  ]);
};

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

  it("with only its start is saved, but its check and its publish refuse it until it has a step", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    // Never written: checked as the starter definition its editor shows.
    const unwritten = await check(env, workflowKind, ada, workflow.id);
    const { source: shown } = await workflowDraft(env, ada, workflow.id);
    const startOnly = await saved(
      ada,
      workflow.id,
      JSON.stringify({ $schema: workflowSchemaUrl, steps: [] })
    );
    const checked = await check(env, workflowKind, ada, workflow.id);
    const refused = await outcome(published(ada, workflow.id));
    await saved(ada, workflow.id, greetingOf(undefined, "v1"));
    const passing = await check(env, workflowKind, ada, workflow.id);
    const live = await published(ada, workflow.id);

    expect({
      unwritten: unwritten.problems,
      shown,
      saved: startOnly.problems,
      checked: { passed: checked.passed, problems: checked.problems },
      refused,
      passing: passing.passed,
      live: live.version,
    }).toStrictEqual({
      unwritten: [
        {
          at: "/steps",
          line: null,
          message: "The workflow has no steps after its start.",
        },
      ],
      shown: starterDefinition,
      // A draft may have no steps while it is written.
      saved: [],
      checked: {
        passed: false,
        problems: [
          {
            at: "/steps",
            line: null,
            message: "The workflow has no steps after its start.",
          },
        ],
      },
      refused: "workflow.definition_invalid",
      passing: true,
      live: 1,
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
      await workflowDrafted(env, ada, workflow.id)
    );
    const oldest = before.at(-1);
    if (oldest === undefined) {
      throw new Error("No checkpoint kept");
    }
    const restored = await restoreInObject(
      await workflowDrafted(env, ada, workflow.id),
      ada,
      { checkpoint: oldest.number },
      2
    );
    const now = await workflowDraft(env, ada, workflow.id);
    const staleRestore = await outcome(
      restoreInObject(
        await workflowDrafted(env, ada, workflow.id),
        ada,
        { checkpoint: 1 },
        2
      )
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
        { number: 2, touched: ["definition"], personId: ada.userId },
        { number: 1, touched: ["definition"], personId: ada.userId },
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
      await workflowDrafted(env, ada, workflow.id)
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
  it("reads the label of the version live as the workflow's, as an App's, none before one is", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(env, ada, `flow-${unique()}`);
    await saved(ada, workflow.id, greetingOf(undefined, "v1"));
    const one = await published(ada, workflow.id);
    await saved(ada, workflow.id, greetingOf(undefined, "v2"));
    const two = await published(ada, workflow.id);
    const all = await listWorkflowResources(env, ada);
    const listed = all.find(({ id }) => id === workflow.id);
    const read = await getWorkflowResource(env, ada, workflow.id);

    expect({
      before: workflow.liveLabel,
      labels: [one.label, two.label].map((label) =>
        /^\d{2}\.\d{2}\.\d+$/u.test(label ?? "")
      ),
      read: read.liveLabel,
      listed: listed?.liveLabel,
    }).toStrictEqual({
      before: null,
      labels: [true, true],
      read: two.label,
      listed: two.label,
    });
  });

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
    const draft = await draftOfObject(drafted);
    const [newest] = await checkpointsOfObject(drafted);
    const events = await allEvents(drafted.subject);
    const { source } = await workflowDraft(env, ada, workflow.id);

    expect({
      live: live.version,
      draft: {
        base: draft.base,
        changed: draft.changed,
        definition: draft.definitionChanged,
      },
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
      draft: { base: 2, changed: [], definition: true },
      source: greetingOf(undefined, "Mine"),
      newest: { base: 2, touched: ["definition"] },
      carried: 1,
    });
  });

  it("whose live version an earlier generator built lists it as refused, and publishes its draft again unchanged", async () => {
    const ada = await person("builder");
    const first = greetingOf(undefined, "v1");
    const workflow = await publishedWorkflow(ada, first);
    await builtByEarlierGenerator(workflow.id);
    const listed = await workflowVersions(env, ada, workflow.id);
    const again = await published(ada, workflow.id);
    const after = await workflowVersions(env, ada, workflow.id);
    const { source } = await workflowDraft(env, ada, workflow.id);

    expect({
      listed: listed.map(({ version, build, refused }) => ({
        version,
        built: build !== null,
        refused: refused?.code,
      })),
      again: again.version,
      after: after.map(({ version, build, refused }) => ({
        version,
        built: build !== null,
        refused: refused?.code,
      })),
      source,
    }).toStrictEqual({
      listed: [{ version: 1, built: false, refused: "version.outdated" }],
      again: 2,
      after: [
        { version: 2, built: true, refused: undefined },
        { version: 1, built: false, refused: "version.outdated" },
      ],
      // The same definition, sealed again on this release.
      source: first,
    });
  });

  it("restores an earlier version as the draft, changing nothing live, and publishes it as a new version its triggers start", async () => {
    const admin = await person("admin");
    const first = greetingOf(undefined, "Version 1");
    const workflow = await publishedWorkflow(admin, first);
    const trigger = await scheduled(admin, workflow.id);
    await saved(admin, workflow.id, greetingOf(undefined, "Version 2"));
    await published(admin, workflow.id);
    const { revision } = await workflowDraft(env, admin, workflow.id);
    const restored = await restoreVersion(
      env,
      workflowKind,
      admin,
      workflow.id,
      1,
      revision
    );
    const draft = await workflowDraft(env, admin, workflow.id);
    const before = await followedBy(trigger);
    const again = await publish(
      env,
      workflowKind,
      admin,
      workflow.id,
      restored.revision
    );
    const [newest] = await workflowVersions(env, admin, workflow.id);
    const { source } = await workflowDraft(env, admin, workflow.id);

    expect({
      restored: { revision: restored.revision, base: restored.base },
      draft: draft.source,
      before,
      again: again.version,
      triggers: await followedBy(trigger),
      newest: { version: newest?.version, label: newest?.label !== null },
      source,
    }).toStrictEqual({
      restored: { revision: revision + 1, base: 2 },
      draft: first,
      // Restoring changes nothing live.
      before: [2],
      again: 3,
      triggers: [2, 3],
      newest: { version: 3, label: true },
      source: first,
    });
  });

  it("is refused to a builder demoted while it is built, or whose team lost it as it goes live", async () => {
    const [owner, member] = await Promise.all([
      person("builder"),
      person("builder"),
    ]);
    const team = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, ?, 'organization', ?)"
      ).bind(team, `Team ${team}`, Date.now()),
      env.DB.prepare(
        "INSERT INTO team_members (id, team_id, user_id, created_at) VALUES (?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), team, member.userId, Date.now()),
    ]);
    const workflow = await createWorkflowResource(
      env,
      owner,
      `flow-${unique()}`
    );
    await shareWorkflowResource(env, owner, workflow.id, {
      type: "team",
      id: team,
      role: "builder",
    });
    // As their session read them, before what `first` takes away.
    const by = { ...member, teams: [{ id: team, name: "Team" }] };
    const refusedWhen = async (
      first: () => Promise<unknown>,
      write: RegExp
    ) => {
      const { revision } = await workflowDraft(env, owner, workflow.id);
      const refused = await outcome(
        publish(
          { ...env, DB: racingDb(first, write) },
          workflowKind,
          by,
          workflow.id,
          revision
        )
      );
      const { currentVersion } = await getWorkflowResource(
        env,
        owner,
        workflow.id
      );
      return { refused, currentVersion };
    };
    await saved(owner, workflow.id, greetingOf(undefined, "Version 1"));

    const demoted = await refusedWhen(async () => {
      await setRole(member.userId, "user");
    }, /insert into "workflow_resource_versions"/iu);
    await setRole(member.userId, "builder");
    const outOfTeam = await refusedWhen(
      async () =>
        await env.DB.prepare("DELETE FROM team_members WHERE team_id = ?")
          .bind(team)
          .run(),
      /update "workflow_resources" set "current_version"/iu
    );
    expect({ demoted, outOfTeam }).toStrictEqual({
      demoted: { refused: "role.forbidden", currentVersion: null },
      outOfTeam: {
        refused: "workflow.resource_unavailable",
        currentVersion: null,
      },
    });
  });
});
