import {
  AppShellPage,
  AppShellPageSkeleton,
} from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { useSidebar } from "@grasp-os/ui/components/sidebar";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { createContext, use } from "react";
import type { ReactNode } from "react";

const NeedsTopClearanceContext = createContext(false);

const styles = stylex.create({
  contents: { display: "contents" },
  // AppShellPage already provides a crisp 28px (space["7"]) top inset; only
  // add extra room when the floating sidebar trigger occupies the top-left corner.
  appShellPage: { marginBlockStart: 0 },
  appShellPageCleared: { marginBlockStart: space["6"] },
  skeletonOffset: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  skeletonCleared: {
    paddingBlockStart: space["6"],
  },
  crumbBand: {
    display: "flex",
    alignItems: "center",
    paddingBlockStart: space["6"],
    paddingInline: size.appShellPageInline,
  },
  crumbBandCleared: {
    paddingBlockStart: `calc(${size.appShellBar} + ${space["2"]})`,
  },
});

/** Publishes whether floating corner controls occupy the top-left or top-right of the card. */
export const TopClearanceProvider = ({
  chatCorner = false,
  children,
}: {
  chatCorner?: boolean;
  children: ReactNode;
}) => {
  const { state, isMobile } = useSidebar();
  return (
    <NeedsTopClearanceContext value={isMobile || state === "collapsed"}>
      <div
        data-chat-corner={chatCorner ? "true" : undefined}
        {...stylex.props(styles.contents)}
      >
        {children}
      </div>
    </NeedsTopClearanceContext>
  );
};

/** Whether a calm page needs extra top room to clear the floating top-left sidebar button. */
export const useNeedsTopClearance = (): boolean =>
  use(NeedsTopClearanceContext);

/** `AppShellPage` with crisp top spacing, stepping clear only when the sidebar is collapsed. */
export const CalmPage = ({ children }: { children: ReactNode }) => {
  const cleared = use(NeedsTopClearanceContext);
  return (
    <AppShellPage
      style={cleared ? styles.appShellPageCleared : styles.appShellPage}
    >
      {children}
    </AppShellPage>
  );
};

/** `AppShellPageSkeleton` with matching top clearance while loading. */
export const CalmSkeleton = () => {
  const cleared = use(NeedsTopClearanceContext);
  return (
    <div
      {...stylex.props(
        styles.skeletonOffset,
        cleared && styles.skeletonCleared
      )}
    >
      <AppShellPageSkeleton />
    </div>
  );
};

/** Borderless inline breadcrumb row aligned to the page's horizontal margins. */
export const CrumbBand = ({ children }: { children: ReactNode }) => {
  const cleared = use(NeedsTopClearanceContext);
  return (
    <div
      {...stylex.props(styles.crumbBand, cleared && styles.crumbBandCleared)}
    >
      {children}
    </div>
  );
};
