import { Button } from "@grasp-os/ui/components/button";
import { useSidebar } from "@grasp-os/ui/components/sidebar";
import { ArrowLeftIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, font } from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactElement, ReactNode } from "react";

import { crumbLink } from "./crumb.tsx";
import type { LinkedCrumb } from "./crumb.tsx";

// The one way back on a page: a quiet pill, an arrow and where it leads.
// A page whose level the sidebar shows (frame/sidebar.tsx) has its way back
// there, and draws this only while the sidebar is out of sight
// (`useSidebarAway`).

const styles = stylex.create({
  // The name gives way before the way back does.
  title: {
    flexShrink: 100,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
});

/** Whether the sidebar is out of sight: folded away, or a sheet on a narrow window. */
export const useSidebarAway = (): boolean => {
  const { isMobile, state } = useSidebar();
  return isMobile || state === "collapsed";
};

/** The way back, drawn as the link or button `render` makes of its words. */
export const BackPill = ({
  label,
  render,
  style,
}: {
  label: ReactNode;
  render: (words: ReactNode) => ReactElement;
  style?: LayoutStyle;
}) => (
  <Button asChild size="xs" style={style} truncate variant="ghost">
    {render(
      <>
        <Icon icon={ArrowLeftIcon} />
        {label}
      </>
    )}
  </Button>
);

/** The way back to `crumb`, by its name alone, for a bar's or a canvas's corner. */
export const BackTo = ({
  crumb,
  style,
}: {
  crumb: LinkedCrumb;
  style?: LayoutStyle;
}) => {
  const { t } = useLingui();
  const name = crumb.label;
  return (
    <BackPill
      label={name}
      render={(words) =>
        crumbLink(crumb, {
          "aria-label": t`Back to ${name}`,
          children: words,
        })
      }
      style={style}
    />
  );
};

/**
 * The way back and then the page's name, at a bar's or a canvas's start.
 * The name is for the eye: the page's heading says it to a screen reader.
 */
export const WayBack = ({
  back,
  title,
}: {
  back: LinkedCrumb;
  title?: string | undefined;
}) => (
  <>
    <BackTo crumb={back} />
    {title === undefined ? null : (
      <span aria-hidden="true" title={title} {...stylex.props(styles.title)}>
        {title}
      </span>
    )}
  </>
);
