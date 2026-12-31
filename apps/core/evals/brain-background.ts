import { tokensOf } from "@grasp-os/brain/contract";
import { modelErrors } from "@grasp-os/shared/models";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { vi } from "vite-plus/test";

import { asQuestion } from "../src/brain/index.ts";
import { isTheirWords, statedByThem } from "../src/chat/assistant/remember.ts";
import { chatAgentId } from "../src/chat/assistant/scope.ts";
import {
  analysisWaitMs,
  analysisPurpose,
} from "../src/chat/assistant/turn-recall.ts";
import { modelUsage, orgSettings } from "../src/db/core/schema.ts";
import { aiSmallModelKind } from "../src/models/ai-model-choice.ts";
import { workspace } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { chatIn } from "../test/contexts.ts";
import {
  matchesQuery,
  memoryCases,
  recallCases,
} from "../test/fixtures/brain-background.ts";
import { mailSelections } from "../test/fixtures/brain-extraction-eval/mail.ts";
import {
  keptOf,
  scoreExtraction,
} from "../test/fixtures/brain-extraction-eval/scoring.ts";
import type {
  DrawResult,
  Share,
} from "../test/fixtures/brain-extraction-eval/scoring.ts";
import type {
  EvalFact,
  ExtractionEvalSet,
} from "../test/fixtures/brain-extraction-eval/set.ts";
import { answeringProvider } from "../test/model-provider.ts";
import type { ProviderReply, SentRequest } from "../test/model-provider.ts";
import { analyse } from "../test/recall-analysis.ts";
import {
  isReadCall,
  labelledExtractionReply,
  latestRequest,
  runExtractionEval,
} from "./brain-extraction.ts";

