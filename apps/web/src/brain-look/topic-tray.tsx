import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArrowRightIcon,
  DownloadIcon,
  EllipsisIcon,
  HistoryIcon,
  Icon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { CollapsibleSection } from "../home/collapsible-section.tsx";
import { useToday } from "../use-minute.ts";
import { FactRow } from "./facts.tsx";
import { goals, workers } from "./fixtures.ts";
import type { Conflict, Gap, Topic } from "./fixtures.ts";
import type { Leave } from "./leave.ts";
import { layout, surface } from "./look-styles.ts";
import { MarkOf, Section, TopicMark, TrayHead } from "./parts.tsx";
import {
  conflictsOf,
  countSays,
  daySays,
  factsOf,
  gapsOf,
  standingSays,
} from "./reading.ts";

// One topic in the tray, to read: what Grasp knows, what it doesn't yet,
// and where its sources disagree. Nothing is answered or corrected here:
// each question says where it waits, which is Home.

const styles = stylex.create({
  line: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
    paddingBlock: space["3"],
  },
  /** On a phone an action goes under its words. */
  wraps: { flexWrap: { default: "nowrap", [media.maxSm]: "wrap" } },
  words: {
    flexGrow: 1,
    flexBasis: { default: 0, [media.maxSm]: "100%" },
    minWidth: 0,
  },
  unknown: {
    width: "8px",
    height: "8px",
    flexShrink: 0,
    borderRadius: radius.circle,
    marginInline: space["2"],
    borderWidth: "1.5px",
    borderStyle: "dashed",
    borderColor: colors.warning,
  },
  conflict: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    paddingBlock: space["3"],
  },
  conflictHead: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: space["3"],
    rowGap: space["2"],
  },
  sides: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 13rem), 1fr))",
    gap: space["2"],
  },
  side: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    minWidth: 0,
    padding: space["3"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.base,
    cornerShape: radius.shape,
  },
  workflow: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
  },
  history: { paddingBlock: space["2"] },
  historyRow: {
    display: "flex",
    alignItems: "baseline",
    gap: space["3"],
    paddingBlock: space["1"],
  },
  historyDay: { flexShrink: 0, width: "5rem" },
});

/** Words above each other: what it is, and a quieter line under it. */
const TwoLines = ({ first, second }: { first: string; second: string }) => (
  <div {...stylex.props(styles.words)}>
    <Text color="default" size="sm">
      {first}
    </Text>
    <Text color="muted" size="xs">
      {second}
    </Text>
  </div>
);

