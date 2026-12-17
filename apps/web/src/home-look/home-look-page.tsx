import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { Icon, UndoIcon } from "@grasp-os/ui/lib/icons";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { arrival } from "../home/collapsible-section.tsx";
import { homeStyles } from "../home/home-styles.ts";
import { useMinute } from "../use-minute.ts";
import { CalmCard, CalmList } from "./calm.tsx";
import { Desk } from "./desk.tsx";
import { EditorialCard, EditorialList } from "./editorial.tsx";
import { items } from "./fixtures.ts";
import { useLook } from "./look-state.ts";

// `/home-look`, a preview for this branch alone: Home's two columns with
// made-up work, its cards drawn in three directions. The pill in the top
// bar switches between them and keeps the item open and what was done to
// it. Home itself (home/home-page.tsx) is untouched: only its room, its
// list's styles and its motion are used here. In English alone.

export const directions = [
  { id: 1, name: "Calm blocks" },
  { id: 2, name: "Editorial" },
  { id: 3, name: "Desk" },
] as const;

export type Direction = (typeof directions)[number]["id"];

/** The list beside the card, where both have their room (a container query takes no var()). */
const beside = "@container (width >= 56rem)";

const styles = stylex.create({
  // In the middle of the page bar, level with the corner's buttons.
  bar: {
    position: "absolute",
    insetBlockStart: 0,
    insetInline: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: space["1"],
    height: size.appShellBar,
    pointerEvents: "none",
  },
  pressable: { pointerEvents: "auto", display: "inline-flex" },
  page: {
    boxSizing: "content-box",
    display: "grid",
    alignItems: "start",
    marginInline: "auto",
    paddingInline: {
      default: 0,
      "@container (width >= 42rem)": space["6"],
      [beside]: space["8"],
    },
    rowGap: space["8"],
  },
  // The list at a width its one-line rows fill, so the card gets the rest.
  calm: {
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [beside]: "minmax(0, 27rem) minmax(0, 1fr)",
    },
    columnGap: space["12"],
    maxWidth: { default: size.containerDefault, [beside]: "68rem" },
  },
  editorial: {
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [beside]: "minmax(0, 25rem) minmax(0, 1fr)",
    },
    columnGap: space["12"],
    maxWidth: { default: size.containerDefault, [beside]: "70rem" },
  },
  desk: { maxWidth: "72rem", rowGap: space["6"] },
  stage: { minWidth: 0 },
});

/** The greeting and how many wait, as Home says them. */
const Intro = ({
  first,
  open,
  compact = false,
}: {
  first: string;
  open: number;
  compact?: boolean;
}) => {
  const hour = useMinute().getHours();
  const evening = hour < 18 ? "Good afternoon" : "Good evening";
  const count =
    open === 1
      ? "One thing is waiting for you."
      : `${open} things are waiting for you.`;
  return (
    <div {...stylex.props(homeStyles.intro, arrival.rise)}>
      <Heading level={1} size={compact ? "default" : "lg"}>
        {hour < 12 ? "Good morning" : evening}{" "}
        <span {...stylex.props(homeStyles.name)}>{first}</span>
      </Heading>
      {compact ? null : (
        <Text color="muted" size="lg">
          {open === 0 ? "You're all caught up." : count}
        </Text>
      )}
    </div>
  );
};

export const HomeLookPage = ({
  name,
  direction,
  chosen,
  onDirection,
  onItem,
}: {
  name: string | undefined;
  direction: Direction;
  /** The item open in the card, else the first. */
  chosen: string | undefined;
  onDirection: (direction: Direction) => void;
  onItem: (id: string) => void;
}) => {
  const look = useLook();
  const item = items.find(({ id }) => id === chosen) ?? items[0];
  if (item === undefined) {
    return null;
  }
  const intro = (
    <Intro
      compact={direction === 3}
      first={name?.trim().split(/\s+/u)[0] ?? ""}
      open={look.open.length}
    />
  );
  const List = direction === 2 ? EditorialList : CalmList;
  const Card = direction === 2 ? EditorialCard : CalmCard;
  return (
    <div {...stylex.props(homeStyles.screen)}>
      <div {...stylex.props(styles.bar)}>
        <span {...stylex.props(styles.pressable)}>
          <ToggleGroup
            aria-label="Design direction"
            onValueChange={([picked]) => {
              const next = directions.find(({ id }) => String(id) === picked);
              if (next !== undefined) {
                onDirection(next.id);
              }
            }}
            value={[String(direction)]}
          >
            {directions.map(({ id, name: label }) => (
              <ToggleGroupItem
                aria-label={label}
                key={id}
                tooltip={label}
                value={String(id)}
              >
                {id}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </span>
        <span {...stylex.props(styles.pressable)}>
          <Button
            aria-label="Start over"
            onClick={() => {
              look.change({ do: "reset" });
            }}
            size="icon-xs"
            variant="ghost"
          >
            <Icon icon={UndoIcon} />
          </Button>
        </span>
      </div>
      <div {...stylex.props(homeStyles.pane)}>
        <div {...stylex.props(homeStyles.frame)}>
          {direction === 3 ? (
            <div {...stylex.props(styles.page, styles.desk)}>
              {intro}
              <Desk item={item} look={look} onItem={onItem} />
            </div>
          ) : (
            <div
              {...stylex.props(
                styles.page,
                direction === 1 ? styles.calm : styles.editorial
              )}
            >
              <div {...stylex.props(homeStyles.left)}>
                {intro}
                <List look={look} onItem={onItem} selected={item.id} />
              </div>
              <div
                key={`${direction}:${item.id}`}
                {...stylex.props(styles.stage, arrival.rise)}
              >
                <Card item={item} look={look} onItem={onItem} />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
