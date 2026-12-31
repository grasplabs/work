import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Markdown } from "@grasp-os/ui/components/markdown";
import { useMessageComing } from "@grasp-os/ui/components/message";
import { useMessageScrollerScrollable } from "@grasp-os/ui/components/message-scroller";
import {
  CableIcon,
  BrainIcon,
  ChevronDownIcon,
  FileIcon,
  FilePenIcon,
  Icon,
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
import { announce } from "@grasp-os/ui/lib/utils";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { createContext, use, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

import { formatList } from "../../format.ts";
import { StephenMark } from "../../souls/stephen-mark.tsx";
import { chatLink } from "../chat-link.ts";
import type { StepStatus } from "../chat-states.ts";
import { ConnectionMark } from "../connection-mark.tsx";
import type { AnswerStep, AnswerWork, StepKind } from "./answer-parts.ts";
import { useSourceList } from "./sources.tsx";
import type { SourceName } from "./sources.tsx";
import { stepResultOf } from "./step-result.ts";
import type { StepResult } from "./step-result.ts";
import { thoughtsOf } from "./thoughts.ts";
import { WorkingWords } from "./working-words.tsx";
import type { WorkingNow } from "./working-words.tsx";

// The answer opens to a single timeline of thoughts, steps and questions.
// A step can reveal a plain reason for failure, its sources and the calls
// it made. Code, arguments, logs and raw errors stay in the transcript.

/** Each kind of step's mark. */
const kindIcons: Readonly<Record<StepKind, IconData>> = {
  search: SearchIcon,
  read: FileIcon,
  write: FilePenIcon,
  remember: StickyNoteIcon,
  connect: CableIcon,
  code: WrenchIcon,
  tool: WrenchIcon,
};

/** Whether a step is at work: its input still written, or running. */
const stepWorking = (status: StepStatus): boolean =>
  status === "writing" || status === "running";

/** Whether a step failed, at its end or before a later step recovered: its result is why. */
const failedOnce = (status: StepStatus): boolean =>
  status === "failed" || status === "retried";

const styles = stylex.create({
  // The lines of an answer's work, one under another, as small as the line over them.
  lines: {
    display: "grid",
    rowGap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
    color: colors.mutedForeground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  // The room above them and, before the answer's words, under them.
  opened: {
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
    paddingInlineStart: space["3"],
    paddingBlock: space["1"],
  },
  note: {
    minWidth: 0,
    color: colors.foreground,
    fontSize: size.messageText,
    lineHeight: size.messageTextLine,
  },
  timeline: { gridTemplateColumns: "minmax(0, 1fr)", rowGap: space["3"] },
  row: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    columnGap: space["2"],
    alignItems: "start",
    overflowWrap: "anywhere",
  },
  // Its mark, level with the first line of its words.
  mark: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: "inline-flex",
    alignItems: "center",
    height: font.textXsLine,
    color: colors.subtleForeground,
  },
  atWork: { color: colors.foreground },
  // Stephen stands a little past an icon's room, so the words keep their line.
  waitingMark: {
    display: "inline-flex",
    width: size.iconSm,
    justifyContent: "center",
  },
  // What a line opens to, under it: its own room above.
  detail: {
    display: "grid",
    rowGap: space["2"],
    minWidth: 0,
    paddingBlockStart: space["2"],
  },
  label: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  failed: { color: colors.destructive },
  chat: {
    justifySelf: "start",
    color: "inherit",
    textDecorationLine: "underline",
    textUnderlineOffset: "0.2em",
  },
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
      [media.pointerCoarse]: `calc((${font.textXsLine} - ${size.tapTarget}) / 2)`,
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
    transform: {
      default: null,
      ":is([aria-expanded=true] > * > *)": "rotate(0.5turn)",
    },
    transitionProperty: "transform",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: duration.ease,
  },
  summary: {
    display: "inline-flex",
    alignItems: "center",
    maxWidth: "100%",
    minHeight: size.controlDefault,
    color: colors.mutedForeground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  line: {
    position: "relative",
    boxSizing: "border-box",
    gap: space["1"],
    width: "fit-content",
    maxWidth: "100%",
    margin: 0,
    paddingInline: 0,
    paddingBlock: `calc(${space["1"]} + ${space["1"]} / 2)`,
    borderWidth: 0,
    borderRadius: `calc(${size.controlDefault} / 2)`,
    backgroundColor: "transparent",
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
    },
    textAlign: "start",
    cursor: "pointer",
    transitionProperty: "color",
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // What Grasp does now: cut at the line's end, never wider than it.
  working: { minWidth: 0, maxWidth: "100%" },
  // What it says once it is done, in the working words' place.
  said: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
  },
  lineChevron: {
    [iconVars.size]: `calc(${size.iconSm} - ${space["1"]} / 2)`,
    display: "inline-flex",
    flexShrink: 0,
    transform: {
      default: null,
      ":is([aria-expanded=true] > * > *)": "rotate(0.5turn)",
    },
    transitionProperty: "transform",
    transitionDuration: {
      default: duration.ui,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  // What the model thought, part after part, no larger than the steps.
  thoughts: {
    "--damsko-message-text": font.textXs,
    "--damsko-message-text-line": font.textXsLine,
    display: "grid",
    rowGap: space["3"],
    minWidth: 0,
  },
  thought: { display: "grid", rowGap: space["1"], minWidth: 0 },
  // A thought's title: a little darker than its words.
  thoughtTitle: {
    margin: 0,
    color: colors.bodyForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
  },
});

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
  const sources = useSourceList(readFrom, sourceNames);
  if (readFrom.length === 0) {
    return null;
  }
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
  <>
    {reason === undefined ? null : (
      <span {...stylex.props(styles.reason)}>{reason}</span>
    )}
    <ReadFrom readFrom={readFrom} sourceNames={sourceNames} />
    {children}
  </>
);

const KeepWorkOpen = createContext<((open: boolean) => void) | undefined>(
  undefined
);

/** One line of an answer's work: its mark, its words, and, where it has more to say, what it opens to. */
const Line = ({
  icon,
  mark,
  atWork,
  words,
  children,
}: {
  icon: IconData;
  mark?: ReactNode;
  atWork?: boolean;
  words: ReactNode;
  /** What it opens to; a line without it doesn't open. */
  children?: ReactNode;
}) => {
  const keepOpen = use(KeepWorkOpen);
  const [opened, setOpened] = useState(false);
  return (
    <li {...stylex.props(styles.row)}>
      <span
        aria-hidden="true"
        {...stylex.props(styles.mark, atWork === true && styles.atWork)}
      >
        {mark ?? <Icon icon={icon} />}
      </span>
      {children === undefined ? (
        <span data-slot="work-line">{words}</span>
      ) : (
        <Collapsible
          onOpenChange={(next) => {
            if (next) {
              setOpened(true);
              keepOpen?.(true);
            }
          }}
        >
          <CollapsibleTrigger asChild>
            <button
              data-slot="work-line"
              type="button"
              {...stylex.props(styles.press, focusRingText)}
            >
              <span aria-hidden="true" {...stylex.props(styles.target)} />
              {words}
              <span aria-hidden="true" {...stylex.props(styles.chevron)}>
                <span {...stylex.props(styles.chevronMark)}>
                  <Icon icon={ChevronDownIcon} />
                </span>
              </span>
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent asChild>
            <div>
              <div {...stylex.props(styles.detail)}>
                {opened ? children : null}
              </div>
            </div>
          </CollapsibleContent>
        </Collapsible>
      )}
    </li>
  );
};

/** How a step stands, after its words: set off by a middle dot, read out after a comma. */
export const Aside = ({ children }: { children: ReactNode }) => (
  <>
    <span {...stylex.props(visuallyHidden)}>, </span>
    <span {...stylex.props(styles.failedNote)}>{children}</span>
  </>
);

/** A step's words: what it did, then how it stands where that needs saying, struck when stopped. */
const StepWords = ({ step }: { step: AnswerStep }) => {
  const { t } = useLingui();
  const words = stepWorking(step.status) ? step.active : step.label;
  const count = step.count ?? step.calls.length;
  return (
    <>
      <span
        data-slot="work-words"
        {...stylex.props(
          stepWorking(step.status) && styles.atWork,
          step.status === "stopped" && styles.stopped
        )}
      >
        {stepWorking(step.status) ? (
          <span data-slot="working">
            <WorkingWords says words={words} />
          </span>
        ) : (
          words
        )}
      </span>
      {count > 1 || (step.count !== undefined && step.calls.length > 0) ? (
        <span aria-live="off">
          <Aside>
            {t`${plural(count, { one: "# call", other: "# calls" })}`}
          </Aside>
        </span>
      ) : null}
      {/* Quiet words after the title, read out with it as ", Didn't work". */}
      {step.status === "failed" ? (
        <Aside>
          {t({
            message: "Didn't work",
            comment:
              "Beside a step of an answer that failed, quietly; the answer itself says what to do next.",
          })}
        </Aside>
      ) : null}
      {step.status === "refused" ? (
        <Aside>
          <span {...stylex.props(styles.failed)}>{t`Refused`}</span>
        </Aside>
      ) : null}
      {/* The card under the answer says what waits, and is where to act:
        Stephen says it here, the words only to a screen reader. */}
      {step.status === "waiting" ? (
        <span
          {...stylex.props(visuallyHidden)}
        >{`, ${t`Waiting for you`}`}</span>
      ) : null}
      {step.status === "retried" ? <Aside>{t`Retried`}</Aside> : null}
      {step.status === "stopped" ? (
        <span {...stylex.props(visuallyHidden)}>{`, ${t`Stopped`}`}</span>
      ) : null}
    </>
  );
};

/** What a person reads of a step's result: where it read from, and how it ended when it didn't complete. */
const resultOf = (step: AnswerStep): StepResult | undefined =>
  step.result === undefined ? undefined : stepResultOf(step.result, step.from);

/** What stands before a step instead of its kind's icon: Stephen while it waits, else the mark of what it asked. */
const markOf = (
  step: AnswerStep,
  sourceNames: ReadonlyMap<string, SourceName>
) => {
  if (step.status === "waiting") {
    return (
      <span {...stylex.props(styles.waitingMark)}>
        <StephenMark state="waiting" />
      </span>
    );
  }
  return step.connection === undefined ? undefined : (
    <ConnectionMark source={sourceNames.get(step.connection)} />
  );
};

/** One step: its line, opening to what a person reads of it where there is any. */
const StepLine = ({
  step,
  sourceNames,
}: {
  step: AnswerStep;
  sourceNames: ReadonlyMap<string, SourceName>;
}) => {
  const { t } = useLingui();
  const result = resultOf(step);
  const run = result?.kind === "run" ? result : undefined;
  const readFrom = run?.readFrom ?? [];
  const words = failureWords(step, run?.ended);
  const reason = typeof words === "object" ? t(words) : words;
  const more =
    reason !== undefined ||
    readFrom.length > 0 ||
    step.calls.length > 0 ||
    step.asked !== undefined;
  return (
    <Line
      icon={kindIcons[step.kind]}
      mark={markOf(step, sourceNames)}
      atWork={stepWorking(step.status)}
      words={<StepWords step={step} />}
    >
      {more ? (
        <StepDetail
          readFrom={readFrom}
          reason={reason}
          sourceNames={sourceNames}
        >
          {step.asked === undefined ? null : (
            <Link
              {...chatLink(step.asked.chat)}
              {...stylex.props(styles.chat, focusRingText)}
            >
              {t`Open ${{ soul: step.asked.soul }}'s chat`}
            </Link>
          )}
          {step.calls.length === 0 ? null : (
            <ul {...stylex.props(styles.lines)}>
              {step.calls.map((call) => (
                <StepLine key={call.id} sourceNames={sourceNames} step={call} />
              ))}
            </ul>
          )}
        </StepDetail>
      ) : undefined}
    </Line>
  );
};

/** Only the last part of a streaming thought can have unfinished Markdown. */
const ThoughtLine = ({
  text,
  streaming,
}: Extract<AnswerWork, { kind: "thought" }>) => (
  <div data-slot="thoughts" {...stylex.props(styles.thoughts)}>
    {thoughtsOf(text).map(({ title, body }, part, parts) => (
      <div key={part} {...stylex.props(styles.thought)}>
        {title === undefined ? null : (
          <p {...stylex.props(styles.thoughtTitle)}>{title}</p>
        )}
        {body.trim() === "" ? null : (
          <Markdown
            size="xs"
            streaming={streaming && part === parts.length - 1}
          >
            {body.trim()}
          </Markdown>
        )}
      </div>
    ))}
  </div>
);

/** Raw provider reasoning is opt-in, even while the work itself is visible. */
const WorkLines = ({
  work,
  sourceNames,
  live,
}: {
  work: readonly AnswerWork[];
  sourceNames: ReadonlyMap<string, SourceName>;
  live: boolean;
}) => {
  const { t } = useLingui();
  // The transcript is a quiet log. Announce new groups once by stable
  // ID, even when several calls arrive in one update.
  const announced = useRef(new Set<string>());
  useEffect(() => {
    if (!live) {
      return;
    }
    const labels = new Set<string>();
    for (const each of work) {
      if (
        each.kind === "step" &&
        each.step.count !== undefined &&
        !announced.current.has(each.step.id)
      ) {
        announced.current.add(each.step.id);
        labels.add(each.step.label);
      }
    }
    if (labels.size > 0) {
      announce(formatList([...labels]));
    }
  }, [work, live]);
  const thoughts = work.filter((each) => each.kind === "thought");
  const hasOther = work.some((each) => each.kind !== "thought");
  return (
    <ul
      {...stylex.props(styles.lines, styles.timeline, !live && styles.opened)}
    >
      {work.map((each, at) => {
        if (each.kind === "step") {
          return (
            <StepLine
              key={each.step.id}
              sourceNames={sourceNames}
              step={each.step}
            />
          );
        }
        if (each.kind === "note") {
          return (
            <li key={`note:${at}`} {...stylex.props(styles.note)}>
              <Markdown size="message">{each.text}</Markdown>
            </li>
          );
        }
        return each.kind === "asked" ? (
          <Line
            key={`asked:${at}`}
            icon={MessageCircleIcon}
            words={each.words}
          />
        ) : null;
      })}
      {thoughts.length > 0 && hasOther ? (
        <Line icon={BrainIcon} words={t`Reasoning`}>
          {thoughts.map((each, at) => (
            <ThoughtLine key={at} {...each} />
          ))}
        </Line>
      ) : null}
      {thoughts.length > 0 && !hasOther
        ? thoughts.map((each, at) => (
            <li key={`thought:${at}`}>
              <ThoughtLine {...each} />
            </li>
          ))
        : null}
    </ul>
  );
};

/** The step an answer is at: it works on it now. */
export const stepAtWork = (
  work: readonly AnswerWork[]
): AnswerStep | undefined => {
  for (const each of work) {
    if (each.kind === "step" && stepWorking(each.step.status)) {
      return each.step;
    }
  }
  return undefined;
};

/** Whether a step's calls wait for the person, and none is at work: the work waits on them, not on Grasp. */
export const workWaits = (work: readonly AnswerWork[]): boolean =>
  stepAtWork(work) === undefined &&
  work.some((each) => each.kind === "step" && each.step.status === "waiting");

/** Whether an answer's work is told only later: it is under way with a line of its own, and waits for nobody. */
const useSaysLater = (
  ownLine: boolean | undefined,
  work: readonly AnswerWork[],
  live: boolean
): boolean => {
  const coming = useMessageComing();
  return ownLine === true && (live || coming) && !workWaits(work);
};

/**
 * Whether a line the reader opened still keeps the summary in view: once
 * closed, it waits with the rest while a Soul's own line speaks; one left open
 * stays so it never goes from under them.
 */
const keepsOpened = (open: boolean, opened: boolean, later: boolean): boolean =>
  open || (opened && !later);

const LiveNotes = ({
  notes,
}: {
  notes: readonly Extract<AnswerWork, { kind: "note" }>[];
}) =>
  notes.length === 0 ? null : (
    <ul {...stylex.props(styles.lines, styles.timeline)}>
      {notes.map((each, at) => (
        <li key={`note:${at}`} {...stylex.props(styles.note)}>
          <Markdown size="message">{each.text}</Markdown>
        </li>
      ))}
    </ul>
  );

const StepsTrigger = ({
  controls,
  open,
  live,
  working,
  said,
  onToggle,
}: {
  controls: string;
  open: boolean;
  live: boolean;
  working: WorkingNow | undefined;
  said: string;
  onToggle: () => void;
}) => (
  <button
    type="button"
    aria-expanded={open}
    aria-controls={controls}
    onClick={onToggle}
    {...stylex.props(styles.summary, styles.line, focusRing)}
  >
    {live && working !== undefined ? (
      <span data-slot="working" {...stylex.props(styles.working)}>
        <WorkingWords {...working} />
      </span>
    ) : (
      <span {...stylex.props(styles.said)}>
        {said}
        <span aria-hidden="true" {...stylex.props(styles.lineChevron)}>
          <Icon icon={ChevronDownIcon} />
        </span>
      </span>
    )}
  </button>
);

/** What is at work, for a screen reader, where the line that shows it stands elsewhere. */
const SaidOnly = ({ words }: { words: string }) => (
  <span {...stylex.props(visuallyHidden)}>{words}</span>
);

const EmptySteps = ({
  line,
  working,
}: {
  line: string;
  working: WorkingNow | undefined;
}) =>
  working === undefined ? (
    <span {...stylex.props(styles.summary)}>{line}</span>
  ) : (
    <span data-slot="working" {...stylex.props(styles.summary)}>
      <WorkingWords {...working} />
    </span>
  );

/**
 * All of an answer's work behind one collapsible line (`Worked for … ⌄` once
 * done, or the quiet active `<WorkingWords>` line while live). Only the
 * assistant's real progress sentences (`note`) show outside the disclosure
 * while live; raw steps and provider reasoning stay collapsed unless opened.
 */
export const AnswerSteps = ({
  work,
  line,
  working,
  showSummary: summed,
  live,
  elsewhere,
  ownLine,
  sourceNames,
}: {
  work: readonly AnswerWork[];
  line: string;
  /** What Grasp does now, while it works. */
  working: WorkingNow | undefined;
  showSummary: boolean;
  live: boolean;
  /** What is at work, where a line of its own shows it (soul-line.tsx). */
  elsewhere?: string | undefined;
  /** A line of its own says what is at work: what it did waits until the last word is out, or both would say it. */
  ownLine?: boolean;
  sourceNames: ReadonlyMap<string, SourceName>;
}) => {
  const { t } = useLingui();
  const id = useId();
  const [open, setOpen] = useState(false);
  // A line its reader opened stays, however brief the thought: it never
  // goes from under them.
  const [opened, setOpened] = useState(false);
  const [wasLive, setWasLive] = useState(live);
  const { end } = useMessageScrollerScrollable();
  const later = useSaysLater(ownLine, work, live);
  const showSummary = summed && !later;
  const liveNotes = live ? work.filter((each) => each.kind === "note") : [];
  if (wasLive !== live) {
    setWasLive(live);
    if (wasLive && showSummary && end && liveNotes.length > 0 && !open) {
      setOpen(true);
    }
  }
  if (
    !showSummary &&
    !keepsOpened(open, opened, later) &&
    working === undefined
  ) {
    return null;
  }
  if (elsewhere !== undefined && !open) {
    return (
      <>
        <LiveNotes notes={liveNotes} />
        <SaidOnly words={elsewhere} />
      </>
    );
  }
  if (work.length === 0) {
    return <EmptySteps line={line} working={working} />;
  }
  const said = workWaits(work) ? t`Waiting for you` : line;
  return (
    <section
      aria-busy={working !== undefined || undefined}
      aria-label={t`What Grasp did`}
    >
      {open ? null : <LiveNotes notes={liveNotes} />}
      <StepsTrigger
        controls={id}
        live={live}
        onToggle={() => {
          setOpen(!open);
          setOpened(true);
        }}
        open={open}
        said={said}
        working={working}
      />
      <div id={id}>
        <KeepWorkOpen value={live ? setOpen : undefined}>
          {open ? (
            <WorkLines work={work} sourceNames={sourceNames} live={live} />
          ) : null}
        </KeepWorkOpen>
      </div>
    </section>
  );
};
