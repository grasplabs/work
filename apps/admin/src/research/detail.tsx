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
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import { colors, space, radius } from "@grasp-os/ui/lib/tokens.stylex";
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
import { AddNote, ConfirmAction, Resend } from "./actions.tsx";
import type { DetailProps } from "./actions.tsx";
import { ConversationDetails } from "./conversation.tsx";
import { requestLab } from "./manage.ts";
import { researchCrumb } from "./page.tsx";
import { guidesOf, PersonaFacts } from "./persona-facts.tsx";
import { RoleReviewPart } from "./role-review.tsx";
import { Delivery, Status } from "./status.tsx";
import { kindWords, languages, revisionLabel, variantWords } from "./words.ts";

const styles = stylex.create({
  controls: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: space["2"],
  },
  row: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space["2"],
  },
  stack: { display: "grid", gap: space["3"], minWidth: 0 },
  line: {
    display: "grid",
    gap: space["1"],
    padding: space["3"],
    borderRadius: radius.md,
    scrollMarginBlock: space["6"],
    outlineColor: colors.ring,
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
  words: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
});

const reviewStates = {
  pending: "The review is in progress. Refresh to check again.",
  unavailable: "No automated review available.",
  failed:
    "The automated review failed. Run it again to get grades and suggestions.",
  ready: "No grades available.",
};
const tones = {
  good: "success",
  mixed: "warning",
  poor: "destructive",
} as const;
const jumpTo = (index: number) => {
  const line = document.querySelector<HTMLElement>(`#line-${index}`);
  line?.focus();
  line?.scrollIntoView({ block: "center" });
};

const QualityReview = ({ interview, refresh }: DetailProps) => {
  const { review, reviewStatus, findings } = interview;
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    setError(null);
    const result = await requestLab({ action: "review", id: interview.id });
    setRetrying(false);
    if (result.type === "error") {
      setError(result.message);
      return;
    }
    refresh();
  };
  return (
    <PagePart
      title="Quality review"
      description={
        interview.grader === null ? undefined : `Graded by ${interview.grader}`
      }
      action={
        reviewStatus === "failed" || reviewStatus === "unavailable" ? (
          <Button
            variant="outline"
            size="sm"
            onClick={retry}
            disabled={retrying}
          >
            Run review again
          </Button>
        ) : null
      }
    >
      {review === null ? (
        <PartNote>
          {interview.completedAt === null
            ? "The review starts when the interview is complete."
            : reviewStates[reviewStatus]}
        </PartNote>
      ) : (
        <>
          <div {...stylex.props(styles.row)}>
            {(["coverage", "flow", "understanding"] as const).map(
              (dimension) => (
                <Badge
                  key={dimension}
                  variant={tones[review[dimension]]}
                >{`${dimension.charAt(0).toUpperCase()}${dimension.slice(1)} · ${review[dimension]}`}</Badge>
              )
            )}
          </div>
          <PartNote>
            {review.problems.length === 0
              ? "No problems flagged."
              : formatList(
                  review.problems.map((problem) => reviewProblemWords[problem])
                )}
          </PartNote>
        </>
      )}
      {error === null ? null : (
        <Alert variant="destructive">
          <AlertTitle>{error}</AlertTitle>
        </Alert>
      )}
      {findings.map(({ line, suggestion }) => (
        <div key={`${line}-${suggestion}`} {...stylex.props(styles.row)}>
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
    </PagePart>
  );
};

const Notes = ({ notes }: { notes: LabDetail["notes"] }) =>
  notes.map((note, position) => (
    <div
      key={`${note.author}-${note.at}-${position}`}
      {...stylex.props(styles.note)}
    >
      <Text
        size="xs"
        color="muted"
      >{`${note.author} · ${formatTime(new Date(note.at))} UTC`}</Text>
      <Text size="sm">
        <span {...stylex.props(styles.words)}>{note.text}</span>
      </Text>
    </div>
  ));

const Transcript = ({ interview, refresh }: DetailProps) => {
  const lines = interview.progress?.lines ?? [];
  const notes = Map.groupBy(interview.notes, (note) => note.line);
  const turns = lines.map((line, index) => ({
    line,
    index,
    time: interview.lineTimes[index],
  }));
  return (
    <PagePart
      title="Transcript"
      description="Select the comment icon beside a line to leave a private note."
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
                    {`Line ${index + 1}`}
                    {time === null || time === undefined
                      ? ""
                      : ` · ${new Date(time).toISOString().slice(11, 19)} UTC`}
                  </Text>
                </div>
                {line.removed ? null : (
                  <AddNote id={interview.id} line={index} refresh={refresh} />
                )}
              </div>
              <Text>
                <span {...stylex.props(styles.words)}>
                  {line.removed ? "Line removed" : line.text}
                </span>
              </Text>
              {line.file === undefined ? null : (
                <PartNote>{line.file}</PartNote>
              )}
              <Notes notes={notes.get(index) ?? []} />
            </div>
          ))}
        </div>
      )}
    </PagePart>
  );
};

const interviewContext = (interview: LabDetail) =>
  [
    kindWords[interview.kind],
    languages[interview.locale],
    interview.team,
    interview.title,
  ]
    .filter(Boolean)
    .join(" · ");

