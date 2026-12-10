import type { BrainConnectedSource } from "@grasp-os/shared/brain-sources";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { formatDate, formatList } from "../format.ts";
import type { AppTool } from "./app/model.ts";
import { PageSection } from "./app/page.tsx";
import { useAppIntegrationWords } from "./app/words.ts";
import { groupLabel } from "./groups.ts";
import { connectsPersonally } from "./integrations.ts";
import type { Integration } from "./integrations.ts";

// What a connector's page says of it, as facts on two columns (Information): what it can do, what
// it reaches, its kind, who connects it, what the Brain keeps of it, where it comes from and where
// it signs people in, and to an admin whether it is offered. Then one quiet paragraph on how Grasp
// uses it, in plain words.

const styles = stylex.create({
  list: {
    display: "grid",
    gridTemplateColumns: {
      default: "10rem minmax(0, 1fr)",
      [media.maxSm]: "minmax(0, 1fr)",
    },
    columnGap: space["6"],
    rowGap: { default: space["3"], [media.maxSm]: space["1"] },
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  // A fact: its term and value stand in the list's own two columns.
  row: { display: "contents" },
  term: { margin: 0, color: colors.mutedForeground },
  value: {
    margin: 0,
    minWidth: 0,
    color: colors.foreground,
    overflowWrap: "anywhere",
    marginBlockEnd: { default: 0, [media.maxSm]: space["2"] },
  },
  quiet: { color: colors.mutedForeground },
  trust: {
    margin: 0,
    marginBlockStart: space["2"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    textWrap: "pretty",
  },
});

/** What its tools can do, and how many read and change; before they are read, how many it has. */
const Capabilities = ({
  tools,
  toolCount,
}: {
  tools: readonly AppTool[] | undefined;
  toolCount: number | undefined;
}) => {
  const { t } = useLingui();
  const words = useAppIntegrationWords();
  if (tools === undefined || tools.length === 0) {
    return toolCount === undefined
      ? t`Shown once it is connected`
      : words.tools(toolCount);
  }
  const reads = tools.filter(({ kind }) => kind === "read").length;
  const writes = tools.length - reads;
  let can = t({
    message: "Reads and changes",
    context: "what an app's tools can do",
  });
  if (writes === 0) {
    can = t({ message: "Reads only", context: "what an app's tools can do" });
  } else if (reads === 0) {
    can = t({ message: "Changes only", context: "what an app's tools can do" });
  }
  return (
    <>
      {can}
      <span {...stylex.props(styles.quiet)}>
        {" · "}
        {words.counts(reads, writes)}
      </span>
    </>
  );
};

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
    const date = formatDate(
      kept
        .map(({ lastReadAt }) => lastReadAt)
        .toSorted()
        .at(-1) ?? ""
    );
    return t`${plural(records, { one: `# record, last read ${date}`, other: `# records, last read ${date}` })}`;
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

/** The facts about a connector, and how Grasp uses it. */
export const ConnectorInformation = ({
  integration,
  identity,
  tools,
  brain,
}: {
  integration: Integration;
  identity: Identity;
  /** Its tools, once read. */
  tools: readonly AppTool[] | undefined;
  /** What the Brain keeps of the shared connections this person may read; none until read, or if it can't be. */
  brain: readonly BrainConnectedSource[] | undefined;
}) => {
  const { t, i18n } = useLingui();
  const syncOf = useBrainSync();
  const sourceOf = useSourceWord();
  const app = integration.name;
  const facts: { term: string; value: ReactNode }[] = [
    {
      term: t`Capabilities`,
      value: <Capabilities tools={tools} toolCount={integration.toolCount} />,
    },
    ...(integration.products === undefined
      ? []
      : [{ term: t`Includes`, value: formatList(integration.products) }]),
    { term: t`Category`, value: i18n._(groupLabel[integration.group]) },
    {
      term: t({ message: "Scope", context: "who an app's connection is for" }),
      value: connectsPersonally(integration)
        ? t`For yourself, or for the whole company`
        : t`For the whole company, connected by an admin`,
    },
    ...(brain === undefined
      ? []
      : [{ term: t`Brain sync`, value: syncOf(integration, brain) }]),
    { term: t`Source`, value: sourceOf(integration) },
    ...(integration.signInHost === undefined
      ? []
      : [{ term: t`Sign-in at`, value: integration.signInHost }]),
    ...(isAdmin(identity.role) && integration.listed
      ? [
          {
            term: t({
              message: "Status",
              context: "whether an app is offered",
            }),
            value: integration.offered
              ? t`Offered to everyone in your organization`
              : t`Hidden from members`,
          },
        ]
      : []),
  ];
  return (
    <PageSection title={t`Information`}>
      <dl {...stylex.props(styles.list)}>
        {facts.map(({ term, value }) => (
          <div key={term} {...stylex.props(styles.row)}>
            <dt {...stylex.props(styles.term)}>{term}</dt>
            <dd {...stylex.props(styles.value)}>{value}</dd>
          </div>
        ))}
      </dl>
      <p {...stylex.props(styles.trust)}>
        {t`Grasp uses ${app} only through the tools allowed under Settings, and only as far as the account connected may go. Tools set to Read run without asking; the person in the chat confirms every change. Disconnecting an account stops Grasp's use of it at once.`}
      </p>
    </PageSection>
  );
};
