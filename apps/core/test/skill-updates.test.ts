import type { SessionApi } from "@grasp-os/shared/rpc";
import type { SkillProposal, SkillTestCase } from "@grasp-os/shared/skills";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { eraseSource, readSkillAs } from "../src/brain-next.ts";
import { unshareWorkflowResource } from "../src/workflow-members.ts";
import { mockIdpWith } from "./idp.ts";
import { objectIn } from "./loaded-object.ts";
import { testModel } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import {
  draftingProvider,
  ownStore,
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
// that falls back, retries or calls tools; an empty answer, or an update
// that changes nothing, passing by chance; usage that leaves out what a
// failed request may have cost; an answer returned, or a request sent,
// after access, the draft or the skill went; an update applied without
// passing, or after the skill changed; a rollback that loses a change made
// since.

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

/**
 * Holds the next file `personId`'s own store reads once `gate.armed`,
 * until `gate.released`: `gate.reading` while it waits. Only that read:
 * the store's files are its own again as it waits.
 */
const holdNextRead = async (
  personId: string,
  gate: { armed: boolean; reading: boolean; released: boolean }
): Promise<void> => {
  await runInDurableObject(ownStore(personId), (instance) => {
    const bucket = env.BRAIN_OBJECTS;
    const original: unknown = Reflect.get(objectIn(instance), "env");
    Reflect.set(objectIn(instance), "env", {
      ...env,
      BRAIN_OBJECTS: {
        get: async (key: string, options?: R2GetOptions) => {
          if (gate.armed) {
            Reflect.set(objectIn(instance), "env", original);
            gate.reading = true;
            while (!gate.released) {
              // oxlint-disable-next-line no-await-in-loop -- until the competing change commits
              await scheduler.wait(10);
            }
          }
          return await bucket.get(key, options);
        },
        head: async (key: string) => await bucket.head(key),
        put: async (
          key: string,
          value: ArrayBufferView,
          options?: R2PutOptions
        ) => await bucket.put(key, value, options),
      },
    });
  });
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
          partial: false,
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

  it("writes nothing on a regression, a tie, an empty or a missing answer, and makes one request per call to the pinned model", async () => {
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
    // A normal stop with nothing but spaces is no answer, its usage kept.
    answers = { ...improves, "Task B": ["The team", " \n "] };
    const empty = await tried();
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
      empty: [
        empty.passes,
        empty.applied,
        scores(empty),
        empty.cases[1]?.after.answer,
        empty.usage,
      ],
      failed: [
        failed.passes,
        failed.applied,
        failed.usage.calls,
        failed.usage.partial,
      ],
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
      empty: [
        false,
        null,
        [
          ["missed", "matched"],
          ["matched", "failed"],
          ["matched", "matched"],
        ],
        null,
        {
          calls: 6,
          inputTokens: 240,
          outputTokens: 30,
          cost: empty.usage.cost,
          partial: false,
        },
      ],
      failed: [false, null, 6, true],
      failedCalls: 6,
      fallbackAsked: false,
      invalid: ["skills.invalid", "skills.invalid"],
      callsAfterInvalid: 24,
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
    const revoked = await outcome(
      ada.api.skills.testProposal(proposal.key, skill, 3, tasks, true)
    );
    const callsBeforeLost = tested().length;
    const lost = await outcome(
      ada.api.skills.testProposal(proposal.key, skill, 3, tasks, false)
    );
    expect({
      stale,
      callsAfterStale,
      raced: [raced.passes, raced.applied, raced.unapplied],
      revoked,
      lost,
      callsAfterLost: tested().length - callsBeforeLost,
      skill: await skillNow(ada.api, skill),
    }).toStrictEqual({
      stale: "skills.changed",
      callsAfterStale: 0,
      raced: [true, null, "skills.changed"],
      // Every answer came, then access went: none is returned.
      revoked: "skills.not_found",
      lost: "skills.not_found",
      callsAfterLost: 0,
      skill: { version: 3, text: ownSkill(skill, "Saved meanwhile.\n") },
    });
  });

  it.each(["erasure", "unsharing"])(
    "answers nothing after the draft's run goes by %s while the skill is read before answering",
    async (event) => {
      const gate = { armed: false, reading: false, released: false };
      const { ada, builder, skill, workflow, proposal, tested } = await setUp(
        async (body, count) => {
          // Every task answered: the next read is the one before answering.
          gate.armed ||= count === 6;
          return await Promise.resolve(answering(() => improves)(body));
        }
      );
      await holdNextRead(ada.userId, gate);
      const testing = outcome(
        ada.api.skills.testProposal(proposal.key, skill, 1, tasks, false)
      );
      try {
        await vi.waitFor(() => {
          expect(gate.reading).toBeTruthy();
        });
        await (event === "erasure"
          ? eraseSource(env, {
              source: { producer: "run", id: proposal.basis.runs[0]?.id ?? "" },
              readers: { kind: "owner", personId: ada.userId },
              reason: "deleted",
            })
          : unshareWorkflowResource(env, builder.by, workflow.id, {
              type: "person",
              id: ada.userId,
            }));
      } finally {
        gate.released = true;
      }
      expect({
        tested: await testing,
        calls: tested().length,
        compared: await outcome(
          ada.api.skills.compareProposal(proposal.key, skill)
        ),
      }).toStrictEqual({
        tested: "skills.not_found",
        calls: 6,
        compared: "skills.not_found",
      });
    }
  );

  it("keeps a skill's frontmatter whole when it ends the text, and writes the update after it", async () => {
    const { ada, skill, proposal } = await setUp(
      async (body) => await Promise.resolve(answering(() => improves)(body))
    );
    // Its closing line ends the text: no newline, no instructions.
    await ada.api.skills.save(ownSkill(skill, "").slice(0, -1));
    const compared = await ada.api.skills.compareProposal(proposal.key, skill);
    const { applied } = await ada.api.skills.testProposal(
      proposal.key,
      skill,
      2,
      tasks,
      true
    );
    expect({
      compared: [compared.before, compared.after],
      applied,
      skill: await skillNow(ada.api, skill),
    }).toStrictEqual({
      compared: ["", proposedBody],
      applied: {
        name: skill,
        version: 3,
        description: "Sends the weekly report.",
      },
      skill: { version: 3, text: ownSkill(skill, proposedBody) },
    });
  });

  it("refuses an update that leaves the instructions as they are before any call", async () => {
    const { ada, skill, proposal, tested } = await setUp(
      async (body) => await Promise.resolve(answering(() => improves)(body))
    );
    // The proposal's instructions, but for spaces.
    await ada.api.skills.save(
      ownSkill(skill, "Ask  which week,\nthen send it.\n")
    );
    expect({
      compared: await outcome(
        ada.api.skills.compareProposal(proposal.key, skill)
      ),
      tested: await outcome(
        ada.api.skills.testProposal(proposal.key, skill, 2, tasks, false)
      ),
      calls: tested().length,
    }).toStrictEqual({
      compared: "skills.unchanged",
      tested: "skills.unchanged",
      calls: 0,
    });
  });

  it("sends nothing more and answers nothing once access or the skill goes during a test's first tasks", async () => {
    let during: (() => Promise<unknown>) | undefined;
    /** The count of the call that runs `during`: a test's first. */
    let first = 1;
    const { ada, builder, skill, workflow, proposal, tested } = await setUp(
      async (body, count) => {
        if (count === first && during !== undefined) {
          await during();
        }
        return answering(() => improves)(body);
      }
    );
    /** The requests of the test that `run` makes, whether one asked a later task. */
    const asked = async (run: () => Promise<unknown>) => {
      const before = tested().length;
      first = before + 1;
      const answered = await outcome(run());
      const sent = tested().slice(before);
      return {
        answered,
        laterTaskSent: sent.some((request) =>
          JSON.stringify(request.body).includes("Task C")
        ),
      };
    };
    // Another skill of hers, erased while the first tasks are answered,
    // asked to apply.
    const other = `other-steps-${unique()}`;
    await ada.api.skills.save(ownSkill(other, "Other steps.\n"));
    during = async () => {
      await ada.api.skills.remove(other);
    };
    const erased = await asked(
      async () =>
        await ada.api.skills.testProposal(proposal.key, other, 1, tasks, true)
    );
    // Access to the workflow lost while the first tasks are answered, a
    // test only.
    during = async () => {
      await unshareWorkflowResource(env, builder.by, workflow.id, {
        type: "person",
        id: ada.userId,
      });
    };
    const revoked = await asked(
      async () =>
        await ada.api.skills.testProposal(proposal.key, skill, 1, tasks, false)
    );
    expect({
      erased,
      revoked,
      skill: await skillNow(ada.api, skill),
    }).toStrictEqual({
      erased: { answered: "skills.not_found", laterTaskSent: false },
      revoked: { answered: "skills.not_found", laterTaskSent: false },
      skill: { version: 1, text: ownSkill(skill, "Old steps.\n") },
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
