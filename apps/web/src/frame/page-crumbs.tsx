import { useI18n } from "@grasp-os/ui/lib/i18n";
import { ChevronLeftIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRingText, tapTargetAfter } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { Fragment } from "react";

import { crumbLink } from "./site-header.tsx";
import type { Crumb } from "./site-header.tsx";

const PHONE = media.maxSm;
const ROOM = size.ringOffsetText;
const RING = `calc(${ROOM} + ${size.ringWidth} + ${size.ringOffsetText})`;

const styles = stylex.create({
  nav: {
    minWidth: 0,
  },
  list: {
    display: "flex",
    flexWrap: "nowrap",
    alignItems: "center",
    gap: space["1"],
    margin: 0,
    marginInline: `calc(-1 * ${RING})`,
    padding: 0,
    paddingInline: RING,
    overflowX: "clip",
    listStyle: "none",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
  item: {
    display: "flex",
    alignItems: "center",
    minWidth: 0,
  },
  hideOnPhone: {
    display: { default: "flex", [PHONE]: "none" },
  },
  separator: {
    display: { default: "inline-flex", [PHONE]: "none" },
    flexShrink: 0,
    paddingInline: space["1"],
    color: colors.subtleForeground,
    userSelect: "none",
  },
  link: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    minWidth: 0,
    paddingInline: ROOM,
    marginInline: `calc(-1 * ${ROOM})`,
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
    },
    textDecoration: "none",
    transitionProperty: "color",
    transitionDuration: motionVars.mark,
    transitionTimingFunction: duration.ease,
    "--tap-rest-block": `calc((${font.textSmLine} - ${space["6"]}) / 2)`,
  },
  backChevron: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: { default: "none", [PHONE]: "inline-flex" },
    alignItems: "center",
    flexShrink: 0,
    marginInlineStart: `calc(-9 / 24 * ${size.iconSm})`,
    marginInlineEnd: space["1"],
    color: colors.subtleForeground,
  },
  words: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  text: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    color: colors.mutedForeground,
  },
});

/** Borderless inline parent breadcrumbs rendered inside `PageHeader` or above subpage content. */
export const PageCrumbs = ({ crumbs }: { crumbs: readonly Crumb[] }) => {
  const words = useI18n();
  if (crumbs.length === 0) {
    return null;
  }
  const linkedBackIndex = crumbs.findLastIndex((crumb) => "to" in crumb);
  const backIndex =
    linkedBackIndex === -1 ? crumbs.length - 1 : linkedBackIndex;
  return (
    <nav
      aria-label={words.breadcrumb.name}
      data-slot="breadcrumb"
      {...stylex.props(styles.nav)}
    >
      <ol {...stylex.props(styles.list)}>
        {crumbs.map((crumb, index) => {
          const isBack = index === backIndex;
          return (
            <Fragment key={`${crumb.label}-${String(index)}`}>
              {index > 0 ? (
                <li aria-hidden="true" {...stylex.props(styles.separator)}>
                  /
                </li>
              ) : null}
              <li
                data-mobile-back={isBack ? "true" : undefined}
                data-slot="breadcrumb-item"
                {...stylex.props(styles.item, !isBack && styles.hideOnPhone)}
              >
                {"to" in crumb ? (
                  crumbLink(crumb, {
                    ...stylex.props(styles.link, tapTargetAfter, focusRingText),
                    children: (
                      <>
                        {isBack ? (
                          <span
                            aria-hidden="true"
                            {...stylex.props(styles.backChevron)}
                          >
                            <Icon icon={ChevronLeftIcon} />
                          </span>
                        ) : null}
                        <span {...stylex.props(styles.words)}>
                          {crumb.label}
                        </span>
                      </>
                    ),
                  })
                ) : (
                  <span {...stylex.props(styles.text)}>{crumb.label}</span>
                )}
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
};
