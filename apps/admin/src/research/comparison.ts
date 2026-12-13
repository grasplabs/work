/**
 * Interviewer versions compared within one group of interviews: one persona
 * revision (archived ones too), or participants' own work. Nothing here is
 * combined across groups, and nothing is filled in: a figure no interview
 * measured says so, and every figure names how many interviews or
 * responses it rests on.
 */
import type {
  LabRow,
  PersonaVariant,
  ResearchMetrics,
} from "@grasp-os/shared/interview-lab";
import { personaVariants } from "@grasp-os/shared/interview-lab";

import {
  duration,
  formatList,
  formatPercent,
  plural,
  reviewProblemWords,
} from "../admin/words.ts";
import { summarize } from "./summary.ts";
import { languages, revisionLabel, variantWords } from "./words.ts";

export type Device = ResearchMetrics["device"];
type Locale = LabRow["locale"];
export const devices = ["phone", "tablet", "desktop"] as const;
export const deviceWords: Record<Device, string> = {
  phone: "Phone",
  tablet: "Tablet",
  desktop: "Desktop",
};

/** The group key of interviews without a persona, as the results page names it. */
export const ownWork = "none";
/** Every value of a filter. */
export const anyValue = "all";

/** The group an interview belongs to: its persona revision, or own work. */
export const groupOf = (row: LabRow): string =>
  row.persona === undefined
    ? ownWork
    : `${row.persona.id}:${row.persona.version}`;

export interface Group {
  key: string;
  label: string;
  persona: boolean;
}

/** The groups the interviews fall in, the one with the latest interview first. */
export const groupsOf = (rows: readonly LabRow[]): Group[] =>
  [...Map.groupBy(rows, groupOf).entries()]
    .map(([key, members]) => {
      const [latest] = members.toSorted((a, b) => b.createdAt - a.createdAt);
      const persona = latest?.persona;
      return {
        key,
        at: latest?.createdAt ?? 0,
        label:
          persona === undefined
            ? "Own work, no persona"
            : revisionLabel({
                name: latest?.personaName ?? "Unnamed persona",
                version: persona.version,
              }),
        persona: persona !== undefined,
      };
    })
    .toSorted((a, b) => b.at - a.at)
    .map(({ key, label, persona }) => ({ key, label, persona }));

/** The UTC month an interview was invited in, "2026-12". */
export const monthOf = (at: number): string =>
  new Date(at).toISOString().slice(0, 7);

/** Each filter's value as the page's selects hold it, `anyValue` for every one. */
export interface Filters {
  group: string;
  variant: string;
  locale: string;
  device: string;
  /** A UTC month, "2026-12". */
  month: string;
}

/**
 * The interviews of one group that match the filters. The device is known
 * only for measured interviews, so choosing one leaves the rest out.
 */
export const matching = (rows: readonly LabRow[], filters: Filters): LabRow[] =>
  rows.filter(
    (row) =>
      groupOf(row) === filters.group &&
      (filters.variant === anyValue ||
        row.persona?.variant === filters.variant) &&
      (filters.locale === anyValue || row.locale === filters.locale) &&
      (filters.device === anyValue || row.metrics?.device === filters.device) &&
      (filters.month === anyValue || monthOf(row.createdAt) === filters.month)
  );

/** What one interviewer version's interviews in a group show. */
export interface VersionFigures {
  version: string;
  interviews: number;
  /** Interviews the participant agreed to and started, completed ones included. */
  started: number;
  summary: ReturnType<typeof summarize>;
  variants: (readonly [PersonaVariant, number])[];
  devices: (readonly [Device, number])[];
  measured: number;
  responses: number;
  /** Average gap from the participant's last words to the interviewer's next, over every measured response. */
  responseGapMs: number | null;
  /** The interviewer's share of the time one side alone spoke. */
  interviewerShare: number | null;
  /** The share of measured time both spoke at once. */
  overlapShare: number | null;
  /** Participant starts during the interviewer's speech, per 10 minutes measured. */
  interruptionsPer10Min: number | null;
  /** Measured interviews with a failed voice join or microphone. */
  troubled: number;
  /** Completed interviews in which the participant corrected at least one fact. */
  corrected: number;
  corrections: number;
  /** Interviews with audio kept for quality review: opted in, not removed, some audio saved. */
  recorded: number;
  /** The audio kept of them, in ms. */
  recordedMs: number;
}

const sum = (rows: readonly ResearchMetrics[], key: keyof ResearchMetrics) =>
  rows.reduce((total, metrics) => total + Number(metrics[key]), 0);
