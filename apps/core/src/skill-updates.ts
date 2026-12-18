import {
  skillBodyOf,
  skillCardOf,
  skillFrontmatterOf,
} from "@grasp-os/brain-next/skills";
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
  checkOwnSkillProposal,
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
// - Testing after access went: before each provider request, in every
//   batch, the person's membership, the exact draft, each run it rests on
//   (still current, and theirs to read by their access to its workflow
//   now) and the version of their skill are decided again (the gateway's
//   `reauthorize`), in their own store as it answers
//   (`checkOwnSkillProposal`): refused, the request is never sent, the
//   rest are cut off and the test answers only the refusal. Checked once
//   more before any answer is returned, applied or not, so no answer
//   outlives the access it was asked under. Every read of the draft and
//   the skill ends with that same check, so neither can go while the
//   other is read.
// - Testing what doesn't change: an update that leaves the instructions
//   as they are (spaces aside) or empty is refused before any call, so
//   two identical prompts can't pass by the model's chance.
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
//   An empty answer, or one cut off, is no answer (failed), its usage
//   kept. A test passes only with every answer in, at least one task matched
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
 * (`proposalForDecision`), then the draft and the skill together once
 * both are read (`checkOwnSkillProposal`); `skills.not_found` for a skill
 * they don't have, `skills.unchanged` for an update that leaves its
 * instructions as they are (spaces aside) or empty, `skills.invalid` for
 * one that would change what its frontmatter says.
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
  if (normalized(after) === "" || normalized(after) === normalized(before)) {
    throw skillErrors.create("skills.unchanged");
  }
  // The skill's own frontmatter, ending its line: a block closed at the
  // end of the text would otherwise run on into the new instructions.
  const header = current.text.slice(0, current.text.length - before.length);
  const text = ownSkillTextOf(
    `${header}${header.endsWith("\n") ? "" : "\n"}${after}`
  );
  if (
    skillBodyOf(text) !== after ||
    JSON.stringify(skillFrontmatterOf(text)) !==
      JSON.stringify(skillFrontmatterOf(current.text))
  ) {
    throw skillErrors.create("skills.invalid");
  }
  await checkOwnSkillProposal(env, by.userId, draft, {
    name: named,
    version: current.version,
  });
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

/**
 * What one call answered: the provider requests it sent (`beforeSend`),
 * and what they used, null when a request was sent and failed, whose use
 * the gateway records but doesn't answer.
 */
interface Asked {
  answer: SkillTestAnswer;
  sent: number;
  usage: { inputTokens: number; outputTokens: number; cost: number } | null;
}

const noUsage = { inputTokens: 0, outputTokens: 0, cost: 0 };

/** A test's calls: its model, deadline, and the check before each request. */
interface Asking {
  model: string;
  signal: AbortSignal;
  /** Decides the person's access again; throws to stop the request unsent. */
  reauthorize: () => Promise<void>;
}

/** One task answered with `skill`, on the test's model alone, as `by`'s own work. */
const askOnce = async (
  env: Env,
  by: Identity,
  { model, signal, reauthorize }: Asking,
  skill: string,
  task: SkillTestCase
): Promise<Asked> => {
  let sent = 0;
  if (signal.aborted) {
    return { answer: { score: "failed", answer: null }, sent, usage: null };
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
      reauthorize,
      beforeSend: () => {
        sent += 1;
      },
    });
    const usage = {
      inputTokens: answered.usage.inputTokens,
      outputTokens: answered.usage.outputTokens,
      cost: answered.cost,
    };
    // An answer cut off, or one of nothing but spaces, is no answer.
    if (answered.truncated || normalized(answered.text) === "") {
      return {
        answer: {
          score: "failed",
          answer: normalized(answered.text) === "" ? null : answered.text,
        },
        sent,
        usage,
      };
    }
    const score =
      normalized(answered.text) === normalized(task.expected)
        ? "matched"
        : "missed";
    return { answer: { score, answer: answered.text }, sent, usage };
  } catch (error) {
    if (!signal.aborted && modelErrors.codeOf(error) === undefined) {
      throw error;
    }
    log.warn("skills.test_call_failed", {
      code: modelErrors.codeOf(error) ?? "timeout",
    });
    return {
      answer: { score: "failed", answer: null },
      sent,
      usage: sent === 0 ? noUsage : null,
    };
  }
};

