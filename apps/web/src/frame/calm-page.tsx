import {
  AppShellPage,
  AppShellPageSkeleton,
} from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { calmPageStyles } from "./calm-page-styles.ts";

/**
 * A page without a top bar, clear of the floating sidebar trigger.
 * Give a PageHeader with first-line actions calmPageStyles.heading so
 * the actions clear the chat button. A breadcrumb already puts them below it.
 * AppShellPage inherits the room below for the idle bar from PageWithPanel.
 */
export const CalmPage = ({ children }: { children: ReactNode }) => (
  <AppShellPage style={calmPageStyles.clearance}>{children}</AppShellPage>
);

/** The same inset while the page loads. */
export const CalmSkeleton = () => (
  <div
    {...stylex.props(calmPageStyles.skeletonOffset, calmPageStyles.clearance)}
  >
    <AppShellPageSkeleton />
  </div>
);

/** Borderless inline breadcrumb row aligned to the page's horizontal margins. */
export const CrumbBand = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(calmPageStyles.crumbBand, calmPageStyles.clearance)}>
    {children}
  </div>
);
