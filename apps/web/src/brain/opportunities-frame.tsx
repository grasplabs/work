import type { Opportunity } from "@grasp-os/shared/opportunities";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { brainStyles } from "./brain-styles.ts";
import { PageSkeletonList } from "./page-skeletons.tsx";

// The Opportunities page's read, its frame and its skeleton, for its
// route: a module of its own, which imports nothing of the page, so the
// loader and the skeleton come with the app and the page's code stays in
// its own file (routes/_shell.brain.opportunities.tsx).

const styles = stylex.create({
  // The page's parts a calm step apart, matching Brain › Sources.
  page: { gap: space["6"] },
  // The title, and the line under it close below.
  head: { display: "grid", rowGap: space["1"] },
});

/** The admin's opportunities; never sent once the page was left (`left`). */
export const readOpportunities = async (
  core: Pick<CoreConnection, "withSession">,
  left: AbortSignal
): Promise<Loaded<Opportunity[]>> =>
  await loadFromCore(
    core,
    async (session) => await session.opportunities.list(),
    left
  );

/** The page's pane, optional side panel, header and column, round what it shows. */
export const OpportunitiesFrame = ({
  children,
  panel,
  title,
}: {
  children: ReactNode;
  panel?: ReactNode;
  title?: ReactNode;
}) => (
  <div {...stylex.props(brainStyles.pane)}>
    {panel}
    <div {...stylex.props(brainStyles.wideColumn, styles.page)}>
      <div {...stylex.props(styles.head)}>
        <PageHeader
          title={
            title ?? (
              <Trans context="the Brain's opportunities page">
                Opportunities
              </Trans>
            )
          }
        />
        <Text color="muted">
          <Trans>What Grasp could automate, largest first.</Trans>
        </Text>
      </div>
      {children}
    </div>
  </div>
);

/** The page while its route reads it. */
export const OpportunitiesPending = () => (
  <OpportunitiesFrame>
    <PageSkeletonList header={false} rows={6} variant="items" />
  </OpportunitiesFrame>
);
