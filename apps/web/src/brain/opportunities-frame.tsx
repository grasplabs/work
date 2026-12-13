import type { Opportunity } from "@grasp-os/shared/opportunities";
import { PageHeader } from "@grasp-os/ui/components/page-header";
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
  // Reclaims 16px of the 24px page inline margin for the scrollport (restored as
  // padding on the inner column, not the scroller) so narrow rows' flush bleed,
  // hover fill, focus ring and stretched press target stay whole with 0px scroll.
  pane: { marginInline: `calc(-1 * ${space["4"]})` },
  // The page's parts a calm step apart, matching Brain › Sources.
  page: { gap: space["6"], paddingInline: space["4"] },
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
  <div {...stylex.props(brainStyles.pane, styles.pane)}>
    {panel}
    <div {...stylex.props(brainStyles.wideColumn, styles.page)}>
      <PageHeader
        description={<Trans>What Grasp could automate, largest first.</Trans>}
        title={
          title ?? (
            <Trans context="the Brain's opportunities page">
              Opportunities
            </Trans>
          )
        }
      />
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
