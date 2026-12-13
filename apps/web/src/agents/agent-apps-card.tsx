import { agentAppOf } from "@grasp-os/shared/agents";
import type { Agent, AgentApp } from "@grasp-os/shared/agents";
import type { CatalogEntry } from "@grasp-os/shared/connect";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Field } from "@grasp-os/ui/components/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { matchedDescriptionOf } from "../connections/descriptions.ts";
import { integrationKey } from "../connections/integrations.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import type { Session } from "../core.ts";

// An agent's apps (core's agent-app-access.ts), in its Apps dialog:
// the apps it may use, which whoever manages it takes off or adds by
// hand. An agent with none listed uses any app its kinds of work allow,
// as before agents had apps; with some, only those. A Section card of
// Items, as the agent's documents are: a row per app, the apps its job
// and instructions point to, and the app to add at its foot.

/** At most this many apps are suggested. */
const suggestedMost = 3;

/** An agent's apps and the apps the company offers, as its page reads them. */
export interface AgentAppsShown {
  apps: readonly AgentApp[] | undefined;
  offered: readonly Offered[];
  /** The apps connected now, by their catalog id: a suggestion says whether one needs connecting. */
  connected?: readonly string[];
}

/** What a page change asks of core, then the page read again. */
/**
 * A change asked of core, then the page read again; whether it was made.
 * Why it wasn't goes under the page's header, or to `report` (a dialog's
 * own line, where the person is looking).
 */
type Change = (
  action: (session: Session) => Promise<unknown>,
  report?: (why: string) => void
) => Promise<boolean>;

/** An app the company offers, as the catalog has it. */
type Offered = Pick<
  CatalogEntry,
  "source" | "id" | "name" | "categories" | "description" | "logo"
>;

const wordBreak = /[^\p{L}\p{N}]+/u;

/** A word long enough to point anywhere: "the" or "and" would match too much. */
const shortest = 4;

/** The words of `text`, lowercase, long enough to mean something. */
const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(wordBreak)
    .filter((word) => word.length >= shortest);

/** How well `app` suits the words; 0 when none of them points to it. */
const scoreOf = (app: Offered, words: readonly string[]): number => {
  const about = [app.id, app.name, ...app.categories, matchedDescriptionOf(app)]
    .join(" ")
    .toLowerCase();
  return words.filter((word) => about.includes(word)).length;
};

const styles = stylex.create({
  // The picker beside its Add: as wide as the row leaves it, up to the control column.
  pick: { flexGrow: 1, minWidth: "12rem", maxWidth: size.fieldControlColumn },
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "flex-end",
    gap: space["2"],
    paddingInline: space["4"],
    paddingBlock: space["3"],
  },
});

