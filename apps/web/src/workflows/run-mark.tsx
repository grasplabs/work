import { colors, media, size } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// How a run or one of its steps stands, as a small dot in its status
// Badge's colour: filled where it has ended or waits, a ring while it goes
// on or was stopped. For the eye: the words beside it say the same.

const styles = stylex.create({
  mark: {
    display: "block",
    boxSizing: "border-box",
    width: size.severityDot,
    height: size.severityDot,
    borderRadius: "50%",
    borderStyle: "solid",
    borderWidth: size.hairline,
    forcedColorAdjust: "none",
  },
});

const looks = stylex.create({
  // Done in the colour its status's Badge has (`runToneOf`), so a run and
  // its steps say done alike wherever they show.
  done: {
    backgroundColor: {
      default: colors.success,
      [media.forcedColors]: "CanvasText",
    },
    borderColor: {
      default: colors.success,
      [media.forcedColors]: "CanvasText",
    },
  },
  failed: {
    backgroundColor: {
      default: colors.destructive,
      [media.forcedColors]: "CanvasText",
    },
    borderColor: {
      default: colors.destructive,
      [media.forcedColors]: "CanvasText",
    },
  },
  waiting: {
    backgroundColor: {
      default: colors.warning,
      [media.forcedColors]: "CanvasText",
    },
    borderColor: {
      default: colors.warning,
      [media.forcedColors]: "CanvasText",
    },
  },
  going: {
    backgroundColor: "transparent",
    borderColor: {
      default: colors.mutedForeground,
      [media.forcedColors]: "CanvasText",
    },
  },
  // On the rail that joins a run's steps, which it covers.
  running: {
    backgroundColor: {
      default: colors.background,
      [media.forcedColors]: "Canvas",
    },
    borderColor: {
      default: colors.mutedForeground,
      [media.forcedColors]: "CanvasText",
    },
  },
  stopped: {
    backgroundColor: "transparent",
    borderColor: {
      default: colors.subtleForeground,
      [media.forcedColors]: "GrayText",
    },
  },
});

export const RunMark = ({
  look,
  style,
}: {
  look: keyof typeof looks;
  style?: stylex.StyleXStyles;
}) => (
  <span aria-hidden="true" {...stylex.props(styles.mark, looks[look], style)} />
);
