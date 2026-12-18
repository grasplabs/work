import { focusWithin } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";
import type { ReactNode } from "react";

import { hueFills, hueStyles } from "./character-hues.ts";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import { hues, shapes } from "./teammates.ts";
import type { Hue, Look, Shape } from "./teammates.ts";

// What a teammate looks like, chosen by sight: a row of its colours and a
// row of its shapes, each shape in the colour it has now. Two groups of
// radios: one tab stop each, and arrows to move.

/** Only under a pointer that hovers, and where motion is welcome. */
const grows =
  "@media (hover: hover) and (prefers-reduced-motion: no-preference)";

const styles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
  },
  row: {
    display: "grid",
    justifyItems: "center",
    gap: space["1"],
  },
  // On a phone each row is two even ones.
  colours: {
    gridTemplateColumns: {
      default: "repeat(10, auto)",
      [media.maxSm]: "repeat(5, auto)",
    },
  },
  shapes: {
    gridTemplateColumns: {
      default: "repeat(8, auto)",
      [media.maxSm]: "repeat(4, auto)",
    },
  },
  pick: {
    position: "relative",
    display: "grid",
    padding: size.ringOffsetMark,
    borderWidth: size.ringWidth,
    borderStyle: "solid",
    borderColor: "transparent",
    cursor: "pointer",
    transitionProperty: "background-color, border-color, transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
    transform: {
      default: null,
      ":hover": { default: null, [grows]: "scale(1.08)" },
      ":active": { default: "scale(0.92)", [media.reducedMotion]: null },
    },
  },
  colour: { borderRadius: radius.circle },
  shape: {
    padding: space["1"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  // The page's ink round the chosen one, so it reads on any colour and any ground.
  on: {
    borderColor: {
      default: colors.foreground,
      [media.forcedColors]: "Highlight",
    },
  },

  // The radio itself, unseen over what it stands for: it keeps the role, the keys and the press.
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
    display: "block",
    width: "1.375rem",
    height: "1.375rem",
    borderRadius: radius.circle,
    // A sample of a colour: it is the colour in forced colours too.
    forcedColorAdjust: "none",
  },
});

const shapeSays: Readonly<Record<Shape, string>> = {
  orb: "Orb",
  oval: "Pebble",
  squircle: "Squircle",
  pill: "Bean",
  triangle: "Cone",
  hex: "Hexagon",
  cloud: "Cloud",
  drop: "Drop",
};

const hueSays: Readonly<Record<Hue, string>> = {
  espresso: "Espresso",
  coral: "Coral",
  tangerine: "Tangerine",
  amber: "Amber",
  leaf: "Leaf",
  mint: "Mint",
  cobalt: "Cobalt",
  violet: "Violet",
  rose: "Rose",
  slate: "Slate",
};

/** One of a row, and the radio over it. */
const Pick = ({
  name,
  group,
  on,
  shape,
  onChoose,
  children,
}: {
  name: string;
  group: string;
  on: boolean;
  /** It stands for a shape, rather than for a colour. */
  shape: boolean;
  onChoose: () => void;
  children: ReactNode;
}) => (
  <label
    {...stylex.props(
      styles.pick,
      shape ? styles.shape : styles.colour,
      on && styles.on,
      focusWithin
    )}
  >
    <input
      aria-label={name}
      checked={on}
      name={group}
      onChange={onChoose}
      type="radio"
      {...stylex.props(styles.native)}
    />
    {children}
  </label>
);

export const LookPicker = ({
  look: { shape: chosenShape, hue: chosenHue },
  onLook,
}: {
  look: Look;
  onLook: (look: Look) => void;
}) => {
  const id = useId();
  return (
    <div {...stylex.props(styles.root)}>
      <div
        aria-label="Colour"
        role="radiogroup"
        {...stylex.props(styles.row, styles.colours)}
      >
        {hues.map((hue) => (
          <Pick
            group={`${id}-colour`}
            key={hue}
            name={hueSays[hue]}
            on={hue === chosenHue}
            onChoose={() => {
              onLook({ shape: chosenShape, hue });
            }}
            shape={false}
          >
            <span
              {...stylex.props(styles.dot, hueStyles[hue], hueFills.fill)}
            />
          </Pick>
        ))}
      </div>
      <div
        aria-label="Shape"
        role="radiogroup"
        {...stylex.props(styles.row, styles.shapes)}
      >
        {shapes.map((shape) => (
          <Pick
            group={`${id}-shape`}
            key={shape}
            name={shapeSays[shape]}
            on={shape === chosenShape}
            onChoose={() => {
              onLook({ shape, hue: chosenHue });
            }}
            shape
          >
            <TeammateAvatar look={{ shape, hue: chosenHue }} size="pick" />
          </Pick>
        ))}
      </div>
    </div>
  );
};
