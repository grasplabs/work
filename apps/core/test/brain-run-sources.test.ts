import { personalBrainOf, recallBudgetMax } from "@grasp-os/brain/contract";
import type { AuditEvent } from "@grasp-os/shared/audit";
import type { AuditFilter } from "@grasp-os/shared/audit-log";
import type { ConnectionAudience } from "@grasp-os/shared/connection-audience";
import {
  connectionAccessMax,
  connectionOwnersMax,
} from "@grasp-os/shared/connections";
import type { ConnectionOwner } from "@grasp-os/shared/connections";
import type { Authority } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  readableWorkflows,
  runsWithReadableSources,
} from "../src/apps/provenance.ts";
import { revokeRelease } from "../src/apps/versions/release-retention.ts";
import { memberOf } from "../src/auth/identity.ts";
import { organizationId } from "../src/auth/membership-sql.ts";
import {
  addSource,
  eraseSource,
  listSourcesAs,
  listVersionsAs,
  ownBrainExport,
  ownBrainExportFile,
  personalSourceAccess,
  startOwnBrainExport,
  readableVersionsAs,
  readSourceVersionAs,
  recallAs,
  versionChangeAs,
  workBrain,
} from "../src/brain/index.ts";
import type { Producers, SourceRef } from "../src/brain/index.ts";
import { runRemovalsMax, runSource } from "../src/brain/origins.ts";
import { withheldRunsOf } from "../src/brain/run-access.ts";
import { removeLostRunSources } from "../src/brain/run-sources.ts";
import { producersOf, relayHandOvers } from "../src/brain/source-producers.ts";
import { drainAuditOutboxes } from "../src/clock/audit-drains.ts";
import { setConnectionAudience } from "../src/connections/audiences.ts";
import {
  auditOutboxRejected,
  teamMembers,
  teams,
} from "../src/db/core/schema.ts";
import { revokePermission } from "../src/permissions/permissions.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import { deleteWorkflowResource } from "../src/workflows/deletion.ts";
import {
  shareWorkflowResource,
  unshareWorkflowResource,
} from "../src/workflows/members.ts";
import { resourceRunFor } from "../src/workflows/resource-runs.ts";
import { appWorkflowStarts } from "../src/workflows/start-intents.ts";
import { boundIn, definedWith, withFiles } from "./app-definitions.ts";
import { commitDefined } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { sourcesAs } from "./brain-surfaces/sources.ts";
import { ownAlarmRun } from "./brain-worked.ts";
import { mockIdp } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { objectIn } from "./loaded-object.ts";
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import { loggedNowAndLater } from "./owed-erasures.ts";
import { person, seal } from "./sealed-apps.ts";
import { files, requestsApp } from "./sealed-workflow-starts-harness.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { storedGrant } from "./stored-grants.ts";
import { joinTeam, leaveTeam, newTeam } from "./teams.ts";
import { connectDb } from "./test-env.ts";
import { idleStep } from "./workflow-publishing.ts";
import {
  builder,
  definitionOf,
  ended,
  oldStarts,
  published,
  start,
} from "./workflow-resource-runs-harness.ts";

// A person's run results leave use in the Brain once they lose the
// workflow (GRA-1829 option 2, built in GRA-1816; the threat model is on
// GRA-1816), through core's real boundaries: a run that ended, handed over
// as core's clock does, then the role lost through core's own writes, and
// the clock's task. From the threat model:
//
// - Someone who lost the workflow keeps recalling what their runs
//   returned: from the task on, their recall, version reads and history
//   answer as for a run never handed over, while the run page refuses them.
// - Someone who keeps the role loses nothing.
// - A run that ends after the loss is handed over after all; one whose
//   hand-over read the role before the loss lands after the removal.
// - Regaining the role brings old results back.
// - A cut-off at any step leaves the removal undone or unaudited, or
//   audits it twice.

const idp = mockIdp();

/** A word nothing else holds. */
const word = (): string => `w${crypto.randomUUID().replaceAll("-", "")}`;

/** The clock's time for the Brain's ticks here: only forward. */
const clock = { at: Date.now() };

/** A tick's time, never before the last. */
const later = (): Date => {
  clock.at = Math.max(clock.at + 1, Date.now());
  return new Date(clock.at);
};

/** Hands over what changed, as core's clock does: drain, relay, a tick. */
const handOverNow = async (
  producers: Producers = producersOf(env)
): Promise<void> => {
  await drainAuditOutboxes(env);
  await relayHandOvers(env);
  await workBrain(env, later(), producers);
};

type Person = Awaited<ReturnType<typeof builder>>;

/** A workflow `owner` publishes, returning `text`, shared with `users` as users. */
const sharedWorkflow = async (
  owner: Person,
  text: string,
  ...users: Person[]
): Promise<string> => {
  const workflow = await published(
    owner,
    definitionOf([idleStep], { value: { status: text } })
  );
  for (const user of users) {
    // oxlint-disable-next-line no-await-in-loop -- one share at a time
    await shareWorkflowResource(env, owner, workflow.id, {
      type: "person",
      id: user.userId,
      role: "user",
    });
  }
  return workflow.id;
};

/** A run of workflow `id` that `by` started and that ended: its id. */
const endedRun = async (by: Person, id: string): Promise<string> => {
  const { runId } = await start(by, id);
  await ended(by, id, runId);
  return runId ?? "";
};

/** Stops sharing workflow `id` with `user`, as its owner. */
const unshared = async (owner: Person, id: string, user: Person) => {
  await unshareWorkflowResource(env, owner, id, {
    type: "person",
    id: user.userId,
  });
};

/** Whether `personId` recalls run `runId`'s source for `question`. */
const recalls = async (
  personId: string,
  question: string,
  runId: string
): Promise<boolean> => {
  const { items } = await recallAs(env, personId, {
    question,
    budget: { tokens: recallBudgetMax },
    personal: true,
  });
  return items.some(
    ({ source }) => source.producer === "run" && source.id === runId
  );
};

/** What a read answered: its value, or its error's message. */
const answerOf = async (read: () => Promise<unknown>): Promise<string> => {
  try {
    return JSON.stringify(await read());
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

/**
 * What `personId` gets of run `runId`'s source's version and history,
 * each "as never handed over" when it answers as a run nobody handed over
 * does, else what it answered.
 */
const readsOf = async (personId: string, runId: string) => {
  const never = runSource(crypto.randomUUID());
  const asNever = async (
    read: (source: SourceRef) => Promise<unknown>
  ): Promise<string> => {
    const got = await answerOf(async () => await read(runSource(runId)));
    const missing = await answerOf(async () => await read(never));
    return got === missing ? "as never handed over" : got;
  };
  return {
    version: await asNever(
      async (source) =>
        await readSourceVersionAs(env, personId, { source, version: 1 })
    ),
    changes: await asNever(
      async (source) =>
        await versionChangeAs(env, personId, { source, version: 1 })
    ),
    history: await asNever(
      async (source) => await listVersionsAs(env, personId, { source })
    ),
  };
};

const neverHandedOver = {
  version: "as never handed over",
  history: "as never handed over",
  changes: "as never handed over",
};

/** The removals recorded for workflow `id`: each one's detail and time. */
const removalsOf = async (id: string) => {
  const logged = await allEvents();
  return logged
    .filter(
      ({ action, target }) =>
        action === "brain.run_sources.removed" && target?.id === id
    )
    .map(({ detail, at, actor }) => ({ detail, at, actor }));
};

/** The details of the removals recorded for workflow `id`. */
const removedOf = async (id: string) => {
  const removals = await removalsOf(id);
  return removals.map(({ detail }) => detail);
};

/** How many removals were recorded for workflow `id`. */
const removalCountOf = async (id: string): Promise<number> => {
  const removals = await removalsOf(id);
  return removals.length;
};

/** When `personId`'s run sources of workflow `id` were last revoked, as stored. */
const revokedAtOf = async (personId: string, id: string) => {
  const row = await env.DB.prepare(
    "SELECT revoked_at AS revokedAt FROM brain_run_sources WHERE person_id = ? AND workflow_id = ?"
  )
    .bind(personId, id)
    .first<{ revokedAt: number }>();
  return row === null ? null : new Date(row.revokedAt).toISOString();
};

/** How the hand-over of run `id` ended in the log, with its reason. */
const endingsFor = async (id: string): Promise<string[]> => {
  const logged: AuditEvent[] = await allEvents();
  return logged
    .filter(
      ({ action, target }) =>
        action.startsWith("brain.source.") &&
        action !== "brain.source.handover_started" &&
        target?.id === id
    )
    .map(({ action, detail }) =>
      typeof detail.reason === "string" ? `${action}:${detail.reason}` : action
    );
};

/** How many events the drain set aside as rejected (a conflict, say). */
const rejectedCount = async (): Promise<number> => {
  const rows = await drizzle(env.DB).select().from(auditOutboxRejected);
  return rows.length;
};

/** The row core keeps of `personId`'s run sources of workflow `id`. */
const rowOf = async (personId: string, id: string) =>
  await env.DB.prepare(
    "SELECT in_use AS inUse, removal_owed AS owed, runs FROM brain_run_sources WHERE person_id = ? AND workflow_id = ?"
  )
    .bind(personId, id)
    .first<{ inUse: number; owed: number; runs: number | null }>();

/** `target`'s `property`, a method called on `target` itself. */
const forwarded = (target: object, property: string | symbol): unknown => {
  const value: unknown = Reflect.get(target, property);
  if (typeof value !== "function") {
    return value;
  }
  return (...args: unknown[]): unknown => {
    const result: unknown = Reflect.apply(value, target, args);
    return result;
  };
};

/**
 * The Brain's store binding, its removals recorded (the keys of each call,
 * in order) and every one after the first `through` failing, as a store
 * that goes out of reach part-way.
 */
const removalsFailingAfter = (
  through: number
): { binding: Env["BRAIN_STORE"]; calls: string[][] } => {
  const calls: string[][] = [];
  const stubOf = (stub: object): object =>
    new Proxy(stub, {
      get: (target, property) => {
        if (property !== "removeSources") {
          return forwarded(target, property);
        }
        return async (request: { sources: string[] }) => {
          if (calls.length >= through) {
            await Promise.resolve();
            throw new Error("The Brain is out of reach");
          }
          calls.push(request.sources);
          const removeSources: unknown = Reflect.get(target, property);
          if (typeof removeSources !== "function") {
            throw new TypeError("The store removes nothing");
          }
          await Reflect.apply(removeSources, target, [request]);
        };
      },
    });
  const namespaceOf = (namespace: Env["BRAIN_STORE"]): Env["BRAIN_STORE"] =>
    new Proxy(namespace, {
      get: (target, property) => {
        if (property === "jurisdiction") {
          return (jurisdiction: DurableObjectJurisdiction) =>
            namespaceOf(target.jurisdiction(jurisdiction));
        }
        if (property === "getByName") {
          return (name: string) => stubOf(target.getByName(name));
        }
        return forwarded(target, property);
      },
    });
  return { binding: namespaceOf(env.BRAIN_STORE), calls };
};

/**
 * The Brain's store binding, `personId`'s own store refusing every call, as
 * one person's store out of reach while everyone else's answers.
 */
const storeOfRefusing = (personId: string): Env["BRAIN_STORE"] => {
  const refusing = new Proxy(
    {},
    {
      get: () => async () => {
        await Promise.resolve();
        throw new Error("This person's store is out of reach");
      },
    }
  );
  const namespaceOf = (namespace: Env["BRAIN_STORE"]): Env["BRAIN_STORE"] =>
    new Proxy(namespace, {
      get: (target, property) => {
        if (property === "jurisdiction") {
          return (jurisdiction: DurableObjectJurisdiction) =>
            namespaceOf(target.jurisdiction(jurisdiction));
        }
        if (property === "getByName") {
          return (name: string) =>
            name.endsWith(personId) ? refusing : target.getByName(name);
        }
        return forwarded(target, property);
      },
    });
  return namespaceOf(env.BRAIN_STORE);
};

/** The Brain's store binding, every removal failing, as a store out of reach. */
const removalsFailing = (): Env["BRAIN_STORE"] =>
  removalsFailingAfter(0).binding;

/**
 * `count` more runs of run `runId`'s person and workflow, created when it
 * was, each with its own start receipt, as so many runs that ended would
 * be: copied row by row from it, a new ID each. Their IDs.
 */
const copiesOf = async (runId: string, count: number): Promise<string[]> => {
  const ids = Array.from({ length: count }, () => crypto.randomUUID());
  const copy = async (table: string, fresh: readonly string[]) => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM pragma_table_info(?)"
    )
      .bind(table)
      .all<{ name: string }>();
    const columns = results.map(({ name }) => name);
    const values = columns.map((name) =>
      fresh.includes(name) ? "ids.value" : `copied.${name}`
    );
    return env.DB.prepare(
      `INSERT INTO ${table} (${columns.join(", ")})
      SELECT ${values.join(", ")} FROM ${table} AS copied, json_each(?) AS ids
      WHERE copied.id = ?`
    ).bind(JSON.stringify(ids), runId);
  };
  await env.DB.batch([
    await copy("workflow_start_receipts", ["id", "idempotency_key"]),
    await copy("workflow_resource_runs", ["id"]),
  ]);
  return ids;
};

