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
import { Heading } from "@grasp-os/ui/components/heading";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactElement, ReactNode } from "react";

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
import type { LinkedStage } from "./interviews.tsx";
import type { Loaded, ResearchData } from "./load.ts";
import { ResearchLoad, ResearchPage } from "./page.tsx";
import {
  AboutFigures,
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
  // Email outcomes as the stages' legend draws them: a name, a count,
  // what it means, and a link where there is something to do.
  emails: { display: "grid", gap: space["3"], minWidth: 0 },
  titled: {
    display: "flex",
    alignItems: "center",
    columnGap: space["1"],
    minWidth: 0,
  },
  outcomes: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 9rem), 1fr))",
    gap: space["4"],
    margin: 0,
  },
  outcome: { display: "grid", alignContent: "start", gap: space["1"] },
  outcomeTerm: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  outcomeValue: {
    margin: 0,
    fontSize: font.textLg,
    lineHeight: font.textLgLine,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    color: colors.foreground,
  },
  outcomeDetail: {
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  outcomeLink: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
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
  "Sent means the email service accepted the message; we can’t tell whether it reached the inbox. An unconfirmed email may still arrive, so check with the recipient before resending. A repeat invitation went to an address that already had an unexpired invitation: each one counts, so one person can count more than once.";

/**
 * A link to All interviews showing just one stage, given by the page, so
 * the overview also draws outside a router: the element to draw as a
 * link, holding `words`.
 */
export type StageLink = (stage: LinkedStage, words: string) => ReactElement;

/** One email outcome: its name, its count, what it means, where to act. */
interface EmailOutcome {
  term: string;
  value: string;
  detail: string;
  link?: ReactNode;
}

/**
 * How the email invitations went, laid out as the stages above: sent of
 * all of them, then only the outcomes that need a look, each with a link
 * to the invitations still to check or resend, then how many invitations
 * went to an address already invited.
 */
const EmailOutcomes = ({
  rows,
  counts,
  stageLink,
}: {
  rows: readonly LabRow[];
  counts: ReturnType<typeof statusCounts>;
  stageLink: StageLink | undefined;
}) => {
  const { emailed } = counts;
  // Only invitations still unopened: one opened since needs nothing.
  const toCheck = rows.filter(unconfirmedEmail).length;
  const toResend = rows.filter(failedEmail).length;
  const linkTo = (stage: LinkedStage, count: number, state: string) =>
    stageLink === undefined || count === 0 ? undefined : (
      <TextLink asChild variant="plain">
        {stageLink(
          stage,
          `Review ${count} ${state} ${plural(count, "email", "emails")}`
        )}
      </TextLink>
    );
  const outcomes: EmailOutcome[] = [
    {
      term: "Sent",
      value: `${counts.sent} of ${emailed}`,
      detail: "Accepted by the email service",
    },
    ...(counts.pending === 0
      ? []
      : [
          {
            term: "Pending",
            value: String(counts.pending),
            detail: "Being handed to the email service",
          },
        ]),
    ...(counts.unconfirmed === 0
      ? []
      : [
          {
            term: "Unconfirmed",
            value: String(counts.unconfirmed),
            detail: "May still arrive",
            link: linkTo("email-unconfirmed", toCheck, "unconfirmed"),
          },
        ]),
    ...(counts.failed === 0
      ? []
      : [
          {
            term: "Failed",
            value: String(counts.failed),
            detail: "Never sent",
            link: linkTo("email-failed", toResend, "failed"),
          },
        ]),
    {
      term: "Repeat invitations",
      value: `${counts.returning} of ${emailed}`,
      detail: "To an address already invited",
    },
  ];
  return (
    <div {...stylex.props(styles.emails)}>
      <div {...stylex.props(styles.titled)}>
        <Heading level={4} size="2xs">
          Email invitations
        </Heading>
        <AboutFigures title="Email invitations" about={emailAbout} />
      </div>
      <dl aria-label="Email invitations" {...stylex.props(styles.outcomes)}>
        {outcomes.map(({ term, value, detail, link }) => (
          <div key={term} {...stylex.props(styles.outcome)}>
            <dt {...stylex.props(styles.outcomeTerm)}>{term}</dt>
            <dd {...stylex.props(styles.outcomeValue)}>{value}</dd>
            <dd {...stylex.props(styles.outcomeDetail)}>{detail}</dd>
            {link === undefined ? null : (
              <dd {...stylex.props(styles.outcomeLink)}>{link}</dd>
            )}
          </div>
        ))}
      </dl>
    </div>
  );
};

/**
 * Every current invitation: how many people started and finished, then
 * each stage an invitation can be in, furthest along first, in the
 * interview list's words, so the stages add up to all invitations. Then
 * the email invitations, when there are any: how each went, and how many
 * went to an address that already had one (repeat invitations). With
 * `stageLink`, a way into the interviews in progress and to the emails
 * that need a look.
 */
export const Overview = ({
  rows,
  expired,
  stageLink,
}: {
  rows: readonly LabRow[];
  expired: number;
  stageLink?: StageLink;
}) => {
  const counts = statusCounts(rows);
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
      action={
        stageLink === undefined || counts.started === 0 ? undefined : (
          <Button asChild variant="outline" size="sm">
            {stageLink("started", `View ${counts.started} in progress`)}
          </Button>
        )
      }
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
      {counts.emailed === 0 ? null : (
        <EmailOutcomes rows={rows} counts={counts} stageLink={stageLink} />
      )}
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
      title={persona === ownWork ? "Own work results" : "Results by variant"}
      description={
        persona === ownWork
          ? "See how one version performed when participants described their own work."
          : "Compare the three ways participants played the same persona. Each version and revision is counted separately."
      }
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
                label: `${revisionLabel(option)}${option.archived ? " (archived)" : ""}`,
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
      {revision === undefined && persona !== ownWork ? (
        <EmptyPart>
          This persona revision is no longer listed. Choose another revision to
          see its results.
        </EmptyPart>
      ) : null}
      {persona === ownWork ? (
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
      ) : null}
      {revision === undefined ? null : (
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
              <AlertTitle>Read with care</AlertTitle>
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

/** All interviews, showing just `stage`. */
const interviewsAt: StageLink = (stage, words) => (
  <Link to="/research/interviews" search={{ stage }}>
    {words}
  </Link>
);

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
          <Overview
            rows={data.rows}
            expired={data.benchmarks.length}
            stageLink={interviewsAt}
          />
          <Tabs defaultValue="one" keepMounted>
            <TabsList aria-label="Interview results">
              <TabsTrigger value="one">One version</TabsTrigger>
              <TabsTrigger value="compare">Compare versions</TabsTrigger>
            </TabsList>
            <TabsContent value="one">
              <Results data={data} outcomes={outcomes} />
            </TabsContent>
            <TabsContent value="compare">
              <ConversationComparison
                rows={outcomes}
                added={data.interviewers.map(({ label }) => label)}
              />
            </TabsContent>
          </Tabs>
        </ResearchPage>
      );
    }}
  </ResearchLoad>
);
