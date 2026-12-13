import type { Agent, AgentDetails } from "@grasp-os/shared/agents";
import type { Member } from "@grasp-os/shared/members";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { CalmPage } from "../frame/calm-page.tsx";
import { pageText } from "../frame/page-text.ts";
import { AgentCard, agentCardStyles, NewAgentCard } from "./agent-card.tsx";
import { EmptyAgents } from "./agent-empty.tsx";
import { wakesOn } from "./agent-facts.tsx";
import { OfferedAgents } from "./agent-share.tsx";
import { AgentsOff } from "./agents-off.tsx";
import { CardGlances } from "./card-gaze.tsx";
import { paletteOf } from "./orb/palette.ts";
import { weekOf } from "./schedule-read.ts";
import { AgentsPillTabs } from "./tabs.tsx";
import type { AgentsTab } from "./tabs.tsx";

// A person's own agents are private. Admins also get the company's agents under
// Organization. The tab lives in the address, and each card opens the agent's page.
// AgentsOff explains why the schedules here are settings and agents don't answer yet.

const styles = stylex.create({
  // The person's own and the company's, a group each.
  groups: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["7"],
  },
  group: { display: "grid", gap: space["4"] },
});

/** Show a configured rhythm, never a promise that a wake-up will fire. */
const useStatus = () => {
  const { t } = useLingui();
  return (agent: Agent | AgentDetails): string | undefined => {
    if (agent.state === "paused") {
      return t`Paused`;
    }
    if (!("wakes" in agent)) {
      return undefined;
    }
    if (agent.settings?.audience.who === "nobody") {
      return t`Not shared yet`;
    }
    const active = wakesOn(agent.wakes);
    const scheduled = active.length;
    if (scheduled === 0) {
      return undefined;
    }
    const [only] = active;
    const week =
      scheduled === 1 && only !== undefined ? weekOf(only.cron) : undefined;
    if (week !== undefined) {
      const { days, hour, minute } = week;
      const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
      if (days.every(Boolean)) {
        return t`Every day at ${time}`;
      }
      if (days.every((on, index) => on === index < 5)) {
        return t`Every weekday at ${time}`;
      }
      if (days.filter(Boolean).length === 1) {
        return [
          t`Every Monday`,
          t`Every Tuesday`,
          t`Every Wednesday`,
          t`Every Thursday`,
          t`Every Friday`,
          t`Every Saturday`,
          t`Every Sunday`,
        ][days.indexOf(true)];
      }
    }
    return plural(scheduled, { one: "# schedule", other: "# schedules" });
  };
};

/** A group of agents' cards, New agent first where the person may make one here (or disabled with why). */
const AgentGrid = ({
  agents,
  scope,
  createLine,
  disabledReason,
}: {
  agents: readonly (Agent | AgentDetails)[];
  scope: AgentsTab;
  createLine: string | undefined;
  disabledReason?: string | undefined;
}) => {
  const { t } = useLingui();
  const statusOf = useStatus();
  return (
    <ul
      aria-label={scope === "mine" ? t`Your agents` : t`Agents`}
      {...stylex.props(agentCardStyles.grid)}
    >
      {createLine === undefined ? null : (
        <li data-slot="agent-new" {...stylex.props(agentCardStyles.item)}>
          <NewAgentCard
            disabledReason={disabledReason}
            line={createLine}
            title={t`New agent`}
          />
        </li>
      )}
      {agents.map((agent) => (
        <li key={agent.id} {...stylex.props(agentCardStyles.item)}>
          <AgentCard
            id={agent.id}
            name={agent.name}
            job={agent.job || t`No job written yet`}
            palette={paletteOf(agent)}
            paused={agent.state === "paused"}
            status={statusOf(agent)}
          />
        </li>
      ))}
    </ul>
  );
};

/**
 * An admin's agents under their two tabs, the chosen one's shown: their own (`mine`) under My
 * agents, and every agent of the company with what an admin keeps of it (`company`) under
 * Organization.
 */
