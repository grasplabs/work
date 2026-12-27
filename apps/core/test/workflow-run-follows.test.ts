import { v } from "@grasp-os/runtime/app";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WorkflowRunTrace } from "@grasp-os/shared/workflow-diagrams";
import { maxCandidateLifetimeMs } from "@grasp-os/shared/workflow-resources";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { evictDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import type { Acting } from "../src/auth/identity.ts";
import { approveBinding } from "../src/bindings/approvals.ts";
import {
  answerDecision,
  confirmDecision,
  reviewDecision,
} from "../src/decisions/decisions.ts";
import { reopenJitter } from "../src/rpc/upstream.ts";
import {
  startCandidateRun,
  sweepCandidateRuns,
} from "../src/workflows/candidate-runs.ts";
import { publishCatalogContract } from "../src/workflows/catalog.ts";
import { workflowDraft, editWorkflowDraft } from "../src/workflows/editor.ts";
import { runObjectOf } from "../src/workflows/engine.ts";
import { startItemTest } from "../src/workflows/item-tests.ts";
import {
  shareWorkflowResource,
  unshareWorkflowResource,
} from "../src/workflows/members.ts";
import { createWorkflowResource } from "../src/workflows/resources.ts";
import { startWorkflow } from "../src/workflows/starts.ts";
import { mockIdp } from "./idp.ts";
import { objectSchema } from "./json-workflow-apps.ts";
import {
  endedCandidateRun,
  endedRun,
  pageOf,
  readUntil,
} from "./run-follows.ts";
import { whileEngineRefuses } from "./runs.ts";
import { person as identityOf } from "./sealed-apps.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";

// A run followed as it goes, over the session API, as a page follows it
// (workflows/resources-rpc.ts, `watchRun`, `watchCandidateRun`): the run's
// own object tells the page each time the run changed, with nothing of it
// (run-followers.ts), and the page reads it again. Only whoever may read
// the run follows it: the person it acts for and the workflow's builders,
// a test run its builders; checked again before each telling. No test here
// waits on a clock: each waits for what the page is told.

const idp = mockIdp();

/** A person signed in over a real session, with how core's checks name them. */
const signedIn = async (role: "builder" | "user") => {
  const session = await signedInApi(idp, role);
  const acting: Acting = {
    userId: session.userId,
    role,
    teams: [],
    staff: false,
  };
  return { ...session, acting };
};

/** Whether a trace shows a step waiting. */
const waits = (trace: WorkflowRunTrace): boolean =>
  trace.steps.some(({ state }) => state === "waiting");

/**
 * A live workflow of `builder`'s whose run asks `reviewer` to decide, then
 * ends: its ID.
 */
const deciding = async (builder: Acting, reviewer: Acting): Promise<string> => {
  const admin = await identityOf("admin");
  const contract = `approval-${unique()}`;
  await publishCatalogContract(env, admin, {
    key: contract,
    kind: "decision",
    input: JSON.stringify(v.object({ who: v.string() }).descriptor),
    response: JSON.stringify(v.object({ comment: v.string() }).descriptor),
  });
  const workflow = await createWorkflowResource(
    env,
    builder,
    `followed-${unique()}`
  );
  await publishDefinition(
    env,
    builder,
    workflow.id,
    JSON.stringify({
      $schema: workflowSchemaUrl,
      args: objectSchema({ who: { kind: "string" } }),
      returns: objectSchema({ status: { kind: "string" } }),
      result: { status: "done" },
      bindings: { decisions: { approval: { contract } } },
      steps: [
        {
          id: "ask",
          type: "decide",
          decision: "approval",
          recipients: [`person:${reviewer.userId}`],
          prompt: "Greet them?",
          input: { who: { $expr: "args.who" } },
        },
      ],
    })
  );
  await approveBinding(
    env,
    admin,
    { type: "workflow", id: workflow.id },
    {
      alias: "approval",
      target: { kind: "decision", deciders: [`person:${reviewer.userId}`] },
      reviewed: { version: 1 },
    }
  );
  return workflow.id;
};

/** A live workflow of `builder`'s whose run ends as it starts: its ID. */
const endingAtOnce = async (builder: Acting): Promise<string> => {
  const workflow = await createWorkflowResource(
    env,
    builder,
    `ending-${unique()}`
  );
  await publishDefinition(
    env,
    builder,
    workflow.id,
    JSON.stringify({
      $schema: workflowSchemaUrl,
      args: objectSchema({ who: { kind: "string" } }),
      returns: objectSchema({ status: { kind: "string" } }),
      result: { status: { $expr: "args.who" } },
      steps: [idleStep],
    })
  );
  return workflow.id;
};

/** Starts workflow `id`'s live version for `by`: the run's ID. */
const started = async (by: Acting, id: string): Promise<string> => {
  const { runId } = await startWorkflow(
    env,
    { type: "person", person: by },
    id,
    {
      expected: 1,
      args: { who: "Ada" },
      key: unique(),
    }
  );
  if (runId === null) {
    throw new Error("The start made a run");
  }
  return runId;
};

/** `reviewer` answers the decision run `runId` waits on. */
const answered = async (
  reviewer: Acting & Identity,
  runId: string
): Promise<void> => {
  const decision = await env.DB.prepare(
    "SELECT id FROM workflow_decisions WHERE resource_run_id = ?"
  )
    .bind(runId)
    .first<{ id: string }>();
  if (decision === null) {
    throw new Error("The run opened no decision");
  }
  const answer = { approved: true, payload: { comment: "Looks right" } };
  const review = await reviewDecision(env, reviewer, decision.id, answer);
  if (review.state !== "review") {
    throw new Error("Nothing to review");
  }
  const { confirmation } = await confirmDecision(
    env,
    reviewer,
    decision.id,
    review.decision.revision,
    review.response
  );
  await answerDecision(
    env,
    reviewer,
    decision.id,
    review.response,
    confirmation
  );
};

/** How a follow and a read of the same run each came out. */
const settled = async ({
  follow,
  read,
}: {
  follow: Promise<string>;
  read: Promise<string>;
}) => ({ follow: await follow, read: await read });

/**
 * Run `runId` of workflow `id` (`deciding`) once it ended: `builder`
 * follows it until it waits on its decision, which `reviewer` then
 * answers, and on to its end.
 */
const answeredToEnd = async (
  builder: Awaited<ReturnType<typeof signedIn>>,
  reviewer: Acting & Identity,
  id: string,
  runId: string
) => {
  const page = pageOf();
  const subscription = await builder.api.workflowResources.watchRun(
    id,
    runId,
    page.onTold
  );
  try {
    await readUntil(
      page,
      async () => await builder.api.workflowResources.runTrace(id, runId),
      waits
    );
    const toldWaiting = page.told.length;
    await answered(reviewer, runId);
    return await readUntil(
      page,
      async () => await builder.api.workflowResources.run(id, runId),
      (run) => run.endedAt !== null,
      toldWaiting
    );
  } finally {
    await subscription.release();
  }
};

describe("a run followed over the session API", () => {
  it("tells the page, with nothing, each time the run changed: its wait for a decision, then its end once answered", async () => {
    const builder = await signedIn("builder");
    const reviewer = await identityOf("user");
    const id = await deciding(builder.acting, reviewer);
    const runId = await started(builder.acting, id);
    const page = pageOf();
    const subscription = await builder.api.workflowResources.watchRun(
      id,
      runId,
      page.onTold
    );
    const trace = async () =>
      await builder.api.workflowResources.runTrace(id, runId);

    const waiting = await readUntil(page, trace, waits);
    const toldWaiting = page.told.length;
    await answered(reviewer, runId);
    const ended = await readUntil(
      page,
      async () => await builder.api.workflowResources.run(id, runId),
      (run) => run.endedAt !== null,
      toldWaiting
    );
    await subscription.release();

    expect({
      waiting: waiting.steps.map(({ task, state }) => `${task} ${state}`),
      ended: ended.status,
      // A telling carries nothing: what the page shows, it reads.
      told: page.told.every(
        (telling) => JSON.stringify(telling) === JSON.stringify({})
      ),
    }).toStrictEqual({
      waiting: ["ask reached", "ask waiting"],
      ended: "completed",
      told: true,
    });
  });

  it("is followed by the person the run acts for and by the workflow's builders, and by nobody else", async () => {
    const builder = await signedIn("builder");
    const starter = await signedIn("user");
    const colleague = await signedIn("user");
    const reviewer = await identityOf("user");
    const id = await deciding(builder.acting, reviewer);
    for (const { acting } of [starter, colleague]) {
      // oxlint-disable-next-line no-await-in-loop -- one share after the other
      await shareWorkflowResource(env, builder.acting, id, {
        type: "person",
        id: acting.userId,
        role: "user",
      });
    }
    const other = await createWorkflowResource(
      env,
      builder.acting,
      `other-${unique()}`
    );
    const runId = await started(starter.acting, id);
    const follows = async (
      who: typeof builder,
      workflow: string
    ): Promise<string> => {
      const page = pageOf();
      return await outcome(
        (async () => {
          const subscription = await who.api.workflowResources.watchRun(
            workflow,
            runId,
            page.onTold
          );
          // Told once as it follows: the run as it is now is read. Let go
          // of after that.
          await page.toldTimes(1);
          await subscription.release();
        })()
      );
    };
    const followed = {
      starter: await follows(starter, id),
      builder: await follows(builder, id),
      colleague: await follows(colleague, id),
      underAnotherWorkflow: await follows(builder, other.id),
    };
    // The run answered, and followed to its end: nothing of it left going.
    const { status } = await answeredToEnd(builder, reviewer, id, runId);

    expect({ followed, status }).toStrictEqual({
      followed: {
        starter: "ok",
        builder: "ok",
        colleague: "workflow.run_unavailable",
        underAnotherWorkflow: "workflow.run_unavailable",
      },
      status: "completed",
    });
  });

  it("tells a person who may no longer read the run nothing more, and lets go of their page at its next change", async () => {
    const builder = await signedIn("builder");
    const starter = await signedIn("user");
    const reviewer = await identityOf("user");
    const id = await deciding(builder.acting, reviewer);
    await shareWorkflowResource(env, builder.acting, id, {
      type: "person",
      id: starter.userId,
      role: "user",
    });
    const runId = await started(starter.acting, id);
    // The page holds each telling until it read the run: no other is on
    // its way to it while it holds one.
    const page = pageOf({ holds: true });
    const subscription = await starter.api.workflowResources.watchRun(
      id,
      runId,
      page.onTold
    );
    await readUntil(
      page,
      async () => await builder.api.workflowResources.runTrace(id, runId),
      waits
    );
    const toldBefore = page.told.length;

    await unshareWorkflowResource(env, builder.acting, id, {
      type: "person",
      id: starter.userId,
    });
    page.take();
    await answered(reviewer, runId);
    const letGo = await page.gone;
    const toldSince = page.told.length - toldBefore;
    // Followed to its end by its builder: nothing of it left going. It
    // acts for a person who may no longer use the workflow: once answered,
    // what it does next is refused, and it ends failed.
    const { status } = await endedRun(builder.api, id, runId);
    await subscription.release();

    expect({ letGo, toldSince, status }).toStrictEqual({
      letGo: true,
      toldSince: 0,
      status: "failed",
    });
  });

  it("tells a page that followed the run across its object's reset of what changed meanwhile, as its socket opens again", async () => {
    // The pause before the Worker opens the socket again (rpc/upstream.ts),
    // its jitter's draw fixed at none: the test waits on no draw.
    const { draw } = reopenJitter;
    reopenJitter.draw = () => 0;
    onTestFinished(() => {
      reopenJitter.draw = draw;
    });
    const builder = await signedIn("builder");
    const reviewer = await identityOf("user");
    const id = await deciding(builder.acting, reviewer);
    const runId = await started(builder.acting, id);
    const page = pageOf();
    const subscription = await builder.api.workflowResources.watchRun(
      id,
      runId,
      page.onTold
    );
    await readUntil(
      page,
      async () => await builder.api.workflowResources.runTrace(id, runId),
      waits
    );
    const toldBefore = page.told.length;

    // Reset: its memory and sockets gone; the answer lands at once,
    // whether before the page's socket opens again or after.
    await evictDurableObject(runObjectOf(env, runId), {
      webSockets: "close",
    });
    await answered(reviewer, runId);
    const ended = await readUntil(
      page,
      async () => await builder.api.workflowResources.run(id, runId),
      (run) => run.endedAt !== null,
      toldBefore
    );
    await subscription.release();

    expect(ended.status).toBe("completed");
  });

  it("follows a test run of the draft for its builders until it ended", async () => {
    const builder = await signedIn("builder");
    const workflow = await createWorkflowResource(
      env,
      builder.acting,
      `tested-${unique()}`
    );
    const { revision: base } = await workflowDraft(
      env,
      builder.acting,
      workflow.id
    );
    const { revision } = await editWorkflowDraft(
      env,
      builder.acting,
      workflow.id,
      {
        revision: base,
        source: JSON.stringify({
          $schema: workflowSchemaUrl,
          args: objectSchema({ who: { kind: "string" } }),
          returns: objectSchema({ status: { kind: "string" } }),
          result: { status: { $expr: "args.who" } },
          steps: [{ id: "pause", type: "wait", until: { $expr: "0" } }],
        }),
      }
    );
    const { runId } = await startCandidateRun(
      env,
      builder.acting,
      workflow.id,
      { revision, args: { who: "Ada" }, fixtures: {} }
    );
    const page = pageOf();
    const user = await signedIn("user");
    const refused = await outcome(
      user.api.workflowResources.watchCandidateRun(
        workflow.id,
        runId,
        pageOf().onTold
      )
    );
    const subscription = await builder.api.workflowResources.watchCandidateRun(
      workflow.id,
      runId,
      page.onTold
    );

    const ended = await readUntil(
      page,
      async () =>
        await builder.api.workflowResources.candidateRun(workflow.id, runId),
      (run) => run.endedAt !== null
    );
    await subscription.release();

    expect({ refused, status: ended.status }).toStrictEqual({
      refused: "workflow.resource_unavailable",
      status: "completed",
    });
  });

  it("is refused as reading the run is refused: another builder's test of a real item, a guessed run, a deleted workflow", async () => {
    const builder = await signedIn("builder");
    const other = await signedIn("builder");
    const id = await endingAtOnce(builder.acting);
    await shareWorkflowResource(env, builder.acting, id, {
      type: "person",
      id: other.userId,
      role: "builder",
    });
    const runId = await started(builder.acting, id);
    await endedRun(builder.api, id, runId);
    // The builder's test of the draft over their real run: its run is
    // theirs alone to read, though both build the workflow.
    const { revision } = await workflowDraft(env, builder.acting, id);
    const test = await startItemTest(env, builder.acting, id, {
      revision,
      fixtures: {},
    });
    const itemRunId = test.items[0]?.run?.id;
    if (itemRunId === undefined) {
      throw new Error("The item ran");
    }
    await endedCandidateRun(builder.api, id, itemRunId);
    const guessed = crypto.randomUUID();
    const runs = (who: typeof builder, runOf: string) => ({
      follow: outcome(
        who.api.workflowResources.watchRun(id, runOf, pageOf().onTold)
      ),
      read: outcome(who.api.workflowResources.run(id, runOf)),
    });
    const testRuns = (who: typeof builder, runOf: string) => ({
      follow: outcome(
        who.api.workflowResources.watchCandidateRun(id, runOf, pageOf().onTold)
      ),
      read: outcome(who.api.workflowResources.candidateRun(id, runOf)),
    });

    const anotherBuildersItemRun = await settled(testRuns(other, itemRunId));
    const guessedRun = await settled(runs(builder, guessed));
    const guessedTestRun = await settled(testRuns(builder, guessed));
    await builder.api.workflowResources.delete(id);
    const deletedRun = await settled(runs(builder, runId));
    const deletedTestRun = await settled(testRuns(builder, itemRunId));

    expect({
      anotherBuildersItemRun,
      guessedRun,
      guessedTestRun,
      deletedRun,
      deletedTestRun,
    }).toStrictEqual({
      anotherBuildersItemRun: {
        follow: "workflow.candidate_unavailable",
        read: "workflow.candidate_unavailable",
      },
      guessedRun: {
        follow: "workflow.run_unavailable",
        read: "workflow.run_unavailable",
      },
      guessedTestRun: {
        follow: "workflow.candidate_unavailable",
        read: "workflow.candidate_unavailable",
      },
      deletedRun: {
        follow: "workflow.resource_unavailable",
        read: "workflow.resource_unavailable",
      },
      deletedTestRun: {
        follow: "workflow.resource_unavailable",
        read: "workflow.resource_unavailable",
      },
    });
  });

  it("tells the page as a builder stops a run the engine never took, which core ends on its own word", async () => {
    const builder = await signedIn("builder");
    const id = await endingAtOnce(builder.acting);
    // A start the engine never took: its run is still starting, and its
    // object holds nothing of it to tell the page with.
    const runId = await whileEngineRefuses(
      () => true,
      async () => await started(builder.acting, id)
    );
    const page = pageOf();
    const subscription = await builder.api.workflowResources.watchRun(
      id,
      runId,
      page.onTold
    );
    const read = async () => await builder.api.workflowResources.run(id, runId);
    const starting = await readUntil(page, read, () => true);
    const toldStarting = page.told.length;

    await builder.api.workflowResources.terminateRun(id, runId);
    const stopped = await readUntil(
      page,
      read,
      (run) => run.endedAt !== null,
      toldStarting
    );
    await subscription.release();

    expect({
      starting: starting.status,
      stopped: stopped.status,
    }).toStrictEqual({ starting: "starting", stopped: "cancelled" });
  });

  it("tells the page as a sweep takes the end of a test run its record missed", async () => {
    const builder = await signedIn("builder");
    const workflow = await createWorkflowResource(
      env,
      builder.acting,
      `swept-${unique()}`
    );
    const { revision: base } = await workflowDraft(
      env,
      builder.acting,
      workflow.id
    );
    const { revision } = await editWorkflowDraft(
      env,
      builder.acting,
      workflow.id,
      {
        revision: base,
        source: JSON.stringify({
          $schema: workflowSchemaUrl,
          args: objectSchema({ who: { kind: "string" } }),
          returns: objectSchema({ status: { kind: "string" } }),
          result: { status: { $expr: "args.who" } },
          steps: [idleStep],
        }),
      }
    );
    const { runId } = await startCandidateRun(
      env,
      builder.acting,
      workflow.id,
      { revision, args: { who: "Ada" }, fixtures: {} }
    );
    await endedCandidateRun(builder.api, workflow.id, runId);
    // Its end lost on its way to core: its record says it still runs.
    await env.DB.prepare(
      "UPDATE workflow_candidate_runs SET status = 'running', ended_at = NULL WHERE id = ?"
    )
      .bind(runId)
      .run();
    const page = pageOf();
    const subscription = await builder.api.workflowResources.watchCandidateRun(
      workflow.id,
      runId,
      page.onTold
    );
    const read = async () =>
      await builder.api.workflowResources.candidateRun(workflow.id, runId);
    const going = await readUntil(page, read, () => true);
    const toldGoing = page.told.length;

    // Past its lifetime and the sweep's grace: the sweep takes its end
    // from the engine.
    await sweepCandidateRuns(
      env,
      new Date(Date.now() + maxCandidateLifetimeMs + 16 * 60 * 1000)
    );
    const swept = await readUntil(
      page,
      read,
      (run) => run.endedAt !== null,
      toldGoing
    );
    await subscription.release();

    expect({ going: going.status, swept: swept.status }).toStrictEqual({
      going: "running",
      swept: "completed",
    });
  });
});
