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
  StarIcon,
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

import { look } from "./look-styles.ts";
import type {
  Cite,
  CiteKind,
  Mood,
  RuleChange,
  Teammate,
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
  star: {
    [iconVars.size]: "0.875rem",
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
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

/** What a teammate says of itself now, in one line of the list. */
export const lineOf = ({ mood, waiting, line }: Teammate): string => {
  if (mood === "paused" || waiting === 0) {
    return line;
  }
  return `Waiting for your yes on ${waiting === 1 ? "1 reply" : `${waiting} replies`}`;
};

/** The person's go-to teammate. */
export const Primary = () => (
  <span {...stylex.props(styles.star)}>
    <Icon icon={StarIcon} label="Your go-to teammate" />
  </span>
);

const citeIcons = {
  brain: BrainIcon,
  calendar: CalendarIcon,
  channel: HashIcon,
} as const;

/** A pill that says where something stands, and more about it on a press. */
export const Note = ({
  icon,
  says,
  about,
  ground,
}: {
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
  <ul aria-label="What it rests on" {...stylex.props(look.list, styles.cites)}>
    {cites.map(({ id, kind, says, where, from }) => (
      <li key={id}>
        <Note
          about={`${where}. From ${from}.`}
          ground={kind}
          icon={citeIcons[kind]}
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