const Facts = ({ interview }: { interview: LabDetail }) => {
  const facts = interview.progress?.facts ?? [];
  return (
    <Accordion multiple>
      <AccordionItem value="facts">
        <AccordionTrigger>{`Facts and corrections · ${interview.facts} ${plural(interview.facts, "fact", "facts")} · ${interview.corrections} ${plural(interview.corrections, "correction", "corrections")}`}</AccordionTrigger>
        <AccordionContent>
          {facts.length === 0 ? (
            <PartNote>No facts recorded yet.</PartNote>
          ) : (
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
          )}
        </AccordionContent>
      </AccordionItem>
      <AccordionItem value="details">
        <AccordionTrigger>Interview details</AccordionTrigger>
        <AccordionContent>
          <PartNote>{interviewContext(interview)}</PartNote>

          <PartNote>
            {interview.consentAt === null
              ? "No consent recorded"
              : `Consent given ${formatTime(new Date(interview.consentAt))} UTC`}
          </PartNote>
          <PartNote>{`Build ${interview.build} · Agent ${interview.agent}`}</PartNote>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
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
      title="Persona"
      description={`${label} variant: ${cue}`}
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
              {`${revisionLabel(personaVersion)} · ${[personaVersion.title, personaVersion.company].filter(Boolean).join(", ")}`}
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
      <PagePart title="Suggestions in the participant’s report">
        <FactList facts={assessment.suggestions} />
      </PagePart>
    ) : null;
  }
  // Only revisions with fact depths are weighted; older ones keep the score.
  const weighted =
    assessment.weightedScore !== undefined ||
    (interview.personaVersion !== undefined &&
      guidesOf(interview.personaVersion) !== null);
  const lists = [
    ["Discovered", assessment.discovered, "Nothing discovered."],
    ["Missed", assessment.missed, "Nothing missed."],
    ["Suggestions", assessment.suggestions, "No suggestions."],
  ] as const;
  return (
    <PagePart
      title="Persona results"
      description="How much of the persona’s facts the interviewer uncovered."
    >
      {assessment.pending ? (
        <PartNote>
          The results are being prepared. Refresh to check again.
        </PartNote>
      ) : (
        <>
          <StatGroup aria-label="Persona results" columns={weighted ? 4 : 3}>
            <Stat
              label="Score"
              value={
                assessment.score === null
                  ? "No score"
                  : `${assessment.score} / 100`
              }
              change="Each fact counts once"
            />
            {weighted ? (
              <Stat
                label="Weighted score"
                value={
                  assessment.weightedScore === undefined
                    ? "No score"
                    : `${assessment.weightedScore} / 100`
                }
                change="Deeper facts count more"
              />
            ) : null}
            <Stat
              label="Discovered"
              value={String(assessment.discovered.length)}
            />
            <Stat label="Missed" value={String(assessment.missed.length)} />
          </StatGroup>
          {lists.map(([title, items, none]) => (
            <div key={title} {...stylex.props(styles.stack)}>
              <Text size="sm" weight="medium">
                {title}
              </Text>
              {items.length === 0 ? (
                <PartNote>{none}</PartNote>
              ) : (
                <FactList facts={items} />
              )}
            </div>
          ))}
        </>
      )}
    </PagePart>
  );
};

export const InterviewDetail = ({ interview, refresh }: DetailProps) => {
  const notes = interview.notes.filter((note) => note.line === null);
  return (
    <AdminPage
      title={interview.name}
      parents={[
        researchCrumb,
        { label: "Interviews", to: "/research/interviews" },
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
      <div {...stylex.props(styles.controls)}>
        <div {...stylex.props(styles.row)}>
          <Status status={interview.status} />
          <Delivery row={interview} />
          <PartNote>{`Invited ${formatTime(new Date(interview.createdAt))} UTC · Expires ${formatTime(new Date(interview.expiresAt))} UTC`}</PartNote>
        </div>
        <div {...stylex.props(styles.row)}>
          {interview.email !== undefined && interview.status === "invited" ? (
            <Resend interview={interview} refresh={refresh} />
          ) : null}
          {interview.status === "revoked" ? null : (
            <ConfirmAction
              interview={interview}
              refresh={refresh}
              action="revoke"
            />
          )}
          <ConfirmAction
            interview={interview}
            refresh={refresh}
            action="delete"
          />
        </div>
      </div>
      <Assignment interview={interview} />
      {interview.consentAt === null ? (
        <PagePart title="Invitation" description={interviewContext(interview)}>
          <PartNote>
            {interview.status === "revoked"
              ? "This link no longer works."
              : "The transcript will appear here once the participant agrees, including to audio recording, and starts the interview."}
          </PartNote>
        </PagePart>
      ) : (
        <>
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
              value={
                interview.rating === null
                  ? "Unrated"
                  : `${interview.rating} / 5`
              }
            />
          </StatGroup>
          <ConversationDetails interview={interview} />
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
          <Facts interview={interview} />
          <PagePart
            title="Staff notes"
            action={<AddNote id={interview.id} line={null} refresh={refresh} />}
          >
            {notes.length === 0 ? (
              <PartNote>
                Leave a note about the whole interview. Line notes appear in the
                transcript.
              </PartNote>
            ) : (
              <Notes notes={notes} />
            )}
          </PagePart>
          <Transcript interview={interview} refresh={refresh} />
        </>
      )}
      {interview.access.length > 0 ? (
        <PagePart
          title="Recent staff access"
          description="Latest 10 actions in the past 30 days."
        >
          {interview.access.map(({ at, staff, action }, position) => (
            <PartNote
              key={`${at}-${staff}-${action}-${position}`}
            >{`${formatTime(new Date(at))} UTC · ${staff} · ${action}`}</PartNote>
          ))}
        </PagePart>
      ) : null}
    </AdminPage>
  );
};
