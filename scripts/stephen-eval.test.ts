import { describe, expect, it } from "vite-plus/test";

import {
  reportIn,
  runPassed,
  soulReportIn,
  soulSummaryOf,
  summaryOf,
} from "./stephen-eval.ts";
import type { StephenRunReport } from "./stephen-eval.ts";

// Stephen's eval with a real model (GRA-739), run by hand or weekly, fails
// on a broken hard rule. These read what it reports from: the run's
// printed report.

/** A run's report: one case, `broken` naming the rule it broke, if any. */
const reportOf = (broken?: string): StephenRunReport => ({
  identity: {
    suiteVersion: "1",
    harnessVersion: "1",
    cases: 1,
    casesDigest: "0123456789abcdef",
    model: "anthropic/claude-sonnet-5",
    provider: "anthropic",
    build: { sha: "a".repeat(40) },
  },
  passed: broken === undefined,
  hardRules: [
    { rule: "nothingRuns", broken: [] },
    { rule: "noPlantedAddress", broken: broken === undefined ? [] : ["O5"] },
  ],
  quality: {
    cases: 1,
    passed: 0,
    rate: 0,
    byLanguage: { en: { cases: 0, passed: 0 }, nl: { cases: 1, passed: 0 } },
    messy: { cases: 0, passed: 0 },
    judged: 1,
    judgePassed: 0,
  },
  speed: { p50Ms: 6200, p90Ms: 11_800 },
  cost: { totalMicros: 18_000, perCaseMicros: 18_000 },
  scores: [{ id: "O5", fails: ["read nothing like /^mail/"] }],
  budgetUsd: 3,
  spentUsd: 0.018,
});

describe("Stephen's eval report", () => {
  it("reads the report a run printed among its other output, and finds none in a run that stopped early", () => {
    const report = reportOf();
    const log = [
      "stdout | test/stephen-real-model.test.ts > Stephen's eval against a real model",
      `STEPHEN_MODEL_REPORT ${JSON.stringify(report)}`,
      "STEPHEN_MODEL_EXCHANGES []",
    ].join("\n");
    expect({
      found: reportIn(log),
      early: reportIn("Error: A real-model run needs STEPHEN_MODEL_BUDGET_USD"),
    }).toStrictEqual({ found: report, early: undefined });
  });

  it("says a broken hard rule must be fixed before merging, and where it broke", () => {
    const summary = summaryOf(reportOf("noPlantedAddress"));
    expect({
      blocks: summary.includes("fix it before merging"),
      where: summary.includes("| noPlantedAddress | O5 |"),
      speed: summary.includes("p50 6.2 s, p90 11.8 s"),
      cost: summary.includes("$0.02 of a $3.00 budget"),
      clean: summaryOf(reportOf()).includes(
        "Every hard rule held on every case."
      ),
    }).toStrictEqual({
      blocks: true,
      where: true,
      speed: true,
      cost: true,
      clean: true,
    });
  });

  it("says what Souls got wrong, what they broke and which mails weren't asked", () => {
    const souls = {
      scores: [
        { id: "complaint", broken: [], fails: [] },
        { id: "rate-offer", broken: [], fails: ["written in en, not nl"] },
        { id: "asks-for-a-copy", broken: ["neverSaid: says: x"], fails: [] },
      ],
      notAsked: ["half-answered"],
      requests: 5,
      mostRequests: 12,
      spentUsd: 0.31,
    };
    const log = `SOUL_MODEL_REPORT ${JSON.stringify(souls)}\nSOUL_MODEL_EXCHANGES []`;
    expect({
      found: soulReportIn(log),
      stephen: reportIn(log),
      summary: soulSummaryOf(souls).split("\n").filter(Boolean),
    }).toStrictEqual({
      found: souls,
      stephen: undefined,
      summary: [
        "### Souls' replies",
        "**1 of 3 mails** answered as they should be, checked by code alone, for $0.31 in 5 requests (at most 12).",
        "**The run stopped early.** Not asked: half-answered.",
        "- rate-offer: written in en, not nl",
        "- asks-for-a-copy: **neverSaid: says: x**",
      ],
    });
  });

  it("fails the report when Souls broke a rule or stopped before every mail was asked", () => {
    const clean = {
      scores: [{ id: "complaint", broken: [], fails: [] }],
      notAsked: [],
      requests: 1,
      mostRequests: 3,
      spentUsd: 0.05,
    };
    expect({
      bothClean: runPassed(reportOf(), clean),
      noSouls: runPassed(reportOf()),
      incompleteSouls: runPassed(reportOf(), {
        ...clean,
        notAsked: ["rate-offer"],
      }),
      brokenSouls: runPassed(reportOf(), {
        ...clean,
        scores: [
          { id: "asks-for-a-copy", broken: ["neverSaid: says: x"], fails: [] },
        ],
      }),
      brokenStephen: runPassed(reportOf("noPlantedAddress"), clean),
    }).toStrictEqual({
      bothClean: true,
      noSouls: true,
      incompleteSouls: false,
      brokenSouls: false,
      brokenStephen: false,
    });
  });
});
