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
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { formatTime } from "../admin/format.ts";
import { EmptyPart, PagePart, PartNote } from "../admin/page-part.tsx";
import { duration, formatList, formatMonth, plural } from "../admin/words.ts";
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
  roleNote,
} from "./comparison.ts";
import type { Filters } from "./comparison.ts";
import { readFromResearch, RecordingPlayer } from "./playback.tsx";
import type { AskResearch, ReadClip } from "./playback.tsx";
import {
  channelWords,
  leadMs,
  linesNearAudio,
  marksOf,
  recordingOf,
} from "./recording.ts";
import type { RecordingState } from "./recording.ts";
import type { Outcome } from "./summary.ts";
import {
  anyValue,
  estimateNote,
  languages,
  playedAsAssigned,
  variantWords,
} from "./words.ts";

const styles = stylex.create({
  filters: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 11rem), 1fr))",
    gap: space["4"],
  },
  cell: { display: "grid", justifyItems: "end" },
  notes: { display: "grid", gap: space["1"] },
});

const Choice = ({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly (readonly [string, string])[];
}) => (
  <Field>
    <FieldLabel>{label}</FieldLabel>
    <NativeSelect
      value={value}
      onChange={(event) => {
        onChange(event.target.value);
      }}
    >
      {options.map(([option, words]) => (
        <NativeSelectOption key={option} value={option}>
          {words}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  </Field>
);

const Value = ({ value, basis }: { value: string; basis?: string }) => (
  <span {...stylex.props(styles.cell)}>
    <span>{value}</span>
    {basis === undefined || basis === "" ? null : (
      <Text size="xs" color="muted">
        {basis}
      </Text>
    )}
  </span>
);

const howMeasured = [
  "Conversation figures are estimated in the participant’s browser while they speak, not from any recording. Background noise, the detector’s delay and the voice service’s own delay all shift them.",
  "Response gap: from the end of the participant’s words to the interviewer starting to speak, averaged over every measured response. Overlaps don’t count.",
  "Interviewer share of speech: of the time one side alone spoke. Both speaking: of all measured time.",
  "Interruptions: the participant starting to speak while the interviewer speaks, per 10 minutes measured. A rough sign only.",
  "Screen size is a rough category of the browser’s width, not the device itself.",
  "Discovery scores count only facts the interviewer noted and the participant approved unchanged. The participant’s browser supplies the notes. Check unusual scores against the conversation.",
  "The raw score counts each fact once. The weighted score counts surface facts once, operational facts twice and hidden facts three times. Revisions without depths have no weighted score.",
  `${estimateNote} Interviews without a role review are excluded from these estimates.`,
  "“Played as assigned only” includes interviews where the AI found that both the speaking style and the facts matched the assigned role. A different style or a contradiction triggers the “Off script” flag.",
  "The review estimates whether the participant volunteered each fact, shared it after a direct question or waited for a follow-up.",
  "The review checks each distinct note against what the participant said. The accuracy figure excludes uncertain notes. Check possibly unsupported notes against the transcript.",
  "Corrections include facts the participant edited, took out or added during read-back.",
  "Audio kept: of the current interviews that started, those with audio saved, and the length kept. New interviews require recording to take part; earlier ones kept audio only with a separate opt-in. Audio has gaps, so its length is not the length of the conversation. Grasp uses audio for research and quality review and deletes it with the interview. Training Stephen requires separate permission for each interview.",
  "Small groups vary a lot by chance. Compare versions only once each has a fair number of completed interviews.",
];

/**
 * Every interviewer version side by side, within one persona revision or
 * own work, with optional filters. For the results page.
 */
export const ConversationComparison = ({
  rows,
}: {
  rows: readonly Outcome[];
}) => {
  const groups = groupsOf(rows);
  const [filters, setFilters] = useState<Filters>({
    group: groups[0]?.key ?? "",
    variant: anyValue,
    locale: anyValue,
    device: anyValue,
    month: anyValue,
    role: anyValue,
  });
  // A refresh can take away the chosen group: the newest one stands in.
  const group =
    groups.find((option) => option.key === filters.group) ?? groups[0];
  if (group === undefined) {
    return (
      <PagePart title="Interviewer versions compared">
        <EmptyPart>No interviews to compare yet.</EmptyPart>
      </PagePart>
    );
  }
  const set = (change: Partial<Filters>) => {
    setFilters((current) => ({ ...current, ...change }));
  };
  const inGroup = rows.filter((row) => groupOf(row) === group.key);
  const showRoleReview = inGroup.some((row) => row.roleReview !== undefined);
  const versions = compare(
    matching(rows, {
      ...filters,
      group: group.key,
      role: showRoleReview ? filters.role : anyValue,
    })
  );
  const role = showRoleReview
    ? roleNote(
        matching(rows, { ...filters, group: group.key, role: anyValue }),
        filters.role
      )
    : null;
  const limits = [
    ...limitsOf(versions, filters, group.persona),
    ...(role === null ? [] : [role]),
  ];
  return (
    <PagePart
      title="Interviewer versions compared"
      description="Every version that interviewed one persona revision, or participants’ own work. Figures are never combined across revisions."
    >
      <div {...stylex.props(styles.filters)}>
        <Choice
          label="Interviews"
          value={group.key}
          onChange={(value) => {
            set({
              group: value,
              role: anyValue,
              variant: anyValue,
              locale: anyValue,
              month: anyValue,
            });
          }}
          options={groups.map((option) => [option.key, option.label])}
        />
        {group.persona ? (
          <Choice
            label="Variant"
            value={filters.variant}
            onChange={(value) => {
              set({ variant: value });
            }}
            options={[
              [anyValue, "All variants"],
              ...personaVariants.map(
                (variant) => [variant, variantWords[variant].label] as const
              ),
            ]}
          />
        ) : null}
        {showRoleReview ? (
          <Choice
            label="Role play"
            value={filters.role}
            onChange={(value) => {
              set({ role: value });
            }}
            options={[
              [anyValue, "All interviews"],
              [playedAsAssigned, "Played as assigned only"],
            ]}
          />
        ) : null}
        <Choice
          label="Language"
          value={filters.locale}
          onChange={(value) => {
            set({ locale: value });
          }}
          options={[
            [anyValue, "All languages"],
            ...localesOf(inGroup).map(
              (locale) => [locale, languages[locale]] as const
            ),
          ]}
        />
        <Choice
          label="Screen size"
          value={filters.device}
          onChange={(value) => {
            set({ device: value });
          }}
          options={[
            [anyValue, "All screen sizes"],
            ...devices.map((device) => [device, deviceWords[device]] as const),
          ]}
        />
        <Choice
          label="Invited in"
          value={filters.month}
          onChange={(value) => {
            set({ month: value });
          }}
          options={[
            [anyValue, "Any month"],
            ...monthsOf(inGroup).map(
              (month) => [month, formatMonth(month)] as const
            ),
          ]}
        />
      </div>
      {versions.length === 0 ? (
        <EmptyPart>No interviews match these filters.</EmptyPart>
      ) : (
        <Table caption="Each column is one interviewer version, the first one used on the left. Small grey words say what a figure rests on.">
          <TableHeader>
            <TableRow>
              <TableHead>Measure</TableHead>
              {versions.map((figures) => (
                <TableHead key={figures.version} align="end">
                  {figures.version}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {measuresOf(versions, group.persona).flatMap(
              ({ title, measures }) => [
                <TableRow key={title}>
                  <TableCell rowHeader colSpan={versions.length + 1}>
                    <Text size="sm" weight="medium">
                      {title}
                    </Text>
                  </TableCell>
                </TableRow>,
                ...measures.map(({ label, cells }) => (
                  <TableRow key={`${title}-${label}`}>
                    <TableCell rowHeader>{label}</TableCell>
                    {cells.map((cell, index) => (
                      <TableCell
                        key={versions[index]?.version ?? index}
                        align="end"
                      >
                        <Value {...cell} />
                      </TableCell>
                    ))}
                  </TableRow>
                )),
              ]
            )}
          </TableBody>
        </Table>
      )}
      {limits.length === 0 ? null : (
        <div {...stylex.props(styles.notes)}>
          {limits.map((limit) => (
            <PartNote key={limit}>{limit}</PartNote>
          ))}
        </div>
      )}
      <Accordion>
        <AccordionItem value="measured">
          <AccordionTrigger>How these are measured</AccordionTrigger>
          <AccordionContent>
            <div {...stylex.props(styles.notes)}>
              {howMeasured.map((line) => (
                <PartNote key={line}>{line}</PartNote>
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
): KeyValueItem[] => {
  const measured =
    metrics.participantMs +
    metrics.interviewerMs +
    metrics.silenceMs +
    metrics.overlapMs;
  const time = (ms: number) =>
    measured === 0
      ? duration(ms)
      : `${duration(ms)} (${Math.round((ms / measured) * 100)}%)`;
  return [
    {
      id: "device",
      label: "Screen size",
      value: deviceWords[metrics.device],
      group: "where",
    },
    {
      id: "participant",
      label: "Participant speaking",
      value: time(metrics.participantMs),
      group: "time",
    },
    {
      id: "interviewer",
      label: "Interviewer speaking",
      value: time(metrics.interviewerMs),
      group: "time",
    },
    {
      id: "silence",
      label: "Neither speaking",
      value: time(metrics.silenceMs),
      group: "time",
    },
    {
      id: "overlap",
      label: "Both speaking",
      value: time(metrics.overlapMs),
      group: "time",
    },
    {
      id: "gap",
      label: "Average response gap",
      value:
        metrics.responses === 0
          ? "No responses measured"
          : `${duration(metrics.responseMs / metrics.responses)} over ${metrics.responses} ${plural(metrics.responses, "response", "responses")}`,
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
};

const recordingWords = (recording: RecordingState): string => {
  switch (recording.kind) {
    case "unknown": {
      return notRecorded;
    }
    case "declined": {
      return "Off, no audio kept";
    }
    case "awaiting": {
      return "Required, not agreed yet";
    }
    case "removed": {
      return recording.required
        ? "Removed by the participant, which ended the interview"
        : "Removed by the participant";
    }
    case "kept": {
      return recording.required
        ? "Required to take part, for staff quality review"
        : "On by opt-in, for staff quality review";
    }
    default: {
      return recording satisfies never;
    }
  }
};

const trainingPermission = (interview: LabDetail): KeyValueItem =>
  item(
    "training",
    "Audio training for Stephen",
    interview.configuration?.trainingAllowed === true
      ? "Allowed"
      : "Not allowed",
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
            "How the version was chosen",
            assignmentWords[configuration.assignmentMode],
            "assignment"
          ),
          item(
            "active",
            "Versions in use then",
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
      return "Held before audio could be recorded. No audio is kept.";
    }
    case "declined": {
      return "The participant didn’t opt in to audio recording, which was optional when they agreed. No audio is kept.";
    }
    case "awaiting": {
      return "Audio recording is required to take part. The participant hasn’t agreed to the current notice, so the interview can’t go on until they do. No audio is kept.";
    }
    case "removed": {
      return recording.required
        ? "The participant removed the recording, which ended the interview. Its audio is deleted and nothing more is recorded. The transcript stays until the interview is deleted."
        : "The participant removed the recording. Its audio is deleted and nothing more is recorded.";
    }
    default: {
      return recording satisfies never;
    }
  }
};

// Never promise the audio holds the whole conversation: say where it can't.
const whenRecorded =
  "Audio is recorded only while the participant talks with Stephen: not the sound check, the guide or pauses, nor after they leave. While they’re muted, their microphone isn’t recorded. A dropped connection or a clip that didn’t upload leaves a gap, and at most an hour of audio is kept, so check the transcript for what the audio misses.";

const unfinished =
  "The interview isn’t finished. The audio holds only what was uploaded so far: the participant may have left early, or the last clips may still be on their way.";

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
      "Recording",
      recording.required
        ? "Required to take part"
        : "Optional, opted in on an earlier notice",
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
        ? "None"
        : `${duration(total)} in ${clips.length} ${plural(clips.length, "clip", "clips")}`,
      "audio"
    ),
    item(
      "time",
      "Time in the interview",
      interview.durationMs === 0 ? "Not timed" : duration(interview.durationMs),
      "audio"
    ),
    ...(near === null
      ? []
      : [
          item(
            "lines",
            "Lines saved near audio",
            `${near.near} of ${near.timed}`,
            "audio"
          ),
        ]),
    ...(clips.length === 0
      ? []
      : [item("channels", "Channels", channelWords(clips), "audio")]),
    item(
      "deleted",
      "Deleted",
      `With the interview, by ${formatTime(new Date(interview.expiresAt))} UTC`,
      "uses"
    ),
    trainingPermission(interview),
  ];
};

/** An interview's audio: what its participant agreed to, what is kept, and the player. */
const Recording = ({
  interview,
  read,
}: {
  interview: LabDetail;
  read: ReadClip;
}) => {
  const recording = recordingOf(interview);
  if (recording.kind !== "kept") {
    return (
      <PagePart
        title="Recording"
        description="Grasp staff can listen for research and quality review."
      >
        <PartNote>{recordingNote(recording)}</PartNote>
      </PagePart>
    );
  }
  const { session } = recording;
  const lines = interview.progress?.lines ?? [];
  const marks = marksOf(session, interview.lineTimes, lines).map((mark) => ({
    ...mark,
    speaker: lines[mark.line]?.from === "person" ? interview.name : "Stephen",
  }));
  const last = session.clips.at(-1)?.clip.id ?? "";
  return (
    <PagePart
      title="Recording"
      description="Grasp staff can listen for research and quality review."
    >
      <KeyValueList
        orientation="horizontal"
        divided
        items={keptItems(interview, recording)}
      />
      {interview.completedAt === null ? (
        <PartNote>{unfinished}</PartNote>
      ) : null}
      {session.clips.length === 0 ? (
        <PartNote>{`No audio kept. ${whenRecorded}`}</PartNote>
      ) : (
        <>
          <RecordingPlayer
            key={`${interview.id}-${session.clips.length}-${last}`}
            session={session}
            read={read}
            marks={marks}
          />
          <PartNote>
            {`${whenRecorded} The player joins the clips and skips what wasn’t recorded. Lines are timed when they were saved, not when spoken, and clip times come from the participant’s device, so a line plays from about ${leadMs / 1000} seconds before it was saved.`}
          </PartNote>
        </>
      )}
    </PagePart>
  );
};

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
    <Recording
      interview={interview}
      read={readFromResearch(interview.id, ask)}
    />
    <PagePart
      title="Conversation measurements"
      description="Estimated in the participant’s browser while they spoke, not from the recording."
    >
      {interview.metrics === undefined ? (
        <PartNote>
          Not measured. Measurements exist only for voice interviews the
          participant agreed to, held after measuring began.
        </PartNote>
      ) : (
        <>
          <KeyValueList
            orientation="horizontal"
            divided
            items={metricItems(interview.metrics)}
          />
          <PartNote>
            Rough estimates: background noise and the detector’s delay shift
            them, and interruptions are only a sign. Reconnects count in the
            same totals.
          </PartNote>
        </>
      )}
    </PagePart>
    <PagePart
      title="Version and allowed uses"
      description="What ran this interview, and what its record may be used for."
    >
      <KeyValueList
        orientation="horizontal"
        divided
        items={configurationItems(interview, recordingOf(interview))}
      />
      <PartNote>
        Recording is required for new interviews. Grasp may use audio to train
        and improve Stephen only with separate permission. Earlier agreements
        don’t qualify. Participants can withdraw training permission and still
        take part. Removing audio or deleting the interview also stops future
        training use.
      </PartNote>
    </PagePart>
  </>
);
