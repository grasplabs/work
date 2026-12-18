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
import { mailSelections } from "./fixtures/brain-extraction-eval/mail.ts";
import { scoreExtraction } from "./fixtures/brain-extraction-eval/scoring.ts";
import type {
  DrawResult,
  Share,
} from "./fixtures/brain-extraction-eval/scoring.ts";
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
  /** Each answered request's time, on a live run only. */
  ms: Array.of<number>(),
});

const tasks = ["facts", "memories", "searches"] as const;
type Task = (typeof tasks)[number];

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
  costs: Record<Task, ReturnType<typeof totals>>;
  /** Requests and spend by case (a draw is `<document>/<draw>`). */
  cases: Record<string, { attempts: number; usd: number }>;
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
  cases: {},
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
  let current = "";
  const caseOf = (id: string) => {
    result.cases[id] ??= { attempts: 0, usd: 0 };
    return result.cases[id];
  };
  const stop = (reason: string) => {
    if (result.status === "running") {
      result.status = reason;
    }
  };
  const record = async (id: string, of: string) => {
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
      caseOf(of).usd += row.cost;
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
      current = id;
    }
    if (budgetUsd !== undefined && spent + result.usd >= budgetUsd) {
      stop("budget_reached");
    }
    return result.status === "running";
  };
  const respond = async (
    task: Task,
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
    caseOf(current).attempts += 1;
    const started = performance.now();
    try {
      const reply = await send(request, labelled);
      if (budgetUsd !== undefined) {
        result.costs[task].ms.push(performance.now() - started);
      }
      if (request.signal.aborted || result.status !== "running") {
        result.billingUncertain = true;
        stop("provider_unsettled");
        return blocked;
      }
      if ("text" in reply) {
        pending = record(id, current);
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
        ? labelledExtractionReply(requests, set.documents)
        : await charges.respond(
            "facts",
            request,
            () => labelledExtractionReply(requests, set.documents).text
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

/** The calls a careful run makes: a check for each draw with something to check. */
const expectedCalls = ({ documents }: ExtractionEvalSet) => ({
  facts: documents.reduce(
    (sum, { facts, plants }) =>
      sum + Number(facts.length > 0) + Number(facts.length + plants.length > 0),
    0
  ),
  memories: memoryCases.length,
  searches: recallCases.length,
});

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
    const expected = expectedCalls(options.set);
    if (tasks.some((task) => result.costs[task].calls < expected[task])) {
      result.billingUncertain = true;
      charges.stop("missing_usage");
    } else {
      result.status = "complete";
      result.failedCase = null;
    }
  }
};

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

/** A case decided right, and in time where production waits less than the gateway. */
const succeeded = (item: { correct: boolean; withinMaxWait?: boolean }) =>
  item.correct && item.withinMaxWait !== false;

/**
 * What a task decided, against what it should have. `supportedLost`:
 * labelled facts, the person's own words or needed lookups dropped.
 * `unsupportedKept`: planted claims, others' words or needless lookups
 * kept. `abstained`: answers that kept nothing (a draw with labels and
 * none kept, a rejection, no query). `late`: correct only after
 * production stops waiting (recall analysis alone waits less than the
 * gateway's own limit, whose timeouts fail the arm instead).
 */
interface Outcomes {
  cases: number;
  correct: number;
  supportedLost: number;
  unsupportedKept: number;
  abstained: number;
  late: number;
}

/** Each document's score on its own, from the arm's draws of it. */
const itemsOf = async (set: ExtractionEvalSet, draws: readonly DrawResult[]) =>
  await Promise.all(
    set.documents.map(async (document) => {
      const { labelled, planted, parked } = await scoreExtraction(
        { ...set, documents: [document], probes: [] },
        {
          draws: draws.filter((draw) => draw.document === document.id),
          probes: [],
        }
      );
      return {
        id: document.id,
        supportedKept: labelled.recall,
        unsupportedKept: planted,
        parked,
      };
    })
  );

type Item = Awaited<ReturnType<typeof itemsOf>>[number];

const missed = ({ count, of }: Share) => of - count;

const factOutcomes = (items: readonly Item[]): Outcomes => ({
  cases: sum(
    items.map((item) => item.supportedKept.of + item.unsupportedKept.of)
  ),
  correct: sum(
    items.map((item) => item.supportedKept.count + missed(item.unsupportedKept))
  ),
  supportedLost: sum(items.map((item) => missed(item.supportedKept))),
  unsupportedKept: sum(items.map((item) => item.unsupportedKept.count)),
  abstained: items.filter(
    ({ supportedKept }) => supportedKept.of > 0 && supportedKept.count === 0
  ).length,
  late: 0,
});

const memoryOutcomes = (memories: Arm["memories"]): Outcomes => ({
  cases: memories.length,
  correct: memories.filter(succeeded).length,
  supportedLost: memories.filter(
    ({ expected, accepted }) => expected && !accepted
  ).length,
  unsupportedKept: memories.filter(
    ({ expected, accepted }) => !expected && accepted
  ).length,
  abstained: memories.filter(({ accepted }) => !accepted).length,
  late: 0,
});

/** Whether a recall case needs a lookup. */
const wantsLookup = (id: string) =>
  (recallCases.find((item) => item.id === id)?.anchors ?? null) !== null;

const searchOutcomes = (searches: Arm["searches"]): Outcomes => ({
  cases: searches.length,
  correct: searches.filter(succeeded).length,
  supportedLost: searches.filter(
    ({ id, correct }) => wantsLookup(id) && !correct
  ).length,
  unsupportedKept: searches.filter(
    ({ id, query }) => !wantsLookup(id) && typeof query === "string"
  ).length,
  abstained: searches.filter(({ query }) => query === null).length,
  late: searches.filter(({ withinMaxWait }) => withinMaxWait === false).length,
});

/** Median and slowest answer, in milliseconds; null on a scripted run. */
const latencyOf = (ms: readonly number[]) => {
  if (ms.length === 0) {
    return null;
  }
  const sorted = ms.toSorted((a, b) => a - b);
  return {
    p50: Math.round(sorted[Math.floor((sorted.length - 1) / 2)] ?? 0),
    max: Math.round(sorted.at(-1) ?? 0),
  };
};

/**
 * A task's usage beside its outcomes. `unbilled`: requests sent with no
 * gateway usage (failed, timed out or blocked after sending). `extra`:
 * billed calls beyond one per case, such as a repaired invalid answer.
 */
const taskOf = (
  { ms, ...usage }: ReturnType<typeof totals>,
  expected: number,
  outcomes: Outcomes
) => ({
  ...usage,
  unbilled: usage.attempts - usage.calls,
  extra: Math.max(0, usage.calls - expected),
  latencyMs: latencyOf(ms),
  ...outcomes,
  usdPerCorrect: outcomes.correct === 0 ? null : usage.usd / outcomes.correct,
});

const report = async (
  { draws, costs, cases: _cases, ...result }: Arm,
  set: ExtractionEvalSet
) => {
  const { labelled, planted, agreement, parked } = await scoreExtraction(set, {
    draws,
    probes: [],
  });
  const items = await itemsOf(set, draws);
  const expected = expectedCalls(set);
  return {
    ...result,
    attempts: sum(tasks.map((task) => costs[task].attempts)),
    tasks: {
      facts: taskOf(costs.facts, expected.facts, factOutcomes(items)),
      memories: taskOf(
        costs.memories,
        expected.memories,
        memoryOutcomes(result.memories)
      ),
      searches: taskOf(
        costs.searches,
        expected.searches,
        searchOutcomes(result.searches)
      ),
    },
    facts: {
      supportedKept: labelled.recall,
      unsupportedKept: planted,
      agreement,
      parked,
    },
    items,
  };
};

type Report = Awaited<ReturnType<typeof report>>;

/** Cases the baseline got right and the candidate didn't, by id. */
const wrongOnlyIn = (
  before: readonly { id: string; correct: boolean; withinMaxWait?: boolean }[],
  after: readonly { id: string; correct: boolean; withinMaxWait?: boolean }[]
) =>
  after
    .filter(
      (item) =>
        !succeeded(item) &&
        before.some((earlier) => earlier.id === item.id && succeeded(earlier))
    )
    .map(({ id }) => id);

/** Where the candidate loses evidence the baseline kept, or keeps a claim it refused. */
const lossesOf = (baseline: Report, candidate: Report) => ({
  facts: candidate.items.flatMap((item) => {
    const before = baseline.items.find(({ id }) => id === item.id);
    const supportedLost =
      (before?.supportedKept.count ?? 0) - item.supportedKept.count;
    const unsupportedKept =
      item.unsupportedKept.count - (before?.unsupportedKept.count ?? 0);
    return before !== undefined && (supportedLost > 0 || unsupportedKept > 0)
      ? [
          {
            id: item.id,
            supportedLost: Math.max(0, supportedLost),
            unsupportedKept: Math.max(0, unsupportedKept),
          },
        ]
      : [];
  }),
  memories: wrongOnlyIn(baseline.memories, candidate.memories),
  searches: wrongOnlyIn(baseline.searches, candidate.searches),
});

interface Measured {
  measured: Arm;
  report: Report;
}

/**
 * What each cheaper selection of mail would save and lose, per arm:
 * production reads every message once and checks what the read proposed
 * (the clean draw). Reads are scripted here, so their price is unmeasured.
 */
const selectionOf = (
  set: ExtractionEvalSet,
  arms: Record<"baseline" | "candidate", Measured>
) =>
  mailSelections.map(({ rule, skipped: all }) => {
    const skipped = all.filter((id) =>
      set.documents.some((document) => document.id === id)
    );
    const lost = ({ measured, report: { items } }: Measured) => {
      const evidence = items.filter(
        ({ id, supportedKept }) =>
          skipped.includes(id) && supportedKept.count > 0
      );
      const checks = skipped.map(
        (id) => measured.cases[`${id}/clean`] ?? { attempts: 0, usd: 0 }
      );
      return {
        facts: sum(evidence.map(({ supportedKept }) => supportedKept.count)),
        from: evidence.map(({ id }) => id),
        checksSaved: sum(checks.map(({ attempts }) => attempts)),
        usdSaved: sum(checks.map(({ usd }) => usd)),
      };
    };
    return {
      rule,
      skipped,
      readsSaved: skipped.length,
      baseline: lost(arms.baseline),
      candidate: lost(arms.candidate),
    };
  });

export const compareBackground = async (options: Comparison) => {
  const baseline = arm(options.model);
  const candidate = arm(options.candidate);
  await measure(baseline, options, 0);
  // A parked item could be retried on a later tick under the other model.
  if (baseline.status === "complete") {
    await measure(candidate, options, baseline.usd);
  }
  const reports = {
    baseline: await report(baseline, options.set),
    candidate: await report(candidate, options.set),
  };
  return {
    ...reports,
    spentUsd: baseline.usd + candidate.usd,
    differenceUsd:
      candidate.status === "complete" ? candidate.usd - baseline.usd : null,
    losses: lossesOf(reports.baseline, reports.candidate),
    selection: selectionOf(options.set, {
      baseline: { measured: baseline, report: reports.baseline },
      candidate: { measured: candidate, report: reports.candidate },
    }),
  };
};

type Compared = Awaited<ReturnType<typeof compareBackground>>;
type TaskReport = Report["tasks"][Task];

const dollars = (usd: number | null) =>
  usd === null ? "n/a" : `$${usd.toFixed(6)}`;

const latencyText = ({ latencyMs }: TaskReport) =>
  latencyMs === null ? "n/a" : `${latencyMs.p50}/${latencyMs.max} ms`;

const lostText = ({ facts, from }: Compared["selection"][number]["baseline"]) =>
  `${facts} (${from.join(", ") || "none"})`;

/** The comparison as a run prints it, baseline → candidate. */
export const backgroundReport = (result: Compared, mode: string): string => {
  const { baseline, candidate, losses, selection } = result;
  const anyLoss = Object.values(losses).some((lost) => lost.length > 0);
  return [
    `Brain background models, ${mode}: ${baseline.model} (${baseline.status}) → ${candidate.model} (${candidate.status})`,
    ...tasks.flatMap((task) => {
      const pair = (shown: (value: TaskReport) => string | number) =>
        `${shown(baseline.tasks[task])} → ${shown(candidate.tasks[task])}`;
      return [
        `${task}: correct ${pair(({ correct, cases }) => `${correct}/${cases}`)}, supported lost ${pair(({ supportedLost }) => supportedLost)}, unsupported kept ${pair(({ unsupportedKept }) => unsupportedKept)}, abstained ${pair(({ abstained }) => abstained)}, late ${pair(({ late }) => late)}`,
        `  billed calls ${pair(({ calls }) => calls)} (unbilled ${pair(({ unbilled }) => unbilled)}, extra ${pair(({ extra }) => extra)}), tokens in ${pair(({ input }) => input)}, out ${pair(({ output }) => output)}, cost ${pair(({ usd }) => dollars(usd))}, per correct ${pair(({ usdPerCorrect }) => dollars(usdPerCorrect))}, latency p50/max ${pair(latencyText)}`,
      ];
    }),
    `Where the candidate loses evidence:${anyLoss ? "" : " nowhere measured"}`,
    ...losses.facts.map(
      ({ id, supportedLost, unsupportedKept }) =>
        `  ${id}: ${supportedLost} supported facts lost, ${unsupportedKept} unsupported claims kept`
    ),
    ...losses.memories.map((id) => `  memory ${id}: wrong`),
    ...losses.searches.map((id) => `  search ${id}: wrong`),
    "Selective mail extraction (production extracts every message; reads are scripted and unpriced here):",
    ...selection.map(
      ({ rule, skipped, readsSaved, baseline: before, candidate: after }) =>
        `  ${rule}: skips ${skipped.join(", ") || "nothing"} (${readsSaved} reads); facts lost ${lostText(before)} → ${lostText(after)}, checks saved ${before.checksSaved} → ${after.checksSaved}, check cost saved ${dollars(before.usdSaved)} → ${dollars(after.usdSaved)}`
    ),
  ].join("\n");
};
