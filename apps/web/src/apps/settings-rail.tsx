import {
  CableIcon,
  ClockIcon,
  Icon,
  LinkIcon,
  SettingsIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createLink } from "@tanstack/react-router";
import type { ComponentPropsWithRef } from "react";

import { settingsRail } from "./settings-rail.stylex.ts";
import { sectionLabels } from "./settings-sections.ts";
import type { AppSettingsSection } from "./settings-sections.ts";

// An App's settings sections as Grasp's own Settings list theirs: one
// under the other in a column of their own at the stage's start, the
// whole height of the card and a hairline from the open section, as Code
// and Data split it; an icon and a name each, the open one on a soft fill.
// Where the settings are too narrow for a column beside them (the
// `settings` container, app-settings.tsx), the same links stand in one
// row over them, a hairline under it, that scrolls sideways. Each is an
// address: in the App's workspace it keeps the chat, the environment and
// the preview's width it was opened with; on the settings page, the
// section alone.

const COARSE = media.pointerCoarse;
const ring = `${size.ringWidth} solid ${colors.ring}`;

const sectionIcons: Record<AppSettingsSection, IconData> = {
  general: SettingsIcon,
  sharing: UsersIcon,
  history: ClockIcon,
  connections: CableIcon,
  webhooks: LinkIcon,
};

const styles = stylex.create({
  // Its own column, or its own row: it stays where it is while the section
  // scrolls, and scrolls itself where its links outgrow it.
  rail: {
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: 0,
    overflowY: { default: "visible", [settingsRail.beside]: "auto" },
    paddingBlock: space[3],
    paddingInline: { default: space[6], [settingsRail.beside]: space[3] },
    borderInlineEndWidth: size.hairline,
    borderInlineEndStyle: { default: "none", [settingsRail.beside]: "solid" },
    borderInlineEndColor: colors.border,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: { default: "solid", [settingsRail.beside]: "none" },
    borderBlockEndColor: colors.border,
  },
  // A row that scrolls sideways, or the list beside the settings. Room
  // round the links for their focus rings, given back by the margin, so
  // the first link starts where the settings do.
  list: {
    display: "flex",
    flexDirection: { default: "row", [settingsRail.beside]: "column" },
    gap: { default: space[1], [settingsRail.beside]: size.sidebarRowGap },
    minWidth: 0,
    margin: `calc(-1 * ${space[1]})`,
    padding: space[1],
    overflowX: { default: "auto", [settingsRail.beside]: "visible" },
    listStyle: "none",
  },
  item: { display: "flex", flexShrink: 0 },
  // As a row of Grasp's sidebar stands: its height, its room and its
  // corners; the words regular, the open one's medium.
  link: {
    display: "flex",
    alignItems: "center",
    flexGrow: 1,
    gap: size.sidebarIconGap,
    boxSizing: "border-box",
    minWidth: 0,
    height: { default: size.sidebarMenuButtonHeight, [COARSE]: size.tapTarget },
    paddingInline: size.sidebarRowInline,
    borderWidth: { default: 0, [media.forcedColors]: size.hairline },
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: radius.sidebarRowRadius,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": {
        default: null,
        [media.hover]: `color-mix(in oklab, ${colors.foreground} 4%, transparent)`,
      },
    },
    color: {
      default: colors.mutedForeground,
      ":hover": { default: null, [media.hover]: colors.foreground },
    },
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    textDecorationLine: "none",
    whiteSpace: "nowrap",
    WebkitTapHighlightColor: "transparent",
    outline: { default: "none", ":focus-visible": ring },
    outlineOffset: size.ringOffset,
    transitionProperty: "background-color, color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  open: {
    backgroundColor: {
      default: `color-mix(in oklab, ${colors.foreground} 7%, transparent)`,
      ":hover": `color-mix(in oklab, ${colors.foreground} 7%, transparent)`,
    },
    color: { default: colors.foreground, ":hover": colors.foreground },
    fontWeight: font.weightMedium,
    // Forced colours draw no fill: the open one is edged.
    borderColor: { default: "transparent", [media.forcedColors]: "Highlight" },
  },
  // Its words end in an ellipsis before the list's edge.
  label: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
});

interface SectionAnchorProps extends Omit<
  ComponentPropsWithRef<"a">,
  "className" | "style" | "aria-current"
> {
  section: AppSettingsSection;
  /** The section open now (`aria-current="page"`). */
  current: boolean;
}

/** A section's link: its icon and its name; `current` alone says it is open. */
const SectionAnchor = ({ section, current, ...props }: SectionAnchorProps) => {
  const { i18n } = useLingui();
  return (
    <a
      {...props}
      aria-current={current ? "page" : undefined}
      {...stylex.props(styles.link, current && styles.open)}
    >
      <Icon icon={sectionIcons[section]} />
      <span {...stylex.props(styles.label)}>
        {i18n._(sectionLabels[section])}
      </span>
    </a>
  );
};

const SectionLink = createLink(SectionAnchor);

/** The sections `sections` of the App `app`, the one open `section`, `within` its workspace or its settings page. */
export const SettingsRail = ({
  app,
  sections,
  section,
  within,
}: {
  app: string;
  sections: readonly AppSettingsSection[];
  section: AppSettingsSection;
  within: "workspace" | "page";
}) => {
  const { t } = useLingui();
  return (
    <nav aria-label={t`Settings sections`} {...stylex.props(styles.rail)}>
      <ul {...stylex.props(styles.list)}>
        {sections.map((each) => (
          <li key={each} {...stylex.props(styles.item)}>
            {within === "workspace" ? (
              <SectionLink
                current={each === section}
                params={{ app }}
                replace
                search={(held) => ({
                  chat: held.chat,
                  env: held.env,
                  width: held.width,
                  view: "settings",
                  section: each,
                })}
                section={each}
                to="/apps/$app"
              />
            ) : (
              <SectionLink
                current={each === section}
                params={{ app }}
                replace
                search={{ section: each }}
                section={each}
                to="/apps/$app/settings"
              />
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
};
