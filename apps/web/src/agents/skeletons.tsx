import { Card } from "@grasp-os/ui/components/card";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { agentCardStyles } from "./agent-card.tsx";

// The Agents pages before what they read arrives, as #2503's library drew
// them (its page skeletons, which the rename map moves to the product):
// the page's header waiting, then its content's own boxes, quiet, so
// nothing moves when it comes.

const styles = stylex.create({
  // The name's line at a small heading's own height.
  name: { width: "8rem", height: font.headingXsLine },
  job: { width: "12rem", maxWidth: "100%" },
  // The orb's place, a quiet circle.
  orb: {
    width: "3.125rem",
    height: "3.125rem",
    borderRadius: "50%",
    backgroundColor: colors.skeletonBg,
  },
  column: {
    display: "grid",
    maxWidth: "42rem",
    width: "100%",
    marginInline: "auto",
    gap: space[6],
    paddingBlock: space[8],
  },
  title: { width: "60%", height: font.headingLgLine },
  line: { width: "100%", height: font.textBaseLine },
});

/** Show ordinary cards until the page knows whether the person can create an agent. */
export const AgentsSkeleton = ({
  cards = 8,
  toolbar,
}: {
  cards?: number;
  /** The tab row, in its place over the cards. */
  toolbar?: ReactNode;
}) => (
  <div {...stylex.props(agentCardStyles.page)}>
    <PageHeader loading title="" />
    {toolbar}
    <ul aria-hidden="true" {...stylex.props(agentCardStyles.grid)}>
      {Array.from({ length: cards }, (_, index) => (
        <li key={index} {...stylex.props(agentCardStyles.item)}>
          <Card fullHeight padding="none">
            <span {...stylex.props(agentCardStyles.desk)}>
              <span {...stylex.props(agentCardStyles.words)}>
                <Skeleton style={styles.name} />
                <Skeleton style={styles.job} />
              </span>
              <span {...stylex.props(agentCardStyles.orb)}>
                <span {...stylex.props(styles.orb)} />
              </span>
            </span>
          </Card>
        </li>
      ))}
    </ul>
  </div>
);

export const SettingsSkeleton = () => (
  <div aria-busy="true" {...stylex.props(styles.column)}>
    <span {...stylex.props(styles.orb)} />
    <Skeleton style={styles.title} />
    <Skeleton style={styles.job} />
    <Skeleton style={styles.line} />
    <Skeleton style={styles.line} />
  </div>
);
