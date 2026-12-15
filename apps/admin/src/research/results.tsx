/**
 * Research's results, in the order staff ask: where every invite stands,
 * then how one persona revision went with one interviewer version, its
 * three variants side by side, then every version compared. Results are
 * never combined across revisions or versions: the person picks exactly
 * one of each, and every figure says how many interviews it rests on.
 */
import type { LabRow, PersonaVariant } from "@grasp-os/shared/interview-lab";
import { personaVariants } from "@grasp-os/shared/interview-lab";
import { Badge } from "@grasp-os/ui/components/badge";
import {
  Card,
  CardAction,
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
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { EmptyPart, PagePart, PartNote } from "../admin/page-part.tsx";
import { formatDate, formatPercent, plural } from "../admin/words.ts";
import {
  activeTimeFigure,
  completedFigure,
  expiredFigure,
  flaggedFigure,
  outOf,
  playsRole,
  ratingFigure,
  roleNote,
  roleRows,
  scoreFigure,
  weightedFigure,
  wellFigure,
} from "./comparison.ts";
import type { Cell, Figure } from "./comparison.ts";
import { ConversationComparison } from "./conversation.tsx";
import type { Loaded, ResearchData } from "./load.ts";
import { ResearchLoad, ResearchPage } from "./page.tsx";
import { FigureGroup, ScoreChart } from "./result-parts.tsx";
import { outcomesOf, statusCounts, summarize } from "./summary.ts";
import type { Outcome, Summary } from "./summary.ts";
import {
  anyValue,
  estimateNote,
  kindWords,
  ownWork,
  ownWorkLabel,
  personasOf,
  playedAsAssigned,
  revisionLabel,
  shortRevisionLabel,
  usedRevision,
  variantWords,
} from "./words.ts";

const styles = stylex.create({
  pickers: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 15rem), 1fr))",
    gap: space["4"],
    maxWidth: "56rem",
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
  groups: { display: "grid", gap: space["5"] },
  persona: { display: "grid", gap: space["1"] },
  notes: { display: "grid", gap: space["2"] },
});

// ---- Overview ------------------------------------------------------------

/**
 * Every current invite, by where it stands now, in the order an invite
 * moves: each row counts once. Then how email invitations arrived and who
 * came back.
 */
const Overview = ({
  rows,
  expired,
}: {
  rows: readonly LabRow[];
  expired: number;
}) => {
  const counts = statusCounts(rows);
  const linked = rows.length - counts.emailed;
  return (
    <PagePart
      title="Overview"
      description="All current invitations across email and personal links."
    >
      <StatGroup aria-label="Interview overview" columns={3}>
        <Stat
          label="Invites"
          value={String(rows.length)}
          change={`${counts.emailed} emailed · ${linked} personal ${plural(linked, "link", "links")}`}
        />
        <Stat
          label="Not started"
          value={String(counts.invited + counts.opened)}
          change={`${counts.opened} opened link`}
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
              ? "No email invites"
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
      {expired === 0 ? null : (
        <PartNote>
          {`Scores, reviews, and measurements below also include ${expired} expired completed ${plural(expired, "interview", "interviews")} kept only as anonymous statistics. Completion rates count only current interviews that started.`}
        </PartNote>
      )}
    </PagePart>
  );
};

// ---- One group's figures ------------------------------------------------

const goodFigure = (
  label: string,
  dimension: keyof Summary["good"]
): Figure => [
  label,
  ({ good, reviewed }) => outOf(good[dimension], reviewed, "No reviews"),
];
const factsFigure: Figure = [
  "Facts per interview",
  ({ facts }) => ({ value: facts === null ? "None yet" : facts.toFixed(1) }),
];

// The figures the comparison shows too, in its words, grouped by the
// question each answers, then what only the variant matrix shows: how each
// review dimension went and the facts found.
const sectionsOf = (
  summary: Summary,
  showWeighted: boolean
): { title: string; figures: Figure[] }[] => [
  {
    title: "Participation",
    figures: [
      completedFigure,
      ...(summary.archived === 0 ? [] : [expiredFigure]),
      activeTimeFigure,
      ratingFigure,
    ],
  },
  {
    title: "Discovery",
    figures: [
      scoreFigure,
      ...(showWeighted ? [weightedFigure] : []),
      factsFigure,
    ],
  },
  {
    title: "Interview review",
    figures: [
      wellFigure,
      goodFigure("Good coverage", "coverage"),
      goodFigure("Good flow", "flow"),
      goodFigure("Good understanding", "understanding"),
      flaggedFigure,
    ],
  },
];

const cellsOf = (
  figures: readonly Figure[],
  summary: Summary
): (readonly [string, Cell])[] =>
  figures.map(([label, cell]) => [label, cell(summary)] as const);

// A persona's figures go on with the role-play estimates; own work has no
// role to play. Whether a figure shows is the group's choice, so every
// column of the matrix lists the same ones in the same place.
const Figures = ({
  rows,
  label,
  showRoleReview,
  showWeighted,
}: {
  rows: readonly Outcome[];
  label: string;
  showRoleReview: boolean;
  showWeighted: boolean;
}) => {
  const summary = summarize(rows);
  return (
    <div {...stylex.props(styles.groups)}>
      {sectionsOf(summary, showWeighted).map(({ title, figures }) => (
        <FigureGroup
          key={title}
          title={title}
          label={`${label}, ${title}`}
          figures={cellsOf(figures, summary)}
        />
      ))}
      {showRoleReview
        ? roleRows.map(({ title, measures }) => (
            <FigureGroup
              key={title}
              title={title}
              label={`${label}, ${title}`}
              figures={cellsOf(measures, summary)}
            />
          ))
        : null}
    </div>
  );
};

