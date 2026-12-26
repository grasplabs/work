import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  agentIdSchema,
  appIdSchema,
  connectionIdSchema,
} from "@grasp-os/shared/ids";
import type {
  Authority,
  PermissionRequest,
} from "@grasp-os/shared/permissions";
import type { Role } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { appFor } from "../src/apps.ts";
import { requireResourceRole } from "../src/permission-resources.ts";
import { permissionsOpenTo } from "../src/permissions-open.ts";
import {
  grantPermission,
  requestPermission,
  revokePermission,
} from "../src/permissions.ts";
import {
  createTriggerResource,
  setTriggerEnabled,
} from "../src/trigger-resources.ts";
import { publishCatalogContract } from "../src/workflow-catalog.ts";
import { deleteWorkflowResource } from "../src/workflow-deletion.ts";
import {
  shareWorkflowResource,
  unshareWorkflowResource,
} from "../src/workflow-members.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import {
  admitWorkflowStart,
  decideWorkflowStart,
  isStaleRefusal,
  startWorkflow,
} from "../src/workflow-starts.ts";
import type {
  StartAuthorization,
  StartInvoker,
} from "../src/workflow-starts.ts";
import { resourceRunFor } from "../src/workflows/resource-runs.ts";
import { storeOfNewApp } from "./app-stores.ts";
import { standInLive } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import {
  definitionOf,
  greetingOf,
  greetingTasks,
  objectSchema,
} from "./json-workflow-apps.ts";
import { configuredLimits } from "./quota-limits.ts";
import { outcome, refusal, unique } from "./sign-in.ts";
import { webhookConfig } from "./source-config.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// Starting an independent workflow (workflow-starts.ts), and the
// permissions of independent resources it relies on (permissions.ts),
// from their threat model: who may start a workflow and as whom, a stale
// or revoked grant, "latest", team membership and revocation changing
// under a start, and the triggers that start one on their own. Each test
// makes its own people, workflows and grants.

type Person = Identity;

/**
 * A member of the organization in `role`, in `teams` (Better Auth's
 * `team_members` and the session's list alike), as their session has them.
 */
const person = async (
  role: Role,
  teams: string[] = [],
  staff = false
): Promise<Person> => {
  const userId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)"
    ).bind(userId, "Person", `${userId}@acme.test`, Date.now(), Date.now()),
    env.DB.prepare(
      "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES (?, 'organization', ?, ?, ?)"
    ).bind(crypto.randomUUID(), userId, role, Date.now()),
    ...teams.map((team) =>
      env.DB.prepare(
        "INSERT INTO team_members (id, team_id, user_id, created_at) VALUES (?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), team, userId, Date.now())
    ),
  ]);
  return {
    userId,
    email: `${userId}@acme.test`,
    name: "Person",
    role,
    teams: teams.map((id) => ({ id, name: "Team" })),
    staff,
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
};

const newTeam = async (): Promise<string> => {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, 'Team', 'organization', ?)"
  )
    .bind(id, Date.now())
    .run();
  return id;
};

/** Takes `who` out of the organization. */
const leaves = async (who: Person): Promise<void> => {
  await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
    .bind(who.userId)
    .run();
};

/** A workflow `owner` created, published at version 1 (and 2, if asked). */
const workflowOf = async (owner: Person, versions = 1) => {
  const workflow = await createWorkflowResource(
    env,
    owner,
    `greet-${unique()}`
  );
  for (let version = 1; version <= versions; version += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each builds on the one before
    await publishDefinition(
      env,
      owner,
      workflow.id,
      greetingOf(undefined, `Version ${version}`)
    );
  }
  return workflow;
};

/** The roles `by` names things with in a permission, as the RPC hands them. */
const rolesOf = (by: Person) => ({
  app: async (app: string, role: "user" | "builder") =>
    await appFor(env, by, app, role),
  resource: async (
    ref: { type: "workflow" | "trigger"; id: string },
    needed: "user" | "builder"
  ) => {
    await requireResourceRole(env, by, ref, needed);
  },
});

/** `request` asked for by `by` and granted by `admin`: its ID. */
const granted = async (
  by: Person,
  admin: Person,
  request: PermissionRequest
): Promise<string> => {
  const { id } = await requestPermission(env, by, request, rolesOf(by));
  await grantPermission(env, admin, id, { version: null });
  return id;
};

/** `start` on workflow `id`, for `subject`. */
/** The triggers a refusal's details name, if it names any. */
const triggersIn = (failed: object | undefined): unknown => {
  if (failed === undefined || !("details" in failed)) {
    return undefined;
  }
  const { details } = failed;
  return typeof details === "object" &&
    details !== null &&
    "triggers" in details
    ? details.triggers
    : undefined;
};

const startsOn = (
  subject: PermissionRequest["subject"],
  id: string
): PermissionRequest => ({
  subject,
  object: { type: "workflow", workflowId: id },
  actions: ["start"],
  binding: `START_${unique().toUpperCase().replaceAll("-", "_")}`,
});

const agentOf = (onBehalfOf: string, agentId: string): StartInvoker => {
  const authority: Authority = {
    subject: { type: "agent", agentId: agentIdSchema.parse(agentId) },
    onBehalfOf,
    mode: "interactive",
  };
  return { type: "agent", authority };
};

const appOf = (
  onBehalfOf: string,
  appId: string,
  appVersion = 1
): StartInvoker => ({
  type: "app",
  authority: {
    subject: { type: "app", appId: appIdSchema.parse(appId) },
    onBehalfOf,
    mode: "interactive",
    appVersion,
  },
});

const personOf = (who: Person): StartInvoker => ({
  type: "person",
  person: who,
});

/** A start request: the version, a greeting and a fresh key. */
const request = (version: unknown = 1, who: unknown = "Ada") => ({
  expected: version,
  args: { who },
  key: `key-${unique()}`,
});

