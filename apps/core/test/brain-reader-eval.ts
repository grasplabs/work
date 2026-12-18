import { modelErrors } from "@grasp-os/shared/models";

import {
  dollars,
  latencyOf,
  latencyText,
  meter,
  sentTo,
  shareText,
  totals,
  usageOf,
} from "./brain-background-eval.ts";
import type { Metered, Send } from "./brain-background-eval.ts";
import {
  isReadCall,
  labelledExtractionReply,
  latestRequest,
  runExtractionEval,
} from "./brain-extraction-eval.ts";
import {
  keptOf,
  scoreExtraction,
} from "./fixtures/brain-extraction-eval/scoring.ts";
import type {
  DrawResult,
  ProbeResult,
  Share,
} from "./fixtures/brain-extraction-eval/scoring.ts";
import { valuesOf } from "./fixtures/brain-extraction-eval/set.ts";
import type {
  EvalFact,
  ExtractionEvalSet,
} from "./fixtures/brain-extraction-eval/set.ts";
import { chooseModels } from "./model-provider.ts";

// The reader comparison: the Brain's extraction of raw documents, read and
// checked through core's model gateway as production runs it, under two
// arms. The baseline reads and checks with the organization's model; the
// candidate reads with a cheaper one and checks with the same baseline
// model. It measures what the background comparison (brain-background-
// eval.ts) leaves out: that one scripts the read and compares checkers.
//
// Production asks the organization's default model for both calls, so the
// run sets the organization's model per call, as an admin would: the
// arm's reader before each unit, its checker once the read is answered. A
// read retried after that reached the checker: it is turned back unsent,
// and goes to the reader on the queue's next try (`rerouted`). Every other
// request reaches the provider only if the gateway sent it to its phase's
// model, and each billed row must name that model (`meter`).
//
// Clean draws only (the plants test a checker, which both arms share), and
// the set's probes, each read by the arm's reader.

const phases = ["read", "check"] as const;
type Phase = (typeof phases)[number];

interface ReaderArm extends Metered<Phase> {
  reader: string;
  checker: string;
  /** Reads turned back unsent because the checker was chosen. */
  rerouted: number;
  draws: DrawResult[];
  probes: ProbeResult[];
  /** Each unit's time from upload until its memories are read back, on a live run only. */
  indexMs: number[];
}

const readerArm = (reader: string, checker: string): ReaderArm => ({
  reader,
  checker,
  status: "not_started",
  failedCase: null,
  billingUncertain: false,
  rerouted: 0,
  draws: [],
  probes: [],
  indexMs: [],
  costs: { read: totals(), check: totals() },
  cases: {},
  usd: 0,
});

export interface ReaderComparison {
  /** The baseline's reader, and both arms' checker. */
  model: string;
  /** The cheaper reader. */
  candidate: string;
  set: ExtractionEvalSet;
  budgetUsd?: number;
  send?: Send;
}

const measure = async (
  result: ReaderArm,
  options: ReaderComparison,
  spent: number
) => {
  const { set } = options;
  const charges = meter(
    result,
    new Map<string, { task: Phase; model: string }>([
      ["brain.extract", { task: "read", model: result.reader }],
      ["brain.extract.check", { task: "check", model: result.checker }],
    ]),
    options,
    spent
  );
  const texts = [...set.documents, ...set.probes.map(({ second }) => second)];
  const live = options.budgetUsd !== undefined;
  let started = 0;
  const settled = (parked: boolean) => {
    if (live) {
      result.indexMs.push(performance.now() - started);
    }
    if (parked) {
      charges.stop("parked");
    }
  };
  result.status = "running";
  try {
    await runExtractionEval({
      set,
      model: result.reader,
      draws: ["clean"],
      mayStart: async (unit) => {
        const id = unit.kind === "draw" ? unit.document.id : unit.probe.id;
        if (!(await charges.mayStart(id))) {
          return false;
        }
        await chooseModels([result.reader]);
        started = performance.now();
        return true;
      },
      respond: async (requests) => {
        const request = latestRequest(requests);
        const read = isReadCall(request);
        if (read && !sentTo(request, result.reader)) {
          result.rerouted += 1;
          await chooseModels([result.reader]);
          return { status: 503 };
        }
        const reply = await charges.respond(
          read ? "read" : "check",
          request,
          () => labelledExtractionReply(requests, texts).text
        );
        if (read) {
          await chooseModels([result.checker]);
        }
        return reply;
      },
      onDraw: ({ parked, ...draw }) => {
        result.draws.push({ parked, ...draw });
        settled(parked);
      },
      onProbe: ({ parked, ...probe }) => {
        result.probes.push({ parked, ...probe });
        settled(parked);
      },
    });
  } catch (error) {
    charges.stop(modelErrors.codeOf(error) ?? "failed");
  } finally {
    await charges.settle();
  }
  if (result.status === "running") {
    // Every unit reads at least once; a document with nothing proposed has nothing to check.
    if (result.costs.read.calls < set.documents.length + set.probes.length) {
      result.billingUncertain = true;
      charges.stop("missing_usage");
    } else {
      result.status = "complete";
      result.failedCase = null;
    }
  }
};

