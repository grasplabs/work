import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";

import { PillTabs } from "../frame/pill-tabs.tsx";
import type { PillTab } from "../frame/pill-tabs.tsx";

// The tabs of the Agents overview and of an agent's page, on their own:
// the addresses that name them and the overview's waiting tabs come with
// the app (routes' validateSearch and pendingComponent), the pages don't.

/** The overview's tabs, by the names its address carries. */
export const agentsTabs = ["mine", "organization"] as const;
export type AgentsTab = (typeof agentsTabs)[number];

/** The tab an address names; none for any other. */
export const agentsTabOf = (value: unknown): AgentsTab | undefined =>
  agentsTabs.find((tab) => tab === value);

/** An agent's tabs, by the names its address carries. */
export const agentTabs = [
  "overview",
  "instructions",
  "access",
  "schedule",
] as const;
export type AgentTab = (typeof agentTabs)[number];

/** The tab an address names; Overview for any other. */
export const agentTabOf = (value: unknown): AgentTab =>
  agentTabs.find((tab) => tab === value) ?? "overview";

const noop = (): void => {
  // Waiting state: tabs are shown in place while the page loads.
};

/** The pill tab row (and optional active panel), shared by the loaded page and its skeleton. */
export const AgentsPillTabs = ({
  value,
  onChange,
  organizationCount,
  children,
  style,
}: {
  value: AgentsTab;
  onChange: (tab: AgentsTab) => void;
  organizationCount?: number;
  children?: ReactNode;
  style?: LayoutStyle;
}) => {
  const { t } = useLingui();
  const counted = organizationCount !== undefined && organizationCount > 0;
  const tabs: readonly PillTab<AgentsTab>[] = [
    { value: "mine", label: t`My agents` },
    {
      value: "organization",
      label: t`Organization`,
      count: counted ? organizationCount : undefined,
      ariaLabel: counted
        ? plural(organizationCount, {
            one: "Organization, # agent",
            other: "Organization, # agents",
          })
        : undefined,
    },
  ];
  return (
    <PillTabs
      label={t`Agents`}
      onChange={onChange}
      style={style}
      tabs={tabs}
      value={value}
    >
      {children}
    </PillTabs>
  );
};

/**
 * An admin's pill tabs before the agents arrive, in their place over the skeleton's cards: on the
 * tab the address names, else Organization, which always holds the company's first agent.
 */
export const AgentTabsWaiting = ({ tab }: { tab: AgentsTab | undefined }) => (
  <AgentsPillTabs onChange={noop} value={tab ?? "organization"} />
);