/** A published App `owner` owns, with no version yet: a draft lets only its builders in. */
const appOwnedBy = async (owner: Person): Promise<string> => {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?, 'App', '', ?, ?)"
  )
    .bind(id, owner.userId, Date.now())
    .run();
  return id;
};

/** A webhook trigger `by` creates for workflow `id`. */
const webhookTrigger = async (by: Person, id: string) =>
  await createTriggerResource(env, by, {
    kind: "webhook",
    workflowId: id,
    config: await webhookConfig(),
  });

/** Version `version` of App `app`, a stand-in written to the database. */
const appVersion = async (
  app: string,
  author: Person,
  version: number
): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO app_versions (app_id, version, tree, definition, definition_hash, files, author_id, created_at) VALUES (?, ?, 'tree', '{}', 'hash', 0, ?, ?)"
  )
    .bind(app, version, author.userId, Date.now())
    .run();
};

/**
 * A new start `invoker` decided on, for version `version` of workflow
 * `id`, with input of Ada's and a key of its own: admitted later, or not.
 */
const decide = async (
  invoker: StartInvoker,
  id: string,
  version: number
): Promise<StartAuthorization> => {
  const decision = await decideWorkflowStart(env, invoker, id, {
    expected: version,
    args: { who: "Ada" },
    key: `key-${unique()}`,
  });
  if ("start" in decision) {
    throw new Error("A new start was answered as one already admitted");
  }
  return decision.authorization;
};

describe("a person starting a workflow", () => {
  it("starts the live version of a workflow they have a role in, acting for themselves", async () => {
    const ada = await person("builder");
    const reader = await person("user");
    const stranger = await person("builder");
    const workflow = await workflowOf(ada);
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: reader.userId,
      role: "user",
    });
    const started = await startWorkflow(
      env,
      personOf(reader),
      workflow.id,
      request()
    );
    expect(started).toMatchObject({
      workflowId: workflow.id,
      version: 1,
      invoker: { type: "person", id: reader.userId },
      principal: reader.userId,
    });
    // Someone with no role in it: as for a workflow that doesn't exist.
    await expect(
      outcome(startWorkflow(env, personOf(stranger), workflow.id, request()))
    ).resolves.toBe("workflow.resource_unavailable");
  });

  it("starts the live version, telling a person who filled the start in for another", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const workflow = await workflowOf(ada, 3);
    const agent = `agent-${unique()}`;
    await granted(
      ada,
      admin,
      startsOn(
        { type: "agent", agentId: agentIdSchema.parse(agent) },
        workflow.id
      )
    );
    const filledIn = await Promise.all(
      [1, 2, 3].map(
        async (version) =>
          await outcome(
            startWorkflow(env, personOf(ada), workflow.id, request(version))
          )
      )
    );
    const { args, key } = request();
    const unnamed = await startWorkflow(
      env,
      agentOf(ada.userId, agent),
      workflow.id,
      { args, key }
    );
    expect({ filledIn, unnamed: unnamed.version }).toStrictEqual({
      filledIn: [
        "workflow.version_not_live",
        "workflow.version_not_live",
        "ok",
      ],
      unnamed: 3,
    });
  });

  it("never takes latest, a range or a malformed version as the one a person expects", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const tries = await Promise.all(
      ["latest", "^1.0.0", 0, 1.5, 9].map(
        async (version) =>
          await outcome(
            startWorkflow(env, personOf(ada), workflow.id, request(version))
          )
      )
    );
    expect(tries).toStrictEqual([
      "workflow.start_invalid",
      "workflow.start_invalid",
      "workflow.start_invalid",
      "workflow.start_invalid",
      "workflow.version_not_live",
    ]);
  });

  it("takes only input the version accepts, and says where without the value", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const secret = { nested: `secret-${unique()}` };
    const attempt = startWorkflow(
      env,
      personOf(ada),
      workflow.id,
      request(1, secret)
    );
    const [code, error] = await Promise.all([
      outcome(attempt),
      refusal(attempt),
    ]);
    expect({
      code,
      leaks: JSON.stringify(error).includes(secret.nested),
    }).toStrictEqual({ code: "workflow.start_invalid", leaks: false });
    const events = await allEvents();
    const refused = events.filter(
      ({ action, target }) =>
        action === "workflow.start.refused" && target?.id === workflow.id
    );
    expect({
      reasons: refused.map(({ detail }) => detail?.reason),
      leaks: JSON.stringify(refused).includes(secret.nested),
    }).toStrictEqual({ reasons: ["workflow.start_invalid"], leaks: false });
  });

  it("is the same start for the same key, after a publish that changes its input too, and refuses the key with other input", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const first = request();
    const started = await startWorkflow(env, personOf(ada), workflow.id, first);
    // Another version live since, taking other input (`name`, not `who`):
    // sent again as its answer was lost, it is the start it made, its input
    // read as the version it started on took it.
    const renamed = z.looseObject({ args: z.looseObject({}) }).parse(
      JSON.parse(
        definitionOf(greetingTasks(undefined, "Version 2"), {
          status: { $expr: '"Hello, " + args.name' },
        })
      )
    );
    await publishDefinition(
      env,
      ada,
      workflow.id,
      JSON.stringify({
        ...renamed,
        args: { ...renamed.args, fields: { name: { kind: "string" } } },
      })
    );
    expect({
      again: await startWorkflow(env, personOf(ada), workflow.id, first),
      other: await outcome(
        startWorkflow(env, personOf(ada), workflow.id, {
          ...first,
          args: { who: "Grace" },
        })
      ),
    }).toStrictEqual({ again: started, other: "workflow.start_conflict" });
    const events = await allEvents();
    expect(
      events
        .filter(
          ({ action, target }) =>
            action === "workflow.start.refused" && target?.id === workflow.id
        )
        .map(({ detail }) => detail?.reason)
    ).toStrictEqual(["workflow.start_conflict"]);
  });

  it("answers a start sent again with its receipt once its version's build is of a format this host no longer reads", async () => {
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const first = request();
    const started = await startWorkflow(env, personOf(ada), workflow.id, first);
    // As a version an earlier release sealed, in a format this host no
    // longer reads, under the hash every pin reads it by.
    const row = await env.DB.prepare(
      "SELECT manifest FROM workflow_resource_versions WHERE workflow_resource_id = ? AND version = 1"
    )
      .bind(workflow.id)
      .first<{ manifest: string }>();
    const earlier = JSON.stringify({
      ...z.looseObject({}).parse(JSON.parse(row?.manifest ?? "{}")),
      formatVersion: 1,
    });
    await env.DB.batch([
      env.DB.prepare(
        "DROP TRIGGER workflow_resource_versions_immutable_update"
      ),
      env.DB.prepare(
        "UPDATE workflow_resource_versions SET manifest = ?, manifest_hash = ? WHERE workflow_resource_id = ? AND version = 1"
      ).bind(earlier, await sha256Hex(earlier), workflow.id),
      env.DB.prepare(
        // Back as migration 0346 left it: only a version's label changes.
        "CREATE TRIGGER workflow_resource_versions_immutable_update BEFORE UPDATE OF workflow_resource_id, version, contract_version, definition, definition_hash, contract, contract_hash, manifest, manifest_hash, author_id, created_at, seal_id ON workflow_resource_versions BEGIN SELECT RAISE(ABORT, 'workflow_resource_versions are immutable'); END"
      ),
    ]);
    expect({
      again: await startWorkflow(env, personOf(ada), workflow.id, first),
      // A new start needs the build: refused, the version to publish again.
      anew: await outcome(
        startWorkflow(env, personOf(ada), workflow.id, request())
      ),
    }).toStrictEqual({ again: started, anew: "version.outdated" });
  });

  it("freezes a parameter named like an Object property at its default", async () => {
    const ada = await person("builder");
    const workflow = await createWorkflowResource(
      env,
      ada,
      `greet-${unique()}`
    );
    const greeting = z
      .looseObject({})
      .parse(JSON.parse(definitionOf(greetingTasks())));
    await publishDefinition(
      env,
      ada,
      workflow.id,
      JSON.stringify({
        ...greeting,
        params: {
          constructor: {
            label: "Constructor",
            type: { kind: "string", default: "Hello" },
            sensitive: false,
          },
        },
      })
    );
    const started = await startWorkflow(
      env,
      personOf(ada),
      workflow.id,
      request()
    );
    const receipt = await env.DB.prepare(
      "SELECT params FROM workflow_start_receipts WHERE id = ?"
    )
      .bind(started.id)
      .first<{ params: string }>();
    expect(receipt?.params).toBe(JSON.stringify({ constructor: "Hello" }));
  });

  it("audits a start refused for a binding nobody approved, with its reason", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const key = `summary-${unique()}`;
    await publishCatalogContract(env, admin, { key, kind: "model" });
    const workflow = await createWorkflowResource(
      env,
      ada,
      `greet-${unique()}`
    );
    await publishDefinition(
      env,
      ada,
      workflow.id,
      definitionOf(
        [
          {
            id: "summarize",
            type: "generate",
            instructions: "Greet them.",
            input: { who: { $expr: "args.who" } },
            returns: objectSchema({ line: { kind: "string" } }),
          },
        ],
        { bindings: { model: { contract: key } } }
      )
    );
    const refused = await outcome(
      startWorkflow(env, personOf(ada), workflow.id, request())
    );
    const events = await allEvents();
    expect({
      refused,
      audited: events
        .filter(
          ({ action, target }) =>
            action === "workflow.start.refused" && target?.id === workflow.id
        )
        .map(({ actor, detail }) => ({ actor, reason: detail?.reason })),
    }).toStrictEqual({
      refused: "workflow.binding_unapproved",
      audited: [
        {
          actor: { type: "person", userId: ada.userId },
          reason: "workflow.binding_unapproved",
        },
      ],
    });
  });
});

