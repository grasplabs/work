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
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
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
  aiReviewTitle,
  completedFigure,
  expiredFigure,
  flaggedFigure,
  gradeFigures,
  groupAbout,
  notesFigure,
  playsRole,
  ratingFigure,
  roleItems,
  roleNote,
  roleRows,
  sampleKey,
  scoreFigure,
  weightedFigure,
  wellFigure,
} from "./comparison.ts";
import type { Cell, Figure, MeasureGroup } from "./comparison.ts";
import { ConversationComparison } from "./conversation.tsx";
import type { Loaded, ResearchData } from "./load.ts";
import { ResearchLoad, ResearchPage } from "./page.tsx";
import {
  ChoiceField,
  ComboboxField,
  FigureGroup,
  FigureMatrix,
  PartsChart,
  ScoreChart,
} from "./result-parts.tsx";
import type { PartTone, WholePart } from "./result-parts.tsx";
import { failedEmail, statusWords, unconfirmedEmail } from "./status.tsx";
import { outcomesOf, statusCounts, summarize } from "./summary.ts";
import type { Outcome, Summary } from "./summary.ts";
import {
  anyValue,
  kindWords,
  ownWork,
  ownWorkLabel,
  personasOf,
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
  emails: { display: "grid", gap: space["2"], maxWidth: "32rem" },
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

const emailAbout =
  "Sent means the email service accepted the message. We can’t tell whether it reached the inbox. An unconfirmed email may still arrive. Check with the recipient before resending. Repeat invitations count each invite to an address that already had an unexpired invitation on file.";

/**
 * How the email invitations went, in one list: sent of all of them, then
 * only the outcomes that need a look, and how many went to an address
 * that already had an invitation.
 */
const EmailOutcomes = ({
  counts,
}: {
  counts: ReturnType<typeof statusCounts>;
}) => {
  const { emailed } = counts;
  const outcomes = [
    ["Pending", counts.pending, "Being handed to the email service"],
    ["Unconfirmed", counts.unconfirmed, "May still arrive: check first"],
    ["Failed", counts.failed, "Never sent"],
  ] as const;
  return (
    <div {...stylex.props(styles.emails)}>
      <FigureGroup
        title="Email invitations"
        about={emailAbout}
        label="Email invitations"
        figures={[
          [
            "Sent",
            {
              value: `${counts.sent} of ${emailed}`,
              basis: "accepted by the email service",
            },
          ],
          ...outcomes
            .filter(([, count]) => count > 0)
            .map(
              ([term, count, basis]) =>
                [term, { value: String(count), basis }] as const
            ),
          [
            "Repeat invitations",
            {
              value: `${counts.returning} of ${emailed}`,
              basis: "address already had an invitation",
            },
          ],
        ]}
      />
    </div>
  );
};

/**
 * Every current invitation: how many people started and finished, then
 * each stage an invitation can be in, furthest along first, in the
 * interview list's words, so the stages add up to all invitations. Then
 * the email invitations, when there are any: how each went, and how many
 * went to an address that already had one (repeat invitations).
 */
export const Overview = ({
  rows,
  expired,
}: {
  rows: readonly LabRow[];
  expired: number;
}) => {
  const counts = statusCounts(rows);
  const followUp = [
    ...(rows.some(failedEmail) ? ["Email failed"] : []),
    ...(rows.some(unconfirmedEmail) ? ["Email unconfirmed"] : []),
  ];
  const total = rows.length;
  const linked = total - counts.emailed;
  const started = counts.started + counts.completed;
  const stage = (
    status: LabRow["status"],
    detail: string,
    tone: PartTone
  ): WholePart => ({
    name: statusWords(status),
    count: counts[status],
    detail,
    tone,
  });
  return (
    <PagePart
      title="Overview"
      description="How many invitations led to a completed interview, and where the rest stand."
    >
      <StatGroup aria-label="Interview overview" columns={3}>
        <Stat
          label="Invitations"
          value={String(total)}
          change={`${counts.emailed} by email · ${linked} personal ${plural(linked, "link", "links")}`}
        />
        <Stat
          label="Started"
          value={String(started)}
          change={
            total === 0
              ? "No invitations yet"
              : `${formatPercent(started / total)} of ${total} invitations`
          }
        />
        <Stat
          label="Completed"
          value={String(counts.completed)}
          change={
            total === 0
              ? "No invitations yet"
              : `${formatPercent(counts.completed / total)} of ${total} invitations${started === 0 ? "" : ` · ${formatPercent(counts.completed / started)} of started`}`
          }
          variant={counts.completed > 0 ? "success" : "default"}
        />
      </StatGroup>
      {total === 0 ? null : (
        <PartsChart
          title="Where every invitation stands"
          scale="Each invitation appears in its current stage."
          label="Invitations by stage"
          total={total}
          parts={[
            stage("completed", "Finished the interview", "done"),
            stage("started", "Still underway", "going"),
            stage("opened", "Waiting to start", "begun"),
            stage("invited", "Link not opened yet", "waiting"),
            stage(
              "revoked",
              counts.revokedCompleted === 0
                ? "Link no longer works"
                : `Link no longer works · ${counts.revokedCompleted} completed first`,
              "stopped"
            ),
          ]}
        />
      )}
      {counts.emailed === 0 ? null : <EmailOutcomes counts={counts} />}
      {followUp.length > 0 ? (
        <PartNote>{`Filter All interviews by ${followUp.join(" or ")} to check unopened invitations.`}</PartNote>
      ) : null}
      {rows.some((row) => row.awaitingChoice) || expired > 0 ? (
        <div {...stylex.props(styles.notes)}>
          {rows.some((row) => row.awaitingChoice) ? (
            <PartNote>
              Invitations count here immediately. They enter comparisons once
              participants confirm their language and role.
            </PartNote>
          ) : null}
          {expired === 0 ? null : (
            <PartNote>
              {`Scores, reviews, and measurements below also include ${expired} expired completed ${plural(expired, "interview", "interviews")} kept only as anonymous statistics. Completion rates count only current interviews that started.`}
            </PartNote>
          )}
        </div>
      ) : null}
    </PagePart>
  );
};

// ---- One group's figures ------------------------------------------------

// The figures the comparison shows too, in its words, grouped by the
// question each answers, then what only the variant matrix shows: how the
// AI review graded each part and the notes read back.
const sectionsOf = (
  showExpired: boolean,
  showWeighted: boolean
): { title: string; about: string; figures: Figure[] }[] => [
  {
    title: "Participation",
    about: groupAbout.participation,
    figures: [
      completedFigure,
      ...(showExpired ? [expiredFigure] : []),
      activeTimeFigure,
      ratingFigure,
    ],
  },
  {
    title: "Discovery",
    about: groupAbout.discovery,
    figures: [
      scoreFigure,
      ...(showWeighted ? [weightedFigure] : []),
      notesFigure,
    ],
  },
  {
    title: aiReviewTitle,
    about: groupAbout.review,
    figures: [wellFigure, ...gradeFigures, flaggedFigure],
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
      ? roleRows.map(({ title, about, measures }) => ({
          title,
          about,
          figures: measures,
        }))
      : []),
  ].map(({ title, about, figures }) => ({
    title,
    about,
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
      {sectionsOf(summary.archived > 0, false).map(
        ({ title, about, figures }) => (
          <FigureGroup
            key={title}
            title={title}
            about={about}
            label={`Own work results, ${title}`}
            figures={cellsOf(figures, summary)}
          />
        )
      )}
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
  const used = new Set(outcomes.map((row) => row.version));
  const versions = data.interviewers
    .filter(({ label, archivedAt }) => used.has(label) || archivedAt === null)
    .map(({ label }) => label);
  const known = new Set(versions);
  versions.push(
    ...[...used]
      .filter((label) => !known.has(label))
      .toSorted((a, b) => a.localeCompare(b, "en", { numeric: true }))
  );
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
    version: data.versions[0] ?? versions[0] ?? "",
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
  const note = roleNote(used, role, `with ${version}`);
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
        <ComboboxField
          label="Persona revision"
          name="results-persona"
          search="revisions"
          missing="Revision no longer listed"
          value={persona}
          onChange={(value) => {
            setPersona(value);
            setRole(anyValue);
          }}
          items={[
            ...personasOf(data.personas).flatMap(({ history }) =>
              history.map((option) => ({
                value: `${option.id}:${option.version}`,
                label: `${shortRevisionLabel(option)}${option.archived ? " (archived)" : ""}`,
              }))
            ),
            { value: ownWork, label: ownWorkLabel },
          ]}
        />
        <ComboboxField
          label="Interviewer version"
          name="results-version"
          search="versions"
          value={version}
          disabled={start.versions.length === 0}
          onChange={(value) => {
            setVersion(value);
            setRole(anyValue);
          }}
          items={start.versions.map((option) => ({
            value: option,
            label: option,
          }))}
        />
        {showRoleReview ? (
          <ChoiceField
            label="Role play"
            name="results-role"
            value={role}
            onChange={setRole}
            items={roleItems}
          />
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
                <Button asChild variant="outline" size="sm">
                  <Link
                    to="/research/personas"
                    search={{
                      persona: revision.id,
                      revision: revision.version,
                    }}
                  >
                    View persona
                  </Link>
                </Button>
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
                caption={`Variants of ${revisionLabel(revision)} with ${version}.`}
                sampleKey={sampleKey({ persona: true, timing: false })}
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
          description="See how interviews are going and compare versions of Stephen."
          paused={data.settings.paused}
        >
          <Overview rows={data.rows} expired={data.benchmarks.length} />
          <Results data={data} outcomes={outcomes} />
          <ConversationComparison
            rows={outcomes}
            added={data.interviewers.map(({ label }) => label)}
          />
        </ResearchPage>
      );
    }}
  </ResearchLoad>
);
