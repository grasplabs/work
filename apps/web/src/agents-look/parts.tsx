import { Heading } from "@grasp-os/ui/components/heading";
import {
  Item,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { Text } from "@grasp-os/ui/components/text";
import { BrainIcon, CalendarIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import type { AgentOrbProps } from "../agents/orb/agent-orb.tsx";
import { listStyles } from "../home/home-list-styles.ts";
import { layout, prose, surface } from "../home/home-mail-styles.ts";
import { look } from "./look-styles.ts";
import type { Cite, Draft, Teammate } from "./teammates.ts";
import { runsOf } from "./writing.ts";

// The small parts `/agents-look` is made of: a teammate's presence, a row of
// the list, a part of a tray, and what a reply rests on.

const styles = stylex.create({
  // The ball as wide as a row's mark: its canvas has air around it.
  rowOrb: {
    display: "inline-flex",
    flexShrink: 0,
    margin: `calc(-1 * ${space["2"]})`,
  },
  group: { display: "flex", flexDirection: "column", gap: space["1"] },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
  },
  sectionName: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["3"],
    paddingBlockStart: space["2"],
  },
  // What a reply rests on, a small pill on the ground its words have.
  cite: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    boxSizing: "border-box",
    maxWidth: "100%",
    minHeight: size.controlXs,
    margin: 0,
    paddingBlock: space["1"],
    paddingInline: space["3"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.border },
      ":is([aria-expanded=true])": colors.border,
    },
    borderRadius: radius.full,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    textAlign: "start",
    color: colors.foreground,
    cursor: "pointer",
    transitionProperty: "border-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  where: { color: colors.mutedForeground },
});

/** What a teammate is doing now, from what the page knows of it. */
export type Doing = "watching" | "drafting" | "waiting" | "paused" | "pleased";

export const doingOf = (
  { id, status }: Teammate,
  drafts: readonly Draft[]
): Doing => {
  if (status === "paused") {
    return "paused";
  }
  return drafts.some(({ teammate }) => teammate === id)
    ? "waiting"
    : "watching";
};

const orbStates = {
  watching: "idle",
  drafting: "think",
  waiting: "listen",
  paused: "sleep",
  pleased: "complete",
} as const satisfies Record<Doing, NonNullable<AgentOrbProps["state"]>>;

/**
 * A teammate, alive: its Orb in the pose of what it is doing, which the words
 * beside it always say too. The Orb stands still under reduced motion and is
 * a plain ring in forced colours, by itself.
 */
export const Presence = ({
  doing,
  palette,
  size: scale,
  follow = false,
  nodOn,
  turnOn,
}: {
  doing: Doing;
  palette: Teammate["palette"];
  size: NonNullable<AgentOrbProps["size"]>;
  /** Its eyes follow the pointer. */
  follow?: boolean;
  /** It nods, or turns round, each time this changes. */
  nodOn?: string;
  turnOn?: string;
}) => (
  <AgentOrb
    follow={follow}
    live
    palette={palette}
    size={scale}
    state={orbStates[doing]}
    {...(nodOn === undefined ? {} : { nodOn })}
    {...(turnOn === undefined ? {} : { turnOn })}
  />
);

/** What a teammate is doing, in a few words. */
export const doingSays = ({ watches }: Teammate, doing: Doing): string =>
  ({
    watching: `Watching ${watches}`,
    drafting: "Writing a reply",
    waiting: "Waiting for your yes",
    paused: "Paused",
    pleased: "Just sent",
  })[doing];

/** One row of the list: what it is, and one quiet line under it. */
export const Row = ({
  mark,
  title,
  line,
  end,
  selected,
  onChoose,
}: {
  mark: ReactNode;
  title: string;
  line: string;
  end?: ReactNode;
  selected: boolean;
  onChoose: () => void;
}) => (
  <li>
    <Item active={selected} asChild showChevron={false} size="sm">
      <button
        aria-current={selected ? "true" : undefined}
        onClick={onChoose}
        type="button"
      >
        <ItemMedia>{mark}</ItemMedia>
        <ItemContent style={layout.grow}>
          <ItemTitle>
            <span {...stylex.props(listStyles.rowTitle, listStyles.rowChosen)}>
              {title}
            </span>
          </ItemTitle>
          <Text
            as="span"
            color="muted"
            size="sm"
            style={layout.inline}
            truncate
          >
            {line}
          </Text>
        </ItemContent>
        {end}
      </button>
    </Item>
  </li>
);

export const RowOrb = ({
  doing,
  palette,
}: {
  doing: Doing;
  palette: Teammate["palette"];
}) => (
  <span {...stylex.props(styles.rowOrb)}>
    <Presence doing={doing} palette={palette} size="sm" />
  </span>
);

/** Rows that belong together, under their name. */
export const RowGroup = ({
  name,
  children,
}: {
  name: string;
  children: ReactNode;
}) => (
  <section aria-label={name} {...stylex.props(styles.group)}>
    <Text as="span" color="muted" size="xs">
      {name}
    </Text>
    <ul
      // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
      role="list"
      {...stylex.props(listStyles.list, listStyles.listOutset)}
    >
      {children}
    </ul>
  </section>
);

/** A part of a tray: its name on the tray's ground, and one white block under it. */
export const Section = ({
  name,
  end,
  children,
}: {
  name: string;
  /** What stands at the end of its name's line. */
  end?: string;
  children: ReactNode;
}) => (
  <section aria-label={name} {...stylex.props(styles.section)}>
    <div {...stylex.props(styles.sectionName, look.onTray)}>
      <Heading level={3} size="2xs">
        {name}
      </Heading>
      {end === undefined ? null : (
        <Text as="span" color="muted" size="xs">
          {end}
        </Text>
      )}
    </div>
    <div {...stylex.props(surface.block, surface.raised)}>{children}</div>
  </section>
);

const citeIcons = { brain: BrainIcon, calendar: CalendarIcon } as const;

/** What a reply rests on, each a press away from where Grasp learned it. */
export const Cites = ({ cites }: { cites: readonly Cite[] }) => (
  <ul aria-label="What it rests on" {...stylex.props(look.list, look.pills)}>
    {cites.map(({ id, kind, says, where, from }) => (
      <li key={id}>
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              {...stylex.props(styles.cite, look[kind], focusRing)}
            >
              <span {...stylex.props(look.quietIcon)}>
                <Icon icon={citeIcons[kind]} />
              </span>
              <span>
                {says}
                <span {...stylex.props(styles.where)}>{` — ${where}`}</span>
              </span>
            </button>
          </PopoverTrigger>
          <PopoverContent>
            <PopoverHeader>
              <PopoverTitle>{says}</PopoverTitle>
              <PopoverDescription>
                {kind === "brain"
                  ? `${where}. Learned from: ${from}.`
                  : `${where}. Read from ${from}.`}
              </PopoverDescription>
            </PopoverHeader>
          </PopoverContent>
        </Popover>
      </li>
    ))}
  </ul>
);

/** A text's words, those that rest on something lit. */
export const CitedWords = ({
  text,
  cites,
}: {
  text: string;
  cites: readonly Cite[];
}) =>
  runsOf(text, cites).map(({ at, text: words, cite }) =>
    cite === undefined ? (
      words
    ) : (
      <mark key={at} {...stylex.props(look.mark, look[cite.kind])}>
        {words}
      </mark>
    )
  );

/** A reply to read. */
export const ReplyText = ({
  text,
  cites,
}: {
  text: string;
  cites: readonly Cite[];
}) => (
  <p {...stylex.props(prose.text, layout.strong)}>
    <CitedWords cites={cites} text={text} />
  </p>
);
