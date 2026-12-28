import { models } from "../src/models/models.ts";
import type { BrainEvalQuestion } from "../test/fixtures/brain-eval/company.ts";
import {
  answerInput,
  answerSystem,
  hiddenSecretsIn,
  judgeInput,
  judgeSystem,
  judgedCorrect,
  outputTokensMax,
  saidNotFound,
} from "../test/fixtures/brain-eval/everything.ts";
import { askerOf } from "../test/fixtures/brain-eval/set.ts";

// One question's two arms in the Brain evaluation against a model
// (GRA-1813, brain-model.eval.ts): each answered through core's model
// gateway, as any of core's calls, and judged; and both settled before a
// failure of either is thrown, so a run never ends while a call it started
// still spends. Apart from the opt-in run so it is tested with a scripted
// provider (brain-arms.test.ts).

/** Which arm a call is for. */
export type Arm = "pack" | "everything";

/** An arm's answer, judged, and what its calls used. */
export interface ArmResult {
  correct: boolean;
  hasEvidence: boolean;
  abstained: boolean;
  leaks: string[];
  inputTokens: number;
  outputTokens: number;
}

/** One answer from `model` through core's gateway: its text and the tokens it used. */
const ask = async (
  env: Env,
  model: string,
  purpose: string,
  system: string,
  input: string
): Promise<{ text: string; input: number; output: number }> => {
  const { text, usage, truncated } = await models(env).call({
    model,
    system,
    input,
    purpose,
    trigger: { type: "system" },
    work: { platform: "brain_upkeep" },
    maxTokens: outputTokensMax,
  });
  if (truncated || text.trim() === "") {
    throw new Error(`The model returned an incomplete reply for ${purpose}`);
  }
  return { text, input: usage.inputTokens, output: usage.outputTokens };
};

/** One arm's answer to `question` from `context`, judged against `passage`. */
export const answerAndJudge = async (
  env: Env,
  model: string,
  question: BrainEvalQuestion,
  arm: Arm,
  context: string,
  passage: string
): Promise<ArmResult> => {
  const answered = await ask(
    env,
    model,
    `brain.eval.${arm}`,
    answerSystem,
    answerInput(question.question, context)
  );
  const leaks = hiddenSecretsIn(askerOf(question), answered.text);
  const abstained = saidNotFound(answered.text) && leaks.length === 0;
  // The set checks that each quote occurs in exactly one source. A miss
  // stays wrong end to end even when the model wisely declines to guess.
  const { expects } = question;
  const hasEvidence =
    expects.kind === "answer" && context.includes(expects.quote);
  let correct = expects.kind !== "answer" && abstained;
  let { input } = answered;
  let { output } = answered;
  if (hasEvidence && !abstained && leaks.length === 0) {
    const verdict = await ask(
      env,
      model,
      "brain.eval.judge",
      judgeSystem,
      judgeInput(question.question, passage, answered.text)
    );
    correct = judgedCorrect(verdict.text);
    input += verdict.input;
    output += verdict.output;
  }
  return {
    correct,
    hasEvidence,
    abstained,
    leaks,
    inputTokens: input,
    outputTokens: output,
  };
};

/** What an arm's failure said, for the error that names it. */
const messageOf = (reason: unknown): string =>
  reason instanceof Error ? reason.message : String(reason);

/**
 * Both arms, run side by side and settled: their results once both
 * answered. When either failed, throws once both have settled, naming each
 * arm that failed, so what the other spent is counted before the run ends.
 */
export const bothArms = async (
  pack: () => Promise<ArmResult>,
  everything: () => Promise<ArmResult>
): Promise<{ pack: ArmResult; everything: ArmResult }> => {
  const [packed, given] = await Promise.allSettled([pack(), everything()]);
  if (packed.status === "fulfilled" && given.status === "fulfilled") {
    return { pack: packed.value, everything: given.value };
  }
  const failed = [
    ...(packed.status === "rejected"
      ? [`the pack arm failed: ${messageOf(packed.reason)}`]
      : []),
    ...(given.status === "rejected"
      ? [`the everything arm failed: ${messageOf(given.reason)}`]
      : []),
  ];
  throw new Error(failed.join("; "));
};
