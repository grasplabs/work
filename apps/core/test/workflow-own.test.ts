import type { Role } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import type { Acting } from "../src/auth/identity.ts";
import {
  bindingApprovals,
  permissions,
  workflowStartReceipts,
  workflowRunFiles,
} from "../src/db/core/schema.ts";
import { shareWorkflowResource } from "../src/workflow-members.ts";
import { workflowActivity, workflowFiles } from "../src/workflow-own.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { greetingOf } from "./json-workflow-apps.ts";
import { planOf, recordedQueries } from "./query-plans.ts";
import { seedResourceRun } from "./runs.ts";
import { unique } from "./sign-in.ts";
import { storedGrant } from "./stored-grants.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// A workflow's own files and activity (src/workflow-own.ts), as its page
// reads them. These tests start from the ways they can fail: someone with
// no role in the workflow learning of it; a run's files reaching someone
// its results aren't shown to; a user seeing others' runs in the
// activity. What the workflow's runs, bindings and permissions
// are is set up as core keeps them, as their own tests make them.

/** A member of the organization in `role`, as their session has them. */
const person = async (role: Role): Promise<Acting> => {
  const userId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)"
    ).bind(userId, "Person", `${userId}@acme.test`, Date.now(), Date.now()),
    env.DB.prepare(
      "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES (?, 'organization', ?, ?, ?)"
    ).bind(crypto.randomUUID(), userId, role, Date.now()),
  ]);
  return { userId, role, teams: [], staff: false };
};

/** A workflow Ada builds, published once, which Uma uses. */
const greeting = async () => {
  const ada = await person("builder");
  const uma = await person("user");
  const workflow = await createWorkflowResource(env, ada, `greet-${unique()}`);
  await publishDefinition(env, ada, workflow.id, greetingOf());
  await shareWorkflowResource(env, ada, workflow.id, {
    type: "person",
    id: uma.userId,
    role: "user",
  });
  return { ada, uma, workflow };
};

/** A permission workflow `workflowId` holds to read the Brain. */
const held = async (workflowId: string): Promise<string> => {
  const id = crypto.randomUUID();
  await drizzle(env.DB)
    .insert(permissions)
    .values({
      id,
      subjectType: "workflow",
      subjectId: workflowId,
      objectType: "platform",
      objectId: "platform",
      actions: JSON.stringify(["brain"]),
      binding: `BRAIN_${unique().replaceAll(/\W/gu, "_").toUpperCase()}`,
      status: "active",
      requestedBy: "someone",
      requestedAt: new Date(),
    });
  return id;
};

/** A brain binding of version 1 to permission `permissionId`, approved by `by`. */
const bound = async (
  workflowId: string,
  alias: string,
  permissionId: string,
  by: Acting,
  revoked = false
): Promise<void> => {
  await drizzle(env.DB)
    .insert(bindingApprovals)
    .values({
      id: crypto.randomUUID(),
      subjectType: "workflow",
      subjectId: workflowId,
      alias,
      kind: "brain",
      contractId: "grasp.brain@1",
      declarationHash: unique(),
      target: JSON.stringify({ kind: "brain", permissionId }),
      reviewedVersion: 1,
      status: revoked ? "revoked" : "active",
      approvedBy: by.userId,
      approvedAt: new Date(),
      revokedBy: revoked ? by.userId : null,
      revokedAt: revoked ? new Date(Date.now() + 1000) : null,
    });
};

/** A run of version 1 for `principal`, started at `at`, ended a second later unless still running. */
const ran = async (
  workflowId: string,
  principal: Acting,
  at: number,
  status: "running" | "completed" = "completed"
): Promise<string> =>
  await seedResourceRun({
    workflow: workflowId,
    principal: principal.userId,
    status,
    createdAt: at,
    endedAt: status === "running" ? null : at + 1000,
  });

const writeFile = async (
  workflowResourceId: string,
  runId: string,
  at: number
) => {
  const id = crypto.randomUUID();
  await drizzle(env.DB)
    .insert(workflowRunFiles)
    .values({
      id,
      workflowResourceId,
      runId,
      name: id,
      type: "text/plain",
      openedBy: "step",
      openKey: id,
      createdAt: new Date(at),
      finishedAt: new Date(at),
      state: "done",
    });
  return id;
};

