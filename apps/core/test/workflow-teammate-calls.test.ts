import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { workflowDraft, editWorkflowDraft } from "../src/workflow-editor.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import {
  candidateRunFor,
  startCandidateRun,
} from "../src/workflows/candidate-runs.ts";
import { mockIdp } from "./idp.ts";
import { answeringProvider } from "./model-provider.ts";
import { moduleOf, ranAs } from "./sealed-run-harness.ts";
import { clientOrigin } from "./sign-in-config.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  refusal,
  signedIn,
  signedInApi,
  staffPerson,
  unique,
} from "./sign-in.ts";
import { answerFor, reviewed, setup } from "./teammate-review.ts";
import { publishDefinition } from "./workflow-publishing.ts";

// A workflow/1 workflow asking a Soul for a draft
// (`ctx.teammates.<alias>.draft`), through its public interfaces: published,
// started and read as a builder does, the draft read as the Soul's owner.
// Starts from the ways it can fail (workflows/teammate-calls.ts): a draft
// made twice, a Soul that can't or mustn't be asked now, a person who may
// not ask one, somebody reading a desk that isn't theirs, and a test run
// writing on one.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

const inside = "ben@acme.test";

/** A workflow that has Soul `soul` answer what came in; with `pause`, an hour later. */
const asking = (soul: string, to = inside, pause = false) =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: { kind: "object", fields: { message: { kind: "string" } } },
    returns: {
      kind: "object",
      fields: { id: { kind: "string" }, url: { kind: "string" } },
    },
    result: { id: { $expr: "reply.id" }, url: { $expr: "reply.url" } },
    bindings: { teammates: { ada: { teammate: soul } } },
    steps: [
      ...(pause ? [{ id: "pause", type: "wait", for: "1 hour" }] : []),
      {
        id: "reply",
        type: "call",
        teammate: "ada",
        action: "draft",
        args: {
          to,
          subject: "Your order",
          task: { $expr: "args.message" },
        },
      },
    ],
  });

/** Someone's Soul, a colleague's workflow, and what publishing `source` of it says. */
const setUp = async () => {
  await answeringProvider(() => answerFor("It leaves today."));
  const owner = await signedInApi(idp, "user");
  const builder = await signedInApi(idp, "builder");
  const { teammateId, generation } = await owner.api.teammates.create({
    ...setup,
    key: crypto.randomUUID(),
  });
  const acting = {
    userId: builder.userId,
    role: "builder" as const,
    teams: [],
    staff: false,
  };
  const { id: workflow } = await createWorkflowResource(
    env,
    acting,
    `orders-${unique()}`
  );
  return {
    owner,
    builder,
    acting,
    workflow,
    key: { teammateId, generation },
    publish: async (source: string) =>
      await publishDefinition(env, acting, workflow, source),
  };
};

type SetUp = Awaited<ReturnType<typeof setUp>>;

const started = async (
  by: Pick<Person, "api">,
  workflow: string,
  message: string
): Promise<string> => {
  const { runId } = await by.api.workflowResources.start(workflow, {
    expected: 1,
    args: { message },
    key: unique(),
  });
  return runId;
};

/** Run `runId` once it ended, as its builder reads it. */
const ended = async (
  { builder, workflow }: SetUp,
  runId: string
): Promise<WorkflowResourceRun> =>
  await vi.waitFor(
    async () => {
      const run = await builder.api.workflowResources.run(workflow, runId);
      if (run.endedAt === null) {
        throw new Error(`The run is ${run.status}`);
      }
      return run;
    },
    { timeout: 30_000, interval: 100 }
  );

/** The step's call as run `runId`'s code makes it, in an activation of its own: its draft's ID, or the code it failed with. */
const asked = async (runId: string, to: string, message: string) => {
  const args = JSON.stringify({ to, subject: "Your order", task: message });
  const { ended: end } = await ranAs(
    runId,
    moduleOf(
      `return await step.do("reply", { key: "task", description: "reply" }, async () => ({ output: await env.ada.call("draft", ${args}) }));`
    )
  );
  return z
    .union([
      z
        .object({ output: z.object({ id: z.string() }) })
        .transform(({ output }) => output.id),
      z.string(),
    ])
    .parse(end);
};

