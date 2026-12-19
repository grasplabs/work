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
import { clock } from "./recording.ts";
import { startedOf, summarize } from "./summary.ts";
import type { Outcome, Summary } from "./summary.ts";
import {
  adherenceWords,
  anyValue,
  consistencyWords,
  languages,
  ownWork,
  ownWorkLabel,
  playedAsAssigned,
  revealWords,
  reveals,
  rolePlayOf,
  revisionLabel,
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
            ? ownWorkLabel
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

/** The role filter's choices, the same on the results and the comparison. */
export const roleItems = [
  { value: anyValue, label: "Any" },
  { value: playedAsAssigned, label: "Played as assigned" },
] as const;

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
  summary: Summary;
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
  /** Completed interviews with at least one revised note. */
  corrected: number;
  corrections: number;
  /**
   * Started current interviews (`startedOf`) with audio kept for quality
   * review: opted in, not removed, some audio saved. Of as many as the
   * completion rate counts.
   */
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
  const recorded = startedOf(rows).filter((row) => (row.recordedMs ?? 0) > 0);
  const responses = sum(metrics, "responses");
  const speaking =
    sum(metrics, "participantMs") + sum(metrics, "interviewerMs");
  const measuredMs =
    speaking + sum(metrics, "silenceMs") + sum(metrics, "overlapMs");
  return {
    version,
    interviews: rows.length,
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
    recorded: recorded.length,
    recordedMs: recorded.reduce(
      (total, row) => total + (row.recordedMs ?? 0),
      0
    ),
  };
};

const byName = new Intl.Collator("en", { numeric: true });

/**
 * Each interviewer version's figures, in the order staff added the
 * versions (`added`, oldest first), so a filter never reorders them. A
 * version with no record there (an interview's label from before the
 * catalog) comes after them, by name.
 */
export const compare = (
  rows: readonly Outcome[],
  added: readonly string[]
): VersionFigures[] => {
  const place = (version: string) => {
    const index = added.indexOf(version);
    return index === -1 ? added.length : index;
  };
  return [...Map.groupBy(rows, (row) => row.version).entries()]
    .toSorted(([a], [b]) => place(a) - place(b) || byName.compare(a, b))
    .map(([version, members]) => figuresOf(version, members));
};

/** How a comparison's versions are ordered, as its caption says it. */
export const orderWords = (
  versions: readonly VersionFigures[],
  added: readonly string[]
): string =>
  versions.every(({ version }) => added.includes(version))
    ? "Interviewer versions, oldest added first."
    : "Interviewer versions, oldest added first (unrecorded versions last, by name).";

export interface Cell {
  value: string;
  /** What the value rests on, or why there is none. */
  basis?: string;
  /**
   * The basis in fewer characters, for a narrow column ("3/4 reviews"):
   * shown in its place there, while a screen reader still hears `basis`.
   */
  short?: string;
}
export interface Measure {
  label: string;
  cells: Cell[];
}
export interface MeasureGroup {
  title: string;
  /** What its figures rest on, in a few plain sentences beside its title. */
  about: string;
  measures: Measure[];
}

const scoresAbout =
  "Only persona facts found in unchanged read-back notes count. Raw scores give each fact equal weight. Weighted scores count Surface once, Operational twice, and Hidden three times. Older revisions may lack weights.";
const roleAbout =
  "AI estimates how the participant played the role from the transcript. Only reviewed persona interviews count. Use this to check the interview, never to judge the participant.";
const completionAbout =
  "Completion counts current interviews that started, including completed interviews whose link was later revoked. Expired completed interviews count in averages and reviews as anonymous statistics, not in completion.";

export const groupAbout = {
  participation: `${completionAbout} Active time and participant ratings (1–5) count completed interviews only.`,
  discovery: `${scoresAbout} Read-back notes count completed interviews, and one note can cover several facts or none. Check surprising scores against the transcript.`,
  review:
    "AI grades Stephen from the transcript. Only reviewed interviews count. Participants give their own rating separately.",
  sample: `${completionAbout} Audio kept counts current started interviews with saved audio. Small groups vary a lot by chance. Audio excludes pauses and muted participant speech, expires with the interview, and requires checking training permission before use.`,
  outcomes: (persona: boolean) =>
    `${persona ? `${scoresAbout} ` : ""}Participant ratings (1–5), active time, and revised notes count completed interviews only. Revisions include edits, removals and read-back additions. Either Stephen or the participant may have changed a note.`,
  timing:
    "Estimated in the browser during voice interviews, not from audio. Typed and some older interviews have no timing, and filtering by screen size excludes them. Noise and delays can affect estimates. Response gap measures the wait for Stephen’s reply. Stephen’s share counts time speaking alone. Screen size means browser width.",
} as const;

