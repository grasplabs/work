import { tokensOf } from "@grasp-os/brain-next/contract";
import { modelErrors } from "@grasp-os/shared/models";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { vi } from "vite-plus/test";

import { isTheirWords, statedByThem } from "../src/agent-remember.ts";
import { chatAgentId } from "../src/agent-scope.ts";
import { modelUsage } from "../src/db/core/schema.ts";
import { workspace } from "../src/durable-objects.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import {
  analyse,
  analysisBudgetMs,
  analysisPurpose,
} from "../src/turn-recall.ts";
import {
  isReadCall,
  labelledExtractionReply,
  latestRequest,
  runExtractionEval,
} from "./brain-extraction-eval.ts";
import {
  matchesQuery,
  memoryCases,
  recallCases,
} from "./fixtures/brain-background.ts";
import { scoreExtraction } from "./fixtures/brain-extraction-eval/scoring.ts";
import type { DrawResult } from "./fixtures/brain-extraction-eval/scoring.ts";
import type { ExtractionEvalSet } from "./fixtures/brain-extraction-eval/set.ts";
import { answeringProvider } from "./model-provider.ts";
import type { ProviderReply, SentRequest } from "./model-provider.ts";

type Send = (
  request: SentRequest,
  labelled: () => string
) => ProviderReply | Promise<ProviderReply>;

interface Comparison {
  model: string;
  candidate: string;
  set: ExtractionEvalSet;
  budgetUsd?: number;
  send?: Send;
}

// Scripted estimates include the serialized wire body and labelled answer.
// They assume no cache discount or hidden reasoning.
const estimate: Send = (request, labelled) => {
  const text = labelled();
  return {
    text,
    inputTokens: tokensOf(JSON.stringify(request.body)),
    outputTokens: tokensOf(text),
  };
};

const totals = () => ({
  // Requests handed to the provider, even when no usage comes back.
  attempts: 0,
  calls: 0,
  estimatedCalls: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  usd: 0,
});

interface Arm {
  model: string;
  status: string;
  /** First incomplete case. A budget stop can happen before its first request. */
  failedCase: string | null;
  billingUncertain: boolean;
  draws: DrawResult[];
  memories: {
    id: string;
    expected: boolean;
    accepted: boolean;
    correct: boolean;
  }[];
  searches: {
    id: string;
    query: string | null | undefined;
    correct: boolean;
    ms?: number;
    /** A correct answer can still arrive too late for production recall. */
    withinMaxWait?: boolean;
  }[];
  costs: Record<"facts" | "memories" | "searches", ReturnType<typeof totals>>;
  usd: number;
}

const arm = (model: string): Arm => ({
  model,
  status: "not_started",
  failedCase: null,
  billingUncertain: false,
  draws: [],
  memories: [],
  searches: [],
  costs: { facts: totals(), memories: totals(), searches: totals() },
  usd: 0,
});

// One outstanding charge at most. Wait for its own row before forwarding
// anything else, including a gateway repair or a queue retry. A bridge
// answer alone doesn't prove the gateway got the count before cancellation.
const meter = (
  result: Arm,
  { send = estimate, budgetUsd }: Comparison,
  spent: number
) => {
  const prices = new Map([
    ["brain.extract.check", result.costs.facts],
    ["brain.memory.check", result.costs.memories],
    [analysisPurpose, result.costs.searches],
  ]);
  let pending: Promise<void> | undefined;
  let sending = false;
  const stop = (reason: string) => {
    if (result.status === "running") {
      result.status = reason;
    }
  };
  const record = async (id: string) => {
    try {
      const row = await vi.waitFor(
        async () => {
          const usage = await drizzle(env.DB)
            .select()
            .from(modelUsage)
            .where(eq(modelUsage.id, id))
            .get();
          if (usage === undefined) {
            throw new Error("Missing gateway usage");
          }
          return usage;
        },
        { timeout: 5000, interval: 20 }
      );
      result.usd += row.cost;
      const price = prices.get(row.purpose ?? "");
      if (price === undefined || row.model !== result.model) {
        result.billingUncertain = true;
        stop("unexpected_usage");
        return;
      }
      price.calls += 1;
      price.estimatedCalls += Number(send === estimate || row.estimated);
      price.input += row.inputTokens;
      price.output += row.outputTokens;
      price.cacheRead += row.cacheReadTokens;
      price.cacheWrite += row.cacheWriteTokens;
      price.usd += row.cost;
      if (
        row.estimated ||
        row.inputTokens <= 0 ||
        row.outputTokens <= 0 ||
        row.cost <= 0
      ) {
        result.billingUncertain = true;
        stop("unconfirmed_usage");
      }
    } catch {
      result.billingUncertain = true;
      stop("missing_usage");
    }
  };
  const settle = async () => {
    if (sending) {
      result.billingUncertain = true;
      stop("provider_unsettled");
    }
    await pending;
  };
  const mayStart = async (id?: string) => {
    await settle();
    if (result.status === "running" && id !== undefined) {
      result.failedCase = id;
    }
    if (budgetUsd !== undefined && spent + result.usd >= budgetUsd) {
      stop("budget_reached");
    }
    return result.status === "running";
  };
  const respond = async (
    task: keyof Arm["costs"],
    request: SentRequest,
    labelled: () => string
  ): Promise<ProviderReply> => {
    const blocked = { status: 400 };
    const previous = pending;
    if (!(await mayStart())) {
      return blocked;
    }
    const id = request.headers.get("x-request-id");
    if (id === null || id === "" || request.signal.aborted) {
      stop("request_unavailable");
      return blocked;
    }
    if (sending || previous !== pending) {
      result.billingUncertain = true;
      stop("provider_unsettled");
      return blocked;
    }
    sending = true;
    result.costs[task].attempts += 1;
    try {
      const reply = await send(request, labelled);
      if (request.signal.aborted || result.status !== "running") {
        result.billingUncertain = true;
        stop("provider_unsettled");
        return blocked;
      }
      if ("text" in reply) {
        pending = record(id);
        if (reply.refused) {
          stop("refused");
        }
      } else {
        result.billingUncertain = true;
        stop(
          "status" in reply ? `provider_${reply.status}` : "provider_timeout"
        );
      }
      return reply;
    } catch {
      result.billingUncertain = true;
      stop(request.signal.aborted ? "provider_timeout" : "provider_error");
      return blocked;
    } finally {
      sending = false;
    }
  };
  return { mayStart, respond, settle, stop };
};

