import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { judgeSystem } from "../test/fixtures/brain-eval/everything.ts";
import { brainEvalSet } from "../test/fixtures/brain-eval/set.ts";
import { answeringProvider, testModel } from "../test/model-provider.ts";
import type {
  FakeProvider,
  ProviderReply,
  SentRequest,
} from "../test/model-provider.ts";
import { answersRecorded, spentMicros } from "../test/model-usage.ts";
import { answerAndJudge, bothArms } from "./brain-arms.ts";
import type { Arm } from "./brain-arms.ts";

// The two arms of one question in the Brain evaluation against a model
// (brain-arms.ts), through core's real model gateway to a scripted
// provider: nothing reaches a real model. One arm's provider refusing
// never ends the question before the other has answered and its spend is
// recorded, and the error names each arm that failed.

/** A question the set answers, so each arm is answered and judged. */
const question = brainEvalSet.questions.find(
  ({ expects }) => expects.kind === "answer"
);
if (question?.expects.kind !== "answer") {
  throw new Error("The set has no question with an answer");
}

const { quote } = question.expects;

/** Words a scripted provider tells the arms apart by. */
const contexts = { pack: "PACK-CONTEXT", everything: "EVERYTHING-CONTEXT" };

/** A provider refusing a request it can't take, as one would. */
const refused: ProviderReply = {
  status: 400,
  body: { error: { message: "The scripted provider refused it" } },
};

/**
 * A provider that refuses the arms in `refusing`, by what they were given,
 * and answers the rest, the judge with CORRECT.
 */
const scripted = async (refusing: readonly Arm[], answer = "An answer.") =>
  await answeringProvider(
    (requests: readonly SentRequest[]): ProviderReply => {
      const body = JSON.stringify(requests.at(-1)?.body ?? "");
      if (refusing.some((arm) => body.includes(contexts[arm]))) {
        return refused;
      }
      return {
        text: body.includes(judgeSystem.slice(0, 40)) ? "CORRECT" : answer,
        inputTokens: 1000,
        outputTokens: 20,
      };
    },
    { models: [testModel] }
  );

const ask = async (arm: Arm, context = `${contexts[arm]} ${quote}`) =>
  await answerAndJudge(env, testModel, question, arm, context, quote);

/** Both arms of the question, through core's gateway. */
const arms = async () =>
  await bothArms(
    async () => await ask("pack"),
    async () => await ask("everything")
  );

/** What the gateway recorded as spent this month, once it recorded every answer `provider` gave. */
const spentNow = async (provider: FakeProvider): Promise<number> => {
  await answersRecorded(provider);
  return await spentMicros(new Date().toISOString().slice(0, 7));
};

describe("a question's two arms", () => {
  it.each([
    { text: "NOT FOUND", truncated: true },
    { text: " ", truncated: false },
  ])(
    "rejects incomplete replies before grading ($truncated)",
    async (reply) => {
      const provider = await answeringProvider(
        () => ({ ...reply, inputTokens: 1000, outputTokens: 20 }),
        { models: [testModel] }
      );
      await expect(ask("pack")).rejects.toThrow("incomplete reply");
      await answersRecorded(provider);
      expect(provider.requests).toHaveLength(1);
    }
  );

  it("distinguishes abstaining on a miss from refusing with evidence or guessing without it", async () => {
    const provider = await scripted([], "NOT FOUND");
    const missing = await ask("pack", "");
    const present = await ask("everything");
    await answersRecorded(provider);
    const guessing = await scripted([]);
    const guess = await ask("pack", "");
    await answersRecorded(guessing);

    expect(missing).toMatchObject({
      correct: false,
      hasEvidence: false,
      abstained: true,
    });
    expect(present).toMatchObject({
      correct: false,
      hasEvidence: true,
      abstained: true,
    });
    expect(guess).toMatchObject({
      correct: false,
      hasEvidence: false,
      abstained: false,
    });
    expect(provider.requests.length + guessing.requests.length).toBe(3);
  });

  it("ends only once the arm that answered was recorded, when the other's provider refuses, and names the one that failed", async () => {
    const provider = await scripted(["pack"]);
    const before = await spentNow(provider);
    // The refused calls are logged as errors: that's what they are.
    const logged = vi.spyOn(console, "error").mockReturnValue();
    let said = "";
    try {
      await arms();
    } catch (error) {
      said = error instanceof Error ? error.message : String(error);
    }
    logged.mockRestore();
    const spent = (await spentNow(provider)) - before;
    const judged = provider.requests.filter(({ body }) =>
      JSON.stringify(body).includes(judgeSystem.slice(0, 40))
    ).length;

    expect({
      pack: said.includes("the pack arm failed"),
      everything: said.includes("the everything arm failed"),
      // The everything arm's answer and verdict, both recorded.
      judged,
      spent: spent > 0,
    }).toStrictEqual({ pack: true, everything: false, judged: 1, spent: true });
  });

  it("names both arms when both fail", async () => {
    await scripted(["pack", "everything"]);
    const logged = vi.spyOn(console, "error").mockReturnValue();
    let said = "";
    try {
      await arms();
    } catch (error) {
      said = error instanceof Error ? error.message : String(error);
    }
    logged.mockRestore();

    expect([
      said.includes("the pack arm failed"),
      said.includes("the everything arm failed"),
    ]).toStrictEqual([true, true]);
  });
});
