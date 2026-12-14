import { Card } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { createLink } from "@tanstack/react-router";
import type { ComponentPropsWithRef, ReactElement, ReactNode } from "react";

import { FirstRunFigure } from "./first-run-figure.tsx";
import { WorkObjects } from "./work-objects.tsx";
import type { ObjectKind } from "./work-objects.tsx";

const styles = stylex.create({
  column: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    width: "100%",
    maxWidth: "28rem",
    marginInline: "auto",
    marginBlock: "auto",
    justifyItems: "center",
    gap: space[2],
  },
  tasks: {
    maxWidth: "29rem",
    gap: { default: space[4], [media.maxSm]: space[3] },
  },
  intro: {
    display: "grid",
    gap: { default: space[2], [media.maxSm]: space[1] },
    textAlign: "center",
    textWrap: "balance",
  },
  // The card follows its contents: tile corners above, pill ends below,
  // each offset by the same inset. An outside hairline takes up no room.
  taskCard: {
    textAlign: "start",
    display: "grid",
    gap: space[4],
    padding: space[4],
    width: "100%",
    marginBlockStart: { default: space[3], [media.maxSm]: space[1] },
    borderTopLeftRadius: `calc(${space[3]} + ${space[4]})`,
    borderTopRightRadius: `calc(${space[3]} + ${space[4]})`,
    borderBottomLeftRadius: `calc(${size.controlLg} / 2 + ${space[4]})`,
    borderBottomRightRadius: `calc(${size.controlLg} / 2 + ${space[4]})`,
    backgroundColor: colors.card,
    outline: `${size.hairline} solid ${colors.border}`,
    overflowWrap: "anywhere",
  },
  taskList: { gap: space[4], marginBlockEnd: 0 },
  task: {
    borderRadius: space[3],
    textDecoration: "none",
    color: {
      default: colors.bodyForeground,
      ":hover": colors.foreground,
      ":focus-visible": colors.foreground,
    },
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    transitionProperty: "color",
    transitionDuration: duration.hover,
  },
  taskTile: {
    alignSelf: "flex-start",
    borderRadius: space[3],
    cornerShape: "round",
  },
  mark: {
    display: "grid",
    placeItems: "center",
    width: space[7],
    height: space[7],
  },
  words: { minWidth: 0 },
  line: {
    display: "block",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  label: { fontWeight: font.weightMedium },
  detail: {
    color: {
      default: colors.mutedForeground,
      [stylex.when.ancestor(":hover")]: colors.bodyForeground,
      [stylex.when.ancestor(":focus-visible")]: colors.bodyForeground,
    },
    transitionProperty: "color",
    transitionDuration: duration.hover,
  },
  card: {
    width: "100%",
    marginBlockStart: { default: space[4], [media.maxSm]: space[1] },
  },
  list: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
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
    // Its rendered object is decoration: never part of a selection, and
    // never dragged away as an image; the pointer passes to its row.
    userSelect: "none",
    pointerEvents: "none",
  },
});

const TaskLink = ({
  mark,
  label,
  detail,
  ...props
}: ComponentPropsWithRef<"a"> & {
  mark: ReactNode;
  label: string;
  /**
   * A second line under the label: the Apps' first run's alone, which
   * another change takes away; a first run's row is one line.
   */
  detail?: string;
}) => (
  <a
    {...props}
    {...stylex.props(
      styles.row,
      styles.task,
      stylex.defaultMarker(),
      focusRing
    )}
  >
    <span aria-hidden="true" {...stylex.props(styles.tile, styles.taskTile)}>
      <span {...stylex.props(styles.mark)}>{mark}</span>
    </span>
    <span {...stylex.props(styles.words)}>
      <span {...stylex.props(styles.line, styles.label)}>{label}</span>
      {detail === undefined ? null : (
        <span {...stylex.props(styles.line, styles.detail)}>{detail}</span>
      )}
    </span>
  </a>
);

export const FirstRunTask = createLink(TaskLink);

/** What a first run's page does for the person, in one line, by its rendered object. */
export const FirstRunExample = ({
  mark,
  children,
}: {
  mark: ReactNode;
  children: string;
}) => (
  <li {...stylex.props(styles.row)}>
    <span aria-hidden="true" {...stylex.props(styles.tile, styles.taskTile)}>
      <span {...stylex.props(styles.mark)}>{mark}</span>
    </span>
    <Text color="default" size="sm" weight="medium" truncate>
      {children}
    </Text>
  </li>
);

type FirstRunHero =
  | { hero: ReactElement; items?: never }
  | { hero?: never; items: readonly ObjectKind[] };

export const FirstRun = ({
  hero,
  tasks = false,
  items,
  title,
  description,
  children,
  primary,
  secondary,
}: FirstRunHero & {
  tasks?: boolean;
  title: string;
  description: string;
  children: ReactNode;
  primary: ReactNode;
  secondary?: ReactNode;
}) => (
  <div {...stylex.props(styles.column, tasks && styles.tasks)}>
    {items === undefined ? (
      hero
    ) : (
      <WorkObjects items={items}>
        <FirstRunFigure />
      </WorkObjects>
    )}
    <div {...stylex.props(styles.intro)}>
      <Heading level={1} size={tasks ? "xl" : "lg"}>
        {title}
      </Heading>
      <Text color="muted" size={tasks ? "lg" : "default"}>
        {description}
      </Text>
    </div>
    {tasks ? (
      <div {...stylex.props(styles.taskCard)}>
        <ul {...stylex.props(styles.list, styles.taskList)}>{children}</ul>
        {primary}
      </div>
    ) : (
      <Card style={styles.card}>
        <ul {...stylex.props(styles.list)}>{children}</ul>
        {primary}
      </Card>
    )}
    {secondary}
  </div>
);
