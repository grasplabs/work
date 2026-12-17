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
 */
export const CalmPage = ({ children }: { children: ReactNode }) => (
  <AppShellPage style={calmPageStyles.clearance}>{children}</AppShellPage>
);

/**
 * The same inset while a page nothing is known of loads. The router already
 * keeps the previous page up for its pending wait; without a real heading to
 * anchor the view, adding another grace delay would leave a blank pane.
 */
export const CalmSkeleton = () => (
  <div
    {...stylex.props(calmPageStyles.skeletonOffset, calmPageStyles.clearance)}
  >
    <AppShellPageSkeleton />
  </div>
);

/** The way back over a page without a top bar, on a line with the page's horizontal margins. */
export const BackRow = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(calmPageStyles.backRow, calmPageStyles.clearance)}>
    {children}
  </div>
);
