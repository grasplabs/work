import { assert, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { sentTo } from "./brain-background-eval.ts";
import { isReadCall } from "./brain-extraction-eval.ts";
import { compareReaders, readerReport } from "./brain-reader-eval.ts";
import { realProvider } from "./brain-real-provider.ts";
import { proposalOf } from "./fixtures/brain-extraction-eval/plan.ts";
import { readerEvalSet } from "./fixtures/brain-extraction-eval/reader.ts";
import { setProblems } from "./fixtures/brain-extraction-eval/set.ts";
import type {
  EvalFact,
  ExtractionEvalSet,
} from "./fixtures/brain-extraction-eval/set.ts";
import type { SentRequest } from "./model-provider.ts";
import { testBinding } from "./test-env.ts";

// The ordinary workerd project runs the reader comparison offline, on a
// few documents and one newer version, with fixed token counts; scripted
// answers prove only how it counts, never how a reader reads. Only
// vite.brain-eval-reader.config.ts runs the whole set: scripted, with
// usage estimated from each wire body and labelled answer, or live with
// a paid provider.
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

/** A fixed answer, for the ordinary offline tests alone. */
const answer = (text: string, inputTokens = 100) => ({
  text,
  inputTokens,
  outputTokens: 10,
});

/** Whether `request` reads or checks a text that holds `words`. */
const about = (request: SentRequest, words: string) =>
  JSON.stringify(request.body).includes(words);

/** Whether `request` reads or checks the newer version of the offline probe. */
const isUpdate = (request: SentRequest) =>
  about(request, "which now renews on 1 September 2027");

/** Whether `request` is a read by the candidate. */
const candidateReads = (request: SentRequest) =>
  isReadCall(request) && sentTo(request, comparison.candidate);

/** The comparison of `of` with the candidate reading the text that holds `words` as `facts`. */
const reading = async (
  words: string,
  facts: readonly EvalFact[],
  of: ExtractionEvalSet = offline
) =>
  await compareReaders({
    ...comparison,
    set: of,
    send: (request, labelled) =>
      candidateReads(request) && about(request, words)
        ? answer(JSON.stringify(proposalOf(facts)))
        : answer(labelled()),
  });

/** The comparison with the candidate reading the offline probe's newer version as `facts`. */
const readingUpdate = async (facts: readonly EvalFact[]) =>
  await reading("which now renews on 1 September 2027", facts);

/** The comparison with every request about the offline probe's newer version taking `updateTokens`. */
const pricingUpdate = async (updateTokens: number) =>
  await compareReaders({
    ...comparison,
    send: (request, labelled) =>
      answer(labelled(), isUpdate(request) ? updateTokens : 100),
  });

const correction = offline.documents.find(
  ({ id }) => id === "reader-correction-havenstad"
);
assert.isDefined(correction);
const [renewal] = correction.facts;
assert.isDefined(renewal);

const [change] = offline.probes;
assert.isDefined(change);
const [changedRenewal, ...unchanged] = change.second.facts;
assert.isDefined(changedRenewal);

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
      ...(run === undefined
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
        : {}),
      ...(live === undefined
        ? {}
        : {
            budgetUsd: run?.budgetUsd,
            send: async (request) => await live([request]),
          }),
    });
    if (run !== undefined) {
      const mode =
        live === undefined
          ? "SCRIPTED: labelled answers, every call's usage estimated from its wire body and answer (no cache discount, no hidden reasoning), list prices, no provider calls, no latency or time to index; no claim about any reader"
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
          valueDiffers: 0,
        },
        unmatched: { documents: 0, updates: 0 },
        versions: { notStanding: { count: 0 }, changeMissed: { count: 0 } },
      });
      expect(arm.facts.criticalRetained.count).toBe(
        arm.facts.criticalRetained.of
      );
      // A configured scripted run estimates every call; the offline one fixes them.
      expect(arm.phases.read.estimatedCalls).toBe(
        run === undefined ? 0 : arm.phases.read.calls
      );
    }
    expect(result.differences).toStrictEqual([]);
    if (run !== undefined) {
      return;
    }
    // Every read went to its arm's reader, every check to the baseline.
    const { phases } = result.baseline;
    const split = phases.read.attempts + phases.check.attempts;
    expect({
      sent,
      differenceUsd: result.differenceUsd,
    }).toStrictEqual({
      sent: sent.map((each, index) => ({
        ...each,
        model:
          index >= split && each.read ? comparison.candidate : comparison.model,
      })),
      differenceUsd: result.candidate.usd - result.baseline.usd,
    });
  });

  if (run !== undefined) {
    return;
  }

  it("names the fact the cheaper reader loses and keeps its wrong value as unmatched, to be judged", async () => {
    const { baseline, candidate, differences } = await compareReaders({
      ...comparison,
      send: (request, labelled) => {
        const text = labelled();
        if (!candidateReads(request) || !text.includes("Havenstad")) {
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
    expect(baseline).toMatchObject({
      facts: { valueDiffers: 0 },
      unmatched: { documents: 0 },
    });
    expect(candidate).toMatchObject({
      status: "complete",
      facts: {
        retained: {
          count: baseline.facts.retained.count - 1,
          of: baseline.facts.retained.of,
        },
        criticalRetained: {
          count: baseline.facts.criticalRetained.count - 1,
        },
        valueDiffers: 1,
      },
      unmatched: { documents: 1, updates: 0 },
    });
    expect(
      candidate.units.find(({ id }) => id === correction.id)?.unmatched
    ).toStrictEqual([
      {
        slot: "customer Havenstad Media renewal_date",
        value: "2027-02-01",
        statement: "Havenstad Media: renewal_date 2027-02-01.",
      },
    ]);
    expect(differences).toStrictEqual([
      {
        id: correction.id,
        lost: ["Havenstad Media renewal_date"],
        gained: [],
        unmatched: "0 → 1",
      },
    ]);
  });

  it("scores only what stands: of two dates read into one slot, the one the store ended earns nothing", async () => {
    const [, ...rest] = correction.facts;
    const february = { ...renewal, value: "2027-02-01" };
    const compared = [
      await reading("Correctie op mijn vorige mail", [
        renewal,
        february,
        ...rest,
      ]),
      await reading("Correctie op mijn vorige mail", [
        february,
        renewal,
        ...rest,
      ]),
    ];
    // The store keeps the later proposal of a one-value slot and ends the earlier.
    expect(
      compared.map(({ baseline, candidate }) => ({
        lost: baseline.facts.retained.count - candidate.facts.retained.count,
        criticalLost:
          baseline.facts.criticalRetained.count -
          candidate.facts.criticalRetained.count,
        unmatched: candidate.units.find(({ id }) => id === correction.id)
          ?.unmatched,
      }))
    ).toStrictEqual([
      {
        lost: 1,
        criticalLost: 1,
        unmatched: [
          {
            slot: "customer Havenstad Media renewal_date",
            value: "2027-02-01",
            statement: "Havenstad Media: renewal_date 2027-02-01.",
          },
        ],
      },
      { lost: 0, criticalLost: 0, unmatched: [] },
    ]);
    const [februaryStands, mayStands] = compared;
    expect(februaryStands?.candidate.usdPerRetained).toBeGreaterThan(
      mayStands?.candidate.usdPerRetained ?? Infinity
    );
  });

  it("flags an old allowance a newer version left standing: the lead it replaced", async () => {
    const retouren = {
      ...readerEvalSet,
      documents: readerEvalSet.documents.filter(
        ({ id }) => id === "nl-proces-retouren"
      ),
      probes: readerEvalSet.probes.filter(
        ({ id }) => id === "nl-change-retouren"
      ),
    };
    const [base] = retouren.documents;
    const [moved] = retouren.probes;
    assert.isDefined(base);
    assert.isDefined(moved);
    const oldRole = base.alsoTrue.find(({ attribute }) => attribute === "role");
    assert.isDefined(oldRole);
    // Noor Hendriks still read as lead, from words the newer version holds.
    const { baseline, candidate, differences } = await reading(
      "Daan Willems teamleider van Klantenservice",
      [
        ...moved.second.facts,
        {
          ...oldRole,
          quote: "teamleider van Klantenservice; Noor Hendriks",
        },
      ],
      retouren
    );
    expect({
      baseline: baseline.unmatched,
      candidate: candidate.unmatched,
      held: candidate.units.find(({ id }) => id === moved.id)?.held.length,
      unmatched: candidate.units.find(({ id }) => id === moved.id)?.unmatched,
      differences,
    }).toStrictEqual({
      baseline: { documents: 0, updates: 0 },
      candidate: { documents: 0, updates: 1 },
      held: moved.second.facts.length,
      unmatched: [
        {
          slot: "person Noor Hendriks role",
          value: "teamleider",
          statement: "Noor Hendriks: role teamleider.",
        },
      ],
      differences: [{ id: moved.id, lost: [], gained: [], unmatched: "0 → 1" }],
    });
  });

  it("flags a newer version's changed fact the cheaper reader misses or reads otherwise, though it holds every first label", async () => {
    // Without its new date, then with another one.
    const compared = [
      await readingUpdate(unchanged),
      await readingUpdate([
        { ...changedRenewal, value: "2027-10-01" },
        ...unchanged,
      ]),
    ];
    expect(
      compared.map(({ baseline, candidate, differences }) => ({
        retained: candidate.facts.retained,
        versions: candidate.versions,
        unmatched: candidate.unmatched,
        differences,
        baseline: baseline.versions.notStanding.count,
      }))
    ).toMatchObject(
      [0, 1].map((unmatched) => ({
        retained: compared[0]?.baseline.facts.retained,
        // March ended under both readers: only what should stand finds it.
        versions: {
          changeMissed: { count: 0, of: 1 },
          notStanding: { count: 1, of: change.second.facts.length },
        },
        unmatched: { documents: 0, updates: unmatched },
        differences: [
          {
            id: change.id,
            lost: ["Brightmoor Analytics renewal_date"],
            gained: [],
            unmatched: `0 → ${unmatched}`,
          },
        ],
        baseline: 0,
      }))
    );
  });

  it("prices retained facts by the first documents alone: a cheaper update leaves the ratio as it was", async () => {
    const dear = await pricingUpdate(100_000);
    const cheap = await pricingUpdate(100);
    for (const arm of ["baseline", "candidate"] as const) {
      expect(dear[arm].usd).toBeGreaterThan(cheap[arm].usd);
      expect(dear[arm]).toMatchObject({
        initialUsd: cheap[arm].initialUsd,
        usdPerRetained: cheap[arm].usdPerRetained,
      });
      expect(cheap[arm].initialUsd).toBeLessThan(cheap[arm].usd);
    }
  });

  it("sends a retried read back to the cheaper reader and counts the retry", async () => {
    let invalid = false;
    const result = await compareReaders({
      ...comparison,
      send: (request, labelled) => {
        if (!invalid && candidateReads(request)) {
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