describe("authority changing under a start", () => {
  it("refuses a start decided before the workflow gained an unreadable source", async () => {
    const ada = await person("builder");
    const admin = await person("admin");
    const workflow = await workflowOf(ada);
    const subject = {
      type: "app",
      appId: appIdSchema.parse(await appOwnedBy(ada)),
    } as const;
    await granted(ada, admin, startsOn(subject, workflow.id));
    const before = await decide(personOf(ada), workflow.id, 1);
    // The App can send what it reads to the workflow as input.
    await granted(ada, admin, {
      subject,
      object: { type: "connection", connectionId: "connection-mail" },
      actions: ["mail.list"],
      binding: "MAIL",
    });
    await expect(outcome(admitWorkflowStart(env, before))).resolves.toBe(
      "workflow.start_denied"
    );
  });

  it("refuses a start whose team membership ended after it was decided", async () => {
    const ada = await person("builder");
    const team = await newTeam();
    const inTeam = await person("builder", [team]);
    const workflow = await workflowOf(ada);
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "team",
      id: team,
      role: "user",
    });
    const decided = await decide(personOf(inTeam), workflow.id, 1);
    // Better Auth removes them from the team; their session still lists it.
    await env.DB.prepare(
      "DELETE FROM team_members WHERE team_id = ? AND user_id = ?"
    )
      .bind(team, inTeam.userId)
      .run();
    await expect(outcome(admitWorkflowStart(env, decided))).resolves.toBe(
      "workflow.start_denied"
    );
    const events = await allEvents();
    expect(
      events.some(
        ({ action, target }) =>
          action === "workflow.start.refused" && target?.id === workflow.id
      )
    ).toBeTruthy();
  });

  it("answers a retried key only while the person still has access, whatever their session lists", async () => {
    const ada = await person("builder");
    const team = await newTeam();
    const inTeam = await person("builder", [team]);
    const workflow = await workflowOf(ada);
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "team",
      id: team,
      role: "user",
    });
    const key = `key-${unique()}`;
    const started = await startWorkflow(env, personOf(inTeam), workflow.id, {
      expected: 1,
      args: { who: "Ada" },
      key,
    });
    // Better Auth removes them from the team; their session still lists it.
    await env.DB.prepare(
      "DELETE FROM team_members WHERE team_id = ? AND user_id = ?"
    )
      .bind(team, inTeam.userId)
      .run();
    const retried = await outcome(
      startWorkflow(env, personOf(inTeam), workflow.id, {
        expected: 1,
        args: { who: "Ada" },
        key,
      })
    );
    const invalid = await outcome(
      startWorkflow(env, personOf(inTeam), workflow.id, {
        expected: 1,
        args: { who: 42 },
        key,
      })
    );
    const events = await allEvents();
    const denials = events.filter(
      ({ action, target, detail }) =>
        action === "workflow.start.refused" &&
        target?.id === workflow.id &&
        detail.reason === "workflow.start_denied"
    );
    expect([retried, invalid]).toStrictEqual([
      "workflow.start_denied",
      "workflow.start_denied",
    ]);
    expect(denials.map(({ detail }) => detail.inputHash)).toStrictEqual(
      expect.arrayContaining([started.inputHash, null])
    );
  });

  it("refuses a start decided before its workflow's members changed, or it was deleted, and keeps one a share changed nothing for", async () => {
    const ada = await person("builder");
    const bob = await person("builder");
    const workflow = await workflowOf(ada);
    const before = await decide(personOf(ada), workflow.id, 1);
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: bob.userId,
      role: "user",
    });
    const staleMembers = await outcome(admitWorkflowStart(env, before));
    // Sharing Bob with the role he has, or unsharing Carl, whom it isn't
    // shared with, changes nothing: a start decided before still lands.
    const unchanged = await decide(personOf(ada), workflow.id, 1);
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: bob.userId,
      role: "user",
    });
    await unshareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: crypto.randomUUID(),
    });
    const sameShare = await outcome(admitWorkflowStart(env, unchanged));
    // Its run, sent by the same start sent again, has ended before the
    // workflow is deleted: a run that hasn't keeps it.
    const { runId } = await startWorkflow(env, personOf(ada), workflow.id, {
      expected: 1,
      args: { who: "Ada" },
      key: unchanged.key,
    });
    await vi.waitFor(
      async () => {
        const run = await resourceRunFor(env, ada, workflow.id, runId);
        expect(run.endedAt).not.toBeNull();
      },
      { timeout: 30_000, interval: 100 }
    );
    const decided = await decide(personOf(ada), workflow.id, 1);
    await deleteWorkflowResource(env, ada, workflow.id);
    expect({
      staleMembers,
      sameShare,
      deleted: await outcome(admitWorkflowStart(env, decided)),
    }).toStrictEqual({
      staleMembers: "workflow.start_denied",
      sameShare: "ok",
      deleted: "workflow.start_denied",
    });
  });
});