/** How many drafts Soul `teammateId` has, whoever may read them. */
const draftsOf = async (teammateId: string) =>
  await env.DB.prepare(
    "SELECT count(*) AS count FROM teammate_drafts WHERE teammate_id = ?"
  )
    .bind(teammateId)
    .first("count");

/** The problems a refused publication names, by where. */
const problemsOf = (error: unknown) =>
  z
    .object({
      details: z.object({
        problems: z.array(z.object({ code: z.string(), pointer: z.string() })),
      }),
    })
    .transform(({ details }) =>
      details.problems.map(({ code, pointer }) => `${code} ${pointer}`)
    )
    .parse(error);

describe("a workflow asking a Soul for a draft", () => {
  it("puts the draft on its owner's desk, asked by the run's person and sent to nobody, and opens it for its owner alone", async () => {
    const set = await setUp();
    const { owner, builder, key, workflow } = set;
    await set.publish(asking(key.teammateId));
    let runId = "";
    let run: WorkflowResourceRun | undefined;
    const events = await auditedDuring(async () => {
      runId = await started(builder, workflow, "Where is my order?");
      run = await ended(set, runId);
    });
    const { id, url } = z
      .object({ id: z.string(), url: z.string() })
      .parse(run?.result);
    const card = await reviewed(owner.api.teammates, { ...key, draftId: id });

    expect({
      url,
      card: {
        by: card.requester?.name,
        body: card.body,
        state: card.state,
        task: card.task,
      },
      colleague: await outcome(
        builder.api.teammates.draft({ ...key, draftId: id })
      ),
      audited: events
        .filter(({ action }) => action === "teammate.assigned")
        .map(({ actor, detail }) => ({ actor, detail })),
    }).toStrictEqual({
      url: `${clientOrigin}/teammates?item=${key.teammateId}&draft=${id}`,
      card: {
        by: builder.person.name,
        body: "It leaves today.",
        state: "review",
        task: "Where is my order?",
      },
      colleague: "teammate.forbidden",
      audited: [
        {
          actor: { type: "person", userId: builder.userId },
          detail: {
            generation: key.generation,
            draftId: id,
            origin: "workflow",
            workflow,
            run: runId,
          },
        },
      ],
    });
  });

  it("answers the first draft to a step made again, whatever became of it, and another run its own", async () => {
    const set = await setUp();
    const { owner, builder, key, workflow } = set;
    const message = "Where is my order?";
    await set.publish(asking(key.teammateId, inside, true));
    const runId = await started(builder, workflow, message);
    const first = await asked(runId, inside, message);
    const again = await asked(runId, inside, message);
    const { revision } = await reviewed(owner.api.teammates, {
      ...key,
      draftId: first,
    });
    await owner.api.teammates.dismissDraft({
      ...key,
      draftId: first,
      revision,
    });
    const afterwards = await asked(runId, inside, message);
    const drafts = await draftsOf(key.teammateId);
    // The very same words from another run are another mail to answer.
    const other = await asked(
      await started(builder, workflow, message),
      inside,
      message
    );

    expect({ again, afterwards, drafts, apart: other !== first }).toStrictEqual(
      { again: first, afterwards: first, drafts: 1, apart: true }
    );
  });

  it.each<
    [
      string,
      { to?: string; change: (set: SetUp) => Promise<unknown>; code: string },
    ]
  >([
    [
      "its owner paused it",
      {
        change: async ({ owner, key }) =>
          await owner.api.teammates.update({ ...key, state: "paused" }),
        code: "teammate.paused",
      },
    ],
    [
      "it was deleted",
      {
        change: async ({ owner, key }) => await owner.api.teammates.erase(key),
        code: "workflow.teammate_unavailable",
      },
    ],
    [
      "its owner left",
      {
        change: async ({ owner }) => {
          const admin = await signedInApi(idp, "admin");
          await admin.api.members.remove(owner.userId);
        },
        code: "teammate.paused",
      },
    ],
    [
      "it may no longer write outside",
      {
        to: "customer@example.com",
        change: async ({ owner, key }) =>
          await owner.api.teammates.update({
            ...key,
            profile: {
              name: setup.name,
              role: setup.role,
              hue: setup.hue,
              shape: setup.shape,
              outsideMail: "off",
            },
          }),
        code: "teammate.outside_off",
      },
    ],
    [
      "the person it runs for left",
      {
        change: async ({ builder }) => {
          const admin = await signedInApi(idp, "admin");
          await admin.api.members.remove(builder.userId);
        },
        code: "permission.person_inactive",
      },
    ],
  ])(
    "asks it nothing once %s, though the workflow was published before",
    async (_, { to = inside, change, code }) => {
      const set = await setUp();
      const { builder, key, workflow } = set;
      await set.publish(asking(key.teammateId, to, true));
      const runId = await started(builder, workflow, "Hello");
      await change(set);

      expect({
        ended: await asked(runId, to, "Hello"),
        drafts: await draftsOf(key.teammateId),
      }).toStrictEqual({ ended: code, drafts: 0 });
    }
  );

  it("asks nothing for one of Grasp's staff, who has no place in the company, nor names the Soul to them", async () => {
    const set = await setUp();
    const { key, workflow } = set;
    await set.publish(asking(key.teammateId, inside, true));
    const { core } = await openRpc(
      await signedIn(idp, "grasp-staff", staffPerson())
    );
    const staff = { api: core.authenticate() };
    const runId = await started(staff, workflow, "Hi");
    const drawn = await staff.api.workflowResources.published(workflow);

    expect({
      named: drawn?.diagram.tasks.map(({ app }) => app),
      ended: await asked(runId, inside, "Hi"),
      drafts: await draftsOf(key.teammateId),
    }).toStrictEqual({
      named: [null, null],
      ended: "workflow.teammate_no_person",
      drafts: 0,
    });
  });

  it("answers a test run with its sample and writes nothing on the desk", async () => {
    const { acting, key, workflow } = await setUp();
    const { revision: base } = await workflowDraft(env, acting, workflow);
    const { revision, problems } = await editWorkflowDraft(
      env,
      acting,
      workflow,
      { revision: base, source: asking(key.teammateId) }
    );
    const sample = {
      id: "tmdraft_00000000-0000-4000-8000-000000000000",
      url: "https://example.com/teammates",
    };
    const tested = async (result: Record<string, string>) => {
      const { runId } = await startCandidateRun(env, acting, workflow, {
        revision,
        args: { message: "Where is my order?" },
        fixtures: { "ada/reply": { result } },
      });
      return await vi.waitFor(
        async () => {
          const run = await candidateRunFor(env, acting, workflow, runId);
          if (run.status === "starting" || run.status === "running") {
            throw new Error(`The test run is ${run.status}`);
          }
          return run.result ?? run.error?.code;
        },
        { timeout: 30_000, interval: 100 }
      );
    };

    expect({
      problems,
      sample: await tested(sample),
      // Not what a Soul answers.
      other: await tested({ note: "Done" }),
      drafts: await draftsOf(key.teammateId),
    }).toStrictEqual({
      problems: [],
      sample,
      other: "workflow.call_invalid",
      drafts: 0,
    });
  });

  it("publishes only a step that says whom to write to and what, to a Soul that takes work", async () => {
    const set = await setUp();
    const { owner, key } = set;
    const source = asking(key.teammateId);
    const unsaid = await refusal(
      set.publish(source.replace(/"to":"[^"]*",/u, ""))
    );
    const nobody = await refusal(
      set.publish(asking("tm_00000000-0000-4000-8000-000000000000"))
    );
    await owner.api.teammates.update({ ...key, state: "paused" });
    const paused = await refusal(set.publish(source));

    const gone =
      "workflow.teammate_unavailable /bindings/teammates/ada/teammate";
    expect([unsaid, nobody, paused].map(problemsOf)).toStrictEqual([
      ["call.missing_input /steps/0/args/to"],
      [gone],
      [gone],
    ]);
  });
});
