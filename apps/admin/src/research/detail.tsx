/**
 * One interview for staff, laid out for review: on a narrow screen a row
 * of jumps first; where it stands, then what it found (the participant's
 * feedback, the persona's results and the reviews, the persona fact lists
 * folded under their counts), staff notes, the recording with the
 * transcript under it (its player stays in view, each line with audio
 * plays from there and the line heard is marked), and more about the
 * interview folded at the end: read-back notes, timing, the version, the persona, details and
 * who read it. What can't be undone (revoking the link, deleting the
 * interview) waits in the Manage menu by the title. Beside it on a wide
 * screen, in view as the page scrolls: where to go on the page and the
 * timeline.
 */
import type { LabDetail } from "@grasp-os/shared/interview-lab";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@grasp-os/ui/components/accordion";
import {
  Alert,
  AlertTitle,
  AlertDescription,
} from "@grasp-os/ui/components/alert";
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
import { Link as TextLink } from "@grasp-os/ui/components/link";
import {
  Meter,
  MeterLabel,
  MeterValue,
} from "@grasp-os/ui/components/progress";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@grasp-os/ui/components/sheet";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Stepper } from "@grasp-os/ui/components/stepper";
import type { StepperStep } from "@grasp-os/ui/components/stepper";
import { TableOfContents } from "@grasp-os/ui/components/table-of-contents";
import type { TableOfContentsItem } from "@grasp-os/ui/components/table-of-contents";
import { Text } from "@grasp-os/ui/components/text";
import {
  ListIcon,
  Icon,
  PlayIcon,
  RefreshCwIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { PagePart, PartNote } from "../admin/page-part.tsx";
import { AdminPage } from "../admin/page.tsx";
import { formatList, plural, reviewProblemWords } from "../admin/words.ts";
import { AddNote, ManageInterview, Resend, utc } from "./actions.tsx";
import type { DetailProps } from "./actions.tsx";
import { ConversationMeasures, InterviewRecording } from "./conversation.tsx";
import { requestLab } from "./manage.ts";
import { researchCrumb } from "./page.tsx";
import { guidesOf, PersonaFacts } from "./persona-facts.tsx";
import { heardLine, playFromWords, usePlayerState } from "./playback.tsx";
import type { AskResearch, RecordingPlayback } from "./playback.tsx";
import { clock, marksOf, recordingOf } from "./recording.ts";
import type { LineMark } from "./recording.ts";
import { RoleReviewPart } from "./role-review.tsx";
import type { Sending } from "./sending.ts";
import { Delivery, Status } from "./status.tsx";
import { kindWords, languages, revisionLabel, variantWords } from "./words.ts";

const styles = stylex.create({
  layout: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.xl]: "minmax(0, 1fr) minmax(15rem, 18rem)",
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
  // On a wide screen it stays in view beside the page as it scrolls, and
  // scrolls on its own only when the window is too short for it.
  aside: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    minWidth: 0,
    position: { default: "static", [media.xl]: "sticky" },
    insetBlockStart: `calc(${size.appShellBar} + ${space["4"]})`,
    maxBlockSize: {
      default: "none",
      [media.xl]: `calc(100dvh - ${size.appShellBar} - ${space["12"]})`,
    },
    overflowY: { default: "visible", [media.xl]: "auto" },
  },
  // Where to go on the page: the list beside it on a wide screen, a row
  // of jumps above it on a narrow one.
  contents: { display: { default: "none", [media.xl]: "block" } },
  jumps: {
    display: { default: "flex", [media.xl]: "none" },
    flexWrap: "wrap",
    gap: space["1"],
  },
  jump: {
    minHeight: {
      default: size.controlDefault,
      [media.pointerCoarse]: size.tapTarget,
    },
  },
  sections: { display: "grid", gap: space["5"] },
  section: { display: "grid", gap: space["1"] },
  sectionItems: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      "@media (width < 19rem)": "minmax(0, 1fr)",
    },
    columnGap: space["3"],
    rowGap: space["1"],
  },
  sectionLink: {
    display: "flex",
    alignItems: "center",
    minHeight: size.tapTarget,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    overflowWrap: "anywhere",
  },
  // Sending again, and why it can't be now: at the band's end, wrapping
  // under where the interview stands when the row is short.
  resend: {
    display: "grid",
    justifyItems: "start",
    gap: space["3"],
    minWidth: 0,
    maxWidth: "28rem",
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
  stack: {
    display: "grid",
    alignContent: "start",
    gap: space["3"],
    minWidth: 0,
  },
  // Found and missed side by side, each from the top, however long.
  lists: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 16rem), 1fr))",
    alignItems: "start",
    gap: space["6"],
  },
  facts: {
    display: "grid",
    gap: space["2"],
    margin: 0,
    paddingInlineStart: space["5"],
  },
  line: {
    display: "grid",
    gap: space["1"],
    padding: space["3"],
    borderRadius: radius.md,
    scrollMarginBlock: space["24"],
    outlineColor: colors.ring,
    outlineOffset: 2,
    outlineWidth: 2,
    outlineStyle: { default: "none", ":focus": "solid" },
  },
  participant: { backgroundColor: colors.muted },
  // The line the recording plays now.
  heard: { boxShadow: `inset 2px 0 0 ${colors.primary}` },
  // The transcript's part, holding where links to it lead.
  transcript: { position: "relative", minWidth: 0 },
  // Where the contents list and the jumps lead for the transcript: this
  // far above its heading, so the heading lands, and counts as being read,
  // below the recording's sticky player (on a phone the player takes two
  // rows, its timeline under its buttons); the page's scroll padding
  // already accounts for the app-shell bar.
  transcriptTarget: {
    position: "absolute",
    insetBlockStart: {
      default: `calc(-1 * ${space["24"]})`,
      [media.maxSm]: `calc(-1 * (${space["24"]} + ${space["8"]}))`,
    },
    scrollMarginTop: space["6"],
  },
  // A line's head: who spoke and when on the start side, its controls on
  // one row at the end, so every line, either speaker's, reads the same at
  // any width and its controls stand in one column down the transcript.
  speaker: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["3"],
  },
  // On phones, give long UTC times the full row below the speaker and controls.
  who: {
    display: { default: "flex", [media.maxSm]: "contents" },
    alignItems: "baseline",
    columnGap: space["2"],
    minWidth: 0,
  },
  stamp: { gridColumn: { default: "auto", [media.maxSm]: "1 / -1" } },
  controls: {
    gridColumn: 2,
    gridRow: 1,
    display: "flex",
    alignItems: "center",
    justifyContent: "end",
    gap: space["1"],
  },
  playLine: {
    minHeight: {
      default: size.controlXs,
      [media.pointerCoarse]: size.tapTarget,
    },
  },
  // Times up to 99:59 take the same room, so the play marks line up.
  time: { minWidth: "5ch", textAlign: "start" },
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

