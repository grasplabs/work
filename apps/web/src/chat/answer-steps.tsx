import { Markdown } from "@grasp-os/ui/components/markdown";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@grasp-os/ui/components/trace";
import type { TraceLineStatus } from "@grasp-os/ui/components/trace";
import {
  CableIcon,
  ChevronDownIcon,
  CodeIcon,
  FileIcon,
  FilePenIcon,
  HourglassIcon,
  Icon,
  LightbulbIcon,
  MessageCircleIcon,
  SearchIcon,
  StickyNoteIcon,
  WrenchIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  focusRing,
  focusRingText,
  visuallyHidden,
} from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { formatList } from "../format.ts";
import type { StepStatus } from "./chat-states.ts";
import { useGliding } from "./gliding.ts";
import type { SourceName } from "./sources.tsx";
import { stepResultOf } from "./step-result.ts";
import type { StepResult } from "./step-result.ts";
import { WorkingWords } from "./working-pill.tsx";

// Everything an answer did, behind one small grey line over its words,
// as T3 Code's work log, Claude and ChatGPT show an answer's work: while
// it works, three dots in a soft round pill with what it does now
// (working-pill.tsx); once done, the pill is gone and the line says how
// long it worked ("Thought for 6s"). It opens to every line of the
// work in the order it happened, each with a quiet mark of its kind: what
// the model thought (its words under its own title), each step it took
// (a search, a file, a connection, a code step, a tool) and what it asked
// the person. A step says how it stands beside it: Didn't work, Refused or
// Retried in quiet words, an hourglass while it waits for the person (the
// card under the answer says what waits, and the line over the work says
// it waits), struck through when the answer stopped before it finished. A
// step that didn't work is drawn as calmly as any other, with no colour
// at all: the answer either went on without it, or says itself what to do
// next. A step opens only to what anyone reads: why it didn't work, in
// one plain sentence; where it read from; the calls its code made, a line
// each as any step. Never its code or arguments, what it logged or
// returned, nor an error as it was given: they stay in the chat's
// transcript, which the model reads. A step with nothing of that to say
// doesn't open.

/** What kind of step it is: its mark. */
export type StepKind =
  | "search"
  | "read"
  | "write"
  | "remember"
  | "connect"
  | "code"
  | "tool";

/** One step of an answer, as the line over it and its own line show it. */
export interface AnswerStep {
  id: string;
  kind: StepKind;
  /** What it did, in the past once finished; as it goes until then. */
  label: string;
  /** What it does while it works: the line over the steps says it. */
  active: string;
  status: StepStatus;
  /** What ran: a code step, or a tool. */
  from: "code" | "tool";
  /** What it gave back, as core gave it to the model (step-result.ts). */
  result: string | undefined;
  /** The calls a code step's code made, in order, each a step of its own. */
  calls: readonly AnswerStep[];
}

/** One line of an answer's work, in the order it happened. */
export type AnswerWork =
  | {
      kind: "thought";
      /** What the model thought, in Markdown, as far as it came. */
      text: string;
      /** It is still arriving. */
      streaming: boolean;
    }
  | { kind: "step"; step: AnswerStep }
  | { kind: "asked"; words: string };

/** A step's status as Trace says it: only one at work has its own; a failed one says so in its own quiet words (`StepWords`). */
const traceStatuses: Readonly<Record<StepStatus, TraceLineStatus | undefined>> =
  {
    writing: "running",
    running: "running",
    waiting: undefined,
    done: undefined,
    retried: undefined,
    failed: undefined,
    refused: undefined,
    stopped: undefined,
  };

/** Each kind of step's mark. */
const kindIcons: Readonly<Record<StepKind, IconData>> = {
  search: SearchIcon,
  read: FileIcon,
  write: FilePenIcon,
  remember: StickyNoteIcon,
  connect: CableIcon,
  code: CodeIcon,
  tool: WrenchIcon,
};

/** Whether a step is at work: its input still written, or running. */
export const stepWorking = (status: StepStatus): boolean =>
  status === "writing" || status === "running";

/** Whether a step failed, at its end or before a later step recovered: its result is why. */
const failedOnce = (status: StepStatus): boolean =>
  status === "failed" || status === "retried";