const share = (part: number, whole: number) =>
  whole === 0 ? null : part / whole;
const tenMinutes = 600_000;

export const figuresOf = (
  version: string,
  rows: readonly LabRow[]
): VersionFigures => {
  const metrics = rows.flatMap((row) =>
    row.metrics === undefined ? [] : [row.metrics]
  );
  const completed = rows.filter((row) => row.completedAt !== null);
  const responses = sum(metrics, "responses");
  const speaking =
    sum(metrics, "participantMs") + sum(metrics, "interviewerMs");
  const measuredMs =
    speaking + sum(metrics, "silenceMs") + sum(metrics, "overlapMs");
  return {
    version,
    interviews: rows.length,
    started: rows.filter(
      (row) => row.status === "started" || row.status === "completed"
    ).length,
    summary: summarize(rows),
    variants: personaVariants.map(
      (variant) =>
        [
          variant,
          rows.filter((row) => row.persona?.variant === variant).length,
        ] as const
    ),
    devices: devices.map(
      (device) =>
        [
          device,
          metrics.filter((entry) => entry.device === device).length,
        ] as const
    ),
    measured: metrics.length,
    responses,
    responseGapMs:
      responses === 0 ? null : sum(metrics, "responseMs") / responses,
    interviewerShare: share(sum(metrics, "interviewerMs"), speaking),
    overlapShare: share(sum(metrics, "overlapMs"), measuredMs),
    interruptionsPer10Min:
      measuredMs === 0
        ? null
        : (sum(metrics, "interruptions") / measuredMs) * tenMinutes,
    troubled: metrics.filter(
      (entry) => entry.connectionFailures > 0 || entry.microphoneFailures > 0
    ).length,
    corrected: completed.filter((row) => row.corrections > 0).length,
    corrections: completed.reduce((total, row) => total + row.corrections, 0),
    recorded: rows.filter((row) => (row.recordedMs ?? 0) > 0).length,
    recordedMs: rows.reduce((total, row) => total + (row.recordedMs ?? 0), 0),
  };
};

/** Each interviewer version's figures, the version first used on the left. */
export const compare = (rows: readonly LabRow[]): VersionFigures[] =>
  [
    ...Map.groupBy(
      rows.toSorted((a, b) => a.createdAt - b.createdAt),
      (row) => row.version
    ).entries(),
  ].map(([version, members]) => figuresOf(version, members));

export interface Cell {
  value: string;
  /** What the value rests on, or why there is none. */
  basis?: string;
}
export interface Measure {
  label: string;
  cells: Cell[];
}
export interface MeasureGroup {
  title: string;
  measures: Measure[];
}

const notMeasured: Cell = { value: "Not measured" };
const ofMeasured = (figures: VersionFigures, value: string | null): Cell =>
  value === null
    ? notMeasured
    : { value, basis: `${figures.measured} measured` };
const mix = <Key extends string>(
  counts: readonly (readonly [Key, number])[],
  words: (key: Key) => string
) =>
  formatList(
    counts
      .filter(([, count]) => count > 0)
      .map(([key, count]) => `${count} ${words(key).toLowerCase()}`)
  );
const outOf = (count: number, total: number, none: string): Cell =>
  total === 0 ? { value: none } : { value: `${count} of ${total}` };

/**
 * The comparison as rows of words, one cell per version. `persona` says
 * whether the group has a persona: only then are variants and found facts
 * part of it.
 */
