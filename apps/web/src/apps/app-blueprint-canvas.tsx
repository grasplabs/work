import { Icon, MousePointerIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  radius,
  shadow,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";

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
    position: "relative",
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

// A single entrance. The pointer lands on the middle summary, then the
// chart from the Apps first run comes into view. Rest is the normal layout.
const scene = stylex.create({
  entrance: {
    animationDuration: { default: "3.6s", [media.reducedMotion]: "0s" },
    animationFillMode: "both",
    animationTimingFunction: "ease-in-out",
  },
  illustrated: { flexShrink: 0 },
  guide: {
    position: "absolute",
    inset: 0,
    pointerEvents: "none",
    animationName: stylex.keyframes({
      "0%, 9%": { transform: "translate(clamp(0px, 50% - 8rem, 14%), 11%)" },
      "56%, 100%": { transform: "translate(0, 0)" },
    }),
  },
  orb: {
    position: "absolute",
    insetInlineStart: "42%",
    insetBlockStart: "38%",
    width: "16%",
    height: "auto",
    aspectRatio: "1",
  },
  pointer: {
    position: "absolute",
    insetInlineStart: "42%",
    insetBlockStart: "33%",
    display: "flex",
    color: colors.mintDeep,
    [iconVars.size]: { default: "26px", [media.maxSm]: "18px" },
    [iconVars.stroke]: "2",
  },
  cloud: {
    position: "absolute",
    insetBlockStart: "64%",
    insetInline: 0,
    marginInline: "auto",
    width: "max-content",
    maxWidth: "100%",
    overflowWrap: "anywhere",
    paddingInline: space[4],
    paddingBlock: space[2],
    backgroundColor: colors.foreground,
    color: colors.background,
    borderRadius: radius.full,
    boxShadow: shadow.md,
    fontSize: font.textSm,
    fontWeight: font.weightMedium,
    lineHeight: font.textSmLine,
    "::before": {
      content: '""',
      position: "absolute",
      insetBlockStart: 0,
      insetInline: 0,
      marginInline: "auto",
      width: space[3],
      height: space[3],
      backgroundColor: "inherit",
      transform: "translateY(-40%) rotate(45deg)",
      borderRadius: radius.xs,
    },
  },
  active: {
    fill: `color-mix(in oklab, ${colors.lavender} 16%, ${colors.card})`,
    stroke: colors.lavender,
    animationName: stylex.keyframes({
      "0%, 48%": { opacity: 0 },
      "63%, 100%": { opacity: 1 },
    }),
  },
  chart: {
    animationName: stylex.keyframes({
      "0%, 54%": { opacity: 0, transform: "translateY(8px)" },
      "75%, 100%": { opacity: 1, transform: "translateY(0)" },
    }),
  },
  bars: {
    animationName: stylex.keyframes({
      "0%, 67%": { opacity: 0, transform: "translateY(12px)" },
      "92%, 100%": { opacity: 1, transform: "translateY(0)" },
    }),
  },
});

const summaries = [0, 152, 304];
const rules = [192, 232, 272, 312, 352];

export const AppBlueprintCanvas = ({
  children,
  hint,
}: {
  children: ReactNode;
  hint: string | undefined;
}) => (
  <div {...stylex.props(styles.canvas)}>
    <div
      {...stylex.props(styles.frame, hint !== undefined && scene.illustrated)}
    >
      <svg
        aria-hidden="true"
        viewBox="-28 -28 696 456"
        {...stylex.props(styles.drawing)}
      >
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
        {hint === undefined ? null : (
          <>
            <rect
              height={80}
              rx={10}
              width={136}
              x={152}
              y={60}
              {...stylex.props(styles.plate, scene.entrance, scene.active)}
            />
            <svg x={181} y={66} width={78} height={67} viewBox="0 0 185 159">
              <image
                href="/first-run/builders/chart.webp"
                width={185}
                height={159}
                {...stylex.props(scene.entrance, scene.chart)}
              />
              <g {...stylex.props(scene.entrance, scene.bars)}>
                <image
                  href="/first-run/builders/bar-1.webp"
                  x={26}
                  y={72}
                  width={47}
                  height={60}
                />
                <image
                  href="/first-run/builders/bar-2.webp"
                  x={67}
                  y={46}
                  width={50}
                  height={89}
                />
                <image
                  href="/first-run/builders/bar-3.webp"
                  x={108}
                  y={21}
                  width={54}
                  height={118}
                />
              </g>
            </svg>
          </>
        )}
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
      {hint === undefined ? null : (
        <div {...stylex.props(scene.entrance, scene.guide)}>
          <AgentOrb palette="evergreen" style={scene.orb} />
          <span aria-hidden="true" {...stylex.props(scene.pointer)}>
            <Icon icon={MousePointerIcon} />
          </span>
          <span {...stylex.props(scene.cloud)}>{hint}</span>
        </div>
      )}
    </div>
    {children}
  </div>
);
