/**
 * One interview for staff: where it stands and what can be done with it
 * first, then what it found (the participant's feedback, the persona's
 * results and the reviews), its recording and measurements, and the
 * transcript with staff notes. Beside it: the timeline, the persona it was
 * pinned to, notes on the whole interview, its details and who read it.
 */
import type { LabDetail } from "@grasp-os/shared/interview-lab";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@grasp-os/ui/components/accordion";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import {
  Meter,
  MeterLabel,
  MeterValue,
} from "@grasp-os/ui/components/progress";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Stepper } from "@grasp-os/ui/components/stepper";
import type { StepperStep } from "@grasp-os/ui/components/stepper";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import { colors, media, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { formatTime } from "../admin/format.ts";
import { PagePart, PartNote } from "../admin/page-part.tsx";
import { AdminPage } from "../admin/page.tsx";
import {
  duration,
  formatList,
  plural,
  reviewProblemWords,
} from "../admin/words.ts";
import { AddNote, DeleteInterview, Resend, RevokeLink } from "./actions.tsx";
import type { DetailProps } from "./actions.tsx";
import { ConversationDetails } from "./conversation.tsx";
import { requestLab } from "./manage.ts";
import { researchCrumb } from "./page.tsx";
import { guidesOf, PersonaFacts } from "./persona-facts.tsx";
import { RoleReviewPart } from "./role-review.tsx";
import { Delivery, Status } from "./status.tsx";
import { kindWords, languages, revisionLabel, variantWords } from "./words.ts";

const styles = stylex.create({
  layout: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.xl]: "minmax(0, 1fr) minmax(18rem, 22rem)",
    },
    alignItems: "start",
    columnGap: space["12"],
    rowGap: space["10"],
  },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: space["10"],
    minWidth: 0,
  },
  aside: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    minWidth: 0,
  },
  band: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: space["4"],
  },
  standing: {
    display: "grid",
    gap: space["2"],
    minWidth: 0,
    flexBasis: "24rem",
    flexGrow: 1,
  },
  row: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space["2"],
  },
  stack: { display: "grid", gap: space["3"], minWidth: 0 },
  lists: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 16rem), 1fr))",
    gap: space["6"],
  },
  line: {
    display: "grid",
    gap: space["1"],
    padding: space["3"],
    borderRadius: radius.md,
    scrollMarginBlock: space["6"],
    outlineColor: colors.ring,
    outlineOffset: 2,
    outlineWidth: 2,
    outlineStyle: { default: "none", ":focus": "solid" },
  },
  participant: { backgroundColor: colors.muted },
  speaker: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  note: {
    display: "grid",
    gap: space["1"],
    paddingInlineStart: space["3"],
    borderInlineStartWidth: 2,
    borderInlineStartColor: colors.border,
    borderInlineStartStyle: "solid",
    marginBlockStart: space["2"],
  },
  suggestion: { borderInlineStartColor: colors.mint },
  finding: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "baseline",
    gap: space["3"],
  },
  figure: { fontVariantNumeric: "tabular-nums" },
  words: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
});

const utc = (at: number) => `${formatTime(new Date(at))} UTC`;

const reviewStates = {
  pending: "Review is in progress. Refresh in a moment.",
  unavailable: "No automated review is available for this interview.",
  failed:
    "Automated review failed. Run it again to generate grades and suggestions.",
  ready: "No grades available.",
};
const tones = {
  good: "success",
  mixed: "warning",
  poor: "destructive",
} as const;
const gradeWords = { good: "Good", mixed: "Mixed", poor: "Poor" } as const;
const dimensions = [
  ["coverage", "Coverage"],
  ["flow", "Flow"],
  ["understanding", "Understanding"],
] as const;

const jumpTo = (index: number) => {
  const line = document.querySelector<HTMLElement>(`#line-${index}`);
  line?.focus();
  line?.scrollIntoView({ block: "center" });
};