const AgentTabs = ({
  mine,
  agents,
  company,
  makes,
  ownDisabledReason,
  tab,
  onTab,
}: {
  mine: readonly Agent[];
  agents: readonly AgentDetails[];
  company: ReactNode;
  /** New agent first under Organization. */
  makes: boolean;
  /** Why personal agents are turned off under My agents, or undefined when enabled. */
  ownDisabledReason: string | undefined;
  tab: AgentsTab;
  onTab: (tab: AgentsTab) => void;
}) => {
  const { t } = useLingui();
  // Both tabs open the same setup. An admin chooses the audience there.
  const createLine = t`Choose who can use the agent.`;
  const panel =
    tab === "mine" ? (
      <AgentGrid
        agents={mine}
        createLine={createLine}
        disabledReason={ownDisabledReason}
        scope="mine"
      />
    ) : (
      <div {...stylex.props(styles.groups)}>
        <AgentGrid
          agents={agents}
          scope="organization"
          createLine={makes ? createLine : undefined}
        />
        {company}
      </div>
    );
  return (
    <AgentsPillTabs
      onChange={onTab}
      organizationCount={agents.length}
      value={tab}
    >
      <CardGlances>{panel}</CardGlances>
    </AgentsPillTabs>
  );
};

/**
 * The Agents page's body: the person's `own` agents, and for an admin every agent of the company
 * (`managed`), under the `tab` the address names.
 */
export const AgentsOverview = ({
  managed,
  own,
  makes,
  makesOwn,
  offered,
  tab,
  onTab,
}: {
  managed: readonly AgentDetails[] | undefined;
  /** The person's own agents, which nobody else sees. */
  own: readonly Agent[];
  /** Whether the person may make an agent for the company: its admins. */
  makes: boolean;
  /** Whether the person may make one of their own: anyone of the company, while the company lets them. */
  makesOwn: boolean;
  /** For admins: the agents people offered the company, and who they are. */
  offered?: { agents: readonly Agent[]; people: readonly Member[] } | undefined;
  /** The tab the address names. Without one, pending offers on an otherwise empty page come first. */
  tab: AgentsTab | undefined;
  /** Puts the tab chosen in the address. */
  onTab: (tab: AgentsTab) => void;
}) => {
  const { t } = useLingui();
  let ownDisabledReason: string | undefined;
  if (!makesOwn) {
    ownDisabledReason = makes
      ? t`Personal agents are off. Turn on in Settings › Workspace.`
      : t`Personal agents are turned off.`;
  }
  // Pending offers need an admin's decision. An explicit tab still wins.
  const hasOffers = (offered?.agents.length ?? 0) > 0;
  const selected =
    tab ?? (own.length === 0 && hasOffers ? "organization" : "mine");
  if (
    own.length === 0 &&
    (selected !== "organization" || managed === undefined)
  ) {
    return (
      <CalmPage>
        <EmptyAgents
          canCreate={makesOwn || makes}
          disabledReason={ownDisabledReason}
          organization={(managed?.length ?? 0) > 0 || hasOffers}
        />
      </CalmPage>
    );
  }
  const company =
    offered === undefined ? null : (
      <OfferedAgents offered={offered.agents} people={offered.people} />
    );
  return (
    <CalmPage>
      <div {...stylex.props(pageText.text)}>
        <AgentsOff />
        {/* Nothing at the header's end: New agent is the grid's first card. */}
        <PageHeader title={t`Agents`} />
        {managed === undefined ? (
          <section {...stylex.props(styles.group)}>
            <SectionHeader
              description={t`Only you see and ask these.`}
              size="sm"
              title={t`Yours`}
            />
            <CardGlances>
              <AgentGrid
                agents={own}
                createLine={t`Set it up just for you.`}
                disabledReason={ownDisabledReason}
                scope="mine"
              />
            </CardGlances>
          </section>
        ) : (
          <AgentTabs
            agents={managed}
            company={company}
            makes={makes}
            mine={own}
            onTab={onTab}
            ownDisabledReason={ownDisabledReason}
            tab={selected}
          />
        )}
      </div>
    </CalmPage>
  );
};
