import { colors, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

// The finished drawing from the blueprint: a header, three summaries,
// a table and a rail. It illustrates the workspace before an App exists.
const styles = stylex.create({
  canvas: {
    position: "relative",
    isolation: "isolate",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: space[4],
    paddingInline: space[6],
    textAlign: "center",
    flexGrow: 1,
    width: "100%",
    height: "100%",
    minHeight: 0,
    overflowY: "auto",
    backgroundColor: colors.muted,

    "::before": {
      content: '""',
      position: "absolute",
      inset: 0,
      zIndex: -1,
      backgroundImage: `radial-gradient(circle, color-mix(in oklab, ${colors.foreground} 11%, transparent) 0.8px, transparent 1.1px)`,
      backgroundSize: "20px 20px",
      backgroundPosition: "center",
      maskImage:
        "radial-gradient(ellipse 75% 70% at 50% 50%, black 35%, transparent 100%)",
    },
  },
  frame: {
    width: "100%",
    maxWidth: "35rem",
    minHeight: 0,
    flexShrink: 1,
    aspectRatio: "696 / 456",
  },
  drawing: {
    display: "block",
    width: "100%",
    height: "100%",
    overflow: "visible",
  },
  plate: {
    fill: colors.card,
    stroke: colors.border,
    strokeWidth: 1,
    vectorEffect: "non-scaling-stroke",
  },
  inset: {
    fill: `color-mix(in oklab, ${colors.muted} 75%, ${colors.card})`,
  },
  rule: {
    stroke: `color-mix(in oklab, ${colors.border} 70%, transparent)`,
    strokeWidth: 1,
    vectorEffect: "non-scaling-stroke",
  },
});

const summaries = [0, 152, 304];
const rules = [192, 232, 272, 312, 352];

export const AppBlueprintCanvas = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.canvas)}>
    <div aria-hidden="true" {...stylex.props(styles.frame)}>
      <svg viewBox="-28 -28 696 456" {...stylex.props(styles.drawing)}>
        <rect height={44} rx={10} width={640} {...stylex.props(styles.plate)} />
        <rect
          height={14}
          rx={7}
          width={64}
          x={16}
          y={15}
          {...stylex.props(styles.inset)}
        />
        <rect
          height={14}
          rx={7}
          width={72}
          x={552}
          y={15}
          {...stylex.props(styles.inset)}
        />
        {summaries.map((x) => (
          <g key={x}>
            <rect
              height={80}
              rx={10}
              width={136}
              x={x}
              y={60}
              {...stylex.props(styles.plate)}
            />
            <rect
              height={8}
              rx={4}
              width={48}
              x={x + 16}
              y={78}
              {...stylex.props(styles.inset)}
            />
            <rect
              height={16}
              rx={5}
              width={72}
              x={x + 16}
              y={102}
              {...stylex.props(styles.inset)}
            />
          </g>
        ))}
        <rect
          height={244}
          rx={12}
          width={440}
          y={156}
          {...stylex.props(styles.plate)}
        />
        {rules.map((y) => (
          <line
            key={y}
            x1={16}
            x2={424}
            y1={y}
            y2={y}
            {...stylex.props(styles.rule)}
          />
        ))}
        <rect
          height={340}
          rx={12}
          width={184}
          x={456}
          y={60}
          {...stylex.props(styles.plate)}
        />
        <rect
          height={64}
          rx={8}
          width={152}
          x={472}
          y={76}
          {...stylex.props(styles.inset)}
        />
        <rect
          height={40}
          rx={8}
          width={152}
          x={472}
          y={156}
          {...stylex.props(styles.inset)}
        />
        <rect
          height={10}
          rx={5}
          width={96}
          x={472}
          y={212}
          {...stylex.props(styles.inset)}
        />
      </svg>
    </div>
    {children}
  </div>
);
