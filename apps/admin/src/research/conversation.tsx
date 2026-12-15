/**
 * How interviewer versions compare in conversation, and what one interview
 * measured and kept. The figures are estimates the participant's browser
 * worked out while they spoke, never from the audio, and from what each
 * interview recorded; the comparison stays within one group of interviews
 * (comparison.ts). An interview's audio plays here for quality review
 * (playback.tsx): a new interview requires it to take part, an earlier
 * one kept it only with the participant's separate opt-in.
 */
import type { LabDetail, LabRow } from "@grasp-os/shared/interview-lab";
import { personaVariants } from "@grasp-os/shared/interview-lab";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@grasp-os/ui/components/accordion";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { formatTime } from "../admin/format.ts";
import { EmptyPart, PagePart, PartNote } from "../admin/page-part.tsx";
import {
  duration,
  formatList,
  formatMonth,
  formatPercent,
  plural,
} from "../admin/words.ts";
import {
  compare,
  deviceWords,
  devices,
  groupOf,
  groupsOf,
  limitsOf,
  localesOf,
  matching,
  measuresOf,
  monthsOf,
  orderWords,
  roleItems,
  roleNote,
} from "./comparison.ts";
import type { Filters } from "./comparison.ts";
import { readFromResearch, RecordingPlayer } from "./playback.tsx";
import type { AskResearch, RecordingPlayback } from "./playback.tsx";
import {
  channelWords,
  leadMs,
  linesNearAudio,
  marksOf,
  recordingOf,
} from "./recording.ts";
import type { RecordingState } from "./recording.ts";
import {
  ChoiceField,
  ComboboxField,
  FigureMatrix,
  MeterChart,
  ScoreChart,
} from "./result-parts.tsx";
import type { Outcome } from "./summary.ts";
import { anyValue, languages, variantWords } from "./words.ts";

const styles = stylex.create({
  filters: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(auto-fit, minmax(min(100%, 8.5rem), 1fr))",
      "@media (width < 44rem)": "repeat(2, minmax(0, 1fr))",
    },
    gap: space["4"],
  },
  // The group decides what can be compared at all, so it leads, wider:
  // on a phone a row of its own, so a revision's name isn't cut off.
  group: {
    gridColumn: { default: "span 2", "@media (width < 44rem)": "1 / -1" },
  },
  fullRow: {
    gridColumn: { default: null, "@media (width < 44rem)": "1 / -1" },
  },
  sample: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
  },
  notes: { display: "grid", gap: space["1"] },
  measured: { display: "grid", gap: space["4"] },
  list: { margin: 0, paddingInlineStart: space["5"] },
});

// What each kind of figure rests on, grouped as the table groups them.
const howMeasured = [
  [
    "Conversation timing",
    "Estimated in the participant’s browser while they spoke, never from audio, so noise and delays shift it. Response gap is the pause from the participant’s last words to Stephen’s reply. Interviewer share counts only time one side spoke alone. Interruptions are the participant starting while Stephen spoke, a rough signal. Screen size is the browser’s width, not the device.",
  ],
  [
    "Scores and corrections",
    "Scores count only facts Stephen noted and the participant approved unchanged; check an unusual score against the transcript. Raw score weighs every fact the same; weighted counts Surface 1×, Operational 2× and Hidden 3×, and older revisions have none. Corrections are facts edited, removed or added at read-back.",
  ],
  [
    "Role play (AI estimate)",
    "Estimated by AI from the transcript, for staff only, never to judge a participant. Only interviews with a role review count. “Played as assigned only” keeps interviews whose style and facts both matched; a different style or a contradiction marks one Off script. Note support leaves out uncertain notes.",
  ],
  [
    "Audio kept",
    "Current started interviews with saved audio, and its length. Audio leaves out pauses and muted time, so it runs shorter than the interview. It’s deleted with the interview, and training Stephen on it needs the participant’s separate permission.",
  ],
  [
    "Sample size",
    "Small groups vary a lot by chance: compare versions once each has enough completed interviews.",
  ],
] as const;

