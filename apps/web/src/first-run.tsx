import { Card } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, media, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { FirstRunFigure } from "./first-run-figure.tsx";

// Stretch the orbit into an ellipse, then undo both turns and stretches on
// the tile itself. One period keeps neighbours apart however long the page
// stays open. Each drifts at its own pace on top of that shared turn.
const orbit = stylex.keyframes({
  from: {
    transform:
      "scaleX(1.6) rotate(0turn) translateX(100%) rotate(0turn) scaleX(.625)",
  },
  to: {
    transform:
      "scaleX(1.6) rotate(1turn) translateX(100%) rotate(-1turn) scaleX(.625)",
  },
});
const drift = stylex.keyframes({
  from: { transform: "translate(-4px, 5px) rotate(-8deg)" },
  to: { transform: "translate(4px, -5px) rotate(8deg)" },
});

const styles = stylex.create({
  column: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    width: "100%",
    maxWidth: "28rem",
    marginInline: "auto",
    justifyItems: "center",
    gap: space[2],
  },
  hero: {
    display: "grid",
    placeItems: "center",
    width: "100%",
    // Keep the entire orbit above the action on a phone, including when
    // the Agents notice and tabs are both present.
    height: { default: 208, [media.maxSm]: 136 },
    transform: { default: "none", [media.maxSm]: "scale(.64)" },
    pointerEvents: "none",
    position: "relative",
  },
  loop: {
    animationIterationCount: "infinite",
    // The negative delays also compose the still picture.
    animationPlayState: { default: "running", [media.reducedMotion]: "paused" },
  },
  orbit: {
    display: "grid",
    placeItems: "center",
    position: "absolute",
    animationName: orbit,
    animationTimingFunction: "linear",
    animationDuration: "36s",
  },
  drift: {
    display: "grid",
    animationName: drift,
    animationDirection: "alternate",
    animationTimingFunction: "ease-in-out",
  },
  east: { width: "min(80px, 25%)", animationDelay: "-0.6s" },
  south: { width: "min(82px, 25%)", animationDelay: "-7.8s" },
  west: { width: "min(88px, 26%)", animationDelay: "-15s" },
  northWest: { width: "min(85px, 25%)", animationDelay: "-22.2s" },
  northEast: { width: "min(87px, 26%)", animationDelay: "-29.4s" },
  first: { animationDuration: "3.8s" },
  second: { animationDuration: "4.6s", animationDelay: "-3s" },
  third: { animationDuration: "3.4s", animationDelay: "-2s" },
  fourth: { animationDuration: "4.2s", animationDelay: "-4s" },
  fifth: { animationDuration: "5s", animationDelay: "-1s" },
  intro: {
    display: "grid",
    gap: { default: space[2], [media.maxSm]: space[1] },
    textAlign: "center",
    textWrap: "balance",
  },
  card: {
    width: "100%",
    marginBlockStart: { default: space[4], [media.maxSm]: space[1] },
  },
  list: {
    display: "grid",
    gap: { default: space[4], [media.maxSm]: space[2] },
    listStyleType: "none",
    padding: 0,
    margin: 0,
    marginBlockEnd: { default: space[4], [media.maxSm]: space[2] },
  },
  row: { display: "flex", gap: space[3], alignItems: "center" },
  tile: {
    display: "grid",
    placeItems: "center",
    width: space[10],
    height: space[10],
    flexShrink: 0,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    color: colors.bodyForeground,
  },
});

const paths = [
  { key: "east", path: styles.east, drift: styles.first },
  { key: "south", path: styles.south, drift: styles.second },
  { key: "west", path: styles.west, drift: styles.third },
  { key: "northWest", path: styles.northWest, drift: styles.fourth },
  { key: "northEast", path: styles.northEast, drift: styles.fifth },
];

interface Example {
  icon: IconData;
  title: string;
  description: string;
}

export const FirstRun = ({
  centre,
  headingLevel = 1,
  items,
  title,
  description,
  examples,
  primary,
  secondary,
}: {
  centre?: ReactNode;
  headingLevel?: 1 | 2;
  items: [ReactNode, ReactNode, ReactNode, ReactNode, ReactNode];
  title: string;
  description: string;
  examples: readonly Example[];
  primary: ReactNode;
  secondary?: ReactNode;
}) => (
  <div {...stylex.props(styles.column)}>
    <div aria-hidden="true" {...stylex.props(styles.hero)}>
      {centre ?? <FirstRunFigure />}
      {paths.map((path, index) => (
        <div
          key={path.key}
          {...stylex.props(styles.loop, styles.orbit, path.path)}
        >
          <div {...stylex.props(styles.loop, styles.drift, path.drift)}>
            {items[index]}
          </div>
        </div>
      ))}
    </div>
    <div {...stylex.props(styles.intro)}>
      <Heading level={headingLevel} size="lg">
        {title}
      </Heading>
      <Text color="muted">{description}</Text>
    </div>
    <Card style={styles.card}>
      <ul {...stylex.props(styles.list)}>
        {examples.map((example) => (
          <li key={example.title} {...stylex.props(styles.row)}>
            <span aria-hidden="true" {...stylex.props(styles.tile)}>
              <Icon icon={example.icon} />
            </span>
            <div>
              <Text color="default" size="sm" weight="medium">
                {example.title}
              </Text>
              <Text color="muted" size="sm">
                {example.description}
              </Text>
            </div>
          </li>
        ))}
      </ul>
      {primary}
    </Card>
    {secondary}
  </div>
);
