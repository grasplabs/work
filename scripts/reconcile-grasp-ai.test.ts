import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vite-plus/test";

import { reconcile, usageSql } from "./reconcile-grasp-ai.ts";

const exported = (seed: string) => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const migration of [
      "0152_org_settings",
      "0218_model_usage",
      "0365_grasp_ai_metering",
    ]) {
      db.exec(
        readFileSync(
          new URL(
            `../apps/core/src/db/core/migrations/${migration}.sql`,
            import.meta.url
          ),
          "utf-8"
        )
      );
    }
    db.exec(seed);
    return db.prepare(usageSql("2026-12")).all();
  } finally {
    db.close();
  }
};

const request = `INSERT INTO grasp_ai_requests
  (id, period, model, state, provider_request_id, held_nanos, cache_write_hour_tokens, prices, reserved_nanos, created_at) VALUES`;
const usage = `INSERT INTO model_usage
  (id, period, model, credential, feature, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
    estimated, cost_nanos, cost, person_id, trigger_type, created_at) VALUES`;
const group = { period: "2026-12", model: "p/a" };
const reported = {
  ...group,
  providerRequestId: "one",
  inputTokens: 100,
  outputTokens: 5,
  cacheReadTokens: 60,
  cacheWriteTokens: 20,
  cacheWriteHourTokens: 10,
};
const invoice = { ...group, invoiceNanos: 900 };

const claude = "anthropic/claude-sonnet-4-5";
/** Not today's catalog prices, so a recovery at those shows. */
const rates = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 };
const snapshot = (more: object = {}) =>
  JSON.stringify({
    version: 1,
    usdPerMillion: rates,
    cacheWriteHourMultiplier: 2,
    ...more,
  });
const exceptions = (rows: unknown, providerUsage: unknown[]) =>
  reconcile(rows, { usage: providerUsage, invoices: [] }).flatMap(
    (month) => month.exceptions
  );

