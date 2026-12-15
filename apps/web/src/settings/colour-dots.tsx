import { ControlTooltip } from "@grasp-os/ui/components/tooltip";
import {
  focusWithin,
  tapRows,
  tapTarget,
  watchRows,
} from "@grasp-os/ui/lib/styles";
import {
  colors,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";

// Settings › Appearance: one colour out of a few, chosen by sight (the
// accent, accent-settings.tsx; the working light, chat-look-settings.tsx). A
// row of small dots, a group of radios: one tab stop, arrows to move, each
// named by its tooltip, its touch target Damsko's.

const styles = stylex.create({
  dots: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["1"],
    minWidth: 0,
    // Each dot's touch target reaches the middle of the gap to the next.
    "--tap-room-inline": `calc(${space["1"]} / 2)`,
  },
  choice: {
    position: "relative",
    display: "grid",
    borderRadius: radius.circle,
    cursor: "pointer",
  },
  // The radio itself, unseen over its dot: it keeps the role, the keys and the press.
  native: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    margin: 0,
    opacity: 0,
    cursor: "pointer",
  },
  dot: {
    width: space["5"],
    height: space["5"],
    borderRadius: radius.circle,
    boxShadow: shadow.bevelInk,
    // A sample of a colour: it is the colour in forced colours too.
    forcedColorAdjust: "none",
  },
  // Round the chosen one, clear of it by a gap: the page's ink, so it reads on any colour.
  ring: {
    display: "grid",
    padding: size.ringOffsetMark,
    borderWidth: size.ringWidth,
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: radius.circle,
  },
  ringOn: {
    borderColor: {
      default: colors.foreground,
      [media.forcedColors]: "Highlight",
    },
  },
});

/** What fills a dot. */
type DotFill = stylex.StyleXStyles<{
  backgroundColor?: string;
  backgroundImage?: string;
}>;

/** One of the colours. */
interface ColourDot<Value extends string> {
  value: Value;
  /** Its name, in its tooltip and to a screen reader. */
  name: string;
  fill: DotFill;
  /** The theme or the accent whose tokens its fill reads. */
  tokens?: { "data-theme": string } | { "data-accent": string };
}

/** The colours as a group of radios, `chosen` ringed. */
export const ColourDots = <Value extends string>({
  dots,
  chosen,
  onChoose,
  ...group
}: {
  dots: readonly ColourDot<Value>[];
  chosen: Value;
  onChoose: (value: Value) => void;
  id?: string | undefined;
  "aria-label"?: string;
  "aria-labelledby"?: string | undefined;
}) => {
  const name = useId();
  return (
    <div
      {...group}
      ref={watchRows}
      role="radiogroup"
      {...stylex.props(styles.dots, tapRows)}
    >
      {dots.map((dot) => {
        const on = dot.value === chosen;
        return (
          // Its label only for the touch target round the radio, whose press it passes on.
          <label key={dot.value} {...stylex.props(styles.choice, focusWithin)}>
            <span aria-hidden="true" {...stylex.props(tapTarget)} />
            <ControlTooltip iconOnly tooltip={dot.name}>
              <input
                aria-label={dot.name}
                checked={on}
                name={name}
                onChange={() => {
                  onChoose(dot.value);
                }}
                type="radio"
                value={dot.value}
                {...stylex.props(styles.native)}
              />
            </ControlTooltip>
            <span
              aria-hidden="true"
              {...stylex.props(styles.ring, on && styles.ringOn)}
            >
              <span {...dot.tokens} {...stylex.props(styles.dot, dot.fill)} />
            </span>
          </label>
        );
      })}
    </div>
  );
};
