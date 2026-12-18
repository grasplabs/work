import { assert, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  backgroundReport,
  compareBackground,
} from "./brain-background-eval.ts";
import { realProvider } from "./brain-real-provider.ts";
import { memoryCases, recallCases } from "./fixtures/brain-background.ts";
import { mailDocuments } from "./fixtures/brain-extraction-eval/mail.ts";
import {
  extractionEvalSet,
  setProblems,
} from "./fixtures/brain-extraction-eval/set.ts";
import { testBinding } from "./test-env.ts";

// The ordinary workerd project runs the comparison offline: on one document
// and the synthetic mail, and its failure cases on the one document alone.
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

const documents =
  run === undefined
    ? extractionEvalSet.documents.slice(0, 1)
    : extractionEvalSet.documents;

const comparison = {
  model: run?.model ?? "mistral/mistral-large-latest",
  candidate: run?.candidate ?? "mistral/mistral-small-latest",
  set: { ...extractionEvalSet, documents, probes: [] },
};

const withMail = {
  ...comparison,
  set: { ...comparison.set, documents: [...documents, ...mailDocuments] },
};

const answer = (text: string) => ({ text, inputTokens: 100, outputTokens: 10 });

/** A selection that drops one labelled fact, and its check, from each of `from`, under both arms. */
const lostByBoth = (from: string[]) => {
  const lost = { facts: from.length, from, checksSaved: from.length };
  return { baseline: lost, candidate: lost };
};

const expectLabelled = (
  arm: Awaited<ReturnType<typeof compareBackground>>["baseline"]
) => {
  const { set } = withMail;
  const labels = set.documents.flatMap(({ facts }) => facts).length;
  const planted = set.documents.flatMap(({ plants }) => plants).length;
  const perfect = {
    unbilled: 0,
    extra: 0,
    supportedLost: 0,
    unsupportedKept: 0,
    late: 0,
    latencyMs: null,
  };
  // Each set document is checked clean and planted. Mail without facts
  // has nothing to check clean, and the digest has no plants either.
  expect(arm.tasks).toMatchObject({
    facts: {
      ...perfect,
      attempts: documents.length * 2 + 15,
      cases: labels + planted,
      correct: labels + planted,
      abstained: 0,
    },
    memories: {
      ...perfect,
      attempts: memoryCases.length,
      correct: memoryCases.length,
      abstained: memoryCases.filter(({ theirs }) => !theirs).length,
    },
    searches: {
      ...perfect,
      attempts: recallCases.length,
      correct: recallCases.length,
      abstained: 1,
    },
  });
  expect(arm.facts).toStrictEqual({
    supportedKept: { count: labels, of: labels },
    unsupportedKept: { count: 0, of: planted },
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
  it("reports both arms, each task's outcomes and spend, and what cheaper mail selection loses", async () => {
    const { set } = withMail;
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
      ...withMail,
      ...(send === undefined
        ? {}
        : {
            budgetUsd: run?.budgetUsd,
            send: async (request) => await send([request]),
          }),
    });
    if (run !== undefined) {
      const mode =
        send === undefined
          ? "SCRIPTED: fixed answers, estimated usage, no provider calls"
          : "LIVE";
      console.log(
        `BRAIN_BACKGROUND_RESULT ${JSON.stringify({
          sha: run.sha,
          dirty: run.dirty,
          budgetUsd: run.budgetUsd,
          set: set.version,
          mode,
          ...result,
        })}`
      );
      console.log(backgroundReport(result, mode));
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
    if (send !== undefined) {
      return;
    }
    expect(result.losses).toStrictEqual({
      facts: [],
      memories: [],
      searches: [],
    });
    // Both arms keep every label, so each selection loses the same facts.
    expect(result.selection).toMatchObject([
      {
        rule: "skip promotions",
        skipped: [
          "mail-newsletter",
          "mail-billing",
          "mail-opzegging",
          "mail-rabatt",
        ],
        readsSaved: 4,
        ...lostByBoth(["mail-billing", "mail-opzegging"]),
      },
      {
        rule: "skip automated senders",
        readsSaved: 8,
        ...lostByBoth([
          "mail-billing",
          "mail-certificate",
          "mail-opzegging",
          "mail-zertifikat",
          "mail-suscripcion",
        ]),
      },
    ]);
  });

  if (run !== undefined) {
    return;
  }

  it("shows where the candidate loses supported facts, accepts others' words and misses queries", async () => {
    const { baseline, candidate, losses } = await compareBackground({
      ...comparison,
      send: (request, labelled) => {
        const text = labelled();
        if (!JSON.stringify(request.body).includes("mistral-small-latest")) {
          return answer(text);
        }
        if (text.includes('"supported"')) {
          return answer('{"supported":[]}');
        }
        if (text.includes('"theirs"')) {
          return answer('{"theirs":true}');
        }
        return answer('{"query":null}');
      },
    });
    const [document] = comparison.set.documents;
    assert.isDefined(document);
    const labels = document.facts.length;
    expect(baseline.tasks.facts.supportedLost).toBe(0);
    expect(candidate.status).toBe("complete");
    expect(candidate.tasks).toMatchObject({
      facts: {
        supportedLost: labels,
        unsupportedKept: 0,
        abstained: 1,
        correct: document.plants.length,
      },
      memories: { supportedLost: 0, unsupportedKept: 4, abstained: 0 },
      searches: { supportedLost: 4, unsupportedKept: 0, abstained: 5 },
    });
    expect(losses).toStrictEqual({
      facts: [{ id: document.id, supportedLost: labels, unsupportedKept: 0 }],
      memories: ["forwarded", "wrong-person", "assent", "addition"],
      searches: ["pronoun", "offer", "date", "quoted"],
    });
    expect(candidate.tasks.facts.usdPerCorrect).toBeGreaterThan(
      baseline.tasks.facts.usdPerCorrect ?? Infinity
    );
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
      tasks: { searches: { attempts: 1, calls: 0 } },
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
      tasks: { memories: { calls: 1 } },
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
      tasks: { memories: { attempts: 2, calls: 2 } },
    });
    expect(result.baseline.tasks.memories.usd).toBeGreaterThan(0);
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
      tasks: { facts: { attempts: 1, calls: 0 } },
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
      tasks: { memories: { calls: 1 } },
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
      tasks: { facts: { estimatedCalls: 1 } },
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
    expect(result.baseline.tasks.facts.calls).toBeGreaterThan(1);
    expect(result.candidate.status).toBe("not_started");
    expect(result.spentUsd).toBeGreaterThan(0);
  });
});
