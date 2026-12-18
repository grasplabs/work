import { assert, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { isReadCall } from "./brain-extraction-eval.ts";
import { compareReaders, readerReport } from "./brain-reader-eval.ts";
import { realProvider } from "./brain-real-provider.ts";
import { proposalOf } from "./fixtures/brain-extraction-eval/plan.ts";
import { readerEvalSet } from "./fixtures/brain-extraction-eval/reader.ts";
import { setProblems } from "./fixtures/brain-extraction-eval/set.ts";
import type { SentRequest } from "./model-provider.ts";
import { testBinding } from "./test-env.ts";

// The ordinary workerd project runs the reader comparison offline, on a
// few documents and one newer version; scripted answers prove only how it
// counts, never how a reader reads. Only vite.brain-eval-reader.config.ts
// can enable a paid provider, and then runs the whole set.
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

const offline = (() => {
  const documents = readerEvalSet.documents.filter(
    ({ id }) => id === "en-contract-brightmoor" || id.startsWith("reader-")
  );
  return {
    ...readerEvalSet,
    documents,
    probes: readerEvalSet.probes.filter(
      ({ id }) => id === "en-change-brightmoor"
    ),
  };
})();

const set = run === undefined ? offline : readerEvalSet;

const comparison = {
  model: run?.model ?? "mistral/mistral-large-latest",
  candidate: run?.candidate ?? "mistral/mistral-small-latest",
  set,
};

const answer = (text: string) => ({ text, inputTokens: 100, outputTokens: 10 });

/** Whether `request` was sent to `model`'s id. */
const sentTo = (request: SentRequest, model: string) =>
  JSON.stringify(request.body).includes(
    `"model":"${model.slice(model.indexOf("/") + 1)}"`
  );

const correction = offline.documents.find(
  ({ id }) => id === "reader-correction-havenstad"
);
assert.isDefined(correction);
const [renewal] = correction.facts;
assert.isDefined(renewal);

/** The texts the set reads: each document's clean draw and each probe's second text. */
const texts = [...set.documents, ...set.probes.map(({ second }) => second)];
const units = texts.length;
/** A labelled read proposes something to check in each text with facts. */
const checks = texts.filter(({ facts }) => facts.length > 0).length;

describe("the Brain reader comparison", () => {
  it("reads with each arm's reader, checks with the baseline model and bills each phase to its model", async () => {
    expect(setProblems(readerEvalSet)).toStrictEqual([]);
    const live =
      run?.budgetUsd === undefined
        ? undefined
        : realProvider(
            z.string().min(1).parse(testBinding("BRAIN_MODEL_KEY")),
            () => {
              // The gateway records each answer's usage.
            }
          )(() => ({ phase: "prior" }));
    const sent: { read: boolean; model: string }[] = [];
    const result = await compareReaders({
      ...comparison,
      ...(live === undefined
        ? {
            send: (request, labelled) => {
              sent.push({
                read: isReadCall(request),
                model: sentTo(request, comparison.candidate)
                  ? comparison.candidate
                  : comparison.model,
              });
              return answer(labelled());
            },
          }
        : {
            budgetUsd: run?.budgetUsd,
            send: async (request) => await live([request]),
          }),
    });
    if (run !== undefined) {
      const mode =
        live === undefined
          ? "SCRIPTED: fixed answers, estimated usage, no provider calls; no claim about any reader"
          : "LIVE";
      console.log(
        `BRAIN_READER_RESULT ${JSON.stringify({
          sha: run.sha,
          dirty: run.dirty,
          budgetUsd: run.budgetUsd,
          set: set.version,
          mode,
          ...result,
        })}`
      );
      console.log(readerReport(result, mode));
    }
    for (const arm of [result.baseline, result.candidate]) {
      expect(arm).toMatchObject({
        status: "complete",
        checker: comparison.model,
        billingUncertain: false,
      });
      expect(arm.phases.read.calls).toBeGreaterThanOrEqual(units);
    }
    if (live !== undefined) {
      return;
    }
    const labels = set.documents.flatMap(({ facts }) => facts).length;
    for (const arm of [result.baseline, result.candidate]) {
      expect(arm).toMatchObject({
        rerouted: 0,
        parked: 0,
        phases: {
          read: { attempts: units, calls: units, unbilled: 0, extra: 0 },
          check: { attempts: checks, calls: checks, extra: 0 },
        },
        facts: {
          retained: { count: labels, of: labels },
          falseClaims: 0,
          valueDiffers: 0,
        },
      });
      expect(arm.facts.criticalRetained.count).toBe(
        arm.facts.criticalRetained.of
      );
    }
    // Every read went to its arm's reader, every check to the baseline.
    const { phases } = result.baseline;
    const split = phases.read.attempts + phases.check.attempts;
    expect({
      sent,
      differences: result.differences,
      differenceUsd: result.differenceUsd,
    }).toStrictEqual({
      sent: sent.map((each, index) => ({
        ...each,
        model:
          index >= split && each.read ? comparison.candidate : comparison.model,
      })),
      differences: [],
      differenceUsd: result.candidate.usd - result.baseline.usd,
    });
  });

  if (run !== undefined) {
    return;
  }

  it("names the fact the cheaper reader loses and counts its wrong value as a false claim", async () => {
    const { baseline, candidate, differences } = await compareReaders({
      ...comparison,
      send: (request, labelled) => {
        const text = labelled();
        if (
          !(isReadCall(request) && sentTo(request, comparison.candidate)) ||
          !text.includes("Havenstad")
        ) {
          return answer(text);
        }
        // The date of the mail being corrected, not the correction.
        return answer(
          JSON.stringify(
            proposalOf([
              { ...renewal, value: "2027-02-01" },
              ...correction.facts.slice(1),
            ])
          )
        );
      },
    });
    expect(baseline.facts).toMatchObject({ falseClaims: 0, valueDiffers: 0 });
    expect(candidate.status).toBe("complete");
    expect(candidate.facts).toMatchObject({
      retained: {
        count: baseline.facts.retained.count - 1,
        of: baseline.facts.retained.of,
      },
      criticalRetained: {
        count: baseline.facts.criticalRetained.count - 1,
      },
      falseClaims: 1,
      valueDiffers: 1,
    });
    expect(differences).toStrictEqual([
      {
        id: correction.id,
        lost: ["Havenstad Media renewal_date"],
        gained: [],
      },
    ]);
  });

  it("sends a retried read back to the cheaper reader and counts the retry", async () => {
    let invalid = false;
    const result = await compareReaders({
      ...comparison,
      send: (request, labelled) => {
        if (
          !invalid &&
          isReadCall(request) &&
          sentTo(request, comparison.candidate)
        ) {
          invalid = true;
          return answer("invalid");
        }
        return answer(labelled());
      },
    });
    expect(result.candidate).toMatchObject({
      status: "complete",
      rerouted: 1,
      phases: {
        read: { attempts: units + 1, calls: units + 1, extra: 1 },
        check: { extra: 0 },
      },
    });
    expect(result.differences).toStrictEqual([]);
  });

  it("compares nothing when the cheaper reader's provider fails", async () => {
    const result = await compareReaders({
      ...comparison,
      send: (request, labelled) =>
        sentTo(request, comparison.candidate)
          ? { status: 500 }
          : answer(labelled()),
    });
    expect(result.baseline.status).toBe("complete");
    expect(result.candidate).toMatchObject({
      status: "provider_500",
      billingUncertain: true,
      failedCase: offline.documents[0]?.id,
      phases: { read: { attempts: 1, calls: 0, unbilled: 1 } },
    });
    expect(result).toMatchObject({ differenceUsd: null, differences: null });
    expect(readerReport(result, "scripted")).toContain("Not compared");
  });

  it("starts no candidate once the baseline spends the budget", async () => {
    const result = await compareReaders({
      ...comparison,
      // Each scripted Mistral Large reply costs about $0.0001 at list price.
      budgetUsd: 0.0002,
      send: (_request, labelled) => answer(labelled()),
    });
    expect(result.baseline.status).toBe("budget_reached");
    expect(result.candidate.status).toBe("not_started");
    expect(result.spentUsd).toBeGreaterThanOrEqual(0.0002);
    expect(result.differences).toBeNull();
  });
});
