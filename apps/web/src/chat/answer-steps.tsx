import { Button } from "@grasp-os/ui/components/button";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@grasp-os/ui/components/code-block";
import { Markdown } from "@grasp-os/ui/components/markdown";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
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
import { focusRingText, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { formatList } from "../format.ts";
import type { StepStatus } from "./chat-states.ts";
import type { SourceName } from "./sources.tsx";
import { stepResultOf } from "./step-result.ts";
import type { StepResult } from "./step-result.ts";

// Everything an answer did, behind one small grey line over its words,
// as T3 Code's work log, Claude and ChatGPT show an answer's work: while
// it works, the line says what it does now, in the shimmer; once done, how
// long it worked ("Thought for 6s"), and it opens to every line of the
// work in the order it happened, each with a quiet mark of its kind: what
// the model thought (its words under its own title), each step it took
// (a search, a file, a connection, a code step, a tool) and what it asked
// the person. A step says how it stands beside it: Didn't work, Refused or
// Retried in quiet words, an hourglass while it waits for the person (the
// card under the answer says what waits, and the line over the work says
// it waits), struck through when the answer stopped before it finished. A
// step that didn't work is drawn as calmly as any other, a small dot its
// only colour: the answer either went on without it, or says itself what
// to do next. A step waiting for the person stays in view under the closed
// line too. A step opens to its detail, plain words first (where it read
// from, why it failed in its own words, then the error as it was given, in
// a quiet block that scrolls; the calls its code made, a line each as any
// step), its code and data behind Show more: what went in, what it logged,
// what it returned.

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
  /** What went in: a tool's arguments as JSON, or a code step's code. */
  input: string;
  /** What ran: a code step (its input is TypeScript), or a tool (its input JSON). */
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

const styles = stylex.create({
  // A step's input and result, under its line: the panel's own room
  // above them, none under (the step's own room ends the row).
  // As wide as its longest line, never wider than the column, as #2503's
  // steps are: long lines wrap there.
  detail: {
    display: "grid",
    rowGap: space["2"],
    width: "max-content",
    maxWidth: "100%",
    minWidth: 0,
    marginBlockEnd: `calc(-1 * ${space["2"]})`,
  },
  block: {
    display: "grid",
    rowGap: space["1"],
    minWidth: 0,
  },
  label: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  // In mono, on the soft ground, with its edge.
  code: {
    margin: 0,
    boxSizing: "border-box",
    maxWidth: "100%",
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderRadius: `min(${radius.base}, ${space["3"]})`,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    boxShadow: size.borderStrong,
    color: colors.bodyForeground,
    fontFamily: font.mono,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  failed: { color: colors.destructive },
  // The error as it was given, after its own words: as quiet as any step's
  // output, scrolling past six lines rather than folding behind a press.
  errorText: {
    maxHeight: `calc(6 * ${font.textXsLine} + 2 * ${space["2"]})`,
    overflowY: "auto",
  },
  // Why a step didn't work, in its own words: a sentence, not code.
  reason: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.bodyForeground,
    overflowWrap: "anywhere",
  },
  // A step that didn't work: one small dot, a muted red, the row's only colour.
  failedDot: {
    display: "inline-block",
    width: `calc(${space["1"]} + ${space["1"]} / 2)`,
    height: `calc(${space["1"]} + ${space["1"]} / 2)`,
    marginInlineEnd: space["1"],
    verticalAlign: "middle",
    borderRadius: radius.circle,
    backgroundColor: {
      default: `color-mix(in oklch, ${colors.destructive} 60%, ${colors.mutedForeground})`,
      [media.forcedColors]: "CanvasText",
    },
  },
  words: { display: "block" },
  // Six lines until Show more, inside the padding, so no part of a seventh shows.
  cut: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 6,
    overflow: "hidden",
  },
  // Show more's words on the labels' edge, its fill reaching past them.
  more: {
    justifySelf: "start",
    marginInlineStart: `calc(-1 * ${space["3"]})`,
  },
  stopped: { textDecorationLine: "line-through" },
  // A step's words, as an item of the steps' list: no box of their own.
  item: { display: "contents" },
  // Its line as the press that opens it: its words, then a small chevron.
  press: {
    position: "relative",
    display: "flex",
    alignItems: "baseline",
    flexWrap: "wrap",
    columnGap: space["2"],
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
  chevron: {
    [iconVars.size]: `calc(${size.iconSm} - ${space["1"]})`,
    display: "inline-flex",
    alignSelf: "center",
    color: colors.mutedForeground,
    // Trace's own: to the words' end while closed, down once open.
    transform: {
      default: "rotate(-0.25turn)",
      ":is([aria-expanded=true] > *)": "none",
      ":is(:dir(rtl) > *)": "rotate(0.25turn)",
      ":is([aria-expanded=true]:dir(rtl) > *)": "none",
    },
    transitionProperty: "transform",
    transitionDuration: duration.ui,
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

/** What a step took in or gave back: cut to six lines, with Show more when it runs longer. */
const StepOutput = ({
  label,
  text,
  failed = false,
}: {
  label: string;
  text: string;
  failed?: boolean;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const box = useRef<HTMLSpanElement | null>(null);
  // Measured as the text changes, and whenever its box changes size: as
  // the step opens (closed, it has none), and as the column narrows.
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || text === "") {
      return nothing;
    }
    const measure = (): void => {
      setLong(element.scrollHeight > element.clientHeight + 1);
    };
    const resized = new ResizeObserver(measure);
    resized.observe(element);
    return () => {
      resized.disconnect();
    };
  }, [text]);
  return (
    <div {...stylex.props(styles.block)}>
      <span {...stylex.props(styles.label)}>{label}</span>
      <pre {...stylex.props(styles.code, failed && styles.failed)}>
        <span ref={box} {...stylex.props(styles.words, !open && styles.cut)}>
          {text}
        </span>
      </pre>
      {long || open ? (
        <Button
          onClick={() => {
            setOpen(!open);
          }}
          size="sm"
          style={styles.more}
          variant="ghost"
        >
          {open ? t`Show less` : t`Show more`}
        </Button>
      ) : null}
    </div>
  );
};

/** A line's words, beside its mark: an item of the list, no box of its own. */
const Item = ({ children }: { children: ReactNode }) => (
  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an item inside Trace's line, a span, as Damsko's ChainOfThoughtStep has it
  <span role="listitem" {...stylex.props(styles.item)}>
    {children}
  </span>
);

/** What a code step logged, as its label says. */
const loggedLabel = msg({
  message: "Logged",
  context: "what a code step logged",
});

/** How many lines of a step's data show before Show more. */
const stepDataLines = 12;

/** What a step took in or gave back as data: Damsko's code block, coloured, folded when long. */
const StepData = ({
  label,
  language,
  text,
}: {
  label: string;
  language: "json" | "ts";
  text: string;
}) => (
  <div {...stylex.props(styles.block)}>
    <span {...stylex.props(styles.label)}>{label}</span>
    <CodeBlock aria-label={label} language={language} size="sm">
      <CodeBlockActions>
        <CodeBlockCopyButton value={text} />
      </CodeBlockActions>
      <CodeBlockContent maxLines={stepDataLines} wrap>
        {text}
      </CodeBlockContent>
    </CodeBlock>
  </div>
);

/** What a step returned: words as words, any other value as JSON. */
const ReturnedValue = ({ label, value }: { label: string; value: unknown }) =>
  typeof value === "string" ? (
    <StepOutput label={label} text={value} />
  ) : (
    <StepData
      label={label}
      language="json"
      text={JSON.stringify(value, null, 2)}
    />
  );

/** A line that only names what follows ("Script error:"), saying nothing itself. */
const labelLine = /^[^:]*:$/u;

/** What a failure's words open with that names how it was passed on, not what happened: "TypeError: ", "Remote sandbox failed: ". */
const thrownAs = /^(?:[\w ]*?(?:Error|failed): )+/u;

/** A failure as it was given, from its first line that says something: without the lines that only label it. */
const failureDetail = (text: string): string => {
  const lines = text.split("\n");
  const from = lines.findIndex(
    (line) => line.trim() !== "" && !labelLine.test(line.trim())
  );
  return from === -1 ? "" : lines.slice(from).join("\n").trimEnd();
};

/** A failure's own words: its first line that says something, without the names of what it was thrown and passed on as. */
const failureWords = (text: string): string =>
  (failureDetail(text).split("\n", 1)[0] ?? "").trim().replace(thrownAs, "");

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

/** What a step's detail holds as code or data, behind Show more: what went in, what it logged, what it returned as data. */
const StepRaw = ({
  step,
  result,
}: {
  step: AnswerStep;
  result: StepResult | undefined;
}) => {
  const { t } = useLingui();
  const [more, setMore] = useState(false);
  const gave = t({ message: "Result", context: "what a tool gave back" });
  const run = result?.kind === "run" ? result : undefined;
  const returned = run?.returned?.value;
  const parts = [
    step.input === "" ? null : (
      <StepData
        key="input"
        label={t({ message: "Input", context: "what a tool was given" })}
        language={step.from === "code" ? "ts" : "json"}
        text={step.input}
      />
    ),
    run === undefined || run.logs.length === 0 ? null : (
      <StepOutput
        key="logged"
        label={t(loggedLabel)}
        text={run.logs.join("\n")}
      />
    ),
    returned === undefined || typeof returned === "string" ? null : (
      <ReturnedValue key="returned" label={gave} value={returned} />
    ),
  ].filter((part) => part !== null);
  if (parts.length === 0) {
    return null;
  }
  return (
    <>
      <Button
        onClick={() => {
          setMore(!more);
        }}
        size="sm"
        style={styles.more}
        variant="ghost"
      >
        {more ? t`Show less` : t`Show more`}
      </Button>
      {more ? parts : null}
    </>
  );
};

/** Why a step didn't work: its own words as a sentence, then the error as it was given where it says more, never a bare label. */
const StepFailure = ({ error }: { error: string }) => {
  const { t } = useLingui();
  const reason = failureWords(error);
  const detail = failureDetail(error);
  return (
    <>
      {reason === "" ? null : (
        <span {...stylex.props(styles.reason)}>{reason}</span>
      )}
      {/* The error as given, where it says more than its own words. */}
      {detail === "" || detail.replace(thrownAs, "") === reason ? null : (
        <pre
          aria-label={t({
            message: "Error details",
            comment:
              "The technical text of why a step of an answer didn't work.",
          })}
          // Scrolls past six lines: reachable with the keyboard.
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a region that scrolls must take focus to scroll by keyboard
          tabIndex={0}
          {...stylex.props(styles.code, styles.errorText, focusRingText)}
        >
          {detail}
        </pre>
      )}
    </>
  );
};

/**
 * What a step took in and gave back, each part as itself (step-result.ts),
 * plain words first: where it read from, why it failed in its own words
 * and then the error as it was given (only where it says more, never a
 * bare label), what it returned in words, and that part was left out.
 * What is code or data is behind Show more (`StepRaw`): all of it there,
 * none of it in the way. Never the JSON core hands the model.
 */
const StepDetail = ({
  step,
  sourceNames,
  children,
}: {
  step: AnswerStep;
  sourceNames: ReadonlyMap<string, SourceName>;
  /** The calls its code made, a line each, after its own words. */
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const result =
    step.result === undefined
      ? undefined
      : stepResultOf(step.result, step.from);
  const run = result?.kind === "run" ? result : undefined;
  const error =
    run?.error ??
    (result?.kind === "text" && failedOnce(step.status)
      ? result.text
      : undefined);
  const returned = run?.returned?.value;
  return (
    <div {...stylex.props(styles.detail)}>
      <ReadFrom readFrom={run?.readFrom ?? []} sourceNames={sourceNames} />
      {error === undefined ? null : <StepFailure error={error} />}
      {/* What it gave back in words: a run's returned text, or a tool's. */}
      {typeof returned === "string" ? (
        <StepOutput
          label={t({ message: "Result", context: "what a tool gave back" })}
          text={returned}
        />
      ) : null}
      {result?.kind === "text" && error === undefined ? (
        <StepOutput
          label={t({ message: "Result", context: "what a tool gave back" })}
          text={result.text}
        />
      ) : null}
      {children}
      {result?.cut === true ? (
        <span {...stylex.props(styles.label)}>
          {t`Part of what came back was left out, to fit what the model reads.`}
        </span>
      ) : null}
      <StepRaw result={result} step={step} />
    </div>
  );
};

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
      {/* Quiet words, read out with the line; the dot is for the eye. */}
      {step.status === "failed" ? (
        <TraceDescription>
          <span aria-hidden="true" {...stylex.props(styles.failedDot)} />
          {t({
            message: "Didn't work",
            comment:
              "Beside a step of an answer that failed, quietly; the answer itself says what to do next.",
          })}
        </TraceDescription>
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

/** One step: its line, opening to its input and result where it has them. */
const StepLine = ({
  step,
  sourceNames,
}: {
  step: AnswerStep;
  sourceNames: ReadonlyMap<string, SourceName>;
}) => {
  const status = traceStatuses[step.status];
  const result = step.result ?? "";
  if (step.input === "" && result === "" && step.calls.length === 0) {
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
                <Icon icon={ChevronDownIcon} />
              </span>
            </button>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            <StepDetail sourceNames={sourceNames} step={step}>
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

/**
 * All of an answer's work behind one line: `line` once it is done; while
 * it goes on (`live`), the step at work, else `workingLabel`, in the
 * shimmer. Opened: every line of `work`, in the order it happened; closed,
 * the steps that wait for the person still show under it.
 */
export const AnswerSteps = ({
  work,
  line,
  live,
  workingLabel,
  sourceNames,
}: {
  work: readonly AnswerWork[];
  line: ReactNode;
  live: boolean;
  workingLabel: string;
  /** The connections' names, by ID, which name where a step read from. */
  sourceNames: ReadonlyMap<string, SourceName>;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  // Opened once: the lines are drawn from then on, so they close as they opened.
  const [opened, setOpened] = useState(false);
  const steps = work.flatMap((each) =>
    each.kind === "step" ? [each.step] : []
  );
  const current = steps.find(({ status }) => stepWorking(status));
  // A step whose calls wait for the person: the work waits on them, not on
  // Grasp, and its line says so; the card under the answer says what.
  const waits =
    current === undefined && steps.some(({ status }) => status === "waiting");
  const working = (live || current !== undefined) && !waits;
  const needed = work.filter(
    (each) => each.kind === "step" && each.step.status === "waiting"
  );
  return (
    <section aria-busy={working || undefined} aria-label={t`What Grasp did`}>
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
          <TraceCollapsibleTrigger>
            <TraceLine>
              <TraceTitle>
                {working ? (
                  <Shimmer>{current?.active ?? workingLabel}</Shimmer>
                ) : null}
                {waits ? t`Waiting for you` : null}
                {working || waits ? null : line}
              </TraceTitle>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent>
            {opened || open ? (
              <WorkLines sourceNames={sourceNames} work={work} />
            ) : null}
          </TraceCollapsibleContent>
        </TraceCollapsible>
        {open || needed.length === 0 ? null : (
          <WorkLines sourceNames={sourceNames} work={needed} />
        )}
      </Trace>
    </section>
  );
};
