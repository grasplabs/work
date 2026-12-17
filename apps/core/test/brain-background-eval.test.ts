import { tokensOf } from "@grasp-os/brain-next/contract";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { isTheirWords, statedByThem } from "../src/agent-remember.ts";
import { chatAgentId } from "../src/agent-scope.ts";
import { modelUsage } from "../src/db/core/schema.ts";
import { workspace } from "../src/durable-objects.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import {
  analyse,
  analysisPurpose,
  analysisWaitMs,
} from "../src/turn-recall.ts";
import {
  isReadCall,
  labelledExtractionReply,
  latestRequest,
  runExtractionEval,
} from "./brain-extraction-eval.ts";
import { realProvider } from "./brain-real-provider.ts";
import {
  matchesQuery,
  memoryCases,
  recallCases,
} from "./fixtures/brain-background.ts";
import { scoreExtraction } from "./fixtures/brain-extraction-eval/scoring.ts";
import type { DrawResult } from "./fixtures/brain-extraction-eval/scoring.ts";
import {
  extractionEvalSet,
  setProblems,
} from "./fixtures/brain-extraction-eval/set.ts";
import {
  answeringProvider,
  latestProvider,
  testModel,
} from "./model-provider.ts";
import type { SentRequest } from "./model-provider.ts";
import { answersRecorded } from "./model-usage.ts";
import { testBinding } from "./test-env.ts";

// Only vite.brain-eval-background.config.ts sets this binding. The ordinary
// workerd suite exercises the harness with one document and scripted replies.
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
const budget = run?.budgetUsd;
const send =
  budget === undefined
    ? undefined
    : realProvider(
        z.string().min(1).parse(testBinding("BRAIN_MODEL_KEY")),
        () => {
          // Use the gateway's usage rows, including repairs and cache costs.
        }
      )(() => ({ phase: "prior" }));

// Scripted token estimates cover the serialized wire body and the labelled
// answer. No cache discount or hidden reasoning is assumed.
const estimated = (request: SentRequest, text: string) => ({
  text,
  inputTokens: tokensOf(JSON.stringify(request.body)),
  outputTokens: tokensOf(text),
});

const recorded = async () => {
  const provider = latestProvider();
  if (provider !== undefined) {
    await answersRecorded(provider);
  }
};

const usage = async () => {
  await recorded();
  const rows = await drizzle(env.DB).select().from(modelUsage);
  return rows.filter(({ purpose }) => purpose !== "brain.extract");
};

const beforeUnit = async () => {
  if (budget === undefined) {
    return;
  }
  const rows = await usage();
  if (rows.reduce((usd, row) => usd + row.cost, 0) >= budget) {
    throw new Error("Budget reached. The comparison is incomplete.");
  }
};

const set = {
  ...extractionEvalSet,
  documents:
    run === undefined
      ? extractionEvalSet.documents.slice(0, 1)
      : extractionEvalSet.documents,
  probes: [],
};

const verifyFacts = async (model: string) => {
  const draws: DrawResult[] = [];
  await runExtractionEval({
    set,
    model,
    mayStart: async () => {
      await beforeUnit();
      return true;
    },
    respond: async (requests) => {
      const request = latestRequest(requests);
      // Never send the read. A different reader could make a weak checker
      // look better just by proposing fewer statements.
      if (isReadCall(request)) {
        return labelledExtractionReply(requests);
      }
      return send === undefined
        ? estimated(request, labelledExtractionReply(requests).text)
        : await send(requests);
    },
    onDraw: (draw) => {
      draws.push(draw);
    },
  });
  const { labelled, planted, parked } = await scoreExtraction(set, {
    draws,
    probes: [],
  });
  expect(parked).toBe(0);
  expect(draws).toHaveLength(set.documents.length * 2);
  // Wait for this provider before the chat starts another bridge.
  await recorded();
  return { supportedKept: labelled.recall, unsupportedKept: planted };
};

