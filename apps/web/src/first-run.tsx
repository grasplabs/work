import { Card } from "@grasp-os/ui/components/card";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, media, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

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

export const FirstRunExample = ({
  icon,
  title,
  description,
}: {
  icon: IconData;
  title: string;
  description: string;
}) => (
  <li {...stylex.props(styles.row)}>
    <span aria-hidden="true" {...stylex.props(styles.tile)}>
      <Icon icon={icon} />
    </span>
    <div>
      <Text color="default" size="sm" weight="medium">
        {title}
      </Text>
      <Text color="muted" size="sm">
        {description}
      </Text>
    </div>
  </li>
);

export const FirstRun = ({
  centre,
  items,
  title,
  description,
  children,
  primary,
  secondary,
}: {
  centre?: ReactNode;
  items: readonly ObjectKind[];
  title: string;
  description: string;
  children: ReactNode;
  primary: ReactNode;
  secondary?: ReactNode;
}) => (
  <div {...stylex.props(styles.column)}>
    <WorkObjects items={items}>{centre ?? <FirstRunFigure />}</WorkObjects>
    <div {...stylex.props(styles.intro)}>
      <Heading level={1} size="lg">
        {title}
      </Heading>
      <Text color="muted">{description}</Text>
    </div>
    <Card style={styles.card}>
      <ul {...stylex.props(styles.list)}>{children}</ul>
      {primary}
    </Card>
    {secondary}
  </div>
);
