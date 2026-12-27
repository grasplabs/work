import { modelErrors } from "@grasp-os/shared/models";

import {
  expectedAfter,
  keptOf,
  scoreExtraction,
  standingOf,
  unmatchedOf,
} from "../test/fixtures/brain-extraction-eval/scoring.ts";
import type {
  DrawResult,
  ProbeResult,
  ReadMemory,
  Share,
} from "../test/fixtures/brain-extraction-eval/scoring.ts";
import {
  isVersionProbe,
  valuesOf,
} from "../test/fixtures/brain-extraction-eval/set.ts";
import type {
  EvalFact,
  ExtractionEvalSet,
} from "../test/fixtures/brain-extraction-eval/set.ts";
import { chooseModels } from "../test/model-provider.ts";
import {
  caseKey,
  dollars,
  latencyOf,
  latencyText,
  meter,
  sentTo,
  shareText,
  sum,
  totals,
  usageOf,
} from "./brain-background.ts";
import type { Metered, Send } from "./brain-background.ts";
import {
  isReadCall,
  labelledExtractionReply,
  latestRequest,
  runExtractionEval,
} from "./brain-extraction.ts";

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
// the set's probes, each read by the arm's reader. Each unit is scored on
// the memories current after it alone: a value the reader proposed and
// the store ended in the same read earns nothing, kept, critical or
// priced.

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
      history: false,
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

const labelName = ({ about, attribute }: EvalFact) =>
  `${about.name} ${attribute}`;

/** A filed memory that says no label, kept whole for a person to judge. */
const unmatchedEntry = ({
  about,
  attribute,
  value,
  object,
  statement,
}: ReadMemory) => ({
  slot: `${about.kind} ${about.names.join(" / ")} ${attribute ?? ""}`,
  value: value ?? object?.names.join(" / ") ?? null,
  statement,
});

/**
 * Each unit of the set: a document's clean draw against its labels, and a
 * probe's second text (a newer version or another source) against what
 * should stand after it, in the memories then current. `memories` and
 * `held` are undefined for a unit parked or never reached.
 */
const unitsOf = (
  set: ExtractionEvalSet,
  draws: readonly DrawResult[],
  probes: readonly ProbeResult[]
) => [
  ...set.documents.map((document) => {
    const draw = draws.find((each) => each.document === document.id);
    const memories =
      draw === undefined || draw.parked ? undefined : draw.memories;
    return {
      id: document.id,
      kind: "document" as const,
      facts: document.facts,
      alsoTrue: document.alsoTrue,
      memories,
      held:
        memories === undefined ? undefined : keptOf(document, memories).labels,
    };
  }),
  ...set.probes.flatMap((probe) => {
    const base = set.documents.find(({ id }) => id === probe.base);
    const after = probes.find((each) => each.probe === probe.id);
    if (base === undefined) {
      return [];
    }
    const facts = expectedAfter(probe, base);
    const memories =
      after === undefined || after.parked ? undefined : after.memories;
    return [
      {
        id: probe.id,
        kind: "update" as const,
        facts,
        // A newer version replaces the first and its allowances with it
        // (its lead moved on, say); another source leaves the first standing.
        alsoTrue: isVersionProbe(probe) ? [] : base.alsoTrue,
        memories,
        held: memories === undefined ? undefined : standingOf(facts, memories),
      },
    ];
  }),
];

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
  const units = unitsOf(set, draws, probes).flatMap(
    ({ memories, held, alsoTrue, ...unit }) =>
      memories === undefined || held === undefined
        ? []
        : [
            {
              ...unit,
              held,
              unmatched: unmatchedOf(unit.facts, alsoTrue, memories).map(
                unmatchedEntry
              ),
            },
          ]
  );
  const documents = units.filter(({ kind }) => kind === "document");
  const critical = documents.flatMap(({ facts, held }) =>
    facts.flatMap((fact, index) =>
      isCritical(fact) ? [held.includes(index)] : []
    )
  );
  const unmatchedIn = (kind: "document" | "update") =>
    sum(
      units
        .filter((unit) => unit.kind === kind)
        .map(({ unmatched }) => unmatched.length)
    );
  const casesOf = (phase: Phase) =>
    Object.values(cases).filter(({ task }) => task === phase);
  // What the documents a draw completed cost, both phases, retries too:
  // what their labels were read for. A probe or a unit cut short spends
  // toward the budget, never toward this.
  const initialUsd = sum(
    documents.flatMap(({ id }) =>
      phases.map((phase) => cases[caseKey(phase, id)]?.usd ?? 0)
    )
  );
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
      /** Of the documents' unmatched memories, those in a labelled slot with another value (another date or amount, say). */
      valueDiffers: labelled.valueDiffers,
      unfiled: labelled.unfiled,
    },
    /**
     * Filed memories that say no label and no fact also true, in the
     * documents and in what stands after each probe. Not necessarily
     * false: labels can miss a wording the text supports. Each is listed
     * by unit, slot, value and statement for a person to judge.
     */
    unmatched: {
      documents: unmatchedIn("document"),
      updates: unmatchedIn("update"),
    },
    versions,
    parked,
    initialUsd,
    usdPerRetained:
      labelled.recall.count === 0 ? null : initialUsd / labelled.recall.count,
    indexMs: latencyOf(indexMs),
    units: units.map(({ facts, ...unit }) => ({
      ...unit,
      facts: facts.map(labelName),
    })),
  };
};

