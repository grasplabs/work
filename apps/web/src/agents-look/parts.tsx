import { Badge } from "@grasp-os/ui/components/badge";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import {
  BrainIcon,
  CalendarIcon,
  HashIcon,
  Icon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing, visuallyHidden } from "@grasp-os/ui/lib/styles";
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

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { stephensPalette } from "../agents/orb/palette.ts";
import { look } from "./look-styles.ts";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import type {
  Cite,
  CiteKind,
  Mood,
  Person,
  RuleChange,
  Teammate,
  TrustMode,
} from "./teammates.ts";
import { ruleLine, runsOf } from "./writing.ts";

// The small parts every view of `/agents-look` is made of: how a teammate
// is doing in words, what a message rests on, and one changed line of a
// playbook.

const styles = stylex.create({
  // What a message rests on, a small pill on the ground its words have.
  cite: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    maxWidth: "100%",
    minHeight: size.controlXs,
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
    transitionProperty: "border-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  cites: { gap: space["2"], flexDirection: "row", flexWrap: "wrap" },
  number: {
    fontVariantNumeric: "tabular-nums",
    color: colors.mutedForeground,
  },
  failed: { margin: 0, color: colors.destructive },
  diffLine: {
    display: "grid",
    gridTemplateColumns: `${space["4"]} minmax(0, 1fr)`,
    paddingBlock: space["2"],
    paddingInline: space["3"],
    fontFamily: font.sans,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  diff: {
    overflow: "hidden",
    borderRadius: radius.base,
    cornerShape: radius.shape,
  },
  removed: {
    color: colors.mutedForeground,
    backgroundColor: colors.diffViewerRemovedBg,
    textDecorationLine: {
      default: "none",
      [media.forcedColors]: "line-through",
    },
  },
  // Mint in every theme: Paper's own ground for success is a warm one, too
  // near the removed line's.
  added: {
    backgroundColor: `color-mix(in oklab, ${colors.mint} 20%, transparent)`,
  },
});

/** What a teammate is doing, in a word or two. */
export const moodSays: Readonly<Record<Mood, string>> = {
  watching: "Watching",
  working: "Working",
  needs_yes: "Needs your yes",
  paused: "Paused",
  happy: "All set",
};

const orbStates = {
  watching: "idle",
  working: "think",
  needs_yes: "listen",
  paused: "sleep",
  happy: "complete",
} as const;

// The Orb at the sizes the teammates' characters have.
const marks = stylex.create({
  xs: { width: "1.25rem", height: "1.25rem" },
  sm: { width: "1.75rem", height: "1.75rem" },
  md: { width: "2.5rem", height: "2.5rem" },
  lg: { width: "3.5rem", height: "3.5rem" },
});

const moodVariant = {
  watching: "success",
  working: "info",
  needs_yes: "warning",
  paused: "default",
  happy: "success",
} as const;

/** How a teammate is doing, as a pill. */
export const MoodPill = ({ mood }: { mood: Mood }) => (
  <Badge dot variant={moodVariant[mood]}>
    {moodSays[mood]}
  </Badge>
);

/** How far a teammate may go by itself, in the words of its trust. */
export const trustSays: Readonly<Record<TrustMode, string>> = {
  asks_first: "Asks first",
  does_it_then_tells_you: "Does it, then tells you",
};

/** How far it may go by itself, or that it is paused, as a pill. */
export const TrustPill = ({
  teammate: { mood, trustMode },
}: {
  teammate: Pick<Teammate, "mood" | "trustMode">;
}) =>
  mood === "paused" ? (
    <Badge dot variant="default">
      Paused
    </Badge>
  ) : (
    <Badge dot variant={trustMode === "asks_first" ? "info" : "success"}>
      {trustSays[trustMode]}
    </Badge>
  );

/** Why something asked for was refused, under what asked for it. */
export const Failed = ({ why }: { why: string | undefined }) =>
  why === undefined ? null : (
    <p role="alert" {...stylex.props(look.small, styles.failed)}>
      {why}
    </p>
  );

/** A teammate's face: its own character, and for the Chief of Staff Grasp's Orb. */
export const TeammateMark = ({
  teammate: { chief, look: drawn, mood },
  size: scale = "md",
  owner,
}: {
  teammate: Pick<Teammate, "chief" | "look" | "mood">;
  size?: "lg" | "md" | "sm" | "xs";
  owner?: Person | undefined;
}) =>
  chief ? (
    <AgentOrb
      live={scale !== "xs"}
      palette={stephensPalette}
      size="sm"
      state={orbStates[mood]}
      style={marks[scale]}
    />
  ) : (
    <TeammateAvatar look={drawn} mood={mood} owner={owner} size={scale} />
  );

/** What a teammate says of itself now, in one line. */
export const lineOf = ({ mood, waiting, line }: Teammate): string => {
  if (mood === "paused" || waiting === 0) {
    return line;
  }
  return `Waiting for your yes on ${waiting === 1 ? "1 reply" : `${waiting} replies`}`;
};

const citeIcons = {
  brain: BrainIcon,
  calendar: CalendarIcon,
  channel: HashIcon,
} as const;

/** A pill that says where something stands, and more about it on a press. */
export const Note = ({
  number,
  icon,
  says,
  about,
  ground,
}: {
  /** Which of the things a message rests on it is. */
  number?: number;
  icon: IconData;
  says: string;
  about: string;
  ground: CiteKind;
}) => (
  <Popover>
    <PopoverTrigger asChild>
      <button
        type="button"
        {...stylex.props(
          look.press,
          look.tiny,
          styles.cite,
          look[ground],
          focusRing
        )}
      >
        {number === undefined ? null : (
          <span {...stylex.props(styles.number)}>{number}</span>
        )}
        <span {...stylex.props(look.quietIcon)}>
          <Icon icon={icon} />
        </span>
        <span>{says}</span>
      </button>
    </PopoverTrigger>
    <PopoverContent>
      <PopoverHeader>
        <PopoverTitle>{says}</PopoverTitle>
        <PopoverDescription>{about}</PopoverDescription>
      </PopoverHeader>
    </PopoverContent>
  </Popover>
);

/** What a message rests on, each a press away from where Grasp learned it. */
export const Cites = ({ cites }: { cites: readonly Cite[] }) => (
  <ul
    aria-label="What it rests on"
    // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
    role="list"
    {...stylex.props(look.list, styles.cites)}
  >
    {cites.map(({ id, kind, says, where, from }, index) => (
      <li key={id}>
        <Note
          about={`${where}. From ${from}.`}
          ground={kind}
          icon={citeIcons[kind]}
          number={index + 1}
          says={says}
        />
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

/** The lines of a playbook that changed, as they stood and as they are. */
export const Changes = ({ changes }: { changes: readonly RuleChange[] }) => (
  <div {...stylex.props(look.stack, look.small, styles.diff)}>
    {changes.flatMap(({ before, after }) => [
      ...(before === undefined
        ? []
        : [
            <div
              key={`${after.id}-before`}
              {...stylex.props(styles.diffLine, styles.removed)}
            >
              <span aria-hidden="true">−</span>
              <span>
                <span {...stylex.props(visuallyHidden)}>{"Was: "}</span>
                {ruleLine(before)}
              </span>
            </div>,
          ]),
      <div key={after.id} {...stylex.props(styles.diffLine, styles.added)}>
        <span aria-hidden="true">+</span>
        <span>
          <span {...stylex.props(visuallyHidden)}>{"Now: "}</span>
          {ruleLine(after)}
        </span>
      </div>,
    ])}
  </div>
);