/** The Apps card: `agent`'s apps, and the ways to change them. */
const AgentApps = ({
  agent,
  apps,
  offered,
  editable,
  can,
  change,
  connected,
  told,
}: {
  agent: Agent;
  /** Its apps; undefined where core didn't say. */
  apps: readonly AgentApp[] | undefined;
  /** The apps the company offers, which it can be given. */
  offered: readonly Offered[];
  /** The apps connected now, by their catalog id. */
  connected: readonly string[];
  /** Its instructions as they are saved, which its suggestions read. */
  told: string;
  /** Whether the person may change it at all. */
  editable: boolean;
  /** Whether they may now: not while a change is on its way to core. */
  can: boolean;
  change: Change;
}) => {
  const { t } = useLingui();
  const whereFrom = (each: AgentApp): string => {
    if (each.state === "removed") {
      return t`Taken off`;
    }
    return each.source === "instructions"
      ? t`Added from its instructions`
      : t`Added by hand`;
  };
  const [picked, setPicked] = useState("");
  const { name } = agent;
  const on = new Set(
    (apps ?? []).filter(({ state }) => state === "on").map(({ app }) => app)
  );
  // Core limits it once it has any row, one taken off included.
  const limitWords = (): string => {
    if ((apps ?? []).length === 0) {
      return t`${name} may use any app its kinds of work allow. Give it apps, and it uses only those.`;
    }
    return on.size === 0
      ? t`${name} may use no app: each was taken off. Give one back, or add one.`
      : t`${name} uses only these apps, as far as its kinds of work allow.`;
  };
  const addable = offered.filter(
    ({ source, id }) => !on.has(agentAppOf(source, id))
  );
  // The apps its job, name and instructions point to and it hasn't got,
  // the best first (Ruben, 21 November: "you need to connect this").
  const pickReason = picked === "" ? t`Choose an app` : undefined;
  const words = wordsOf(`${agent.name} ${agent.job} ${told}`);
  const suggested = addable
    .map((app) => ({ app, score: scoreOf(app, words) }))
    .filter(({ score }) => score > 0)
    .toSorted((a, b) => b.score - a.score)
    .slice(0, suggestedMost)
    .map(({ app }) => app);
  const set = (app: string, next: boolean): void => {
    void change(async (session) => {
      await session.connections.setAgentApp(agent.id, app, next);
    });
  };
  return (
    <>
      {apps === undefined ? null : (
        <Text size="sm" color="muted">
          {limitWords()}
        </Text>
      )}
      {apps === undefined ? (
        <Empty size="sm" variant="destructive">
          <EmptyHeader>
            <EmptyMedia />
            <EmptyTitle />
            <EmptyDescription>{t`Its apps couldn't be loaded. Reload the page.`}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}
      {apps === undefined || apps.length === 0 ? null : (
        <ItemGroup separated aria-label={t`Apps`}>
          {apps.map((each) => {
            const app = each.name;
            return (
              <Item key={each.app} size="sm">
                <ItemContent>
                  <ItemTitle>{app}</ItemTitle>
                  <ItemDescription>{whereFrom(each)}</ItemDescription>
                </ItemContent>
                {editable ? (
                  <ItemActions>
                    <Button
                      aria-label={
                        each.state === "on"
                          ? t`Take ${app} off`
                          : t`Give ${app} back`
                      }
                      disabled={!can}
                      focusableWhenDisabled
                      tooltip={can ? undefined : t`Saving…`}
                      onClick={() => {
                        set(each.app, each.state !== "on");
                      }}
                      size="sm"
                      variant="ghost"
                    >
                      {each.state === "on" ? t`Take off` : t`Give back`}
                    </Button>
                  </ItemActions>
                ) : null}
              </Item>
            );
          })}
        </ItemGroup>
      )}
      {editable && suggested.length > 0 ? (
        <ItemGroup separated aria-label={t`Suggested apps`}>
          {suggested.map((app) => {
            const linked = connected.includes(app.id);
            const appName = app.name;
            return (
              <Item key={agentAppOf(app.source, app.id)} size="sm">
                <ItemMedia align="center">
                  <ProviderMark id={app.id} logo={app.logo} name={app.name} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{appName}</ItemTitle>
                  <ItemDescription>
                    {linked
                      ? t`Suggested for ${name}`
                      : t`Suggested for ${name}: connect it first`}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  {linked ? (
                    <Button
                      aria-label={t`Add ${appName}`}
                      disabled={!can}
                      focusableWhenDisabled
                      tooltip={can ? undefined : t`Saving…`}
                      onClick={() => {
                        set(agentAppOf(app.source, app.id), true);
                      }}
                      size="sm"
                      variant="outline"
                    >
                      <Icon icon={PlusIcon} />
                      {t`Add`}
                    </Button>
                  ) : (
                    <Button
                      asChild
                      aria-label={t`Connect ${appName}`}
                      size="sm"
                      variant="outline"
                    >
                      <Link
                        params={{
                          integration: integrationKey(app.source, app.id),
                        }}
                        to="/connectors/$integration"
                      >
                        {t`Connect`}
                      </Link>
                    </Button>
                  )}
                </ItemActions>
              </Item>
            );
          })}
        </ItemGroup>
      ) : null}
      {editable && apps !== undefined ? (
        <div {...stylex.props(styles.foot)}>
          <Field disabled={!can || addable.length === 0} style={styles.pick}>
            <Select
              items={addable.map(({ source, id, name: appName }) => ({
                value: agentAppOf(source, id),
                label: appName,
              }))}
              onValueChange={(value) => {
                setPicked(value ?? "");
              }}
              value={picked === "" ? null : picked}
            >
              <SelectTrigger aria-label={t`An app to give ${name}`} size="sm">
                <SelectValue placeholder={t`Choose an app`} />
              </SelectTrigger>
              <SelectContent />
            </Select>
          </Field>
          <Button
            disabled={!can || picked === ""}
            focusableWhenDisabled
            tooltip={can ? pickReason : t`Saving…`}
            onClick={() => {
              set(picked, true);
              setPicked("");
            }}
            size="sm"
            variant="ghost"
          >
            {t`Add`}
          </Button>
        </div>
      ) : null}
    </>
  );
};

/**
 * The Apps card of an agent's page: none for the company's first agent,
 * whose apps are the company's (Access).
 */
export const AgentAppsPanel = ({
  agent,
  apps,
  first,
  editable,
  can,
  change,
  told,
}: {
  agent: Agent;
  apps: AgentAppsShown | undefined;
  /** Its instructions as saved, which its suggestions read. */
  told: string;
  first: boolean;
  editable: boolean;
  can: boolean;
  change: Change;
}) =>
  first ? null : (
    <AgentApps
      agent={agent}
      apps={apps?.apps}
      can={can}
      change={change}
      editable={editable}
      connected={apps?.connected ?? []}
      offered={apps?.offered ?? []}
      told={told}
    />
  );
