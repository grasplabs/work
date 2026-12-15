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
import type { Outcome, Summary } from "./summary.ts";
import {
  adherenceWords,
  consistencyWords,
  languages,
  playedAsAssigned,
  revealWords,
  reveals,
  revisionLabel,
  rolePlayOf,
  uncheckedNotes,
  variantWords,
} from "./words.ts";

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
export const groupOf = (row: Outcome): string =>
  row.persona === undefined
    ? ownWork
    : `${row.persona.id}:${row.persona.version}`;

export interface Group {
  key: string;
  label: string;
  persona: boolean;
}

/** The groups the interviews fall in, the one with the latest interview first. */
export const groupsOf = (rows: readonly Outcome[]): Group[] =>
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
  /** `playedAsAssigned` keeps only persona interviews estimated as played as assigned. */
  role: string;
}

/**
 * Whether an interview passes the role filter: `playedAsAssigned` keeps
 * only reviewed persona interviews estimated as played as assigned. Own
 * work has no role to play, so it always passes.
 */
export const playsRole = (row: Outcome, role: string) =>
  role !== playedAsAssigned ||
  row.persona === undefined ||
  rolePlayOf(row) === "assigned";

/**
 * The interviews of one group that match the filters. The device is known
 * only for measured interviews, so choosing one leaves the rest out; the
 * role play only for reviewed ones, so choosing as assigned does too.
 */
export const matching = (
  rows: readonly Outcome[],
  filters: Filters
): Outcome[] =>
  rows.filter(
    (row) =>
      groupOf(row) === filters.group &&
      (filters.variant === anyValue ||
        row.persona?.variant === filters.variant) &&
      (filters.locale === anyValue || row.locale === filters.locale) &&
      (filters.device === anyValue || row.metrics?.device === filters.device) &&
      (filters.month === anyValue ||
        monthOf(row.createdAt) === filters.month) &&
      playsRole(row, filters.role)
  );