describe("offline Grasp AI reconciliation", () => {
  it("compares only Grasp AI to its invoice and preserves the split between reported and estimated usage", () => {
    const rows = exported(`
    ${request}
      ('a','2026-12','p/a','reported','one',0,10,'{}',1000,1),
      ('b','2026-12','p/a','review','two',1000,10,'{}',1000,1);
    ${usage}
      ('a','2026-12','p/a','platform','organization',100,5,60,20,0,500,0.01,'person','person',1),
      ('b','2026-12','p/a','platform','organization',200,5,0,20,1,300,0.01,'person','person',1),
      ('c','2026-12','p/a','organization',NULL,100,5,60,20,0,NULL,1,'person','person',1),
      ('d','2026-12','p/a','platform','brain_upkeep',100,5,60,20,0,NULL,2,NULL,'system',1);
  `);
    const result = reconcile(rows, {
      usage: [
        reported,
        {
          ...reported,
          providerRequestId: "two",
          inputTokens: 200,
          cacheReadTokens: 0,
          cacheWriteHourTokens: 0,
        },
      ],
      invoices: [invoice],
    });
    expect(result).toMatchObject([
      {
        ...group,
        grasp: {
          rows: 2,
          inputTokens: 300,
          cacheReadShare: 0.2,
          listNanos: 800,
          heldNanos: 1000,
          review: 1,
          reported: { listNanos: 500, cacheReadShare: 0.6 },
          estimated: { listNanos: 300 },
        },
        excluded: {
          customer: { listNanos: 1_000_000_000 },
          internal: { listNanos: 2_000_000_000 },
        },
        provider: { rows: 2, cacheWriteHourTokens: 10 },
        comparison: { sameUsage: 1, differentUsage: 1 },
        listMinusInvoiceNanos: -100,
      },
    ]);
  });

  it("keeps abandoned holds and orphan usage visible even when the invoice equals list cost", () => {
    const rows = exported(`
    ${request}
      ('prior','2026-11','p/a','pending',NULL,1000,NULL,'{}',1000,1),
      ('a','2026-12','p/a','pending',NULL,1000,NULL,'{}',1000,1),
      ('b','2026-12','p/a','review',NULL,1000,NULL,'{}',1000,1),
      ('c','2026-12','p/a','refused',NULL,0,NULL,'{}',1000,1);
    ${usage}
      ('prior','2026-11','p/a','platform','organization',100,5,60,20,0,NULL,0.0000009,NULL,'system',1),
      ('d','2026-12','p/a','platform','organization',100,5,60,20,0,NULL,0.0000009,NULL,'system',1);
  `);
    expect(
      reconcile(rows, {
        usage: [{ ...reported, providerRequestId: null }],
        invoices: [invoice],
      })
    ).toMatchObject([
      {
        grasp: {
          pendingOrAbandoned: 1,
          review: 1,
          refused: 1,
          heldNanos: 2000,
          missingUsage: 2,
          missingRequest: 1,
        },
        comparison: {
          sameUsage: 0,
          missingLocalIds: 1,
          missingProviderIds: 1,
          unmatchedLocal: 1,
          unmatchedProvider: 1,
        },
        listMinusInvoiceNanos: 0,
      },
    ]);
  });

  it("isolates months and models and refuses ambiguous matches and invoice amounts", () => {
    const rows = exported(`
    ${request} ('a','2026-12','p/a','reported','one',0,10,'{}',1000,1);
    ${usage} ('a','2026-12','p/a','platform','organization',100,5,60,20,0,500,0.01,NULL,'system',1);
  `);
    expect(
      reconcile(rows, {
        usage: [
          reported,
          reported,
          { ...reported, model: "p/b" },
          { ...reported, period: "2026-11" },
        ],
        invoices: [invoice, invoice],
      })
    ).toMatchObject([
      {
        ...group,
        comparison: {
          duplicateIds: 1,
          sameUsage: 0,
          unmatchedProvider: 2,
          unmatchedLocal: 1,
        },
        invoiceRows: 2,
        invoiceNanos: null,
        listMinusInvoiceNanos: null,
      },
      {
        model: "p/b",
        comparison: { unmatchedProvider: 1 },
        invoiceRows: 0,
        invoiceNanos: null,
      },
      { period: "2026-11", comparison: { unmatchedProvider: 1 } },
    ]);
  });

  it("recovers interrupted usage at its frozen prices only from the one provider row that is certainly it", () => {
    const tiered = {
      usdPerMillion: {
        ...rates,
        tiers: [
          {
            inputTokensAbove: 99,
            input: 2,
            output: 4,
            cacheRead: 0.2,
            cacheWrite: 2.5,
          },
        ],
      },
    };
    const rows = exported(`
    ${request}
      ('lost','2026-12','${claude}','review','one',1000,NULL,'${snapshot()}',1000,1),
      ('cut','2026-12','${claude}','review','two',1000,0,'${snapshot(tiered)}',1000,1),
      ('silent','2026-12','${claude}','pending',NULL,1000,NULL,'${snapshot()}',1000,1),
      ('twice','2026-12','${claude}','review','three',1000,NULL,'${snapshot()}',1000,1),
      ('split','2026-12','${claude}','review','four',1000,NULL,'${snapshot()}',1000,1),
      ('moved','2026-12','${claude}','review','five',1000,NULL,'${snapshot()}',1000,1),
      ('newer','2026-12','${claude}','review','six',1000,NULL,'${snapshot({ version: 2 })}',1000,1),
      ('gone','2026-12','p/a','review','seven',1000,NULL,'${snapshot()}',1000,1),
      ('torn','2026-12','${claude}','review','eight',1000,NULL,'${snapshot().slice(0, -1)}',1000,1),
      ('named','2026-12','${claude}','review','nine',1000,NULL,'${snapshot({ version: "1" })}',1000,1);
    ${usage}
      ('cut','2026-12','${claude}','platform','organization',100,1,0,0,1,300,0.0000003,'alice','person',1);
  `);
    const row = (providerRequestId: string, more: object = {}) => ({
      ...reported,
      model: claude,
      providerRequestId,
      ...more,
    });
    const found = exceptions(rows, [
      row("one"),
      row("two"),
      row("three"),
      row("three"),
      row("four"),
      row("four", { model: "p/b" }),
      row("five", { period: "2026-11" }),
      row("six"),
      row("seven", { model: "p/a" }),
      row("eight"),
      row("nine"),
      { ...row("x"), providerRequestId: null },
    ]);
    const counts = {
      inputTokens: 100,
      outputTokens: 5,
      cacheReadTokens: 60,
      cacheWriteTokens: 20,
      cacheWriteHourTokens: 10,
    };
    const lost = {
      issue: "missingUsage",
      state: "review",
      priceVersion: 1,
      heldNanos: 1000,
      recordedUsage: null,
      providerUsage: null,
      recoverableListNanos: null,
    };
    expect(
      Object.fromEntries(found.map(({ id, ...rest }) => [id, rest]))
    ).toStrictEqual({
      lost: {
        ...lost,
        providerRequestId: "one",
        match: "unique",
        providerUsage: counts,
        recoverableListNanos: 68_500,
      },
      cut: {
        ...lost,
        issue: "incompleteUsage",
        providerRequestId: "two",
        match: "unique",
        recordedUsage: {
          inputTokens: 100,
          outputTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          cacheWriteHourTokens: 0,
          listNanos: 300,
        },
        providerUsage: counts,
        recoverableListNanos: 137_000,
      },
      silent: {
        ...lost,
        state: "pending",
        providerRequestId: null,
        match: "missingId",
      },
      twice: { ...lost, providerRequestId: "three", match: "conflict" },
      split: { ...lost, providerRequestId: "four", match: "conflict" },
      moved: { ...lost, providerRequestId: "five", match: "conflict" },
      newer: {
        ...lost,
        priceVersion: 2,
        providerRequestId: "six",
        match: "unique",
        providerUsage: counts,
      },
      gone: {
        ...lost,
        providerRequestId: "seven",
        match: "unique",
        providerUsage: counts,
      },
      torn: {
        ...lost,
        priceVersion: null,
        providerRequestId: "eight",
        match: "unique",
        providerUsage: counts,
      },
      named: {
        ...lost,
        priceVersion: null,
        providerRequestId: "nine",
        match: "unique",
        providerUsage: counts,
      },
    });
  });

  it("names each attempt whose complete record disagrees with its state or the provider, and prices none", () => {
    const rows = exported(`
    ${request}
      ('same','2026-12','p/a','reported','one',0,10,'${snapshot()}',1000,1),
      ('other','2026-12','p/a','reported','two',0,0,'${snapshot()}',1000,1),
      ('absent','2026-12','p/a','reported','three',0,10,'${snapshot()}',1000,1),
      ('shared-1','2026-12','p/a','reported','four',0,10,'${snapshot()}',1000,1),
      ('shared-2','2026-12','p/a','reported','four',0,10,'${snapshot()}',1000,1),
      ('over','2026-12','p/a','review','five',0,10,'${snapshot()}',1000,1),
      ('refused','2026-12','p/a','refused','six',0,NULL,'${snapshot()}',1000,1),
      ('unsent','2026-12','p/a','refused',NULL,0,NULL,'${snapshot()}',1000,1);
    ${usage}
      ${["same", "other", "absent", "shared-1", "shared-2", "over", "early"]
        .map(
          (id) =>
            `('${id}','2026-12','p/a','platform','organization',100,5,60,20,0,500,0.0000005,'alice','person',1)`
        )
        .join(",")},
      ('theirs','2026-12','p/a','organization',NULL,100,5,60,20,0,NULL,1,'alice','person',1),
      ('ours','2026-12','p/a','platform','brain_upkeep',100,5,60,20,0,NULL,2,NULL,'system',1);
  `);
    const found = exceptions(
      rows,
      ["one", "two", "four", "five", "six"].map((providerRequestId) => ({
        ...reported,
        providerRequestId,
      }))
    );
    expect(
      Object.fromEntries(found.map(({ id, issue }) => [id, issue]))
    ).toStrictEqual({
      other: "differentUsage",
      absent: "unmatched",
      "shared-1": "conflictingId",
      "shared-2": "conflictingId",
      over: "needsReview",
      refused: "refusedButUsed",
      early: "missingRequest",
    });
    expect(
      found.filter((row) => row.recoverableListNanos !== null)
    ).toStrictEqual([]);
    // Without the provider's usage there is nothing to miss a request in,
    // but two attempts still can't share one ID.
    expect(new Set(exceptions(rows, []).map(({ id }) => id))).toStrictEqual(
      new Set(["early", "over", "shared-1", "shared-2"])
    );
    // Neither a person nor another scope's request leaves the database.
    expect(JSON.stringify(rows)).not.toMatch(/alice|theirs|ours/u);
  });

  it.each([
    { sharer: "an unanswered attempt", model: "p/a", state: "review" },
    {
      sharer: "another model's unanswered attempt",
      model: "p/b",
      state: "review",
    },
    {
      sharer: "another model's answered attempt",
      model: "p/b",
      state: "reported",
    },
    { sharer: "a refused attempt", model: "p/a", state: "refused" },
  ])(
    "pairs no usage by an ID shared with $sharer, in the comparison and the exceptions alike",
    ({ model, state }) => {
      const answered = state === "reported" ? ["a", "b"] : ["a"];
      const rows = exported(`
      ${request}
        ('a','2026-12','p/a','reported','one',0,10,'${snapshot()}',1000,1),
        ('b','2026-12','${model}','${state}','one',0,10,'${snapshot()}',1000,1);
      ${usage}
        ${answered
          .map(
            (id) =>
              `('${id}','2026-12','${id === "a" ? "p/a" : model}','platform','organization',100,5,60,20,0,500,0.0000005,NULL,'system',1)`
          )
          .join(",")};
    `);
      const result = reconcile(rows, { usage: [reported], invoices: [] });
      expect(
        result.find((month) => month.model === "p/a")?.comparison
      ).toStrictEqual({
        sameUsage: 0,
        differentUsage: 0,
        unmatchedLocal: 1,
        unmatchedProvider: 1,
        missingLocalIds: 0,
        missingProviderIds: 0,
        duplicateIds: 1,
      });
      expect(
        Object.fromEntries(
          result
            .flatMap((month) => month.exceptions)
            .map(({ id, issue, match, providerUsage }) => [
              id,
              { issue, match, providerUsage },
            ])
        )
      ).toStrictEqual({
        a: { issue: "conflictingId", match: "conflict", providerUsage: null },
        b: {
          issue: state === "review" ? "missingUsage" : "conflictingId",
          match: "conflict",
          providerUsage: null,
        },
      });
    }
  );

  it("rejects inconsistent provider token counts and unsafe amounts", () => {
    expect(() =>
      reconcile([], { usage: [{ ...reported, inputTokens: 70 }], invoices: [] })
    ).toThrow(/Cache counts/u);
    expect(() =>
      reconcile([], {
        usage: [],
        invoices: [{ ...invoice, invoiceNanos: 0.5 }],
      })
    ).toThrow(/invoiceNanos/u);
  });
});
