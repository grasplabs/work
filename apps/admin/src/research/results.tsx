/**
 * Research's results, in the order staff ask: where every invite stands,
 * then how one persona revision went with one interviewer version, its
 * three variants side by side, then every version compared. Results are
 * never combined across revisions or versions: the person picks exactly
 * one of each, and every figure says how many interviews it rests on.
 */
import type { LabRow } from "@grasp-os/shared/interview-lab";
import { personaVariants } from "@grasp-os/shared/interview-lab";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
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
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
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
import type { Cell, Figure, MeasureGroup } from "./comparison.ts";
import { ConversationComparison } from "./conversation.tsx";
import type { Loaded, ResearchData } from "./load.ts";
import { ResearchLoad, ResearchPage } from "./page.tsx";
import { FigureGroup, FigureMatrix, ScoreChart } from "./result-parts.tsx";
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
  single: { maxWidth: "32rem" },
  groups: { display: "grid", gap: space["5"] },
  persona: { display: "grid", gap: space["2"] },
  notes: { display: "grid", gap: space["2"] },
  // Each variant's name, then its cue: a column of names on a wide card,
  // the cue under its name on a phone.
  cues: {
    display: "grid",
    gridTemplateColumns: {
      default: "max-content minmax(0, 1fr)",
      "@media (width < 40rem)": "minmax(0, 1fr)",
    },
    columnGap: space["4"],
    rowGap: space["1"],
    margin: 0,
  },
  cue: { display: "contents" },
  cueName: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  cueText: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
});

// ---- Overview ------------------------------------------------------------

/**
 * Every current invite by the stage it has reached, in the order an invite
 * moves, so the stages add up to all invites. Then the email invitations:
 * how many the mail service accepted, and how many went to an address that
 * already had an open invite.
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
  const ofInvites = (count: number) =>
    rows.length === 0
      ? "No invites yet"
      : `${formatPercent(count / rows.length)} of invites`;
  return (
    <PagePart
      title="Overview"
      description="Every current invitation, by email or personal link, at the stage it has reached. Each counts once."
    >
      <StatGroup aria-label="Interview overview" columns={3}>
        <Stat
          label="Invites"
          value={String(rows.length)}
          change={`${counts.emailed} by email · ${linked} personal ${plural(linked, "link", "links")}`}
        />
        <Stat
          label="Invited"
          value={String(counts.invited)}
          change="Link not opened yet"
        />
        <Stat
          label="Opened"
          value={String(counts.opened)}
          change="Not started yet"
        />
        <Stat
          label="In progress"
          value={String(counts.started)}
          change="Started, not completed"
        />
        <Stat
          label="Completed"
          value={String(counts.completed)}
          change={ofInvites(counts.completed)}
        />
        <Stat
          label="Revoked"
          value={String(counts.revoked)}
          change="Link no longer works"
        />
      </StatGroup>
      <StatGroup aria-label="Email invitations" columns={2}>
        <Stat
          label="Emails sent"
          value={String(counts.sent)}
          change={
            counts.emailed === 0
              ? "No email invites"
              : `of ${counts.emailed} · ${counts.pending} pending · ${counts.failed} failed`
          }
          variant={counts.failed > 0 ? "warning" : "default"}
        />
        <Stat
          label="Returning participants"
          value={String(counts.returning)}
          change={
            counts.emailed === 0
              ? "No email invites"
              : "Address already had an open invite"
          }
        />
      </StatGroup>
      <div {...stylex.props(styles.notes)}>
        <PartNote>
          Sent means the mail service accepted the email. Whether it reached the
          inbox is not known.
        </PartNote>
        {expired === 0 ? null : (
          <PartNote>
            {`Scores, reviews, and measurements below also include ${expired} expired completed ${plural(expired, "interview", "interviews")} kept only as anonymous statistics. Completion rates count only current interviews that started.`}
          </PartNote>
        )}
      </div>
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
  showExpired: boolean,
  showWeighted: boolean
): { title: string; figures: Figure[] }[] => [
  {
    title: "Participation",
    figures: [
      completedFigure,
      ...(showExpired ? [expiredFigure] : []),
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

/**
 * The same figures for each group of interviews, a cell each: whether a
 * figure shows is the groups' choice together, so every column lists the
 * same ones on the same line.
 */