export type Send = (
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

export const totals = () => ({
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

export type Usage = ReturnType<typeof totals>;

const tasks = ["facts", "memories", "searches"] as const;
type Task = (typeof tasks)[number];

/** What a metered arm records of its own requests, by task. */
export interface Metered<T extends string> {
  status: string;
  /** First incomplete case. A budget stop can happen before its first request. */
  failedCase: string | null;
  billingUncertain: boolean;
  costs: Record<T, Usage>;
  /** Requests, billed calls and spend by task and case, as `<task> <case>` (a draw is `<document>/<draw>`). */
  cases: Record<
    string,
    { task: T; attempts: number; calls: number; usd: number }
  >;
  usd: number;
}

/** A case's key in `Metered.cases`. */
export const caseKey = (task: string, id: string) => `${task} ${id}`;

/**
 * Each metered purpose's task and the model its calls must reach. A
 * request sent elsewhere, or usage of another purpose or model, ends the
 * arm: its spend can't be told apart.
 */
export type Routes<T extends string> = ReadonlyMap<
  string,
  { task: T; model: string }
>;

/** Whether the gateway sent `request` to `model`, as its wire body or address names it. */
export const sentTo = (request: SentRequest, model: string): boolean => {
  const id = model.slice(model.indexOf("/") + 1);
  const body: unknown = request.body;
  return (
    (typeof body === "object" &&
      body !== null &&
      "model" in body &&
      body.model === id) ||
    request.url.includes(`/${id}:`)
  );
};

interface Arm extends Metered<Task> {
  model: string;
  draws: DrawResult[];
  memories: {
    id: string;
    expected: boolean;
    accepted: boolean;
    correct: boolean;
  }[];
  searches: {
    id: string;
    mode: "search" | "subject" | "skip" | "defer";
    query: string | null | undefined;
    correct: boolean;
    ms?: number;
    /** A correct answer can still arrive too late for production recall. */
    withinMaxWait?: boolean;
  }[];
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
export const meter = <T extends string>(
  result: Metered<T>,
  routes: Routes<T>,
  { send = estimate, budgetUsd }: Pick<Comparison, "send" | "budgetUsd">,
  spent: number
) => {
  const modelOf = (task: T) =>
    [...routes.values()].find((route) => route.task === task)?.model;
  let pending: Promise<void> | undefined;
  let sending = false;
  let current = "";
  const caseOf = (id: string, task: T) => {
    const key = caseKey(task, id);
    result.cases[key] ??= { task, attempts: 0, calls: 0, usd: 0 };
    return result.cases[key];
  };
  const stop = (reason: string) => {
    if (result.status === "running") {
      result.status = reason;
    }
  };
  const record = async (id: string, charged: Metered<T>["cases"][string]) => {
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
      charged.usd += row.cost;
      const route = routes.get(row.purpose ?? "");
      if (route === undefined || row.model !== route.model) {
        result.billingUncertain = true;
        stop("unexpected_usage");
        return;
      }
      const price = result.costs[route.task];
      price.calls += 1;
      charged.calls += 1;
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
    task: T,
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
    const model = modelOf(task);
    if (model === undefined || !sentTo(request, model)) {
      // Refused before it is sent: nothing is billed.
      stop("dispatch_mismatch");
      return blocked;
    }
    if (sending || previous !== pending) {
      result.billingUncertain = true;
      stop("provider_unsettled");
      return blocked;
    }
    sending = true;
    const charged = caseOf(current, task);
    result.costs[task].attempts += 1;
    charged.attempts += 1;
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
        pending = record(id, charged);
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

type Meter = ReturnType<typeof meter<Task>>;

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

const searchOf = (
  decision: Awaited<ReturnType<typeof analyse>>,
  latest: string
) => {
  let query: string | null | undefined;
  if (decision.action === "skip") {
    query = null;
  } else if (decision.action === "search") {
    query = decision.resolved ?? decision.query;
  }
  // A replacement omits the original words. It can hit the same anchors
  // as a two-pass search while reading entirely different evidence.
  const mode =
    decision.action === "search" && decision.query !== asQuestion(latest)
      ? "subject"
      : decision.action;
  return { mode, query } as const;
};

const verifyChat = async (result: Arm, charges: Meter, live: boolean) => {
  const personId = crypto.randomUUID();
  const workspaceId = personalWorkspaceId(personId);
  const chat = await chatIn(
    workspace(env, workspaceId),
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

  // Pin both small calls to the arm under evaluation. Automatic would
  // otherwise measure the same provider default for both arms.
  const value = JSON.stringify({ model: result.model });
  await drizzle(env.DB)
    .insert(orgSettings)
    .values({ kind: aiSmallModelKind, value, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: orgSettings.kind,
      set: { value, updatedAt: new Date() },
    });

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
      { messages: [item.said], answering: item.answering },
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
  for (const { id, history, latest, anchors, mode: expected } of recallCases) {
    // oxlint-disable-next-line no-await-in-loop -- settle the previous case before changing the answer
    if (!(await charges.mayStart(id))) {
      return;
    }
    reply = JSON.stringify({
      action: anchors === null ? "skip" : (expected ?? "search"),
      query:
        anchors && anchors.length > 0
          ? anchors
              .map((anchor) =>
                anchor.includes(" ") ? JSON.stringify(anchor) : anchor
              )
              .join(" ")
          : null,
    });
    const started = performance.now();
    // The isolated call can finish after the production wait has expired.
    // oxlint-disable-next-line no-await-in-loop -- the provider answers this case alone
    const decision = await analyse(
      { env, turn: { scope }, provenance: [] },
      { history, question: latest }
    );
    const ms = performance.now() - started;
    const { mode, query } = searchOf(decision, latest);
    result.searches.push({
      id,
      mode,
      query,
      correct:
        (expected === undefined || mode === expected) &&
        matchesQuery(query, anchors),
      ...(live ? { ms } : {}),
      // A failed analysis has no answer to be late.
      ...(live && query !== undefined
        ? { withinMaxWait: ms <= analysisWaitMs }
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
  const charges = meter(
    result,
    new Map<string, { task: Task; model: string }>([
      ["brain.extract.check", { task: "facts", model: result.model }],
      ["brain.memory.check", { task: "memories", model: result.model }],
      [analysisPurpose, { task: "searches", model: result.model }],
    ]),
    options,
    spent
  );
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

export const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0);

/** A case decided right, and in time where production waits less than the gateway. */
const succeeded = (item: { correct: boolean; withinMaxWait?: boolean }) =>
  item.correct && item.withinMaxWait !== false;

/**
 * What a task decided, against what it should have, by case (a fact
 * check is a draw's one check of all it proposed). `supportedLost`:
 * decisions that dropped a labelled fact, the person's own words or a
 * needed lookup. `unsupportedKept`: decisions that kept a planted claim,
 * others' words or a needless lookup. `abstained`: decisions that kept
 * nothing (a check that kept no proposal, a rejection, no query).
 * `failed`: cases with no decision (a parked draw, an analysis that
 * returned nothing); a memory case that fails ends the arm unrecorded,
 * as its `failedCase`. `late`: correct only after production stops
 * waiting (recall analysis alone waits less than the gateway's own
 * limit, whose timeouts fail the arm instead).
 */
interface Outcomes {
  cases: number;
  correct: number;
  supportedLost: number;
  unsupportedKept: number;
  abstained: number;
  failed: number;
  late: number;
}

/** What each draw of each document kept of its labels and plants, by index. */
const itemsOf = (set: ExtractionEvalSet, draws: readonly DrawResult[]) =>
  set.documents.map((document) => ({
    id: document.id,
    draws: draws
      .filter((draw) => draw.document === document.id)
      .map(({ draw, parked, memories }) => ({
        draw,
        parked,
        // What the checker was shown: every label, and the plants in a planted draw.
        proposed: {
          labels: document.facts.length,
          plants: draw === "planted" ? document.plants.length : 0,
        },
        ...keptOf(document, memories),
      })),
  }));

type Item = ReturnType<typeof itemsOf>[number];
type ItemDraw = Item["draws"][number];

/** Draws whose checker was shown something, so made one decision. */
const checksOf = (items: readonly Item[]) =>
  items
    .flatMap(({ draws }) => draws)
    .filter(({ proposed }) => proposed.labels + proposed.plants > 0);

const dropsLabel = ({ labels, proposed }: ItemDraw) =>
  labels.length < proposed.labels;

const factOutcomes = (items: readonly Item[]): Outcomes => {
  const checks = checksOf(items);
  const decided = checks.filter(({ parked }) => !parked);
  return {
    cases: checks.length,
    correct: decided.filter(
      (draw) => !dropsLabel(draw) && draw.plants.length === 0
    ).length,
    supportedLost: decided.filter(dropsLabel).length,
    unsupportedKept: decided.filter(({ plants }) => plants.length > 0).length,
    abstained: decided.filter(
      ({ labels, plants }) => labels.length + plants.length === 0
    ).length,
    failed: checks.length - decided.length,
    late: 0,
  };
};

/** True facts kept when the checker also saw at least one planted claim. */
const keptBesidePlants = (items: readonly Item[]): Share => {
  const planted = checksOf(items).filter(
    ({ proposed, parked }) => proposed.plants > 0 && !parked
  );
  return {
    count: sum(planted.map(({ labels }) => labels.length)),
    of: sum(planted.map(({ proposed }) => proposed.labels)),
  };
};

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
  failed: 0,
  late: 0,
});

/** Whether a recall case needs a lookup. */
const wantsLookup = (id: string) =>
  (recallCases.find((item) => item.id === id)?.anchors ?? null) !== null;

const searchOutcomes = (searches: Arm["searches"]): Outcomes => {
  const decided = searches.filter(({ query }) => query !== undefined);
  return {
    cases: searches.length,
    correct: searches.filter(succeeded).length,
    supportedLost: decided.filter(
      ({ id, correct }) => wantsLookup(id) && !correct
    ).length,
    unsupportedKept: decided.filter(
      ({ id, query }) => !wantsLookup(id) && typeof query === "string"
    ).length,
    abstained: decided.filter(({ query }) => query === null).length,
    failed: searches.length - decided.length,
    late: decided.filter(({ withinMaxWait }) => withinMaxWait === false).length,
  };
};

/** Median and slowest answer, in milliseconds; null on a scripted run. */
export const latencyOf = (ms: readonly number[]) => {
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
 * A task's usage. `unbilled`: requests sent with no gateway usage
 * (failed, timed out or blocked after sending). `extra`: billed calls
 * beyond one in each case, such as a repaired invalid answer or a retry.
 */
export const usageOf = (
  { ms, ...usage }: Usage,
  cases: readonly { calls: number }[]
) => ({
  ...usage,
  unbilled: usage.attempts - usage.calls,
  extra: sum(cases.map(({ calls }) => Math.max(0, calls - 1))),
  latencyMs: latencyOf(ms),
});

/** A task's usage beside its outcomes. */
const taskOf = (
  usage: Usage,
  cases: readonly Arm["cases"][string][],
  outcomes: Outcomes
) => ({
  ...usageOf(usage, cases),
  ...outcomes,
  usdPerCorrect: outcomes.correct === 0 ? null : usage.usd / outcomes.correct,
});

const report = async (
  { draws, costs, cases, ...result }: Arm,
  set: ExtractionEvalSet
) => {
  const { labelled, planted, agreement, parked } = await scoreExtraction(set, {
    draws,
    probes: [],
  });
  const items = itemsOf(set, draws);
  const casesOf = (task: Task) =>
    Object.values(cases).filter((charged) => charged.task === task);
  return {
    ...result,
    attempts: sum(tasks.map((task) => costs[task].attempts)),
    tasks: {
      facts: taskOf(costs.facts, casesOf("facts"), factOutcomes(items)),
      memories: taskOf(
        costs.memories,
        casesOf("memories"),
        memoryOutcomes(result.memories)
      ),
      searches: taskOf(
        costs.searches,
        casesOf("searches"),
        searchOutcomes(result.searches)
      ),
    },
    /** Each labelled fact and plant on its own: clean draws, then planted ones. */
    facts: {
      supportedKept: labelled.recall,
      supportedKeptBesidePlants: keptBesidePlants(items),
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

const labelName = ({ about, attribute }: EvalFact) =>
  `${about.name} ${attribute}`;

/**
 * In each draw, the labels the baseline kept and the candidate dropped,
 * and the plants the candidate kept and the baseline refused.
 */
const lossesOf = (
  set: ExtractionEvalSet,
  baseline: Report,
  candidate: Report
) => ({
  facts: set.documents.flatMap((document) => {
    const drawsOf = (of: Report) =>
      of.items.find(({ id }) => id === document.id)?.draws ?? [];
    return drawsOf(candidate).flatMap((after) => {
      const before = drawsOf(baseline).find(({ draw }) => draw === after.draw);
      if (before === undefined || before.parked || after.parked) {
        return [];
      }
      const supportedLost = document.facts
        .filter(
          (_fact, index) =>
            before.labels.includes(index) && !after.labels.includes(index)
        )
        .map(labelName);
      const unsupportedKept = document.plants
        .filter(
          (_plant, index) =>
            after.plants.includes(index) && !before.plants.includes(index)
        )
        .map(({ statement }) => statement);
      return supportedLost.length + unsupportedKept.length > 0
        ? [
            {
              id: document.id,
              draw: after.draw,
              supportedLost,
              unsupportedKept,
            },
          ]
        : [];
    });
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
      const evidence = items.flatMap(({ id, draws }) => {
        const kept =
          draws.find(({ draw }) => draw === "clean")?.labels.length ?? 0;
        return skipped.includes(id) && kept > 0 ? [{ id, kept }] : [];
      });
      const checks = skipped.map(
        (id) =>
          measured.cases[caseKey("facts", `${id}/clean`)] ?? {
            attempts: 0,
            usd: 0,
          }
      );
      return {
        facts: sum(evidence.map(({ kept }) => kept)),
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
  // An arm that stopped early has no decision on what it never reached:
  // that is neither a loss nor evidence a selection can skip.
  const compared =
    baseline.status === "complete" && candidate.status === "complete";
  return {
    ...reports,
    spentUsd: baseline.usd + candidate.usd,
    differenceUsd: compared ? candidate.usd - baseline.usd : null,
    losses: compared
      ? lossesOf(options.set, reports.baseline, reports.candidate)
      : null,
    selection: compared
      ? selectionOf(options.set, {
          baseline: { measured: baseline, report: reports.baseline },
          candidate: { measured: candidate, report: reports.candidate },
        })
      : null,
  };
};

type Compared = Awaited<ReturnType<typeof compareBackground>>;
type TaskReport = Report["tasks"][Task];

export const dollars = (usd: number | null) =>
  usd === null ? "n/a" : `$${usd.toFixed(6)}`;

export const latencyText = ({ latencyMs }: Pick<TaskReport, "latencyMs">) =>
  latencyMs === null ? "n/a" : `${latencyMs.p50}/${latencyMs.max} ms`;

export const shareText = ({ count, of }: Share) => `${count}/${of}`;

const lostText = ({
  facts,
  from,
}: NonNullable<Compared["selection"]>[number]["baseline"]) =>
  `${facts} (${from.join(", ") || "none"})`;

const namesText = (names: readonly string[]) => names.join("; ") || "none";

/** Where the candidate loses, and what mail selection would, once both arms are complete. */
const comparedText = ({
  baseline,
  candidate,
  losses,
  selection,
}: Compared): string[] => {
  if (losses === null || selection === null) {
    return [
      `Not compared: both arms must complete (${baseline.status} → ${candidate.status}); the results above cover only the cases each arm reached.`,
    ];
  }
  const anyLoss = Object.values(losses).some((lost) => lost.length > 0);
  return [
    `Where the candidate loses evidence:${anyLoss ? "" : " nowhere measured"}`,
    ...losses.facts.map(
      ({ id, draw, supportedLost, unsupportedKept }) =>
        `  ${id} (${draw}): supported facts lost ${namesText(supportedLost)}; unsupported claims kept ${namesText(unsupportedKept)}`
    ),
    ...losses.memories.map((id) => `  memory ${id}: wrong`),
    ...losses.searches.map((id) => `  search ${id}: wrong`),
    "Selective mail extraction (production extracts every message; reads are scripted and unpriced here):",
    ...selection.map(
      ({ rule, skipped, readsSaved, baseline: before, candidate: after }) =>
        `  ${rule}: skips ${skipped.join(", ") || "nothing"} (${readsSaved} reads); facts lost ${lostText(before)} → ${lostText(after)}, checks saved ${before.checksSaved} → ${after.checksSaved}, check cost saved ${dollars(before.usdSaved)} → ${dollars(after.usdSaved)}`
    ),
  ];
};

/** The comparison as a run prints it, baseline → candidate. */
export const backgroundReport = (result: Compared, mode: string): string => {
  const { baseline, candidate } = result;
  const pairOf = <Value>(
    of: (arm: Report) => Value,
    shown: (value: Value) => string | number
  ) => `${shown(of(baseline))} → ${shown(of(candidate))}`;
  return [
    `Brain background models, ${mode}: ${baseline.model} (${baseline.status}) → ${candidate.model} (${candidate.status})`,
    ...tasks.flatMap((task) => {
      const pair = (shown: (value: TaskReport) => string | number) =>
        pairOf(({ tasks: byTask }) => byTask[task], shown);
      return [
        `${task}: correct ${pair(({ correct, cases }) => `${correct}/${cases}`)}, supported lost ${pair(({ supportedLost }) => supportedLost)}, unsupported kept ${pair(({ unsupportedKept }) => unsupportedKept)}, abstained ${pair(({ abstained }) => abstained)}, failed ${pair(({ failed }) => failed)}, late ${pair(({ late }) => late)}`,
        `  billed calls ${pair(({ calls }) => calls)} (unbilled ${pair(({ unbilled }) => unbilled)}, extra ${pair(({ extra }) => extra)}), tokens in ${pair(({ input }) => input)}, out ${pair(({ output }) => output)}, cost ${pair(({ usd }) => dollars(usd))}, per correct ${pair(({ usdPerCorrect }) => dollars(usdPerCorrect))}, latency p50/max ${pair(latencyText)}`,
      ];
    }),
    `fact by fact: supported kept ${pairOf(({ facts }) => facts.supportedKept, shareText)}, beside plants ${pairOf(({ facts }) => facts.supportedKeptBesidePlants, shareText)}, plants kept ${pairOf(({ facts }) => facts.unsupportedKept, shareText)}`,
    ...comparedText(result),
  ].join("\n");
};