describe("an agent starting a workflow", () => {
  it("needs its own grant and a person who could start it themselves", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const outsider = await person("builder");
    const workflow = await workflowOf(ada);
    const agent = `agent-${unique()}`;
    const ungranted = await outcome(
      startWorkflow(env, agentOf(ada.userId, agent), workflow.id, request())
    );
    await granted(
      ada,
      admin,
      startsOn(
        { type: "agent", agentId: agentIdSchema.parse(agent) },
        workflow.id
      )
    );
    const forAda = await startWorkflow(
      env,
      agentOf(ada.userId, agent),
      workflow.id,
      request()
    );
    expect({
      ungranted,
      forAda: forAda.principal,
      // The agent's grant never lends the person a role they don't have.
      forOutsider: await outcome(
        startWorkflow(
          env,
          agentOf(outsider.userId, agent),
          workflow.id,
          request()
        )
      ),
    }).toStrictEqual({
      ungranted: "workflow.start_denied",
      forAda: ada.userId,
      forOutsider: "workflow.start_denied",
    });
  });

  it("is refused once its grant is revoked, also for a start decided before", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const agent = `agent-${unique()}`;
    const grant = await granted(
      ada,
      admin,
      startsOn(
        { type: "agent", agentId: agentIdSchema.parse(agent) },
        workflow.id
      )
    );
    const decided = await decide(agentOf(ada.userId, agent), workflow.id, 1);
    await revokePermission(env, admin, grant);
    expect({
      decidedBefore: await outcome(admitWorkflowStart(env, decided)),
      after: await outcome(
        startWorkflow(env, agentOf(ada.userId, agent), workflow.id, request())
      ),
    }).toStrictEqual({
      decidedBefore: "workflow.start_denied",
      after: "workflow.start_denied",
    });
  });
});

