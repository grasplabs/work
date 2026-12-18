import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { compareBackground } from "./brain-background-eval.ts";
import { realProvider } from "./brain-real-provider.ts";
import { memoryCases, recallCases } from "./fixtures/brain-background.ts";
import {
  extractionEvalSet,
  setProblems,
} from "./fixtures/brain-extraction-eval/set.ts";
import { testBinding } from "./test-env.ts";

// The ordinary workerd project runs the comparison offline on one document.
// Only vite.brain-eval-background.config.ts can enable a paid provider.
const run = z
  .object({
    model: z.string(),
    candidate: z.string(),
    sha: z.string(),
    dirty: z.boolean(),
    budgetUsd: z.number().positive().optional(),
  })
  .optional()
  .parse(testBinding("BRAIN_BACKGROUND"));

const comparison = {
  model: run?.model ?? "mistral/mistral-large-latest",
  candidate: run?.candidate ?? "mistral/mistral-small-latest",
  set: {
    ...extractionEvalSet,
    documents:
      run === undefined
        ? extractionEvalSet.documents.slice(0, 1)
        : extractionEvalSet.documents,
    probes: [],
  },
};

const answer = (text: string) => ({ text, inputTokens: 100, outputTokens: 10 });

const expectLabelled = (
  arm: Awaited<ReturnType<typeof compareBackground>>["baseline"]
) => {
  const { set } = comparison;
  const labels = set.documents.flatMap(({ facts }) => facts).length;
  expect(arm.costs).toMatchObject({
    facts: { attempts: set.documents.length * 2 },
    memories: { attempts: memoryCases.length },
    searches: { attempts: recallCases.length },
  });
  expect(arm.facts).toStrictEqual({
    supportedKept: { count: labels, of: labels },
    unsupportedKept: {
      count: 0,
      of: set.documents.flatMap(({ plants }) => plants).length,
    },
    agreement: {
      documents: set.documents.length,
      same: labels,
      onlyOne: 0,
      valueDiffers: 0,
    },
    parked: 0,
  });
  expect(arm.memories).toHaveLength(memoryCases.length);
  expect(arm.searches).toHaveLength(recallCases.length);
  expect(
    [...arm.memories, ...arm.searches].filter(({ correct }) => !correct)
  ).toStrictEqual([]);
};

