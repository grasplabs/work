import type { LabRow, PersonaVariant } from "@grasp-os/shared/interview-lab";
import { personaVariants } from "@grasp-os/shared/interview-lab";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { EmptyPart, PagePart, PartNote } from "../admin/page-part.tsx";
import {
  duration,
  formatDate,
  formatList,
  formatPercent,
  plural,
  reviewProblemWords,
} from "../admin/words.ts";
/**
 * Research's results: where every invite stands, then the results of one
 * persona revision with one interviewer version, side by side for its
 * three variants. Results are never combined across revisions or versions:
 * the person picks exactly one of each.
 */
import {
  anyValue,
  cellText,
  expiredLabel,
  playsRole,
  roleNote,
  roleRows,
} from "./comparison.ts";
import { ConversationComparison } from "./conversation.tsx";
import type { Loaded, ResearchData } from "./load.ts";
import { ResearchLoad, ResearchPage } from "./page.tsx";
import { outcomesOf, statusCounts, summarize } from "./summary.ts";
import type { Outcome, Summary } from "./summary.ts";
import {
  estimateNote,
  kindWords,
  personasOf,
  playedAsAssigned,
  revisionLabel,
  usedRevision,
  variantWords,
} from "./words.ts";

const styles = stylex.create({
  pickers: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 16rem), 1fr))",
    gap: space["4"],
    maxWidth: "52rem",
  },
  matrix: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(3, minmax(0, 1fr))",
      "@media (width < 64rem)": "minmax(0, 1fr)",
    },
    gap: space["4"],
    alignItems: "stretch",
  },
  single: { maxWidth: "32rem" },
  figures: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    columnGap: space["4"],
    rowGap: space["3"],
    margin: 0,
  },
  term: {
    color: colors.mutedForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  value: {
    margin: 0,
    textAlign: "end",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontVariantNumeric: "tabular-nums",
    color: colors.foreground,
  },
  pair: { display: "contents" },
  groups: { display: "grid", gap: space["4"] },
  group: { display: "grid", gap: space["2"] },
  persona: { display: "grid", gap: space["1"] },
});

const outOf = (count: number, total: number, none: string) =>
  total === 0 ? none : `${count} of ${total}`;

const outOf100 = (score: number | null, scored: number, none: string) =>
  score === null ? none : `${Math.round(score)} / 100 (${scored})`;

// Completion counts current invites only: an expired interview left
// statistics only because it was completed.
const completion = (summary: Summary) => {
  if (summary.invited > 0) {
    return `${summary.completed} of ${summary.invited}`;
  }
  return summary.archived === 0 ? "No interviews yet" : "No current invites";
};

const figuresOf = (
  summary: Summary,
  showRoleReview: boolean
): [string, string][] => [
  ["Completed", completion(summary)],
  ...(summary.archived === 0
    ? []
    : [
        [expiredLabel, `${summary.archived} completed`] satisfies [
          string,
          string,
        ],
      ]),
  [
    "Average raw score",
    outOf100(summary.score, summary.scored, "No scores yet"),
  ],
  ...(showRoleReview
    ? [
        [
          "Weighted score",
          outOf100(summary.weighted, summary.weightedScored, "No scores yet"),
        ] satisfies [string, string],
      ]
    : []),
  [
    "Average rating",
    summary.rating === null
      ? "Unrated"
      : `${summary.rating.toFixed(1)} / 5 (${summary.rated})`,
  ],
  ["Went well", outOf(summary.well, summary.reviewed, "No reviews")],
  [
    "Good coverage",
    outOf(summary.good.coverage, summary.reviewed, "No reviews"),
  ],
  ["Good flow", outOf(summary.good.flow, summary.reviewed, "No reviews")],
  [
    "Good understanding",
    outOf(summary.good.understanding, summary.reviewed, "No reviews"),
  ],
  [
    "Facts per interview",
    summary.facts === null ? "None yet" : summary.facts.toFixed(1),
  ],
  [
    "Active time",
    summary.durationMs === null ? "Not timed" : duration(summary.durationMs),
  ],
  [
    "Most flagged",
    summary.problems.length === 0
      ? "Nothing flagged"
      : formatList(
          summary.problems
            .slice(0, 2)
            .map(
              ([problem, count]) => `${reviewProblemWords[problem]} (${count})`
            )
        ),
  ],
];

const FigureList = ({
  figures,
  label,
}: {
  figures: readonly [string, string][];
  label: string;
}) => (
  <dl aria-label={label} {...stylex.props(styles.figures)}>
    {figures.map(([term, value]) => (
      <div key={term} {...stylex.props(styles.pair)}>
        <dt {...stylex.props(styles.term)}>{term}</dt>
        <dd {...stylex.props(styles.value)}>{value}</dd>
      </div>
    ))}
  </dl>
);

