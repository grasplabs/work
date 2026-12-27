import type { BrainConnectedSource } from "@grasp-os/shared/brain-sources";
import { urlConnectorIdSchema } from "@grasp-os/shared/connectors";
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

import { formatDayMonth } from "../format.ts";
import type { AppTool } from "./app/model.ts";
import { standingOf } from "./app/permissions-model.ts";
import { allowsReads, asksFirst } from "./app/tools.ts";
import { useAppIntegrationWords } from "./app/words.ts";
import type { ChosenTools } from "./connection-tools.tsx";
import { groupLabel } from "./groups.ts";
import { connectsPersonally } from "./integrations.ts";
import type { Integration } from "./integrations.ts";

// What a connector's page says of it under what it is for: a quiet strip of the few facts that
// earn their place, each a muted icon, a small label and one line. How Grasp may use it (once it
// is connected, as its connection's choices stand), who connects it, what the Brain keeps of it
// and where it signs people in. What the head already says (where it comes from, its kind, what it
// is for) stays there, and what can be changed is in Settings.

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

/**
 * Where it comes from: a server an admin added by its address (its ID is
 * one no release takes), or else Grasp's own, a suite or a built-in serving
 * its vendor's MCP server.
 */
const useSourceWord = () => {
  const { t } = useLingui();
  return (integration: Integration): string => {
    if (
      integration.source === "connector" &&
      urlConnectorIdSchema.safeParse(integration.id).success
    ) {
      return t({
        message: "Custom MCP server",
        context: "where a connector comes from",
      });
    }
    return t({
      message: "Built-in",
      context: "where a connector comes from",
    });
  };
};

/**
 * Who its connections are for: how `userId` is connected where they are
 * (their own, the company's, or both), else how it can be connected.
 */
const useAccessWords = () => {
  const { t } = useLingui();
  return (integration: Integration, userId: string): string => {
    const own = integration.connections.some(
      ({ scope, ownerUserId }) => scope === "personal" && ownerUserId === userId
    );
    const shared = integration.connections.some(
      ({ scope }) => scope === "shared"
    );
    if (own) {
      return shared
        ? t`Personal and company-wide`
        : t`Personal, connected by you`;
    }
    if (shared || !connectsPersonally(integration)) {
      return t`Company-wide, connected by an admin`;
    }
    return t`Personal or company-wide`;
  };
};

/**
 * The facts the quiet line under a connector's name gives: where it comes
 * from, its kind, and the one region whose accounts it takes. What it
 * reaches is said once, in what it is for.
 */
export const useConnectorMeta = () => {
  const { i18n, t } = useLingui();
  const sourceOf = useSourceWord();
  return (integration: Integration): string[] => [
    sourceOf(integration),
    i18n._(groupLabel[integration.group]),
    ...(integration.region === undefined
      ? []
      : [
          { EU: t`EU accounts only`, US: t`US accounts only` }[
            integration.region
          ],
        ]),
  ];
};

/** The few facts about a connector worth a glance, in a strip under what it is for. */
export const ConnectorFacts = ({
  integration,
  tools,
  connected,
  chosen,
  brain,
  settingsLink,
  userId,
}: {
  integration: Integration;
  /** Its tools, once read: what they do, before it is connected. */
  tools: readonly AppTool[] | undefined;
  connected: boolean;
  /**
   * Once it is connected, the tools whose choices are the app's (its only
   * connection's), and how its list stands: none while they are read, null where each connection
   * has its own, or they aren't shown here.
   */
  chosen: ChosenTools | null | undefined;
  /** What the Brain keeps of the shared connections this person may read; none until read, or if it can't be. */
  brain: readonly BrainConnectedSource[] | undefined;
  /** A link to its settings, around the words given; none where this person has none to open. */
  settingsLink: ((words: ReactNode) => ReactNode) | undefined;
  /** Who reads it: their own connection is told from anyone else's. */
  userId: string;
}) => {
  const { t } = useLingui();
  const words = useAppIntegrationWords();
  const syncOf = useBrainSync();
  const accessOf = useAccessWords();
  const listed = tools ?? [];
  const readsOnly = listed.length > 0 && !listed.some(asksFirst);
  const asksAlways = listed.length > 0 && listed.every(asksFirst);
  // What runs on its own and what asks first, of tools of which some ask.
  const asksLine = (of: readonly AppTool[], reads: boolean): string => {
    if (of.some((tool) => tool.paid === true)) {
      return reads
        ? t`Reads run on their own · changes and anything that costs money ask first`
        : t`Changes and anything that costs money ask first`;
    }
    return reads
      ? t`Reads run on their own · changes ask first`
      : t`Changes ask first`;
  };
  // A connection's tools as they stand: none can be chosen where every one
  // is blocked for the company or of a kind turned off, as its Settings say,
  // and there is nothing to choose while its list isn't read, or holds
  // none Grasp runs.
  const permissionsOf = ({ list, tools: stand }: ChosenTools): string => {
    if (list !== "read") {
      return t`Tools not loaded yet`;
    }
    if (stand.length === 0) {
      return t`No tools Grasp can use`;
    }
    if (stand.every((tool) => tool.unavailable !== undefined)) {
      return stand.every((tool) => tool.unavailable === "blocked")
        ? words.blockedWord
        : words.unavailableWord;
    }
    return {
      ask: asksLine(stand, allowsReads(stand)),
      read: t`Reads only, and they run on their own`,
      off: t`Off · nothing is allowed yet`,
    }[standingOf("choose", stand).posture];
  };
  // Before it is connected, what its tools do; then how the connection's
  // tools stand, as its Settings set them, where they are the app's.
  let permissions = readsOnly
    ? t`Reads only, and they run on their own`
    : asksLine(listed, !asksAlways);
  if (connected) {
    // Nothing while they are read: never one word, then another.
    if (chosen === undefined) {
      permissions = "";
    } else {
      permissions =
        chosen === null ? words.eachConnection : permissionsOf(chosen);
    }
  }
  const facts: { term: string; icon: IconData; value: ReactNode }[] = [
    {
      term: t({
        message: "Permissions",
        context: "what Grasp may do with an app",
      }),
      icon: SlidersHorizontalIcon,
      value: (
        <>
          <span>{permissions}</span>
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
      value: accessOf(integration, userId),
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