/** A label whose loss matters most: a figure (a date, an amount) or a decision. */
const isCritical = (fact: EvalFact) =>
  fact.attribute === "decision" ||
  valuesOf(fact).some((value) => /\d/u.test(value));

/** The labels each document's clean draw kept, by index; none for a draw parked or never reached. */
const keptByDocument = (set: ExtractionEvalSet, draws: readonly DrawResult[]) =>
  set.documents.map((document) => {
    const draw = draws.find((each) => each.document === document.id);
    return {
      document,
      reached: draw !== undefined && !draw.parked,
      labels:
        draw === undefined || draw.parked
          ? []
          : keptOf(document, draw.memories).labels,
    };
  });

const report = async (
  { draws, probes, costs, cases, indexMs, ...result }: ReaderArm,
  set: ExtractionEvalSet
) => {
  const {
    labelled,
    probes: versions,
    parked,
  } = await scoreExtraction(set, {
    draws,
    probes,
  });
  const kept = keptByDocument(set, draws);
  const critical = kept
    .filter(({ reached }) => reached)
    .flatMap(({ document, labels }) =>
      document.facts.flatMap((fact, index) =>
        isCritical(fact) ? [labels.includes(index)] : []
      )
    );
  const casesOf = (phase: Phase) =>
    Object.values(cases).filter(({ task }) => task === phase);
  return {
    ...result,
    phases: {
      read: usageOf(costs.read, casesOf("read")),
      check: usageOf(costs.check, casesOf("check")),
    },
    facts: {
      /** Labelled facts the arm's memories say, of the documents it read. */
      retained: labelled.recall,
      criticalRetained: {
        count: critical.filter(Boolean).length,
        of: critical.length,
      } satisfies Share,
      /**
       * Filed memories that say no label and none of the facts also true:
       * by the labels, so a true fact they miss counts too. Read them
       * before calling one false.
       */
      falseClaims: labelled.precision.of - labelled.precision.count,
      /** Of those, in a labelled slot with another value (a wrong date or amount). */
      valueDiffers: labelled.valueDiffers,
      unfiled: labelled.unfiled,
    },
    versions,
    parked,
    usdPerRetained:
      labelled.recall.count === 0 ? null : result.usd / labelled.recall.count,
    indexMs: latencyOf(indexMs),
    kept: kept.map(({ document, labels }) => ({ id: document.id, labels })),
  };
};

type Report = Awaited<ReturnType<typeof report>>;

const labelName = ({ about, attribute }: EvalFact) =>
  `${about.name} ${attribute}`;

/** By document, the labels one arm kept and the other didn't. */
const differencesOf = (
  set: ExtractionEvalSet,
  baseline: Report,
  candidate: Report
) =>
  set.documents.flatMap((document) => {
    const of = ({ kept }: Report) =>
      kept.find(({ id }) => id === document.id)?.labels ?? [];
    const before = of(baseline);
    const after = of(candidate);
    const names = (from: number[], without: number[]) =>
      document.facts
        .filter(
          (_fact, index) => from.includes(index) && !without.includes(index)
        )
        .map(labelName);
    const lost = names(before, after);
    const gained = names(after, before);
    return lost.length + gained.length > 0
      ? [{ id: document.id, lost, gained }]
      : [];
  });

