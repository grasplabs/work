import { Card } from "@grasp-os/ui/components/card";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import { Separator } from "@grasp-os/ui/components/separator";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { useSkeletonReveal } from "../frame/delayed-skeleton.ts";
import { pageText } from "../frame/page-text.ts";
import { agentCardStyles } from "./agent-card-styles.ts";
import { AgentTabsWaiting } from "./tabs.tsx";

// The Agents pages before what they read arrives: what is known already (the
// page's title, the tabs its address names) as it will stand, and the rest in
// the loaded page's own boxes (agent-card-styles.ts), so nothing moves when
// it comes.

const styles = stylex.create({
  // The name's line at a small heading's own height.
  name: { width: "8rem", maxWidth: "100%", height: font.headingXsLine },
  job: { width: "12rem", maxWidth: "100%" },
  // The sphere in the card's frame (agent-card.tsx `makeBadge`): 69% of it.
  cardOrb: { width: "69%", height: "69%" },
  group: { display: "grid", gap: space["4"] },
  // An agent's page, as agent-page.tsx lays it: one column, the agent in its middle.
  column: {
    display: "grid",
    gridTemplateColumns: "minmax(0,1fr)",
    gap: space["6"],
    width: "100%",
    maxWidth: "42rem",
    marginInline: "auto",
    paddingBlock: space["8"],
  },
  stage: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["2"],
  },
  orb: {
    display: "grid",
    placeItems: "center",
    width: "4.5rem",
    height: "4.5rem",
  },
  title: { width: "14rem", maxWidth: "100%", height: font.headingLgLine },
  about: {
    width: "18rem",
    maxWidth: "100%",
    marginBlock: space["1"],
  },
  status: {
    width: "9rem",
    height: `calc(${font.textSmLine} + 2 * ${space["1"]})`,
    marginBlockStart: space["1"],
  },
  pills: { display: "flex", justifyContent: "center", gap: space["2"] },
  pill: { width: "7rem", height: size.controlSm },
  text: { display: "grid" },
  last: { width: "60%" },
});

/** The agents' cards waiting, in the grid they come in. */
const WaitingCards = ({ cards }: { cards: number }) => (
  <ul
    aria-hidden="true"
    {...stylex.props(agentCardStyles.grid, useSkeletonReveal())}
  >
    {Array.from({ length: cards }, (_, index) => (
      <li key={index} {...stylex.props(agentCardStyles.item)}>
        <Card fullHeight padding="none">
          <span {...stylex.props(agentCardStyles.desk)}>
            <span {...stylex.props(agentCardStyles.words)}>
              <Skeleton style={styles.name} />
              <Skeleton style={styles.job} />
            </span>
            <span {...stylex.props(agentCardStyles.orb)}>
              <Skeleton style={styles.cardOrb} variant="circular" />
            </span>
          </span>
        </Card>
      </li>
    ))}
  </ul>
);

/** Over a person's own agents, where they are the page's one group: the loaded page's too. */
export const YoursHeader = () => {
  const { t } = useLingui();
  return (
    <SectionHeader
      description={t`Only you see and ask these.`}
      size="sm"
      title={t`Yours`}
    />
  );
};

/**
 * The Agents page waiting: ordinary cards until it knows whether the person
 * has agents of their own, under the tabs where the address names the
 * company's, or under the one group everyone but an admin has.
 */
export const AgentsSkeleton = ({
  admin,
  organization,
}: {
  admin: boolean;
  /** An admin's address names the company's agents, which are never none. */
  organization: boolean;
}) => {
  const { t } = useLingui();
  const cards = <WaitingCards cards={4} />;
  let body = cards;
  if (admin && organization) {
    body = <AgentTabsWaiting tab="organization">{cards}</AgentTabsWaiting>;
  } else if (!admin) {
    body = (
      <div {...stylex.props(styles.group)}>
        <YoursHeader />
        {cards}
      </div>
    );
  }
  return (
    <div aria-busy="true" {...stylex.props(pageText.text)}>
      <PageHeader title={t`Agents`} />
      {body}
    </div>
  );
};

/** An agent's page waiting: its Orb, its name, its line and its status, then its pills and its instructions. */
export const SettingsSkeleton = () => (
  <div aria-busy="true" {...stylex.props(styles.column, useSkeletonReveal())}>
    <div {...stylex.props(styles.stage)}>
      <span {...stylex.props(styles.orb)}>
        <Skeleton style={styles.cardOrb} variant="circular" />
      </span>
      <Skeleton style={styles.title} />
      <Skeleton style={styles.about} />
      <Skeleton style={styles.status} variant="rectangular" />
    </div>
    <div {...stylex.props(styles.pills)}>
      <Skeleton style={styles.pill} variant="rectangular" />
      <Skeleton style={styles.pill} variant="rectangular" />
    </div>
    <Separator decorative />
    <div {...stylex.props(styles.text)}>
      <Skeleton size="default" />
      <Skeleton size="default" />
      <Skeleton size="default" style={styles.last} />
    </div>
  </div>
);
