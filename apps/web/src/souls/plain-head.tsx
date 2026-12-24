import { designOf } from "@grasp-os/souls/design";
import type { Look } from "@grasp-os/souls/design";
import { media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";

// A Soul where its own drawing can't run: a round head in its colours, with
// two eyes. In forced colours it is an outline.

const styles = stylex.create({
  root: { display: "block", width: "100%", height: "100%" },
  head: {
    fill: { default: null, [media.forcedColors]: "Canvas" },
    stroke: { default: "none", [media.forcedColors]: "CanvasText" },
    strokeWidth: 4,
  },
  eye: {
    fill: { default: "#fff", [media.forcedColors]: "CanvasText" },
  },
  asleep: { filter: "grayscale(1)" },
});

export const PlainHead = ({
  look,
  asleep = false,
}: {
  look: Look;
  asleep?: boolean;
}) => {
  const [, light, middle] = designOf(look).colours;
  // Its own: one in a part of the page that is hidden fills no other.
  const fill = useId();
  return (
    <svg
      viewBox="0 0 100 100"
      {...stylex.props(styles.root, asleep && styles.asleep)}
    >
      <linearGradient id={fill} x1="0" x2="0" y1="0" y2="1">
        <stop offset="0" stopColor={light} />
        <stop offset="1" stopColor={middle} />
      </linearGradient>
      <circle
        cx="50"
        cy="50"
        fill={`url(#${fill})`}
        r="45"
        {...stylex.props(styles.head)}
      />
      {[34, 56].map((x) => (
        <rect
          height={asleep ? 4 : 24}
          key={x}
          rx={asleep ? 2 : 5}
          width="10"
          x={x}
          y={asleep ? 48 : 38}
          {...stylex.props(styles.eye)}
        />
      ))}
    </svg>
  );
};