/** The AI review's figures: the AI's grading, never the participant's. */
export const aiReviewTitle = "AI review of transcripts";

/** One line of a table's key: a word under the values, and what it counts. */
export type KeyEntry = readonly [term: string, meaning: string];

/**
 * Why the counts under a table's values differ: each column counts every
 * interview of its group, each figure only those it can be measured on,
 * which the word under its value names. Said once, at the table.
 * `persona` adds the scores, `timing` the browser's measurements.
 */
export const sampleKey = ({
  persona,
  timing,
}: {
  persona: boolean;
  timing: boolean;
}): KeyEntry[] => [
  ["started", "current interviews that started, excluding expired"],
  ["completed", "finished interviews, current and expired"],
  ["timed", "completed interviews with active time recorded"],
  ["rated", "completed interviews with a participant rating (1–5)"],
  ...(persona
    ? [["scored", "completed interviews scored on persona facts"] as const]
    : []),
  [
    "reviews",
    "interviews the AI assessed from the transcript, separate from participant ratings",
  ],
  ...(timing
    ? [["measured", "voice interviews with browser timing"] as const]
    : []),
];

/** A cell's words on one line, its basis in brackets: for lists of figures. */
export const cellText = ({ value, basis }: Cell): string =>
  basis === undefined || basis === "" ? value : `${value} (${basis})`;

/** "2 of 5", or `none` when there is nothing to count. */
export const outOf = (count: number, total: number, none: string): Cell =>
  total === 0 ? { value: none } : { value: `${count} of ${total}` };

const outOf100 = (score: number | null, scored: number, none: string): Cell =>
  score === null
    ? { value: none }
    : { value: `${Math.round(score)} / 100`, basis: `${scored} scored` };

/**
 * A figure of a group of interviews: its label, and its cell of their
 * summary. The results and the comparison show the same ones, so they
 * never say a figure in different words.
 */
export type Figure = readonly [label: string, cell: (summary: Summary) => Cell];

/** Expired interviews, apart from the completion rate they never count toward. */
export const expiredLabel = "Expired (anonymous stats)";

/**
 * Completed of started, both counted from the same current interviews
 * (`startedOf`), so never more than all of them. Expired interviews have
 * their own row: they never count here.
 */
export const completedFigure: Figure = [
  "Completed",
  ({ started, completed, invited, archived }) => {
    if (started > 0) {
      return { value: `${completed} of ${started}`, basis: "started" };
    }
    if (invited > 0) {
      return { value: "None started" };
    }
    return {
      value: archived === 0 ? "No interviews yet" : "No current invitations",
    };
  },
];
export const expiredFigure: Figure = [
  expiredLabel,
  ({ archived }) => ({ value: `${archived} completed` }),
];
export const scoreFigure: Figure = [
  "Raw score",
  ({ score, scored }) => outOf100(score, scored, "No scores yet"),
];
/** The weighted score: deeper facts count more. Older revisions have none. */
export const weightedFigure: Figure = [
  "Weighted score",
  ({ weighted, weightedScored, scored }) =>
    outOf100(
      weighted,
      weightedScored,
      scored ? "Not weighted" : "No scores yet"
    ),
];
/** The participant's own rating, of completed interviews only (`summarize`). */
export const ratingFigure: Figure = [
  "Participant rating",
  ({ rating, rated, finished }) =>
    rating === null
      ? { value: finished === 0 ? "None completed" : "Unrated" }
      : {
          value: `${rating.toFixed(1)} / 5`,
          basis: `${rated} of ${finished} rated`,
        },
];
/**
 * Format an interview or audio duration in the same clock form as detail
 * (`m:ss`, or `h:mm:ss` past an hour), rounding to whole seconds and keeping
 * milliseconds for non-zero sub-second durations.
 */
const clockDuration = (ms: number): string =>
  ms > 0 && ms < 1000 ? duration(ms) : clock(Math.round(ms / 1000) * 1000);

export const activeTimeFigure: Figure = [
  "Average active time",
  ({ durationMs, timed }) =>
    durationMs === null
      ? { value: "Not timed" }
      : { value: clockDuration(durationMs), basis: `${timed} timed` },
];
/**
 * Everything Stephen read back, persona facts or not: never the facts
 * found, which only the scores count.
 */
export const notesFigure: Figure = [
  "Read-back notes per interview",
  ({ facts, finished }) =>
    facts === null
      ? { value: "None completed" }
      : { value: facts.toFixed(1), basis: `${finished} completed` },
];

/**
 * A count out of a total as a cell's basis, "3 of 4 reviews", and for a
 * narrow column "3/4 reviews". `more` follows both ("· 2 uncertain").
 */
