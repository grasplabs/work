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
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import { Text } from "@grasp-os/ui/components/text";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  Icon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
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
  sampleKey,
} from "./comparison.ts";
import type { Filters, Group } from "./comparison.ts";
import { readFromResearch, RecordingPlayer } from "./playback.tsx";
import type { AskResearch, RecordingPlayback } from "./playback.tsx";
import {
  channelWords,
  clock,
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
  controls: { display: "grid", gap: space["3"], minWidth: 0 },
  // Mobile first: the group on a row of its own, then two choices to a
  // row; on a wide page every one on a single row, the group widest and
  // More filters at its end, level with the fields' boxes.
  filters: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-end",
    gap: space["4"],
    minWidth: 0,
  },
  group: { flexGrow: 2, flexShrink: 1, flexBasis: "16rem", minWidth: 0 },
  choice: { flexGrow: 1, flexShrink: 1, flexBasis: "7.5rem", minWidth: 0 },
  more: { flexShrink: 0 },
  // The rarer filters, under the row once opened.
  rare: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-end",
    gap: space["4"],
    maxWidth: "32rem",
  },
  sample: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
  },
  chosen: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  measured: { display: "grid", gap: space["4"] },
  notes: { display: "grid", gap: space["2"] },
  list: {
    display: "grid",
    gap: space["2"],
    margin: 0,
    paddingInlineStart: 0,
    listStyleType: "none",
  },
});

// The filters that narrow a group, as they are before anyone narrows it.
const unfiltered = {
  variant: anyValue,
  locale: anyValue,
  device: anyValue,
  month: anyValue,
  role: anyValue,
} as const;

/**
 * The comparison's filters: the group, variant, role play and language in
 * view, on one row where the page is wide enough; screen size and month,
 * seldom used, folded under More filters, each one set showing as a chip
 * that takes it away while folded; and how many interviews are shown,
 * with Clear filters once any is narrowed. Focus that a chip or Clear
 * filters held moves to More filters as they go.
 */
