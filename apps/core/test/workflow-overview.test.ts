import type { Role } from "@grasp-os/shared/roles";
import { failedRunDays, runsPageSize } from "@grasp-os/shared/workflows";
import type { RunFilter } from "@grasp-os/shared/workflows";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { revokeBinding } from "../src/bindings/approvals.ts";
import { listAllRuns } from "../src/workflows/overview.ts";
import {
  connectHubspot,
  connectingAdmin,
  crmWorkflow,
} from "./hubspot-workflow.ts";
import { mockIdp } from "./idp.ts";
import { fullScan, planOf, recordedQueries } from "./query-plans.ts";
import { seedResourceRun } from "./runs.ts";
import { signedInApi, unique } from "./sign-in.ts";

// The Workflows page: every independent workflow a person has a role in,
// the runs across them, and the workflows that use a connection. What
// could go wrong: a workflow or run someone has no role in showing up,
// counts that count the wrong runs, or a workflow listed to someone it
// isn't shared with, or still listed once its approval goes. A workflow's
// use of a connection runs as a JSON workflow.

const idp = mockIdp();

const personApi = async (role: Role) => await signedInApi(idp, role);
type Person = Awaited<ReturnType<typeof personApi>>;

/** The IDs of the workflows `person` is told use `connection`. */
const workflowsUsing = async (
  person: {
    api: { workflows: Pick<Person["api"]["workflows"], "byConnection"> };
  },
  connection: string
): Promise<string[]> => {
  const uses = await person.api.workflows.byConnection();
  const using = uses.find(({ connectionId }) => connectionId === connection);
  return (using?.workflows ?? []).map(({ id }) => id);
};

/**
 * A decision of the run `run` at its step `step`, opened at `openedAt`
 * (now, unless given): open until `expiresAt`.
 */
const seedDecision = async (
  run: string,
  step: string,
  expiresAt: number,
  openedAt = Date.now()
): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO workflow_decisions (id, resource_run_id, step, deciders, description, status, opened_at, expires_at) VALUES (?, ?, ?, 'role:admin', 'Approve it', 'open', ?, ?)"
  )
    .bind(`decision-${unique()}`, run, step, openedAt, expiresAt)
    .run();
};

/**
 * A cancel of the run `run` by `principal`, through an App's page, in
 * `state`: admitted until the engine stops the run, or superseded when the
 * run went on to end otherwise first.
 */
const seedCancel = async (
  run: string,
  principal: string,
  state: "admitted" | "superseded"
): Promise<void> => {
  const app = crypto.randomUUID();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO apps (id, name, description, owner_id, created_at) VALUES (?, 'Desk', '', ?, ?)"
    ).bind(app, principal, now),
    env.DB.prepare(
      "INSERT INTO workflow_resource_run_controls (id, run_id, app_id, principal_id, key, kind, state, created_at, next_at, generation) VALUES (?, ?, ?, ?, ?, 'cancel', ?, ?, ?, 1)"
    ).bind(
      crypto.randomUUID(),
      run,
      app,
      principal,
      "0".repeat(32),
      state,
      now,
      now
    ),
  ]);
};

/**
 * The independent workflows `person` sees summed up, each with its owner's
 * ID for its owner.
 */
const independent = async (person: Person) => {
  const all = await person.api.workflows.overview();
  return all.map((row) => ({ ...row, owner: row.owner.userId }));
};

/** The runs `person` is listed under `filter`, by ID, in their order. */
const runsOf = async (person: Person, filter: RunFilter): Promise<string[]> => {
  const { runs } = await person.api.workflows.runs(filter);
  return runs.map(({ id }) => id);
};

/** A statement that groups what it reads: a count. */
const grouped = /group by/iu;

const minute = 60_000;
const day = 24 * 60 * minute;

// Signing people in and connecting accounts takes longer than the
// default five seconds on a loaded runner. Sixty is room for a slow
// runner, not for a hang.
const buildTime = { timeout: 60_000 };