describe("a workflow's own files and activity", () => {
  it("hides marked and expired files before cleanup while keeping a long-running run's files", async () => {
    const { ada, workflow } = await greeting();
    const now = Date.now();
    const ended = await ran(workflow.id, ada, now);
    const live = await ran(workflow.id, ada, now, "running");
    const marked = await ran(workflow.id, ada, now + 1000);
    await drizzle(env.DB)
      .update(workflowStartReceipts)
      .set({ detailsRemovedAt: new Date() })
      .where(eq(workflowStartReceipts.id, marked));
    await writeFile(workflow.id, live, now);
    await writeFile(workflow.id, ended, now + 1);
    await writeFile(workflow.id, marked, now + 1000);
    const deadline = now + 1000 + 30 * 86_400_000;
    const listed = async (time: number) => {
      const files = await workflowFiles(env, ada, workflow.id, time);
      return files.map((file) => file.runId);
    };
    await expect(listed(deadline - 1)).resolves.toStrictEqual([ended, live]);
    await expect(listed(deadline)).resolves.toStrictEqual([live]);
    await expect(listed(deadline + 1)).resolves.toStrictEqual([live]);
  });

  it("checks a hundred runs together and limits each person's files to their own", async () => {
    const { ada, uma, workflow } = await greeting();
    const admin = await person("admin");
    const now = Date.now();
    const ids = await Promise.all(
      Array.from({ length: 100 }, async (_, index) => {
        const run = await ran(workflow.id, index % 2 === 0 ? ada : uma, now);
        return await writeFile(workflow.id, run, now + index);
      })
    );
    const listed = async (by: Acting) => {
      const files = await workflowFiles(env, by, workflow.id);
      return files.map((file) => file.id);
    };
    const queries = await recordedQueries(async () => {
      await expect(listed(admin)).resolves.toStrictEqual(ids.toReversed());
    });
    for (const table of ["workflow_run_files", "run_chat_sources"]) {
      expect(queries.filter(({ query }) => query.includes(table))).toHaveLength(
        1
      );
    }
    await expect(listed(ada)).resolves.toStrictEqual(
      ids.filter((_, index) => index % 2 === 0).toReversed()
    );

    // Once a source is missing, even an admin has no eligible runs.
    await storedGrant(
      { type: "workflow", id: workflow.id },
      { type: "connection", id: crypto.randomUUID() },
      ["mail.search"],
      "MAIL"
    );
    const blocked = await recordedQueries(async () => {
      await expect(listed(admin)).resolves.toStrictEqual([]);
    });
    expect(
      blocked.filter(({ query }) => query.includes("workflow_run_files"))
    ).toHaveLength(0);
  });

  it("fills past a refused page, checking a run that spans pages once", async () => {
    const { ada, workflow } = await greeting();
    const now = Date.now();
    const refused = await ran(workflow.id, ada, now);
    const allowed = await ran(workflow.id, ada, now);
    await env.DB.prepare(
      "INSERT INTO run_chat_sources (run_id, source_id, workspace_id, chat_id, agent_id, person_id) VALUES (?, '', '', '', '', '')"
    )
      .bind(refused)
      .run();
    await Promise.all(
      Array.from(
        { length: 101 },
        async (_, index) => await writeFile(workflow.id, refused, now + index)
      )
    );
    const older = await writeFile(workflow.id, allowed, now - 2);
    const newer = await writeFile(workflow.id, allowed, now - 1);
    const queries = await recordedQueries(async () => {
      const files = await workflowFiles(env, ada, workflow.id);
      expect(files.map((file) => file.id)).toStrictEqual([newer, older]);
    });
    const pages = queries.filter(({ query }) =>
      query.includes("workflow_run_files")
    );
    expect(pages).toHaveLength(2);
    expect(
      queries.filter(({ query }) => query.includes("frontier"))
    ).toHaveLength(1);
    const plans = await Promise.all(pages.map(planOf));
    for (const plan of plans) {
      expect(plan.join("\n")).toContain("workflow_run_files_newest_idx");
      expect(plan.join("\n")).not.toContain("TEMP B-TREE");
    }
    expect(
      queries.filter(
        ({ query, values }) =>
          query.includes("run_chat_sources") &&
          JSON.stringify(values).includes(refused)
      )
    ).toHaveLength(1);
  });

  it("requires evidence only until the list is full", async () => {
    const { ada, workflow } = await greeting();
    const now = Date.now();
    const unchecked = await ran(workflow.id, ada, now);
    await writeFile(workflow.id, unchecked, now);
    let availablePages = 0;
    const database = new Proxy(env.DB, {
      get(target, key): unknown {
        if (key === "prepare") {
          return (query: string) => {
            if (query.includes("run_chat_sources")) {
              if (availablePages === 0) {
                throw new Error("Evidence store unavailable");
              }
              availablePages -= 1;
            }
            return target.prepare(query);
          };
        }
        const value: unknown = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await expect(
      workflowFiles({ ...env, DB: database }, ada, workflow.id)
    ).rejects.toThrow("Could not verify workflow file access");

    // One refused file pushes the last allowed file onto the next page.
    // Its run was checked on page one. Only the older run needs a new check.
    const refused = await ran(workflow.id, ada, now);
    await env.DB.prepare(
      "INSERT INTO run_chat_sources (run_id, source_id, workspace_id, chat_id, agent_id, person_id) VALUES (?, '', '', '', '', '')"
    )
      .bind(refused)
      .run();
    await writeFile(workflow.id, refused, now + 101);
    const allowed = await ran(workflow.id, ada, now);
    const ids = await Promise.all(
      Array.from(
        { length: 100 },
        async (_, index) =>
          await writeFile(workflow.id, allowed, now + index + 1)
      )
    );
    availablePages = 1;
    const files = await workflowFiles(
      { ...env, DB: database },
      ada,
      workflow.id
    );
    expect(files.map((file) => file.id)).toStrictEqual(ids.toReversed());
  });

  it("includes recent revocations of older approvals and breaks timestamp ties by ID", async () => {
    const { ada, workflow } = await greeting();
    const brain = await held(workflow.id);
    await bound(workflow.id, "old", brain, ada, true);
    const now = Date.now() + 60_000;
    await drizzle(env.DB)
      .update(bindingApprovals)
      .set({ revokedAt: new Date(now + 1) })
      .where(eq(bindingApprovals.subjectId, workflow.id));
    await env.DB.prepare(`INSERT INTO binding_approvals
      (id, subject_type, subject_id, alias, kind, contract_id, declaration_hash, target, reviewed_version, status, approved_by, approved_at)
      SELECT ? || value, subject_type, subject_id, 'binding' || value, kind, contract_id, declaration_hash, target, reviewed_version, 'active', approved_by, ?
      FROM binding_approvals, json_each(?) WHERE subject_id = ?`)
      .bind(
        unique(),
        now,
        JSON.stringify(Array.from({ length: 100 }, (_, i) => i)),
        workflow.id
      )
      .run();
    const entries = await workflowActivity(env, ada, workflow.id);
    expect(entries).toHaveLength(100);
    expect(entries.slice(0, 3)).toMatchObject([
      { change: "revoked", alias: "old" },
      { change: "approved", alias: "binding99" },
      { change: "approved", alias: "binding98" },
    ]);
  });

  it("tells what happened to it, newest first: versions, bindings approved and revoked, and runs as the reader may see them", async () => {
    const { ada, uma, workflow } = await greeting();
    const brain = await held(workflow.id);
    await bound(workflow.id, "handbook", brain, ada, true);
    const now = Date.now() + 60_000;
    const umas = await ran(workflow.id, uma, now);
    const adas = await ran(workflow.id, ada, now + 5000, "running");

    const whose = new Map([
      [umas, "uma"],
      [adas, "ada"],
    ]);
    const shape = (entries: Awaited<ReturnType<typeof workflowActivity>>) =>
      entries.map((entry) => {
        if (entry.kind === "run") {
          return `${entry.change} ${whose.get(entry.runId) ?? "?"}`;
        }
        if (entry.kind === "binding") {
          return `${entry.change} ${entry.alias}`;
        }
        return `version ${entry.version}`;
      });

    expect({
      ada: shape(await workflowActivity(env, ada, workflow.id)),
      uma: shape(await workflowActivity(env, uma, workflow.id)),
    }).toStrictEqual({
      ada: [
        "started ada",
        "ended uma",
        "started uma",
        "revoked handbook",
        "approved handbook",
        "version 1",
      ],
      // A user sees their own runs only.
      uma: [
        "ended uma",
        "started uma",
        "revoked handbook",
        "approved handbook",
        "version 1",
      ],
    });
  });
});