describe("an App starting a workflow", () => {
  it("needs a grant of its own, which serves every version of the App, and its grouping gives none", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    // An App Ada owns: building it gives it nothing on her workflow.
    const app = await appOwnedBy(ada);
    await appVersion(app, ada, 1);
    const ungranted = await outcome(
      startWorkflow(env, appOf(ada.userId, app), workflow.id, request())
    );
    await granted(
      ada,
      admin,
      startsOn({ type: "app", appId: appIdSchema.parse(app) }, workflow.id)
    );
    const started = await startWorkflow(
      env,
      appOf(ada.userId, app),
      workflow.id,
      request()
    );
    // Another version of the App starts on the same grant; one the App
    // doesn't have starts nothing.
    await appVersion(app, ada, 2);
    expect({
      ungranted,
      started: started.invoker,
      nextVersion: await outcome(
        startWorkflow(env, appOf(ada.userId, app, 2), workflow.id, request())
      ),
      missing: await outcome(
        startWorkflow(env, appOf(ada.userId, app, 9), workflow.id, request())
      ),
    }).toStrictEqual({
      ungranted: "workflow.start_denied",
      started: { type: "app", id: app },
      nextVersion: "ok",
      missing: "workflow.start_denied",
    });
  });

  it("acts only for someone who may use the App now, each with keys of their own", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const eve = await person("builder");
    const stranger = await person("builder");
    const leaver = await person("builder");
    const workflow = await workflowOf(ada);
    const app = await appOwnedBy(ada);
    await appVersion(app, ada, 1);
    for (const member of [eve, leaver]) {
      // oxlint-disable-next-line no-await-in-loop -- one share at a time
      await env.DB.prepare(
        "INSERT INTO app_members (app_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'person', ?, 'user', ?, ?)"
      )
        .bind(app, member.userId, ada.userId, Date.now())
        .run();
    }
    await granted(
      ada,
      admin,
      startsOn({ type: "app", appId: appIdSchema.parse(app) }, workflow.id)
    );
    // Live at version 1: those who only use it may.
    await standInLive(app);
    // Ada and Eve send the same key through the same App.
    const key = `key-${unique()}`;
    const forAda = await startWorkflow(
      env,
      appOf(ada.userId, app),
      workflow.id,
      {
        expected: 1,
        args: { who: "Ada" },
        key,
      }
    );
    const forEve = await startWorkflow(
      env,
      appOf(eve.userId, app),
      workflow.id,
      {
        expected: 1,
        args: { who: "Ada" },
        key,
      }
    );
    await leaves(leaver);
    expect({
      separate: forAda.id !== forEve.id,
      eve: forEve.principal,
      stranger: await outcome(
        startWorkflow(env, appOf(stranger.userId, app), workflow.id, request())
      ),
      left: await outcome(
        startWorkflow(env, appOf(leaver.userId, app), workflow.id, request())
      ),
    }).toStrictEqual({
      separate: true,
      eve: eve.userId,
      stranger: "workflow.start_denied",
      left: "workflow.start_denied",
    });
  });
});

