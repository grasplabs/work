import type { SessionApi } from "@grasp-os/shared/rpc";
import type { SkillProposal, SkillTestCase } from "@grasp-os/shared/skills";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { readSkillAs } from "../src/brain-next.ts";
import { unshareWorkflowResource } from "../src/workflow-members.ts";
import { mockIdpWith } from "./idp.ts";
import { testModel } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import {
  draftingProvider,
  person,
  proposalsIdp,
  proposedFrom,
  runs,
  setUpTime,
  workflowOf,
} from "./proposed-skills.ts";
import { outcome, unique } from "./sign-in.ts";

// A skill proposed from a person's own runs, tested as an update of a
// skill of theirs they chose (src/skill-updates.ts), through the person's
// session, core's model gateway and a scripted provider. What could go
// wrong: an update inferred, or written over another skill or version
// than the one compared; the person's tasks reaching the draft; a test
// that falls back, retries or calls tools; an update applied without
// passing, or after access, the draft or the skill changed; a rollback
// that loses a change made since.

mockIdpWith(proposalsIdp);

/** The draft's instructions: what the update would write. */
const proposedBody = "Ask which week, then send it.\n";

/** A skill of the person's own named `name`, needing a connection, with `body`. */
const ownSkill = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: Sends the weekly report.\nrequires:\n  connections: [linear]\n---\n${body}`;

/** The person's own tasks, written after the draft. */
const tasks: SkillTestCase[] = [
  { prompt: "Task A: which week is due?", expected: "Week 45" },
  { prompt: "Task B: who gets it?", expected: "The team" },
  { prompt: "Task C: in what format?", expected: "PDF" },
];

/** The answer each side gives each task, by its prompt: [without, with] the update. */
type Answers = Record<string, readonly [string, string]>;

/** Without the update only task A misses; with it every task matches. */
const improves: Answers = {
  "Task A": ["Week 44", " Week   45\n"],
  "Task B": ["The team", "The team"],
  "Task C": ["PDF", "PDF"],
};

/** Answers a test's call from `answers`, by its task and side. */
const answering =
  (answers: () => Answers) =>
  (body: string): ProviderReply => {
    const updated = body.includes("Ask which week");
    const [, pair] =
      Object.entries(answers()).find(([task]) => body.includes(task)) ?? [];
    return {
      text: pair === undefined ? "?" : pair[updated ? 1 : 0],
      inputTokens: 40,
      outputTokens: 5,
    };
  };

/**
 * Ada, her workflow's proposal and her own skill (version 1), with a
 * provider answering each test call as `tested` says.
 */
const setUp = async (
  tested: (body: string, count: number) => Promise<ProviderReply>,
  models?: readonly string[]
) => {
  const proposalName = `weekly-report-${unique()}`;
  const provider = await draftingProvider(proposalName, {
    tested,
    ...(models === undefined ? {} : { models }),
  });
  const [builder, ada] = await Promise.all([person("builder"), person("user")]);
  const skill = `report-steps-${unique()}`;
  await ada.api.skills.save(ownSkill(skill, "Old steps.\n"));
  const workflow = await workflowOf(builder.by, [ada.userId]);
  await runs(ada.by, workflow.id, 5);
  const [proposal] = await proposedFrom(ada.api, workflow.id);
  if (proposal === undefined) {
    throw new Error("Expected a proposal");
  }
  return { ...provider, builder, ada, skill, workflow, proposal };
};

/** `api`'s own skill `name` now: its version and text. */
const skillNow = async (api: SessionApi, name: string) => {
  const { version, text } = await api.skills.read("own", name);
  return { version, text };
};

/** Whether `proposal` is still listed to `api`. */
const listed = async (
  api: SessionApi,
  proposal: SkillProposal
): Promise<boolean> => {
  const proposals = await api.skills.proposals();
  return proposals.some(({ key }) => key === proposal.key);
};

describe("skill updates from proposals", setUpTime, () => {
  it("tests a proposal as an update of the skill the person chose, on their own tasks, and writes it only when asked and it passes", async () => {
    const { ada, builder, skill, proposal, drafted, tested } = await setUp(
      async (body) => await Promise.resolve(answering(() => improves)(body))
    );
    const compared = await ada.api.skills.compareProposal(proposal.key, skill);
    const toBuilder = await outcome(
      builder.api.skills.compareProposal(proposal.key, skill)
    );
    const testOnly = await ada.api.skills.testProposal(
      proposal.key,
      skill,
      1,
      tasks,
      false
    );
    const afterTest = {
      skill: await skillNow(ada.api, skill),
      listed: await listed(ada.api, proposal),
    };
    const applied = await ada.api.skills.testProposal(
      proposal.key,
      skill,
      1,
      tasks,
      true
    );
    const calls = tested().length;
    const replayed = await outcome(
      ada.api.skills.testProposal(proposal.key, skill, 1, tasks, true)
    );
    const bodies = tested().map(({ body }) => JSON.stringify(body));
    const first = await readSkillAs(
      env,
      ada.userId,
      { scope: "person", name: skill, version: 1 },
      { reach: "person" }
    );
    expect({
      compared,
      toBuilder,
      testOnly: {
        ...testOnly,
        usage: { ...testOnly.usage, cost: testOnly.usage.cost > 0 },
        cases: testOnly.cases.map(({ before, after }) => [
          before.score,
          after.score,
        ]),
      },
      afterTest,
      applied: {
        passes: applied.passes,
        applied: applied.applied,
        unapplied: applied.unapplied,
      },
      skill: await skillNow(ada.api, skill),
      listedAfter: await listed(ada.api, proposal),
      calls,
      replayed,
      callsAfterReplay: tested().length,
      // One model, no tools, and the tasks never reached the draft.
      models: new Set(
        bodies.map((body) => body.includes(testModel.split("/")[1] ?? ""))
      ),
      tools: bodies.some((body) => body.includes('"tools"')),
      draftSawTasks: drafted().some((request) =>
        JSON.stringify(request.body).includes("Task A")
      ),
      // The version a chat may have pinned still reads as it was.
      pinned: first?.text,
    }).toStrictEqual({
      compared: {
        key: proposal.key,
        name: skill,
        version: 1,
        before: "Old steps.\n",
        after: proposedBody,
      },
      toBuilder: "skills.not_found",
      testOnly: {
        model: testModel,
        cases: [
          ["missed", "matched"],
          ["matched", "matched"],
          ["matched", "matched"],
        ],
        usage: {
          calls: 6,
          inputTokens: 240,
          outputTokens: 30,
          cost: true,
        },
        passes: true,
        applied: null,
        unapplied: null,
      },
      afterTest: {
        skill: { version: 1, text: ownSkill(skill, "Old steps.\n") },
        listed: true,
      },
      applied: {
        passes: true,
        applied: {
          name: skill,
          version: 2,
          description: "Sends the weekly report.",
        },
        unapplied: null,
      },
      skill: { version: 2, text: ownSkill(skill, proposedBody) },
      listedAfter: false,
      calls: 12,
      replayed: "skills.not_found",
      callsAfterReplay: 12,
      models: new Set([true]),
      tools: false,
      draftSawTasks: false,
      pinned: ownSkill(skill, "Old steps.\n"),
    });
  });

  it("writes nothing on a regression, a tie or a missing answer, and makes one request per call to the pinned model", async () => {
    let answers: Answers = improves;
    /** The test call answered as rate limited, by its count. */
    let refused = 0;
    const fallback = "anthropic/claude-haiku-4-5";
    const { ada, skill, proposal, tested } = await setUp(
      async (body, count) =>
        await Promise.resolve(
          count === refused
            ? { status: 429, headers: { "retry-after": "1" } }
            : answering(() => answers)(body)
        ),
      [testModel, fallback]
    );
    const tried = async () =>
      await ada.api.skills.testProposal(proposal.key, skill, 1, tasks, true);
    answers = {
      ...improves,
      "Task B": ["The team", "Everyone"],
    };
    const regressed = await tried();
    answers = {
      "Task A": ["Week 45", "Week 45"],
      "Task B": ["The team", "The team"],
      "Task C": ["PDF", "Word"],
    };
    const tied = await tried();
    answers = improves;
    const before = tested().length;
    refused = before + 1;
    const failed = await tried();
    const failedCalls = tested().slice(before);
    const invalid = await Promise.all([
      outcome(
        ada.api.skills.testProposal(
          proposal.key,
          skill,
          1,
          tasks.slice(0, 2),
          true
        )
      ),
      outcome(
        ada.api.skills.testProposal(
          proposal.key,
          skill,
          1,
          [
            ...tasks.slice(0, 2),
            { prompt: " Task A: which week is due? ", expected: "x" },
          ],
          true
        )
      ),
    ]);
    const scores = (result: typeof regressed) =>
      result.cases.map(({ before: was, after }) => [was.score, after.score]);
    expect({
      regressed: [regressed.passes, regressed.applied, scores(regressed)],
      tied: [tied.passes, tied.applied, scores(tied)],
      failed: [failed.passes, failed.applied, failed.usage.calls],
      // The refused call was neither sent again nor sent to the fallback.
      failedCalls: failedCalls.length,
      fallbackAsked: failedCalls.some((request) =>
        JSON.stringify(request.body).includes("haiku")
      ),
      invalid,
      callsAfterInvalid: tested().length,
      skill: await skillNow(ada.api, skill),
      listed: await listed(ada.api, proposal),
    }).toStrictEqual({
      regressed: [
        false,
        null,
        [
          ["missed", "matched"],
          ["matched", "missed"],
          ["matched", "matched"],
        ],
      ],
      tied: [
        false,
        null,
        [
          ["matched", "matched"],
          ["matched", "matched"],
          ["matched", "missed"],
        ],
      ],
      failed: [false, null, 6],
      failedCalls: 6,
      fallbackAsked: false,
      invalid: ["skills.invalid", "skills.invalid"],
      callsAfterInvalid: 18,
      skill: { version: 1, text: ownSkill(skill, "Old steps.\n") },
      listed: true,
    });
  });

  it("checks the skill's version, the draft and the person's access as a test starts and again as it writes", async () => {
    let during: (() => Promise<unknown>) | undefined;
    const { ada, builder, skill, workflow, proposal, tested } = await setUp(
      async (body, count) => {
        // The last call of a test: something changes before it answers.
        if (count % 6 === 0 && during !== undefined) {
          await during();
        }
        return answering(() => improves)(body);
      }
    );
    // Saved after the person compared: the test starts with no call.
    await ada.api.skills.save(ownSkill(skill, "Saved in another tab.\n"));
    const stale = await outcome(
      ada.api.skills.testProposal(proposal.key, skill, 1, tasks, true)
    );
    const callsAfterStale = tested().length;
    // Saved while the test runs: it passes, and writes nothing.
    during = async () =>
      await ada.api.skills.save(ownSkill(skill, "Saved meanwhile.\n"));
    const raced = await ada.api.skills.testProposal(
      proposal.key,
      skill,
      2,
      tasks,
      true
    );
    // Access to the workflow lost while the test runs.
    during = async () => {
      await unshareWorkflowResource(env, builder.by, workflow.id, {
        type: "person",
        id: ada.userId,
      });
    };
    const revoked = await ada.api.skills.testProposal(
      proposal.key,
      skill,
      3,
      tasks,
      true
    );
    const callsBeforeLost = tested().length;
    const lost = await outcome(
      ada.api.skills.testProposal(proposal.key, skill, 3, tasks, false)
    );
    expect({
      stale,
      callsAfterStale,
      raced: [raced.passes, raced.applied, raced.unapplied],
      revoked: [revoked.passes, revoked.applied, revoked.unapplied],
      lost,
      callsAfterLost: tested().length - callsBeforeLost,
      skill: await skillNow(ada.api, skill),
    }).toStrictEqual({
      stale: "skills.changed",
      callsAfterStale: 0,
      raced: [true, null, "skills.changed"],
      revoked: [true, null, "skills.not_found"],
      lost: "skills.not_found",
      callsAfterLost: 0,
      skill: { version: 3, text: ownSkill(skill, "Saved meanwhile.\n") },
    });
  });

  it("rolls an applied update back to the exact version before it, only over the version the person saw", async () => {
    const { ada, skill, proposal } = await setUp(
      async (body) => await Promise.resolve(answering(() => improves)(body))
    );
    const { applied } = await ada.api.skills.testProposal(
      proposal.key,
      skill,
      1,
      tasks,
      true
    );
    const restored = await ada.api.skills.restore(skill, 1, 2);
    // A retry of the same restore answers the version it made.
    const retried = await ada.api.skills.restore(skill, 1, 2);
    const afterRestore = await skillNow(ada.api, skill);
    await ada.api.skills.save(ownSkill(skill, "Newer still.\n"));
    // Restoring over a version since replaced takes nothing away.
    const overNewer = await outcome(ada.api.skills.restore(skill, 2, 3));
    expect({
      applied: applied?.version,
      restored: restored.version,
      retried: retried.version,
      afterRestore,
      overNewer,
      skill: await skillNow(ada.api, skill),
    }).toStrictEqual({
      applied: 2,
      restored: 3,
      retried: 3,
      afterRestore: { version: 3, text: ownSkill(skill, "Old steps.\n") },
      overNewer: "skills.changed",
      skill: { version: 4, text: ownSkill(skill, "Newer still.\n") },
    });
  });
});
