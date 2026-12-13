import type { Role } from "@grasp-os/shared/roles";
import { describe, expect, it } from "vite-plus/test";

import { mockIdp } from "./idp.ts";
import { fullScan, planOf, recordedQueries } from "./query-plans.ts";
import { seedResourceRun } from "./runs.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";

// Counts could reveal a workflow to someone with no role in it or include
// another person's runs for a user. They could also count a run on the
// wrong UTC day, under the wrong outcome or outside the window, or skip
// an empty day. A read could accept a window outside 1–90 whole days or
// scan the entire runs table.

const idp = mockIdp();

const personApi = async (role: Role) => await signedInApi(idp, role);

const day = 24 * 60 * 60 * 1000;

/** The start of the UTC day `ago` days before today. */
const dayStart = (ago: number): number =>
  (Math.floor(Date.now() / day) - ago) * day;

/** `YYYY-MM-DD` of the UTC day `ago` days before today. */
const dateOf = (ago: number): string =>
  new Date(dayStart(ago)).toISOString().slice(0, 10);

/** A day of the window with no runs. */
const none = (ago: number) => ({
  day: dateOf(ago),
  completed: 0,
  failed: 0,
});

describe("runs over time", () => {
  it("counts an independent workflow's runs as its page lists them: every run for its builders, their own for its users", async () => {
    const [owner, user, stranger] = await Promise.all([
      personApi("builder"),
      personApi("user"),
      personApi("builder"),
    ]);
    const workflow = await owner.api.workflowResources.create(
      `intake-${unique()}`
    );
    await owner.api.workflowResources.members.add(workflow.id, {
      type: "person",
      id: user.userId,
      role: "user",
    });
    await Promise.all([
      seedResourceRun({
        workflow: workflow.id,
        principal: owner.userId,
        status: "completed",
        createdAt: dayStart(0),
      }),
      seedResourceRun({
        workflow: workflow.id,
        principal: user.userId,
        status: "failed",
        createdAt: dayStart(1),
      }),
      seedResourceRun({
        workflow: workflow.id,
        principal: user.userId,
        status: "running",
        createdAt: dayStart(1),
      }),
      // Before the week.
      seedResourceRun({
        workflow: workflow.id,
        principal: owner.userId,
        status: "completed",
        createdAt: dayStart(9),
      }),
    ]);
    const [asOwner, asUser, asStranger] = await Promise.all([
      owner.api.workflows.activity(),
      user.api.workflows.activity(),
      stranger.api.workflows.activity(),
    ]);
    expect({
      owner: [asOwner.days.slice(-2), asOwner.runs.total],
      user: [asUser.days.slice(-2), asUser.runs.total],
      stranger: asStranger.runs.total,
    }).toStrictEqual({
      owner: [
        [
          { ...none(1), failed: 1 },
          { ...none(0), completed: 1 },
        ],
        3,
      ],
      user: [[{ ...none(1), failed: 1 }, none(0)], 2],
      stranger: 0,
    });
  });

  it("returns every day of the window, with nothing counted, before anything ran", async () => {
    const person = await personApi("builder");
    const activity = await person.api.workflows.activity({ days: 1 });
    expect(activity).toStrictEqual({
      days: [none(0)],
      runs: { total: 0 },
    });
  });

  it("refuses a window of other than 1 to 90 whole days", async () => {
    const { api } = await personApi("builder");
    const read = async (query?: unknown) =>
      await outcome(
        api.workflows.activity(
          // SAFETY: invalid on purpose: anything a client can send, as Cap'n
          // Web checks no types, so core must.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          query as never
        )
      );
    expect({
      none: await read(),
      one: await read({ days: 1 }),
      ninety: await read({ days: 90 }),
      zero: await read({ days: 0 }),
      longer: await read({ days: 91 }),
      part: await read({ days: 1.5 }),
      text: await read({ days: "7" }),
      more: await read({ days: 7, app: "other" }),
    }).toStrictEqual({
      none: "ok",
      one: "ok",
      ninety: "ok",
      zero: "workflow.invalid",
      longer: "workflow.invalid",
      part: "workflow.invalid",
      text: "workflow.invalid",
      more: "workflow.invalid",
    });
  });

  it("reads the window's runs of the person's workflows by index, with no statistics to go by", async () => {
    const owner = await personApi("admin");
    const workflow = await owner.api.workflowResources.create(
      `intake-${unique()}`
    );
    await seedResourceRun({
      workflow: workflow.id,
      principal: owner.userId,
      status: "completed",
      createdAt: dayStart(0),
    });
    const queries = await recordedQueries(
      async () => await owner.api.workflows.activity({ days: 90 })
    );
    const plans = await Promise.all(
      queries
        .filter(({ query }) => query.includes('"workflow_resource_runs"'))
        .map(async (recorded) => ({
          query: recorded.query,
          plan: await planOf(recorded),
        }))
    );
    // Each reads the runs by the start of their workflow's runs.
    expect({
      read: plans.length,
      fullScans: plans.filter(({ plan }) =>
        plan.some((step) => fullScan.test(step))
      ),
      byStart: plans.every(({ plan }) =>
        plan.some((step) => step.includes("workflow_resource_runs_newest_idx"))
      ),
    }).toStrictEqual({ read: 1, fullScans: [], byStart: true });
  });
});