/**
 * Both arms in turn, the baseline first: the candidate starts only once the
 * baseline completed, within what is left of the budget. Losses are named
 * only when both completed: an arm that stopped has no answer on what it
 * never reached.
 */
export const compareReaders = async (options: ReaderComparison) => {
  const baseline = readerArm(options.model, options.model);
  const candidate = readerArm(options.candidate, options.model);
  await measure(baseline, options, 0);
  if (baseline.status === "complete") {
    await measure(candidate, options, baseline.usd);
  }
  const reports = {
    baseline: await report(baseline, options.set),
    candidate: await report(candidate, options.set),
  };
  const compared =
    baseline.status === "complete" && candidate.status === "complete";
  return {
    ...reports,
    spentUsd: baseline.usd + candidate.usd,
    differenceUsd: compared ? candidate.usd - baseline.usd : null,
    differences: compared
      ? differencesOf(options.set, reports.baseline, reports.candidate)
      : null,
  };
};

type Compared = Awaited<ReturnType<typeof compareReaders>>;

const namesText = (names: readonly string[]) => names.join("; ") || "none";

/** The comparison as a run prints it, baseline → candidate. */
export const readerReport = (result: Compared, mode: string): string => {
  const { baseline, candidate, differences } = result;
  const pair = (shown: (arm: Report) => string | number) =>
    `${shown(baseline)} → ${shown(candidate)}`;
  return [
    `Brain readers, ${mode}: ${baseline.reader} (${baseline.status}) → ${candidate.reader} (${candidate.status}), both checked by ${baseline.checker}`,
    ...phases.flatMap((phase) => {
      const of = (shown: (usage: Report["phases"][Phase]) => string | number) =>
        pair(({ phases: byPhase }) => shown(byPhase[phase]));
      return [
        `${phase}: attempts ${of(({ attempts }) => attempts)}, billed calls ${of(({ calls }) => calls)} (unbilled ${of(({ unbilled }) => unbilled)}, extra ${of(({ extra }) => extra)}), tokens in ${of(({ input }) => input)}, out ${of(({ output }) => output)}, cost ${of(({ usd }) => dollars(usd))}, latency p50/max ${of(latencyText)}`,
      ];
    }),
    `reads turned back to the reader ${pair(({ rerouted }) => rerouted)}, units parked ${pair(({ parked }) => parked)}`,
    `facts retained ${pair(({ facts }) => shareText(facts.retained))}, critical ${pair(({ facts }) => shareText(facts.criticalRetained))}, false claims ${pair(({ facts }) => facts.falseClaims)} (other value in a labelled slot ${pair(({ facts }) => facts.valueDiffers)}), unfiled ${pair(({ facts }) => facts.unfiled)}`,
    `versions: changes missed ${pair(({ versions }) => shareText(versions.changeMissed))}, not drawn again ${pair(({ versions }) => shareText(versions.notDrawnAgain))}, contested wrongly ${pair(({ versions }) => shareText(versions.wronglyContested))}, contests missed ${pair(({ versions }) => shareText(versions.contestMissed))}`,
    `total ${pair(({ usd }) => dollars(usd))}, per retained fact ${pair(({ usdPerRetained }) => dollars(usdPerRetained))}, time to index p50/max ${pair(({ indexMs }) => latencyText({ latencyMs: indexMs }))}`,
    ...(differences === null
      ? [
          `Not compared: both arms must complete (${baseline.status} → ${candidate.status}); the results above cover only the units each arm reached.`,
        ]
      : [
          `Where the readers differ:${differences.length === 0 ? " nowhere measured" : ""}`,
          ...differences.map(
            ({ id, lost, gained }) =>
              `  ${id}: lost ${namesText(lost)}; gained ${namesText(gained)}`
          ),
        ]),
  ].join("\n");
};