/** A lookup of connections' owners to hold, and whether it is held. */
interface OwnersGate {
  armed: boolean;
  held: boolean;
  released: boolean;
}

/** Interleave a change with a real Connect read. */
const withOwnerLookup = (
  lookup: (ids: string[]) => Promise<ConnectionOwner[]>
): Env["CONNECT"] =>
  new Proxy(env.CONNECT, {
    get: (target, name): unknown =>
      name === "connectionOwners" ? lookup : Reflect.get(target, name),
  });

/** Hold just the first owner lookup until the competing change commits. */
const ownersHeld = (gate: OwnersGate): Env["CONNECT"] =>
  withOwnerLookup(async (ids) => {
    if (gate.armed) {
      gate.armed = false;
      gate.held = true;
      while (!gate.released) {
        // oxlint-disable-next-line no-await-in-loop -- until the competing change commits
        await scheduler.wait(10);
      }
    }
    return await env.CONNECT.connectionOwners(ids);
  });

/** `personId`'s own store, asking connect through `ownersHeld(gate)`. */
const holdNextOwners = async (
  personId: string,
  gate: OwnersGate
): Promise<void> => {
  await runInDurableObject(
    inJurisdiction(env, env.BRAIN_STORE).getByName(`person:${personId}`),
    (instance) => {
      Reflect.set(
        objectIn(instance),
        "personalAccess",
        personalSourceAccess({ ...env, CONNECT: ownersHeld(gate) })
      );
    }
  );
};

/** A source that every reader of workflow `id` can use. */
const grantSharedMail = async (id: string): Promise<void> => {
  const mail = await appConnection([], mailWithSearch, {
    audience: "everyone",
  });
  await storedGrant(
    { type: "workflow", id },
    { type: "connection", id: mail.id },
    ["mail.search"],
    "MAIL"
  );
};

