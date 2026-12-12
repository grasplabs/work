import {
  AppShellPage,
  AppShellPageSkeleton,
} from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

/** Top clearance on pages without a top bar so headings sit well clear of corner controls. */
const CALM_PAGE_TOP = `calc(${size.appShellBar} + ${space["3"]})`;

const styles = stylex.create({
  appShellPage: { marginBlockStart: space["8"] },
  skeletonOffset: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    paddingBlockStart: space["8"],
  },
  crumbBand: {
    display: "flex",
    alignItems: "center",
    paddingBlockStart: CALM_PAGE_TOP,
    paddingInline: size.appShellPageInline,
  },
});

/** `AppShellPage` with top breathing room where no top bar sits above the page. */
export const CalmPage = ({ children }: { children: ReactNode }) => (
  <AppShellPage style={styles.appShellPage}>{children}</AppShellPage>
);

/** `AppShellPageSkeleton` with matching top clearance while loading. */
export const CalmSkeleton = () => (
  <div {...stylex.props(styles.skeletonOffset)}>
    <AppShellPageSkeleton />
  </div>
);

/** Borderless inline breadcrumb row aligned to the page's horizontal margins. */
export const CrumbBand = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.crumbBand)}>{children}</div>
);
