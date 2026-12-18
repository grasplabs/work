import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import { CheckIcon, Icon } from "@grasp-os/ui/lib/icons";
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

import { hueStyles } from "./character-hues.ts";
import { hueVars } from "./character.stylex.ts";
import { look } from "./look-styles.ts";
import type { Progress, Screen, Teammate } from "./teammates.ts";

// What a teammate has before it now, drawn small: its calendar, its list or
// the steps of its work, what it does itself in its own colour. A press
// opens it large enough to read.

/** The half hours of a day the calendar shows, from 9:00. */
const halfHours = 16;

// What it is at now: a soft ring that comes and goes. Still under reduced motion.
const pulse = stylex.keyframes({
  "0%, 100%": { opacity: 0.35 },
  "50%": { opacity: 1 },
});

const styles = stylex.create({
  card: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    overflow: "hidden",
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":hover": { default: null, [media.hover]: colors.borderStrongColor },
    },
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    transitionProperty: "border-color, transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  view: { display: "block", padding: space["3"] },
  now: {
    paddingBlock: space["3"],
    paddingInline: space["3"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  // A dot in its colour, beside what it does now.
  live: {
    flexShrink: 0,
    width: space["2"],
    height: space["2"],
    borderRadius: radius.circle,
    backgroundColor: {
      default: hueVars.body,
      [media.forcedColors]: "Highlight",
    },
  },
  beating: {
    animationName: { default: pulse, [media.reducedMotion]: "none" },
    animationDuration: "2.4s",
    animationTimingFunction: duration.easeInOut,
    animationIterationCount: "infinite",
  },
  week: {
    display: "grid",
    gridAutoFlow: "column",
    gridAutoColumns: "minmax(0, 1fr)",
    gap: space["1"],
  },
  day: { display: "flex", flexDirection: "column", gap: space["1"] },
  dayName: { textAlign: "center" },
  hours: {
    position: "relative",
    display: "block",
    height: "6.5rem",
    borderRadius: radius.sm,
    backgroundColor: colors.muted,
  },
  hoursLarge: { height: "20rem" },
  block: {
    position: "absolute",
    boxSizing: "border-box",
    insetInline: "0.125rem",
    overflow: "hidden",
    borderRadius: radius.xs,
    backgroundColor: colors.accentActive,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: { default: "transparent", [media.forcedColors]: "CanvasText" },
  },
  blockAt: (at: number, long: number) => ({
    insetBlockStart: `${(at / halfHours) * 100}%`,
    height: `${(long / halfHours) * 100}%`,
  }),
  blockOwn: {
    color: hueVars.ink,
    backgroundColor: hueVars.ground,
    borderColor: hueVars.body,
  },
  blockName: {
    display: "block",
    padding: space["1"],
    fontFamily: font.sans,
    overflowWrap: "anywhere",
  },
  rows: { gap: space["2"] },
  node: { alignItems: "center", gap: space["3"] },
  mark: {
    position: "relative",
    [iconVars.size]: "0.625rem",
    [iconVars.stroke]: "3",
    boxSizing: "border-box",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: space["4"],
    height: space["4"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.mutedForeground,
    borderRadius: radius.circle,
  },
  markDone: {
    color: colors.background,
    backgroundColor: colors.mutedForeground,
  },
  markLive: {
    borderColor: hueVars.body,
    boxShadow: `inset 0 0 0 0.1875rem ${colors.card}`,
    backgroundColor: hueVars.body,
  },
  end: { marginInlineStart: "auto", flexShrink: 0 },
  strong: { color: colors.foreground },
  large: { paddingBlockEnd: space["6"] },
});

const progressSays: Readonly<Record<Progress, string>> = {
  done: "Done",
  live: "Now",
  next: "Next",
};

const Mark = ({ state }: { state: Progress }) => (
  <span
    {...stylex.props(
      styles.mark,
      state === "done" && styles.markDone,
      state === "live" && styles.markLive
    )}
  >
    <span {...stylex.props(visuallyHidden)}>{progressSays[state]}</span>
    {state === "done" ? <Icon icon={CheckIcon} /> : null}
  </span>
);

const Week = ({
  days,
  large,
}: {
  days: Extract<Screen, { kind: "calendar" }>["days"];
  large: boolean;
}) => (
  <span {...stylex.props(styles.week)}>
    {days.map(({ name, blocks }) => (
      <span key={name} {...stylex.props(styles.day)}>
        <span {...stylex.props(look.tiny, look.muted, styles.dayName)}>
          {name}
        </span>
        <span {...stylex.props(styles.hours, large && styles.hoursLarge)}>
          {blocks.map(({ id, name: what, at, long, own, live }) => (
            <span
              key={id}
              {...stylex.props(
                styles.block,
                styles.blockAt(at, long),
                own === true && styles.blockOwn
              )}
            >
              {large ? (
                <span {...stylex.props(look.tiny, styles.blockName)}>
                  {live === true ? `${what}, now` : what}
                </span>
              ) : null}
            </span>
          ))}
        </span>
      </span>
    ))}
  </span>
);

interface Line {
  id: string;
  name: string;
  about?: string;
  end?: string;
  state: Progress;
}

const Lines = ({
  lines,
  large,
}: {
  lines: readonly Line[];
  large: boolean;
}) => (
  <span {...stylex.props(look.stack, styles.rows)}>
    {lines.map(({ id, name, about, end, state }) => (
      <span key={id} {...stylex.props(look.row, styles.node)}>
        <Mark state={state} />
        <span {...stylex.props(look.stack, look.grow)}>
          <span
            {...stylex.props(
              look.line,
              look.small,
              state === "live" && look.medium
            )}
          >
            {name}
          </span>
          {large && about !== undefined ? (
            <span {...stylex.props(look.tiny, look.muted)}>{about}</span>
          ) : null}
        </span>
        {end === undefined ? null : (
          <span {...stylex.props(look.tiny, look.muted, styles.end)}>
            {end}
          </span>
        )}
      </span>
    ))}
  </span>
);

const View = ({ screen, large }: { screen: Screen; large: boolean }) => {
  switch (screen.kind) {
    case "calendar": {
      return <Week days={screen.days} large={large} />;
    }
    case "list": {
      return <Lines large={large} lines={screen.rows} />;
    }
    case "flow": {
      return <Lines large={large} lines={screen.steps} />;
    }
    default: {
      return screen satisfies never;
    }
  }
};

export const ScreenCard = ({
  teammate: { name, look: drawn, mood, screen },
}: {
  teammate: Teammate;
}) => {
  const now = mood === "paused" ? "Asleep. Nothing moves." : screen.now;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button
          aria-label={`Open ${name}’s screen. ${now}`}
          type="button"
          {...stylex.props(
            hueStyles[drawn.hue],
            look.press,
            look.gives,
            styles.card,
            focusRing
          )}
        >
          <span aria-hidden="true" {...stylex.props(styles.view)}>
            <View large={false} screen={screen} />
          </span>
          <span {...stylex.props(look.row, styles.now)}>
            <span
              {...stylex.props(
                styles.live,
                mood === "working" && styles.beating
              )}
            />
            <span {...stylex.props(look.tiny, look.muted)}>{now}</span>
          </span>
        </button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{`${name}’s screen`}</DialogTitle>
          <DialogDescription>{now}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div {...stylex.props(hueStyles[drawn.hue], styles.large)}>
            <View large screen={screen} />
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
};