/** Shared connections everyone can read, granted to one workflow. */
const grantSharedConnections = async (workflow: string, count: number) => {
  const ids = Array.from({ length: count }, () => crypto.randomUUID());
  const connections = JSON.stringify(ids);
  // Storage is shared within this file. Leaving these audiences open
  // would exceed the group limit on later Brain reads.
  onTestFinished(async () => {
    await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM permissions WHERE id IN (SELECT value FROM json_each(?))"
      ).bind(connections),
      env.DB.prepare(
        "DELETE FROM connection_brain_audiences WHERE connection_id IN (SELECT value FROM json_each(?))"
      ).bind(connections),
    ]);
    await connectDb()
      .prepare(
        "DELETE FROM connections WHERE id IN (SELECT value FROM json_each(?))"
      )
      .bind(connections)
      .run();
  });
  await connectDb()
    .prepare(
      `INSERT INTO connections (id, provider, scope, status, server_kind, server, created_at, updated_at)
     SELECT value, 'microsoft', 'shared', 'active', 'native', 'microsoft-365', 0, 0 FROM json_each(?)`
    )
    .bind(connections)
    .run();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO connection_brain_audiences (connection_id, team_id, changed_by, changed_at)
       SELECT value, NULL, 'test', 0 FROM json_each(?)`
    ).bind(connections),
    env.DB.prepare(
      `INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id, actions, binding, status, requested_by, requested_at, granted_by, granted_at)
       SELECT value, 'workflow', ?, 'connection', value, '["mail.search"]', 'MAIL_' || key, 'active', 'test', 0, 'test', 0 FROM json_each(?)`
    ).bind(workflow, connections),
  ]);
  return ids;
};

/** Sets connection `connectionId`'s status, as connect keeps it. */
const setStatus = async (
  connectionId: string,
  status: "active" | "needs_reauth"
): Promise<void> => {
  await connectDb()
    .prepare("UPDATE connections SET status = ? WHERE id = ?")
    .bind(status, connectionId)
    .run();
};

/** What `personId`'s own store has of run `runId`'s key. */
const keyStateOf = async (personId: string, runId: string) =>
  await personalBrainOf(
    inJurisdiction(env, env.BRAIN_STORE),
    personId
  ).keyState(`run:${runId}`);

/**
 * Core's database, its next batch that clears a removal owed failing
 * (`lost`: committed, then its answer lost), as D1 out of reach.
 */
const completionFailing = (how: "failed" | "lost"): D1Database => {
  let armed = false;
  let done = false;
  const real = env.DB;
  return {
    prepare: (query) => {
      armed ||= !done && /^update "brain_run_sources"/iu.test(query);
      return real.prepare(query);
    },
    batch: async <T>(statements: D1PreparedStatement[]) => {
      if (!armed) {
        return await real.batch<T>(statements);
      }
      armed = false;
      done = true;
      if (how === "failed") {
        throw new Error("D1 is out of reach");
      }
      await real.batch<T>(statements);
      throw new Error("The answer was lost");
    },
    exec: async (query) => await real.exec(query),
    // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
    dump: async () => await real.dump(),
    withSession: (constraint) => real.withSession(constraint),
  };
};

/**
 * An App of `owner`'s that starts workflow `workflowId`, granted by
 * `admin`, used by `user`, who holds no role in the workflow: `start`
 * starts a run for `user` as the App's code does, and answers its ID.
 */
const appStartingFor = async (
  owner: Identity,
  admin: Identity,
  workflowId: string,
  user: Identity
) => {
  const fixture = await requestsApp(admin, [user], workflowId, owner);
  const authority: Authority = {
    subject: { type: "app", appId: fixture.app },
    onBehalfOf: user.userId,
    mode: "interactive",
    appVersion: 1,
  };
  return {
    ...fixture,
    start: async (): Promise<string> => {
      const { runId } = await appWorkflowStarts(env, authority, null).start(
        "followUp",
        { who: "Ada" },
        unique()
      );
      if (runId === null) {
        throw new Error("The start admitted no run");
      }
      return runId;
    },
  };
};

/** Waits until core's record of run `runId` says it ended. */
const endedInRecords = async (runId: string): Promise<void> => {
  await vi.waitFor(
    async () => {
      const row = await env.DB.prepare(
        "SELECT ended_at AS endedAt FROM workflow_resource_runs WHERE id = ?"
      )
        .bind(runId)
        .first<{ endedAt: number | null }>();
      expect(row?.endedAt, "the run never ended").not.toBeNull();
    },
    { timeout: 30_000, interval: 100 }
  );
};

/**
 * Core's producers, losing `user` workflow `id`'s role and running the
 * clock's task between the attempt at run `runId` reading the run (the
 * role still held) and its add. Says whether it ran.
 */
const losingMidway = (
  owner: Person,
  id: string,
  user: Person,
  runId: string
): { producers: Producers; raced: () => boolean } => {
  const core = producersOf(env);
  let raced = false;
  return {
    raced: () => raced,
    producers: {
      attempt: async (sources) => {
        const page = await core.attempt(sources);
        if (sources.some((source) => source.id === runId) && !raced) {
          raced = true;
          await unshared(owner, id, user);
          await removeLostRunSources(env);
        }
        return page;
      },
    },
  };
};

describe("a person's run results once they lose the workflow", () => {
  it("are recalled, read and listed in history as never handed over, from the clock's next task, while the run page refuses them, and recorded once", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const runId = await endedRun(user, id);
    await handOverNow();
    const before = {
      recalls: await recalls(user.userId, secret, runId),
      reads: await readsOf(user.userId, runId),
    };

    await unshared(owner, id, user);
    const page = await outcome(resourceRunFor(env, user, id, runId));
    await removeLostRunSources(env);

    expect({
      before: {
        recalls: before.recalls,
        readsAsNever: before.reads.version === neverHandedOver.version,
      },
      page,
      after: {
        recalls: await recalls(user.userId, secret, runId),
        reads: await readsOf(user.userId, runId),
      },
      removals: await removalsOf(id),
    }).toStrictEqual({
      before: { recalls: true, readsAsNever: false },
      page: "workflow.resource_unavailable",
      after: { recalls: false, reads: neverHandedOver },
      // Its time the revocation's, as core stored it.
      removals: [
        {
          detail: { personId: user.userId, runs: 1 },
          at: await revokedAtOf(user.userId, id),
          actor: { type: "system" },
        },
      ],
    });
  });

  it("leave someone who keeps the role, and the workflow's owner, with theirs", async () => {
    const [owner, leaving, staying] = await Promise.all([
      builder(),
      builder("user"),
      builder("user"),
    ]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, leaving, staying);
    const [leavingRun, stayingRun, ownerRun] = await Promise.all([
      endedRun(leaving, id),
      endedRun(staying, id),
      endedRun(owner, id),
    ]);
    await handOverNow();

    await unshared(owner, id, leaving);
    await removeLostRunSources(env);

    expect({
      leaving: await recalls(leaving.userId, secret, leavingRun),
      staying: await recalls(staying.userId, secret, stayingRun),
      owner: await recalls(owner.userId, secret, ownerRun),
      removed: await removedOf(id),
    }).toStrictEqual({
      leaving: false,
      staying: true,
      owner: true,
      removed: [{ personId: leaving.userId, runs: 1 }],
    });
  });

  it("are taken out of use once they leave the team it is shared with, though the change itself told no one", async () => {
    const [owner, leaving, staying] = await Promise.all([
      builder(),
      builder("user"),
      builder("user"),
    ]);
    const teamId = crypto.randomUUID();
    await drizzle(env.DB)
      .insert(teams)
      .values({
        id: teamId,
        name: `Team ${teamId}`,
        organizationId,
        createdAt: new Date(),
      });
    await drizzle(env.DB)
      .insert(teamMembers)
      .values(
        [leaving, staying].map(({ userId }) => ({
          id: crypto.randomUUID(),
          teamId,
          userId,
          createdAt: new Date(),
        }))
      );
    const secret = word();
    const id = await sharedWorkflow(owner, secret);
    await shareWorkflowResource(env, owner, id, {
      type: "team",
      id: teamId,
      role: "user",
    });
    // Each as their membership is read now, their team among it.
    const [leavingRun, stayingRun] = await Promise.all(
      [leaving, staying].map(async ({ userId }) => {
        const now = await memberOf(env, userId);
        if (now === undefined) {
          throw new Error("Not a member");
        }
        return await endedRun(now, id);
      })
    );
    await handOverNow();

    // Straight in the table, as Better Auth's own batch leaves it: no
    // statement of core's beside it.
    await drizzle(env.DB)
      .delete(teamMembers)
      .where(
        and(
          eq(teamMembers.teamId, teamId),
          eq(teamMembers.userId, leaving.userId)
        )
      );
    await removeLostRunSources(env);

    expect({
      leaving: await recalls(leaving.userId, secret, leavingRun ?? ""),
      staying: await recalls(staying.userId, secret, stayingRun ?? ""),
      removed: await removedOf(id),
    }).toStrictEqual({
      leaving: false,
      staying: true,
      removed: [{ personId: leaving.userId, runs: 1 }],
    });
  });

  it("are all taken out of use once the workflow is deleted, its owner's included", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const [userRun, ownerRun] = await Promise.all([
      endedRun(user, id),
      endedRun(owner, id),
    ]);
    await handOverNow();

    await deleteWorkflowResource(env, owner, id);
    await removeLostRunSources(env);
    const removed = await removedOf(id);

    expect({
      user: await recalls(user.userId, secret, userRun),
      owner: await recalls(owner.userId, secret, ownerRun),
      removed: removed
        .map(({ personId, runs }) => `${String(personId)}:${String(runs)}`)
        .toSorted(),
    }).toStrictEqual({
      user: false,
      owner: false,
      removed: [`${owner.userId}:1`, `${user.userId}:1`].toSorted(),
    });
  });

  it("stay out of use when the role comes back, while a new run's result is recalled", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const oldRun = await endedRun(user, id);
    await handOverNow();
    await unshared(owner, id, user);
    await removeLostRunSources(env);

    await shareWorkflowResource(env, owner, id, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    const newRun = await endedRun(user, id);
    await handOverNow();
    // Another task with the role held: nothing more leaves use.
    await removeLostRunSources(env);

    expect({
      old: await recalls(user.userId, secret, oldRun),
      oldReads: await readsOf(user.userId, oldRun),
      new: await recalls(user.userId, secret, newRun),
      removals: await removalCountOf(id),
    }).toStrictEqual({
      old: false,
      oldReads: neverHandedOver,
      new: true,
      removals: 1,
    });
  });

  it("are never handed over for a run that ended after the loss", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const runId = await endedRun(user, id);

    await unshared(owner, id, user);
    await handOverNow();
    await removeLostRunSources(env);

    expect({
      endings: await endingsFor(runId),
      recalls: await recalls(user.userId, secret, runId),
      // Nothing of theirs was ever in use: nothing to take out of use.
      row: await rowOf(user.userId, id),
      removals: await removalsOf(id),
    }).toStrictEqual({
      endings: ["brain.source.handover_skipped:no_role"],
      recalls: false,
      row: null,
      removals: [],
    });
  });

  it("refuse a hand-over that read the role before the loss and lands after the removal", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const earlierRun = await endedRun(user, id);
    await handOverNow();
    const lateRun = await endedRun(user, id);
    const losing = losingMidway(owner, id, user, lateRun);

    await handOverNow(losing.producers);

    expect({
      raced: losing.raced(),
      endings: await endingsFor(lateRun),
      recalls: [
        await recalls(user.userId, secret, earlierRun),
        await recalls(user.userId, secret, lateRun),
      ],
      reads: await readsOf(user.userId, lateRun),
    }).toStrictEqual({
      raced: true,
      endings: ["brain.source.handover_refused:removed"],
      recalls: [false, false],
      reads: neverHandedOver,
    });
  });

  it("take a first run's result that lands after the loss out of use at the next task", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const runId = await endedRun(user, id);
    // Nothing of theirs is in use yet when they lose the role: the task
    // midway has nothing to take out of use, and the add lands.
    const losing = losingMidway(owner, id, user, runId);
    await handOverNow(losing.producers);
    const landed = await endingsFor(runId);

    await removeLostRunSources(env);

    expect({
      raced: losing.raced(),
      landed,
      recalls: await recalls(user.userId, secret, runId),
      reads: await readsOf(user.userId, runId),
      removals: await removedOf(id),
    }).toStrictEqual({
      raced: true,
      landed: ["brain.source.handed_over"],
      recalls: false,
      reads: neverHandedOver,
      removals: [{ personId: user.userId, runs: 1 }],
    });
  });

  it("are taken out of use by the next task after the Brain was out of reach, recorded once", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const runId = await endedRun(user, id);
    await handOverNow();
    await unshared(owner, id, user);

    await removeLostRunSources({ ...env, BRAIN_STORE: removalsFailing() });
    const whileOut = {
      row: await rowOf(user.userId, id),
      removals: await removalsOf(id),
    };
    const logged = await loggedNowAndLater(
      "brain.run_sources.removal_owed",
      { workflowId: id },
      async () => {
        await removeLostRunSources({ ...env, BRAIN_STORE: removalsFailing() });
      }
    );
    await removeLostRunSources(env);

    expect({
      whileOut,
      logged,
      recalls: await recalls(user.userId, secret, runId),
      row: await rowOf(user.userId, id),
      removals: await removedOf(id),
    }).toStrictEqual({
      logged: { now: ["warn"], later: ["error"] },
      whileOut: { row: { inUse: 0, owed: 1, runs: 1 }, removals: [] },
      recalls: false,
      row: { inUse: 0, owed: 0, runs: 1 },
      removals: [{ personId: user.userId, runs: 1 }],
    });
  });

  it("are recorded exactly once when the record of the removal failed, or its answer was lost, and the next task completes it after a drain", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const ids = await Promise.all(
      (["failed", "lost"] as const).map(async (how) => {
        const id = await sharedWorkflow(owner, word(), user);
        await endedRun(user, id);
        return { how, id };
      })
    );
    await handOverNow();
    const rejectedBefore = await rejectedCount();

    for (const { how, id } of ids) {
      // oxlint-disable-next-line no-await-in-loop -- one cut-off at a time
      await unshared(owner, id, user);
      // oxlint-disable-next-line no-await-in-loop -- one cut-off at a time
      await removeLostRunSources({ ...env, DB: completionFailing(how) });
    }
    // The log takes what was stored before the next task stores it again.
    await drainAuditOutboxes(env);
    await removeLostRunSources(env);
    await removeLostRunSources(env);

    expect({
      removals: await Promise.all(
        ids.map(async ({ id }) => await removalCountOf(id))
      ),
      rows: await Promise.all(
        ids.map(async ({ id }) => await rowOf(user.userId, id))
      ),
      rejected: (await rejectedCount()) - rejectedBefore,
    }).toStrictEqual({
      removals: [1, 1],
      rows: [
        { inUse: 0, owed: 0, runs: 1 },
        { inUse: 0, owed: 0, runs: 1 },
      ],
      rejected: 0,
    });
  });

  it("are marked again only once an earlier removal of theirs is complete, each loss recorded once", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const firstRun = await endedRun(user, id);
    await handOverNow();
    await unshared(owner, id, user);
    // The first loss stays owed: the Brain is out of reach.
    await removeLostRunSources({ ...env, BRAIN_STORE: removalsFailing() });
    // The role back, a new run handed over, and lost again.
    await shareWorkflowResource(env, owner, id, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    const secondRun = await endedRun(user, id);
    await handOverNow();
    await unshared(owner, id, user);

    await removeLostRunSources(env);
    const afterOne = {
      first: await recalls(user.userId, secret, firstRun),
      removals: await removalCountOf(id),
    };
    await removeLostRunSources(env);

    expect({
      afterOne,
      first: await recalls(user.userId, secret, firstRun),
      second: await recalls(user.userId, secret, secondRun),
      removals: await removedOf(id),
    }).toStrictEqual({
      afterOne: { first: false, removals: 1 },
      first: false,
      second: false,
      removals: [
        // Each loss counts what it removed: the second, the one new run.
        { personId: user.userId, runs: 1 },
        { personId: user.userId, runs: 1 },
      ],
    });
  });

  it("are taken out of use a page at a time across ticks when they are more than one tick does, and recorded once", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const runId = await endedRun(user, id);
    await handOverNow();
    // Two and a half pages of runs in all, one page a tick.
    const copies = await copiesOf(runId, 2 * runRemovalsMax + 49);
    await unshared(owner, id, user);

    const ticks: { owed: number | undefined; removals: number }[] = [];
    for (let tick = 0; tick < 3; tick += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one tick after another
      await removeLostRunSources(env, 1);
      // oxlint-disable-next-line no-await-in-loop -- one tick after another
      const row = await rowOf(user.userId, id);
      ticks.push({
        owed: row?.owed,
        // oxlint-disable-next-line no-await-in-loop -- one tick after another
        removals: await removalCountOf(id),
      });
    }

    expect({
      ticks,
      recalls: await recalls(user.userId, secret, runId),
      closed: [
        await keyStateOf(user.userId, copies[0] ?? ""),
        await keyStateOf(user.userId, copies.at(-1) ?? ""),
      ],
      removed: await removedOf(id),
    }).toStrictEqual({
      ticks: [
        { owed: 1, removals: 0 },
        { owed: 1, removals: 0 },
        { owed: 0, removals: 1 },
      ],
      recalls: false,
      closed: ["held", "held"],
      removed: [{ personId: user.userId, runs: copies.length + 1 }],
    });
  });

  it("go on from the last page kept when the store fails part-way, never sending it again", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const id = await sharedWorkflow(owner, word(), user);
    const runId = await endedRun(user, id);
    await handOverNow();
    const copies = await copiesOf(runId, 2 * runRemovalsMax + 9);
    await unshared(owner, id, user);

    // One page goes through, then the store is out of reach.
    const partWay = removalsFailingAfter(1);
    await removeLostRunSources({ ...env, BRAIN_STORE: partWay.binding });
    const afterFailure = await rowOf(user.userId, id);
    const recovering = removalsFailingAfter(Number.POSITIVE_INFINITY);
    await removeLostRunSources({ ...env, BRAIN_STORE: recovering.binding });
    const first = new Set(partWay.calls.flat());
    const resent = recovering.calls.flat();

    expect({
      afterFailure,
      firstPage: first.size,
      sentAgain: resent.filter((key) => first.has(key)).length,
      sentInAll: new Set([...first, ...resent]).size,
      removals: await removalCountOf(id),
    }).toStrictEqual({
      afterFailure: { inUse: 0, owed: 1, runs: copies.length + 1 },
      firstPage: runRemovalsMax,
      sentAgain: 0,
      sentInAll: copies.length + 1,
      removals: 1,
    });
  });

  it("let a small revocation finish at its first tick beside a large one under way", async () => {
    const [owner, many, few] = await Promise.all([
      builder(),
      builder("user"),
      builder("user"),
    ]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, many, few);
    const [manyRun, fewRun] = await Promise.all([
      endedRun(many, id),
      endedRun(few, id),
    ]);
    await handOverNow();
    await copiesOf(manyRun, 3 * runRemovalsMax);
    await unshared(owner, id, many);
    // The large one begins first, and is older.
    await removeLostRunSources(env, 1);
    await unshared(owner, id, few);

    await removeLostRunSources(env, 1);

    expect({
      few: {
        row: await rowOf(few.userId, id),
        recalls: await recalls(few.userId, secret, fewRun),
      },
      many: await rowOf(many.userId, id),
      removed: await removedOf(id),
    }).toStrictEqual({
      few: { row: { inUse: 0, owed: 0, runs: 1 }, recalls: false },
      many: { inUse: 0, owed: 1, runs: 3 * runRemovalsMax + 1 },
      removed: [{ personId: few.userId, runs: 1 }],
    });
  });

  it("are recorded once when a hand-over that read the role before the loss ends after the loss was marked", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const earlierRun = await endedRun(user, id);
    await handOverNow();
    const lateRun = await endedRun(user, id);
    const core = producersOf(env);
    let marked = false;
    // Its add lands with the role held; before its ending batch, the role
    // is lost and the clock's task marks and completes the removal.
    const endingLate: Producers = {
      attempt: async (sources) => {
        const page = await core.attempt(sources);
        if (sources.every((source) => source.id !== lateRun)) {
          return page;
        }
        return {
          ...page,
          ended: async (ends) => {
            if (!marked) {
              marked = true;
              await unshared(owner, id, user);
              await removeLostRunSources(env);
            }
            await page.ended(ends);
          },
        };
      },
    };

    await handOverNow(endingLate);
    await removeLostRunSources(env);
    await removeLostRunSources(env);

    expect({
      marked,
      endings: await endingsFor(lateRun),
      recalls: [
        await recalls(user.userId, secret, earlierRun),
        await recalls(user.userId, secret, lateRun),
      ],
      removed: await removedOf(id),
    }).toStrictEqual({
      marked: true,
      endings: ["brain.source.handed_over"],
      recalls: [false, false],
      removed: [{ personId: user.userId, runs: 2 }],
    });
  });

  it("leave the result of a run an App started for someone who uses the App out of their removal once they lose the workflow, while their own run follows the role", async () => {
    const [ada, admin, bob] = await Promise.all([
      person("builder"),
      person("admin"),
      person("user"),
    ]);
    const secret = word();
    const workflow = await published(
      ada,
      definitionOf([idleStep], { value: { status: secret } })
    );
    // While the workflow is shared with Bob: a run he starts himself, and
    // one the App starts for him. Both are handed over, and his own puts
    // the row of his role in use.
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: bob.userId,
      role: "user",
    });
    const ownRun = await endedRun(bob, workflow.id);
    const app = await appStartingFor(ada, admin, workflow.id, bob);
    const appRun = await app.start();
    await endedInRecords(appRun);
    await handOverNow();
    const before = {
      app: await recalls(bob.userId, secret, appRun),
      own: await recalls(bob.userId, secret, ownRun),
    };

    await unshared(ada, workflow.id, bob);
    await removeLostRunSources(env);

    expect({
      endings: {
        app: await endingsFor(appRun),
        own: await endingsFor(ownRun),
      },
      before,
      after: {
        app: await recalls(bob.userId, secret, appRun),
        own: await recalls(bob.userId, secret, ownRun),
      },
      removed: await removedOf(workflow.id),
    }).toStrictEqual({
      endings: {
        app: ["brain.source.handed_over"],
        own: ["brain.source.handed_over"],
      },
      before: { app: true, own: true },
      // The App shows him its run's result still: it stays his to recall.
      after: { app: true, own: false },
      removed: [{ personId: bob.userId, runs: 1 }],
    });
  });

  it("leave a run an App started for someone with no role in the workflow to be handed over", async () => {
    const [ada, admin, bob] = await Promise.all([
      person("builder"),
      person("admin"),
      person("user"),
    ]);
    const secret = word();
    const workflow = await published(
      ada,
      definitionOf([idleStep], { value: { status: secret } })
    );
    const app = await appStartingFor(ada, admin, workflow.id, bob);
    const appRun = await app.start();
    await endedInRecords(appRun);

    await handOverNow();
    await removeLostRunSources(env);

    expect({
      endings: await endingsFor(appRun),
      recalls: await recalls(bob.userId, secret, appRun),
      // The App's run puts no row of the workflow's role in use.
      row: await rowOf(bob.userId, workflow.id),
    }).toStrictEqual({
      endings: ["brain.source.handed_over"],
      recalls: true,
      row: null,
    });
  });

  it("give every owed revocation a turn before any gets a second, across ticks, so one person's store out of reach holds up no one else", async () => {
    const [owner, stuck, healthy] = await Promise.all([
      builder(),
      builder("user"),
      builder("user"),
    ]);
    // Two workflows of the person whose store is out of reach, a tick's
    // pages' worth, and one of a healthy person's behind them.
    const [first, second, other] = await Promise.all([
      sharedWorkflow(owner, word(), stuck),
      sharedWorkflow(owner, word(), stuck),
      sharedWorkflow(owner, word(), healthy),
    ]);
    await Promise.all([
      endedRun(stuck, first),
      endedRun(stuck, second),
      endedRun(healthy, other),
    ]);
    await handOverNow();
    await unshared(owner, first, stuck);
    await unshared(owner, second, stuck);
    // Marked first, with no page yet: the older revocations.
    await removeLostRunSources(env, 0);
    await unshared(owner, other, healthy);
    const outOfReach = { ...env, BRAIN_STORE: storeOfRefusing(stuck.userId) };

    await removeLostRunSources(outOfReach, 2);
    await removeLostRunSources(outOfReach, 2);

    expect({
      stuck: [
        await rowOf(stuck.userId, first),
        await rowOf(stuck.userId, second),
      ],
      healthy: await rowOf(healthy.userId, other),
      removed: await removedOf(other),
    }).toStrictEqual({
      stuck: [
        { inUse: 0, owed: 1, runs: 1 },
        { inUse: 0, owed: 1, runs: 1 },
      ],
      healthy: { inUse: 0, owed: 0, runs: 1 },
      removed: [{ personId: healthy.userId, runs: 1 }],
    });
  });

  it("are found by an admin searching the audit log for actions, and for the removal's action", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const id = await sharedWorkflow(owner, word(), user);
    await endedRun(user, id);
    await handOverNow();
    await unshared(owner, id, user);
    await removeLostRunSources(env);
    // In the log, as the clock's drain takes it there.
    await allEvents();
    const { api } = await signedInApi(idp, "admin");
    const found = async (filter: AuditFilter) => {
      const { records } = await api.audit.search({
        targetType: "workflow_resource",
        targetId: id,
        ...filter,
      });
      return records
        .map(({ event }) => event?.action)
        .filter((action) => action === "brain.run_sources.removed");
    };

    expect({
      actions: await found({ type: "action" }),
      byAction: await found({ action: "brain.run_sources" }),
      reads: await found({ type: "read" }),
    }).toStrictEqual({
      actions: ["brain.run_sources.removed"],
      byAction: ["brain.run_sources.removed"],
      reads: [],
    });
  });
});

/** Whether `personId`'s Sources page lists run `runId`'s source. */
const listed = async (personId: string, runId: string): Promise<boolean> => {
  const { sources } = await listSourcesAs(env, personId);
  return sources.some(
    ({ source }) => source.producer === "run" && source.id === runId
  );
};

/** Whether `personId` may still send a pin of run `runId`'s first version. */
const pinned = async (personId: string, runId: string): Promise<boolean> => {
  const versions = await readableVersionsAs(env, personId, [
    { source: runSource(runId), version: 1 },
  ]);
  return versions.length === 1;
};

/** Everything `personId`'s own store serves of run `runId` for `question`. */
const servedOf = async (personId: string, question: string, runId: string) => {
  const reads = await readsOf(personId, runId);
  return {
    recalls: await recalls(personId, question, runId),
    reads: reads.version === neverHandedOver.version ? "never" : "read",
    changes: reads.changes === neverHandedOver.changes ? "never" : "read",
    history: reads.history === neverHandedOver.history ? "never" : "listed",
    listed: await listed(personId, runId),
    pinned: await pinned(personId, runId),
  };
};

/** What a run source served, and withheld, answers in `servedOf`. */
const served = {
  recalls: true,
  reads: "read",
  history: "listed",
  changes: "read",
  listed: true,
  pinned: true,
};
const withheld = {
  recalls: false,
  reads: "never",
  history: "never",
  changes: "never",
  listed: false,
  pinned: false,
};

// The same loss, as each read of the person's own store decides it, before
// the clock's task takes anything out of use (brain/run-access.ts). From
// the threat model:
//
// - From the moment they lose the workflow, the App that started the run,
//   or the workflow's sources, nothing of the run's result is served from
//   their own store: not recalled, read, listed in history or on the
//   Sources page, and no chat pin or run that rests on its version reads
//   it.
// - Someone who still may read it, the workflow's owner and a person who
//   keeps the role or the App, loses nothing, and a loss undone before the
//   task serves it again.
// - The task still takes the loss out of use for good, recorded once.
describe("a person's run results as their own store serves them", () => {
  it("pins the handed-over version and never substitutes newer text or resurrects erased history", async () => {
    const owner = await builder();
    const personId = owner.userId;
    const secret = word();
    const id = await sharedWorkflow(owner, secret);
    const run = await endedRun(owner, id);
    const source = runSource(run);
    const readers = { kind: "owner", personId } as const;
    const mine = sourcesAs(personId);
    await expect(mine.runBookmark(run, true)).resolves.toBeNull();
    await handOverNow();
    expect({
      save: await mine.runBookmark(run, true),
      page: await mine.list(null, true),
    }).toMatchObject({
      save: { version: 1, saved: true },
      page: {
        sources: [
          { source, version: 1, firstLine: JSON.stringify({ status: secret }) },
        ],
      },
    });
    await addSource(env, { source, readers, change: "another", text: word() });
    expect({
      page: await mine.list(null, true),
      save: await mine.runBookmark(run, true),
      history: await readSourceVersionAs(env, personId, { source, version: 1 }),
    }).toMatchObject({
      page: { sources: [] },
      save: null,
      history: {
        text: `Workflow run completed.\n\n${JSON.stringify({ status: secret })}`,
      },
    });
    await eraseSource(env, { source, readers, reason: "retention" });
    await expect(servedOf(personId, secret, run)).resolves.toStrictEqual(
      withheld
    );
    await expect(mine.runBookmark(run, true)).resolves.toBeNull();
  });

  it("distinguishes saved results even when their status takes the entire first chunk", async () => {
    const owner = await builder();
    const mine = sourcesAs(owner.userId);
    const markers = [word(), word()];
    const runs = [];
    for (const marker of markers) {
      // oxlint-disable-next-line no-await-in-loop -- publish one workflow at a time
      const workflow = await sharedWorkflow(owner, marker.padEnd(1500, "x"));
      // oxlint-disable-next-line no-await-in-loop -- finish each before capturing its result
      runs.push(await endedRun(owner, workflow));
    }
    await handOverNow();
    await Promise.all(runs.map(async (id) => await mine.runBookmark(id, true)));
    const { sources } = await mine.list(null, true);
    expect(sources).toHaveLength(2);
    expect(
      markers.map((marker) =>
        sources.some(({ firstLine }) => firstLine.includes(marker))
      )
    ).toStrictEqual([true, true]);
  });

  it("drops the bookmark with its source even while the owner can still open the run", async () => {
    const owner = await builder();
    const personId = owner.userId;
    const mine = sourcesAs(personId);
    const id = await sharedWorkflow(owner, word());
    const savedRun = await endedRun(owner, id);
    await handOverNow();
    await expect(mine.runBookmark(savedRun, true)).resolves.toMatchObject({
      saved: true,
    });
    await eraseSource(env, {
      source: runSource(savedRun),
      readers: { kind: "owner", personId },
      reason: "retention",
    });
    await expect(mine.list(null, true)).resolves.toMatchObject({ sources: [] });
    await expect(mine.runBookmark(savedRun)).resolves.toBeNull();
    await expect(mine.runBookmark(savedRun, true)).resolves.toBeNull();
  });

  it("are withheld from every read the moment the person loses the workflow, before the clock's task, which still removes them once", async () => {
    const [owner, leaving, staying] = await Promise.all([
      builder(),
      builder("user"),
      builder("user"),
    ]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, leaving, staying);
    const [leavingRun, stayingRun, ownerRun] = await Promise.all([
      endedRun(leaving, id),
      endedRun(staying, id),
      endedRun(owner, id),
    ]);
    await handOverNow();
    const before = await servedOf(leaving.userId, secret, leavingRun);
    const mine = sourcesAs(leaving.userId);
    await expect(mine.runBookmark(leavingRun, true)).resolves.toMatchObject({
      saved: true,
    });
    await expect(mine.list(null, true)).resolves.toMatchObject({
      sources: [{ source: runSource(leavingRun) }],
    });
    await unshared(owner, id, leaving);
    await expect(mine.list(null, true)).resolves.toMatchObject({ sources: [] });
    await expect(mine.runBookmark(leavingRun)).resolves.toBeNull();
    const lost = {
      leaving: await servedOf(leaving.userId, secret, leavingRun),
      staying: await servedOf(staying.userId, secret, stayingRun),
      owner: await servedOf(owner.userId, secret, ownerRun),
      // Nothing was taken out of use yet: the reads alone withhold it.
      row: await rowOf(leaving.userId, id),
    };
    await removeLostRunSources(env);

    expect({
      before,
      lost,
      removed: {
        served: await servedOf(leaving.userId, secret, leavingRun),
        removals: await removedOf(id),
      },
    }).toStrictEqual({
      before: served,
      lost: {
        leaving: withheld,
        staying: served,
        owner: served,
        row: { inUse: 1, owed: 0, runs: null },
      },
      removed: {
        served: withheld,
        removals: [{ personId: leaving.userId, runs: 1 }],
      },
    });
  });

  it("keeps revoked results out of fresh exports and refuses old parts that contain them", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const run = await endedRun(user, id);
    await handOverNow();
    const personId = user.userId;
    await expect(
      sourcesAs(personId).runBookmark(run, true)
    ).resolves.toMatchObject({
      saved: true,
    });
    const marker = word();
    await addSource(env, {
      source: { producer: "upload", id: crypto.randomUUID() },
      change: "upload",
      text: marker,
      readers: { kind: "owner", personId },
    });
    const store = inJurisdiction(env, env.BRAIN_STORE).getByName(
      `person:${personId}`
    );
    const exported = async () => {
      const started = await startOwnBrainExport(env, personId);
      for (let alarm = 0; alarm < 10; alarm += 1) {
        // oxlint-disable-next-line no-await-in-loop -- let the preceding alarm finish first
        await ownAlarmRun(store);
        // oxlint-disable-next-line no-await-in-loop -- check the progress it made
        const status = await ownBrainExport(env, personId);
        if (status?.state === "done" && status.id === started.id) {
          return status;
        }
      }
      throw new Error("The personal export did not finish.");
    };
    const download = async () => {
      const { id: exportId, files: parts } = await exported();
      return await Promise.all(
        parts.map(async (file) => {
          const ref = { id: exportId, file };
          return {
            ref,
            text: await ownBrainExportFile(env, personId, ref),
          };
        })
      );
    };
    const old = await download();
    const part = old.find(({ text }) => text !== null && text.includes(secret));
    if (part === undefined) {
      throw new Error("The export did not include the readable result.");
    }
    await unshared(owner, id, user);
    await expect(
      ownBrainExportFile(env, personId, part.ref)
    ).resolves.toBeNull();
    const fresh = await download();
    expect(fresh.every(({ text }) => text !== null)).toBeTruthy();
    const contents = fresh.map(({ text }) => text).join("");
    expect(contents).toContain(marker);
    expect(contents).not.toContain(secret);
  });

  it("are served again when the role comes back before the clock's task", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const runId = await endedRun(user, id);
    await handOverNow();

    await unshared(owner, id, user);
    const lost = await servedOf(user.userId, secret, runId);
    await shareWorkflowResource(env, owner, id, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    await removeLostRunSources(env);

    expect({
      lost,
      back: await servedOf(user.userId, secret, runId),
      removals: await removalCountOf(id),
    }).toStrictEqual({ lost: withheld, back: served, removals: 0 });
  });

  it("withhold a run an App started the moment its person may no longer use the App, while the workflow's role decides nothing of it", async () => {
    const [ada, admin, bob] = await Promise.all([
      person("builder"),
      person("admin"),
      person("user"),
    ]);
    const secret = word();
    const workflow = await published(
      ada,
      definitionOf([idleStep], { value: { status: secret } })
    );
    const app = await appStartingFor(ada, admin, workflow.id, bob);
    const appRun = await app.start();
    await endedInRecords(appRun);
    await handOverNow();
    // Bob holds no role in the workflow: the App alone lets him see it.
    const teamId = await newTeam(ada.userId, bob.userId);
    const mail = await appConnection([], mailWithSearch, {
      audience: { teamId },
    });
    await storedGrant(
      { type: "app", id: app.app },
      { type: "connection", id: mail.id },
      ["mail.search"],
      "MAIL"
    );
    const using = await servedOf(bob.userId, secret, appRun);
    await leaveTeam(teamId, bob.userId);
    const lostSource = await servedOf(bob.userId, secret, appRun);
    await joinTeam(teamId, bob.userId);
    const restored = await recalls(bob.userId, secret, appRun);

    await env.DB.prepare(
      "DELETE FROM app_members WHERE member_type = 'person' AND member_id = ?"
    )
      .bind(bob.userId)
      .run();
    const left = await servedOf(bob.userId, secret, appRun);
    await removeLostRunSources(env);

    expect({
      using,
      lostSource,
      restored,
      left,
      // The clock has no rule for it yet (GRA-1926): the reads keep it
      // withheld.
      afterTask: await servedOf(bob.userId, secret, appRun),
    }).toStrictEqual({
      using: served,
      lostSource: withheld,
      restored: true,
      left: withheld,
      afterTask: withheld,
    });
  });

  it("withhold a deleted workflow even while the starting App still binds it", async () => {
    const [owner, admin, user] = await Promise.all([
      person("builder"),
      person("admin"),
      person("user"),
    ]);
    const secret = word();
    const workflow = await published(
      owner,
      definitionOf([idleStep], { value: { status: secret } })
    );
    const fixture = await appStartingFor(owner, admin, workflow.id, user);
    const run = await fixture.start();
    await endedInRecords(run);
    await handOverNow();
    const before = await recalls(user.userId, secret, run);
    const pending = await fixture.start();
    await endedInRecords(pending);
    await revokePermission(env, admin, fixture.permissionId);
    await deleteWorkflowResource(env, owner, workflow.id);
    await handOverNow();
    expect({
      before,
      after: await servedOf(user.userId, secret, run),
      pending: await endingsFor(pending),
    }).toStrictEqual({
      before: true,
      after: withheld,
      pending: ["brain.source.handover_skipped:no_role"],
    });
  });

  it("follow the original App release across a compatible publish until the original is revoked", async () => {
    const [owner, admin, user] = await Promise.all([
      person("builder"),
      person("admin"),
      person("user"),
    ]);
    const secret = word();
    const workflow = await published(
      owner,
      definitionOf([idleStep], { value: { status: secret } })
    );
    const fixture = await appStartingFor(owner, admin, workflow.id, user);
    const run = await fixture.start();
    await endedInRecords(run);
    await handOverNow();
    const { app } = fixture;
    // Each release still binds this very workflow. Only the alias and
    // declaration the App uses to read it change.
    const publishBinding = async (alias: string, who: string) => {
      const source = definedWith(
        files(),
        { op: "removeBinding", alias: "followUp" },
        {
          op: "addBinding",
          binding: `binding.workflow("${alias}", { args: v.object({ who: ${who} }), returns: v.object({ status: v.string() }) })`,
        }
      );
      const { version } = await commitDefined(
        env,
        owner,
        app,
        boundIn(
          withFiles(source, {
            "server/requests.ts": `import { bindings } from "../grasp.config.ts";\nexport const request = bindings.${alias};\n`,
          }),
          { [alias]: workflow.id }
        )
      );
      await seal(fixture, version);
      await makeLive(env, owner, app, version);
    };
    const original = "v.string().trim().min(1)";
    await publishBinding("review", original);
    const renamed = await recalls(user.userId, secret, run);
    await publishBinding("followUp", "v.string()");
    const changed = await recalls(user.userId, secret, run);
    await publishBinding("followUp", original);
    const compatible = await servedOf(user.userId, secret, run);
    await revokeRelease(
      env,
      admin,
      { app, version: 1 },
      "Withdraw the original"
    );
    expect({
      renamed,
      changed,
      compatible,
      revoked: await servedOf(user.userId, secret, run),
    }).toStrictEqual({
      renamed: false,
      changed: false,
      compatible: served,
      revoked: withheld,
    });
  });

  it("withhold a run as soon as its retention ends or the receipt records removal", async () => {
    const owner = await builder();
    const secret = word();
    const id = await sharedWorkflow(owner, secret);
    const [expired = ""] = await oldStarts(owner, id, 1, true);
    // Still present in the store, before the clock sweeps it.
    await addSource(env, {
      source: runSource(expired),
      change: "end",
      text: secret,
      readers: { kind: "owner", personId: owner.userId },
    });
    const removed = await endedRun(owner, id);
    await handOverNow();
    const before = await recalls(owner.userId, secret, removed);
    await expect(
      sourcesAs(owner.userId).runBookmark(removed, true)
    ).resolves.toMatchObject({ saved: true });
    await env.DB.prepare(
      "UPDATE workflow_start_receipts SET input = NULL, params = NULL, state_hash = NULL, details_removed_at = ? WHERE id = ?"
    )
      .bind(Date.now(), removed)
      .run();
    const mine = sourcesAs(owner.userId);
    await expect(mine.list(null, true)).resolves.toMatchObject({ sources: [] });
    await expect(mine.runBookmark(expired, true)).resolves.toBeNull();
    await expect(mine.runBookmark(removed)).resolves.toBeNull();
    expect({
      before,
      expired: await servedOf(owner.userId, secret, expired),
      removed: await servedOf(owner.userId, secret, removed),
    }).toStrictEqual({ before: true, expired: withheld, removed: withheld });
  });

  it("withhold an earlier copy of a result once its person may no longer read the workflow's sources, though they keep its role", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    // Handed over whole while the workflow had no sources: a copy a later
    // source of it makes as sensitive as what that source gives.
    const runId = await endedRun(user, id);
    const another = await endedRun(user, id);
    await handOverNow();
    const mine = sourcesAs(user.userId);
    await mine.runBookmark(runId, true);
    await mine.runBookmark(another, true);
    const teamId = await newTeam(owner.userId, user.userId);
    const mail = await appConnection([], mailWithSearch, {
      audience: { teamId },
    });
    await storedGrant(
      { type: "workflow", id },
      { type: "connection", id: mail.id },
      ["mail.search"],
      "MAIL"
    );
    // The result of a new run is still visible to its runner, but only
    // its status crosses into the Brain once the workflow has a source.
    const statusOnly = await endedRun(user, id);
    await handOverNow();
    expect({
      captured: await readSourceVersionAs(env, user.userId, {
        source: runSource(statusOnly),
        version: 1,
      }),
      bookmark: await mine.runBookmark(statusOnly, true),
    }).toMatchObject({
      captured: { text: "Workflow run completed." },
      bookmark: null,
    });
    const inAudience = await servedOf(user.userId, secret, runId);
    expect({
      before: await mine.runBookmark(another),
      unsaved: await mine.runBookmark(another, false),
      remaining: await mine.list(null, true),
      resave: await mine.runBookmark(another, true),
    }).toMatchObject({
      before: { saved: true },
      unsaved: null,
      remaining: { sources: [{ source: runSource(runId) }] },
      resave: null,
    });

    await leaveTeam(teamId, user.userId);

    await expect(mine.list(null, true)).resolves.toMatchObject({ sources: [] });
    expect({
      inAudience,
      left: await servedOf(user.userId, secret, runId),
      owner: await recalls(owner.userId, secret, runId),
    }).toStrictEqual({
      inAudience: served,
      left: withheld,
      // Never anyone else's to recall: a run's source is its person's own.
      owner: false,
    });
  });

  it("withhold a result whose source was narrowed, or whose workflow was unshared, while its sources were still being checked", async () => {
    const [owner, user, admin] = await Promise.all([
      builder(),
      builder("user"),
      person("admin"),
    ]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const runId = await endedRun(user, id);
    await handOverNow();
    // A source everyone may read: whether the person may read the
    // workflow's sources waits on connect alone.
    const mail = await appConnection([], mailWithSearch, {
      audience: "everyone",
    });
    await storedGrant(
      { type: "workflow", id },
      { type: "connection", id: mail.id },
      ["mail.search"],
      "MAIL"
    );
    const audience = async (kind: "everyone" | "nobody") => {
      await setConnectionAudience(
        env,
        admin,
        mail.id,
        { kind },
        { kind: kind === "everyone" ? "nobody" : "everyone" },
        { kind }
      );
    };
    const read = async () =>
      await answerOf(
        async () =>
          await readSourceVersionAs(env, user.userId, {
            source: runSource(runId),
            version: 1,
          })
      );
    const before = await read();
    // The walk of the workflow's sources waits on connect, and the source
    // is closed to everyone meanwhile.
    const narrowGate = { armed: true, held: false, released: false };
    await holdNextOwners(user.userId, narrowGate);
    const narrowing = read();
    await vi.waitUntil(() => narrowGate.held, { timeout: 10_000 });
    await audience("nobody");
    narrowGate.released = true;
    const narrowed = await narrowing;
    await audience("everyone");
    const reopened = await read();
    // Her role is read, then the walk waits on connect again: the
    // workflow is unshared from her then.
    const unshareGate = { armed: true, held: false, released: false };
    await holdNextOwners(user.userId, unshareGate);
    const unsharing = read();
    await vi.waitUntil(() => unshareGate.held, { timeout: 10_000 });
    await unshared(owner, id, user);
    unshareGate.released = true;
    const missing = await answerOf(
      async () =>
        await readSourceVersionAs(env, user.userId, {
          source: runSource(crypto.randomUUID()),
          version: 1,
        })
    );
    expect({
      before: before.includes(secret),
      narrowed,
      reopened: reopened.includes(secret),
      unshared: await unsharing,
    }).toStrictEqual({
      before: true,
      narrowed: missing,
      reopened: true,
      unshared: missing,
    });
  });

  it("answers for more runs than fit in one value of the database's", async () => {
    const owner = await builder();
    const run = await endedRun(owner, await sharedWorkflow(owner, word()));
    const gone = Array.from({ length: 60_000 }, () => crypto.randomUUID());

    // The local database takes more in a value than D1's 2 MB.
    let largest = 0;
    const db = new Proxy(env.DB, {
      get: (target, name): unknown => {
        if (name === "prepare") {
          return (query: string) => {
            const statement = target.prepare(query);
            return {
              bind: (...values: unknown[]) => {
                largest = Math.max(
                  largest,
                  ...values.map((value) => String(value).length)
                );
                return statement.bind(...values);
              },
            };
          };
        }
        const value: unknown = Reflect.get(target, name);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const lost = await withheldRunsOf({ ...env, DB: db }, owner.userId, [
      ...gone,
      run,
    ]);

    expect({
      withheld: lost.size,
      readable: !lost.has(run),
      fits: largest < 2_000_000,
    }).toStrictEqual({ withheld: gone.length, readable: true, fits: true });
  });

  it("keeps readable runs when their connections together exceed one snapshot", async () => {
    const owner = await builder();
    const first = await sharedWorkflow(owner, word());
    const second = await sharedWorkflow(owner, word());
    const runs = [await endedRun(owner, first), await endedRun(owner, second)];
    await grantSharedConnections(first, connectionAccessMax);
    await grantSharedMail(second);

    await expect(
      withheldRunsOf(env, owner.userId, runs)
    ).resolves.toStrictEqual(new Set());
    const readable = await readableWorkflows(
      env,
      [first, second],
      owner.userId
    );
    expect([...readable.keys()]).toStrictEqual([first, second]);
  });

  it("withholds only the run whose own sources exceed one snapshot", async () => {
    const owner = await builder();
    const large = await sharedWorkflow(owner, word());
    const small = await sharedWorkflow(owner, word());
    const unchecked = await endedRun(owner, large);
    const readable = await endedRun(owner, small);
    await grantSharedConnections(large, connectionAccessMax + 1);
    await grantSharedMail(small);

    await expect(
      withheldRunsOf(env, owner.userId, [unchecked, readable])
    ).resolves.toStrictEqual(new Set([unchecked]));
    await expect(
      resourceRunFor(env, owner, large, unchecked)
    ).resolves.toMatchObject({ resultWithheld: "unchecked" });
    const allowed = await readableWorkflows(env, [large, small], owner.userId);
    expect([...allowed.keys()]).toStrictEqual([small]);
  });

  it("checks a starting App and its workflow in one snapshot even beside a direct run", async () => {
    const owner = await builder();
    const workflowId = await sharedWorkflow(owner, word());
    const ids = await grantSharedConnections(workflowId, connectionAccessMax);
    const app = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?, 'Desk', '', ?, ?)"
    )
      .bind(app, owner.userId, Date.now())
      .run();
    const direct = { workflowId, app: null };
    const started = { workflowId, app };
    const read = async () =>
      await runsWithReadableSources(env, owner.userId, [direct, started]);
    // The App's grant of a connection already held counts only once.
    await storedGrant(
      { type: "app", id: app },
      { type: "connection", id: ids[0] ?? "" },
      ["mail.search"],
      "ALSO_HELD"
    );
    await expect(read()).resolves.toStrictEqual([direct, started]);
    const mail = await appConnection([], mailWithSearch, {
      audience: "everyone",
    });
    await storedGrant(
      { type: "app", id: app },
      { type: "connection", id: mail.id },
      ["mail.search"],
      "MAIL"
    );
    await expect(read()).resolves.toStrictEqual([direct]);
  });

  it.each(["deactivated", "deleted"] as const)(
    "rechecks a first-page connection %s before the other page resolves",
    async (change) => {
      const owner = await builder();
      const id = await sharedWorkflow(owner, word());
      const run = await endedRun(owner, id);
      const ids = await grantSharedConnections(id, connectionOwnersMax + 1);
      const db = connectDb();
      const read = async (serving: Env) => {
        const denied = await withheldRunsOf(serving, owner.userId, [run]);
        return denied.has(run);
      };
      const before = await read(env);
      const changed = Promise.withResolvers<true>();
      const connect = withOwnerLookup(async (page) => {
        if (page.length < connectionOwnersMax) {
          await changed.promise;
          return await env.CONNECT.connectionOwners(page);
        }
        // Never readable together: the second page opens only after a
        // source on the first has closed, while both answers say active.
        const last = ids.find((connection) => !page.includes(connection)) ?? "";
        await setStatus(last, "needs_reauth");
        const owners = await env.CONNECT.connectionOwners(page);
        await (change === "deleted"
          ? db
              .prepare("DELETE FROM connections WHERE id = ?")
              .bind(page[0])
              .run()
          : setStatus(page[0] ?? "", "needs_reauth"));
        await setStatus(last, "active");
        changed.resolve(true);
        return owners;
      });
      expect({
        before,
        during: await read({ ...env, CONNECT: connect }),
        after: await read(env),
      }).toStrictEqual({ before: false, during: true, after: true });
    }
  );

  it("marks the result unchecked when Connect cannot verify the owner snapshot", async () => {
    const owner = await builder();
    const id = await sharedWorkflow(owner, word());
    const runId = await endedRun(owner, id);
    await grantSharedMail(id);
    const connect = new Proxy(env.CONNECT, {
      get: (target, name): unknown =>
        name === "connectionAccess"
          ? async () => {
              await Promise.resolve();
              throw new Error("Connect unavailable");
            }
          : Reflect.get(target, name),
    });
    const serving = { ...env, CONNECT: connect };
    const before = await resourceRunFor(env, owner, id, runId);
    expect(before.result).toBeDefined();
    const run = await resourceRunFor(serving, owner, id, runId);
    expect([run.result, run.error, run.resultWithheld]).toStrictEqual([
      undefined,
      undefined,
      "unchecked",
    ]);
    const denied = await withheldRunsOf(serving, owner.userId, [runId]);
    expect(denied.has(runId)).toBeTruthy();
  });

  it("withholds another person's result from a demoted admin who still owns the workflow", async () => {
    const [admin, user] = await Promise.all([
      builder("admin"),
      builder("user"),
    ]);
    const id = await sharedWorkflow(admin, word(), user);
    const runId = await endedRun(user, id);
    await grantSharedMail(id);
    const before = await resourceRunFor(env, admin, id, runId);
    expect(before.result).toBeDefined();
    const connect = withOwnerLookup(async (ids) => {
      const owners = await env.CONNECT.connectionOwners(ids);
      await env.DB.prepare(
        "UPDATE members SET role = 'builder' WHERE user_id = ?"
      )
        .bind(admin.userId)
        .run();
      return owners;
    });
    const run = await resourceRunFor(
      { ...env, CONNECT: connect },
      admin,
      id,
      runId
    );
    expect([run.result, run.error, run.resultWithheld]).toStrictEqual([
      undefined,
      undefined,
      "refused",
    ]);
  });

  it("withholds details when Connect returns a stale owner for a single connection", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const id = await sharedWorkflow(owner, word(), user);
    const runId = await endedRun(user, id);
    const mail = await appConnection([], mailWithSearch, {
      owner: user.userId,
    });
    await storedGrant(
      { type: "workflow", id },
      { type: "connection", id: mail.id },
      ["mail.search"],
      "MAIL"
    );
    const connect = withOwnerLookup(async (ids) => {
      const owners = await env.CONNECT.connectionOwners(ids);
      await connectDb()
        .prepare("UPDATE connections SET owner_user_id = ? WHERE id = ?")
        .bind(owner.userId, mail.id)
        .run();
      return owners;
    });
    const before = await resourceRunFor(env, user, id, runId);
    const during = await resourceRunFor(
      { ...env, CONNECT: connect },
      user,
      id,
      runId
    );
    expect(before.result).toBeDefined();
    expect([during.result, during.error, during.resultWithheld]).toStrictEqual([
      undefined,
      undefined,
      "refused",
    ]);
  });

  it("withholds run details when a reader loses their role while Connect resolves a readable source", async () => {
    const [owner, user] = await Promise.all([builder(), builder("user")]);
    const id = await sharedWorkflow(owner, word(), user);
    const runId = await endedRun(user, id);
    await grantSharedMail(id);
    const gate = { armed: true, held: false, released: false };
    const reading = resourceRunFor(
      { ...env, CONNECT: ownersHeld(gate) },
      user,
      id,
      runId
    );
    await vi.waitUntil(() => gate.held, { timeout: 10_000 });
    await unshared(owner, id, user);
    gate.released = true;
    const run = await reading;
    expect([run.result, run.error, run.resultWithheld]).toStrictEqual([
      undefined,
      undefined,
      "refused",
    ]);
  });

  it("withhold a result from its run page when the workflow was unshared and its source opened to everyone while connect was asked", async () => {
    const [owner, user, admin] = await Promise.all([
      builder(),
      builder("user"),
      person("admin"),
    ]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const runId = await endedRun(user, id);
    // A source nobody may read: the run page withholds what the run
    // returned.
    const mail = await appConnection([], mailWithSearch);
    await storedGrant(
      { type: "workflow", id },
      { type: "connection", id: mail.id },
      ["mail.search"],
      "MAIL"
    );
    /** What the run page shows her of what the run returned. */
    const page = async (serving: Env = env) => {
      const run = await resourceRunFor(serving, user, id, runId);
      return {
        result: JSON.stringify(run.result ?? null).includes(secret),
        withheld: run.resultWithheld ?? null,
      };
    };
    const before = await page();
    // The page reads her role, then the walk of the workflow's sources
    // waits on connect: the workflow is unshared from her, and only then
    // is the source opened to everyone. She never held both at once.
    const gate = { armed: true, held: false, released: false };
    const opening = page({ ...env, CONNECT: ownersHeld(gate) });
    await vi.waitUntil(() => gate.held, { timeout: 10_000 });
    await unshared(owner, id, user);
    await setConnectionAudience(
      env,
      admin,
      mail.id,
      { kind: "everyone" },
      { kind: "nobody" },
      { kind: "everyone" }
    );
    gate.released = true;
    const during = await opening;
    const after = await outcome(resourceRunFor(env, user, id, runId));
    // Both at once, when the workflow is shared with her again.
    await shareWorkflowResource(env, owner, id, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    expect({ before, during, after, both: await page() }).toStrictEqual({
      before: { result: false, withheld: "refused" },
      during: { result: false, withheld: "refused" },
      after: "workflow.resource_unavailable",
      both: { result: true, withheld: null },
    });
  });

  it("withhold a result when a source she can't read is granted while connect is asked, and another opened or its team joined meanwhile", async () => {
    const [owner, user, admin] = await Promise.all([
      builder(),
      builder("user"),
      person("admin"),
    ]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const runId = await endedRun(user, id);
    await handOverNow();
    const granted = async (connectionId: string, binding: string) => {
      await storedGrant(
        { type: "workflow", id },
        { type: "connection", id: connectionId },
        ["mail.search"],
        binding
      );
    };
    const opened = async (
      connectionId: string,
      audience: ConnectionAudience
    ) => {
      await setConnectionAudience(
        env,
        admin,
        connectionId,
        audience,
        { kind: "nobody" },
        audience
      );
    };
    const read = async () =>
      await answerOf(
        async () =>
          await readSourceVersionAs(env, user.userId, {
            source: runSource(runId),
            version: 1,
          })
      );
    /** Her read, its walk of the sources held at connect while `meanwhile` runs. */
    const readWhile = async (meanwhile: () => Promise<void>) => {
      const gate = { armed: true, held: false, released: false };
      await holdNextOwners(user.userId, gate);
      const reading = read();
      await vi.waitUntil(() => gate.held, { timeout: 10_000 });
      await meanwhile();
      gate.released = true;
      return await reading;
    };
    // Three sources nobody may read yet; the workflow is granted one.
    const first = await appConnection([], mailWithSearch);
    const second = await appConnection([], mailWithSearch);
    const third = await appConnection([], mailWithSearch);
    await granted(first.id, "FIRST");
    // A second is granted, and only then the first opened to everyone:
    // she could read the workflow's sources neither before nor after.
    const opening = await readWhile(async () => {
      await granted(second.id, "SECOND");
      await opened(first.id, { kind: "everyone" });
    });
    // The second is opened to a team she isn't in. A third is granted,
    // and only then does she join that team.
    const teamId = await newTeam();
    await opened(second.id, { kind: "team", teamId });
    const joining = await readWhile(async () => {
      await granted(third.id, "THIRD");
      await joinTeam(teamId, user.userId);
    });
    // All three readable: her result is served.
    await opened(third.id, { kind: "everyone" });
    const all = await read();
    const missing = await answerOf(
      async () =>
        await readSourceVersionAs(env, user.userId, {
          source: runSource(crypto.randomUUID()),
          version: 1,
        })
    );
    expect({ opening, joining, all: all.includes(secret) }).toStrictEqual({
      opening: missing,
      joining: missing,
      all: true,
    });
  });

  it("withhold a result when a source she can't read is granted while connect is asked, and only then another reconnected", async () => {
    const [owner, user, admin] = await Promise.all([
      builder(),
      builder("user"),
      person("admin"),
    ]);
    const secret = word();
    const id = await sharedWorkflow(owner, secret, user);
    const runId = await endedRun(user, id);
    await handOverNow();
    const read = async () =>
      await answerOf(
        async () =>
          await readSourceVersionAs(env, user.userId, {
            source: runSource(runId),
            version: 1,
          })
      );
    /** Her read, its walk of the sources held at connect while `meanwhile` runs. */
    const readWhile = async (meanwhile: () => Promise<void>) => {
      const gate = { armed: true, held: false, released: false };
      await holdNextOwners(user.userId, gate);
      const reading = read();
      await vi.waitUntil(() => gate.held, { timeout: 10_000 });
      await meanwhile();
      gate.released = true;
      return await reading;
    };
    // A source everyone may read, waiting to be signed into again: until
    // then nobody reads it. It keeps its ID and its audience.
    const first = await appConnection([], mailWithSearch, {
      audience: "everyone",
    });
    await storedGrant(
      { type: "workflow", id },
      { type: "connection", id: first.id },
      ["mail.search"],
      "FIRST"
    );
    await setStatus(first.id, "needs_reauth");
    const waiting = await read();
    // A second, that nobody may read, is granted the workflow, and only
    // then is the first reconnected: she could read the workflow's
    // sources neither before nor after.
    const second = await appConnection([], mailWithSearch);
    const direct = await readWhile(async () => {
      await storedGrant(
        { type: "workflow", id },
        { type: "connection", id: second.id },
        ["mail.search"],
        "SECOND"
      );
      await setStatus(first.id, "active");
    });
    await setConnectionAudience(
      env,
      admin,
      second.id,
      { kind: "everyone" },
      { kind: "nobody" },
      { kind: "everyone" }
    );
    await setStatus(first.id, "needs_reauth");
    // An App that holds a third, that nobody may read: the workflow is
    // granted a call of it, and only then is the first reconnected.
    const app = crypto.randomUUID();
    await env.DB.prepare(
      "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?, 'Desk', '', ?, ?)"
    )
      .bind(app, owner.userId, Date.now())
      .run();
    const third = await appConnection([], mailWithSearch);
    await storedGrant(
      { type: "app", id: app },
      { type: "connection", id: third.id },
      ["mail.search"],
      "THIRD"
    );
    const throughApp = await readWhile(async () => {
      await storedGrant(
        { type: "workflow", id },
        { type: "app", id: app },
        ["call"],
        "DESK"
      );
      await setStatus(first.id, "active");
    });
    // All three readable: her result is served.
    await setConnectionAudience(
      env,
      admin,
      third.id,
      { kind: "everyone" },
      { kind: "nobody" },
      { kind: "everyone" }
    );
    const all = await read();
    const missing = await answerOf(
      async () =>
        await readSourceVersionAs(env, user.userId, {
          source: runSource(crypto.randomUUID()),
          version: 1,
        })
    );
    expect({
      waiting,
      direct,
      throughApp,
      all: all.includes(secret),
    }).toStrictEqual({
      waiting: missing,
      direct: missing,
      throughApp: missing,
      all: true,
    });
  });
});
