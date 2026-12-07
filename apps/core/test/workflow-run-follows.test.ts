import { v } from "@grasp-os/runtime/app";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WorkflowRunTrace } from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowRunTold } from "@grasp-os/shared/workflow-resources";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { evictDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import type { Acting } from "../src/auth/identity.ts";
import {
  answerDecision,
  confirmDecision,
  reviewDecision,
} from "../src/decisions/decisions.ts";
import { reopenJitter } from "../src/upstream.ts";
import { approveWorkflowBinding } from "../src/workflow-bindings.ts";
import { publishCatalogContract } from "../src/workflow-catalog.ts";
import { workflowDraft, editWorkflowDraft } from "../src/workflow-editor.ts";
import {
  shareWorkflowResource,
  unshareWorkflowResource,
} from "../src/workflow-members.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { startWorkflow } from "../src/workflow-starts.ts";
import { startCandidateRun } from "../src/workflows/candidate-runs.ts";
import { runObjectOf } from "../src/workflows/engine.ts";
import { mockIdp } from "./idp.ts";
import { objectSchema } from "./json-workflow-apps.ts";
import { person as identityOf } from "./sealed-apps.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// A run followed as it goes, over the session API, as a page follows it
// (workflow-resources-rpc.ts, `watchRun`, `watchCandidateRun`): the run's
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

/**
 * A page's callback for a follow: what it was told, in order; a promise
 * that it was told so many times in all; and one that core let go of it.
 * A page that `holds` takes each telling only once the test lets it go
 * (`take`): core hands it the next one only after that, and checks the
 * person may still read the run as it does.
 */
const pageOf = ({ holds = false }: { holds?: boolean } = {}) => {
  const told: WorkflowRunTold[] = [];
  const waiting = new Set<{ count: number; resolve: () => void }>();
  const held = new Set<() => void>();
  const gone = Promise.withResolvers<true>();
  // A callback core calls, and waits on: one that holds answers once the
  // test takes the telling, as a page's that is slow to take it would.
  const onTold: ((telling: WorkflowRunTold) => void) & Disposable =
    // oxlint-disable-next-line typescript/no-misused-promises, typescript/strict-void-return -- see above
    Object.assign(
      async (telling: WorkflowRunTold): Promise<void> => {
        told.push(telling);
        for (const waiter of waiting) {
          if (told.length >= waiter.count) {
            waiting.delete(waiter);
            waiter.resolve();
          }
        }
        if (holds) {
          const taken = Promise.withResolvers<true>();
          held.add(() => {
            taken.resolve(true);
          });
          await taken.promise;
        }
      },
      {
        [Symbol.dispose]: () => {
          gone.resolve(true);
        },
      }
    );
  /** Resolves once the page was told `count` times in all. */
  const toldTimes = async (count: number): Promise<void> => {
    if (told.length >= count) {
      return;
    }
    const heard = Promise.withResolvers<true>();
    waiting.add({
      count,
      resolve: () => {
        heard.resolve(true);
      },
    });
    await heard.promise;
  };
  /** Takes the tellings the page holds. */
  const take = (): void => {
    for (const release of held) {
      held.delete(release);
      release();
    }
  };
  return { told, onTold, gone: gone.promise, toldTimes, take };
};

/**
 * Reads `read` each time `page` is told, as a page does, from the telling
 * after the `after` first, until what it read is `done`: that read, the
 * telling it read on still held by a page that holds them.
 */
const readUntil = async <T>(
  page: ReturnType<typeof pageOf>,
  read: () => Promise<T>,
  done: (value: T) => boolean,
  after = 0
): Promise<T> => {
  for (let count = after + 1; ; count += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one telling, then one read
    await page.toldTimes(count);
    // oxlint-disable-next-line no-await-in-loop -- see above
    const value = await read();
    if (done(value)) {
      return value;
    }
    page.take();
  }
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
      permissions: { decisions: { approval: { contract } } },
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
  await approveWorkflowBinding(env, admin, workflow.id, {
    alias: "approval",
    target: { kind: "decision", deciders: [`person:${reviewer.userId}`] },
    reviewed: { version: 1 },
  });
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

describe("a run followed over the session API", () => {
  it("tells the page, with nothing, each time the run changed: its wait for a decision, then its end once answered", async () => {
    const builder = await signedIn("builder");
    const reviewer = await identityOf("user");
    const id = await deciding(builder.acting, reviewer);
    const runId = await started(builder.acting, id);
    const page = pageOf();
    await builder.api.workflowResources.watchRun(id, runId, page.onTold);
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
      const followed = await outcome(
        who.api.workflowResources.watchRun(workflow, runId, page.onTold)
      );
      // Told once as it follows: the run as it is now is read.
      if (followed === "ok") {
        await page.toldTimes(1);
      }
      return followed;
    };

    expect({
      starter: await follows(starter, id),
      builder: await follows(builder, id),
      colleague: await follows(colleague, id),
      underAnotherWorkflow: await follows(builder, other.id),
    }).toStrictEqual({
      starter: "ok",
      builder: "ok",
      colleague: "workflow.run_unavailable",
      underAnotherWorkflow: "workflow.run_unavailable",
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
    await starter.api.workflowResources.watchRun(id, runId, page.onTold);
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

    expect({
      letGo: await page.gone,
      toldSince: page.told.length - toldBefore,
    }).toStrictEqual({ letGo: true, toldSince: 0 });
  });

  it("tells a page that followed the run across its object's reset of what changed meanwhile, as its socket opens again", async () => {
    // The pause before the Worker opens the socket again (upstream.ts),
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
    await builder.api.workflowResources.watchRun(id, runId, page.onTold);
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
    await builder.api.workflowResources.watchCandidateRun(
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

    expect({ refused, status: ended.status }).toStrictEqual({
      refused: "workflow.resource_unavailable",
      status: "completed",
    });
  });
});