/**
 * Each task answered without and with the update, a few at a time, within
 * one deadline, each request sent only while `reauthorize` holds. Its
 * refusal stops every call and is what the test answers: no answer.
 */
const answersOf = async (
  env: Env,
  by: Identity,
  { model, reauthorize }: Omit<Asking, "signal">,
  skills: { before: string; after: string },
  cases: readonly SkillTestCase[]
): Promise<{ before: Asked; after: Asked }[]> => {
  // The gateway reports a refusal of its hook as the model's: kept as it was.
  const refused: { by?: Error } = {};
  const stop = new AbortController();
  const limit = deadline(testTimeoutMs, stop.signal);
  const asking: Asking = {
    model,
    signal: limit.signal,
    reauthorize: async () => {
      try {
        await reauthorize();
      } catch (error) {
        refused.by ??=
          error instanceof Error
            ? error
            : new Error("The test was refused", { cause: error });
        stop.abort();
        throw error;
      }
    },
  };
  const ask = async (skill: string, task: SkillTestCase) =>
    await askOnce(env, by, asking, skill, task);
  try {
    const answered: { before: Asked; after: Asked }[] = [];
    for (let at = 0; at < cases.length; at += casesAtOnce) {
      answered.push(
        // oxlint-disable-next-line no-await-in-loop -- a few at a time, by design
        ...(await Promise.all(
          cases.slice(at, at + casesAtOnce).map(async (task) => {
            const [before, after] = await Promise.all([
              ask(skills.before, task),
              ask(skills.after, task),
            ]);
            return { before, after };
          })
        ))
      );
    }
    if (refused.by !== undefined) {
      throw refused.by;
    }
    return answered;
  } finally {
    limit.clear();
  }
};

/**
 * Tests the proposal `key` as an update of `by`'s own skill `name` at
 * `version` on their `cases`, and with `apply` writes it as the skill's
 * next version, settling the proposal, only when the test passes. A
 * passing test that can't be written any more because the skill changed
 * answers its results, unapplied, with why; one whose access, draft or
 * skill went answers only that refusal, no answer.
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
    {
      model,
      // The exact draft and the version compared, whose text never changes.
      reauthorize: async () => {
        await checkOwnSkillProposal(env, by.userId, compared.draft, {
          name: compared.update.name,
          version,
        });
      },
    },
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
  const used = all.map(({ usage }) => usage ?? noUsage);
  const result: SkillTestResult = {
    model,
    cases: cases.map((task, at) => ({
      ...task,
      before: answers[at]?.before.answer ?? { score: "failed", answer: null },
      after: answers[at]?.after.answer ?? { score: "failed", answer: null },
    })),
    usage: {
      calls: all.reduce((sum, { sent }) => sum + sent, 0),
      inputTokens: used.reduce((sum, { inputTokens }) => sum + inputTokens, 0),
      outputTokens: used.reduce(
        (sum, { outputTokens }) => sum + outputTokens,
        0
      ),
      cost: used.reduce((sum, { cost }) => sum + cost, 0),
      partial: all.some(({ usage }) => usage === null),
    },
    passes,
    applied: null,
    unapplied: null,
  };
  if (!apply || !passes) {
    // Answers only while the person may still see what they were asked of.
    await updateOf(env, by, key, name);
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
    if (skillErrors.codeOf(error) !== "skills.changed") {
      throw error;
    }
    // Their skill changed meanwhile: answers only while they may still
    // see the draft and the skill.
    await updateOf(env, by, key, name);
    log.info("skills.test_unapplied", { code: "skills.changed" });
    return { ...result, unapplied: "skills.changed" };
  }
};
