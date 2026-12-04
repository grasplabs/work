import { AgentIndicator } from "@grasp-os/ui/components/agent-indicator";
import {
  ChainOfThought,
  ChainOfThoughtContent,
} from "@grasp-os/ui/components/chain-of-thought";
import { Markdown } from "@grasp-os/ui/components/markdown";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import {
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@grasp-os/ui/components/trace";
import type { TraceLineStatus } from "@grasp-os/ui/components/trace";
import {
  BrainIcon,
  CircleMinusIcon,
  Icon,
  MessageCircleIcon,
} from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import type { StepStatus } from "./chat-states.ts";

// All of an answer's work behind one line, as #2503's Agent activity
// draws it, on Damsko's Chain of thought and Trace: "Thought for 6
// seconds" once it is done; while it goes on, the step at work in the
// shimmer, beside the working mark. Opened, it holds what the model
// thought, each step it took and what it asked the person, each a line
// on the trail of dots in plain words: what a person reads, never the
// code, the tools' names or the JSON that went in and came back.

/** One step of an answer, as the line over it and its own line show it. */
export interface AnswerStep {
  id: string;
  /** What it did, in the past once finished; as it goes until then. */
  label: string;
  /** What it does while it works: the line over the steps says it. */
  active: string;
  status: StepStatus;
}

/** A step's status as Trace says it: a done, retried or stopped step has none of its own. */
const traceStatuses: Readonly<Record<StepStatus, TraceLineStatus | undefined>> =
  {
    writing: "running",
    running: "running",
    done: undefined,
    retried: undefined,
    failed: "error",
    stopped: undefined,
  };

/** Whether a step is at work: its input still written, or running. */
export const stepWorking = (status: StepStatus): boolean =>
  status === "writing" || status === "running";

const styles = stylex.create({
  stopped: { textDecorationLine: "line-through" },
  // A line's words, as an item of the list: no box of their own.
  item: { display: "contents" },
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

/** One part of what the model thought: its title, its words quieter under it. */
const ThoughtLine = ({ thought }: { thought: Thought }) => {
  const body = thought.body.trim();
  return (
    <TraceLine>
      <TraceIcon />
      <Item>
        {thought.title === undefined ? null : (
          <TraceTitle>{thought.title}</TraceTitle>
        )}
        {body === "" ? null : (
          <span {...stylex.props(styles.thought)}>
            <Markdown size="sm">{body}</Markdown>
          </span>
        )}
      </Item>
    </TraceLine>
  );
};

/** A step's mark: the working mark while it works, struck when it was stopped; else Trace's own. */
const StepMark = ({ status }: { status: StepStatus }) => {
  if (stepWorking(status)) {
    return (
      <TraceIcon>
        <AgentIndicator />
      </TraceIcon>
    );
  }
  if (status === "stopped") {
    return (
      <TraceIcon>
        <Icon icon={CircleMinusIcon} />
      </TraceIcon>
    );
  }
  return <TraceIcon />;
};

/** One step: what it did, Retried after one a later step recovered from, struck when stopped. */
const StepLine = ({ step }: { step: AnswerStep }) => {
  const { t } = useLingui();
  const words = stepWorking(step.status) ? step.active : step.label;
  return (
    <TraceLine status={traceStatuses[step.status]}>
      <StepMark status={step.status} />
      <Item>
        <TraceTitle>
          {step.status === "stopped" ? (
            <span {...stylex.props(styles.stopped)}>{words}</span>
          ) : (
            words
          )}
        </TraceTitle>
        {step.status === "retried" ? (
          <TraceDescription>{t`Retried`}</TraceDescription>
        ) : null}
        {step.status === "stopped" ? (
          <span {...stylex.props(visuallyHidden)}>{`, ${t`Stopped`}`}</span>
        ) : null}
      </Item>
    </TraceLine>
  );
};

/** What the answer asked the person, with the mark of a question. */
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

/**
 * All of an answer's work behind one line: `line` once it is done; while
 * it goes on (`live`), the step at work, else `workingLabel`, in the
 * shimmer. Opened: `thoughts`, then `steps`, then `asked`. A run that
 * ends while nobody opened or closed it settles back into its line.
 */
export const AnswerSteps = ({
  steps,
  thoughts,
  asked,
  line,
  live,
  workingLabel,
}: {
  steps: readonly AnswerStep[];
  /** What the model thought, in Markdown, as far as it came. */
  thoughts: string | undefined;
  /** What it asked the person, a line each. */
  asked: readonly string[];
  line: ReactNode;
  live: boolean;
  workingLabel: string;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState(false);
  // Opened once: the lines are drawn from then on, so they close as they opened.
  const [opened, setOpened] = useState(false);
  const [wasLive, setWasLive] = useState(live);
  if (wasLive !== live) {
    setWasLive(live);
    if (!live && !chosen) {
      setOpen(false);
    }
  }
  const current = steps.find(({ status }) => stepWorking(status));
  const working = live || current !== undefined;
  return (
    <ChainOfThought
      aria-label={t`What Grasp did`}
      onOpenChange={(next) => {
        setChosen(true);
        setOpen(next);
        if (next) {
          setOpened(true);
        }
      }}
      open={open}
    >
      {/* Trace's own trigger line, not ChainOfThoughtHeader: that one holds
        only words, and the working mark put among them touched them and
        sat on their baseline. As the line's TraceIcon it stands where a
        step's mark stands, its words where a step's words start. */}
      <TraceCollapsibleTrigger>
        <TraceLine>
          {/* One mark in view: on the line while it is closed, on the working step once open. */}
          {working && !open ? (
            <TraceIcon>
              <AgentIndicator />
            </TraceIcon>
          ) : null}
          {/* Done, the brain's mark, as Damsko's Reasoning draws "Thought for…". */}
          {working ? null : (
            <TraceIcon>
              <Icon icon={BrainIcon} />
            </TraceIcon>
          )}
          <TraceTitle>
            {working ? (
              <Shimmer>{current?.active ?? workingLabel}</Shimmer>
            ) : (
              line
            )}
          </TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <ChainOfThoughtContent>
        {opened || open ? (
          <>
            {thoughtsOf(thoughts ?? "").map((thought, index) => (
              // A part keeps its place by its order as more thoughts arrive: parts never move.
              <ThoughtLine key={index} thought={thought} />
            ))}
            {steps.map((step) => (
              <StepLine key={step.id} step={step} />
            ))}
            {asked.map((words, index) => (
              <AskedLine key={index} words={words} />
            ))}
          </>
        ) : null}
      </ChainOfThoughtContent>
    </ChainOfThought>
  );
};
