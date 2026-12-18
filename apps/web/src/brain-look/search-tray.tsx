import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowRightIcon, ChevronRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { layout, surface } from "./look-styles.ts";
import { MarkOf, OnlyYou, Section, SourceMark, TopicMark } from "./parts.tsx";
import { isQuestion, search, topicOf } from "./reading.ts";
import type { Place } from "./reading.ts";

// What a search finds, in the tray: topics, facts and sources, each a press
// from where it stands. A question has Grasp's answer first, as what is
// asked is rarely one row; a name has it last.

const styles = stylex.create({
  ask: {
    display: "flex",
    flexDirection: "row",
    flexWrap: { default: "nowrap", [media.maxSm]: "wrap" },
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["3"],
  },
  asked: { overflowWrap: "anywhere" },
  result: {
    [iconVars.size]: size.iconSm,
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    width: "100%",
    margin: 0,
    borderWidth: 0,
    paddingBlock: space["3"],
    textAlign: "start",
    font: "inherit",
    color: colors.mutedForeground,
    cursor: "pointer",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": {
        default: null,
        [media.hover]: `color-mix(in oklab, ${colors.foreground} 3%, transparent)`,
      },
    },
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  none: { paddingBlock: space["3"] },
});

const Result = ({
  mark,
  title,
  line,
  end,
  onChoose,
}: {
  mark: ReactNode;
  title: string;
  line: string;
  end?: ReactNode;
  onChoose: () => void;
}) => (
  <li {...stylex.props(surface.ruled)}>
    <button
      onClick={onChoose}
      type="button"
      {...stylex.props(styles.result, layout.edge, focusRing)}
    >
      {mark}
      <span {...stylex.props(layout.grow)}>
        <Text as="span" color="default" size="sm" style={layout.inline}>
          {title}
        </Text>
        <Text as="span" color="muted" size="xs" style={layout.inline} truncate>
          {line}
        </Text>
      </span>
      {end}
      <Icon icon={ChevronRightIcon} />
    </button>
  </li>
);

const AskGrasp = ({
  query,
  first,
  onAsk,
}: {
  query: string;
  /** Over everything found, as the answer to a question. */
  first: boolean;
  onAsk: (question: string) => void;
}) => (
  <div
    {...stylex.props(
      surface.block,
      surface.raised,
      styles.ask,
      layout.row,
      layout.edge
    )}
  >
    <div {...stylex.props(layout.grow, styles.asked)}>
      <Text color="default" size="sm">
        {first ? query : "Not what you looked for?"}
      </Text>
      <Text color="muted" size="xs">
        {first
          ? "Grasp answers from what it knows, and shows its sources."
          : "Grasp can look further and explain what it finds."}
      </Text>
    </div>
    <Button
      onClick={() => {
        onAsk(query);
      }}
      size="sm"
      variant={first ? "default" : "outline"}
    >
      Ask Grasp
      <Icon icon={ArrowRightIcon} />
    </Button>
  </div>
);

export const SearchTray = ({
  query,
  onGo,
  onAsk,
}: {
  query: string;
  onGo: (place: Place) => void;
  onAsk: (question: string) => void;
}) => {
  const found = search(query);
  const asks = isQuestion(query);
  const nothing =
    found.topics.length + found.facts.length + found.sources.length === 0;
  const ask = <AskGrasp first={asks} onAsk={onAsk} query={query.trim()} />;
  return (
    <section aria-label="Search results" {...stylex.props(surface.tray)}>
      {asks ? ask : null}
      {nothing ? (
        <div {...stylex.props(styles.none, layout.onTray)}>
          <Text color="muted" size="sm">
            Nothing in the Brain says this yet.
          </Text>
        </div>
      ) : null}
      {found.topics.length === 0 ? null : (
        <Section name="Topics">
          <ul {...stylex.props(layout.list)}>
            {found.topics.map((topic) => (
              <Result
                key={topic.id}
                line={topic.line}
                mark={<TopicMark topic={topic} />}
                onChoose={() => {
                  onGo({ view: "knowledge", item: topic.id });
                }}
                title={topic.name}
              />
            ))}
          </ul>
        </Section>
      )}
      {found.facts.length === 0 ? null : (
        <Section name="Facts">
          <ul {...stylex.props(layout.list)}>
            {found.facts.map((fact) => (
              <Result
                end={fact.onlyYou === true ? <OnlyYou /> : null}
                key={fact.id}
                line={topicOf(fact.topic)?.name ?? ""}
                mark={<MarkOf source={fact.source} />}
                onChoose={() => {
                  onGo({
                    view: "knowledge",
                    item: fact.topic,
                    fact: fact.id,
                  });
                }}
                title={fact.text}
              />
            ))}
          </ul>
        </Section>
      )}
      {found.sources.length === 0 ? null : (
        <Section name="Sources">
          <ul {...stylex.props(layout.list)}>
            {found.sources.map((source) => (
              <Result
                key={source.id}
                line={`${source.kind} · ${source.holds}`}
                mark={<SourceMark app={source.app} />}
                onChoose={() => {
                  onGo({ view: "sources", item: source.id });
                }}
                title={source.name}
              />
            ))}
          </ul>
        </Section>
      )}
      {asks ? null : ask}
    </section>
  );
};
