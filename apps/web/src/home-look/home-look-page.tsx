import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, UndoIcon } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { arrival } from "../home/collapsible-section.tsx";
import { homeStyles } from "../home/home-styles.ts";
import { useMinute } from "../use-minute.ts";
import { BundleCard } from "./bundle.tsx";
import { items } from "./fixtures.ts";
import type { LookItem } from "./fixtures.ts";
import { LookList } from "./list.tsx";
import { useLook } from "./look-state.ts";
import type { Look } from "./look-state.ts";
import { MailCard } from "./mail.tsx";
import { TeammateCard } from "./teammate-card.tsx";

// `/home-look`, a preview for this branch alone: Home's two columns with
// made-up work, its cards drawn as the contrast tray. Home itself
// (home/home-page.tsx) is untouched: only its room, its list's styles and
// its motion are used here. In English alone.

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
    height: size.appShellBar,
    pointerEvents: "none",
  },
  pressable: {
    [ghostVars.ink]: colors.mutedForeground,
    pointerEvents: "auto",
    display: "inline-flex",
  },
  // The list at a width its rows fill, so the card gets the rest: room for
  // a sender and a recipient on one line.
  page: {
    boxSizing: "content-box",
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [beside]: "minmax(0, 25rem) minmax(0, 1fr)",
    },
    alignItems: "start",
    maxWidth: { default: size.containerDefault, [beside]: "71rem" },
    marginInline: "auto",
    paddingInline: {
      default: 0,
      "@container (width >= 42rem)": space["6"],
      [beside]: space["8"],
    },
    columnGap: space["12"],
    rowGap: space["8"],
  },
  stage: { minWidth: 0 },
});

/** The greeting and how many wait, as Home says them. */
const Intro = ({ first, open }: { first: string; open: number }) => {
  const hour = useMinute().getHours();
  const evening = hour < 18 ? "Good afternoon" : "Good evening";
  const count =
    open === 1
      ? "One thing is waiting for you."
      : `${open} things are waiting for you.`;
  return (
    <div {...stylex.props(homeStyles.intro, arrival.rise)}>
      <Heading level={1} size="lg">
        {hour < 12 ? "Good morning" : evening}{" "}
        <span {...stylex.props(homeStyles.name)}>{first}</span>
      </Heading>
      <Text color="muted" size="lg">
        {open === 0 ? "You're all caught up." : count}
      </Text>
    </div>
  );
};

const LookCard = ({
  look,
  item,
  onItem,
}: {
  look: Look;
  item: LookItem;
  onItem: (id: string) => void;
}) => {
  switch (item.kind) {
    case "bundle": {
      return <BundleCard bundle={item} look={look} onItem={onItem} />;
    }
    case "mail": {
      return <MailCard look={look} mail={item} onItem={onItem} />;
    }
    case "teammate": {
      return <TeammateCard look={look} onItem={onItem} teammate={item} />;
    }
    default: {
      return item satisfies never;
    }
  }
};

export const HomeLookPage = ({
  name,
  chosen,
  onItem,
}: {
  name: string | undefined;
  /** The item open in the card, else the first. */
  chosen: string | undefined;
  onItem: (id: string) => void;
}) => {
  const look = useLook();
  const item = items.find(({ id }) => id === chosen) ?? items[0];
  if (item === undefined) {
    return null;
  }
  return (
    <div {...stylex.props(homeStyles.screen)}>
      <div {...stylex.props(styles.bar)}>
        <span {...stylex.props(styles.pressable)}>
          <Button
            onClick={() => {
              look.change({ do: "reset" });
            }}
            size="xs"
            variant="ghost"
          >
            <Icon icon={UndoIcon} />
            Start over
          </Button>
        </span>
      </div>
      <div {...stylex.props(homeStyles.pane)}>
        <div {...stylex.props(homeStyles.frame)}>
          <div {...stylex.props(styles.page)}>
            <div {...stylex.props(homeStyles.left)}>
              <Intro
                first={name?.trim().split(/\s+/u)[0] ?? ""}
                open={look.open.length}
              />
              <LookList look={look} onItem={onItem} selected={item.id} />
            </div>
            <div
              key={`${item.id}:${look.state.round}`}
              {...stylex.props(styles.stage, arrival.rise)}
            >
              <LookCard item={item} look={look} onItem={onItem} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