describe("a trigger starting a workflow", () => {
  it("starts only the live version, with a grant of its own, for whoever bound it", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const bob = await person("builder");
    const workflow = await workflowOf(ada, 2);
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: bob.userId,
      role: "builder",
    });
    const trigger = await createTriggerResource(env, bob, {
      kind: "schedule",
      workflowId: workflow.id,
      config: {
        schedule: { cron: "0 9 * * 1-5", timeZone: "Europe/Amsterdam" },
        input: { who: "Ada" },
        missedOccurrences: "coalesce",
      },
    });
    const invoker: StartInvoker = { type: "trigger", triggerId: trigger.id };
    const ungranted = await outcome(
      startWorkflow(env, invoker, workflow.id, request(2))
    );
    await granted(
      bob,
      admin,
      startsOn({ type: "trigger", triggerId: trigger.id }, workflow.id)
    );
    const started = await startWorkflow(env, invoker, workflow.id, request(2));
    const notLive = await outcome(
      startWorkflow(env, invoker, workflow.id, request(1))
    );
    // Bob loses his role in the workflow: his trigger acts for him no more.
    await unshareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: bob.userId,
    });
    expect({
      ungranted,
      principal: started.principal,
      notLive,
      unshared: await outcome(
        startWorkflow(env, invoker, workflow.id, request(2))
      ),
    }).toStrictEqual({
      ungranted: "workflow.start_denied",
      // Bob bound it: never the workflow's owner.
      principal: bob.userId,
      notLive: "workflow.start_denied",
      unshared: "workflow.start_denied",
    });
  });

  it("starts the version live as it is admitted, and stops when disabled or its person leaves", async () => {
    const admin = await person("admin");
    const bob = await person("builder");
    const workflow = await workflowOf(bob, 2);
    const trigger = await createTriggerResource(env, bob, {
      kind: "webhook",
      workflowId: workflow.id,
      config: await webhookConfig(),
    });
    await granted(
      bob,
      admin,
      startsOn({ type: "trigger", triggerId: trigger.id }, workflow.id)
    );
    const invoker: StartInvoker = { type: "trigger", triggerId: trigger.id };
    // Decided for version 2, then 3 published before it is admitted:
    // stale, for the trigger to decide again on 3.
    const beforePublish = await decide(invoker, workflow.id, 2);
    await publishDefinition(
      env,
      bob,
      workflow.id,
      greetingOf(undefined, "Version 3")
    );
    const decidedBefore = await admitWorkflowStart(env, beforePublish)
      .then(() => "ok")
      .catch((error: unknown) =>
        isStaleRefusal(error) ? "stale" : String(error)
      );
    const published = {
      decidedBefore,
      old: await outcome(startWorkflow(env, invoker, workflow.id, request(2))),
      now: await outcome(startWorkflow(env, invoker, workflow.id, request(3))),
    };
    const decided = await decide(invoker, workflow.id, 3);
    await setTriggerEnabled(env, bob, trigger.id, false);
    const disabled = await outcome(admitWorkflowStart(env, decided));
    await setTriggerEnabled(env, bob, trigger.id, true);
    await leaves(bob);
    expect({
      published,
      disabled,
      left: await outcome(startWorkflow(env, invoker, workflow.id, request(3))),
    }).toStrictEqual({
      published: {
        decidedBefore: "stale",
        old: "workflow.start_denied",
        now: "ok",
      },
      disabled: "workflow.start_denied",
      left: "workflow.start_denied",
    });
  });

  it("is enabled by its owner alone while they build the workflow, and stopped by its builders or admins", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const bob = await person("builder");
    const workflow = await workflowOf(ada, 2);
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: bob.userId,
      role: "builder",
    });
    const trigger = await createTriggerResource(env, bob, {
      kind: "webhook",
      workflowId: workflow.id,
      config: await webhookConfig(),
    });
    const tries = {
      adminDisables: await outcome(
        setTriggerEnabled(env, admin, trigger.id, false)
      ),
      ownerOfWorkflowEnables: await outcome(
        setTriggerEnabled(env, ada, trigger.id, true)
      ),
    };
    // Bob, demoted to a user of the workflow, can't undo the disable;
    // unshared, neither.
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: bob.userId,
      role: "user",
    });
    const demoted = {
      enables: await outcome(setTriggerEnabled(env, bob, trigger.id, true)),
    };
    await unshareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: bob.userId,
    });
    const unshared = await outcome(
      setTriggerEnabled(env, bob, trigger.id, true)
    );
    const enabled = await env.DB.prepare(
      "SELECT enabled FROM trigger_resources WHERE id = ?"
    )
      .bind(trigger.id)
      .first<{ enabled: number }>();
    expect({
      tries,
      demoted,
      unshared,
      enabled: enabled?.enabled,
    }).toStrictEqual({
      tries: {
        adminDisables: "ok",
        ownerOfWorkflowEnables: "workflow.trigger_unavailable",
      },
      demoted: { enables: "role.forbidden" },
      unshared: "workflow.resource_unavailable",
      enabled: 0,
    });
  });

  it("keeps the workflow it starts from being deleted only while it may start it, and its owner can stop it", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const bob = await person("builder");
    const workflow = await workflowOf(ada);
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: bob.userId,
      role: "builder",
    });
    const trigger = await createTriggerResource(env, bob, {
      kind: "webhook",
      workflowId: workflow.id,
      config: await webhookConfig(),
    });
    await granted(
      bob,
      admin,
      startsOn({ type: "trigger", triggerId: trigger.id }, workflow.id)
    );
    const bound = await refusal(deleteWorkflowResource(env, ada, workflow.id));
    const events = await allEvents();
    const refused = events.find(
      ({ action, target }) =>
        action === "workflow.delete_refused" && target?.id === workflow.id
    );
    // Ada, the workflow's owner, stops Bob's trigger, then deletes it all.
    await setTriggerEnabled(env, ada, trigger.id, false);
    const whileDisabled = await outcome(
      deleteWorkflowResource(env, ada, workflow.id)
    );
    expect({
      bound,
      audited: refused?.detail,
      whileDisabled,
    }).toMatchObject({
      bound: {
        code: "workflow.resource_bound",
        details: {
          triggers: { ids: [trigger.id], hidden: 0 },
        },
      },
      audited: { triggers: 1, trigger1: trigger.id },
      whileDisabled: "ok",
    });
  });

  // The deletion's guard refuses for a hold that is gone by the time the
  // refusal reads what holds it: tried again, then answered as busy, never
  // as bound by nothing.
  it("deletes a workflow whose hold went while its deletion was refused, and answers busy if it keeps coming back", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const deletion = async (
      around: (deletes: number) => {
        before: boolean | undefined;
        after: boolean | undefined;
      }
    ) => {
      const workflow = await workflowOf(ada);
      const trigger = await createTriggerResource(env, ada, {
        kind: "webhook",
        workflowId: workflow.id,
        config: await webhookConfig(),
      });
      await granted(
        ada,
        admin,
        startsOn({ type: "trigger", triggerId: trigger.id }, workflow.id)
      );
      const enable = async (enabled: boolean | undefined) => {
        if (enabled !== undefined) {
          await env.DB.prepare(
            "UPDATE trigger_resources SET enabled = ? WHERE id = ?"
          )
            .bind(enabled ? 1 : 0, trigger.id)
            .run();
        }
      };
      // Only the deletion's own batches count, those with its guarded
      // update: the audit outbox may drain through the same database.
      const deletions = new WeakSet<D1PreparedStatement>();
      let attempts = 0;
      const racing = new Proxy(env.DB, {
        get: (target, property) => {
          if (property === "prepare") {
            return (query: string) => {
              const statement = target.prepare(query);
              if (
                !/^update "workflow_resources" set "deleted_at"/iu.test(query)
              ) {
                return statement;
              }
              // What a batch gets is the statement bound to its values.
              return new Proxy(statement, {
                get: (prepared, key): unknown =>
                  key === "bind"
                    ? (...values: unknown[]) => {
                        const bound = prepared.bind(...values);
                        deletions.add(bound);
                        return bound;
                      }
                    : Reflect.get(prepared, key),
              });
            };
          }
          if (property === "batch") {
            return async (statements: D1PreparedStatement[]) => {
              if (!statements.some((statement) => deletions.has(statement))) {
                return await target.batch(statements);
              }
              attempts += 1;
              const { before, after } = around(attempts);
              await enable(before);
              const result = await target.batch(statements);
              await enable(after);
              return result;
            };
          }
          const value: unknown = Reflect.get(target, property);
          return typeof value === "function"
            ? (...args: unknown[]): unknown =>
                Reflect.apply(value, target, args)
            : value;
        },
      });
      const answer: unknown = await refusal(
        deleteWorkflowResource({ ...env, DB: racing }, ada, workflow.id)
      );
      const events = await allEvents();
      const about = (action: string) =>
        events.filter(
          (event) => event.action === action && event.target?.id === workflow.id
        );
      const failed =
        typeof answer === "object" && answer !== null ? answer : undefined;
      return {
        deleted:
          failed !== undefined && "code" in failed ? failed.code : answer,
        triggers: triggersIn(failed),
        refused: about("workflow.delete_refused").map(
          ({ detail }) => detail?.reason
        ),
        deletedEvents: about("workflow.deleted").length,
        trigger: trigger.id,
      };
    };

    // Disabled right after the refusal: the second try deletes it.
    const once = await deletion((deletes) => ({
      before: undefined,
      after: deletes === 1 ? false : undefined,
    }));
    // Back before each try, gone after it: refused twice, busy.
    const always = await deletion((deletes) => ({
      before: deletes <= 2 ? true : undefined,
      after: deletes <= 2 ? false : undefined,
    }));
    // Gone after the first try, back for good before the second: bound by
    // it, and named.
    const returned = await deletion((deletes) => ({
      before: deletes === 2 ? true : undefined,
      after: deletes === 1 ? false : undefined,
    }));

    expect({ once, always, returned }).toStrictEqual({
      once: {
        deleted: "ok",
        triggers: undefined,
        refused: [],
        deletedEvents: 1,
        trigger: once.trigger,
      },
      always: {
        deleted: "workflow.resource_busy",
        triggers: undefined,
        refused: ["workflow.resource_busy"],
        deletedEvents: 0,
        trigger: always.trigger,
      },
      returned: {
        deleted: "workflow.resource_bound",
        triggers: { ids: [returned.trigger], hidden: 0 },
        refused: ["workflow.resource_bound"],
        deletedEvents: 0,
        trigger: returned.trigger,
      },
    });
  });

  it("names as many of what keeps a workflow alive as one audit event holds, and counts it all", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    // More triggers that start it than one audit event names.
    const many = 36;
    const triggers = await Promise.all(
      Array.from({ length: many }, async () => {
        const trigger = await webhookTrigger(ada, workflow.id);
        await granted(
          ada,
          admin,
          startsOn({ type: "trigger", triggerId: trigger.id }, workflow.id)
        );
        return trigger.id;
      })
    );
    const bound = await refusal(deleteWorkflowResource(env, ada, workflow.id));
    const events = await allEvents();
    const refused = events.find(
      ({ action, target }) =>
        action === "workflow.delete_refused" && target?.id === workflow.id
    );
    const named = Object.entries(refused?.detail ?? {}).filter(([field]) =>
      /^trigger\d+$/u.test(field)
    );
    expect({
      bound,
      counted: refused?.detail.triggers,
      fields: Object.keys(refused?.detail ?? {}).length,
      named: named.every(([, id]) =>
        triggers.some((trigger) => trigger === String(id))
      ),
    }).toMatchObject({
      bound: {
        code: "workflow.resource_bound",
        details: { triggers: { ids: triggers.toSorted() } },
      },
      counted: many,
      fields: 32,
      named: true,
    });
  });

  it("is created only by the workflow's builders, within a per-person limit, on a live workflow", async () => {
    const ada = await person("builder");
    const reader = await person("builder");
    const workflow = await workflowOf(ada);
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: reader.userId,
      role: "user",
    });
    const byReader = await outcome(webhookTrigger(reader, workflow.id));
    env.TEST_QUOTA_LIMITS = {
      ...configuredLimits,
      triggerResourcesPerPerson: 1,
    };
    let limited: string;
    try {
      await webhookTrigger(ada, workflow.id);
      limited = await outcome(webhookTrigger(ada, workflow.id));
    } finally {
      env.TEST_QUOTA_LIMITS = configuredLimits;
    }
    // A creation racing the workflow's deletion lands nothing.
    const other = await workflowOf(ada);
    const [created, deleted] = await Promise.all([
      outcome(webhookTrigger(ada, other.id)),
      outcome(deleteWorkflowResource(env, ada, other.id)),
    ]);
    const pinning = await env.DB.prepare(
      "SELECT count(*) AS n FROM trigger_resources WHERE workflow_resource_id = ?"
    )
      .bind(other.id)
      .first<{ n: number }>();
    expect({
      byReader,
      limited,
      created,
      deleted,
      pinning: pinning?.n,
    }).toStrictEqual({
      byReader: "role.forbidden",
      limited: "workflow.trigger_limit",
      created: "workflow.resource_unavailable",
      deleted: "ok",
      pinning: 0,
    });
  });
});

