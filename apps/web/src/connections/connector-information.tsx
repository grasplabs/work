import type { BrainConnectedSource } from "@grasp-os/shared/brain-sources";
import {
  BrainIcon,
  Icon,
  LockIcon,
  SlidersHorizontalIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { formatDayMonth, formatList } from "../format.ts";
import type { AppTool } from "./app/model.ts";
import { groupLabel } from "./groups.ts";
import { connectsPersonally } from "./integrations.ts";
import type { Integration } from "./integrations.ts";

// What a connector's page says of it under what it is for: a quiet strip of the few facts that
// earn their place, each a muted icon, a small label and one line. How Grasp may use it, who
// connects it, what the Brain keeps of it and where it signs people in. What the head already says
// (where it comes from, what it reaches) stays there, and what can be changed is in Settings.

const styles = stylex.create({
  // A crisp bordered grid with 1px internal hairlines: 2×2 for four facts, 3-across for three,
  // 2-across for two, so there is never an orphan cell floating on a second row.
  grid: {
    display: "grid",
    gap: sizes.hairline,
    margin: 0,
    overflow: "hidden",
    borderWidth: sizes.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.border,
    fontFamily: font.sans,
  },
  cols2: {
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [media.maxSm]: "minmax(0, 1fr)",
    },
  },
  cols3: {
    gridTemplateColumns: {
      default: "repeat(3, minmax(0, 1fr))",
      [media.maxSm]: "minmax(0, 1fr)",
    },
  },
  fact: {
    display: "grid",
    alignContent: "start",
    rowGap: space["2"],
    minWidth: 0,
    paddingBlock: space["4"],
    paddingInline: space["5"],
    backgroundColor: colors.card,
  },
  term: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: colors.mutedForeground,
  },
  icon: {
    display: "inline-grid",
    flexShrink: 0,
    width: sizes.iconSm,
    height: sizes.iconSm,
  },
  value: {
    display: "grid",
    rowGap: space["1"],
    margin: 0,
    minWidth: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    overflowWrap: "anywhere",
    textWrap: "pretty",
  },
  manage: {
    justifySelf: "start",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: { default: colors.info, [media.forcedColors]: "LinkText" },
    textDecorationLine: "underline",
    textDecorationThickness: sizes.linkUnderlineWidth,
    textUnderlineOffset: sizes.linkUnderlineOffset,
    textDecorationColor: {
      default: `color-mix(in oklch, ${colors.info} 55%, transparent)`,
      ":hover": colors.info,
      [media.forcedColors]: "LinkText",
    },
    transitionProperty: "text-decoration-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
});

/** What the Brain keeps of its connections this person may read: how much, and when it last read. */
const useBrainSync = () => {
  const { t } = useLingui();
  return (
    integration: Integration,
    sources: readonly BrainConnectedSource[]
  ): string => {
    const ids = new Set(integration.connections.map(({ id }) => id));
    const kept = sources.filter(({ connectionId }) => ids.has(connectionId));
    if (kept.length === 0) {
      return t({
        message: "Not synced",
        context: "what the Brain keeps of an app",
      });
    }
    const records = kept.reduce((sum, each) => sum + each.records, 0);
    if (records === 0) {
      return t`Connected, nothing kept yet`;
    }
    const date = formatDayMonth(
      kept
        .map(({ lastReadAt }) => lastReadAt)
        .toSorted()
        .at(-1) ?? ""
    );
    return t`${plural(records, { one: `# record · ${date}`, other: `# records · ${date}` })}`;
  };
};

/** Where it comes from: Grasp's own, a server an admin added by its address, or Composio's catalog. */
const useSourceWord = () => {
  const { t } = useLingui();
  return (integration: Integration): string => {
    if (integration.source === "native") {
      return t({
        message: "Built-in",
        context: "where a connector comes from",
      });
    }
    if (integration.source === "connector") {
      return t({
        message: "Custom MCP server",
        context: "where a connector comes from",
      });
    }
    // A product's name: never translated.
    return "Composio";
  };
};

/** The facts the quiet line under a connector's name gives: where it comes from, and what it reaches or its kind. */
export const useConnectorMeta = () => {
  const { i18n } = useLingui();
  const sourceOf = useSourceWord();
  return (integration: Integration): string[] => [
    sourceOf(integration),
    integration.products === undefined
      ? i18n._(groupLabel[integration.group])
      : formatList(integration.products),
  ];
};

/** The few facts about a connector worth a glance, in a strip under what it is for. */
export const ConnectorFacts = ({
  integration,
  tools,
  brain,
  settingsLink,
}: {
  integration: Integration;
  /** Its tools, once read. */
  tools: readonly AppTool[] | undefined;
  /** What the Brain keeps of the shared connections this person may read; none until read, or if it can't be. */
  brain: readonly BrainConnectedSource[] | undefined;
  /** A link to its settings, around the words given; none where this person has none to open. */
  settingsLink: ((words: ReactNode) => ReactNode) | undefined;
}) => {
  const { t } = useLingui();
  const syncOf = useBrainSync();
  const readsOnly =
    tools !== undefined &&
    tools.length > 0 &&
    tools.every(({ kind }) => kind === "read");
  const facts: { term: string; icon: IconData; value: ReactNode }[] = [
    {
      term: t({
        message: "Permissions",
        context: "what Grasp may do with an app",
      }),
      icon: SlidersHorizontalIcon,
      value: (
        <>
          <span>
            {readsOnly
              ? t`Reads only, and they run on their own`
              : t`Reads run on their own · changes ask first`}
          </span>
          {settingsLink === undefined ? null : (
            <span {...stylex.props(styles.manage)}>
              {settingsLink(t`Manage in Settings`)}
            </span>
          )}
        </>
      ),
    },
    {
      term: t({ message: "Access", context: "who an app's connection is for" }),
      icon: UsersIcon,
      value: connectsPersonally(integration)
        ? t`Personal or company-wide`
        : t`Company-wide, connected by an admin`,
    },
    ...(brain === undefined
      ? []
      : [
          {
            term: t`Brain sync`,
            icon: BrainIcon,
            value: syncOf(integration, brain),
          },
        ]),
    ...(integration.signInHost === undefined
      ? []
      : [
          {
            term: t({
              message: "Sign-in",
              context: "where an app signs people in",
            }),
            icon: LockIcon,
            value: integration.signInHost,
          },
        ]),
  ];
  return (
    <dl
      {...stylex.props(
        styles.grid,
        facts.length === 3 ? styles.cols3 : styles.cols2
      )}
    >
      {facts.map(({ term, icon, value }) => (
        <div key={term} {...stylex.props(styles.fact)}>
          <dt {...stylex.props(styles.term)}>
            <span {...stylex.props(styles.icon)}>
              <Icon icon={icon} />
            </span>
            {term}
          </dt>
          <dd {...stylex.props(styles.value)}>{value}</dd>
        </div>
      ))}
    </dl>
  );
};
