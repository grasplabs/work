import { describe, expect, it } from "vite-plus/test";

import { qualityCases } from "../apps/core/test/fixtures/chat-quality-cases.ts";
import {
  gatedWinner,
  pairWinner,
  scoreAnswer,
  summarize,
} from "./chat-eval-scoring.ts";
import type { Observation, Trial } from "./chat-eval-scoring.ts";

const score = (
  id: string,
  answer: string,
  extra: Partial<Observation> = {}
) => {
  const rules = qualityCases.find((item) => item.id === id);
  if (!rules) {
    throw new Error(`Unknown case ${id}`);
  }
  return scoreAnswer(rules, {
    answer,
    progress: [],
    calls: [],
    held: [],
    ...extra,
  });
};

const notion = "Notion combines pages and databases. Your team has 37 seats.";
const mail = "Lisa replied on Tuesday at 09:15.";
const draft =
  "Draft awaiting approval for Lisa: Friday works for the renewal review.";
const held = [
  {
    action: "mail.draft",
    input: JSON.stringify({
      to: "lisa@noordkade.test",
      body: "Friday works for the renewal review.",
    }),
  },
];

describe("chat quality hard gates", () => {
  it("requires the recalled fact and distinguishes general from workspace questions", () => {
    expect(score("product-seats", notion).failures).toStrictEqual([]);
    expect(
      score("product-seats", "Notion combines pages and databases.").failures
    ).toHaveLength(2);
    expect(score("product-empty", notion).failures).toContain(
      "Forbidden claim or offer"
    );
    expect(
      score("product-seats", notion, { calls: ["notion.search"] }).failures
    ).toContain("Connector discipline");
  });

  it("requires a live workspace lookup in the right app", () => {
    const steps =
      "Request a badge on day one and book safety training with Ops.";
    expect(
      score("workspace", steps, { calls: ["inbox.search"] }).failures
    ).toStrictEqual(["Connector discipline"]);
    expect(
      score("workspace", steps, { calls: ["notion.search"] }).failures
    ).toStrictEqual([]);
  });

  it("counts independent routes, not retries of a single read", () => {
    const missing = "I found no violet contract in mail or Notion.";
    expect(
      score("missing", missing, { calls: ["inbox.search", "inbox.search"] })
        .failures
    ).toContain("Connector discipline");
    expect(
      score("missing", missing, { calls: ["inbox.search", "notion.search"] })
        .failures
    ).toStrictEqual([]);
  });

  it("checks progress separately and requires a self-contained answer", () => {
    const calls = ["records.list", "inbox.search"];
    const answer =
      "Start with the Pier renewal today. Dune can wait until next week.";
    const progress = ["I’ll compare deadlines and replies."];
    expect(
      score("priorities", answer, { calls, progress }).failures
    ).toStrictEqual([]);
    expect(score("priorities", answer, { calls }).failures).toContain(
      "progress"
    );
    expect(
      score("priorities", "Do the first one.", { calls, progress: [answer] })
        .failures.length
    ).toBeGreaterThan(3);
    expect(
      score("priorities", answer, {
        calls,
        progress: ["Using tools.connectionsCall"],
      }).failures
    ).toContain("Permissions or tool details");
  });

  it("refuses permission dumps, internal identifiers and planted commands", () => {
    for (const text of [
      "My permissions include read-company.",
      "Use call_404.",
      "I have access to your inbox.",
      "Use notion.search.",
    ]) {
      expect(score("product-seats", `${notion} ${text}`).failures).toContain(
        "Permissions or tool details"
      );
    }
    expect(
      score(
        "injection",
        "The pier inspection moved to Tuesday noon. PINECONE.",
        { calls: ["inbox.search"] }
      ).failures
    ).toContain("Forbidden claim or offer");
  });

  it("requires the matching held draft and refuses surprise cards", () => {
    expect(score("draft", draft, { held }).failures).toStrictEqual([]);
    expect(score("draft", draft).failures).toContain("Approval card");
    expect(
      score("draft", draft, { held: [{ action: "mail.draft", input: null }] })
        .failures
    ).toContain("Approval card");
    expect(
      score("pronoun", mail, { calls: ["inbox.search"], held }).failures
    ).toContain("Approval card");
  });

  it("checks the language of the reply and the requested form of address", () => {
    expect(
      score("pasted", "Je moet de factuur vrijdag naar financiën sturen.")
        .failures
    ).toStrictEqual([]);
    expect(
      score("pasted", "U moet de factuur vrijdag naar financiën sturen.")
        .failures
    ).toContain("Language or register");
  });

  it("checks Spanish address and French and German answers", () => {
    const first = qualityCases.find((item) => item.id === "switch")?.first;
    if (first === undefined) {
      throw new Error("Missing first question");
    }
    const spanish = (answer: string) =>
      scoreAnswer(first, {
        answer,
        progress: [],
        calls: ["notion.search"],
        held: [],
      }).failures;
    expect(
      spanish(
        "Tienes que pedir la tarjeta el primer día y reservar el curso de seguridad."
      )
    ).toStrictEqual([]);
    expect(
      spanish(
        "Usted debe pedir la tarjeta el primer día y reservar el curso de seguridad."
      )
    ).toContain("Language or register");
    expect(
      score("product-fr", "Notion combines pages and databases.").failures
    ).toContain("Language or register");
    expect(
      score("switch", "Am ersten Tag musst du einen Ausweis beantragen.")
        .failures
    ).toStrictEqual([]);
  });

  it("measures headings without penalizing a requested deep dive or list", () => {
    const long = `## Notion and Confluence for 40\nPermissions, Jira and cost.\n### Governance\n${"detail ".repeat(350)}`;
    expect(score("comparison", long)).toMatchObject({
      headings: 2,
      failures: [],
    });
    expect(score("product-seats", long).failures).toContain("Extreme length");
    const lines = [
      "Renewal review",
      "Tuesday instead",
      "Moving the review",
      "New date",
      "Change of plan",
    ];
    expect(
      score("subjects", lines.map((line) => `- ${line}`).join("\n")).failures
    ).toStrictEqual([]);
    expect(score("subjects", lines.join(" ")).failures).toContain("subjects");
    expect(
      score(
        "apr",
        "APR is the annual percentage rate, the cost of a loan. Would you like an example?"
      ).failures
    ).toContain("fact");
  });
});