const counted = (
  count: number,
  total: number,
  unit: readonly [one: string, many: string],
  more = ""
): Required<Omit<Cell, "value">> => {
  const words = `${plural(total, ...unit)}${more === "" ? "" : ` · ${more}`}`;
  return {
    basis: `${count} of ${total} ${words}`,
    short: `${count}/${total} ${words}`,
  };
};
const reviews = ["review", "reviews"] as const;

/** A count of the AI review's: of the reviewed interviews, never the participant's rating. */
const ofReviewed = (count: number, reviewed: number, more = ""): Cell =>
  reviewed === 0
    ? { value: "No reviews" }
    : {
        value: formatPercent(count / reviewed),
        ...counted(count, reviewed, reviews, more),
      };

export const wellFigure: Figure = [
  "Went well overall",
  ({ well, reviewed }) => ofReviewed(well, reviewed),
];
/** How the AI review graded each part: the variant matrix's detail. */
export const gradeFigures: Figure[] = [
  [
    "Good coverage",
    ({ good, reviewed }) => ofReviewed(good.coverage, reviewed),
  ],
  ["Good flow", ({ good, reviewed }) => ofReviewed(good.flow, reviewed)],
  [
    "Good understanding",
    ({ good, reviewed }) => ofReviewed(good.understanding, reviewed),
  ],
];
export const flaggedFigure: Figure = [
  "Top flagged issue",
  ({ problems: [top], reviewed }) =>
    top === undefined
      ? { value: reviewed === 0 ? "No reviews" : "Nothing flagged" }
      : {
          value: reviewProblemWords[top[0]],
          ...counted(top[1], reviewed, reviews),
        },
];

const noReviews: Cell = { value: "No role reviews" };
const fitsCell = (
  counts: Summary["roles"]["adherence"],
  reviewed: number,
  words: Record<keyof typeof counts, string>
): Cell => {
  if (reviewed === 0) {
    return noReviews;
  }
  const others = formatList(
    (["mixed", "different", "unclear"] as const)
      .filter((fit) => counts[fit] > 0)
      .map((fit) => `${counts[fit]} ${words[fit].toLowerCase()}`)
  );
  return ofReviewed(counts.consistent, reviewed, others);
};

/**
 * The role-play estimates, the same in the variant matrix and the version
 * comparison: how the role was played, how found facts first came up, and
 * how well the participant's words support the interviewer's notes. Each
 * says how many reviews or facts it rests on.
 */
