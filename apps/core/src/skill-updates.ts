import { skillBodyOf, skillCardOf } from "@grasp-os/brain-next/skills";
import { actorOf } from "@grasp-os/shared/audit";
import { deadline } from "@grasp-os/shared/deadline";
import { log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  skillErrors,
  skillNameSchema,
  skillTestLimits,
} from "@grasp-os/shared/skills";
import type {
  ListedSkill,
  SkillTestAnswer,
  SkillTestCase,
  SkillTestResult,
  SkillUpdate,
} from "@grasp-os/shared/skills";
import { z } from "zod";

import {
  addOwnSkill,
  ownSkillTextOf,
  readCurrentSkillAs,
} from "./brain-next.ts";
import { defaultModelOf, modelSettings, models } from "./models.ts";
import { proposalForDecision } from "./skill-proposals.ts";

// A skill proposed to a person (skill-proposals.ts) tested as an update of
// one of their own skills, which they chose: never inferred from a name.
// The update keeps the skill's frontmatter (its name, description and what
// it needs) and replaces only its instructions with the proposal's. What
// could go wrong, and what stops it:
//
// - Testing on what drafted it: the draft's results are redacted outputs,
//   not tasks. The person writes their own tasks and the exact answers
//   that count, after the draft; the drafting model never sees them.
// - A test that writes or does anything: each task is one call to the
//   model alone, with no tools and no conversation, its own and isolated,
//   through the gateway as the person's own work (`skill_test`), metered
//   and audited there. Nothing runs in the background.
// - Comparing unlike things: every call goes to one model, pinned when
//   the test starts, one request each: no other provider or model is
//   tried, and a rate limit or failure is no retry (`providerRetries`).
//   Both sides of a task get the same instructions around the skill.
// - A lucky or flattering score: an answer counts only when it is the
//   expected one exactly (spaces at its ends and runs of spaces aside).
//   A test passes only with every answer in, at least one task matched
//   only with the update, none matched only without it, on enough
//   distinct tasks.
// - Unbounded cost: a few tasks of bounded length, a bounded answer, a
//   few calls at a time, and one deadline for the whole test; a call not
//   started by then fails and is never sent.
// - Writing over something else: applying is the person's one explicit
//   act, for this exact draft, skill version and tasks, and only when the
//   test passed. Membership, the draft's basis and their access to its
//   workflow are checked again as it starts and as it writes; the write
//   lands only over the version compared (the store's compare-and-set),
//   and settles the proposal in the same transaction. Only their own
//   skill: no one else's, no sharing, no new access.

/** The most tokens one answer may take. */
const answerTokens = 1024;

/** How long one call may take. */
const callTimeoutMs = 60_000;

/** How long a whole test may take: calls not started by then fail unsent. */
const testTimeoutMs = 150_000;

/** Tasks asked at once, each of two calls. */
const casesAtOnce = 2;

/** What the model is told around the skill, both sides alike. */
const testInstructions = `You follow a skill: instructions for how a task is done. Use it to answer the request that follows.
No tools are available, and nothing you write is sent or done anywhere.
Answer with the result alone, nothing before or after it.`;

/** The instructions for one side of a test: the skill, whole. */
const systemOf = (skill: string): string =>
  `${testInstructions}\n\n<skill>\n${skill}\n</skill>`;

/** An answer as it is compared: spaces at its ends and runs of spaces aside. */
const normalized = (text: string): string =>
  text.normalize("NFC").trim().replaceAll(/\s+/gu, " ");

const caseSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(skillTestLimits.promptMax),
  expected: z.string().trim().min(1).max(skillTestLimits.expectedMax),
});

const testSchema = z.strictObject({
  version: z.int().positive(),
  apply: z.boolean(),
  cases: z
    .array(caseSchema)
    .min(skillTestLimits.casesMin)
    .max(skillTestLimits.casesMax)
    .refine(
      (cases) =>
        new Set(cases.map(({ prompt }) => normalized(prompt))).size ===
        cases.length,
      { message: "Each task is distinct" }
    ),
});