const interviewCount = (count: number) =>
  `${count} ${plural(count, "interview", "interviews")}`;

const VariantColumn = ({
  variant,
  rows,
  showRoleReview,
  showWeighted,
}: {
  variant: PersonaVariant;
  rows: readonly Outcome[];
  showRoleReview: boolean;
  showWeighted: boolean;
}) => {
  const { label, cue } = variantWords[variant];
  return (
    <Card asChild fullHeight>
      <section aria-label={`${label} variant`}>
        <CardHeader>
          <CardTitle>{label}</CardTitle>
          <CardDescription>{cue}</CardDescription>
          <CardAction>
            <Badge variant="secondary" size="sm">
              {interviewCount(rows.length)}
            </Badge>
          </CardAction>
        </CardHeader>
        <CardContent>
          <Figures
            rows={rows}
            label={`${label} results`}
            showRoleReview={showRoleReview}
            showWeighted={showWeighted}
          />
        </CardContent>
      </section>
    </Card>
  );
};

// ---- Results by variant -------------------------------------------------

// Start from the latest interview's persona revision and version, so the
// page opens on the results people are most likely looking for.
const firstChoice = (data: ResearchData, outcomes: readonly Outcome[]) => {
  const latest = outcomes
    .toSorted((a, b) => b.createdAt - a.createdAt)
    .find((row) => row.persona !== undefined);
  const [newest] = personasOf(data.personas);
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
      newest === undefined
        ? ownWork
        : `${newest.current.id}:${newest.current.version}`,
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
  const showWeighted = summarize(used).weightedScored > 0;
  const played = showRoleReview
    ? used.filter((row) => playsRole(row, role))
    : used;
  const note = roleNote(used, role);
  const byVariant = personaVariants.map((variant) => ({
    variant,
    rows: played.filter((row) => row.persona?.variant === variant),
  }));
  return (
    <PagePart
      title="Results by variant"
      description="Pick one persona revision and one interviewer version. Figures are never combined across revisions or versions."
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
                  {`${shortRevisionLabel(option)}${option.archived ? " (archived)" : ""}`}
                </NativeSelectOption>
              ))
            )}
            <NativeSelectOption value={ownWork}>
              {ownWorkLabel}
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
        <Card asChild>
          <section
            aria-label="Own work results"
            {...stylex.props(styles.single)}
          >
            <CardHeader>
              <CardTitle>Own work</CardTitle>
              <CardDescription>
                Participants talk about their real work, with no assigned
                persona.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Figures
                rows={forVersion.filter((row) => row.persona === undefined)}
                label="Own work results"
                showRoleReview={false}
                showWeighted={false}
              />
            </CardContent>
          </section>
        </Card>
      ) : (
        <>
          <Card variant="outline" size="sm">
            <CardHeader>
              <CardTitle>{revisionLabel(revision)}</CardTitle>
              <CardDescription>
                All three variants share this exact persona data. Only the
                participant’s speaking style changes.
              </CardDescription>
              <CardAction>
                <Link to="/research/personas" search={{ persona: revision.id }}>
                  View persona
                </Link>
              </CardAction>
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
                  {`${revision.facts.length} ${plural(revision.facts.length, "fact", "facts")} · created ${formatDate(new Date(revision.createdAt).toISOString())}${revision.archived ? " · archived" : ""}`}
                </PartNote>
              </div>
            </CardContent>
          </Card>
          {used.length === 0 ? (
            <EmptyPart>
              {`No interviews for ${revisionLabel(revision)} with ${version || "this version"} yet.`}
            </EmptyPart>
          ) : (
            <ScoreChart
              label="Average raw score by variant"
              bars={byVariant.map(({ variant, rows }) => {
                const { score, scored } = summarize(rows);
                return { name: variantWords[variant].label, score, scored };
              })}
            />
          )}
          <div {...stylex.props(styles.matrix)}>
            {byVariant.map(({ variant, rows }) => (
              <VariantColumn
                key={variant}
                variant={variant}
                showRoleReview={showRoleReview}
                showWeighted={showWeighted}
                rows={rows}
              />
            ))}
          </div>
          {showRoleReview ? (
            <div {...stylex.props(styles.notes)}>
              {note === null ? null : <PartNote>{note}</PartNote>}
              <PartNote>{estimateNote}</PartNote>
            </div>
          ) : null}
        </>
      )}
    </PagePart>
  );
};

export const ResultsPage = ({ loaded }: { loaded: Loaded }) => (
  <ResearchLoad loaded={loaded} title="Interviews">
    {(data) => {
      const outcomes = outcomesOf(data);
      return (
        <ResearchPage
          title="Interviews"
          description="Compare how interviewer versions perform across personas, behavior variants, and live conversations."
          paused={data.settings.paused}
        >
          <Overview rows={data.rows} expired={data.benchmarks.length} />
          <Results data={data} outcomes={outcomes} />
          <ConversationComparison rows={outcomes} />
        </ResearchPage>
      );
    }}
  </ResearchLoad>
);