const QualityReview = ({ interview, refresh }: DetailProps) => {
  const { review, reviewStatus, findings } = interview;
  const [error, setError] = useState<string | null>(null);
  const retry = async () => {
    setError(null);
    const result = await requestLab({ action: "review", id: interview.id });
    if (result.type === "error") {
      setError(result.message);
      throw new Error(result.message);
    }
    refresh();
  };
  return (
    <PagePart
      id="quality-review"
      title="Quality review"
      description={
        interview.grader === null
          ? "Automated review of how Stephen interviewed, for staff only."
          : `Automated review of how Stephen interviewed, graded by ${interview.grader}.`
      }
      action={
        reviewStatus === "failed" || reviewStatus === "unavailable" ? (
          <Button variant="outline" size="sm" onClick={retry}>
            Run review again
          </Button>
        ) : null
      }
    >
      {review === null ? (
        <PartNote>
          {interview.completedAt === null
            ? "Automated review runs once the interview is completed."
            : reviewStates[reviewStatus]}
        </PartNote>
      ) : (
        <>
          <div {...stylex.props(styles.row)}>
            {dimensions.map(([dimension, label]) => (
              <Badge key={dimension} variant={tones[review[dimension]]}>
                {`${label}: ${gradeWords[review[dimension]]}`}
              </Badge>
            ))}
          </div>
          <PartNote>
            {review.problems.length === 0
              ? "No problems flagged."
              : `Flagged: ${formatList(
                  review.problems.map((problem) => reviewProblemWords[problem])
                )}.`}
          </PartNote>
        </>
      )}
      {error === null ? null : (
        <Alert variant="destructive">
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      )}
      {findings.length === 0 ? null : (
        <div {...stylex.props(styles.stack)}>
          <Text size="sm" weight="medium">
            {`${findings.length} ${plural(findings.length, "suggestion", "suggestions")} on the transcript`}
          </Text>
          {findings.map(({ line, suggestion }) => (
            <div
              key={`${line}-${suggestion}`}
              {...stylex.props(styles.finding)}
            >
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  jumpTo(line);
                }}
              >{`Line ${line + 1}`}</Button>
              <Text size="sm">{suggestion}</Text>
            </div>
          ))}
        </div>
      )}
    </PagePart>
  );
};

const Notes = ({ notes }: { notes: LabDetail["notes"] }) =>
  notes.map((note, position) => (
    <div
      key={`${note.author}-${note.at}-${position}`}
      {...stylex.props(styles.note)}
    >
      <Text size="xs" color="muted">
        <span {...stylex.props(styles.figure)}>
          {`${note.author} · ${utc(note.at)}`}
        </span>
      </Text>
      <Text size="sm">
        <span {...stylex.props(styles.words)}>{note.text}</span>
      </Text>
    </div>
  ));

const Transcript = ({ interview, refresh }: DetailProps) => {
  const lines = interview.progress?.lines ?? [];
  const notes = Map.groupBy(interview.notes, (note) => note.line);
  const suggestions = Map.groupBy(
    interview.findings,
    (finding) => finding.line
  );
  const turns = lines.map((line, index) => ({
    line,
    index,
    time: interview.lineTimes[index],
  }));
  return (
    <PagePart
      id="transcript"
      title="Transcript"
      description={
        lines.length === 0
          ? undefined
          : `${lines.length} ${plural(lines.length, "line", "lines")}. Select the comment icon beside any line to add a private staff note.`
      }
    >
      {lines.length === 0 ? (
        <PartNote>No conversation yet.</PartNote>
      ) : (
        <div {...stylex.props(styles.stack)}>
          {turns.map(({ line, index, time }) => (
            <div
              key={`line-${index}`}
              id={`line-${index}`}
              tabIndex={-1}
              {...stylex.props(
                styles.line,
                line.from === "person" && styles.participant
              )}
            >
              <div {...stylex.props(styles.speaker)}>
                <div {...stylex.props(styles.row)}>
                  <Text size="sm" weight="medium" color="default">
                    {line.from === "person" ? interview.name : "Stephen"}
                  </Text>
                  <Text size="xs" color="muted">
                    <span {...stylex.props(styles.figure)}>
                      {`Line ${index + 1}`}
                      {time === null || time === undefined
                        ? ""
                        : ` · ${new Date(time).toISOString().slice(11, 19)} UTC`}
                    </span>
                  </Text>
                </div>
                {line.removed ? null : (
                  <AddNote id={interview.id} line={index} refresh={refresh} />
                )}
              </div>
              <Text color={line.removed ? "muted" : "default"}>
                <span {...stylex.props(styles.words)}>
                  {line.removed ? "Line removed by participant" : line.text}
                </span>
              </Text>
              {line.file === undefined ? null : (
                <PartNote>{line.file}</PartNote>
              )}
              {(suggestions.get(index) ?? []).map(({ suggestion }) => (
                <div
                  key={suggestion}
                  {...stylex.props(styles.note, styles.suggestion)}
                >
                  <Text size="xs" color="muted">
                    Review suggestion
                  </Text>
                  <Text size="sm">{suggestion}</Text>
                </div>
              ))}
              <Notes notes={notes.get(index) ?? []} />
            </div>
          ))}
        </div>
      )}
    </PagePart>
  );
};