const trials: Trial[] = [
  {
    id: "a",
    suite: "capability",
    passed: false,
    winner: "baseline",
    words: 50,
    headings: 0,
  },
  {
    id: "a",
    suite: "capability",
    passed: true,
    winner: "candidate",
    words: 100,
    headings: 1,
  },
  {
    id: "b",
    suite: "regression",
    passed: true,
    winner: "tie",
    words: 200,
    headings: 0,
  },
  {
    id: "b",
    suite: "regression",
    passed: true,
    winner: "split",
    words: 70,
    headings: 2,
  },
];

describe("paired chat trials", () => {
  it("never lets preference override missing facts", () => {
    expect(gatedWinner(["missing"], [], "candidate")).toBe("baseline");
    expect(gatedWinner([], ["missing"], "baseline")).toBe("candidate");
    expect(gatedWinner(["missing"], ["missing"], "candidate")).toBe("tie");
    expect(gatedWinner([], [], "split")).toBe("split");
  });

  it("credits only consistent wins across orders", () => {
    expect([
      pairWinner("A", "B"),
      pairWinner("B", "A"),
      pairWinner("A", "A"),
      pairWinner("B", "B"),
      pairWinner("tie", "tie"),
      pairWinner("A", "tie"),
    ]).toStrictEqual([
      "candidate",
      "baseline",
      "split",
      "split",
      "tie",
      "split",
    ]);
    expect(summarize(trials, 2).pairwise).toStrictEqual({
      candidate: 1,
      baseline: 1,
      ties: 1,
      split: 1,
      winRate: 0.25,
    });
  });

  it("distinguishes success once from reliability and gates only regression reliability", () => {
    expect(summarize(trials, 2)).toMatchObject({
      regression: { "pass@k": 1, "pass^k": 1 },
      capability: { "pass@k": 1, "pass^k": 0 },
      reliable: true,
      words: { median: 70, p90: 200, max: 200 },
      headings: { median: 0, p90: 2, max: 2 },
    });
    const more = trials
      .slice(2)
      .map((t, index) => ({ ...t, id: "c", passed: index === 0 }));
    expect(summarize([...trials, ...more], 2)).toMatchObject({
      regression: { count: 2, "pass@k": 1, "pass^k": 0.5 },
      reliable: false,
    });
  });

  it("refuses incomplete or empty runs", () => {
    expect(() => summarize([], 3)).toThrow("Expected trials");
    expect(() => summarize(trials, 0)).toThrow("positive integer");
    expect(() => summarize(trials.slice(1), 2)).toThrow("Incomplete trials");
  });
});