export const measuresOf = (
  versions: readonly VersionFigures[],
  persona: boolean
): MeasureGroup[] => {
  const row = (label: string, cell: (figures: VersionFigures) => Cell) => ({
    label,
    cells: versions.map(cell),
  });
  return [
    {
      title: "Sample",
      measures: [
        row("Interviews", (figures) => ({
          value: String(figures.interviews),
          basis: persona
            ? mix(figures.variants, (variant) => variantWords[variant].label)
            : undefined,
        })),
        row("Completed", (figures) => ({
          ...outOf(figures.summary.completed, figures.started, "None started"),
          basis: figures.started === 0 ? undefined : "started",
        })),
        row("Conversation measured", (figures) => ({
          value: `${figures.measured} of ${figures.interviews}`,
          basis:
            figures.measured === 0
              ? undefined
              : mix(figures.devices, (device) => deviceWords[device]),
        })),
        row("Audio kept", (figures) => {
          const value = `${figures.recorded} of ${figures.interviews}`;
          return figures.recorded === 0
            ? { value }
            : {
                value,
                basis: `${duration(figures.recordedMs)} for quality review`,
              };
        }),
      ],
    },
    {
      title: "Outcomes",
      measures: [
        ...(persona
          ? [
              row("Persona facts found", ({ summary }) =>
                summary.score === null
                  ? { value: "No scores yet" }
                  : {
                      value: `${Math.round(summary.score)} / 100`,
                      basis: `${summary.scored} scored`,
                    }
              ),
            ]
          : []),
        row("Participant rating", ({ summary }) =>
          summary.rating === null
            ? { value: "Unrated" }
            : {
                value: `${summary.rating.toFixed(1)} / 5`,
                basis: `${summary.rated} rated`,
              }
        ),
        row("Active time", ({ summary }) =>
          summary.durationMs === null
            ? { value: "Not timed" }
            : {
                value: duration(summary.durationMs),
                basis: "average, completed",
              }
        ),
      ],
    },
    {
      title: "Conversation, estimated",
      measures: [
        row("Response gap", (figures) =>
          figures.responseGapMs === null
            ? notMeasured
            : {
                value: duration(figures.responseGapMs),
                basis: `${figures.responses} ${plural(figures.responses, "response", "responses")}`,
              }
        ),
        row("Interviewer share of speech", (figures) =>
          ofMeasured(
            figures,
            figures.interviewerShare === null
              ? null
              : formatPercent(figures.interviewerShare)
          )
        ),
        row("Both speaking", (figures) =>
          ofMeasured(
            figures,
            figures.overlapShare === null
              ? null
              : `${formatPercent(figures.overlapShare)} of the time`
          )
        ),
        row("Interruptions", (figures) =>
          ofMeasured(
            figures,
            figures.interruptionsPer10Min === null
              ? null
              : `${figures.interruptionsPer10Min.toFixed(1)} per 10 min`
          )
        ),
        row("Connection or microphone problems", (figures) =>
          figures.measured === 0
            ? notMeasured
            : { value: `${figures.troubled} of ${figures.measured}` }
        ),
      ],
    },
    {
      title: "Quality",
      measures: [
        row("Participant corrected facts", (figures) =>
          figures.summary.completed === 0
            ? { value: "None completed" }
            : {
                value: `${figures.corrected} of ${figures.summary.completed}`,
                basis: `${figures.corrections} ${plural(figures.corrections, "correction", "corrections")}`,
              }
        ),
        row("Review went well", ({ summary }) =>
          outOf(summary.well, summary.reviewed, "No reviews")
        ),
        row("Most flagged", ({ summary }) => {
          const [top] = summary.problems;
          if (top === undefined) {
            return {
              value: summary.reviewed === 0 ? "No reviews" : "Nothing flagged",
            };
          }
          return {
            value: reviewProblemWords[top[0]],
            basis: `${top[1]} of ${summary.reviewed} reviews`,
          };
        }),
      ],
    },
  ];
};

/**
 * What the figures can't show, said plainly under them: interviews with
 * no measurements, and a variant mix that differs between versions.
 */
export const limitsOf = (
  versions: readonly VersionFigures[],
  filters: Pick<Filters, "variant">,
  persona: boolean
): string[] => {
  const unmeasured = versions.reduce(
    (total, figures) => total + figures.interviews - figures.measured,
    0
  );
  const mixes = new Set(
    versions.map((figures) =>
      figures.variants
        .map(([, count]) =>
          figures.interviews === 0
            ? 0
            : Math.round((count / figures.interviews) * 100)
        )
        .join(",")
    )
  );
  return [
    ...(unmeasured > 0
      ? [
          `${unmeasured} ${plural(unmeasured, "interview has", "interviews have")} no conversation measurements: typed interviews, interviews before measuring began, and those without a voice attempt the participant agreed to.`,
        ]
      : []),
    ...(persona && filters.variant === anyValue && mixes.size > 1
      ? [
          "The versions met a different mix of variants. Choose one variant to compare like for like.",
        ]
      : []),
  ];
};

/** The languages the interviews were held in, in the admin's order. */
export const localesOf = (rows: readonly LabRow[]): Locale[] => {
  const order = Object.keys(languages);
  return [...new Set(rows.map((row) => row.locale))].toSorted(
    (a, b) => order.indexOf(a) - order.indexOf(b)
  );
};

/** The months interviews were invited in, newest first. */
export const monthsOf = (rows: readonly LabRow[]): string[] =>
  [...new Set(rows.map((row) => monthOf(row.createdAt)))]
    .toSorted()
    .toReversed();