export const roleRows: { title: string; about: string; measures: Figure[] }[] =
  [
    {
      title: "Role play (AI estimate)",
      about: `${roleAbout} Set Role play to “Played as assigned” to keep only reviewed interviews where the AI estimates both style and facts matched (excluding off-script, mixed, unclear, and unreviewed interviews). Interviewers can influence role play, so filtering may bias figures.`,
      measures: [
        [
          adherenceWords.consistent,
          ({ roles }) =>
            fitsCell(roles.adherence, roles.reviewed, {
              ...adherenceWords,
              different: plural(
                roles.adherence.different,
                "mismatch",
                "mismatches"
              ),
            }),
        ],
        [
          consistencyWords.consistent,
          ({ roles }) =>
            fitsCell(roles.consistency, roles.reviewed, consistencyWords),
        ],
      ],
    },
    {
      title: "How facts surfaced (AI estimate)",
      about: `${roleAbout} Share of all found facts by how each first came up.`,
      measures: reveals.map((reveal): Figure => [
        revealWords[reveal],
        ({ roles: { reviewed, revealed, found } }) => {
          if (reviewed === 0) {
            return noReviews;
          }
          return found === 0
            ? { value: "No facts found" }
            : {
                value: formatPercent(revealed[reveal] / found),
                ...counted(revealed[reveal], found, ["fact", "facts"]),
              };
        },
      ]),
    },
    {
      title: "Interviewer notes (AI estimate)",
      about: `${roleAbout} Checks Stephen’s notes against what the participant said. Uncertain notes are excluded from the percentage.`,
      measures: [
        [
          "Supported by transcript",
          ({ roles }) => {
            const checked = roles.supported + roles.unsupported;
            if (roles.reviewed === 0) {
              return noReviews;
            }
            return checked === 0
              ? { value: uncheckedNotes(roles.uncertain) }
              : {
                  value: formatPercent(roles.supported / checked),
                  ...counted(
                    roles.supported,
                    checked,
                    ["note", "notes"],
                    roles.uncertain === 0 ? "" : `${roles.uncertain} uncertain`
                  ),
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
 * shown, from the interviews before the role filter. `scope` says which
 * interviews those are ("with Stephen v1"), as the results and the
 * comparison count different ones: each note names its own.
 */
export const roleNote = (
  rows: readonly Outcome[],
  role: string,
  scope: string
): string | null => {
  const persona = rows.filter((row) => row.persona !== undefined);
  const of = `of ${persona.length} ${plural(persona.length, "interview", "interviews")} ${scope}`;
  if (role === playedAsAssigned) {
    const left = persona.filter((row) => rolePlayOf(row) !== "assigned");
    if (left.length === 0) {
      return null;
    }
    const off = left.filter((row) => rolePlayOf(row) === "off").length;
    const unsure = left.filter((row) => rolePlayOf(row) === "unsure").length;
    const unreviewed = left.filter(
      (row) => rolePlayOf(row) === "unreviewed"
    ).length;
    const reasons = formatList([
      ...(off > 0 ? [`${off} off script`] : []),
      ...(unsure > 0 ? [`${unsure} mixed or unclear`] : []),
      ...(unreviewed > 0 ? [`${unreviewed} unreviewed`] : []),
    ]);
    return `Excludes ${left.length} ${of} (${reasons}). This filter may bias figures because interviewers can influence role play.`;
  }
  const off = persona.filter((row) => rolePlayOf(row) === "off").length;
  return off === 0
    ? null
    : `AI flagged ${off} ${of} as off script. “Played as assigned” excludes them and may bias the results.`;
};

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
  const showWeighted = versions.some(
    ({ summary }) => summary.weightedScored > 0
  );
  const row = (label: string, cell: (figures: VersionFigures) => Cell) => ({
    label,
    cells: versions.map(cell),
  });
  const of = ([label, cell]: Figure) =>
    row(label, ({ summary }) => cell(summary));
  return [
    {
      title: "Sample",
      about: persona
        ? `${groupAbout.sample} When variant mixes differ, filter by Variant to compare like for like.`
        : groupAbout.sample,
      measures: [
        row("Interviews", (figures) => ({
          value: String(figures.interviews),
          basis: persona
            ? mix(figures.variants, (variant) => variantWords[variant].label)
            : undefined,
        })),
        of(completedFigure),
        ...(versions.some(({ summary }) => summary.archived > 0)
          ? [of(expiredFigure)]
          : []),
        row("Voice timing measured", (figures) => ({
          value: `${figures.measured} of ${figures.interviews}`,
          basis:
            figures.measured === 0
              ? undefined
              : mix(figures.devices, (device) => deviceWords[device]),
        })),
        row("Audio kept", ({ recorded, recordedMs, summary }) => {
          const kept = outOf(recorded, summary.started, "None started");
          if (summary.started === 0) {
            return kept;
          }
          return {
            ...kept,
            basis:
              recorded === 0
                ? "started"
                : `started · ${clockDuration(recordedMs)} total`,
          };
        }),
      ],
    },
    {
      title: "Outcomes",
      about: groupAbout.outcomes(persona),
      measures: [
        ...(persona ? [of(scoreFigure)] : []),
        ...(persona && showWeighted ? [of(weightedFigure)] : []),
        of(ratingFigure),
        of(activeTimeFigure),
        row("Interviews with revised notes", (figures) =>
          figures.summary.finished === 0
            ? { value: "None completed" }
            : {
                value: `${figures.corrected} of ${figures.summary.finished}`,
                basis: `${figures.corrections} ${plural(figures.corrections, "revision", "revisions")}`,
              }
        ),
      ],
    },
    {
      title: aiReviewTitle,
      about: groupAbout.review,
      measures: [of(wellFigure), of(flaggedFigure)],
    },
    {
      title: "Conversation timing (browser estimate)",
      about: groupAbout.timing,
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
              : `${formatPercent(figures.overlapShare)} of time`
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
        row("Connection or mic issues", (figures) =>
          figures.measured === 0
            ? notMeasured
            : {
                value: `${figures.troubled} of ${figures.measured}`,
                basis: "measured",
              }
        ),
      ],
    },
    ...(showRoleReview
      ? roleRows.map(({ title, about, measures }) => ({
          title,
          about,
          measures: measures.map(of),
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
    ...(versions.length > 1
      ? [
          "Staff choose interviewers for invitations. Public sign-ups are randomized. Differences between groups can affect scores, so these results alone can’t establish which interviewer performed better.",
        ]
      : []),
    ...(unmeasured > 0
      ? [
          `Timing figures exclude ${unmeasured} ${plural(unmeasured, "interview", "interviews")} without voice timing.`,
        ]
      : []),
    ...(persona && filters.variant === anyValue && mixes.size > 1
      ? ["Variant mixes differ. Filter by variant for a fairer comparison."]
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