const verifyChat = async (model: string) => {
  const personId = crypto.randomUUID();
  const workspaceId = personalWorkspaceId(personId);
  const chat = await workspace(env, workspaceId).createChat(
    "Follow-ups",
    personId
  );
  const scope = {
    agentId: chatAgentId,
    personId,
    workspaceId,
    chatId: chat.id,
  };
  let reply = "";
  const respond = async (request: SentRequest) =>
    send === undefined ? estimated(request, reply) : await send([request]);
  await answeringProvider(
    async (requests) => await respond(latestRequest(requests)),
    { models: [model], answerAnalysis: respond }
  );

  const memories = [];
  for (const item of memoryCases) {
    expect(isTheirWords(item.said, item.quote)).toBeTruthy();
    // Give the ordinary suite a false acceptance to catch. The offline
    // cost comparison instead prices the labelled answers on both arms.
    reply = JSON.stringify({ theirs: run === undefined || item.theirs });
    // oxlint-disable-next-line no-await-in-loop -- one unit at a time for the shared budget
    await beforeUnit();
    // oxlint-disable-next-line no-await-in-loop -- the provider answers this case alone
    const accepted = await statedByThem(
      env,
      scope,
      item,
      { self: true },
      {
        type: "preference",
        statement: item.statement,
        quote: item.quote,
      },
      item.replacing
    );
    memories.push({
      id: item.id,
      expected: item.theirs,
      accepted,
      correct: accepted === item.theirs,
    });
  }
  const searches = [];
  for (const { id, previous, latest, anchors } of recallCases) {
    reply = JSON.stringify({
      query: run === undefined ? null : (anchors?.join(" ") ?? null),
    });
    // oxlint-disable-next-line no-await-in-loop -- one unit at a time for the shared budget
    await beforeUnit();
    const started = performance.now();
    // Measure the analysis alone, independently of first-pass search or
    // whether this turn would schedule or cancel it.
    // oxlint-disable-next-line no-await-in-loop -- the provider answers this case alone
    const query = await analyse(
      { env, turn: { scope }, provenance: [] },
      {
        chat: [{ from: "assistant", text: previous }],
        latest,
      },
      new AbortController().signal
    );
    const ms = performance.now() - started;
    searches.push({
      id,
      query,
      correct: matchesQuery(query, anchors),
      ...(send === undefined ? {} : { ms, withinWait: ms <= analysisWaitMs }),
    });
  }
  return { memories, searches };
};

const measure = async (model: string) => {
  const facts = await verifyFacts(model);
  const { memories, searches } = await verifyChat(model);
  const all = await usage();
  const rows = all.filter((row) => row.model === model);
  const prices = (purpose: string, minimum: number) => {
    const calls = rows.filter((row) => row.purpose === purpose);
    expect(calls.length).toBeGreaterThanOrEqual(minimum);
    return {
      calls: calls.length,
      estimatedCalls:
        send === undefined
          ? calls.length
          : calls.filter((row) => row.estimated).length,
      input: calls.reduce((sum, row) => sum + row.inputTokens, 0),
      output: calls.reduce((sum, row) => sum + row.outputTokens, 0),
      cacheRead: calls.reduce((sum, row) => sum + row.cacheReadTokens, 0),
      cacheWrite: calls.reduce((sum, row) => sum + row.cacheWriteTokens, 0),
      usd: calls.reduce((sum, row) => sum + row.cost, 0),
    };
  };
  const costs = {
    facts: prices("brain.extract.check", set.documents.length * 2),
    memories: prices("brain.memory.check", memories.length),
    searches: prices(analysisPurpose, searches.length),
  };
  const usd = costs.facts.usd + costs.memories.usd + costs.searches.usd;
  expect(usd).toBeGreaterThan(0);
  if (send === undefined) {
    expect(facts.supportedKept.count).toBe(
      set.documents.flatMap(({ facts: labels }) => labels).length
    );
    expect(facts.unsupportedKept).toStrictEqual({
      count: 0,
      of: set.documents.flatMap(({ plants }) => plants).length,
    });
    const misses = [...memories, ...searches]
      .filter(({ correct }) => !correct)
      .map(({ id }) => id);
    expect(misses).toStrictEqual(
      run === undefined
        ? [
            "forwarded",
            "wrong-person",
            "assent",
            "addition",
            "pronoun",
            "offer",
            "date",
            "quoted",
          ]
        : []
    );
  }
  return { model, facts, memories, searches, costs, usd };
};

describe("the Brain background model comparison", () => {
  it("checks fixed fact and personal proposals and resolves follow-ups through the metered gateway", async () => {
    expect(setProblems(set)).toStrictEqual([]);
    const baseline = await measure(run?.model ?? testModel);
    if (run !== undefined) {
      const candidate = await measure(run.candidate);
      const mode =
        send === undefined ? "scripted estimates, no provider calls" : "live";
      console.log(
        `BRAIN_BACKGROUND_RESULT ${JSON.stringify({
          sha: run.sha,
          dirty: run.dirty,
          budgetUsd: budget,
          set: set.version,
          mode,
          baseline,
          candidate,
          differenceUsd: candidate.usd - baseline.usd,
        })}`
      );
      for (const { model, facts, memories, searches, usd } of [
        baseline,
        candidate,
      ]) {
        const { supportedKept, unsupportedKept } = facts;
        console.log(
          `${model} (${mode}) · $${usd.toFixed(6)} · kept ${supportedKept.count}/${supportedKept.of} supported facts and ${unsupportedKept.count}/${unsupportedKept.of} unsupported · ${memories.filter((item) => item.correct).length}/${memories.length} memory decisions correct · ${searches.filter((item) => item.correct).length}/${searches.length} queries matched`
        );
      }
    }
  });
});
