import { firstAgentId } from "@grasp-os/shared/agents";
import type {
  Agent,
  AgentDetails,
  AgentSettings,
  AgentUsage,
  AgentWake,
} from "@grasp-os/shared/agents";
import type { Member } from "@grasp-os/shared/members";
import type { StephenReach } from "@grasp-os/shared/stephen-reach";
import { AppShellPage } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import { Tabs, TabsContent } from "@grasp-os/ui/components/tabs";
import { Icon, PlusIcon, UserSparklesIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { modelName } from "../chat/composer.tsx";
import { formatDollars } from "../format.ts";
import { pageText } from "../frame/page-text.ts";
import { AgentCard, agentCardStyles } from "./agent-card.tsx";
import type { AgentCardFact } from "./agent-card.tsx";
import { nextWakeAt, useAudienceLine, wakesOn } from "./agent-facts.tsx";
import { OfferedAgents } from "./agent-share.tsx";
import { AgentStart } from "./agent-start.tsx";
import { AgentsOff } from "./agents-off.tsx";
import { lookOf } from "./figure/look.ts";
import { AgentTabList, agentsTabOf } from "./tabs.tsx";
import type { AgentsTab } from "./tabs.tsx";

// The Agents page: the agents as portraits, on the library's AgentCard: the agent's own light on the
// page's ground, its name in the serif with its job under it, its figure (in the shape and palette
// it was given, figure/) large and cropped by the card's corner, and whom it answers as a pill at
// its foot. The whole card is one link. A paused agent sleeps, and says so.
//
// Agents don't answer in chats or chat apps yet: the page says so at its top (agents-off.tsx), and
// nothing on it leads to a chat. A person's own agents (`connections.ownAgents`), which nobody else
// sees, each open their page. The company's admins also see every agent of the company
// (`connections.agents`), and its card opens its page; resting on one, or reaching it with the
// keys, grows three facts inside the card: whether it works on its own and when next, its model,
// and this month's use.
//
// An admin's agents stand under two tabs: My agents, their own agents and nobody else's, and
// Organization, every agent of the company, the company's first among them, with the agents people
// offered the company (agent-share.tsx) and people's own agents (own-agents-admin.tsx) under them.
// The tab is in the address (`?tab=`). Anyone else has only their own, and so no tabs.
//
// With no agent to show, who may make one starts from one calm block in the page's middle
// (agent-start.tsx): a picture of an agent taking form, New agent, and three starting points.
// Anyone else is told plainly there are none, with nothing to do.

/** What an admin's read adds to the agents: every agent, and what core keeps of each. */
export interface ManagedAgents {
  /** Every agent, the company's first one first, with its settings and wake-ups. */
  agents: readonly AgentDetails[];
  /** What each agent used of the models this month, by its ID; none where core didn't say. */
  usage: Readonly<Record<string, AgentUsage>>;
  teams: StephenReach["teams"];
}

const styles = stylex.create({
  // The person's own and the company's, a group each.
  groups: { display: "grid", gap: space["7"] },
  group: { display: "grid", gap: space["4"] },
  // The room between the tabs and the cards: with the tab panel's own 16px, the page gap (24px).
  tabsRoom: { marginBlockEnd: space["2"] },
});

/** What a card shows of one agent. */
interface Shown {
  id: string;
  name: string;
  job: string;
  /** The look it was given, as core keeps it. */
  face: string;
  /** Whether it answers, for one of the person's own; undefined for any other. */
  own?: Agent["state"];
  /** As an admin reads it; undefined for anyone else. */
  managed:
    | {
        state: Agent["state"];
        first: boolean;
        /** The model its turns use; null for the one its asker picks. */
        model: string | null;
        settings: AgentSettings | undefined;
        wakes: readonly AgentWake[];
        usage: AgentUsage | undefined;
      }
    | undefined;
}
type Managed = NonNullable<Shown["managed"]>;

/** The cards of the person's own agents, each opening its page. */
const ownShownOf = (own: readonly Agent[]): Shown[] =>
  own.map(({ id, name, job, face, state }) => ({
    id,
    name,
    job,
    face,
    own: state,
    managed: undefined,
  }));

/** The cards of the company's agents, every one, for an admin. */
const shownOf = (managed: ManagedAgents): Shown[] =>
  managed.agents.map((agent) => ({
    id: agent.id,
    name: agent.name,
    job: agent.job,
    face: agent.face,
    managed: {
      state: agent.state,
      first: agent.id === firstAgentId,
      model: agent.model,
      settings: agent.settings ?? undefined,
      wakes: agent.wakes,
      usage: managed.usage[agent.id],
    },
  }));

/** The wake-up that ran last, if any did. */
const lastRunOf = (wakes: readonly AgentWake[]): AgentWake | undefined =>
  wakes
    .filter(({ lastAt }) => lastAt !== null)
    .toSorted((a, b) => (b.lastAt ?? "").localeCompare(a.lastAt ?? ""))
    .at(0);

/** Whether a wake-up's last run failed: a paused or busy agent's skip is no failure, as its page says. */
const failed = (wake: AgentWake | undefined): boolean =>
  wake?.lastOutcome !== undefined &&
  wake.lastOutcome !== null &&
  wake.lastOutcome !== "started" &&
  wake.lastOutcome !== "agent.paused" &&
  wake.lastOutcome !== "agent.busy";

/** What a card says of an agent beyond its name and job. */
interface Facts {
  /** Whom it answers, as the pill at the card's foot; none where core didn't say. */
  audience: string | undefined;
  /** What grows inside the card: on its own, its model, this month. */
  details: AgentCardFact[];
  /** Its last run didn't start. */
  failed: boolean;
}

/**
 * What an admin's card says of an agent before it is opened. Whom it answers: everyone, its teams or
 * nobody yet, and nothing where core didn't say, never passed off as everyone. Then whether it works
 * on its own and when next, its model, and this month's use.
 */
const useFacts = (teams: StephenReach["teams"]) => {
  const { t, i18n } = useLingui();
  const audienceLine = useAudienceLine(teams);
  // Short enough for one line of the card: the day and the time.
  const moment = (iso: string): string =>
    new Intl.DateTimeFormat(i18n.locale, {
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso));
  return ({ settings, first, model, usage, wakes }: Managed): Facts => {
    let audience: string | undefined;
    if (first) {
      audience = t`Everyone`;
    } else if (settings !== undefined) {
      audience = audienceLine(settings.audience);
    }
    const scheduled = wakesOn(wakes).length;
    const next = nextWakeAt(wakes);
    let own = t`Only when asked`;
    if (next !== undefined) {
      own = moment(next);
    } else if (scheduled > 0) {
      own = plural(scheduled, { one: "# schedule", other: "# schedules" });
    }
    return {
      audience,
      details: [
        { key: t`On its own`, value: own },
        {
          key: t`Model`,
          value: model === null ? t`The asker's` : modelName(model),
        },
        // Left out where core didn't say what it used.
        ...(usage === undefined
          ? []
          : [{ key: t`This month`, value: formatDollars(usage.spent) }]),
      ],
      failed: failed(lastRunOf(wakes)),
    };
  };
};

/**
 * One agent's card. The whole card opens the agent's page, with whom it answers at its foot and,
 * for an admin, its details on hover and focus.
 */
const AgentPortrait = ({ shown, facts }: { shown: Shown; facts: Facts }) => {
  const { t } = useLingui();
  const { name } = shown;
  const job = shown.job === "" ? t`No job written yet` : shown.job;
  const look = lookOf(shown);
  const paused = (shown.managed?.state ?? shown.own) === "paused";
  return (
    <AgentCard
      audience={facts.audience}
      details={facts.details}
      headingLevel={2}
      job={job}
      look={look}
      name={name}
      paused={paused}
      opens={{ page: shown.id }}
      status={
        paused || facts.failed ? (
          <>
            {paused ? (
              <Badge size="sm" variant="default">
                {t`Paused`}
              </Badge>
            ) : null}
            {facts.failed ? (
              <Badge size="sm" variant="destructive">
                {t`Last run failed`}
              </Badge>
            ) : null}
          </>
        ) : undefined
      }
    />
  );
};

/** A group of agents' cards. */
const AgentGrid = ({
  agents,
  facts,
  label,
}: {
  agents: readonly Shown[];
  facts: (shown: Shown) => Facts;
  label: string;
}) => (
  <ul aria-label={label} {...stylex.props(agentCardStyles.grid)}>
    {agents.map((agent) => (
      <li key={agent.id}>
        <AgentPortrait facts={facts(agent)} shown={agent} />
      </li>
    ))}
  </ul>
);

/**
 * An admin's agents under their two tabs, the chosen one's shown: their own (`mine`) under My
 * agents, and every agent of the company with what an admin keeps of it (`company`) under
 * Organization.
 */
const AgentTabs = ({
  mine,
  makesOwn,
  agents,
  facts,
  company,
  tab,
  onTab,
}: {
  mine: readonly Shown[];
  /** Whether the person may make one of their own: then My agents starts them off when empty. */
  makesOwn: boolean;
  agents: readonly Shown[];
  facts: (shown: Shown) => Facts;
  company: ReactNode;
  tab: AgentsTab | undefined;
  onTab: (tab: AgentsTab) => void;
}) => {
  const { t } = useLingui();
  return (
    <Tabs
      onValueChange={(value) => {
        const chosen = agentsTabOf(value);
        if (chosen !== undefined) {
          onTab(chosen);
        }
      }}
      // With no tab in the address, My agents while there are any, else the company's.
      value={tab ?? (mine.length > 0 ? "mine" : "organization")}
    >
      <div {...stylex.props(styles.tabsRoom)}>
        <AgentTabList />
      </div>
      <TabsContent value="mine">
        {mine.length === 0 && makesOwn ? <AgentStart scope="own" /> : null}
        {mine.length === 0 && !makesOwn ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia illustration="nothing" />
              <EmptyDescription>
                {t`Agents only you can use stand here.`}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : null}
        {mine.length > 0 ? (
          <AgentGrid agents={mine} facts={facts} label={t`Your agents`} />
        ) : null}
      </TabsContent>
      <TabsContent value="organization">
        {/* Never empty: the company's first agent is always the organization's. */}
        <div {...stylex.props(styles.groups)}>
          <AgentGrid agents={agents} facts={facts} label={t`Agents`} />
          {company}
        </div>
      </TabsContent>
    </Tabs>
  );
};

/**
 * The page with no agent to show: who may make one starts from the centred block, for the company
 * where they see its agents (`company`), else of their own; anyone else is told there are none.
 */
const NoAgents = ({
  starts,
  company,
}: {
  starts: boolean;
  company: boolean;
}) => {
  const { t } = useLingui();
  return starts ? (
    <AgentStart scope={company ? "company" : "own"} />
  ) : (
    <Empty size="lg">
      <EmptyHeader>
        <EmptyMedia icon={UserSparklesIcon} />
        <EmptyTitle>{t`No agents yet`}</EmptyTitle>
      </EmptyHeader>
    </Empty>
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
  managed: ManagedAgents | undefined;
  /** The person's own agents, which nobody else sees. */
  own: readonly Agent[];
  /** Whether the person may make an agent for the company: its admins. */
  makes: boolean;
  /** Whether the person may make one of their own: anyone of the company, while the company lets them. */
  makesOwn: boolean;
  /** For admins: the agents people offered the company, and who they are. */
  offered?: { agents: readonly Agent[]; people: readonly Member[] } | undefined;
  /** The tab the address names; none shows the first with agents in it. */
  tab: AgentsTab | undefined;
  /** Puts the tab chosen in the address. */
  onTab: (tab: AgentsTab) => void;
}) => {
  const { t } = useLingui();
  const factsOf = useFacts(managed?.teams ?? []);
  const agents = managed === undefined ? [] : shownOf(managed);
  const mine = ownShownOf(own);
  // One of the person's own says at its foot that it is theirs alone.
  const facts = (shown: Shown): Facts =>
    shown.managed === undefined
      ? { audience: t`Just for me`, details: [], failed: false }
      : factsOf(shown.managed);
  const none = agents.length === 0 && mine.length === 0;
  const maker = makes || makesOwn;
  // One New agent a page: when empty, the centred start holds it.
  const newAgent =
    maker && !none ? (
      <Button asChild size="sm">
        <Link to="/agents/new">
          <Icon icon={PlusIcon} />
          {t`New agent`}
        </Link>
      </Button>
    ) : undefined;
  const company =
    offered === undefined ? null : (
      <OfferedAgents offered={offered.agents} people={offered.people} />
    );
  return (
    <AppShellPage>
      <div {...stylex.props(pageText.text)}>
        <AgentsOff />
        <PageHeader actions={newAgent} title={t`Agents`} />
        {none ? (
          <NoAgents company={managed !== undefined} starts={maker} />
        ) : null}
        {!none && managed !== undefined ? (
          <AgentTabs
            agents={agents}
            company={company}
            facts={facts}
            makesOwn={makesOwn}
            mine={mine}
            onTab={onTab}
            tab={tab}
          />
        ) : null}
        {!none && managed === undefined ? (
          <section {...stylex.props(styles.group)}>
            <SectionHeader
              description={t`Only you see and ask these.`}
              size="sm"
              title={t`Yours`}
            />
            <AgentGrid agents={mine} facts={facts} label={t`Your agents`} />
          </section>
        ) : null}
        {/* Without tabs, what an admin keeps of the company stands under the cards. */}
        {none || managed === undefined ? company : null}
      </div>
    </AppShellPage>
  );
};