type Meter = ReturnType<typeof meter>;

const verifyFacts = async (
  result: Arm,
  set: ExtractionEvalSet,
  charges: Meter
) => {
  await runExtractionEval({
    set,
    model: result.model,
    mayStart: async (unit) =>
      unit.kind === "draw" &&
      (await charges.mayStart(`${unit.document.id}/${unit.draw}`)),
    respond: async (requests) => {
      const request = latestRequest(requests);
      // The reader always proposes the same labels and is never paid.
      return isReadCall(request)
        ? labelledExtractionReply(requests)
        : await charges.respond(
            "facts",
            request,
            () => labelledExtractionReply(requests).text
          );
    },
    onDraw: (draw) => {
      result.draws.push(draw);
      if (draw.parked) {
        charges.stop("parked");
      }
    },
  });
};

const verifyChat = async (result: Arm, charges: Meter, live: boolean) => {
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
  const labelled = () => reply;
  await answeringProvider(
    async (requests) =>
      await charges.respond("memories", latestRequest(requests), labelled),
    {
      models: [result.model],
      answerAnalysis: async (request) =>
        await charges.respond("searches", request, labelled),
    }
  );

  for (const item of memoryCases) {
    // oxlint-disable-next-line no-await-in-loop -- settle the previous case before changing the answer
    if (!(await charges.mayStart(item.id))) {
      return;
    }
    if (!isTheirWords(item.said, item.quote)) {
      throw new Error("The proposed quote must occur in the message");
    }
    reply = JSON.stringify({ theirs: item.theirs });
    // oxlint-disable-next-line no-await-in-loop -- the provider answers this case alone
    const accepted = await statedByThem(
      env,
      scope,
      item,
      { self: true },
      { type: "preference", statement: item.statement, quote: item.quote },
      item.replacing
    );
    result.memories.push({
      id: item.id,
      expected: item.theirs,
      accepted,
      correct: accepted === item.theirs,
    });
  }
  for (const { id, previous, latest, anchors } of recallCases) {
    // oxlint-disable-next-line no-await-in-loop -- settle the previous case before changing the answer
    if (!(await charges.mayStart(id))) {
      return;
    }
    reply = JSON.stringify({ query: anchors?.join(" ") ?? null });
    const started = performance.now();
    // Isolated analysis retains its own 3 s timeout. The largest possible
    // production wait ignores first-pass time, eligibility and cancellation.
    // oxlint-disable-next-line no-await-in-loop -- the provider answers this case alone
    const query = await analyse(
      { env, turn: { scope }, provenance: [] },
      { chat: [{ from: "assistant", text: previous }], latest },
      new AbortController().signal
    );
    const ms = performance.now() - started;
    result.searches.push({
      id,
      query,
      correct: matchesQuery(query, anchors),
      ...(live
        ? {
            ms,
            withinMaxWait: query !== undefined && ms <= analysisBudgetMs(0),
          }
        : {}),
    });
    if (query === undefined) {
      charges.stop("analysis_failed");
      return;
    }
  }
};

const measure = async (result: Arm, options: Comparison, spent: number) => {
  const charges = meter(result, options, spent);
  result.status = "running";
  try {
    await verifyFacts(result, options.set, charges);
    if (result.status === "running") {
      await verifyChat(result, charges, options.budgetUsd !== undefined);
    }
  } catch (error) {
    charges.stop(modelErrors.codeOf(error) ?? "failed");
  } finally {
    await charges.settle();
  }
  if (result.status === "running") {
    const { facts, memories, searches } = result.costs;
    if (
      facts.calls < options.set.documents.length * 2 ||
      memories.calls < memoryCases.length ||
      searches.calls < recallCases.length
    ) {
      result.billingUncertain = true;
      charges.stop("missing_usage");
    } else {
      result.status = "complete";
      result.failedCase = null;
    }
  }
};

const report = async ({ draws, ...result }: Arm, set: ExtractionEvalSet) => {
  const { labelled, planted, agreement, parked } = await scoreExtraction(set, {
    draws,
    probes: [],
  });
  return {
    ...result,
    attempts: Object.values(result.costs).reduce(
      (sum, task) => sum + task.attempts,
      0
    ),
    facts: {
      supportedKept: labelled.recall,
      unsupportedKept: planted,
      agreement,
      parked,
    },
  };
};

export const compareBackground = async (options: Comparison) => {
  const baseline = arm(options.model);
  const candidate = arm(options.candidate);
  await measure(baseline, options, 0);
  // A parked item could be retried on a later tick under the other model.
  if (baseline.status === "complete") {
    await measure(candidate, options, baseline.usd);
  }
  return {
    baseline: await report(baseline, options.set),
    candidate: await report(candidate, options.set),
    spentUsd: baseline.usd + candidate.usd,
    differenceUsd:
      candidate.status === "complete" ? candidate.usd - baseline.usd : null,
  };
};