const measureGroupsOf = (
  summaries: readonly Summary[],
  showRoleReview: boolean,
  showWeighted: boolean
): MeasureGroup[] =>
  [
    ...sectionsOf(
      summaries.some(({ archived }) => archived > 0),
      showWeighted
    ),
    ...(showRoleReview
      ? roleRows.map(({ title, measures }) => ({ title, figures: measures }))
      : []),
  ].map(({ title, figures }) => ({
    title,
    measures: figures.map(([label, cell]) => ({
      label,
      cells: summaries.map(cell),
    })),
  }));

/** Own work's figures: one group of interviews, so lists rather than a matrix. */
const OwnWorkFigures = ({ rows }: { rows: readonly Outcome[] }) => {
  const summary = summarize(rows);
  return (
    <div {...stylex.props(styles.groups)}>
      {sectionsOf(summary.archived > 0, false).map(({ title, figures }) => (
        <FigureGroup
          key={title}
          title={title}
          label={`Own work results, ${title}`}
          figures={cellsOf(figures, summary)}
        />
      ))}
    </div>
  );
};

const interviewCount = (count: number) =>
  `${count} ${plural(count, "interview", "interviews")}`;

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
  const byVariant = personaVariants.map((variant) => {
    const rows = played.filter((row) => row.persona?.variant === variant);
    return { variant, rows, summary: summarize(rows) };
  });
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
              <OwnWorkFigures
                rows={forVersion.filter((row) => row.persona === undefined)}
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
                {[
                  revision.title,
                  revision.company,
                  revision.team,
                  kindWords[revision.kind],
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </CardDescription>
              <CardAction>
                <Link
                  to="/research/personas"
                  search={{ persona: revision.id, revision: revision.version }}
                >
                  View persona
                </Link>
              </CardAction>
            </CardHeader>
            <CardContent>
              <div {...stylex.props(styles.persona)}>
                <PartNote>
                  {`${revision.facts.length} ${plural(revision.facts.length, "fact", "facts")} · created ${formatDate(new Date(revision.createdAt).toISOString())}${revision.archived ? " · archived" : ""}`}
                </PartNote>
                <Text size="sm">
                  All three variants share this exact persona data. Only the
                  participant’s speaking style changes:
                </Text>
                <dl {...stylex.props(styles.cues)}>
                  {personaVariants.map((variant) => (
                    <div key={variant} {...stylex.props(styles.cue)}>
                      <dt {...stylex.props(styles.cueName)}>
                        {variantWords[variant].label}
                      </dt>
                      <dd {...stylex.props(styles.cueText)}>
                        {variantWords[variant].cue}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            </CardContent>
          </Card>
          {note === null ? null : (
            <Alert variant="info">
              <AlertTitle>Read these figures with care</AlertTitle>
              <AlertDescription>{note}</AlertDescription>
            </Alert>
          )}
          {used.length === 0 ? (
            <EmptyPart>
              {`No interviews for ${revisionLabel(revision)} with ${version || "this version"} yet.`}
            </EmptyPart>
          ) : (
            <>
              <ScoreChart
                label="Average raw score by variant"
                bars={byVariant.map(({ variant, summary }) => ({
                  name: variantWords[variant].label,
                  score: summary.score,
                  scored: summary.scored,
                }))}
              />
              <FigureMatrix
                caption={`Variants of ${revisionLabel(revision)} with ${version}. Under each figure, what it rests on.`}
                columns={byVariant.map(({ variant, rows }) => ({
                  name: variantWords[variant].label,
                  detail: interviewCount(rows.length),
                }))}
                groups={measureGroupsOf(
                  byVariant.map(({ summary }) => summary),
                  showRoleReview,
                  showWeighted
                )}
              />
              {showRoleReview ? <PartNote>{estimateNote}</PartNote> : null}
            </>
          )}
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