// The filters that narrow a group, as they are before anyone narrows it.
const unfiltered = {
  variant: anyValue,
  locale: anyValue,
  device: anyValue,
  month: anyValue,
  role: anyValue,
} as const;

/**
 * Every interviewer version side by side, within one persona revision or
 * own work, with optional filters. For the results page.
 */
export const ConversationComparison = ({
  rows,
  added,
}: {
  rows: readonly Outcome[];
  /** Every interviewer version's label, archived ones too, oldest added first. */
  added: readonly string[];
}) => {
  const groups = groupsOf(rows);
  const [filters, setFilters] = useState<Filters>({
    group: groups[0]?.key ?? "",
    ...unfiltered,
  });
  // A refresh can take away the chosen group: the newest one stands in.
  const group =
    groups.find((option) => option.key === filters.group) ?? groups[0];
  if (group === undefined) {
    return (
      <PagePart title="Compare interviewer versions">
        <EmptyPart>No interviews to compare yet.</EmptyPart>
      </PagePart>
    );
  }
  const set = (change: Partial<Filters>) => {
    setFilters((current) => ({ ...current, ...change }));
  };
  const inGroup = rows.filter((row) => groupOf(row) === group.key);
  const showRoleReview = inGroup.some((row) => row.roleReview !== undefined);
  const shown = matching(rows, {
    ...filters,
    group: group.key,
    role: showRoleReview ? filters.role : anyValue,
  });
  const versions = compare(shown, added);
  const role = showRoleReview
    ? roleNote(
        matching(rows, { ...filters, group: group.key, role: anyValue }),
        filters.role,
        "across all versions"
      )
    : null;
  const limits = [
    ...limitsOf(versions, filters, group.persona),
    ...(role === null ? [] : [role]),
  ];
  const narrowed = [
    filters.variant,
    filters.locale,
    filters.device,
    filters.month,
    filters.role,
  ].some((value) => value !== anyValue);
  return (
    <PagePart
      title="Compare interviewer versions"
      description="Every interviewer version side by side, within one persona revision or own work."
    >
      <div {...stylex.props(styles.filters)}>
        <ComboboxField
          label="Group"
          name="compare-group"
          search="groups"
          style={styles.group}
          value={group.key}
          onChange={(value) => {
            set({ group: value, ...unfiltered });
          }}
          items={groups.map(({ key, label }) => ({ value: key, label }))}
        />
        {group.persona ? (
          <ChoiceField
            label="Variant"
            name="compare-variant"
            value={filters.variant}
            onChange={(value) => {
              set({ variant: value });
            }}
            items={[
              { value: anyValue, label: "All variants" },
              ...personaVariants.map((variant) => ({
                value: variant,
                label: variantWords[variant].label,
              })),
            ]}
          />
        ) : null}
        {showRoleReview ? (
          <ChoiceField
            label="Role play"
            name="compare-role"
            value={filters.role}
            onChange={(value) => {
              set({ role: value });
            }}
            items={roleItems}
          />
        ) : null}
        <ChoiceField
          label="Language"
          name="compare-language"
          value={filters.locale}
          onChange={(value) => {
            set({ locale: value });
          }}
          items={[
            { value: anyValue, label: "All languages" },
            ...localesOf(inGroup).map((locale) => ({
              value: locale,
              label: languages[locale],
            })),
          ]}
        />
        <ChoiceField
          label="Screen size"
          name="compare-screen"
          value={filters.device}
          onChange={(value) => {
            set({ device: value });
          }}
          items={[
            { value: anyValue, label: "All screen sizes" },
            ...devices.map((device) => ({
              value: device,
              label: deviceWords[device],
            })),
          ]}
        />
        <ChoiceField
          label="Invited in"
          name="compare-month"
          style={group.persona === showRoleReview ? styles.fullRow : undefined}
          value={filters.month}
          onChange={(value) => {
            set({ month: value });
          }}
          items={[
            { value: anyValue, label: "Any month" },
            ...monthsOf(inGroup).map((month) => ({
              value: month,
              label: formatMonth(month),
            })),
          ]}
        />
      </div>
      <div {...stylex.props(styles.sample)}>
        <Text size="sm" color="muted">
          {versions.length === 0
            ? "No interviews match these filters."
            : `${shown.length} of ${inGroup.length} ${plural(inGroup.length, "interview", "interviews")} · ${versions.length} ${plural(versions.length, "version", "versions")}`}
        </Text>
        {narrowed ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              set(unfiltered);
            }}
          >
            Clear filters
          </Button>
        ) : null}
      </div>
      {limits.length === 0 ? null : (
        <Alert variant="info">
          <AlertTitle>Read these figures with care</AlertTitle>
          <AlertDescription>
            <ul {...stylex.props(styles.list)}>
              {limits.map((limit) => (
                <li key={limit}>{limit}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {versions.length === 0 ? null : (
        <>
          {group.persona ? (
            <ScoreChart
              label="Average raw score by version"
              bars={versions.map(({ version, summary }) => ({
                name: version,
                score: summary.score,
                scored: summary.scored,
              }))}
            />
          ) : null}
          <FigureMatrix
            caption={orderWords(versions, added)}
            columns={versions.map(({ version, interviews }) => ({
              name: version,
              detail: `${interviews} ${plural(interviews, "interview", "interviews")}`,
            }))}
            groups={measuresOf(versions, group.persona)}
          />
        </>
      )}
      <Accordion>
        <AccordionItem value="measured">
          <AccordionTrigger>How these figures are measured</AccordionTrigger>
          <AccordionContent>
            <div {...stylex.props(styles.measured)}>
              {howMeasured.map(([title, text]) => (
                <div key={title} {...stylex.props(styles.notes)}>
                  <Heading level={3} size="2xs">
                    {title}
                  </Heading>
                  <PartNote>{text}</PartNote>
                </div>
              ))}
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </PagePart>
  );
};

const notRecorded = "Not recorded";
const recorded = (value: string) =>
  value === "" || value === "unspecified" ? notRecorded : value;
const assignmentWords = {
  manual: "Chosen by staff",
  random: "Assigned at random",
  unspecified: notRecorded,
};

const countWords = (count: number) => (count === 0 ? "None" : String(count));
const item = (
  id: string,
  label: string,
  value: ReactNode,
  group: string
): KeyValueItem => ({ id, label, value, group });

const metricItems = (
  metrics: NonNullable<LabRow["metrics"]>
): KeyValueItem[] => [
  {
    id: "device",
    label: "Screen size",
    value: deviceWords[metrics.device],
    group: "where",
  },
  {
    id: "gap",
    label: "Average response gap",
    value:
      metrics.responses === 0
        ? "No responses measured"
        : `${duration(metrics.responseMs / metrics.responses)} (${metrics.responses} ${plural(metrics.responses, "response", "responses")})`,
    group: "turns",
  },
  {
    id: "interruptions",
    label: "Interruptions",
    value: countWords(metrics.interruptions),
    group: "turns",
  },
  {
    id: "connection",
    label: "Failed voice connections",
    value: countWords(metrics.connectionFailures),
    group: "problems",
  },
  {
    id: "microphone",
    label: "Microphone failures",
    value: countWords(metrics.microphoneFailures),
    group: "problems",
  },
];

/**
 * Who spoke for how long, in a fixed order, each as its share of all
 * measured time: every track is the whole of it, so the shares add up to
 * the full scale. With no time measured, a line that says so.
 */
const SpeakingTime = ({
  metrics,
}: {
  metrics: NonNullable<LabRow["metrics"]>;
}) => {
  const parts = [
    ["Participant speaking", metrics.participantMs],
    ["Stephen speaking", metrics.interviewerMs],
    ["Silence", metrics.silenceMs],
    ["Both speaking", metrics.overlapMs],
  ] as const;
  const measured = parts.reduce((total, [, ms]) => total + ms, 0);
  if (measured === 0) {
    return <PartNote>No speaking time measured.</PartNote>;
  }
  const shareOf = (ms: number) => formatPercent(ms / measured);
  return (
    <MeterChart
      title="Speaking time"
      scale={`Each track is all ${duration(measured)} measured.`}
      max={measured}
      rows={parts.map(([name, ms]) => ({
        name,
        value: ms,
        shown: `${duration(ms)} (${shareOf(ms)})`,
        spoken: `${duration(ms)}, ${shareOf(ms)} of measured time`,
      }))}
      note={`Of ${duration(measured)} measured, the participant spoke ${shareOf(metrics.participantMs)} of the time and Stephen ${shareOf(metrics.interviewerMs)}.`}
    />
  );
};

const recordingWords = (recording: RecordingState): string => {
  switch (recording.kind) {
    case "unknown": {
      return notRecorded;
    }
    case "declined": {
      return "Off — no audio kept";
    }
    case "awaiting": {
      return "Required — awaiting consent";
    }
    case "removed": {
      return recording.required
        ? "Removed by participant (interview ended)"
        : "Removed by participant";
    }
    case "kept": {
      return recording.required
        ? "Required to take part (staff quality review)"
        : "Optional opt-in (staff quality review)";
    }
    default: {
      return recording satisfies never;
    }
  }
};

const trainingAllowed = (interview: LabDetail) =>
  interview.configuration?.trainingAllowed === true;

const trainingPermission = (interview: LabDetail): KeyValueItem =>
  item(
    "training",
    "Audio training for Stephen",
    trainingAllowed(interview) ? "Allowed" : "Not allowed",
    "uses"
  );

const configurationItems = (
  interview: LabDetail,
  recording: RecordingState
): KeyValueItem[] => {
  const { configuration } = interview;
  const uses = [
    item("recording", "Audio recording", recordingWords(recording), "uses"),
    trainingPermission(interview),
  ];
  return [
    item("version", "Interviewer version", interview.version, "version"),
    ...(configuration === undefined
      ? [item("configuration", "Configuration", notRecorded, "version")]
      : [
          item(
            "prompt",
            "Prompt",
            recorded(configuration.promptVersion),
            "version"
          ),
          item("model", "Model", recorded(configuration.model), "version"),
          item("voice", "Voice", recorded(configuration.voice), "version"),
          item(
            "settings",
            "Conversation settings",
            recorded(configuration.conversationSettings),
            "version"
          ),
          item(
            "rubric",
            "Review rubric",
            recorded(configuration.rubricRevision),
            "version"
          ),
          item(
            "assignment",
            "Version assignment",
            assignmentWords[configuration.assignmentMode],
            "assignment"
          ),
          item(
            "active",
            "Active versions at invite",
            configuration.activeVersions.length === 0
              ? notRecorded
              : formatList(configuration.activeVersions),
            "assignment"
          ),
        ]),
    ...uses,
  ];
};

const recordingNote = (
  recording: Exclude<RecordingState, { kind: "kept" }>
): string => {
  switch (recording.kind) {
    case "unknown": {
      return "Held before audio recording was available. No audio is kept.";
    }
    case "declined": {
      return "The participant declined optional audio recording under an earlier notice. No audio is kept.";
    }
    case "awaiting": {
      return "Audio recording is required to take part. The participant hasn’t agreed to the current notice yet, so no audio is kept.";
    }
    case "removed": {
      return recording.required
        ? "The participant stopped recording, which ended the interview. All audio is deleted; the transcript stays until deletion or expiry."
        : "The participant removed the recording. All audio is deleted and nothing more is recorded.";
    }
    default: {
      return recording satisfies never;
    }
  }
};

// Never promise the audio holds the whole conversation: say where it can't.
const whenRecorded =
  "Audio captures only live conversation with Stephen — never the sound check, guide, pauses, or time after leaving. Muting excludes the participant’s mic. Dropped connections or failed uploads leave gaps, and at most 1 hour of audio is stored, so check the transcript for missing moments.";

const unfinished =
  "Interview in progress. Audio includes only clips uploaded so far; final clips may still be arriving.";
const endedEarly =
  "This interview ended before completion. Audio includes only clips uploaded before the link was revoked.";

// The player is the only way in: clips are read as they play and let go
// after (playback.tsx), so say so without promising more than that.
const privacy =
  "Private to Grasp staff for research and quality review. Clips load only as you play them; there’s no download option.";

const keptItems = (
  interview: LabDetail,
  recording: Extract<RecordingState, { kind: "kept" }>
): KeyValueItem[] => {
  const { clips, total } = recording.session;
  const near = linesNearAudio(
    recording.session,
    interview.lineTimes,
    interview.progress?.lines ?? []
  );
  return [
    item(
      "terms",
      "Recording terms",
      recording.required
        ? "Required to take part"
        : "Optional (earlier notice opt-in)",
      "consent"
    ),
    item(
      "consent",
      recording.required ? "Agreed" : "Opted in",
      `${formatTime(new Date(recording.consentedAt))} UTC`,
      "consent"
    ),
    item(
      "kept",
      "Audio kept",
      clips.length === 0
        ? "None yet"
        : `${duration(total)} (${clips.length} ${plural(clips.length, "clip", "clips")})`,
      "audio"
    ),
    item(
      "time",
      "Active interview time",
      interview.durationMs === 0 ? "Not timed" : duration(interview.durationMs),
      "audio"
    ),
    ...(near === null
      ? []
      : [
          item(
            "lines",
            "Transcript lines near audio",
            `${near.near} of ${near.timed}`,
            "audio"
          ),
        ]),
    ...(clips.length === 0
      ? []
      : [item("channels", "Channels", channelWords(clips), "audio")]),
    item(
      "deleted",
      "Scheduled deletion",
      `With interview, by ${formatTime(new Date(interview.expiresAt))} UTC`,
      "uses"
    ),
    trainingPermission(interview),
  ];
};

const recordingStyles = stylex.create({
  // The player and what is heard with it, the transcript after them: a
  // block of its own, so the player can stay docked while it scrolls.
  review: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    minWidth: 0,
  },
});

/**
 * An interview's audio: the player first, then what its participant
 * agreed to and what is kept, folded. `children` (the transcript) come
 * after the player, which stays in view while they scroll.
 */
export const InterviewRecording = ({
  interview,
  ask,
  onPlayer,
  children,
}: {
  interview: LabDetail;
  /** How the recording's clips are asked of Research: `requestLab` by default. */
  ask?: AskResearch;
  /** Hears the player once it is there, and null once it goes. */
  onPlayer?: (player: RecordingPlayback | null) => void;
  children?: ReactNode;
}) => {
  const recording = recordingOf(interview);
  if (recording.kind !== "kept") {
    return (
      <PagePart id="recording" title="Recording" description={privacy}>
        <PartNote>{recordingNote(recording)}</PartNote>
        {children}
      </PagePart>
    );
  }
  const { session } = recording;
  const lines = interview.progress?.lines ?? [];
  const marks = marksOf(session, interview.lineTimes, lines).map((mark) => ({
    ...mark,
    speaker: lines[mark.line]?.from === "person" ? "Participant" : "Stephen",
  }));
  const last = session.clips.at(-1)?.clip.id ?? "";
  const { clips, total } = session;
  return (
    <PagePart
      id="recording"
      title="Recording"
      description={[
        clips.length === 0
          ? "No audio yet"
          : `${duration(total)} of audio in ${clips.length} ${plural(clips.length, "clip", "clips")}`,
        recording.required ? "required to take part" : "optional opt-in",
        trainingAllowed(interview)
          ? "audio training allowed"
          : "audio training not allowed",
      ].join(" · ")}
    >
      <PartNote>{privacy}</PartNote>
      {interview.completedAt === null ? (
        <PartNote>
          {interview.status === "revoked" ? endedEarly : unfinished}
        </PartNote>
      ) : null}
      <div {...stylex.props(recordingStyles.review)}>
        {clips.length === 0 ? (
          <PartNote>{`No audio clips saved yet. ${whenRecorded}`}</PartNote>
        ) : (
          <>
            <RecordingPlayer
              key={`${interview.id}-${clips.length}-${last}`}
              session={session}
              read={readFromResearch(interview.id, ask)}
              marks={marks}
              onPlayer={onPlayer}
            />
            <PartNote>{whenRecorded}</PartNote>
          </>
        )}
        <Accordion>
          <AccordionItem value="recording">
            <AccordionTrigger>Recording terms and what’s kept</AccordionTrigger>
            <AccordionContent>
              <div {...stylex.props(styles.measured)}>
                <KeyValueList
                  orientation="horizontal"
                  divided
                  items={keptItems(interview, recording)}
                />
                {clips.length === 0 ? null : (
                  <PartNote>
                    {`Clips play end to end. Lines are timestamped when saved and clips use the participant’s device time, so playing from a line starts about ${leadMs / 1000} seconds before it was saved.`}
                  </PartNote>
                )}
              </div>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
        {children}
      </div>
    </PagePart>
  );
};

/**
 * How one interview's conversation went, by the participant's browser's
 * estimate, and which version ran it and what its record may be used
 * for: reference for a review, each folded under what it holds.
 */
export const ConversationMeasures = ({
  interview,
}: {
  interview: LabDetail;
}) => (
  <>
    <PagePart
      id="timing"
      title="Conversation timing (browser estimate)"
      description="Estimated in the participant’s browser while speaking, not from the recording."
    >
      {interview.metrics === undefined ? (
        <PartNote>
          Not measured. Available only for consented voice interviews held after
          timing measurement began.
        </PartNote>
      ) : (
        <Accordion>
          <AccordionItem value="timing">
            <AccordionTrigger>
              Speaking time, response gaps and connection problems
            </AccordionTrigger>
            <AccordionContent>
              <div {...stylex.props(styles.measured)}>
                <SpeakingTime metrics={interview.metrics} />
                <KeyValueList
                  orientation="horizontal"
                  divided
                  items={metricItems(interview.metrics)}
                />
                <PartNote>
                  Rough browser estimates — background noise and detector
                  latency shift them, and reconnects combine into the same
                  totals.
                </PartNote>
              </div>
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      )}
    </PagePart>
    <PagePart
      id="version"
      title="Version and allowed uses"
      description="Configuration snapshot and consent terms for this interview."
    >
      <Accordion>
        <AccordionItem value="version">
          <AccordionTrigger>
            {`${interview.version} · prompt, model, voice and audio uses`}
          </AccordionTrigger>
          <AccordionContent>
            <div {...stylex.props(styles.measured)}>
              <KeyValueList
                orientation="horizontal"
                divided
                items={configurationItems(interview, recordingOf(interview))}
              />
              <PartNote>
                Recording is required for new interviews. Grasp may use audio to
                train Stephen only with separate opt-in permission (earlier
                agreements never qualify). Participants can stop training use
                without ending the interview; removing audio, revoking the link,
                or deleting the interview also stops future training.
              </PartNote>
            </div>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </PagePart>
  </>
);

/**
 * What one interview measured and kept, which version ran it and what it
 * may be used for.
 */
export const ConversationDetails = ({
  interview,
  ask,
}: {
  interview: LabDetail;
  /** How the recording's clips are asked of Research: `requestLab` by default. */
  ask?: AskResearch;
}) => (
  <>
    <InterviewRecording interview={interview} ask={ask} />
    <ConversationMeasures interview={interview} />
  </>
);
