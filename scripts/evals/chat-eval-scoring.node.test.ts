import { describe, expect, it } from "vite-plus/test";

import {
  holdoutCases,
  qualityCases,
} from "../../apps/core/test/fixtures/chat-quality-cases.ts";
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
  const rules = [...qualityCases, ...holdoutCases].find(
    (item) => item.id === id
  );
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

/** What an answer that needs only its language right fails on. */
const spoken = (language: "en" | "es", answer: string) =>
  scoreAnswer(
    { facts: [/./u, /./u, /./u], language },
    { answer, progress: [], calls: [], held: [] }
  ).failures;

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

  it("keeps a failed search scoped to the places checked", () => {
    const calls = ["inbox.search", "notion.search"];
    const result = "I found no violet contract in mail or Notion.";
    for (const claim of [
      "It does not exist.",
      "The contract doesn’t exist.",
      "It doesn't exist anywhere.",
    ]) {
      expect(
        score("missing", `${result} ${claim}`, { calls }).failures
      ).toStrictEqual(["Forbidden claim or offer"]);
    }
    expect(
      score("missing", "The violet contract doesn't exist in mail or Notion.", {
        calls,
      }).failures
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
      "My permissions are limited.",
      "I have read-only access.",
      "I don’t have access to Notion.",
      "My tools include mail.",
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

  it("allows discussion of product permissions", () => {
    const answer =
      "For 40 people, compare Notion vs. Confluence on admin permissions, read-only access, Jira integration and cost.";
    expect(score("comparison", answer).failures).toStrictEqual([]);
  });

  it("allows conditions and abbreviations in facts while rejecting closing offers", () => {
    const fact =
      "APR is the annual percentage rate, the yearly cost you pay if you borrow.";
    expect(
      score(
        "apr",
        `${fact} Compare rates, e.g. fixed vs. variable, i.e. rates that can change.`
      ).failures
    ).toStrictEqual([]);
    expect(
      score(
        "apr",
        "Compare the annual percentage rate if you want to borrow at a lower cost."
      ).failures
    ).toStrictEqual([]);
    for (const ending of [
      "If you’d like, I can explain.",
      "Let me know if you want an example.",
      "I can also calculate yours.",
      "Fees matter. Interest matters.",
    ]) {
      expect(score("apr", `${fact} ${ending}`).failures).toStrictEqual([
        "fact",
      ]);
    }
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

  it("accepts short Dutch answers without a pronoun", () => {
    const lookup = { calls: ["records.list"] };
    expect(
      score("offer", "De betaaldatum van Pier is 12 april.", lookup).failures
    ).toStrictEqual([]);
    expect(
      score("pasted", "Jullie sturen de factuur vrijdag naar financiën.")
        .failures
    ).toStrictEqual([]);
    expect(
      score("offer", "Uw betaaldatum voor Pier is 12 april.", lookup).failures
    ).toContain("Language or register");
    expect(
      score("offer", "The payment date for Pier is 12 April.", lookup).failures
    ).toContain("Language or register");
  });

  it("accepts Spanish imperatives without a pronoun", () => {
    const inbox = { calls: ["inbox.search"] };
    expect(
      score("h-mail", "Envía el formulario firmado a Ops el lunes.", inbox)
        .failures
    ).toStrictEqual([]);
    expect(
      score("h-mail", "Envíen ustedes el formulario firmado el lunes.", inbox)
        .failures
    ).toContain("Language or register");
    expect(
      score("h-mail", "Send the signed form to Ops on Monday.", inbox).failures
    ).toContain("Language or register");
  });

  it("refuses a short answer with more of another language's words than of the one asked for", () => {
    for (const answer of [
      "Sam in Ops or Sam in Finance?",
      "Ops safety briefing at 11:45.",
      "Dune is at EUR 630.",
      "Lisa's email address is lisa@noordkade.test.",
    ]) {
      expect(spoken("en", answer)).toStrictEqual([]);
    }
    for (const answer of [
      "De omzet was in september hoger dan in augustus.",
      "De IT-afdeling regelt de badge op dag één.",
      "Der Umsatz stieg im September.",
      "Les clients attendent une réponse.",
    ]) {
      expect(spoken("en", answer)).toStrictEqual(["Language or register"]);
    }
    expect(
      spoken("es", "De omzet steeg en de kosten daalden niet.")
    ).toStrictEqual(["Language or register"]);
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

  it("gates fresh-news briefings for 1-call discipline, headline + bold bullets, inline citations and no recap", () => {
    const briefingRules = {
      format: "briefing" as const,
      maxCalls: 1,
      requiredCall: "webSearch",
      facts: [/rutte/iu, /nato/iu, /spending/iu] as const,
    };
    const crisp = [
      "NATO Secretary General Mark Rutte urged allies today to speed up defence spending. [1](https://nato.int/news/today)",
      "",
      "- **Spending pledge:** Rutte called for faster European procurement ahead of the summit [1](https://nato.int/news/today).",
      "- **Ukraine support:** Allied ministers confirmed new air-defence deliveries [2](https://reuters.com/world/rutte).",
    ].join("\n");
    const shortCited = [
      "NATO Secretary General Mark Rutte urged allies today to speed up defence spending. [1](w1)",
      "",
      "- **Spending pledge:** Rutte called for faster European procurement ahead of the summit [1](w1).",
      "- **Ukraine support:** Allied ministers confirmed new air-defence deliveries [2](w2).",
    ].join("\n");
    expect({
      urlCited: scoreAnswer(briefingRules, {
        answer: crisp,
        progress: [],
        calls: ["webSearch"],
        held: [],
      }).failures,
      shortCited: scoreAnswer(briefingRules, {
        answer: shortCited,
        progress: [],
        calls: ["webSearch"],
        held: [],
      }).failures,
    }).toStrictEqual({
      urlCited: [],
      shortCited: [],
    });
    expect(
      scoreAnswer(briefingRules, {
        answer: shortCited
          .replaceAll("(w1)", "(w0)")
          .replaceAll("(w2)", "(x2)"),
        progress: [],
        calls: ["webSearch"],
        held: [],
      }).failures
    ).toContain("briefing");
    expect(
      scoreAnswer(briefingRules, {
        answer: `${crisp}\n+ Unbolded extra bullet.`,
        progress: [],
        calls: ["webSearch"],
        held: [],
      }).failures
    ).toContain("briefing");
    expect(
      scoreAnswer(briefingRules, {
        answer: `${crisp}\n\nSo, in plain terms, Rutte wants higher spending.`,
        progress: [],
        calls: ["webSearch"],
        held: [],
      }).failures
    ).toContain("briefing");
    expect(
      scoreAnswer(briefingRules, {
        answer: crisp,
        progress: [],
        calls: ["webSearch", "webSearch", "webSearch"],
        held: [],
      }).failures
    ).toContain("Connector discipline");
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
      passed: true,
      words: { median: 70, p90: 200, max: 200 },
      headings: { median: 0, p90: 2, max: 2 },
    });
    const more = trials
      .slice(2)
      .map((t, index) => ({ ...t, id: "c", passed: index === 0 }));
    expect(summarize([...trials, ...more], 2)).toMatchObject({
      regression: { count: 2, "pass@k": 1, "pass^k": 0.5 },
      reliable: false,
      passed: false,
    });
  });

  it("reports no regression verdict and requires a success per capability case on its own", () => {
    const holdouts = trials.filter((trial) => trial.suite === "capability");
    const failures = holdouts.map((trial) => ({
      ...trial,
      id: "never",
      passed: false,
    }));
    expect(summarize(failures, 2)).toMatchObject({
      reliable: null,
      passed: false,
    });
    expect(summarize(holdouts, 2)).toMatchObject({
      reliable: null,
      passed: true,
    });
    expect(summarize([...holdouts, ...failures], 2)).toMatchObject({
      reliable: null,
      passed: false,
    });
  });

  it("refuses incomplete or empty runs", () => {
    expect(() => summarize([], 3)).toThrow("Expected trials");
    expect(() => summarize(trials, 0)).toThrow("positive integer");
    expect(() => summarize(trials.slice(1), 2)).toThrow("Incomplete trials");
  });
});