/** What the company is after, each with the workflow that works on it. */
const Goals = ({ leave }: { leave: Leave }) => (
  <Section name="Company goals">
    <ul {...stylex.props(layout.list)}>
      {goals.map((goal) => {
        const workflow = workers.find(({ id }) => id === goal.workflow);
        return (
          <li
            key={goal.id}
            {...stylex.props(
              styles.line,
              styles.wraps,
              layout.edge,
              surface.ruled
            )}
          >
            <TwoLines first={goal.text} second={goal.by} />
            {workflow === undefined ? null : (
              <Button
                onClick={() => {
                  leave.workflows();
                }}
                size="xs"
                variant="ghost"
              >
                <Icon icon={WorkflowIcon} />
                {workflow.name}
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  </Section>
);

const whoSays = ({ who, asked }: Gap): string => {
  if (who === "you") {
    return "You can answer this";
  }
  return asked ? `Waits for ${who}'s answer` : `${who} can answer this`;
};

/** A question no one has answered yet: who can, and that it is asked on Home. */
const GapRow = ({ gap, leave }: { gap: Gap; leave: Leave }) => (
  <li {...stylex.props(styles.line, styles.wraps, layout.edge, surface.ruled)}>
    <span aria-hidden="true" {...stylex.props(styles.unknown)} />
    <TwoLines first={gap.question} second={whoSays(gap)} />
    <Button
      onClick={() => {
        leave.home();
      }}
      size="xs"
      variant={gap.asked ? "ghost" : "outline"}
    >
      {gap.asked ? "Asked on Home" : `Ask ${gap.who} on Home`}
    </Button>
  </li>
);

/** Two sources that don't say the same, beside each other, and where that is settled. */
const ConflictRow = ({
  conflict,
  leave,
}: {
  conflict: Conflict;
  leave: Leave;
}) => {
  const today = useToday();
  return (
    <li {...stylex.props(styles.conflict, layout.edge, surface.ruled)}>
      <div {...stylex.props(styles.conflictHead)}>
        <Text color="default" size="sm">
          {conflict.about}
        </Text>
        <Button
          onClick={() => {
            leave.home();
          }}
          size="xs"
          variant="outline"
        >
          Resolve on Home
          <Icon icon={ArrowRightIcon} />
        </Button>
      </div>
      <div {...stylex.props(styles.sides)}>
        {conflict.sides.map((side) => (
          <div key={side.source} {...stylex.props(styles.side)}>
            <MarkOf size="xs" source={side.source} />
            <div {...stylex.props(layout.grow)}>
              <Text color="default" size="sm">
                {side.text}
              </Text>
              <Text color="muted" size="xs">
                {`${side.said}, ${daySays(side.daysAgo, today).toLowerCase()}`}
              </Text>
            </div>
          </div>
        ))}
      </div>
    </li>
  );
};

/** A topic as a text to keep: what is known, what isn't, and where its sources disagree. */
const exportOf = (topic: Topic, today: Date): string =>
  [
    `# ${topic.name}`,
    "",
    "## What Grasp knows",
    "",
    ...factsOf(topic.id).map(
      (fact) =>
        `- ${fact.text} (${standingSays(fact.standing)}, ${daySays(fact.daysAgo, today)}${fact.onlyYou === true ? ", only you" : ""})`
    ),
    "",
    "## Still unknown",
    "",
    ...gapsOf(topic.id).map(({ question }) => `- ${question}`),
    "",
    "## To check",
    "",
    ...conflictsOf(topic.id).map(
      ({ about, sides: [one, other] }) =>
        `- ${about}: ${one.text} Or: ${other.text}`
    ),
    "",
  ].join("\n");

const save = (text: string, name: string): void => {
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/markdown;charset=utf-8" })
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
};

/** How the topic came to be, the newest first: what was learned, and what was asked. */
const History = ({ topic }: { topic: Topic }) => {
  const today = useToday();
  const events = [
    ...factsOf(topic.id).map(({ id, daysAgo, text }) => ({
      id,
      daysAgo,
      what: `Learned: ${text}`,
    })),
    ...gapsOf(topic.id).map(({ id, daysAgo, question }) => ({
      id,
      daysAgo,
      what: `Asked: ${question}`,
    })),
  ].toSorted((a, b) => a.daysAgo - b.daysAgo);
  return (
    <Section name="History">
      <ul {...stylex.props(layout.list, styles.history, layout.edge)}>
        {events.map(({ id, daysAgo, what }) => (
          <li key={id} {...stylex.props(styles.historyRow)}>
            <span {...stylex.props(styles.historyDay)}>
              <Text as="span" color="muted" size="xs">
                {daySays(daysAgo, today)}
              </Text>
            </span>
            <Text as="span" color="muted" size="sm">
              {what}
            </Text>
          </li>
        ))}
      </ul>
    </Section>
  );
};

/** One topic, to read. Given `end`, the tray's head ends in it (a way out, where it lies beside something else). */
export const TopicTray = ({
  topic,
  fact,
  leave,
  onFact,
  onSource,
  end,
  foot,
}: {
  topic: Topic;
  /** The fact opened in place. */
  fact: string | undefined;
  leave: Leave;
  onFact: (fact: string | undefined) => void;
  onSource: (source: string) => void;
  end?: ReactNode;
  /** What stands first in its foot. */
  foot?: ReactNode;
}) => {
  const today = useToday();
  const [history, setHistory] = useState(false);
  const known = factsOf(topic.id);
  const unknown = gapsOf(topic.id);
  const contested = conflictsOf(topic.id);
  return (
    <article aria-label={topic.name} {...stylex.props(surface.tray)}>
      <TrayHead
        about={topic.kind}
        end={end}
        mark={<TopicMark topic={topic} />}
        name={topic.name}
        readers={topic.readers}
      />
      {topic.id === "company" ? <Goals leave={leave} /> : null}
      <Section end={countSays(known.length, "fact")} name="What Grasp knows">
        <ul {...stylex.props(layout.list)}>
          {known.map((each) => (
            <FactRow
              fact={each}
              key={each.id}
              onAsk={(question) => {
                leave.ask(question);
              }}
              onSource={onSource}
              onToggle={() => {
                onFact(each.id === fact ? undefined : each.id);
              }}
              open={each.id === fact}
            />
          ))}
        </ul>
      </Section>
      {unknown.length === 0 ? null : (
        <Section name="Still unknown">
          <ul {...stylex.props(layout.list)}>
            {unknown.map((gap) => (
              <GapRow gap={gap} key={gap.id} leave={leave} />
            ))}
          </ul>
        </Section>
      )}
      {contested.length === 0 ? null : (
        <Section name="To check">
          <ul {...stylex.props(layout.list)}>
            {contested.map((conflict) => (
              <ConflictRow
                conflict={conflict}
                key={conflict.id}
                leave={leave}
              />
            ))}
          </ul>
        </Section>
      )}
      <CollapsibleSection open={history}>
        <History topic={topic} />
      </CollapsibleSection>
      <div {...stylex.props(layout.foot)}>
        {foot}
        <Button
          onClick={() => {
            leave.ask(
              topic.id === "you"
                ? "What do you know about me?"
                : `What should I know about ${topic.name}?`
            );
          }}
          size="sm"
          variant={foot === undefined ? "outline" : "ghost"}
        >
          Ask about this
        </Button>
        <span {...stylex.props(layout.atEnd)}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button aria-label="More actions" size="icon-sm" variant="ghost">
                <Icon icon={EllipsisIcon} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                icon={HistoryIcon}
                onSelect={() => {
                  setHistory(!history);
                }}
              >
                {history ? "Hide history" : "History"}
              </DropdownMenuItem>
              <DropdownMenuItem
                icon={DownloadIcon}
                onSelect={() => {
                  save(exportOf(topic, today), `${topic.id}.md`);
                }}
              >
                Export
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </div>
    </article>
  );
};