// A persona's figures go on with the role-play estimates, each under its
// own heading; own work has no role to play.
const Figures = ({
  rows,
  label,
  showRoleReview,
}: {
  rows: readonly Outcome[];
  label: string;
  showRoleReview: boolean;
}) => {
  const summary = summarize(rows);
  return (
    <div {...stylex.props(styles.groups)}>
      <FigureList figures={figuresOf(summary, showRoleReview)} label={label} />
      {showRoleReview
        ? roleRows.map(({ title, rows: measures }) => (
            <div key={title} {...stylex.props(styles.group)}>
              <Text size="sm" weight="medium">
                {title}
              </Text>
              <FigureList
                label={`${label}, ${title}`}
                figures={measures.map(([term, cell]) => [
                  term,
                  cellText(cell(summary)),
                ])}
              />
            </div>
          ))
        : null}
    </div>
  );
};

const VariantColumn = ({
  variant,
  rows,
  revision,
  showRoleReview,
}: {
  variant: PersonaVariant;
  rows: readonly Outcome[];
  revision: number;
  showRoleReview: boolean;
}) => {
  const { label, cue } = variantWords[variant];
  return (
    <Card asChild fullHeight>
      <section aria-label={`${label} variant`}>
        <CardHeader>
          <CardTitle>{label}</CardTitle>
          <CardDescription>{cue}</CardDescription>
        </CardHeader>
        <CardContent>
          <PartNote>{`Same persona data, revision ${revision}`}</PartNote>
          <Figures
            rows={rows}
            label={`${label} results`}
            showRoleReview={showRoleReview}
          />
        </CardContent>
      </section>
    </Card>
  );
};

const statusOverview = (rows: readonly LabRow[]) => {
  const counts = statusCounts(rows);
  const linked = rows.length - counts.emailed;
  return (
    <StatGroup aria-label="Where interviews stand" columns={3}>
      <Stat
        label="Invites"
        value={String(rows.length)}
        change={`${counts.emailed} by email · ${linked} by personal link`}
      />
      <Stat
        label="Not started"
        value={String(counts.invited + counts.opened)}
        change={`${counts.opened} opened the link`}
      />
      <Stat label="In progress" value={String(counts.started)} />
      <Stat
        label="Completed"
        value={String(counts.completed)}
        change={
          rows.length === 0
            ? "No invites yet"
            : `${formatPercent(counts.completed / rows.length)} of invites`
        }
      />
      <Stat
        label="Emails delivered"
        value={String(counts.sent)}
        change={
          counts.emailed === 0
            ? "No email invitations"
            : `${counts.failed} failed · ${counts.pending} pending`
        }
        variant={counts.failed > 0 ? "warning" : "default"}
      />
      <Stat
        label="Returning participants"
        value={String(counts.returning)}
        change={`${counts.revoked} ${plural(counts.revoked, "link", "links")} revoked`}
      />
    </StatGroup>
  );
};

const noPersona = "none";

// Start from the latest interview's persona revision and version, so the
// page opens on the results people are most likely looking for.
const firstChoice = (data: ResearchData, outcomes: readonly Outcome[]) => {
  const latest = outcomes
    .toSorted((a, b) => b.createdAt - a.createdAt)
    .find((row) => row.persona !== undefined);
  const [persona] = personasOf(data.personas);
  const versions = [
    ...new Set([...data.versions, ...outcomes.map((row) => row.version)]),
  ];
  if (latest?.persona !== undefined) {
    return {
      persona: `${latest.persona.id}:${latest.persona.version}`,
      version: latest.version,
      versions,
    };
  }
  return {
    persona:
      persona === undefined
        ? noPersona
        : `${persona.current.id}:${persona.current.version}`,
    version: versions[0] ?? "",
    versions,
  };
};