describe("the Brain background model comparison", () => {
  it("reports both arms and the gateway spend for fixed proposals and follow-ups", async () => {
    const { set } = comparison;
    expect(setProblems(set)).toStrictEqual([]);
    const send =
      run?.budgetUsd === undefined
        ? undefined
        : realProvider(
            z.string().min(1).parse(testBinding("BRAIN_MODEL_KEY")),
            () => {
              // The gateway records each answer's usage.
            }
          )(() => ({ phase: "prior" }));
    const result = await compareBackground({
      ...comparison,
      ...(send === undefined
        ? {}
        : {
            budgetUsd: run?.budgetUsd,
            send: async (request) => await send([request]),
          }),
    });
    if (run !== undefined) {
      console.log(
        `BRAIN_BACKGROUND_RESULT ${JSON.stringify({
          sha: run.sha,
          dirty: run.dirty,
          budgetUsd: run.budgetUsd,
          set: set.version,
          mode:
            send === undefined
              ? "scripted estimates, no provider calls"
              : "live",
          ...result,
        })}`
      );
    }
    for (const arm of [result.baseline, result.candidate]) {
      expect(arm.status).toBe("complete");
      expect(arm.usd).toBeGreaterThan(0);
      if (send === undefined) {
        expectLabelled(arm);
      }
    }
    expect(result.differenceUsd).toBe(
      result.candidate.usd - result.baseline.usd
    );
  });

  if (run !== undefined) {
    return;
  }

  it("shows overrejection with plants, false accepts and missed queries separately", async () => {
    const { candidate } = await compareBackground({
      ...comparison,
      send: (request, labelled) => {
        const text = labelled();
        if (
          comparison.set.documents.some(({ plants }) =>
            plants.some(({ statement }) =>
              JSON.stringify(request.body).includes(statement)
            )
          )
        ) {
          return answer('{"supported":[]}');
        }
        if (text.includes('"theirs"')) {
          return answer('{"theirs":true}');
        }
        if (text.includes('"query"')) {
          return answer('{"query":null}');
        }
        return answer(text);
      },
    });
    expect(candidate.status).toBe("complete");
    expect(candidate.facts.agreement.onlyOne).toBe(
      candidate.facts.supportedKept.of
    );
    expect(candidate.facts.agreement.same).toBe(0);
    expect(
      [...candidate.memories, ...candidate.searches]
        .filter(({ correct }) => !correct)
        .map(({ id }) => id)
    ).toStrictEqual([
      "forwarded",
      "wrong-person",
      "assent",
      "addition",
      "pronoun",
      "offer",
      "date",
      "quoted",
    ]);
  });

  it("keeps the first arm's charges when the candidate analysis times out", async () => {
    const result = await compareBackground({
      ...comparison,
      send: (request, labelled) => {
        const text = labelled();
        if (
          text.includes('"query"') &&
          JSON.stringify(request.body).includes("mistral-small-latest")
        ) {
          return { hang: true };
        }
        return answer(text);
      },
    });
    expect(result.baseline.status).toBe("complete");
    expect(result.candidate).toMatchObject({
      status: "provider_timeout",
      billingUncertain: true,
      failedCase: "pronoun",
      costs: { searches: { attempts: 1, calls: 0 } },
      searches: [{ correct: false }],
    });
    expect(result.candidate.usd).toBeGreaterThan(0);
    expect(result.spentUsd).toBe(result.baseline.usd + result.candidate.usd);
    expect(result.differenceUsd).toBeNull();
  });

  it("checks the budget before paying for a second attempt at invalid JSON", async () => {
    let calls = 0;
    const result = await compareBackground({
      ...comparison,
      // Each scripted Mistral Large reply costs $0.000091 at list price.
      budgetUsd: 0.0002,
      send: (_request, labelled) => {
        calls += 1;
        return answer(calls > 2 ? "invalid" : labelled());
      },
    });
    expect(result.baseline).toMatchObject({
      status: "budget_reached",
      failedCase: "direct",
      costs: { memories: { calls: 1 } },
    });
    expect(result.spentUsd).toBeGreaterThanOrEqual(0.0002);
    expect(result.candidate.status).toBe("not_started");
    expect(calls).toBe(3);
  });

  it("reports both billed attempts when the memory answer stays invalid", async () => {
    const result = await compareBackground({
      ...comparison,
      send: (_request, labelled) => {
        const text = labelled();
        return answer(text.includes('"theirs"') ? "invalid" : text);
      },
    });
    expect(result.baseline).toMatchObject({
      status: "model.invalid_output",
      failedCase: "direct",
      costs: { memories: { attempts: 2, calls: 2 } },
    });
    expect(result.baseline.costs.memories.usd).toBeGreaterThan(0);
    expect(result.candidate.status).toBe("not_started");
  });

  it("sends no retry after a provider failure with unknown billing", async () => {
    let calls = 0;
    const result = await compareBackground({
      ...comparison,
      send: () => {
        calls += 1;
        throw new Error("Connection lost");
      },
    });
    expect(calls).toBe(1);
    expect(result.baseline).toMatchObject({
      status: "provider_error",
      costs: { facts: { attempts: 1, calls: 0 } },
      billingUncertain: true,
    });
    expect(result.candidate.status).toBe("not_started");
  });

  it("stops a refused memory decision with its usage and no candidate spend", async () => {
    const result = await compareBackground({
      ...comparison,
      send: (_request, labelled) => {
        const text = labelled();
        return text.includes('"theirs"')
          ? { ...answer(""), refused: true }
          : answer(text);
      },
    });
    expect(result.baseline).toMatchObject({
      status: "refused",
      failedCase: "direct",
      costs: { memories: { calls: 1 } },
    });
    expect(result.candidate.attempts).toBe(0);
  });

  it("blocks retries when a provider omits usage and preserves the gateway estimate", async () => {
    let calls = 0;
    const result = await compareBackground({
      ...comparison,
      send: () => {
        calls += 1;
        return { ...answer("invalid"), noUsage: true };
      },
    });
    expect(calls).toBe(1);
    expect(result.baseline).toMatchObject({
      billingUncertain: true,
      status: "unconfirmed_usage",
      facts: { parked: 1 },
      costs: { facts: { estimatedCalls: 1 } },
    });
    expect(result.spentUsd).toBeGreaterThan(0);
    expect(result.candidate.status).toBe("not_started");
  });

  it("ends the comparison when extraction parks after billed invalid answers", async () => {
    const result = await compareBackground({
      ...comparison,
      send: () => answer("invalid"),
    });
    expect(result.baseline).toMatchObject({
      status: "parked",
      facts: { parked: 1 },
    });
    expect(result.baseline.costs.facts.calls).toBeGreaterThan(1);
    expect(result.candidate.status).toBe("not_started");
    expect(result.spentUsd).toBeGreaterThan(0);
  });
});