/**
 * The proposal `key` as an update of `by`'s own skill `name` at its
 * current version: what is shown (`SkillUpdate`), both whole texts, and
 * the exact draft. Rechecks everything a decision does
 * (`proposalForDecision`); `skills.not_found` for a skill they don't have.
 */
const updateOf = async (
  env: Env,
  by: Identity,
  key: unknown,
  name: unknown
) => {
  const { draft, proposal } = await proposalForDecision(env, by, key);
  const named = skillErrors.parse("skills.invalid", skillNameSchema, name);
  const current = await readCurrentSkillAs(env, by.userId, {
    scope: "person",
    name: named,
  });
  if (current === null) {
    throw skillErrors.create("skills.not_found");
  }
  const before = skillBodyOf(current.text);
  const after = skillBodyOf(draft.text);
  const text = ownSkillTextOf(
    `${current.text.slice(0, current.text.length - before.length)}${after}`
  );
  const update: SkillUpdate = {
    key: proposal.key,
    name: named,
    version: current.version,
    before,
    after,
  };
  return { draft, update, current: current.text, text };
};

/** The proposal `key` as an update of `by`'s own skill `name`, to review before a test. */
export const compareProposal = async (
  env: Env,
  by: Identity,
  key: unknown,
  name: unknown
): Promise<SkillUpdate> => {
  const { update } = await updateOf(env, by, key, name);
  return update;
};

/** What one call answered, and what it used; null usage when it was never sent. */
interface Asked {
  answer: SkillTestAnswer;
  sent: boolean;
  usage: { inputTokens: number; outputTokens: number; cost: number };
}

const noUsage = { inputTokens: 0, outputTokens: 0, cost: 0 };

/** One task answered with `skill`, on `model` alone, as `by`'s own work. */
const askOnce = async (
  env: Env,
  by: Identity,
  {
    model,
    skill,
    task,
    signal,
  }: {
    model: string;
    skill: string;
    task: SkillTestCase;
    signal: AbortSignal;
  }
): Promise<Asked> => {
  if (signal.aborted) {
    return {
      answer: { score: "failed", answer: null },
      sent: false,
      usage: noUsage,
    };
  }
  try {
    const answered = await models(env).call({
      model,
      system: systemOf(skill),
      input: task.prompt,
      maxTokens: answerTokens,
      purpose: "skill.test",
      trigger: actorOf(by),
      work: { platform: "skill_test" },
      providerRetries: false,
      timeoutMs: callTimeoutMs,
      signal,
    });
    const usage = {
      inputTokens: answered.usage.inputTokens,
      outputTokens: answered.usage.outputTokens,
      cost: answered.cost,
    };
    if (answered.truncated) {
      return {
        answer: { score: "failed", answer: answered.text },
        sent: true,
        usage,
      };
    }
    const score =
      normalized(answered.text) === normalized(task.expected)
        ? "matched"
        : "missed";
    return { answer: { score, answer: answered.text }, sent: true, usage };
  } catch (error) {
    if (!signal.aborted && modelErrors.codeOf(error) === undefined) {
      throw error;
    }
    log.warn("skills.test_call_failed", {
      code: modelErrors.codeOf(error) ?? "timeout",
    });
    return {
      answer: { score: "failed", answer: null },
      sent: true,
      usage: noUsage,
    };
  }
};