const ComparisonFilters = ({
  filters,
  set,
  groups,
  group,
  inGroup,
  showRole,
  sample,
}: {
  /** The filters as they apply: a filter the group can't take is `anyValue`. */
  filters: Filters;
  set: (change: Partial<Filters>) => void;
  groups: readonly Group[];
  group: Group;
  inGroup: readonly Outcome[];
  showRole: boolean;
  /** How many interviews and versions are shown, in words. */
  sample: string;
}) => {
  const [more, setMore] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const screens = [
    { value: anyValue, label: "All sizes" },
    ...devices.map((device) => ({ value: device, label: deviceWords[device] })),
  ];
  const months = [
    { value: anyValue, label: "Any month" },
    ...monthsOf(inGroup).map((month) => ({
      value: month,
      label: formatMonth(month),
    })),
  ];
  const narrowed = [
    filters.variant,
    filters.locale,
    filters.device,
    filters.month,
    filters.role,
  ].some((value) => value !== anyValue);
  // Each rarer filter set, as its chip says it, and what takes it away.
  const chips = [
    ...(filters.device === anyValue
      ? []
      : [
          {
            words: `Screen size: ${screens.find((item) => item.value === filters.device)?.label ?? filters.device}`,
            clear: { device: anyValue },
          },
        ]),
    ...(filters.month === anyValue
      ? []
      : [
          {
            words: `Invited in: ${formatMonth(filters.month)}`,
            clear: { month: anyValue },
          },
        ]),
  ];
  return (
    <Collapsible asChild open={more} onOpenChange={setMore}>
      <div {...stylex.props(styles.controls)}>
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
              style={styles.choice}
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
          {showRole ? (
            <ChoiceField
              label="Role play"
              name="compare-role"
              style={styles.choice}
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
            style={styles.choice}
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
          <CollapsibleTrigger asChild>
            <Button ref={moreButton} variant="outline" style={styles.more}>
              {chips.length === 0
                ? "More filters"
                : `More filters (${chips.length})`}
              <Icon icon={more ? ChevronUpIcon : ChevronDownIcon} />
            </Button>
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent>
          <div {...stylex.props(styles.rare)}>
            <ChoiceField
              label="Screen size"
              name="compare-screen"
              style={styles.choice}
              value={filters.device}
              onChange={(value) => {
                set({ device: value });
              }}
              items={screens}
            />
            <ChoiceField
              label="Invited in"
              name="compare-month"
              style={styles.choice}
              value={filters.month}
              onChange={(value) => {
                set({ month: value });
              }}
              items={months}
            />
          </div>
        </CollapsibleContent>
        <div {...stylex.props(styles.sample)}>
          <Text size="sm" color="muted">
            <output>{sample}</output>
          </Text>
          {narrowed ? (
            <div {...stylex.props(styles.chosen)}>
              {more
                ? null
                : chips.map(({ words, clear }) => (
                    <Badge
                      key={words}
                      variant="secondary"
                      onRemove={() => {
                        set(clear);
                        if (chips.length === 1) {
                          moreButton.current?.focus();
                        }
                      }}
                    >
                      {words}
                    </Badge>
                  ))}
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  set(unfiltered);
                  moreButton.current?.focus();
                }}
              >
                <Icon icon={XIcon} />
                Clear filters
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </Collapsible>
  );
};

/**
 * Every interviewer version side by side, within one persona revision or
 * own work, with optional filters (ComparisonFilters). For the results
 * page.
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
  const inGroup = rows.filter((row) => groupOf(row) === group.key);
  const showRoleReview =
    group.persona && inGroup.some((row) => row.roleReview !== undefined);
  const effective: Filters = {
    ...filters,
    group: group.key,
    variant: group.persona ? filters.variant : anyValue,
    role: showRoleReview ? filters.role : anyValue,
  };
  const shown = matching(rows, effective);
  const versions = compare(shown, added);
  const role = showRoleReview
    ? roleNote(
        matching(rows, { ...effective, role: anyValue }),
        filters.role,
        "across all versions"
      )
    : null;
  const limits = [
    ...limitsOf(versions, effective, group.persona),
    ...(role === null ? [] : [role]),
  ];
  return (
    <PagePart
      title="Compare interviewer versions"
      description="Side-by-side results within one persona revision or own work."
    >
      <ComparisonFilters
        filters={effective}
        set={(change) => {
          setFilters((current) => ({ ...current, ...change }));
        }}
        groups={groups}
        group={group}
        inGroup={inGroup}
        showRole={showRoleReview}
        sample={
          versions.length === 0
            ? "No interviews match these filters."
            : `${shown.length} of ${inGroup.length} ${plural(inGroup.length, "interview", "interviews")} · ${versions.length} ${plural(versions.length, "version", "versions")}`
        }
      />
      {limits.length === 0 ? null : (
        <Alert variant="info">
          <AlertTitle>Read with care</AlertTitle>
          <AlertDescription>
            {limits.length === 1 ? (
              limits[0]
            ) : (
              <ul {...stylex.props(styles.list)}>
                {limits.map((limit) => (
                  <li key={limit}>{limit}</li>
                ))}
              </ul>
            )}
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
            sampleKey={sampleKey({ persona: group.persona, timing: true })}
            columns={versions.map(({ version, interviews }) => ({
              name: version,
              detail: `${interviews} ${plural(interviews, "interview", "interviews")}`,
            }))}
            groups={measuresOf(versions, group.persona)}
          />
        </>
      )}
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
      scale={`Share of the ${duration(measured)} measured by the browser.`}
      max={measured}
      rows={parts.map(([name, ms]) => ({
        name,
        value: ms,
        shown: `${duration(ms)} (${shareOf(ms)})`,
        spoken: `${duration(ms)}, ${shareOf(ms)} of measured time`,
      }))}
      note="When both spoke at once, that time counts only under “Both speaking”."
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
        ? "Required to take part"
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
      return "The participant hasn’t agreed to the current notice yet (recording and Stephen audio training required). No audio is kept.";
    }
    case "removed": {
      return recording.required
        ? "The participant stopped recording, which ended the interview. All audio is deleted, and the transcript stays until deletion or expiry."
        : "The participant removed the recording. All audio is deleted and nothing more is recorded.";
    }
    default: {
      return recording satisfies never;
    }
  }
};

// Never promise the audio holds the whole conversation: keep the core caveat in view
// and place the secondary details inside the recording disclosure.
const whenRecorded =
  "Audio captures only live conversation with Stephen (up to 1 hour) — check the transcript for missing moments.";
const recordingGaps =
  "Excludes the sound check, guide, pauses, muted participant mic, and time after leaving. Dropped connections or failed uploads leave gaps.";

const unfinished =
  "Interview in progress. Only clips uploaded so far appear here. Final clips may still arrive.";
const endedEarly =
  "Interview ended early. Only clips uploaded before the link was revoked appear here.";

// The player is the only way in: clips are read as they play and let go
// after (playback.tsx), so say so without promising more than that.
const privacy = (allowed: boolean) =>
  `Only Grasp staff can play these clips for research and quality review. Clips stream on playback with no download option. ${
    allowed
      ? "The participant also allows Grasp to use this audio to train Stephen."
      : "Grasp can’t use this audio to train Stephen."
  }`;

const keptItems = (
  interview: LabDetail,
  recording: Extract<RecordingState, { kind: "kept" }>
): KeyValueItem[] => {
  const { clips } = recording.session;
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
      "time",
      "Active interview time",
      interview.durationMs === 0 ? "Not timed" : clock(interview.durationMs),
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
  details: { display: "grid", gap: space["3"] },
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
      <PagePart id="recording" title="Recording">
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
  const allowed = trainingAllowed(interview);
  return (
    <PagePart
      id="recording"
      title="Recording"
      description={[
        clips.length === 0
          ? "No audio yet"
          : `${clock(total)} (${clips.length} ${plural(clips.length, "clip", "clips")})`,
        recording.required ? "required to take part" : "optional opt-in",
        allowed ? "audio training allowed" : "audio training not allowed",
      ].join(" · ")}
    >
      {interview.completedAt === null ? (
        <PartNote>
          {interview.status === "revoked" ? endedEarly : unfinished}
        </PartNote>
      ) : null}
      <div {...stylex.props(recordingStyles.review)}>
        {clips.length === 0 ? null : (
          <RecordingPlayer
            key={`${interview.id}-${clips.length}-${last}`}
            session={session}
            read={readFromResearch(interview.id, ask)}
            marks={marks}
            onPlayer={onPlayer}
          />
        )}
        <div {...stylex.props(recordingStyles.details)}>
          <PartNote>
            {clips.length === 0
              ? `No audio clips saved yet. ${whenRecorded}`
              : whenRecorded}
          </PartNote>
          <Accordion>
            <AccordionItem value="recording">
              <AccordionTrigger>
                Recording terms and what’s kept
              </AccordionTrigger>
              <AccordionContent>
                <div {...stylex.props(styles.measured)}>
                  <KeyValueList
                    orientation="horizontal"
                    divided
                    items={keptItems(interview, recording)}
                  />
                  <div {...stylex.props(styles.notes)}>
                    <PartNote>{privacy(allowed)}</PartNote>
                    <PartNote>
                      {clips.length === 0
                        ? recordingGaps
                        : `${recordingGaps} Clips play end to end. Playing from a transcript line starts about ${leadMs / 1000} seconds before it was saved (device time vs. save time).`}
                    </PartNote>
                  </div>
                </div>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </div>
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
      description="Estimated in the browser while speaking, not from the recording."
    >
      {interview.metrics === undefined ? (
        <PartNote>
          Not measured. Available only for consented voice interviews after
          timing began. Typed and older interviews have no timing.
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
                  Noise and delays can affect these estimates. The totals
                  include time after reconnecting.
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
      description="Configuration snapshot and consent terms."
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
                Current interviews require recording and Stephen audio training.
                Earlier agreements keep their original terms. Participants can
                stop future training without ending the interview. Removing
                audio, revoking the link, or deleting the interview also ends
                training permission.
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