describe("the Workflows page", buildTime, () => {
  it("lists the independent workflows a person has a role in, each summed up from the runs its page lists them", async () => {
    const [owner, user, stranger] = await Promise.all([
      personApi("builder"),
      personApi("user"),
      personApi("builder"),
    ]);
    // Called what its owner named it, beside the name that is its key.
    const workflow = await owner.api.workflowResources.create(
      `intake-${unique()}`,
      "Invoice intake"
    );
    await owner.api.workflowResources.members.add(workflow.id, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    const now = Date.now();
    const runs = await Promise.all([
      seedResourceRun({
        workflow: workflow.id,
        principal: owner.userId,
        status: "completed",
        createdAt: now - day,
      }),
      // Failed, but before the failures counted.
      seedResourceRun({
        workflow: workflow.id,
        principal: owner.userId,
        status: "failed",
        createdAt: now - (failedRunDays + 1) * day,
      }),
      seedResourceRun({
        workflow: workflow.id,
        principal: user.userId,
        status: "failed",
        createdAt: now - minute * 2,
      }),
      seedResourceRun({
        workflow: workflow.id,
        principal: owner.userId,
        status: "running",
        createdAt: now - minute,
      }),
    ]);
    const [usersLatest, ownersLatest] = runs.slice(2);
    const summary = (change: object) => ({
      workflowId: workflow.id,
      name: workflow.name,
      title: "Invoice intake",
      version: null,
      owner: owner.userId,
      waiting: 0,
      unapproved: 0,
      ...change,
    });
    expect({
      owner: await independent(owner),
      user: await independent(user),
      stranger: await independent(stranger),
    }).toStrictEqual({
      // Its builder sees every run.
      owner: [
        summary({
          lastRun: {
            id: ownersLatest,
            status: "running",
            createdAt: new Date(now - minute).toISOString(),
          },
          failed: 1,
          handled: 1,
        }),
      ],
      // Its user, their own alone.
      user: [
        summary({
          lastRun: {
            id: usersLatest,
            status: "failed",
            createdAt: new Date(now - minute * 2).toISOString(),
          },
          failed: 1,
          handled: 0,
        }),
      ],
      stranger: [],
    });
  });

  it("keeps a waiting run once at its original status when it fails during the listing", async () => {
    const owner = await personApi("builder");
    const workflow = await owner.api.workflowResources.create(
      `intake-${unique()}`
    );
    const now = Date.now();
    const id = await seedResourceRun({
      workflow: workflow.id,
      principal: owner.userId,
      status: "running",
      createdAt: now,
    });
    await seedDecision(id, "review", now + day);
    const by = {
      userId: owner.userId,
      role: "builder" as const,
      teams: [],
      staff: false,
    };
    // Fail it immediately after the page is read, before decision and queue lookups.
    const database = new Proxy(env.DB, {
      get(target, key): unknown {
        if (key === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            const result = await target.batch(statements);
            if (statements.length === 3) {
              await target
                .prepare(
                  "UPDATE workflow_resource_runs SET status = 'failed', ended_at = ? WHERE id = ?"
                )
                .bind(now, id)
                .run();
            }
            return result;
          };
        }
        const value: unknown = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const first = await listAllRuns({ ...env, DB: database }, by);
    const next = await listAllRuns(env, by);
    expect(first.runs).toMatchObject([
      { id, status: "waiting", endedAt: null },
    ]);
    expect(next.runs).toMatchObject([
      { id, status: "failed", endedAt: new Date(now).toISOString() },
    ]);
  });

  it("lists only the runs of the status asked for, and none while none has it", async () => {
    const owner = await personApi("builder");
    const workflow = await owner.api.workflowResources.create(
      `intake-${unique()}`
    );
    const now = Date.now();
    const [running, completed] = await Promise.all([
      seedResourceRun({
        workflow: workflow.id,
        principal: owner.userId,
        status: "running",
        createdAt: now - minute,
      }),
      seedResourceRun({
        workflow: workflow.id,
        principal: owner.userId,
        status: "completed",
        createdAt: now - minute * 2,
      }),
    ]);
    const ids = async (status: "failed" | "running" | "done") => {
      const { runs } = await owner.api.workflows.runs({ status });
      return runs.map(({ id }) => id);
    };
    const beforeAFailure = await ids("failed");
    const failed = await seedResourceRun({
      workflow: workflow.id,
      principal: owner.userId,
      status: "failed",
      createdAt: now - minute * 3,
    });

    expect({
      beforeAFailure,
      failed: await ids("failed"),
      running: await ids("running"),
      done: await ids("done"),
    }).toStrictEqual({
      beforeAFailure: [],
      failed: [failed],
      running: [running],
      done: [completed],
    });
  });

  it("lists one workflow's runs whatever others ran since, a user's own alone, and none of one they have no role in", async () => {
    const [owner, user, stranger] = await Promise.all([
      personApi("builder"),
      personApi("user"),
      personApi("builder"),
    ]);
    const [busy, quiet] = await Promise.all([
      owner.api.workflowResources.create(`busy-${unique()}`),
      owner.api.workflowResources.create(`quiet-${unique()}`),
    ]);
    await owner.api.workflowResources.members.add(quiet.id, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    const now = Date.now();
    const old = now - day;
    // More than a page of the busy one's, all newer.
    await Promise.all(
      Array.from(
        { length: runsPageSize + 1 },
        async (_, at) =>
          await seedResourceRun({
            workflow: busy.id,
            principal: owner.userId,
            status: "completed",
            createdAt: now - at,
          })
      )
    );
    const [failed, mine] = await Promise.all([
      seedResourceRun({
        workflow: quiet.id,
        principal: owner.userId,
        status: "failed",
        createdAt: old,
      }),
      seedResourceRun({
        workflow: quiet.id,
        principal: user.userId,
        status: "completed",
        createdAt: old,
      }),
    ]);

    expect({
      owner: await runsOf(owner, { workflow: quiet.id }),
      failed: await runsOf(owner, { workflow: quiet.id, status: "failed" }),
      user: await runsOf(user, { workflow: quiet.id }),
      stranger: await runsOf(stranger, { workflow: quiet.id }),
    }).toStrictEqual({
      owner: [failed, mine],
      failed: [failed],
      user: [mine],
      stranger: [],
    });
  });

  it("goes on from a page to the runs after it, each once, across waiting, failed and the rest, and refuses a place that isn't one", async () => {
    const [owner, colleague] = await Promise.all([
      personApi("builder"),
      personApi("builder"),
    ]);
    // One they build and one they use, whose runs each page merges.
    const [built, used] = await Promise.all([
      owner.api.workflowResources.create(`intake-${unique()}`),
      colleague.api.workflowResources.create(`intake-${unique()}`),
    ]);
    await colleague.api.workflowResources.members.add(used.id, {
      type: "person",
      id: owner.userId,
      role: "user",
    });
    const now = Date.now();
    // A colleague's run of the one they use, which no page of theirs has.
    await seedResourceRun({
      workflow: used.id,
      principal: colleague.userId,
      status: "completed",
      createdAt: now,
    });
    const seeded = async (
      count: number,
      status: "running" | "failed" | "completed"
    ) =>
      await Promise.all(
        Array.from(
          { length: count },
          async (_, at) =>
            await seedResourceRun({
              workflow: at % 2 === 0 ? built.id : used.id,
              principal: owner.userId,
              status,
              // Pairs share a moment, so the ID breaks a tie on every page.
              createdAt: now - Math.floor(at / 2) * minute,
            })
        )
      );
    const [waiting, failed, done] = await Promise.all([
      seeded(2, "running"),
      seeded(runsPageSize, "failed"),
      seeded(runsPageSize, "completed"),
    ]);
    await Promise.all(
      waiting.map(async (run) => {
        await seedDecision(run, "review", now + day, now);
      })
    );
    const pages: string[][] = [];
    let after: string | undefined;
    do {
      // oxlint-disable-next-line no-await-in-loop -- each page goes on from the last
      const page = await owner.api.workflows.runs(
        after === undefined ? {} : { after }
      );
      pages.push(page.runs.map(({ id }) => id));
      after = page.next ?? undefined;
    } while (after !== undefined);

    expect(pages.map(({ length }) => length)).toStrictEqual([
      runsPageSize,
      runsPageSize,
      2,
    ]);
    const all = pages.flat();
    expect({
      waiting: all.slice(0, 2).toSorted(),
      failed: all.slice(2, 2 + runsPageSize).toSorted(),
      done: all.slice(2 + runsPageSize).toSorted(),
    }).toStrictEqual({
      waiting: waiting.toSorted(),
      failed: failed.toSorted(),
      done: done.toSorted(),
    });
    await expect(
      owner.api.workflows.runs({ after: "elsewhere" })
    ).rejects.toMatchObject({ code: "workflow.invalid" });
  });

  it("says what started each run, on the list and on its workflow's page, and only that a trigger did once it is gone", async () => {
    const owner = await personApi("builder");
    const workflow = await owner.api.workflowResources.create(
      `intake-${unique()}`
    );
    const now = Date.now();
    const trigger = `trigger-${unique()}`;
    const invokers = [
      { type: "person", id: owner.userId },
      { type: "trigger", id: trigger },
      { type: "trigger", id: "gone" },
      { type: "agent", id: "agent" },
    ] as const;
    await env.DB.prepare(
      "INSERT INTO trigger_resources (id, owner_id, kind, enabled, created_at, workflow_resource_id) VALUES (?, ?, 'email', 1, ?, ?)"
    )
      .bind(trigger, owner.userId, now, workflow.id)
      .run();
    await Promise.all(
      invokers.map(
        async (invoker, at) =>
          await seedResourceRun({
            workflow: workflow.id,
            principal: owner.userId,
            status: "completed",
            createdAt: now - at * minute,
            invoker,
          })
      )
    );
    const [listed, own] = await Promise.all([
      owner.api.workflows.runs(),
      owner.api.workflowResources.runs(workflow.id),
    ]);
    const sources = ["person", "email", "trigger", "agent"];

    expect({
      listed: listed.runs.map(({ source }) => source),
      own: own.map(({ source }) => source),
    }).toStrictEqual({ listed: sources, own: sources });
  });

  it("counts and lists a run waiting for a decision once, however many it waits for, and none that ended, whose decision is past its deadline, or whose cancel was admitted", async () => {
    const owner = await personApi("builder");
    const workflow = await owner.api.workflowResources.create(
      `intake-${unique()}`
    );
    const now = Date.now();
    const seeded = async (status: "running" | "completed", createdAt: number) =>
      await seedResourceRun({
        workflow: workflow.id,
        principal: owner.userId,
        status,
        createdAt,
      });
    const [waiting, ended, lapsed, cancelling, uncancelled] = await Promise.all(
      [
        seeded("running", now - minute),
        seeded("completed", now - minute),
        seeded("running", now - minute),
        // The latest run: cancelled, the engine yet to stop it.
        seeded("running", now),
        // A cancel superseded: the run went on, and still waits.
        seeded("running", now - 2 * minute),
      ]
    );
    // The waiting list comes latest to wait first: `waiting` asked last.
    await Promise.all([
      seedDecision(waiting, "review", now + day, now - minute),
      seedDecision(waiting, "sign", now + day, now),
      seedDecision(ended, "review", now + day),
      seedDecision(lapsed, "review", now - minute),
      seedDecision(cancelling, "review", now + day),
      seedDecision(uncancelled, "review", now + day, now - 2 * minute),
    ]);
    await Promise.all([
      seedCancel(cancelling, owner.userId, "admitted"),
      seedCancel(uncancelled, owner.userId, "superseded"),
    ]);
    const [[summary], listed, all] = await Promise.all([
      independent(owner),
      owner.api.workflows.runs({ status: "waiting" }),
      owner.api.workflows.runs(),
    ]);
    // A cancelled run shows as running until the engine stops it, as
    // answering its decision is refused (decisions.ts).
    expect({
      waiting: summary?.waiting,
      latest: summary?.lastRun?.status,
      listed: listed.runs.map(({ id, status }) => ({ id, status })),
      cancelling: all.runs.find(({ id }) => id === cancelling)?.status,
    }).toStrictEqual({
      waiting: 2,
      latest: "running",
      listed: [
        { id: waiting, status: "waiting" },
        { id: uncancelled, status: "waiting" },
      ],
      cancelling: "running",
    });
  });

  it("reads runs by an index, never every run, with no statistics to go by", async () => {
    const owner = await personApi("admin");
    const workflow = await owner.api.workflowResources.create(
      `intake-${unique()}`
    );
    const now = Date.now();
    const runs = await Promise.all(
      (["running", "failed", "completed"] as const).map(
        async (status) =>
          await seedResourceRun({
            workflow: workflow.id,
            principal: owner.userId,
            status,
            createdAt: now,
          })
      )
    );
    await seedDecision(runs[0] ?? "", "review", now + day);
    // Someone who may see few of everyone's runs.
    const user = await personApi("user");
    await owner.api.workflowResources.members.add(workflow.id, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    // A fresh D1 has no statistics: SQLite goes by the queries alone.
    const stats = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE name LIKE 'sqlite_stat%'"
    ).all();
    const { api } = owner;
    // The Workflows page reads the overview. The Runs tab
    // lists every run, or the waiting ones.
    const calls = {
      overview: async () => await api.workflows.overview(),
      all: async () => await api.workflows.runs(),
      waiting: async () => await api.workflows.runs({ status: "waiting" }),
      one: async () => await api.workflows.runs({ workflow: workflow.id }),
      own: async () => await user.api.workflows.runs(),
      ownDone: async () => await user.api.workflows.runs({ status: "done" }),
      ownRunning: async () =>
        await user.api.workflows.runs({ status: "running" }),
      ownFailed: async () =>
        await user.api.workflows.runs({ status: "failed" }),
    };
    const plans = [];
    for (const [call, run] of Object.entries(calls)) {
      // oxlint-disable-next-line no-await-in-loop -- one call's statements at a time
      const queries = await recordedQueries(run);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const planned = await Promise.all(
        queries
          .filter(({ query }) => query.includes('"workflow_resource_runs"'))
          .map(async (recorded) => ({
            call,
            query: recorded.query,
            plan: await planOf(recorded),
          }))
      );
      plans.push(...planned);
    }
    // Finished runs pile up. No read of the overview or the runs reads the
    // table whole, and a count looks its runs up, never walks every run
    // (by any index) to find the few that wait or ended lately: a list
    // may walk an index in its own order, as it stops at a page.
    expect({
      stats: stats.results,
      calls: [...new Set(plans.map(({ call }) => call))],
      fullScans: plans.filter(({ plan }) =>
        plan.some((step) => fullScan.test(step))
      ),
      // One workflow's runs, and those of someone who isn't an admin, are
      // looked up by their workflow, never found in a walk of everyone's.
      walksForFew: plans.filter(
        ({ call, plan }) =>
          (call === "one" || call.startsWith("own")) &&
          plan.some(
            (step) =>
              step.includes(" workflow_resource_runs ") &&
              !/\((?:id|workflow_resource_id)=\?/u.test(step)
          )
      ),
      // Of a workflow someone only uses (the union's second half), nothing
      // of a colleague's is read.
      colleaguesRead: plans.filter(
        ({ call, plan }) =>
          call.startsWith("own") &&
          plan
            .slice(plan.indexOf("UNION ALL"))
            .some((step) =>
              /workflow_resource_id=\?(?! AND principal_id)/u.test(step)
            )
      ),
      // Whether a run waits, and by which decision last, is read from its
      // own decisions, never from everyone's open ones for each run. Only a
      // list of the decisions themselves starts from the open ones.
      everyonesDecisions: plans.filter(({ query, plan }) => {
        const ofEachRun = query.includes('from "workflow_decisions"')
          ? " later "
          : / (?:workflow_decisions|later) /u;
        return plan.some(
          (step) =>
            step.search(ofEachRun) !== -1 &&
            !step.includes("(resource_run_id=?")
        );
      }),
      countWalks: plans.filter(
        ({ query, plan }) =>
          grouped.test(query) &&
          plan.some((step) => step.startsWith("SCAN workflow_resource_runs"))
      ),
    }).toStrictEqual({
      stats: [],
      calls: Object.keys(calls),
      fullScans: [],
      walksForFew: [],
      colleaguesRead: [],
      everyonesDecisions: [],
      countWalks: [],
    });
  });

  it("lists an independent workflow that uses a connection through its approved binding, for those who can open it, until the approval goes", async () => {
    const by = await connectingAdmin(idp);
    const [{ id: hubspot }, builder] = await Promise.all([
      connectHubspot(by),
      personApi("builder"),
    ]);
    const workflow = await crmWorkflow(by, hubspot);
    const asAdmin = { api: { workflows: by.workflows } };

    const unapproved = async (): Promise<number | undefined> => {
      const all = await by.workflows.overview();
      return all.find(({ workflowId }) => workflowId === workflow.id)
        ?.unapproved;
    };
    // Its other connection, which no admin approved yet.
    await expect(unapproved()).resolves.toBe(1);
    await expect(
      Promise.all([
        workflowsUsing(asAdmin, hubspot),
        // Not shared with them, so not theirs to see.
        workflowsUsing(builder, hubspot),
      ])
    ).resolves.toStrictEqual([[workflow.id], []]);

    await revokeBinding(
      env,
      by.identity,
      { type: "workflow", id: workflow.id },
      workflow.approval
    );
    await expect(workflowsUsing(asAdmin, hubspot)).resolves.toStrictEqual([]);
    await expect(unapproved()).resolves.toBe(2);
  });
});
