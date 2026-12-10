import { Card, CardMedia } from "@grasp-os/ui/components/card";
import { Field, FieldContent, FieldGroup } from "@grasp-os/ui/components/field";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { agentCardStyles } from "./agent-card.tsx";

// The Agents pages before what they read arrives, as #2503's library drew
// them (its page skeletons, which the rename map moves to the product):
// the page's header waiting, then its content's own boxes, quiet, so
// nothing moves when it comes.

const styles = stylex.create({
  // The name's line at a medium heading's own height.
  name: { width: "8rem", height: font.headingMdLine },
  job: { width: "12rem", maxWidth: "100%" },
  // The audience pill's box, at a small badge's own height.
  fact: { width: "5rem", height: size.badgeHeightSm },
  page: { display: "grid", gap: space.sectionHeaderGap, minWidth: 0 },
  group: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space[2],
  },
  head: { paddingInline: space.tableCellInline },
  rowName: { width: "9rem", maxWidth: "100%" },
  rowHelp: { width: "14rem", maxWidth: "100%" },
  control: {
    boxSizing: "border-box",
    width: "100%",
    height: size.controlSm,
    borderRadius: `min(${radius.base}, calc(${size.controlSm} / 2))`,
    cornerShape: radius.shape,
    boxShadow: `inset 0 0 0 1px ${colors.input}`,
  },
});

/** The Agents overview waiting: the header, its toolbar, then still portrait cards. */
export const AgentsSkeleton = ({
  cards = 8,
  actions,
  toolbar,
}: {
  cards?: number;
  /** The page's actions, as the loaded page has them. */
  actions?: ReactNode;
  /** The tab row, in its place over the cards. */
  toolbar?: ReactNode;
}) => (
  <div {...stylex.props(agentCardStyles.page)}>
    <PageHeader actions={actions} loading title="" />
    {toolbar}
    <ul aria-hidden="true" {...stylex.props(agentCardStyles.grid)}>
      {Array.from({ length: cards }, (_, index) => (
        <li key={index}>
          <Card padding="none">
            <span {...stylex.props(agentCardStyles.portrait)}>
              <span {...stylex.props(agentCardStyles.words)}>
                <Skeleton style={styles.name} />
                <Skeleton style={styles.job} />
              </span>
              <span {...stylex.props(agentCardStyles.foot)}>
                <Skeleton style={styles.fact} />
              </span>
            </span>
          </Card>
        </li>
      ))}
    </ul>
  </div>
);

/** A settings card's rows waiting: each its name and help lines, a small control's box. */
const Rows = ({ rows }: { rows: number }) => (
  <FieldGroup>
    {Array.from({ length: rows }, (_, row) => (
      <Field key={row} orientation="responsive">
        <FieldContent>
          <Skeleton style={styles.rowName} />
          <Skeleton style={styles.rowHelp} />
        </FieldContent>
        <span {...stylex.props(styles.control)} />
      </Field>
    ))}
  </FieldGroup>
);

/** A settings page waiting: the header, then each group's title and quiet rows. */
export const SettingsSkeleton = ({
  sections,
}: {
  /** How many rows each group holds, top to bottom. */
  sections: readonly number[];
}) => (
  <div {...stylex.props(styles.page)}>
    <PageHeader loading size="sm" title="" />
    {sections.map((rows, index) => (
      <div aria-hidden="true" key={index} {...stylex.props(styles.group)}>
        <div {...stylex.props(styles.head)}>
          <SectionHeader loading title="" variant="group" />
        </div>
        <Card padding="none">
          <Rows rows={rows} />
        </Card>
      </div>
    ))}
  </div>
);

const asking = stylex.create({
  // A page's room with no chat box under it, as New agent has it.
  page: {
    display: "flex",
    flexDirection: "column",
    gap: space[6],
    paddingTop: space[7],
    paddingBottom: space[8],
    paddingInline: space[6],
  },
  // As the questions of a chat stand (new-agent.tsx).
  column: {
    display: "grid",
    gap: space[5],
    width: "100%",
    maxWidth: "44rem",
    marginInline: "auto",
  },
  stage: {
    display: "block",
    aspectRatio: { default: "16 / 7", "@media (width < 40rem)": "4 / 3" },
    backgroundColor: colors.background,
  },
  question: { display: "grid", gap: space[3] },
  title: { width: "70%", height: font.textBaseLine },
  choice: { width: "100%", height: size.controlLg },
});

/** The questions of a chat waiting: the header, the agent's card, its first question's quiet choices. */
export const QuestionSkeleton = ({ choices }: { choices: number }) => (
  <div {...stylex.props(asking.page)}>
    <PageHeader loading title="" />
    <div aria-busy="true" {...stylex.props(asking.column)}>
      <Card>
        <CardMedia>
          <span {...stylex.props(asking.stage)} />
        </CardMedia>
      </Card>
      <div aria-hidden="true" {...stylex.props(asking.question)}>
        <Skeleton style={asking.title} />
        {Array.from({ length: choices }, (_, index) => (
          <Skeleton key={index} style={asking.choice} variant="rectangular" />
        ))}
      </div>
    </div>
  </div>
);