const pillArrives = stylex.keyframes({
  from: { opacity: 0, transform: `translateY(${space["1"]})` },
  to: { opacity: 1, transform: "none" },
});

// Over words already there, the line makes its own room, the gap under it
// (MessageContent's) too, rather than push them down at once.
const unfold = stylex.keyframes({
  from: {
    height: 0,
    marginBlockEnd: `calc(-1 * ${space["2"]})`,
    overflow: "clip",
    opacity: 0,
  },
  to: {
    height: size.controlDefault,
    marginBlockEnd: 0,
    overflow: "clip",
    opacity: 1,
  },
});

const styles = stylex.create({
  // What a step opens to, under its line: the panel's own room above it,
  // none under (the step's own room ends the row). As wide as its longest
  // line, never wider than the column: long lines wrap there.
  detail: {
    display: "grid",
    rowGap: space["2"],
    width: "max-content",
    maxWidth: "100%",
    minWidth: 0,
    marginBlockEnd: `calc(-1 * ${space["2"]})`,
  },
  label: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  failed: { color: colors.destructive },
  // Why a step didn't work, in one plain sentence.
  reason: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.bodyForeground,
    overflowWrap: "anywhere",
  },
  // That a step didn't work: after its title in the quietest ink, as a
  // note set off by a middle dot, as Grasp sets off a line's meta. The dot
  // and the space before it are drawn, not text, so a screen reader hears
  // the comma before it instead, and the note takes the title's last word
  // with it rather than wrap away alone.
  failedNote: {
    color: colors.subtleForeground,
    whiteSpace: "nowrap",
    "::before": { content: '"\u00A0\u00B7\u00A0" / ""' },
  },
  stopped: { textDecorationLine: "line-through" },
  // A step's words, as an item of the steps' list: no box of their own.
  item: { display: "contents" },
  // Its line as the press that opens it: its words, then a small chevron,
  // in the words' own flow, so the chevron ends their last line.
  press: {
    position: "relative",
    display: "block",
    width: "100%",
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.xs,
    backgroundColor: "transparent",
    color: "inherit",
    fontFamily: "inherit",
    fontSize: "inherit",
    lineHeight: "inherit",
    textAlign: "start",
    cursor: "pointer",
  },
  // A finger needs 44px: an unseen area round the line.
  target: {
    position: "absolute",
    insetInline: 0,
    insetBlock: {
      default: `calc(-1 * ${space["2"]})`,
      [media.pointerCoarse]: `calc((${font.textSmLine} - ${size.tapTarget}) / 2)`,
    },
  },
  // A word joiner before it keeps it on the last word's line.
  chevron: {
    [iconVars.size]: `calc(${size.iconSm} - ${space["1"]})`,
    paddingInlineStart: space["2"],
    whiteSpace: "nowrap",
    color: colors.mutedForeground,
    "::before": { content: '"\u2060" / ""' },
  },
  chevronMark: {
    display: "inline-flex",
    verticalAlign: "middle",
    // Trace's own: to the words' end while closed, down once open.
    transform: {
      default: "rotate(-0.25turn)",
      ":is([aria-expanded=true] > * > *)": "none",
      ":is(:dir(rtl) > * > *)": "rotate(0.25turn)",
      ":is([aria-expanded=true]:dir(rtl) > * > *)": "none",
    },
    transitionProperty: "transform",
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // The line itself, always as tall, so nothing under it moves as it goes
  // from a pill to plain words: the container its words are fitted to.
  work: { containerType: "inline-size" },
  workUnfolds: {
    animationName: { default: unfold, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
  line: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    boxSizing: "border-box",
    gap: space["1"],
    width: "fit-content",
    maxWidth: "100%",
    minHeight: size.controlDefault,
    margin: 0,
    paddingInline: 0,
    paddingBlock: `calc(${space["1"]} + ${space["1"]} / 2)`,
    overflow: "hidden",
    borderWidth: 0,
    borderRadius: `calc(${size.controlDefault} / 2)`,
    backgroundColor: "transparent",
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
    },
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textAlign: "start",
    cursor: "pointer",
    transitionProperty: "background-color, padding-inline, color",
    transitionDuration: {
      default: duration.ui,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  lineWorking: {
    color: colors.bodyForeground,
    animationName: { default: pillArrives, [media.reducedMotion]: "none" },
    animationDuration: duration.mark,
    animationTimingFunction: duration.ease,
    animationFillMode: "backwards",
  },
  // On one line while the width around it still glides to it.
  said: { whiteSpace: "nowrap" },
  saidComes: {
    animationName: { default: pillArrives, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
  lineChevron: {
    [iconVars.size]: `calc(${size.iconSm} - ${space["1"]} / 2)`,
    display: "inline-flex",
    flexShrink: 0,
    transform: {
      default: null,
      ":is([aria-expanded=true] > *)": "rotate(0.5turn)",
    },
    transitionProperty: "transform",
    transitionDuration: {
      default: duration.ui,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  // What waits for the person, in the colour of what needs someone.
  waiting: { color: colors.warning },
  // A mark of its own colour, in the mark's seat as Trace sets it.
  mark: { display: "inline-flex" },
  // A thought's title: a small heading over its words, a little darker than they are.
  thoughtTitle: { color: colors.bodyForeground },
  // A thought's words, on a row of their own under its title, quieter.
  thought: {
    display: "grid",
    flexBasis: "100%",
    minWidth: 0,
    marginBlockStart: space["1"],
    color: colors.mutedForeground,
  },
});

/** One part of what the model thought: its own title for it, where it gave one, and its words. */
interface Thought {
  title: string | undefined;
  body: string;
}

// A line that is only bold: the model's own title for the part that follows.
const titleLine = /^\s*\*\*(?<title>[^*\n]+)\*\*\s*$/u;
// A line that opens or closes fenced code, as Markdown reads it.
const fenceLine = /^\s{0,3}(?:`{3,}|~{3,})/u;

/** The thoughts, cut into parts at each line that is only bold, outside fenced code. */
const thoughtsOf = (text: string): Thought[] => {
  const parts: Thought[] = [];
  let part: Thought = { title: undefined, body: "" };
  let fenced = false;
  for (const line of text.split("\n")) {
    if (fenceLine.test(line)) {
      fenced = !fenced;
    }
    const title = fenced ? undefined : titleLine.exec(line)?.groups?.title;
    if (title === undefined) {
      part.body += `${line}\n`;
    } else {
      if (part.title !== undefined || part.body.trim() !== "") {
        parts.push(part);
      }
      part = { title: title.trim(), body: "" };
    }
  }
  if (part.title !== undefined || part.body.trim() !== "") {
    parts.push(part);
  }
  return parts;
};

/** A line's words, beside its mark: an item of the list, no box of its own. */
const Item = ({ children }: { children: ReactNode }) => (
  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an item inside Trace's line, a span, as Damsko's ChainOfThoughtStep has it
  <span role="listitem" {...stylex.props(styles.item)}>
    {children}
  </span>
);

/** Plain words for how a step that didn't complete ended, by how core recorded it (its `CodeRunStatus`). */
const couldNotRun = msg({
  message: "Grasp couldn't run this step right now.",
  comment:
    "Under a step of an answer that didn't work because the place Grasp runs it failed or restarted: nothing the person did.",
});
const tookTooLong = msg({
  message: "This step took too long, so Grasp stopped it.",
  comment: "Under a step of an answer that ran past its time.",
});
const accessEnded = msg({
  message: "A permission this step used was turned off while it ran.",
  comment:
    "Under a step of an answer that stopped because someone turned off a permission it used.",
});

/** How a run that didn't complete ended (core's `CodeRunStatus`), in plain words: none for one nothing plain can be said of. */
const endedWords: ReadonlyMap<string, MessageDescriptor> = new Map([
  ["crashed", couldNotRun],
  ["load_failed", couldNotRun],
  ["interrupted", couldNotRun],
  ["cpu_exceeded", tookTooLong],
  ["wall_expired", tookTooLong],
  ["revoked", accessEnded],
]);

/** What a failure's words open with that names how it was passed on, not what happened: "Error: ", "Connect failed: ". */
const thrownAs = /^(?:[\w ]*?(?:Error|failed): )+/u;

/**
 * The one sentence a step that didn't work opens to: plain words for how
 * it ended where there are any; for a tool core refused, core's own words,
 * their first line without what they were passed on as; none otherwise (a
 * code step's own error is its code's, for nobody but who builds Grasp).
 */
const failureWords = (
  step: AnswerStep,
  ended: { status: string; error: string } | undefined
): MessageDescriptor | string | undefined => {
  if (ended === undefined || !failedOnce(step.status)) {
    return undefined;
  }
  const words = endedWords.get(ended.status);
  if (words !== undefined || step.from === "code" || ended.status !== "threw") {
    return words;
  }
  const first =
    ended.error
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim()
      .replace(thrownAs, "") ?? "";
  return first === "" ? undefined : first;
};

/** The outside systems a step read from, by their names, as a quiet line. */
const ReadFrom = ({
  readFrom,
  sourceNames,
}: {
  readFrom: readonly string[];
  sourceNames: ReadonlyMap<string, SourceName>;
}) => {
  const { t } = useLingui();
  if (readFrom.length === 0) {
    return null;
  }
  const known = readFrom.flatMap((id) => sourceNames.get(id)?.name ?? []);
  const unknown = readFrom.length - known.length;
  const sources = formatList([
    ...known,
    ...(unknown === 0
      ? []
      : [
          t({
            message: plural(unknown, {
              one: "a connection",
              other: "# connections",
            }),
            comment:
              "Connections a step read from that the page has no name for, as the last item of the list in “Read from {sources}”.",
          }),
        ]),
  ]);
  return (
    <span {...stylex.props(styles.label)}>
      {t({
        message: `Read from ${sources}`,
        comment:
          "The outside systems a step of the answer read from; {sources} is their names, as a list.",
      })}
    </span>
  );
};

/** What a step opens to: why it didn't work, where it read from, then the calls its code made. */
const StepDetail = ({
  reason,
  readFrom,
  sourceNames,
  children,
}: {
  reason: string | undefined;
  readFrom: readonly string[];
  sourceNames: ReadonlyMap<string, SourceName>;
  /** The calls its code made, a line each, after its own words. */
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.detail)}>
    {reason === undefined ? null : (
      <span {...stylex.props(styles.reason)}>{reason}</span>
    )}
    <ReadFrom readFrom={readFrom} sourceNames={sourceNames} />
    {children}
  </div>
);

/** A step's mark: its kind's, an hourglass while it waits for the person; Trace's own working mark while it works. */
const StepMark = ({ step }: { step: AnswerStep }) => {
  if (stepWorking(step.status)) {
    return <TraceIcon />;
  }
  if (step.status === "waiting") {
    return (
      <TraceIcon>
        <span {...stylex.props(styles.mark, styles.waiting)}>
          <Icon icon={HourglassIcon} />
        </span>
      </TraceIcon>
    );
  }
  return (
    <TraceIcon>
      <Icon icon={kindIcons[step.kind]} />
    </TraceIcon>
  );
};

/** A step's words: what it did, then how it stands where that needs saying, struck when stopped. */
const StepWords = ({ step }: { step: AnswerStep }) => {
  const { t } = useLingui();
  const words = stepWorking(step.status) ? step.active : step.label;
  return (
    <>
      <TraceTitle>
        {step.status === "stopped" ? (
          <span {...stylex.props(styles.stopped)}>{words}</span>
        ) : (
          words
        )}
      </TraceTitle>
      {/* Quiet words after the title, read out with it as ", Didn't work". */}
      {step.status === "failed" ? (
        <>
          <span {...stylex.props(visuallyHidden)}>, </span>
          <span {...stylex.props(styles.failedNote)}>
            {t({
              message: "Didn't work",
              comment:
                "Beside a step of an answer that failed, quietly; the answer itself says what to do next.",
            })}
          </span>
        </>
      ) : null}
      {step.status === "refused" ? (
        <TraceDescription>
          <span {...stylex.props(styles.failed)}>{t`Refused`}</span>
        </TraceDescription>
      ) : null}
      {/* The card under the answer says what waits, and is where to act: the
        hourglass says it here, the words only to a screen reader. */}
      {step.status === "waiting" ? (
        <span
          {...stylex.props(visuallyHidden)}
        >{`, ${t`Waiting for you`}`}</span>
      ) : null}
      {step.status === "retried" ? (
        <TraceDescription>{t`Retried`}</TraceDescription>
      ) : null}
      {step.status === "stopped" ? (
        <span {...stylex.props(visuallyHidden)}>{`, ${t`Stopped`}`}</span>
      ) : null}
    </>
  );
};

/** What a person reads of a step's result: where it read from, and how it ended when it didn't complete. */
const resultOf = (step: AnswerStep): StepResult | undefined =>
  step.result === undefined ? undefined : stepResultOf(step.result, step.from);

/** One step: its line, opening to what a person reads of it where there is any. */
const StepLine = ({
  step,
  sourceNames,
}: {
  step: AnswerStep;
  sourceNames: ReadonlyMap<string, SourceName>;
}) => {
  const { t } = useLingui();
  const status = traceStatuses[step.status];
  const result = resultOf(step);
  const run = result?.kind === "run" ? result : undefined;
  const readFrom = run?.readFrom ?? [];
  const words = failureWords(step, run?.ended);
  const reason = typeof words === "object" ? t(words) : words;
  if (
    reason === undefined &&
    readFrom.length === 0 &&
    step.calls.length === 0
  ) {
    return (
      <TraceLine status={status}>
        <StepMark step={step} />
        <Item>
          <StepWords step={step} />
        </Item>
      </TraceLine>
    );
  }
  return (
    <TraceLine status={status}>
      <StepMark step={step} />
      <Item>
        <TraceCollapsible>
          <TraceCollapsibleTrigger asChild>
            <button
              type="button"
              {...stylex.props(styles.press, focusRingText)}
            >
              <span aria-hidden="true" {...stylex.props(styles.target)} />
              <StepWords step={step} />
              <span aria-hidden="true" {...stylex.props(styles.chevron)}>
                <span {...stylex.props(styles.chevronMark)}>
                  <Icon icon={ChevronDownIcon} />
                </span>
              </span>
            </button>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <StepDetail
              readFrom={readFrom}
              reason={reason}
              sourceNames={sourceNames}
            >
              {step.calls.length === 0 ? null : (
                // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Trace draws its lines in divs, which a ul can't hold; its lines are the list's items (Item)
                <div role="list">
                  <Trace>
                    {step.calls.map((call) => (
                      <StepLine
                        key={call.id}
                        sourceNames={sourceNames}
                        step={call}
                      />
                    ))}
                  </Trace>
                </div>
              )}
            </StepDetail>
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Item>
    </TraceLine>
  );
};

/** One part of what the model thought: its title, its words quieter under it, tolerant of unfinished marks while `streaming`. */
const ThoughtLine = ({
  thought,
  streaming,
}: {
  thought: Thought;
  streaming: boolean;
}) => {
  const body = thought.body.trim();
  return (
    <TraceLine>
      <TraceIcon>
        <Icon icon={LightbulbIcon} />
      </TraceIcon>
      <Item>
        {thought.title === undefined ? null : (
          <TraceTitle>
            <span {...stylex.props(styles.thoughtTitle)}>{thought.title}</span>
          </TraceTitle>
        )}
        {body === "" ? null : (
          <span {...stylex.props(styles.thought)}>
            <Markdown size="xs" streaming={streaming}>
              {body}
            </Markdown>
          </span>
        )}
      </Item>
    </TraceLine>
  );
};

/** What the answer asked the person. */
const AskedLine = ({ words }: { words: string }) => (
  <TraceLine>
    <TraceIcon>
      <Icon icon={MessageCircleIcon} />
    </TraceIcon>
    <Item>
      <TraceTitle>{words}</TraceTitle>
    </Item>
  </TraceLine>
);

/** Every line of `work`, in order: a thought's parts, a step, what it asked. */
const WorkLines = ({
  work,
  sourceNames,
}: {
  work: readonly AnswerWork[];
  sourceNames: ReadonlyMap<string, SourceName>;
}) => (
  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Trace draws its lines in divs, which a ul can't hold; its lines are the list's items (Item), as in Damsko's Chain of thought
  <div role="list">
    <Trace>
      {/* Each keeps its place by its order as more arrives: lines never move. */}
      {work.flatMap((each, at) => {
        if (each.kind === "step") {
          return [
            <StepLine
              key={each.step.id}
              sourceNames={sourceNames}
              step={each.step}
            />,
          ];
        }
        if (each.kind === "asked") {
          return [<AskedLine key={at} words={each.words} />];
        }
        return thoughtsOf(each.text).map((thought, part, parts) => (
          <ThoughtLine
            key={`${at}:${part}`}
            streaming={each.streaming && part === parts.length - 1}
            thought={thought}
          />
        ));
      })}
    </Trace>
  </div>
);

/** The step an answer is at: it works on it now. */
export const stepAtWork = (work: readonly AnswerWork[]): string | undefined => {
  for (const each of work) {
    if (each.kind === "step" && stepWorking(each.step.status)) {
      return each.step.active;
    }
  }
  return undefined;
};

/** Whether a step's calls wait for the person, and none is at work: the work waits on them, not on Grasp. */
export const workWaits = (work: readonly AnswerWork[]): boolean =>
  stepAtWork(work) === undefined &&
  work.some((each) => each.kind === "step" && each.step.status === "waiting");

/**
 * All of an answer's work behind one line: `line` once it is done, or
 * that it waits for the person, whose card under the answer says what for;
 * while it goes on (`working`), the pill that says what it does. Opened:
 * every line of `work`, in the order it happened.
 */
export const AnswerSteps = ({
  work,
  line,
  working,
  sourceNames,
  late,
}: {
  work: readonly AnswerWork[];
  line: string;
  /** What Grasp does now, while it works; `says`: more than that it works. */
  working: { words: string; says: boolean } | undefined;
  /** The connections' names, by ID, which name where a step read from. */
  sourceNames: ReadonlyMap<string, SourceName>;
  /** The answer had words before its first step: the line comes over them. */
  late: boolean;
}) => {
  const { t } = useLingui();
  // oxlint-disable-next-line react/hook-use-state -- as the line first came, never replaced
  const [unfolds] = useState(late);
  const [open, setOpen] = useState(false);
  // Opened once: the lines are drawn from then on, so they close as they opened.
  const [opened, setOpened] = useState(false);
  const said = workWaits(work) ? t`Waiting for you` : line;
  let shows = said;
  if (working !== undefined) {
    shows = working.says ? working.words : "";
  }
  const trigger = useGliding<HTMLButtonElement>(shows, "width");
  // Seen at work: what it says once it is done comes into focus in the dots' place.
  const [worked, setWorked] = useState(working !== undefined);
  if (working !== undefined && !worked) {
    setWorked(true);
  }
  return (
    <section
      aria-busy={working !== undefined || undefined}
      aria-label={t`What Grasp did`}
      {...stylex.props(styles.work, unfolds && styles.workUnfolds)}
    >
      <Trace size="sm">
        <TraceCollapsible
          onOpenChange={(next) => {
            setOpen(next);
            if (next) {
              setOpened(true);
            }
          }}
          open={open}
        >
          <TraceCollapsibleTrigger asChild>
            <button
              ref={trigger}
              type="button"
              {...stylex.props(
                styles.line,
                working !== undefined && styles.lineWorking,
                focusRing
              )}
            >
              {working === undefined ? (
                <>
                  <span
                    key={said}
                    {...stylex.props(styles.said, worked && styles.saidComes)}
                  >
                    {said}
                  </span>
                  <span
                    aria-hidden="true"
                    {...stylex.props(styles.lineChevron)}
                  >
                    <Icon icon={ChevronDownIcon} />
                  </span>
                </>
              ) : (
                <WorkingWords says={working.says} words={working.words} />
              )}
            </button>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            {opened || open ? (
              <WorkLines sourceNames={sourceNames} work={work} />
            ) : null}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      </Trace>
    </section>
  );
};