/** What one interviewer version's interviews in a group show. */
export interface VersionFigures {
  version: string;
  interviews: number;
  /**
   * Current interviews the participant agreed to and started, completed
   * ones included. Expired ones leave statistics only when completed, so
   * they never count toward the completion rate.
   */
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
  rows: readonly Outcome[]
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
      (row) =>
        row.archived !== true &&
        (row.status === "started" || row.status === "completed")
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
export const compare = (rows: readonly Outcome[]): VersionFigures[] =>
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

/** A cell's words on one line, its basis in brackets: for lists of figures. */
export const cellText = ({ value, basis }: Cell): string =>
  basis === undefined || basis === "" ? value : `${value} (${basis})`;

const outOf100 = (score: number | null, scored: number, none: string): Cell =>
  score === null
    ? { value: none }
    : { value: `${Math.round(score)} / 100`, basis: `${scored} scored` };

/** The weighted score: deeper facts count more. Older revisions have none. */
export const weightedCell = ({
  weighted,
  weightedScored,
  scored,
}: Summary): Cell =>
  outOf100(weighted, weightedScored, scored ? "Not weighted" : "No scores yet");

const noReviews: Cell = { value: "No role reviews" };
const fitsCell = (
  counts: Summary["roles"]["adherence"],
  reviewed: number,
  words: Record<keyof typeof counts, string>
): Cell =>
  reviewed === 0
    ? noReviews
    : {
        value: `${counts.consistent} of ${reviewed}`,
        basis: formatList(
          (["mixed", "different", "unclear"] as const)
            .filter((fit) => counts[fit] > 0)
            .map((fit) => `${counts[fit]} ${words[fit].toLowerCase()}`)
        ),
      };

/**
 * The role-play estimates, the same in the variant matrix and the version
 * comparison: how the role was played, how found facts first came up, and
 * how well the participant's words support the interviewer's notes. Each
 * says how many reviews or facts it rests on.
 */
export const roleRows: {
  title: string;
  rows: [string, (summary: Summary) => Cell][];
}[] = [
  {
    title: "Role play, AI estimate",
    rows: [
      [
        adherenceWords.consistent,
        ({ roles }) =>
          fitsCell(roles.adherence, roles.reviewed, adherenceWords),
      ],
      [
        consistencyWords.consistent,
        ({ roles }) =>
          fitsCell(roles.consistency, roles.reviewed, consistencyWords),
      ],
    ],
  },
  {
    title: "How found facts first came up, AI estimate",
    rows: reveals.map((reveal) => [
      revealWords[reveal],
      ({ roles }) => {
        const found = reveals.reduce(
          (total, each) => total + roles.revealed[each],
          0
        );
        if (roles.reviewed === 0) {
          return noReviews;
        }
        return found === 0
          ? { value: "No facts found" }
          : {
              value: formatPercent(roles.revealed[reveal] / found),
              basis: `${roles.revealed[reveal]} of ${found}`,
            };
      },
    ]),
  },
  {
    title: "Interviewer’s notes, AI estimate",
    rows: [
      [
        "Supported by the participant",
        ({ roles }) => {
          const checked = roles.supported + roles.unsupported;
          if (roles.reviewed === 0) {
            return noReviews;
          }
          return checked === 0
            ? { value: uncheckedNotes(roles.uncertain) }
            : {
                value: formatPercent(roles.supported / checked),
                basis: `${roles.supported} of ${checked} ${plural(checked, "note", "notes")}${roles.uncertain === 0 ? "" : `, ${roles.uncertain} uncertain left out`}`,
              };
        },
      ],
      [
        "Possibly unsupported",
        ({ roles }) => {
          if (roles.reviewed === 0) {
            return noReviews;
          }
          return roles.unsupported === 0
            ? { value: "None", basis: `${roles.reviewed} reviewed` }
            : {
                value: `${roles.unsupported} ${plural(roles.unsupported, "note", "notes")}`,
                basis: `in ${roles.flagged} of ${roles.reviewed} ${plural(roles.reviewed, "interview", "interviews")}`,
              };
        },
      ],
    ],
  },
];

/**
 * What leaving out or keeping off-script interviews means for the figures
 * shown, from the interviews before the role filter.
 */
export const roleNote = (
  rows: readonly Outcome[],
  role: string
): string | null => {
  const persona = rows.filter((row) => row.persona !== undefined);
  if (role === playedAsAssigned) {
    const left = persona.filter((row) => rolePlayOf(row) !== "assigned");
    const unreviewed = left.filter(
      (row) => rolePlayOf(row) === "unreviewed"
    ).length;
    return left.length === 0
      ? null
      : `Filtering for interviews played as assigned left ${left.length} of ${persona.length} out${unreviewed === 0 ? "" : `, ${unreviewed} of them without a role review`}. Interviewers can influence how people play a role, so this filter can bias comparisons.`;
  }
  const off = persona.filter((row) => rolePlayOf(row) === "off").length;
  return off === 0
    ? null
    : `${off} ${plural(off, "interview was", "interviews were")} off script according to the AI review. ${plural(off, "It stays", "They stay")} in these figures. Choose “Played as assigned only” to leave ${plural(off, "it", "them")} out.`;
};

/** Expired interviews, apart from the completion rate they never count toward. */
export const expiredLabel = "Expired, kept as statistics";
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
  const showRoleReview =
    persona && versions.some(({ summary }) => summary.roles.reviewed > 0);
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
          basis: figures.started === 0 ? undefined : "started, current",
        })),
        ...(versions.some(({ summary }) => summary.archived > 0)
          ? [
              row(expiredLabel, ({ summary }) => ({
                value: `${summary.archived} completed`,
              })),
            ]
          : []),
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
              row("Average raw score", ({ summary }) =>
                outOf100(summary.score, summary.scored, "No scores yet")
              ),
            ]
          : []),
        ...(showRoleReview
          ? [row("Weighted score", ({ summary }) => weightedCell(summary))]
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
          figures.summary.finished === 0
            ? { value: "None completed" }
            : {
                value: `${figures.corrected} of ${figures.summary.finished}`,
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
    ...(showRoleReview
      ? roleRows.map(({ title, rows }) => ({
          title,
          measures: rows.map(([label, cell]) =>
            row(label, (figures) => cell(figures.summary))
          ),
        }))
      : []),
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
export const localesOf = (rows: readonly Outcome[]): Locale[] => {
  const order = Object.keys(languages);
  return [...new Set(rows.map((row) => row.locale))].toSorted(
    (a, b) => order.indexOf(a) - order.indexOf(b)
  );
};

/** The months interviews were invited in, newest first. */
export const monthsOf = (rows: readonly Outcome[]): string[] =>
  [...new Set(rows.map((row) => monthOf(row.createdAt)))]
    .toSorted()
    .toReversed();