type Report = Awaited<ReturnType<typeof report>>;

/** A unit's unmatched memories, as compared: slot and value, in order. */
const unmatchedKey = ({ unmatched }: Report["units"][number]) =>
  JSON.stringify(
    unmatched.map(({ slot, value }) => `${slot} = ${value ?? ""}`).toSorted()
  );

/**
 * By unit, the facts one arm held and the other didn't (a document's
 * labels, what should stand after a probe), and how many unmatched
 * memories each left where they differ.
 */
const differencesOf = (baseline: Report, candidate: Report) =>
  baseline.units.flatMap((before) => {
    const after = candidate.units.find(({ id }) => id === before.id);
    if (after === undefined) {
      return [];
    }
    const names = (from: number[], without: number[]) =>
      before.facts.filter(
        (_fact, index) => from.includes(index) && !without.includes(index)
      );
    const lost = names(before.held, after.held);
    const gained = names(after.held, before.held);
    return lost.length + gained.length > 0 ||
      unmatchedKey(before) !== unmatchedKey(after)
      ? [
          {
            id: before.id,
            lost,
            gained,
            unmatched: `${before.unmatched.length} → ${after.unmatched.length}`,
          },
        ]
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
      ? differencesOf(reports.baseline, reports.candidate)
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
        `${phase}: attempts ${of(({ attempts }) => attempts)}, billed calls ${of(({ calls }) => calls)} (estimated ${of(({ estimatedCalls }) => estimatedCalls)}, unbilled ${of(({ unbilled }) => unbilled)}, extra ${of(({ extra }) => extra)}), tokens in ${of(({ input }) => input)}, out ${of(({ output }) => output)}, cost ${of(({ usd }) => dollars(usd))}, latency p50/max ${of(latencyText)}`,
      ];
    }),
    `reads turned back to the reader ${pair(({ rerouted }) => rerouted)}, units parked ${pair(({ parked }) => parked)}`,
    `facts retained ${pair(({ facts }) => shareText(facts.retained))}, critical ${pair(({ facts }) => shareText(facts.criticalRetained))}, unfiled ${pair(({ facts }) => facts.unfiled)}`,
    `unmatched filed memories (not judged; labels can miss supported wording): documents ${pair(({ unmatched }) => unmatched.documents)} (other value in a labelled slot ${pair(({ facts }) => facts.valueDiffers)}), after probes ${pair(({ unmatched }) => unmatched.updates)}`,
    `versions: should stand after, not current ${pair(({ versions }) => shareText(versions.notStanding))}, old value left current ${pair(({ versions }) => shareText(versions.changeMissed))}, not drawn again ${pair(({ versions }) => shareText(versions.notDrawnAgain))}, contested wrongly ${pair(({ versions }) => shareText(versions.wronglyContested))}, contests missed ${pair(({ versions }) => shareText(versions.contestMissed))}`,
    `total ${pair(({ usd }) => dollars(usd))}, initial documents ${pair(({ initialUsd }) => dollars(initialUsd))}, per retained fact ${pair(({ usdPerRetained }) => dollars(usdPerRetained))}, time to index p50/max ${pair(({ indexMs }) => latencyText({ latencyMs: indexMs }))}`,
    ...(differences === null
      ? [
          `Not compared: both arms must complete (${baseline.status} → ${candidate.status}); the results above cover only the units each arm reached.`,
        ]
      : [
          `Where the readers differ:${differences.length === 0 ? " no unit held other labelled or expected facts, or left other unmatched memories" : ""}`,
          ...differences.map(
            ({ id, lost, gained, unmatched }) =>
              `  ${id}: lost ${namesText(lost)}; gained ${namesText(gained)}; unmatched ${unmatched}`
          ),
        ]),
  ].join("\n");
};
