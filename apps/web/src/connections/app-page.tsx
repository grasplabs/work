import type { BrainConnectedSource } from "@grasp-os/shared/brain-sources";
import type { CatalogTool, ConnectorToolView } from "@grasp-os/shared/connect";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ConnectionWorkflows } from "@grasp-os/shared/workflows";
import { Button } from "@grasp-os/ui/components/button";
import { toast } from "@grasp-os/ui/components/toast";
import { ArrowLeftIcon, Icon, SparklesIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import type { ReactNode } from "react";

import { PartNotLoaded } from "../frame/part-not-loaded.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useAppActions } from "./app-actions.tsx";
import { useAppOf } from "./app-of.tsx";
import type { AppState, AppToolChoice } from "./app/model.ts";
import { AppPage } from "./app/page.tsx";
import { StateWord } from "./app/parts.tsx";
import { useAppIntegrationWords } from "./app/words.ts";
import { membersConnect, waitsForAdmin } from "./connect-dialog.tsx";
import type { PageAudiences } from "./connection-audience.tsx";
import {
  AccountActions,
  StoppedNotice,
  stoppedBesideWorking,
} from "./connection-list.tsx";
import { useConnectionTools } from "./connection-tools.tsx";
import { ConnectorHero, useAskAbout } from "./connector-hero.tsx";
import { ConnectorFacts, useConnectorMeta } from "./connector-information.tsx";
import { FollowLinks } from "./follow-links.tsx";
import type { Integration } from "./integrations.ts";
import {
  allowedOf,
  changeableConnectionOf,
  toolRules,
  withChoices,
} from "./tool-choices.ts";
import { useChange } from "./use-change.ts";

// An app's own page, as its app page (app/page.tsx) draws it, in one column
// and two views. Its overview (no `?tab=`): its head with where it comes
// from, what it reaches and how it stands, and what can be done to it (Try
// now starts a question in the chat, its name a mention token); three
// questions to ask of it on a wash of its colour (connector-hero.tsx); what
// it is for, the workflows that use it and a strip of its few facts
// (connector-information.tsx). The sidebar and the crumbs lead back to
// Connectors, so the column has no way back of its own. Its settings
// (`?tab=settings`, from Settings in the head), under the way back to the
// overview: a row for each account (who connected it and when, who can use it, where
// it stands, where one reached through the company network goes, and
// signing in again and disconnecting from its own buttons), what Grasp may
// do with each group of its tools, and under them what the host adds. An admin changes what Grasp
// may do in a shared Composio connection (GRA-993): each change goes to
// core at once with what the page showed (connect refuses it when that
// changed meanwhile, and the page is read again), and the last tool
// allowed can't be taken away (disconnect instead). Everyone else reads
// it. A connector's or a suite's tools are chosen on each connection, and
// blocked over all of them, in the same card (connection-tools.tsx).

const styles = stylex.create({
  // The way back, its arrow on the column's start.
  back: { justifySelf: "start", marginInlineStart: `calc(-1 * ${space["2"]})` },
});

/** Try now, where it works and the chat is on the page: its name in the chat's box, a token to go on from. */
const TryNow = ({ integration }: { integration: Integration }) => {
  const { t } = useLingui();
  const askAbout = useAskAbout(integration);
  const works = integration.connections.some(
    ({ status }) => status === "active"
  );
  if (askAbout === undefined || !works) {
    return null;
  }
  return (
    <Button
      onClick={() => {
        askAbout("");
      }}
      size="sm"
    >
      <Icon icon={SparklesIcon} />
      {t`Try now`}
    </Button>
  );
};

/** The line under an app's name: its facts, then how its connection stands, dot-separated. */
const ConnectorMetaLine = ({
  integration,
  state,
}: {
  integration: Integration;
  /** How this person's connection stands; none when there is none. */
  state: AppState | undefined;
}) => {
  const words = useAppIntegrationWords();
  const metaOf = useConnectorMeta();
  return (
    <>
      {metaOf(integration).map((fact, index) => (
        <Fragment key={fact}>
          {index > 0 ? <span aria-hidden="true">·</span> : null}
          <span>{fact}</span>
        </Fragment>
      ))}
      {state === undefined ? null : (
        <>
          <span aria-hidden="true">·</span>
          <StateWord state={state} words={words} />
        </>
      )}
    </>
  );
};

/** Settings in the overview's head: the settings view, the rest of the address kept. */
const settingsLink = (words: ReactNode) => (
  <Link
    from="/connectors/$integration"
    search={(last) => ({ ...last, tab: "settings" as const })}
    to="."
  >
    {words}
  </Link>
);

/** The link to its settings where they have something to show, as the head's does: offering it, its accounts or its tools. */
const settingsLinkOf = (
  integration: Integration,
  offers: boolean,
  tools: readonly unknown[] | undefined
): typeof settingsLink | undefined =>
  offers || integration.connections.length > 0 || tools !== undefined
    ? settingsLink
    : undefined;

/** Over the settings view: the way back to the app's overview. */
const BackToOverview = ({ name }: { name: string }) => {
  const { t } = useLingui();
  return (
    <Button asChild size="xs" style={styles.back} variant="ghost">
      <Link
        from="/connectors/$integration"
        search={(last) => ({ ...last, tab: undefined })}
        to="."
      >
        <Icon icon={ArrowLeftIcon} />
        {t`Back to ${name}`}
      </Link>
    </Button>
  );
};

/** One app's page, its actions' dialogs beside it. */
export const IntegrationAppPage = ({
  integration,
  identity,
  view,
  tools,
  uses,
  blockable,
  audiences,
  brain,
  notices,
  children,
}: {
  integration: Integration;
  identity: Identity;
  /** Its overview, or its settings alone. */
  view: "overview" | "settings";
  /** The read of its tools; none for an app the catalog doesn't list. */
  tools: Loaded<CatalogTool[]> | undefined;
  /** A connector's or a suite's tools as its admin blocks them; none for anyone else. */
  blockable: Loaded<ConnectorToolView[]> | undefined;
  /** The shared connections' audiences, read once for the page. */
  audiences: PageAudiences;
  /** Which workflows use each connection, once read. */
  uses: Loaded<ConnectionWorkflows[]> | undefined;
  /** What the Brain keeps of the shared connections this person may read, once read; none if it can't be. */
  brain?: readonly BrainConnectedSource[] | undefined;
  /** Why the page can't say all it would, in either view. */
  notices?: ReactNode;
  /** What the settings view shows under its own sections: each connection's access. */
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  const words = useAppIntegrationWords();
  const appOf = useAppOf(identity);
  const { busy, change } = useChange();
  // The connection a change of tools goes to: its tools are the ones shown.
  const changeable = changeableConnectionOf(integration, identity);
  const app = appOf(integration, {
    size: "lg",
    tools: tools?.state === "ready" ? tools.data : undefined,
    uses: uses?.state === "ready" ? uses.data : undefined,
    toolsOf: changeable,
  });
  // A connector's or a suite's: each connection's choices, in the card.
  const chosen = useConnectionTools({
    integration,
    identity,
    blockable,
    audiences,
  });
  // In the catalog's order, as the card shows them before anything is
  // picked, so the groups keep their places from one connection to the
  // next; a tool the catalog doesn't list goes last.
  const rank = new Map((app.tools ?? []).map(({ id }, index) => [id, index]));
  const rankOf = (id: string): number => rank.get(id) ?? rank.size;
  const shown =
    chosen?.tools === undefined
      ? app
      : {
          ...app,
          tools: chosen.tools.toSorted((a, b) => rankOf(a.id) - rankOf(b.id)),
          chosen: true,
        };
  const { actions, dialogs } = useAppActions({
    integration,
    identity,
    uses: uses?.state === "ready" ? uses.data : undefined,
    accountRows: true,
  });
  // Each account row's own Sign in again and Disconnect, so their dialogs
  // grow from them.
  const rowActions = new Map(
    integration.connections.map((connection) => [
      connection.id,
      <AccountActions
        connection={connection}
        identity={identity}
        integration={integration}
        key={connection.id}
      />,
    ])
  );
  // A row's line under its account: where one reached through the company
  // network goes, and for a stopped one beside one of the same account that
  // works, that it can be disconnected now.
  const rowNotes = new Map(
    integration.connections.flatMap((connection) => {
      const address = connection.companyNetwork;
      const stopped = stoppedBesideWorking(connection, integration, identity);
      if (address === undefined && !stopped) {
        return [];
      }
      return [
        [
          connection.id,
          <Fragment key={connection.id}>
            {address === undefined
              ? null
              : t`Reached through your company network at ${address}.`}
            {address !== undefined && stopped ? " " : null}
            {stopped ? (
              <StoppedNotice
                connection={connection}
                integration={integration}
              />
            ) : null}
          </Fragment>,
        ],
      ];
    })
  );
  const changeTools = async (
    changes: readonly { id: string; choice: AppToolChoice }[]
  ): Promise<void> => {
    if (changeable === undefined || busy) {
      return;
    }
    const allowed = allowedOf(changeable);
    const next = withChoices(
      allowed,
      changes,
      tools?.state === "ready" ? tools.data : []
    );
    if (
      JSON.stringify(toolRules(next)) === JSON.stringify(toolRules(allowed))
    ) {
      return;
    }
    if (next.length === 0) {
      toast.error(
        t`A connection allows at least one tool. Disconnect it instead.`
      );
      return;
    }
    await change(
      async (session) => {
        await session.connections.changeTools({
          connectionId: changeable.id,
          tools: toolRules(next),
          // What this page shows: a change since makes it refused, and the
          // page is read again (`useChange`).
          expected: toolRules(allowed),
        });
      },
      (reason) => {
        toast.error(reason);
      }
    );
  };
  // Whether the app is offered: the organization's admins choose.
  const offers = integration.listed && isAdmin(identity.role);
  const changeOffered = (offered: boolean): void => {
    if (busy) {
      return;
    }
    void change(
      async (session) => {
        await session.connections.setOffered(
          integration.source,
          integration.id,
          offered
        );
      },
      (reason) => {
        toast.error(reason);
      }
    );
  };
  return (
    <FollowLinks>
      <AppPage
        about={
          <ConnectorFacts
            brain={brain}
            integration={integration}
            settingsLink={settingsLinkOf(integration, offers, shown.tools)}
            tools={shown.tools}
          />
        }
        back={<BackToOverview name={integration.name} />}
        notices={
          <>
            {/* Used by shows only what uses it: a read that failed says so. */}
            {view === "overview" && uses !== undefined ? (
              <PartNotLoaded page={uses} what={words.usedBy} />
            ) : null}
            {notices}
          </>
        }
        settingsLink={settingsLink}
        view={view}
        hero={<ConnectorHero integration={integration} />}
        meta={
          <ConnectorMetaLine
            integration={integration}
            state={app.connection?.state}
          />
        }
        primary={<TryNow integration={integration} />}
        app={shown}
        editable={
          chosen === undefined
            ? changeable !== undefined && !busy
            : chosen.editable
        }
        onToolsChange={
          chosen === undefined ? changeTools : chosen.onToolsChange
        }
        {...(chosen === undefined
          ? {}
          : {
              toolsHead: chosen.head,
              toolsNotes: chosen.notes,
              toolsOf: chosen.of,
              onBlock: chosen.onBlock,
            })}
        {...actions}
        accountActions={(row) => rowActions.get(row.id ?? "")}
        accountNote={(row) => rowNotes.get(row.id ?? "")}
        member={waitsForAdmin(integration, identity)}
        {...(offers
          ? {
              offered: integration.offered,
              onOfferedChange: changeOffered,
              membersConnect: membersConnect(integration),
            }
          : {})}
        // Core keeps at least one tool allowed on a toolkit's connection.
        requiresOneTool={integration.source === "composio"}
      >
        {children}
      </AppPage>
      {dialogs}
    </FollowLinks>
  );
};