const askPermission = async (by: Person, permission: PermissionRequest) =>
  await outcome(requestPermission(env, by, permission, rolesOf(by)));

describe("permissions of independent resources", () => {
  it("are asked for only by a subject's builders, and only for what it can use", async () => {
    const ada = await person("builder");
    const bob = await person("builder");
    const workflow = await workflowOf(ada);
    const trigger = await createTriggerResource(env, ada, {
      kind: "webhook",
      workflowId: workflow.id,
      config: await webhookConfig(),
    });
    const subject = { type: "workflow", workflowId: workflow.id } as const;
    expect({
      // Bob builds neither: as if neither existed.
      notBuilder: await askPermission(bob, startsOn(subject, workflow.id)),
      notInWorkflow: await askPermission(
        bob,
        startsOn(
          { type: "agent", agentId: agentIdSchema.parse("agent-x") },
          workflow.id
        )
      ),
      triggerReads: await askPermission(ada, {
        subject: { type: "trigger", triggerId: trigger.id },
        object: { type: "workflow", workflowId: workflow.id },
        actions: ["read"],
        binding: "READS",
      }),
      triggerConnects: await askPermission(ada, {
        subject: { type: "trigger", triggerId: trigger.id },
        object: { type: "connection", connectionId: "connection-mail" },
        actions: ["mail.send"],
        binding: "MAIL",
      }),
      triggerPlatform: await askPermission(ada, {
        subject: { type: "trigger", triggerId: trigger.id },
        object: { type: "platform" },
        actions: ["brain"],
        binding: "BRAIN",
      }),
    }).toStrictEqual({
      notBuilder: "workflow.resource_unavailable",
      notInWorkflow: "workflow.resource_unavailable",
      triggerReads: "permission.invalid",
      triggerConnects: "permission.invalid",
      triggerPlatform: "permission.invalid",
    });
  });

  it("are listed only to those with a role in the workflow they name, and audited by its ID", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const bob = await person("builder");
    const workflow = await workflowOf(ada);
    const id = await granted(
      ada,
      admin,
      startsOn(
        { type: "agent", agentId: agentIdSchema.parse(`agent-${unique()}`) },
        workflow.id
      )
    );
    const listedTo = async (who: Person) => {
      const listed = await permissionsOpenTo(env, who);
      return listed.some((permission) => permission.id === id);
    };
    const events = await allEvents();
    const grantEvent = events.find(
      ({ action, target }) =>
        action === "permission.granted" && target?.id === id
    );
    expect({
      ada: await listedTo(ada),
      bob: await listedTo(bob),
      detail: grantEvent?.detail.workflowId,
    }).toStrictEqual({ ada: true, bob: false, detail: workflow.id });
  });

  it("are listed with each workflow's role asked once, however many of its permissions there are", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const agentGrant = async () =>
      await granted(
        ada,
        admin,
        startsOn(
          { type: "agent", agentId: agentIdSchema.parse(`agent-${unique()}`) },
          workflow.id
        )
      );
    // How many statements one listing of Ada's sends to the database.
    const readsOfListing = async () => {
      let reads = 0;
      const counting: D1Database = new Proxy(env.DB, {
        get: (target, name): unknown => {
          const value: unknown = Reflect.get(target, name);
          if (name === "prepare" && typeof value === "function") {
            return (query: string): unknown => {
              reads += 1;
              return Reflect.apply(value, target, [query]);
            };
          }
          return typeof value === "function"
            ? (...args: unknown[]): unknown =>
                Reflect.apply(value, target, args)
            : value;
        },
      });
      await permissionsOpenTo({ ...env, DB: counting }, ada);
      return reads;
    };
    await agentGrant();
    const few = await readsOfListing();
    await Promise.all(Array.from({ length: 12 }, agentGrant));
    await expect(readsOfListing()).resolves.toBe(few);
  });
});