const Facts = ({ interview }: { interview: LabDetail }) => {
  const facts = interview.progress?.facts ?? [];
  return (
    <PagePart
      title="Facts and corrections"
      description={`${interview.facts} ${plural(interview.facts, "fact", "facts")} noted · ${interview.corrections} ${plural(interview.corrections, "correction", "corrections")} during read-back.`}
    >
      {facts.length === 0 ? (
        <PartNote>No facts recorded yet.</PartNote>
      ) : (
        <Accordion multiple>
          <AccordionItem value="facts">
            <AccordionTrigger>{`Show ${facts.length} ${plural(facts.length, "fact", "facts")}`}</AccordionTrigger>
            <AccordionContent>
              <ItemGroup separated>
                {facts.map((fact) => (
                  <Item key={fact.id} size="sm">
                    <ItemContent>
                      <ItemTitle>{fact.out ? "Removed" : fact.text}</ItemTitle>
                      <ItemDescription>
                        {[
                          fact.tag,
                          fact.pin === undefined ? "" : "Added in read-back",
                          !fact.out &&
                          fact.pin === undefined &&
                          interview.corrected.includes(fact.id)
                            ? "Corrected"
                            : "",
                          fact.agreed ? "Confirmed" : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                ))}
              </ItemGroup>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      )}
    </PagePart>
  );
};

const FactList = ({ facts }: { facts: string[] }) => (
  <ItemGroup separated>
    {facts.map((fact, index) => (
      <Item key={`${index}-${fact}`} size="sm">
        <ItemContent>
          <ItemTitle>{fact}</ItemTitle>
        </ItemContent>
      </Item>
    ))}
  </ItemGroup>
);

// The persona revision this interview was pinned to when it was created,
// and how its participant was asked to play it.
const Assignment = ({ interview }: { interview: LabDetail }) => {
  const { persona, personaVersion } = interview;
  if (persona === undefined) {
    return null;
  }
  const { label, cue } = variantWords[persona.variant];
  return (
    <PagePart
      title="Assigned persona"
      description={`${label} variant — ${cue}`}
      action={
        <Button asChild size="sm" variant="ghost">
          <Link to="/research/personas" search={{ persona: persona.id }}>
            View persona
          </Link>
        </Button>
      }
    >
      {personaVersion === undefined ? (
        <PartNote>
          {`${interview.personaName ?? "Persona"} · revision ${persona.version}`}
        </PartNote>
      ) : (
        <Accordion multiple>
          <AccordionItem value="persona">
            <AccordionTrigger>
              {[
                revisionLabel(personaVersion),
                [personaVersion.title, personaVersion.company]
                  .filter(Boolean)
                  .join(", "),
              ]
                .filter(Boolean)
                .join(" · ")}
            </AccordionTrigger>
            <AccordionContent>
              <div {...stylex.props(styles.stack)}>
                <Text size="sm" weight="medium">
                  Background
                </Text>
                <Text size="sm">
                  <span {...stylex.props(styles.words)}>
                    {personaVersion.background}
                  </span>
                </Text>
                <Text size="sm" weight="medium">
                  {`Facts · ${personaVersion.facts.length}`}
                </Text>
                <PersonaFacts persona={personaVersion} />
              </div>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      )}
    </PagePart>
  );
};

const AssessmentPart = ({ interview }: { interview: LabDetail }) => {
  const { assessment } = interview;
  if (assessment === undefined) {
    return null;
  }
  if (!interview.persona) {
    return assessment.suggestions.length > 0 ? (
      <PagePart title="Suggestions in participant’s report">
        <FactList facts={assessment.suggestions} />
      </PagePart>
    ) : null;
  }
  // Only revisions with fact depths are weighted; older ones keep the score.
  const weighted =
    assessment.weightedScore !== undefined ||
    (interview.personaVersion !== undefined &&
      guidesOf(interview.personaVersion) !== null);
  const found = assessment.discovered.length;
  const total = found + assessment.missed.length;
  const lists = [
    ["Found", assessment.discovered, "None found."],
    ["Missed", assessment.missed, "None missed."],
  ] as const;
  return (
    <PagePart
      title="Discovery results"
      description="Persona facts uncovered by Stephen and approved unchanged by the participant."
    >
      {assessment.pending ? (
        <PartNote>
          Scoring is in progress. Refresh in a moment to check.
        </PartNote>
      ) : (
        <>
          <StatGroup aria-label="Discovery results" columns={weighted ? 4 : 3}>
            <Stat
              label="Raw score"
              value={
                assessment.score === null
                  ? "No score"
                  : `${assessment.score} / 100`
              }
              change="Each fact 1×"
            />
            {weighted ? (
              <Stat
                label="Weighted score"
                value={
                  assessment.weightedScore === undefined
                    ? "No score"
                    : `${assessment.weightedScore} / 100`
                }
                change="Deeper facts weighted higher"
              />
            ) : null}
            <Stat label="Found" value={String(found)} />
            <Stat label="Missed" value={String(assessment.missed.length)} />
          </StatGroup>
          {total === 0 ? null : (
            <Meter
              value={found}
              max={total}
              getAriaValueText={() => `${found} of ${total} facts found`}
            >
              <MeterLabel>Persona facts found</MeterLabel>
              <MeterValue>{() => `${found} of ${total}`}</MeterValue>
            </Meter>
          )}
          <div {...stylex.props(styles.lists)}>
            {lists.map(([title, items, none]) => (
              <div key={title} {...stylex.props(styles.stack)}>
                <Text size="sm" weight="medium">
                  {`${title} · ${items.length}`}
                </Text>
                {items.length === 0 ? (
                  <PartNote>{none}</PartNote>
                ) : (
                  <FactList facts={items} />
                )}
              </div>
            ))}
          </div>
          <div {...stylex.props(styles.stack)}>
            <Text size="sm" weight="medium">
              Suggestions
            </Text>
            {assessment.suggestions.length === 0 ? (
              <PartNote>No suggestions.</PartNote>
            ) : (
              <FactList facts={assessment.suggestions} />
            )}
          </div>
        </>
      )}
    </PagePart>
  );
};

/** Where the interview stands, in one sentence, and when it goes. */
const standingOf = (interview: LabDetail): string => {
  const { name, status, delivery, email, consentAt } = interview;
  const ends =
    consentAt === null
      ? `Link expires ${utc(interview.expiresAt)} if not accepted.`
      : `Interview and any audio deleted by ${utc(interview.expiresAt)}.`;
  switch (status) {
    case "revoked": {
      return consentAt === null
        ? `Link revoked — ${name} can no longer open it. Invitation deleted by ${utc(interview.expiresAt)}.`
        : `Link revoked — ${name} can no longer continue. Staff can still read the interview until it is deleted by ${utc(interview.expiresAt)}.`;
    }
    case "invited": {
      if (email === undefined) {
        return `Personal link created. Waiting for ${name} to open it. ${ends}`;
      }
      if (delivery === "failed") {
        return `Invitation email couldn’t be delivered. Check the address and resend. ${ends}`;
      }
      return delivery === "pending"
        ? `Invitation email is on its way. ${ends}`
        : `Invitation sent. Waiting for ${name} to open it. ${ends}`;
    }
    case "opened": {
      return `${name} opened the link but hasn’t started yet. ${ends}`;
    }
    case "started": {
      return `Interview in progress. ${ends}`;
    }
    case "completed": {
      return interview.completedAt === null
        ? ends
        : `Completed ${utc(interview.completedAt)}. ${ends}`;
    }
    default: {
      return status satisfies never;
    }
  }
};

/** What can be done with the interview now, and where it stands. */
const Standing = ({ interview, refresh }: DetailProps) => (
  <Card variant="outline" padding="lg">
    <div {...stylex.props(styles.band)}>
      <div {...stylex.props(styles.standing)}>
        <div {...stylex.props(styles.row)}>
          <Status status={interview.status} />
          {/* Once the link is opened, the email evidently arrived. */}
          {interview.status === "invited" || interview.delivery === "failed" ? (
            <Delivery row={interview} />
          ) : null}
        </div>
        <Text size="sm" color="secondary">
          <span {...stylex.props(styles.figure)}>{standingOf(interview)}</span>
        </Text>
      </div>
      <div {...stylex.props(styles.row)}>
        {interview.email !== undefined && interview.status === "invited" ? (
          <Resend interview={interview} refresh={refresh} />
        ) : null}
        {interview.status === "revoked" ? null : (
          <RevokeLink interview={interview} refresh={refresh} />
        )}
        <DeleteInterview interview={interview} />
      </div>
    </div>
  </Card>
);

// The way through an interview: invited, agreed, completed, each with when.
// A revoked link stops it at the step it had reached.
const timelineOf = (
  interview: LabDetail
): { steps: StepperStep[]; at: number } => {
  const { status, consentAt, completedAt } = interview;
  const reached = [true, consentAt !== null, completedAt !== null];
  const at = reached.lastIndexOf(true) + 1;
  let agreed = "Not yet";
  if (consentAt !== null) {
    agreed = utc(consentAt);
  } else if (status === "opened") {
    agreed = "Opened the link, not agreed yet";
  }
  let completed = "Not yet";
  if (completedAt !== null) {
    completed = utc(completedAt);
  } else if (status === "started") {
    completed = "In progress";
  }
  const steps: StepperStep[] = [
    { label: "Invited", description: utc(interview.createdAt) },
    { label: "Agreed to take part", description: agreed },
    { label: "Completed", description: completed },
  ];
  const stopped = steps[at];
  if (status === "revoked" && stopped !== undefined) {
    steps[at] = { ...stopped, status: "error", description: "Link revoked" };
  }
  return { steps, at };
};

const Timeline = ({ interview }: { interview: LabDetail }) => {
  const { steps, at } = timelineOf(interview);
  let expiryNote = `Interview and any audio deleted by ${utc(interview.expiresAt)}`;
  if (interview.consentAt === null) {
    expiryNote =
      interview.status === "revoked"
        ? `Invitation deleted by ${utc(interview.expiresAt)}`
        : `Link expires ${utc(interview.expiresAt)}`;
  }
  return (
    <PagePart title="Timeline">
      <Stepper
        aria-label="Where this interview stands"
        orientation="vertical"
        steps={steps}
        value={at}
      />
      <PartNote>
        <span {...stylex.props(styles.figure)}>{expiryNote}</span>
      </PartNote>
    </PagePart>
  );
};

const detailItems = (interview: LabDetail): KeyValueItem[] =>
  [
    {
      id: "focus",
      label: "Interview focus",
      value: kindWords[interview.kind],
      group: "who",
    },
    { id: "company", label: "Company", value: interview.company, group: "who" },
    { id: "team", label: "Team", value: interview.team, group: "who" },
    { id: "title", label: "Job title", value: interview.title, group: "who" },
    {
      id: "language",
      label: "Language",
      value: languages[interview.locale],
      group: "how",
    },
    {
      id: "version",
      label: "Interviewer version",
      value: interview.version,
      group: "how",
    },
    {
      id: "consent",
      label: "Consent given",
      value:
        interview.consentAt === null ? "Not yet" : utc(interview.consentAt),
      group: "how",
    },
    {
      id: "build",
      label: "Build",
      value: interview.build,
      group: "run",
      mono: true,
    },
    {
      id: "agent",
      label: "Agent",
      value: interview.agent,
      group: "run",
      mono: true,
    },
  ].filter((item) => item.value !== "");

const Summary = ({ interview }: { interview: LabDetail }) => (
  <StatGroup aria-label="Interview summary" columns={4}>
    <Stat
      label="Facts"
      value={String(interview.facts)}
      change={`${interview.corrections} ${plural(interview.corrections, "correction", "corrections")}`}
    />
    <Stat
      label="Active time"
      value={
        interview.durationMs === 0
          ? "Not timed"
          : duration(interview.durationMs)
      }
    />
    <Stat label="Participant turns" value={String(interview.turns)} />
    <Stat
      label="Rating"
      value={interview.rating === null ? "Unrated" : `${interview.rating} / 5`}
    />
  </StatGroup>
);

export const InterviewDetail = ({ interview, refresh }: DetailProps) => {
  const notes = interview.notes.filter((note) => note.line === null);
  const agreed = interview.consentAt !== null;
  return (
    <AdminPage
      title={interview.name}
      parents={[
        researchCrumb,
        { label: "All interviews", to: "/research/interviews" },
      ]}
      description={[
        interview.email,
        interview.company,
        interview.version,
        "Private to Grasp staff",
      ]
        .filter(Boolean)
        .join(" · ")}
      action={
        <Button
          aria-label="Refresh interview"
          size="icon-sm"
          variant="ghost"
          onClick={refresh}
        >
          <Icon icon={RefreshCwIcon} />
        </Button>
      }
    >
      <div {...stylex.props(styles.layout)}>
        <div {...stylex.props(styles.column)}>
          <Standing interview={interview} refresh={refresh} />
          {agreed ? (
            <>
              <Summary interview={interview} />
              {interview.completedAt === null ? null : (
                <>
                  <PagePart title="Participant feedback">
                    {interview.feedback === null ? (
                      <PartNote>No written feedback.</PartNote>
                    ) : (
                      <Text>
                        <span {...stylex.props(styles.words)}>
                          {interview.feedback}
                        </span>
                      </Text>
                    )}
                  </PagePart>
                  <AssessmentPart interview={interview} />
                  <RoleReviewPart interview={interview} />
                  <QualityReview interview={interview} refresh={refresh} />
                </>
              )}
              <ConversationDetails interview={interview} />
              <Facts interview={interview} />
              <Transcript interview={interview} refresh={refresh} />
            </>
          ) : (
            <PagePart
              title={
                interview.status === "revoked"
                  ? "Link revoked"
                  : "Waiting for participant"
              }
            >
              <PartNote>
                {interview.status === "revoked"
                  ? "This link was revoked and can no longer be opened."
                  : "The transcript, recording, and results will appear here once the participant agrees to the privacy notice (including audio recording) and starts talking."}
              </PartNote>
            </PagePart>
          )}
        </div>
        <aside
          aria-label="About this interview"
          {...stylex.props(styles.aside)}
        >
          <Timeline interview={interview} />
          <Assignment interview={interview} />
          {agreed ? (
            <PagePart
              title="Staff notes"
              description="Private to Grasp staff."
              action={
                <AddNote id={interview.id} line={null} refresh={refresh} />
              }
            >
              {notes.length === 0 ? (
                <PartNote>
                  Add a private note about the whole interview. Line notes
                  appear inside the transcript.
                </PartNote>
              ) : (
                <Notes notes={notes} />
              )}
            </PagePart>
          ) : null}
          <PagePart title="Interview details">
            <KeyValueList
              orientation="horizontal"
              divided
              items={detailItems(interview)}
            />
          </PagePart>
          <PagePart
            title="Recent staff access"
            description="Latest 10 staff actions in the past 30 days."
          >
            {interview.access.length === 0 ? (
              <PartNote>No staff access in the past 30 days.</PartNote>
            ) : (
              <ItemGroup separated>
                {interview.access.map(({ at, staff, action }, position) => (
                  <Item key={`${at}-${staff}-${action}-${position}`} size="sm">
                    <ItemContent>
                      <ItemTitle>{`${staff} · ${action}`}</ItemTitle>
                      <ItemDescription>
                        <span {...stylex.props(styles.figure)}>{utc(at)}</span>
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                ))}
              </ItemGroup>
            )}
          </PagePart>
        </aside>
      </div>
    </AdminPage>
  );
};
