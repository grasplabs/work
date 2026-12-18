import { Badge } from "@grasp-os/ui/components/badge";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowRightIcon, ChevronDownIcon, Icon } from "@grasp-os/ui/lib/icons";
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
import { useState } from "react";

import { listStyles } from "../home/home-list-styles.ts";
import { conflicts, topics } from "./fixtures.ts";
import type { Shelf, Topic } from "./fixtures.ts";
import { Row, RowGroup, TopicMark } from "./parts.tsx";
import { conflictsOf, countSays, topicKeeps } from "./reading.ts";

// What the Brain knows about, beside the tray: the company first, then the
// person, their teams, and what they looked at last. Every other topic is a
// search or one press away, so the list stays this short however much Grasp
// comes to know.

const styles = stylex.create({
  list: { display: "flex", flexDirection: "column", gap: space["5"] },
  // As wide as the rows' tiles under it, which reach past the column.
  check: {
    [iconVars.size]: size.iconSm,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    marginInline: `calc(-1 * ${space["2"]})`,
    paddingBlock: space["1"],
    paddingInline: space["2"],
    borderWidth: 0,
    borderRadius: radius.base,
    cornerShape: radius.shape,
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
    color: colors.mutedForeground,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.muted },
    },
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  checkEnd: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    marginInlineStart: "auto",
  },
  more: { display: "flex" },
});

const shelves: readonly { shelf: Shelf; name?: string }[] = [
  { shelf: "company" },
  { shelf: "you" },
  { shelf: "team", name: "Your teams" },
  { shelf: "recent", name: "Recent and pinned" },
  { shelf: "more", name: "Other topics" },
];

const TopicRow = ({
  topic,
  selected,
  onChoose,
}: {
  topic: Topic;
  selected: boolean;
  onChoose: (id: string) => void;
}) => (
  <Row
    end={
      conflictsOf(topic.id).length === 0 ? null : (
        <Badge aria-label="Sources disagree" dot variant="warning" />
      )
    }
    line={topic.line}
    mark={<TopicMark topic={topic} />}
    onChoose={() => {
      onChoose(topic.id);
    }}
    selected={selected}
    title={topic.name}
  />
);

/** Where sources disagree, in one quiet line that leads to Home, where that is settled. */
const ToCheck = ({ onHome }: { onHome: () => void }) => (
  <button
    onClick={onHome}
    type="button"
    {...stylex.props(styles.check, focusRing)}
  >
    <Badge aria-hidden dot variant="warning" />
    <Text as="span" color="muted" size="sm">
      {`${countSays(conflicts.length, "fact")} to check`}
    </Text>
    <span {...stylex.props(styles.checkEnd)}>
      <Text as="span" color="muted" size="xs">
        On Home
      </Text>
      <Icon icon={ArrowRightIcon} />
    </span>
  </button>
);

export const TopicList = ({
  query,
  selected,
  onChoose,
  onHome,
}: {
  query: string;
  selected: string | undefined;
  onChoose: (id: string) => void;
  onHome: () => void;
}) => {
  const [all, setAll] = useState(false);
  const typing = query.trim() !== "";
  const more = topics.filter(({ shelf }) => shelf === "more");
  const open = all || typing || more.some(({ id }) => id === selected);
  const groups = shelves
    .filter(({ shelf }) => shelf !== "more" || open)
    .map(({ shelf, name }) => ({
      shelf,
      name,
      rows: topics.filter(
        (topic) => topic.shelf === shelf && topicKeeps(query, topic)
      ),
    }))
    .filter(({ rows }) => rows.length > 0);
  return (
    <div {...stylex.props(styles.list)}>
      {typing || conflicts.length === 0 ? null : <ToCheck onHome={onHome} />}
      {groups.map(({ shelf, name, rows }) => (
        <RowGroup
          key={shelf}
          {...(name === undefined
            ? { label: rows[0]?.name ?? "Topics" }
            : { name })}
        >
          {rows.map((topic) => (
            <TopicRow
              key={topic.id}
              onChoose={onChoose}
              selected={topic.id === selected}
              topic={topic}
            />
          ))}
        </RowGroup>
      ))}
      {groups.length === 0 ? (
        <Text color="muted" size="sm">
          No topic has that. Press Enter to search everything.
        </Text>
      ) : null}
      {open ? null : (
        <div {...stylex.props(styles.more)}>
          <button
            onClick={() => {
              setAll(true);
            }}
            type="button"
            {...stylex.props(listStyles.pill, focusRing)}
          >
            {`Show ${more.length} more`}
            <Icon icon={ChevronDownIcon} />
          </button>
        </div>
      )}
    </div>
  );
};