/** Each task answered without and with the update, a few at a time, within one deadline. */
const answersOf = async (
  env: Env,
  by: Identity,
  model: string,
  skills: { before: string; after: string },
  cases: readonly SkillTestCase[]
): Promise<{ before: Asked; after: Asked }[]> => {
  const limit = deadline(testTimeoutMs);
  try {
    const answered: { before: Asked; after: Asked }[] = [];
    for (let at = 0; at < cases.length; at += casesAtOnce) {
      answered.push(
        // oxlint-disable-next-line no-await-in-loop -- a few at a time, by design
        ...(await Promise.all(
          cases.slice(at, at + casesAtOnce).map(async (task) => {
            const [before, after] = await Promise.all(
              [skills.before, skills.after].map(
                async (skill) =>
                  await askOnce(env, by, {
                    model,
                    skill,
                    task,
                    signal: limit.signal,
                  })
              )
            );
            if (before === undefined || after === undefined) {
              throw new Error("Expected both answers");
            }
            return { before, after };
          })
        ))
      );
    }
    return answered;
  } finally {
    limit.clear();
  }
};

/** A skill code the person is told when a passing test can't be written now. */
const writeRefusals: ReadonlySet<string> = new Set([
  "skills.changed",
  "skills.not_found",
  "skills.name_erased",
]);

/**
 * Tests the proposal `key` as an update of `by`'s own skill `name` at
 * `version` on their `cases`, and with `apply` writes it as the skill's
 * next version, settling the proposal, only when the test passes. A
 * passing test that can't be written any more (the skill changed, the
 * proposal or its basis went) answers its results, unapplied, with why.
 */
export const testProposal = async (
  env: Env,
  by: Identity,
  key: unknown,
  name: unknown,
  asked: { version: unknown; cases: unknown; apply: unknown }
): Promise<SkillTestResult> => {
  const { version, cases, apply } = skillErrors.parse(
    "skills.invalid",
    testSchema,
    asked
  );
  const compared = await updateOf(env, by, key, name);
  if (compared.update.version !== version) {
    throw skillErrors.create("skills.changed");
  }
  const model = defaultModelOf(await modelSettings(env));
  const answers = await answersOf(
    env,
    by,
    model,
    { before: compared.current, after: compared.text },
    cases
  );
  const all = answers.flatMap(({ before, after }) => [before, after]);
  const complete = all.every(({ answer }) => answer.score !== "failed");
  const improved = answers.filter(
    ({ before, after }) =>
      before.answer.score === "missed" && after.answer.score === "matched"
  ).length;
  const regressed = answers.filter(
    ({ before, after }) =>
      before.answer.score === "matched" && after.answer.score === "missed"
  ).length;
  const passes = complete && improved > 0 && regressed === 0;
  const result: SkillTestResult = {
    model,
    cases: cases.map((task, at) => ({
      ...task,
      before: answers[at]?.before.answer ?? { score: "failed", answer: null },
      after: answers[at]?.after.answer ?? { score: "failed", answer: null },
    })),
    usage: {
      calls: all.filter(({ sent }) => sent).length,
      inputTokens: all.reduce((sum, { usage }) => sum + usage.inputTokens, 0),
      outputTokens: all.reduce((sum, { usage }) => sum + usage.outputTokens, 0),
      cost: all.reduce((sum, { usage }) => sum + usage.cost, 0),
    },
    passes,
    applied: null,
    unapplied: null,
  };
  if (!apply || !passes) {
    return result;
  }
  try {
    // Everything checked again as it writes: the write itself lands only
    // over the version compared, and settles this exact draft with it.
    const now = await updateOf(env, by, key, name);
    if (now.update.version !== version || now.text !== compared.text) {
      throw skillErrors.create("skills.changed");
    }
    const written = await addOwnSkill(env, by.userId, {
      change: `update-${now.draft.key}`,
      draft: now.draft,
      update: { text: now.text, after: version },
    });
    const applied: ListedSkill = {
      name: written.name,
      version: written.version,
      description: skillCardOf(now.text)?.description ?? "",
    };
    return { ...result, applied };
  } catch (error) {
    const code = skillErrors.codeOf(error);
    if (code === undefined || !writeRefusals.has(code)) {
      throw error;
    }
    log.info("skills.test_unapplied", { code });
    return { ...result, unapplied: code };
  }
};