const reviewStates = {
  pending: "AI review is in progress. Refresh in a moment.",
  unavailable: "No AI review is available for this interview.",
  failed: "AI review failed. Run it again to generate grades and suggestions.",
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

const AiReview = ({ interview, refresh }: DetailProps) => {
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
      id="ai-review"
      title="AI review"
      description={
        interview.grader === null
          ? "AI review of how Stephen interviewed, for staff only."
          : `AI review of how Stephen interviewed, graded by ${interview.grader}.`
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
            ? "AI review runs once the interview is completed."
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

/** Where in the recording to hear each transcript line from. */
const lineMarks = (interview: LabDetail): readonly LineMark[] => {
  const recording = recordingOf(interview);
  return recording.kind === "kept"
    ? marksOf(
        recording.session,
        interview.lineTimes,
        interview.progress?.lines ?? []
      )
    : [];
};

const Transcript = ({
  interview,
  refresh,
  player,
}: DetailProps & {
  /** The recording's player, once there is one: lines with audio play from it. */
  player: RecordingPlayback | null;
}) => {
  const lines = interview.progress?.lines ?? [];
  const notes = Map.groupBy(interview.notes, (note) => note.line);
  const suggestions = Map.groupBy(
    interview.findings,
    (finding) => finding.line
  );
  const marks = lineMarks(interview);
  const places = new Map(marks.map(({ line, at }) => [line, at]));
  const state = usePlayerState(player);
  const heard = player === null ? undefined : heardLine(marks, state);
  const hint =
    player !== null && places.size > 0
      ? "Play from a line’s time, or add a private staff note to it."
      : "Add a private staff note to a line.";
  const turns = lines.map((line, index) => ({
    line,
    index,
    time: interview.lineTimes[index],
    at: player === null ? undefined : places.get(index),
  }));
  return (
    <div {...stylex.props(styles.transcript)}>
      <span
        id="transcript"
        aria-hidden="true"
        {...stylex.props(styles.transcriptTarget)}
      />
      <PagePart
        id="transcript-heading"
        title="Transcript"
        description={
          lines.some((line) => !line.removed)
            ? `${lines.length} ${plural(lines.length, "line", "lines")}. ${hint}`
            : undefined
        }
      >
        {lines.length === 0 ? (
          <PartNote>No conversation yet.</PartNote>
        ) : (
          <div {...stylex.props(styles.stack)}>
            {turns.map(({ line, index, time, at }) => (
              <div
                key={`line-${index}`}
                id={`line-${index}`}
                tabIndex={-1}
                aria-current={index === heard ? "true" : undefined}
                {...stylex.props(
                  styles.line,
                  line.from === "person" && styles.participant,
                  index === heard && styles.heard
                )}
              >
                <div {...stylex.props(styles.speaker)}>
                  <div {...stylex.props(styles.who)}>
                    <Text size="sm" weight="medium" color="default">
                      {line.from === "person" ? "Participant" : "Stephen"}
                    </Text>
                    <div {...stylex.props(styles.stamp)}>
                      <Text size="xs" color="muted">
                        <span {...stylex.props(styles.figure)}>
                          {`Line ${index + 1}`}
                          {time === null || time === undefined
                            ? ""
                            : ` · ${new Date(time).toISOString().slice(11, 19)} UTC`}
                        </span>
                      </Text>
                    </div>
                  </div>
                  <div {...stylex.props(styles.controls)}>
                    {at === undefined || player === null ? null : (
                      <Button
                        variant="ghost"
                        size="xs"
                        style={styles.playLine}
                        aria-label={playFromWords(index, at)}
                        onClick={() => {
                          player.seek(at);
                          player.play();
                        }}
                      >
                        <Icon icon={PlayIcon} />
                        <span {...stylex.props(styles.figure, styles.time)}>
                          {clock(at)}
                        </span>
                      </Button>
                    )}
                    {line.removed ? null : (
                      <AddNote
                        id={interview.id}
                        line={index}
                        refresh={refresh}
                      />
                    )}
                  </div>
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
                      AI review suggestion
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
    </div>
  );
};

/**
 * The recording with the transcript under it: each line with audio plays
 * from the recording's player, and the line heard is marked.
 */
export const ListenAndRead = ({
  interview,
  refresh,
  ask,
}: DetailProps & {
  /** How the recording's clips are asked of Research: `requestLab` by default. */
  ask?: AskResearch;
}) => {
  const [player, setPlayer] = useState<RecordingPlayback | null>(null);
  return (
    <InterviewRecording interview={interview} ask={ask} onPlayer={setPlayer}>
      <Transcript interview={interview} refresh={refresh} player={player} />
    </InterviewRecording>
  );
};

/** The summary notes Stephen read back in the interview, persona or not. */
const factsTitle = "Read-back notes";

const Facts = ({ interview }: { interview: LabDetail }) => {
  const facts = interview.progress?.facts ?? [];
  return (
    <PagePart
      id="facts"
      title={factsTitle}
      description={`Summary notes Stephen read back for the participant to confirm or correct. ${interview.facts} ${plural(interview.facts, "note", "notes")}, ${interview.corrections} ${plural(interview.corrections, "correction", "corrections")}.${interview.persona === undefined ? "" : " Discovery results check unchanged notes against the persona’s facts."}`}
    >
      {facts.length === 0 ? (
        <PartNote>No read-back notes recorded yet.</PartNote>
      ) : (
        <Accordion multiple>
          <AccordionItem value="facts">
            <AccordionTrigger>{`Show ${facts.length} ${plural(facts.length, "note", "notes")}`}</AccordionTrigger>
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

/** Facts as a short list, one line each. */
const FactList = ({ facts }: { facts: readonly string[] }) => (
  <ul {...stylex.props(styles.facts)}>
    {facts.map((fact, index) => (
      <li key={`${index}-${fact}`}>
        <Text size="sm">{fact}</Text>
      </li>
    ))}
  </ul>
);

// The persona revision this interview was pinned to when it was created,
// and how its participant was asked to play it. Its facts stay folded:
// the discovery results already say which of them were found.
const Assignment = ({ interview }: { interview: LabDetail }) => {
  const { persona, personaVersion } = interview;
  if (persona === undefined) {
    return null;
  }
  const { label, cue } = variantWords[persona.variant];
  return (
    <PagePart
      id="persona"
      title="Assigned persona"
      description={`${label} variant — ${cue}`}
      action={
        <Button asChild size="sm" variant="outline">
          <Link
            to="/research/personas"
            search={{ persona: persona.id, revision: persona.version }}
          >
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
                  {`Persona facts · ${personaVersion.facts.length}`}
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

/** The assessment's part, by its id and title, or null when it shows none. */
const assessmentPartOf = (
  interview: LabDetail
): { id: string; title: string } | null => {
  const { assessment } = interview;
  if (assessment === undefined) {
    return null;
  }
  if (!interview.persona) {
    return assessment.suggestions.length > 0
      ? { id: "suggestions", title: "Suggestions in participant’s report" }
      : null;
  }
  return { id: "discovery", title: "Discovery results" };
};

const AssessmentPart = ({ interview }: { interview: LabDetail }) => {
  const { assessment } = interview;
  const part = assessmentPartOf(interview);
  if (assessment === undefined || part === null) {
    return null;
  }
  if (!interview.persona) {
    return (
      <PagePart id={part.id} title={part.title}>
        <FactList facts={assessment.suggestions} />
      </PagePart>
    );
  }
  // Only revisions with fact depths are weighted; older ones keep the score.
  const weighted =
    assessment.weightedScore !== undefined ||
    (interview.personaVersion !== undefined &&
      guidesOf(interview.personaVersion) !== null);
  const found = assessment.discovered.length;
  const missed = assessment.missed.length;
  const total = found + missed;
  const lists = [
    ["Found", assessment.discovered, "None found."],
    ["Missed", assessment.missed, "None missed."],
  ] as const;
  return (
    <PagePart
      id={part.id}
      title={part.title}
      description="Checks how many persona facts Stephen uncovered in unchanged read-back notes. One note can cover several facts."
    >
      {assessment.pending ? (
        <PartNote>
          Scoring is in progress. Refresh in a moment to check.
        </PartNote>
      ) : (
        <>
          <StatGroup aria-label="Discovery results" columns={weighted ? 2 : 1}>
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
          </StatGroup>
          {total === 0 ? null : (
            <>
              <Meter
                value={found}
                max={total}
                getAriaValueText={() =>
                  `${found} of ${total} persona facts found`
                }
              >
                <MeterLabel>Persona facts found</MeterLabel>
                <MeterValue>{() => `${found} of ${total}`}</MeterValue>
              </Meter>
              {/* The facts themselves, folded under their counts: one
                  disclosure for both lists, so they open side by side. */}
              <Accordion>
                <AccordionItem value="facts">
                  <AccordionTrigger>
                    Show found and missed facts
                  </AccordionTrigger>
                  <AccordionContent>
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
                  </AccordionContent>
                </AccordionItem>
              </Accordion>
            </>
          )}
          <div {...stylex.props(styles.stack)}>
            <Text size="sm" weight="medium">
              Suggestions in participant’s report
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

/**
 * What a participant who hasn't chosen yet still chooses, once they open
 * their link: always the language, and the role unless staff required one.
 */
const pendingChoice = (interview: LabDetail) =>
  interview.persona === undefined
    ? "their language and role"
    : "their language";

const linkExpiry = (interview: LabDetail) =>
  `Link expires ${utc(interview.expiresAt)} if not accepted.`;

// The participant, never by the interview's name: a personal link's name
// is staff's own label, not who opens it.
/** Where the interview stands, in one sentence, and when it goes. */
const standingOf = (interview: LabDetail): string => {
  const { status, delivery, email, consentAt, completedAt } = interview;
  const ends =
    consentAt === null
      ? linkExpiry(interview)
      : `Interview and any audio deleted by ${utc(interview.expiresAt)}.`;
  switch (status) {
    case "revoked": {
      if (consentAt === null) {
        return `Link revoked before the participant agreed. Invitation deleted by ${utc(interview.expiresAt)}.`;
      }
      const before =
        completedAt === null
          ? "Link revoked before the interview was completed."
          : `Completed ${utc(completedAt)}, then the link was revoked.`;
      return `${before} From the browser they used, the participant can only withdraw or delete it, and it’s excluded from audio training and anonymous statistics. ${ends}`;
    }
    case "invited": {
      switch (delivery) {
        case undefined: {
          return `Waiting for the participant to open their personal link. ${ends}`;
        }
        case "failed": {
          return `Invitation email couldn’t be sent. ${email === undefined ? "" : "Check the address before resending. "}${ends}`;
        }
        case "unconfirmed": {
          return `The email may have arrived. ${email === undefined ? "" : "Check with the recipient before resending. "}${ends}`;
        }
        case "pending": {
          return `Invitation email is being sent. Refresh to check its status. ${ends}`;
        }
        case "sent": {
          return `Email accepted for delivery. Inbox arrival isn’t confirmed. ${ends}`;
        }
        default: {
          return delivery satisfies never;
        }
      }
    }
    case "opened": {
      return `Waiting for the participant to agree. ${ends}`;
    }
    case "started": {
      return `Interview in progress. ${ends}`;
    }
    case "completed": {
      return ends;
    }
    default: {
      return status satisfies never;
    }
  }
};

/** Where the interview stands, and an invitation to send again while unused. */
const Standing = ({
  interview,
  refresh,
  sending,
}: DetailProps & { sending: Sending | null }) => {
  // A cooldown on a later retry cannot resolve the last uncertain send.
  // Show the saved delivery again only once we have a fresh read.
  const [uncertainAttempt, setUncertainAttempt] = useState<LabDetail | null>(
    null
  );
  const unresolved = uncertainAttempt === interview;
  return (
    <Card variant="outline">
      <div {...stylex.props(styles.band)}>
        <div {...stylex.props(styles.standing)}>
          <div {...stylex.props(styles.row)}>
            <Status status={interview.status} />
            {/* Once the link is opened, the email evidently arrived. Keep Email
              failed visible only if a never-agreed invitation was revoked. */}
            {(!unresolved && interview.status === "invited") ||
            (interview.status === "revoked" &&
              interview.consentAt === null &&
              interview.delivery === "failed") ? (
              <Delivery row={interview} />
            ) : null}
            {interview.status === "invited" ? (
              <Button size="xs" variant="ghost" onClick={refresh}>
                <Icon icon={RefreshCwIcon} />
                Refresh status
              </Button>
            ) : null}
          </div>
          {unresolved ? (
            <Alert variant="warning">
              <AlertTitle>Resend not confirmed</AlertTitle>
              <AlertDescription>
                The new link may have arrived. Check with the recipient before
                trying again. {linkExpiry(interview)}
              </AlertDescription>
            </Alert>
          ) : (
            <Text size="sm" color="secondary">
              <span {...stylex.props(styles.figure)}>
                {standingOf(interview)}
              </span>
            </Text>
          )}
        </div>
        {interview.email !== undefined && interview.status === "invited" ? (
          <div {...stylex.props(styles.resend)}>
            <Resend
              unresolved={unresolved}
              onUnconfirmed={() => {
                setUncertainAttempt(interview);
              }}
              interview={interview}
              refresh={refresh}
              sending={sending}
            />
          </div>
        ) : null}
      </div>
    </Card>
  );
};

// The way through an interview, each stage by its name: the invitation,
// the participant's consent, the interview itself. The current stage is the
// one that waits now (an unopened link waits at its invitation, an opened
// one at consent), so a stage never reads as current before it is reached;
// once completed, every stage is done. A revoked link stops at the first
// stage it never reached.
const timelineOf = (
  interview: LabDetail
): { steps: StepperStep[]; at: number } => {
  const { status, consentAt, completedAt } = interview;
  const revoked = status === "revoked";
  let at = 0;
  if (completedAt !== null) {
    at = 3;
  } else if (consentAt !== null) {
    at = 2;
  } else if (status === "opened" || revoked) {
    at = 1;
  }
  const invited = utc(interview.createdAt);
  let consent = "Not agreed yet";
  if (consentAt !== null) {
    consent = utc(consentAt);
  } else if (status === "opened") {
    consent =
      interview.awaitingChoice === true
        ? `Link opened. Hasn’t chosen ${pendingChoice(interview)} yet.`
        : "Link opened. Hasn’t agreed yet.";
  }
  let held = "Not started yet";
  if (completedAt !== null) {
    held = `Completed ${utc(completedAt)}`;
  } else if (status === "started") {
    held = "In progress";
  }
  const stages: StepperStep[] = [
    {
      label: "Invitation",
      description: at === 0 ? `${invited} · Link not opened yet` : invited,
    },
    { label: "Consent", description: consent },
    { label: "Interview", description: held },
  ];
  const steps = stages.map((step, index): StepperStep => {
    if (!revoked || index < at) {
      return step;
    }
    return index === at
      ? { ...step, status: "error", description: "Link revoked" }
      : { ...step, description: "Not reached" };
  });
  return { steps, at };
};

export const Timeline = ({ interview }: { interview: LabDetail }) => {
  const { steps, at } = timelineOf(interview);
  return (
    <PagePart id="timeline" title="Timeline">
      <Stepper
        aria-label="Where this interview stands"
        orientation="vertical"
        steps={steps}
        value={at}
      />
    </PagePart>
  );
};

/**
 * Who took part, as they chose it: until a participant has chosen, their
 * language (and their role, when staff left it open) is said to be still
 * theirs to choose, never shown as a default.
 */
const whoItems = (interview: LabDetail): KeyValueItem[] => {
  if (interview.awaitingChoice === true) {
    return [
      ...(interview.persona === undefined
        ? [
            {
              id: "role",
              label: "Role",
              value: "Not chosen yet (own work or a persona)",
              group: "who",
            },
          ]
        : []),
      {
        id: "language",
        label: "Language",
        value: "Not chosen yet",
        group: "how",
      },
    ];
  }
  return [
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
  ];
};

const detailItems = (interview: LabDetail): KeyValueItem[] =>
  [
    ...whoItems(interview),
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

/** The details' line: the focus and language chosen, or what is still to choose. */
const detailsLine = (interview: LabDetail) =>
  interview.awaitingChoice === true
    ? `Waiting for the participant to choose ${pendingChoice(interview)}.`
    : `${kindWords[interview.kind]} · ${languages[interview.locale]}`;

const Details = ({ interview }: { interview: LabDetail }) => (
  <PagePart
    id="details"
    title="Interview details"
    description={detailsLine(interview)}
  >
    <Accordion>
      <AccordionItem value="details">
        <AccordionTrigger>
          Show role, language, version and build
        </AccordionTrigger>
        <AccordionContent>
          <KeyValueList
            orientation="horizontal"
            divided
            items={detailItems(interview)}
          />
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  </PagePart>
);

const Access = ({ interview }: { interview: LabDetail }) => (
  <PagePart
    id="access"
    title="Recent staff access"
    description="Latest 10 staff actions in the past 30 days."
  >
    {interview.access.length === 0 ? (
      <PartNote>No staff access in the past 30 days.</PartNote>
    ) : (
      <Accordion>
        <AccordionItem value="access">
          <AccordionTrigger>
            {`Show ${interview.access.length} recent staff ${plural(interview.access.length, "action", "actions")}`}
          </AccordionTrigger>
          <AccordionContent>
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
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    )}
  </PagePart>
);

const Summary = ({ interview }: { interview: LabDetail }) => (
  <StatGroup aria-label="Interview summary" columns={4}>
    <Stat
      label={factsTitle}
      value={String(interview.facts)}
      change={`${interview.corrections} corrected`}
    />
    <Stat
      label="Active time"
      value={
        interview.durationMs === 0 ? "Not timed" : clock(interview.durationMs)
      }
    />
    <Stat label="Participant turns" value={String(interview.turns)} />
    <Stat
      label="Participant rating"
      value={interview.rating === null ? "Unrated" : `${interview.rating} / 5`}
    />
  </StatGroup>
);

const results = "Results";
const review = "Conversation and notes";
const reference = "Session and access";

/** The parts the page shows, in order, by the ids of their headings. */
const destinationsOf = (interview: LabDetail): TableOfContentsItem[] => {
  const agreed = interview.consentAt !== null;
  const completed = agreed && interview.completedAt !== null;
  const persona = interview.persona !== undefined;
  const assessment = completed ? assessmentPartOf(interview) : null;
  const parts: (TableOfContentsItem | false)[] = [
    completed && {
      id: "feedback",
      label: "Participant feedback",
      group: results,
    },
    assessment !== null && {
      id: assessment.id,
      label: assessment.title,
      group: results,
    },
    completed &&
      persona && { id: "role-play", label: "Role play", group: results },
    completed && {
      id: "ai-review",
      label: "AI review",
      group: results,
    },
    agreed && {
      id: "staff-notes",
      label: "Staff notes",
      group: review,
    },
    agreed && {
      id: "recording",
      label: "Recording",
      group: review,
    },
    agreed && {
      id: "transcript",
      label: "Transcript",
      group: review,
      level: 3,
    },
    agreed && {
      id: "facts",
      label: factsTitle,
      group: review,
    },
    agreed && { id: "timing", label: "Conversation timing", group: reference },
    agreed && {
      id: "version",
      label: "Version and allowed uses",
      group: reference,
    },
    persona && { id: "persona", label: "Assigned persona", group: reference },
    {
      id: "details",
      label: "Interview details",
      group: reference,
    },
    { id: "access", label: "Recent staff access", group: reference },
  ];
  return parts.filter((part) => part !== false);
};

const isListeningSection = ({ id }: TableOfContentsItem) =>
  id === "recording" || id === "transcript";

// The transcript link scrolls to the marker above the sticky player.
// Move focus to the visible heading in every case, never to the marker.
const sectionHeading = (id: string) => {
  const target = id === "transcript" ? "transcript-heading" : id;
  const heading = document.querySelector<HTMLElement>(`#${CSS.escape(target)}`);
  if (heading) {
    heading.tabIndex = -1;
  }
  return heading;
};

/** Keep every destination one tap away inside a single scrollable list. */
const SectionJumps = ({
  destinations,
}: {
  destinations: readonly TableOfContentsItem[];
}) => {
  const [open, setOpen] = useState(false);
  // A hash scroll alone leaves screen reader focus on the document after
  // the sheet closes. Focus the heading without adding it to the tab order.
  const opener = useRef<HTMLButtonElement>(null);
  const destination = useRef<HTMLElement | null>(null);
  const targetAfterClose = () => {
    const heading = destination.current;
    destination.current = null;
    return heading ?? opener.current;
  };
  const groups = [
    {
      label: results,
      items: destinations.filter((section) => section.group === results),
    },
    {
      label: review,
      items: destinations.filter(
        (section) => section.group === review && !isListeningSection(section)
      ),
    },
    {
      label: reference,
      items: [
        ...destinations.filter((section) => section.group === reference),
        { id: "timeline", label: "Timeline" },
      ],
    },
  ];
  return (
    <nav
      aria-label="Jump to a part of this interview"
      {...stylex.props(styles.jumps)}
    >
      {destinations.filter(isListeningSection).map(({ id, label }) => (
        <Button
          key={id}
          asChild
          size="xs"
          variant="outline"
          style={styles.jump}
        >
          <a
            href={`#${id}`}
            onClick={() => {
              // Let the browser follow the hash before focusing the heading.
              requestAnimationFrame(() => {
                if (window.location.hash === `#${id}`) {
                  sectionHeading(id)?.focus({ preventScroll: true });
                }
              });
            }}
          >
            {label}
          </a>
        </Button>
      ))}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <Button
            size="xs"
            variant="outline"
            ref={opener}
            aria-label="More sections"
            style={styles.jump}
          >
            <Icon icon={ListIcon} /> More
          </Button>
        </SheetTrigger>
        <SheetContent side="start" finalFocus={targetAfterClose}>
          <SheetHeader>
            <SheetTitle>Interview sections</SheetTitle>
          </SheetHeader>
          <SheetBody>
            <nav
              aria-label="Interview sections"
              {...stylex.props(styles.sections)}
            >
              {groups.map(({ label, items }) =>
                items.length === 0 ? null : (
                  <div key={label} {...stylex.props(styles.section)}>
                    <Text size="sm" weight="medium" color="muted">
                      {label}
                    </Text>
                    <div {...stylex.props(styles.sectionItems)}>
                      {items.map(({ id, label: title }) => (
                        <TextLink
                          key={id}
                          variant="plain"
                          href={`#${id}`}
                          onClick={() => {
                            destination.current = sectionHeading(id);
                            setOpen(false);
                          }}
                        >
                          <span {...stylex.props(styles.sectionLink)}>
                            {title}
                          </span>
                        </TextLink>
                      ))}
                    </div>
                  </div>
                )
              )}
            </nav>
          </SheetBody>
        </SheetContent>
      </Sheet>
    </nav>
  );
};

const companyLabel = (interview: LabDetail) => {
  if (interview.awaitingChoice === true || !interview.company) {
    return "";
  }
  return interview.persona === undefined
    ? interview.company
    : `${interview.company} (fictional)`;
};

export const InterviewDetail = ({
  interview,
  refresh,
  sending,
}: DetailProps & {
  /** What sending the invitation again needs; null when it couldn't be read. */
  sending: Sending | null;
}) => {
  const notes = interview.notes.filter((note) => note.line === null);
  const agreed = interview.consentAt !== null;
  const destinations = destinationsOf(interview);
  return (
    <AdminPage
      title={interview.name}
      parents={[
        researchCrumb,
        { label: "All interviews", to: "/research/interviews" },
      ]}
      description={[
        interview.email,
        companyLabel(interview),
        interview.version,
        "Private to Grasp staff",
      ]
        .filter(Boolean)
        .join(" · ")}
      action={
        <>
          <ManageInterview interview={interview} refresh={refresh} />
          {interview.status === "invited" ? null : (
            <Button
              aria-label="Refresh interview"
              size="icon-sm"
              variant="ghost"
              onClick={refresh}
            >
              <Icon icon={RefreshCwIcon} />
            </Button>
          )}
        </>
      }
    >
      <div {...stylex.props(styles.layout)}>
        <div {...stylex.props(styles.column)}>
          {agreed ? <SectionJumps destinations={destinations} /> : null}
          <Standing interview={interview} refresh={refresh} sending={sending} />
          {agreed ? (
            <>
              <Summary interview={interview} />
              {interview.completedAt === null ? null : (
                <>
                  <PagePart id="feedback" title="Participant feedback">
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
                  <AiReview interview={interview} refresh={refresh} />
                </>
              )}
              <PagePart
                id="staff-notes"
                title="Staff notes"
                description="Private to Grasp staff."
                action={
                  <AddNote id={interview.id} line={null} refresh={refresh} />
                }
              >
                {notes.length === 0 ? (
                  <PartNote>
                    No notes on the whole interview. Notes on a line show in the
                    transcript.
                  </PartNote>
                ) : (
                  <Notes notes={notes} />
                )}
              </PagePart>
              <ListenAndRead interview={interview} refresh={refresh} />
              <Facts interview={interview} />
              <ConversationMeasures interview={interview} />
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
                  : "The transcript, recording and results show here once the participant agrees to the privacy notice and starts talking."}
              </PartNote>
            </PagePart>
          )}
          <Assignment interview={interview} />
          <Details interview={interview} />
          <Access interview={interview} />
        </div>
        <aside
          aria-label="About this interview"
          {...stylex.props(styles.aside)}
        >
          <div {...stylex.props(styles.contents)}>
            <TableOfContents
              items={destinations}
              container='[data-slot="app-shell-page"]'
            />
          </div>
          <Timeline interview={interview} />
        </aside>
      </div>
    </AdminPage>
  );
};