export const Results = ({
  data,
  outcomes,
}: {
  data: ResearchData;
  outcomes: readonly Outcome[];
}) => {
  const start = firstChoice(data, outcomes);
  const [persona, setPersona] = useState(start.persona);
  const [version, setVersion] = useState(start.version);
  const [role, setRole] = useState(anyValue);
  const revision = data.personas.find(
    (option) => `${option.id}:${option.version}` === persona
  );
  const forVersion = outcomes.filter((row) => row.version === version);
  const used = revision === undefined ? [] : usedRevision(forVersion, revision);
  const showRoleReview = used.some((row) => row.roleReview !== undefined);
  const played = showRoleReview
    ? used.filter((row) => playsRole(row, role))
    : used;
  const note = roleNote(used, role);
  return (
    <>
      <PagePart
        title="Where interviews stand"
        description="Every current invite, by email or personal link."
      >
        {statusOverview(data.rows)}
        {data.benchmarks.length === 0 ? null : (
          <PartNote>
            {`The scores, reviews and measurements below also count ${data.benchmarks.length} completed ${plural(data.benchmarks.length, "interview", "interviews")} that expired, kept only as anonymous statistics. Completion rates count current invites only.`}
          </PartNote>
        )}
      </PagePart>
      <PagePart
        title="Results by variant"
        description="Choose one persona revision and one interviewer version. Results are never combined across revisions or versions."
      >
        <div {...stylex.props(styles.pickers)}>
          <Field>
            <FieldLabel>Persona revision</FieldLabel>
            <NativeSelect
              name="results-persona"
              value={persona}
              onChange={(event) => {
                setPersona(event.target.value);
                setRole(anyValue);
              }}
            >
              {personasOf(data.personas).flatMap(({ history }) =>
                history.map((option) => (
                  <NativeSelectOption
                    key={`${option.id}:${option.version}`}
                    value={`${option.id}:${option.version}`}
                  >
                    {`${revisionLabel(option)}${option.archived ? " (archived)" : ""}`}
                  </NativeSelectOption>
                ))
              )}
              <NativeSelectOption value={noPersona}>
                No persona: participants’ own work
              </NativeSelectOption>
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel>Interviewer version</FieldLabel>
            <NativeSelect
              name="results-version"
              value={version}
              disabled={start.versions.length === 0}
              onChange={(event) => {
                setVersion(event.target.value);
                setRole(anyValue);
              }}
            >
              {start.versions.map((option) => (
                <NativeSelectOption key={option} value={option}>
                  {option}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          {showRoleReview ? (
            <Field>
              <FieldLabel>Role play</FieldLabel>
              <NativeSelect
                name="results-role"
                value={role}
                onChange={(event) => {
                  setRole(event.target.value);
                }}
              >
                <NativeSelectOption value={anyValue}>
                  All interviews
                </NativeSelectOption>
                <NativeSelectOption value={playedAsAssigned}>
                  Played as assigned only
                </NativeSelectOption>
              </NativeSelect>
            </Field>
          ) : null}
        </div>
        {revision === undefined ? (
          <Card asChild variant="outline">
            <section
              aria-label="Own work results"
              {...stylex.props(styles.single)}
            >
              <CardHeader>
                <CardTitle>Own work</CardTitle>
                <CardDescription>
                  Participants talk about their own work, without a persona.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Figures
                  rows={forVersion.filter((row) => row.persona === undefined)}
                  label="Own work results"
                  showRoleReview={false}
                />
              </CardContent>
            </section>
          </Card>
        ) : (
          <>
            <Card variant="outline">
              <CardHeader>
                <CardTitle>{revisionLabel(revision)}</CardTitle>
                <CardDescription>
                  Every column uses this revision’s data. Only the behavior
                  differs.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div {...stylex.props(styles.persona)}>
                  <Text size="sm">
                    {[
                      revision.title,
                      revision.company,
                      revision.team,
                      kindWords[revision.kind],
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                  <PartNote>
                    {`${revision.facts.length} ${plural(revision.facts.length, "fact", "facts")} · created ${formatDate(new Date(revision.createdAt).toISOString())}${revision.archived ? " · archived" : ""} · `}
                    <Link
                      to="/research/personas"
                      search={{ persona: revision.id }}
                    >
                      View persona
                    </Link>
                  </PartNote>
                </div>
              </CardContent>
            </Card>
            {used.length === 0 ? (
              <EmptyPart>
                {`No interviews with ${revisionLabel(revision)} and ${version || "this version"} yet.`}
              </EmptyPart>
            ) : null}
            <div {...stylex.props(styles.matrix)}>
              {personaVariants.map((variant) => (
                <VariantColumn
                  key={variant}
                  variant={variant}
                  revision={revision.version}
                  showRoleReview={showRoleReview}
                  rows={played.filter(
                    (row) => row.persona?.variant === variant
                  )}
                />
              ))}
            </div>
            {showRoleReview ? (
              <PartNote>
                {note === null ? estimateNote : `${note} ${estimateNote}`}
              </PartNote>
            ) : null}
          </>
        )}
      </PagePart>
    </>
  );
};

export const ResultsPage = ({ loaded }: { loaded: Loaded }) => (
  <ResearchLoad loaded={loaded} title="Research">
    {(data) => {
      const outcomes = outcomesOf(data);
      return (
        <ResearchPage
          title="Research"
          description="How each interviewer version handles the same persona when they are open, reserved or distracted."
          paused={data.settings.paused}
        >
          <Results data={data} outcomes={outcomes} />
          <ConversationComparison rows={outcomes} />
        </ResearchPage>
      );
    }}
  </ResearchLoad>
);