/** Workflow `id`'s policy generation, as stored. */
const generationOf = async (id: string): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT policy_generation AS generation FROM workflow_resources WHERE id = ?"
  )
    .bind(id)
    .first<{ generation: number }>();
  return row?.generation ?? 0;
};

describe("what code and triggers may learn and name", () => {
  it("tells code without a grant nothing of which workflows or versions exist", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const agent = `agent-${unique()}`;
    const invoker = agentOf(ada.userId, agent);
    const before = await Promise.all([
      outcome(startWorkflow(env, invoker, crypto.randomUUID(), request())),
      outcome(startWorkflow(env, invoker, workflow.id, request(9))),
      outcome(startWorkflow(env, invoker, "not a workflow ID", request())),
    ]);
    await granted(
      ada,
      admin,
      startsOn(
        { type: "agent", agentId: agentIdSchema.parse(agent) },
        workflow.id
      )
    );
    expect({
      before,
      grantedButMissing: await outcome(
        startWorkflow(env, invoker, workflow.id, request(9))
      ),
    }).toStrictEqual({
      before: [
        "workflow.start_denied",
        "workflow.start_denied",
        "workflow.start_denied",
      ],
      grantedButMissing: "workflow.start_denied",
    });
  });

  it("moves the workflow's policy generation with each grant and revocation on it", async () => {
    const admin = await person("admin");
    const ada = await person("builder");
    const workflow = await workflowOf(ada);
    const start = await generationOf(workflow.id);
    const id = await granted(
      ada,
      admin,
      startsOn(
        { type: "agent", agentId: agentIdSchema.parse(`agent-${unique()}`) },
        workflow.id
      )
    );
    const afterGrant = await generationOf(workflow.id);
    await revokePermission(env, admin, id);
    const afterRevoke = await generationOf(workflow.id);
    // Revoking it again changes nothing, so refuses no start decided since.
    await revokePermission(env, admin, id);
    const afterNothing = await generationOf(workflow.id);
    expect([
      afterGrant - start,
      afterRevoke - afterGrant,
      afterNothing - afterRevoke,
    ]).toStrictEqual([1, 1, 0]);
  });

  it("lets nobody name a workflow subject they don't build, a store hold a grant, or a trigger do more than start its workflow and hear its own connection", async () => {
    const ada = await person("builder");
    const bob = await person("builder");
    const theirs = await workflowOf(ada);
    const shared = await workflowOf(ada);
    await shareWorkflowResource(env, ada, shared.id, {
      type: "person",
      id: bob.userId,
      role: "user",
    });
    const store = await storeOfNewApp(env, ada);
    const trigger = await createTriggerResource(env, ada, {
      kind: "webhook",
      workflowId: theirs.id,
      config: await webhookConfig(),
    });
    // A trigger reaches nothing but a start, and a connector trigger its
    // own connection: said as such, not as what else it named.
    const triggerWrites: unknown = await refusal(
      requestPermission(
        env,
        ada,
        {
          subject: { type: "trigger", triggerId: trigger.id },
          // Following a workflow's runs: not a start.
          object: { type: "workflow", workflowId: shared.id },
          actions: ["read"],
          binding: "NOTES",
        },
        rolesOf(ada)
      )
    );
    expect({
      // Bob has a role in the object, none in the subject.
      subjectNotBuilt: await askPermission(
        bob,
        startsOn({ type: "workflow", workflowId: theirs.id }, shared.id)
      ),
      // A store is no subject: it is its App's, and holds no grant.
      storeStarts: await outcome(
        requestPermission(
          env,
          ada,
          {
            ...startsOn({ type: "workflow", workflowId: theirs.id }, shared.id),
            subject: { type: "store", storeId: store },
          },
          rolesOf(ada)
        )
      ),
      triggerElsewhere: await askPermission(
        ada,
        startsOn({ type: "trigger", triggerId: trigger.id }, shared.id)
      ),
      // Not a connector trigger: it hears no connection.
      systemHears: await askPermission(ada, {
        subject: { type: "trigger", triggerId: trigger.id },
        object: {
          type: "connection",
          connectionId: connectionIdSchema.parse("connection-outlook"),
        },
        actions: ["mail.list"],
        binding: "OUTLOOK",
      }),
      triggerWrites:
        typeof triggerWrites === "object" &&
        triggerWrites !== null &&
        "details" in triggerWrites
          ? triggerWrites.details
          : triggerWrites,
    }).toStrictEqual({
      subjectNotBuilt: "workflow.resource_unavailable",
      storeStarts: "permission.invalid",
      triggerElsewhere: "permission.invalid",
      systemHears: "permission.invalid",
      triggerWrites: {
        issues: [
          "object: A trigger only starts a workflow, or hears its connection's events.",
        ],
      },
    });
  });
});
