// Mail cannot opt a deployment in, escape its own batch, expose a secret,
// or suppress work with a malformed or late answer. The real Connect
// Worker reaches only the fake Google token and decision endpoints.
import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";
import { describe, beforeEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { workspace } from "../src/durable-objects.ts";
import {
  projectedDecisionSpend,
  decisionBatches,
  minimizeInboxEvidence,
  readDecision,
} from "../src/home-decision.ts";
import type { InboxEvidence } from "../src/home-decision.ts";
import { homeModelCall } from "../src/home-spend.ts";
import { models } from "../src/models.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import { allEvents } from "./audit-events.ts";
import { platformOpenAiKey } from "./connect-providers.ts";
import { carrying, plan, sentCount } from "./platform-providers.ts";
import { streamText } from "./provider-streams.ts";
import { testBinding } from "./test-env.ts";

const token = "test-vertex-bearer";
const item: InboxEvidence = {
  sourceKind: "gmail",
  addressedTo: "direct",
  relationship: "new",
  title: "Weekly digest",
  excerpt: "This week in engineering news",
  protected: false,
  incomplete: false,
  expired: false,
  restored: false,
};
const policy = {
  validated: true,
  version: 1,
  minRoutine: 0.98,
  maxAction: 0.01,
  maxUpdate: 0.02,
  maxConsequence: 0.01,
} as const;
const call = {
  trigger: { type: "person", userId: "recipient" },
  provenance: ["source-one"],
  items: [item],
  policy,
} as const;
const isConnect = (value: unknown): value is Env["CONNECT"] =>
  typeof value === "object" && value !== null && "modelFetch" in value;
const hosted = (): Env => {
  const binding = testBinding("DECISION_CONNECT");
  if (!isConnect(binding)) {
    throw new Error("Missing test Connect");
  }
  return {
    ...env,
    CONNECT: binding,
    RUNTIME_PROFILE: "cloudflare",
    DURABLE_OBJECT_JURISDICTION: "none",
    VERTEX_DECISION_PROJECT: "approved-project",
    VERTEX_DECISION_APPROVED: "true",
  };
};
const fund = async (source: string) => {
  await env.DB.prepare(
    "INSERT OR REPLACE INTO org_settings (kind,value,updated_at) VALUES ('ai_source',?,?)"
  )
    .bind(JSON.stringify({ source }), Date.now())
    .run();
};
describe("Home decision gateway", () => {
  beforeEach(async () => {
    await fund("grasp");
  });
  const yes = { type: "noul", noul: 0.98 };
  const no = { type: "noul", noul: 0.01 };
  const answers = { action: no, consequence: no, update: no, routine: yes };
  const usage = {
    total_input_tokens: 250,
    total_output_tokens: 0,
    total_tokens: 250,
  };
  const valid = { answers, usage };

  it("keeps all unapproved and inconsistent placements and customer keys on ordinary triage", async () => {
    const initial = await sentCount(token);
    const base = hosted();
    const missing = hosted();
    delete missing.DURABLE_OBJECT_JURISDICTION;
    delete missing.RUNTIME_PROFILE;
    const off = hosted();
    delete off.VERTEX_DECISION_APPROVED;
    const cases = [
      off,
      missing,
      { ...base, CONNECT: env.CONNECT },
      { ...base, VERTEX_DECISION_APPROVED: "false" },
      ...["eu", "us", ""].map((value) => ({
        ...base,
        DURABLE_OBJECT_JURISDICTION: value,
      })),
      ...["workerd", "other", ""].map((value) => ({
        ...base,
        RUNTIME_PROFILE: value,
      })),
      ...["different-project", "../other", ""].map((value) => ({
        ...base,
        VERTEX_DECISION_PROJECT: value,
      })),
    ];
    const results = await Promise.all(
      cases.map(async (deployment) => await models(deployment).decide(call))
    );
    await fund("own");
    results.push(await models(base).decide(call));
    expect(results).toStrictEqual(
      results.map(() => ({ filtered: [], microDollars: 0 }))
    );
    await expect(sentCount(token)).resolves.toBe(initial);
  });

  it("sends one minimized item through the signed regional route and meters the four answers", async () => {
    const initial = await sentCount(token);
    await plan(token, [{ status: 200, body: valid }]);
    const result = await models(hosted()).decide({
      ...call,
      items: [
        {
          ...item,
          excerpt: `${item.excerpt} recipient@example.com https://track.test/id\nOn Monday someone wrote:\nprivate history`,
        },
      ],
    });
    const allRequests = await carrying(token);
    const requests = allRequests.slice(initial);
    expect(result).toStrictEqual({ filtered: [0], microDollars: 25 });
    expect(requests).toMatchObject([
      {
        host: "aiplatform.us.rep.googleapis.com",
        method: "POST",
        path: "/v1beta1/projects/approved-project/locations/us/decisions",
        headers: { authorization: `Bearer ${token}` },
      },
    ]);
    const [request] = requests;
    expect(request?.headers["x-goog-api-key"]).toBeUndefined();
    expect(JSON.parse(request?.body ?? "{}")).toStrictEqual({
      model: "gemini-decision-2",
      input: [
        {
          type: "text",
          text: JSON.stringify({
            sourceKind: "gmail",
            addressedTo: "direct",
            relationship: "new",
            title: item.title,
            excerpt: item.excerpt,
          }),
        },
      ],
      questions: {
        action: {
          type: "noul",
          instructions: "Does the recipient owe a reply, decision or action?",
        },
        consequence: {
          type: "noul",
          instructions:
            "Could ignoring this interrupt service, lose an opportunity or cause material harm?",
        },
        update: {
          type: "noul",
          instructions: "Does this change, clarify or resolve earlier work?",
        },
        routine: {
          type: "noul",
          instructions:
            "Is this only a routine notice or unsolicited pitch with no outstanding obligation?",
        },
      },
    });
  });

  it("settles both stages, keeps the hold on denial and audits counts without mail", async () => {
    const deployment = hosted();
    const userId = crypto.randomUUID();
    const person: Identity = {
      userId,
      name: "Recipient",
      email: "recipient@example.test",
      role: "user",
      teams: [],
      staff: false,
      expiresAt: "2030-01-01T00:00:00Z",
    };
    const own = workspace(deployment, personalWorkspaceId(userId));
    const claim = crypto.randomUUID();
    await own.claimHomeBrief(userId, claim);
    const day = "2027-03-10";
    const reply = {
      sse: streamText("openai-responses", {
        text: '{"cards":[]}',
        inputTokens: 40,
        outputTokens: 4,
      }),
    };
    await plan(platformOpenAiKey, [reply, reply, reply]);
    await plan(token, [{ status: 200, body: valid }, { status: 429 }]);
    const triage = async (optional: boolean) =>
      await homeModelCall(
        deployment,
        person,
        { day, caller: "background" },
        {
          prompt: { system: "Triage", prompt: `All items for ${userId}` },
          purpose: "home.brief",
          schema: z.object({ cards: z.array(z.string()) }),
          provenance: ["source-one"],
          maxTokens: 100,
          timeoutMs: 10_000,
          ...(optional
            ? {
                decision: {
                  items: [item],
                  policy,
                  without: () => ({
                    system: "Triage",
                    prompt: `Kept ${userId}`,
                  }),
                },
              }
            : {}),
        }
      );
    await triage(false);
    const baseline = await own.homeSpendOn(userId, day);
    await triage(true);
    const settled = await own.homeSpendOn(userId, day);
    await triage(true);
    const failed = await own.homeSpendOn(userId, day);
    const hold = decisionBatches(call).reduce(
      (sum, batch) => sum + projectedDecisionSpend(batch),
      0
    );
    const requests = await carrying(userId);
    expect(requests.map((r) => r.body.includes("All items"))).toStrictEqual([
      true,
      false,
      true,
    ]);
    expect(settled).toBe(2 * baseline + 25);
    expect(failed).toBe(settled + baseline + hold);
    await vi.waitFor(async () => {
      const events = await allEvents();
      const decisions = events.filter(
        (event) =>
          event.actor.type === "person" &&
          event.actor.userId === userId &&
          event.model?.provider === "vertex-decisions"
      );
      expect(decisions).toHaveLength(2);
      expect(JSON.stringify(decisions)).not.toMatch(
        /Weekly digest|engineering news|recipient@example|test-vertex-bearer|probability/iu
      );
    });
    await own.releaseHomeBrief(userId, claim);
  });

  it("abstains locally on protected, obscured or sensitive evidence", () => {
    const items = [
      ...["restored", "protected", "incomplete", "expired"].map((key) => ({
        ...item,
        [key]: true,
      })),
      ...[
        "Your OTP is 123456",
        "Password: value",
        "Sign in at https://example.test",
        "Use 123 456",
        "Bearer abc",
        "https://example.test",
        "user@example.test",
      ].map((excerpt) => ({ ...item, excerpt })),
    ];
    expect(items.map(minimizeInboxEvidence)).toStrictEqual(
      items.map(() => "abstain")
    );
  });

  it.each([
    { answers: { ...answers, routine: undefined }, usage },
    { answers: { ...answers, extra: yes }, usage },
    { answers: { ...answers, action: { type: "noul", noul: -1 } }, usage },
    { answers: { ...answers, routine: { type: "noul", noul: 1.1 } }, usage },
    { answers, usage: { ...usage, total_tokens: 1 } },
    { answers, usage: { total_input_tokens: 0, total_output_tokens: 0 } },
    { answers },
    { ...valid, model: "other" },
    { ...valid, prompt_feedback: { block_reason: "SAFETY" } },
  ])(
    "keeps ordinary triage on unusable response %# without retry",
    async (body) => {
      const initial = await sentCount(token);
      await plan(token, [{ status: 200, body }]);
      const result = await models(hosted()).decide(call);
      expect(result.filtered).toStrictEqual([]);
      expect(result.microDollars).toBeGreaterThan(0);
      await expect(sentCount(token)).resolves.toBe(initial + 1);
    }
  );

  it("keeps batch references local, applies each veto independently and rejects swapped keys", async () => {
    const batchCall = {
      ...call,
      batchSize: 4,
      items: [item, { ...item, protected: true }, item, item, item],
    } as const;
    const [batch] = decisionBatches(batchCall);
    if (!batch) {
      throw new Error("Expected a batch");
    }
    const entries = Object.entries(batch.questions);
    const responses = Object.fromEntries(
      entries.map(([key]) => [key, key.endsWith("routine") ? yes : no])
    );
    const body = {
      answers: {
        ...responses,
        i02_action: yes,
        i03_consequence: yes,
        i04_update: yes,
      },
      usage,
    };
    await plan(token, [
      { status: 200, body },
      {
        status: 200,
        body: {
          ...body,
          answers: { ...responses, i01_action: undefined, i05_action: no },
        },
      },
    ]);
    const first = await models(hosted()).decide(batchCall);
    const second = await models(hosted()).decide(batchCall);
    expect(entries).toHaveLength(16);
    expect(
      entries.every(([key, q]) => q.instructions.includes(key.slice(0, 3)))
    ).toBeTruthy();
    expect(first.filtered).toStrictEqual([0]);
    expect(second.filtered).toStrictEqual([]);
    expect(() =>
      readDecision(batch, policy, {
        response: { modelId: "gemini-decision-2", body: { usage } },
        usage: { inputTokens: 250, outputTokens: 0, totalTokens: 250 },
        answers: Object.fromEntries(
          entries.map(([key]) => [
            key,
            { type: "boolean", probability: Number.NaN },
          ])
        ),
      })
    ).toThrow(/number/iu);
  });

  it("handles long whitespace lines without backtracking and reads named questions regardless of key order", () => {
    const padded = minimizeInboxEvidence({
      ...item,
      excerpt: `Weekly summary notice\n${" ".repeat(20_000)}X`,
    });
    expect(padded).not.toBe("abstain");

    const [batch] = decisionBatches({ ...call, items: [item] });
    if (!batch) {
      throw new Error("Expected a batch");
    }
    const reordered = {
      ...batch,
      questions: Object.fromEntries(
        Object.entries(batch.questions).toReversed()
      ),
    };
    const parsed = readDecision(reordered, policy, {
      response: { modelId: "gemini-decision-2", body: { usage } },
      usage: { inputTokens: 250, outputTokens: 0, totalTokens: 250 },
      answers: {
        routine: { type: "boolean", probability: 0.99 },
        action: { type: "boolean", probability: 0.01 },
        consequence: { type: "boolean", probability: 0.01 },
        update: { type: "boolean", probability: 0.01 },
      },
    });
    expect(parsed.filtered).toStrictEqual([0]);
  });

  it.each([429, 503, "timeout"])(
    "stops a refresh on %s and leaves the queue untouched",
    async (status) => {
      const initial = await sentCount(token);
      await plan(token, [
        { hang: true },
        typeof status === "number" ? { status } : { hang: true },
      ]);
      const result = await models(hosted()).decide({
        ...call,
        items: [item, item, item, item],
      });
      expect(result.filtered).toStrictEqual([]);
      await expect(sentCount(token)).resolves.toBe(initial + 2);
    }
  );
});
