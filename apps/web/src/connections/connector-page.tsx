import type { BrainConnectedSource } from "@grasp-os/shared/brain-sources";
import type { CatalogTool } from "@grasp-os/shared/connector-catalog";
import type { ConnectorTools } from "@grasp-os/shared/connector-tools";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ConnectorSkill } from "@grasp-os/shared/skills";
import type { ConnectionWorkflows } from "@grasp-os/shared/workflows";
import { AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemSeparator,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { toast } from "@grasp-os/ui/components/toast";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import type { ReactNode } from "react";

import type { Loaded } from "../core/load-from-core.tsx";
import { formatDate } from "../format.ts";
import { BackPill } from "../frame/back-pill.tsx";
import { PageBanner } from "../frame/page-banner.tsx";
import { PartNotLoaded } from "../frame/part-not-loaded.tsx";
import { useSavedSwitch } from "../hooks/use-saved-switch.ts";
import { membersConnect, waitsForAdmin } from "./connect-dialog.tsx";
import type { PageAudiences } from "./connection-audience.tsx";
import {
  AccountActions,
  DisconnectDialog,
  mayDisconnect,
  StoppedNotice,
  stoppedBesideWorking,
} from "./connection-list.tsx";
import { useConnectionTools } from "./connection-tools.tsx";
import { useConnectorActions } from "./connector-actions.tsx";
import { useConnectorDetails } from "./connector-details.tsx";
import { isTurnedOff } from "./connector-facts.ts";
import { ConnectorHero } from "./connector-hero.tsx";
import { ConnectorFacts, useConnectorMeta } from "./connector-information.tsx";
import { ConnectedButton } from "./connector-page/connected-button.tsx";
import { ConnectorLayout } from "./connector-page/layout.tsx";
import type {
  ConnectorDetails,
  ConnectorState,
} from "./connector-page/model.ts";
import {
  headSaysAdminConnects,
  needingLine,
  StateWord,
} from "./connector-page/parts.tsx";
import type { ConnectorActions } from "./connector-page/parts.tsx";
import { ConnectorSkills } from "./connector-page/skills.tsx";
import { useConnectorWords } from "./connector-page/words.ts";
import { connectionLabel } from "./connectors.ts";
import type { Connector } from "./connectors.ts";
import type { PageChoices } from "./tool-choice-reads.ts";
import { useChange } from "./use-change.ts";

// An app's own page, as its app page (connections/connector-page/layout.tsx)
// draws it, in one column and two views. Its overview (no `?tab=`): its head
// with where it comes from, what it reaches and any warning state, or that it
// is turned off, and its actions (when healthy and not turned off, a green
// Connected pill that morphs to Disconnect on hover/focus when this person may
// disconnect); three questions to ask of it on a wash of its colour
// (connector-hero.tsx); what it is for, the workflows that use it and
// a strip of its few facts (connector-information.tsx). The sidebar leads back to
// Connectors, so the column has no way back of its own. Its settings
// (`?tab=settings`, from Settings in the head), under the way back to the
// overview: a row for each account (who connected it and when, whose it is, where
// it stands, where one reached through the company network goes, and
// signing in again and disconnecting from its own buttons), what Grasp may
// do with each group of its tools, and under them what the host adds. A
// connector's or a suite's tools are chosen on each connection, and
// blocked over all of them, in the same card (connection-tools.tsx).

const styles = stylex.create({
  // The way back, its arrow on the column's start.
  back: { justifySelf: "start", marginInlineStart: `calc(-1 * ${space["3"]})` },
});

/** A short discriminator for an account when several share the same name, owner and date. */
const shortIdOf = (id: string, siblings: readonly string[]): string => {
  const short = id.length > 8 ? id.slice(-6) : id;
  const collides = siblings.some(
    (other) =>
      other !== id && (other.length > 8 ? other.slice(-6) : other) === short
  );
  return collides ? id : short;
};

/**
 * Connected status pill in the head when every connection works: a calm green pill for people who
 * cannot disconnect, and an interactive Connected → Disconnect button when they can (opening the
 * confirmation dialog directly for one removable account, or a chooser first when there are several).
 */
const ConnectedControl = ({
  connector,
  identity,
  state,
}: {
  connector: Connector;
  identity: Identity;
  state: ConnectorState | undefined;
}) => {
  const { t } = useLingui();
  const words = useConnectorWords();
  const [picking, setPicking] = useState(false);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const removable =
    state === "works"
      ? connector.connections.filter((each) => mayDisconnect(each, identity))
      : [];
  const chosen =
    chosenId === null ? undefined : removable.find(({ id }) => id === chosenId);
  const chooserOpen = picking && removable.length > 1;
  if (picking && removable.length <= 1) {
    setPicking(false);
  }
  if (chosenId !== null && chosen === undefined) {
    setChosenId(null);
  }
  if (state !== "works") {
    return null;
  }
  const [first] = removable;
  if (first === undefined) {
    return (
      <ConnectedButton
        connectedLabel={words.works}
        disconnectLabel={words.disconnect}
      />
    );
  }
  // Describe each removable account with who connected it, when and its scope, adding a short
  // unique discriminator whenever multiple unnamed accounts share the same owner and date.
  const entries = removable.map((connection) => {
    const base = connectionLabel(connection, connector);
    const title = connection.accountName ?? connector.name;
    const by =
      connection.connectedBy === identity.userId
        ? t`You`
        : (connection.connectedByName ?? t`Someone no longer here`);
    const on = formatDate(connection.createdAt);
    const scope =
      connection.scope === "shared" ? t`For the company` : words.forYou;
    const when = `${by}, ${on}`;
    return { connection, base, title, when, scope };
  });
  const baseCounts = new Map<string, number>();
  const whenCounts = new Map<string, string[]>();
  for (const each of entries) {
    baseCounts.set(each.base, (baseCounts.get(each.base) ?? 0) + 1);
    const key = `${each.base}\0${each.when}`;
    const ids = whenCounts.get(key) ?? [];
    ids.push(each.connection.id);
    whenCounts.set(key, ids);
  }
  const described = new Map(
    entries.map((each) => {
      const sameBase = (baseCounts.get(each.base) ?? 0) > 1;
      const tiedIds = whenCounts.get(`${each.base}\0${each.when}`) ?? [];
      const tag =
        sameBase && tiedIds.length > 1
          ? shortIdOf(each.connection.id, tiedIds)
          : undefined;
      let distinctLabel = each.base;
      if (sameBase) {
        distinctLabel =
          tag === undefined
            ? `${each.base} (${each.when})`
            : `${each.base} (${each.when} · ${tag})`;
      }
      const detail =
        tag === undefined
          ? `${each.when} · ${each.scope}`
          : `${each.when} · ${each.scope} · ${tag}`;
      return [
        each.connection.id,
        {
          connection: each.connection,
          title: tag === undefined ? each.title : `${each.title} (${tag})`,
          detail,
          label: distinctLabel,
        },
      ];
    })
  );
  const chosenEntry =
    chosen === undefined ? undefined : described.get(chosen.id);
  return (
    <>
      <ConnectedButton
        actionAriaLabel={t({
          message: `${ph({ state: words.works })}. ${ph({ action: words.disconnect })}`,
          comment:
            "Accessible name of the Connected button that disconnects on press: its current state and its action.",
        })}
        connectedLabel={words.works}
        disconnectLabel={words.disconnect}
        onDisconnect={() => {
          if (removable.length === 1) {
            setChosenId(first.id);
          } else {
            setPicking(true);
          }
        }}
      />
      {removable.length > 1 ? (
        <Dialog onOpenChange={setPicking} open={chooserOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {t`Disconnect ${ph({ label: connector.name })}`}
              </DialogTitle>
              <DialogDescription>
                {t`Choose which account to disconnect.`}
              </DialogDescription>
            </DialogHeader>
            <DialogBody>
              <ItemGroup aria-label={words.connectedAccounts(removable.length)}>
                {removable.map((connection, index) => {
                  const row = described.get(connection.id);
                  if (row === undefined) {
                    return null;
                  }
                  return (
                    <Fragment key={connection.id}>
                      {index > 0 ? <ItemSeparator /> : null}
                      <Item size="xs">
                        <ItemContent>
                          <ItemTitle>{row.title}</ItemTitle>
                          <ItemDescription>{row.detail}</ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <Button
                            aria-label={t`Disconnect ${ph({ label: row.label })}`}
                            onClick={() => {
                              setPicking(false);
                              setChosenId(connection.id);
                            }}
                            size="sm"
                            variant="outline"
                          >
                            {words.disconnect}
                          </Button>
                        </ItemActions>
                      </Item>
                    </Fragment>
                  );
                })}
              </ItemGroup>
            </DialogBody>
            <DialogFooter>
              <DialogClose>{words.close}</DialogClose>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {chosenEntry === undefined ? null : (
        <DisconnectDialog
          connection={chosenEntry.connection}
          label={chosenEntry.label}
          last={!connector.listed && connector.connections.length === 1}
          onOpenChange={(open) => {
            if (!open) {
              setChosenId(null);
            }
          }}
          open
        />
      )}
    </>
  );
};

/**
 * The line under an app's name: its facts, plus any attention state (healthy "Connected" lives in
 * the head action pill). Where an account needs someone beside one that works, which one and how it
 * stands, in the words its row in the settings says. Turned off, that alone, however they stand.
 */
const ConnectorMetaLine = ({
  connector,
  details,
}: {
  connector: Connector;
  details: ConnectorDetails;
}) => {
  const words = useConnectorWords();
  const metaOf = useConnectorMeta();
  const state = details.connection?.state;
  const off = isTurnedOff(connector);
  const showState = state !== undefined && (off || state !== "works");
  return (
    <>
      {metaOf(connector).map((fact, index) => (
        <Fragment key={fact}>
          {index > 0 ? <span aria-hidden="true">·</span> : null}
          <span>{fact}</span>
        </Fragment>
      ))}
      {showState ? (
        <>
          <span aria-hidden="true">·</span>
          <StateWord
            label={off ? words.turnedOff : needingLine(details, words)}
            state={off ? undefined : state}
            words={words}
          />
        </>
      ) : null}
    </>
  );
};

/** Settings in the overview's head: the settings view, the rest of the address kept. */
const settingsLink = (words: ReactNode) => (
  <Link
    from="/connectors/$connector"
    search={(last) => ({ ...last, tab: "settings" as const })}
    to="."
  >
    {words}
  </Link>
);

/** The link to its settings where they have something to show, as the head's does: offering it, its accounts or its tools. */
const settingsLinkOf = (
  connector: Connector,
  offers: boolean,
  tools: readonly unknown[] | undefined
): typeof settingsLink | undefined =>
  offers || connector.connections.length > 0 || tools !== undefined
    ? settingsLink
    : undefined;

/** Over the settings view: the way back to the app's overview. */
const BackToOverview = ({ name }: { name: string }) => {
  const { t } = useLingui();
  return (
    <BackPill
      label={t`Back to ${name}`}
      render={(words) => (
        <Link
          from="/connectors/$connector"
          search={(last) => ({ ...last, tab: undefined })}
          to="."
        >
          {words}
        </Link>
      )}
      style={styles.back}
    />
  );
};

/**
 * Whether the page's notice says that an admin connects it. A member
 * waiting for an admin reads it once in each view: in the overview's head
 * where it says so (`headSaysAdminConnects`), else here, where the head
 * would say it, or where the app waits for the client the company
 * registers at its vendor, which it does however many accounts it has, a
 * release having moved them.
 */
const noticeSaysAdminConnects = (
  connector: Connector,
  details: ConnectorDetails,
  actions: ConnectorActions,
  view: "overview" | "settings"
): boolean => {
  if (actions.member !== true) {
    return false;
  }
  return headSaysAdminConnects(details, actions)
    ? view === "settings"
    : connector.companyClient === "needed";
};

/** One app's page, its actions' dialogs beside it. */
export const ConnectorPage = ({
  connector,
  identity,
  view,
  tools,
  uses,
  skills,
  blockable,
  audiences,
  pageChoices,
  brain,
  notices,
  children,
}: {
  connector: Connector;
  identity: Identity;
  /** Its overview, or its settings alone. */
  view: "overview" | "settings";
  /** The read of its tools; none for an app the catalog doesn't list. */
  tools: Loaded<CatalogTool[]> | undefined;
  /** A connector's or a suite's tools as its admin blocks them; none for anyone else. */
  blockable: Loaded<ConnectorTools> | undefined;
  /** The shared connections' audiences, read once for the page. */
  audiences: PageAudiences;
  /** Its connections' tool choices, read once for the page. */
  pageChoices: PageChoices;
  /** Which workflows use each connection, once read. */
  uses: Loaded<ConnectionWorkflows[]> | undefined;
  skills?: Loaded<ConnectorSkill[]> | undefined;
  /** What the Brain keeps of the shared connections this person may read, once read; none if it can't be. */
  brain?: readonly BrainConnectedSource[] | undefined;
  /** Why the page can't say all it would, in either view. */
  notices?: ReactNode;
  /** What the settings view shows under its own sections: each connection's access. */
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  const words = useConnectorWords();
  const detailsOf = useConnectorDetails(identity);
  const { busy, change } = useChange();
  const details = detailsOf(connector, {
    size: "lg",
    tools: tools?.state === "ready" ? tools.data : undefined,
    uses: uses?.state === "ready" ? uses.data : undefined,
  });
  // A connector's or a suite's: each connection's choices, in the card.
  const chosen = useConnectionTools({
    connector,
    identity,
    blockable,
    audiences,
    pageChoices,
  });
  const { onToolsChange, onBlock } = chosen;
  // In the catalog's order, as the card shows them before anything is
  // picked, so the groups keep their places from one connection to the
  // next; a tool the catalog doesn't list goes last.
  const rank = new Map(
    (details.tools ?? []).map(({ id }, index) => [id, index])
  );
  const rankOf = (id: string): number => rank.get(id) ?? rank.size;
  const shown =
    chosen.tools === undefined
      ? { ...details, companyDecides: chosen.companyDecides }
      : {
          ...details,
          tools: chosen.tools.toSorted((a, b) => rankOf(a.id) - rankOf(b.id)),
          chosen: true,
        };
  const { actions, dialogs } = useConnectorActions({
    connector,
    identity,
  });
  // Each account row's own Sign in again and Disconnect, so their dialogs
  // grow from them.
  const rowActions = new Map(
    connector.connections.map((connection) => [
      connection.id,
      <AccountActions
        connection={connection}
        identity={identity}
        connector={connector}
        key={connection.id}
      />,
    ])
  );
  // A row's line under its account: where one reached through the company
  // network goes, and for a stopped one beside one of the same account that
  // works, that it can be disconnected now.
  const rowNotes = new Map(
    connector.connections.flatMap((connection) => {
      const address = connection.companyNetwork;
      const stopped = stoppedBesideWorking(connection, connector, identity);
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
              <StoppedNotice connection={connection} connector={connector} />
            ) : null}
          </Fragment>,
        ],
      ];
    })
  );
  const member = waitsForAdmin(connector, identity);
  // Whether the app is offered: the organization's admins choose.
  const offers = connector.listed && isAdmin(identity.role);
  const offer = useSavedSwitch(
    connector.offered,
    async (offered) =>
      await change(
        async (session) => {
          await session.connections.setOffered(
            connector.source,
            connector.id,
            offered
          );
        },
        (reason) => {
          toast.error(reason);
        }
      )
  );
  return (
    <>
      <ConnectorLayout
        about={
          <>
            {skills?.state === "ready" && skills.data.length > 0 ? (
              <ConnectorSkills
                connector={connector}
                key={connector.key}
                skills={skills.data}
                usable={
                  !isTurnedOff(connector) &&
                  connector.connections.some(
                    ({ status }) => status === "active"
                  )
                }
              />
            ) : null}
            <ConnectorFacts
              brain={brain}
              chosen={chosen.overview}
              connected={details.connection !== undefined}
              connector={connector}
              settingsLink={settingsLinkOf(connector, offers, shown.tools)}
              tools={details.tools}
              userId={identity.userId}
            />
          </>
        }
        back={<BackToOverview name={connector.name} />}
        notices={
          <>
            {view === "overview" && skills !== undefined ? (
              <PartNotLoaded page={skills} what={t`Skills`} />
            ) : null}
            {/* Used by shows only what uses it: a read that failed says so. */}
            {view === "overview" && uses !== undefined ? (
              <PartNotLoaded page={uses} what={words.usedBy} />
            ) : null}
            <PageBanner
              cause={`connector-admin-connects:${connector.id}`}
              shows={noticeSaysAdminConnects(
                connector,
                shown,
                { ...actions, member },
                view
              )}
            >
              <AlertTitle>{t`An admin connects this for everyone.`}</AlertTitle>
            </PageBanner>
            {notices}
          </>
        }
        settingsLink={settingsLink}
        view={view}
        hero={<ConnectorHero connector={connector} />}
        meta={<ConnectorMetaLine details={details} connector={connector} />}
        primary={
          isTurnedOff(connector) ? undefined : (
            <ConnectedControl
              identity={identity}
              connector={connector}
              key={connector.key}
              state={details.connection?.state}
            />
          )
        }
        details={shown}
        editable={chosen.editable}
        onToolsChange={onToolsChange}
        toolsHead={chosen.head}
        toolsNotes={chosen.notes}
        toolsOf={chosen.of}
        onBlock={onBlock}
        {...actions}
        accountActions={(row) => rowActions.get(row.id ?? "")}
        accountNote={(row) => rowNotes.get(row.id ?? "")}
        member={member}
        {...(offers
          ? {
              offered: offer.checked,
              onOfferedChange: offer.onCheckedChange,
              offerBusy: busy,
              membersConnect: membersConnect(connector),
            }
          : {})}
      >
        {children}
      </ConnectorLayout>
      {dialogs}
    </>
  );
};
