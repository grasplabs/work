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
import { ComposerMail } from "./composer.tsx";
import { Desk } from "./desk.tsx";
import { items } from "./fixtures.ts";
import type { LookItem } from "./fixtures.ts";
import { LookList } from "./list.tsx";
import { useLook } from "./look-state.ts";
import type { Look } from "./look-state.ts";
import { surface } from "./look-styles.ts";
import { Settled } from "./parts.tsx";
import { SplitMail } from "./split.tsx";
import { TeammateCard } from "./teammate-card.tsx";
import { TrayMail } from "./tray.tsx";

// `/home-look`, a preview for this branch alone: Home's two columns with
// made-up work, its cards drawn in four directions. The pill in the top
// bar switches between them and keeps the item open and what was done to
// it. Home itself (home/home-page.tsx) is untouched: only its room, its
// list's styles and its motion are used here. In English alone.

export const directions = [
  { id: 1, name: "Contrast tray" },
  { id: 2, name: "Split envelope" },
  { id: 3, name: "Executive desk" },
  { id: 4, name: "Elevated composer" },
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
  // The list at a width its one-line rows fill, so the card gets the rest:
  // room for a sender and a recipient on one line.
  columns: {
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [beside]: "minmax(0, 25rem) minmax(0, 1fr)",
    },
    columnGap: space["12"],
    maxWidth: { default: size.containerDefault, [beside]: "71rem" },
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

/** The directions whose card stands beside Home's list: what holds it, and how it shows a mail. */
const cards = {
  1: { manner: "tray", shell: surface.tray, MailCard: TrayMail },
  2: { manner: "split", shell: surface.open, MailCard: SplitMail },
  4: { manner: "sheet", shell: surface.sheet, MailCard: ComposerMail },
} as const;

const LookCard = ({
  look,
  item,
  direction,
  onItem,
}: {
  look: Look;
  item: LookItem;
  direction: keyof typeof cards;
  onItem: (id: string) => void;
}) => {
  const { manner, shell, MailCard } = cards[direction];
  if (look.left(item)) {
    return (
      <div {...stylex.props(surface.block, surface.padded, surface.raised)}>
        <Settled item={item} look={look} onItem={onItem} />
      </div>
    );
  }
  return (
    <article
      aria-label={item.kind === "mail" ? item.subject : item.name}
      {...stylex.props(surface.shell, shell)}
    >
      {item.kind === "mail" ? (
        <MailCard
          look={look}
          mail={item}
          onLeave={(outcome) => {
            look.change({ do: "leave", id: item.id, outcome });
          }}
        />
      ) : (
        <TeammateCard look={look} manner={manner} teammate={item} />
      )}
    </article>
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
            <div {...stylex.props(styles.page, styles.columns)}>
              <div {...stylex.props(homeStyles.left)}>
                {intro}
                <LookList look={look} onItem={onItem} selected={item.id} />
              </div>
              <div
                key={`${direction}:${item.id}:${look.state.round}`}
                {...stylex.props(styles.stage, arrival.rise)}
              >
                <LookCard
                  direction={direction}
                  item={item}
                  look={look}
                  onItem={onItem}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
