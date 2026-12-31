import { catalogGroups } from "@grasp-os/shared/connect-names";
import type { CatalogGroup } from "@grasp-os/shared/connect-names";
import { releaseNameSchema } from "@grasp-os/shared/connections";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ConnectionWorkflows } from "@grasp-os/shared/workflows";
import { AlertTitle } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Icon, LinkIcon, PlusIcon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Await, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useDeferredValue, useState } from "react";
import type { ReactNode } from "react";

import { AddConnector } from "../connections/add-connector.tsx";
import {
  ConnectedToast,
  returnedOf,
  startedWithReads,
} from "../connections/connected-toast.tsx";
import {
  ConnectorRow,
  ConnectorRows,
  ConnectorSection,
} from "../connections/connector-row.tsx";
import { knownOf, loadConnectors } from "../connections/connectors-data.ts";
import { ConnectorsSkeleton } from "../connections/connectors-skeleton.tsx";
import {
  connectsPersonally,
  connectorsOf,
  sectionsOf,
} from "../connections/connectors.ts";
import type {
  Connector,
  ConnectorSections,
} from "../connections/connectors.ts";
import { FindServer } from "../connections/find-server.tsx";
import { groupLabel } from "../connections/groups.ts";
import {
  AddButton,
  BackToAll,
  RequestButton,
  useOverviewTabs,
} from "../connections/overview-head.tsx";
import { overviewStyles } from "../connections/overview-styles.ts";
import { RecommendedConnectors } from "../connections/recommended-connectors.tsx";
import { recommendedOf } from "../connections/recommended.ts";
import { RequestConnectorDialog } from "../connections/request-connector-dialog.tsx";
import { RequestedConnectors } from "../connections/requested-connectors.tsx";
import { RevocationsByHand } from "../connections/revocations-by-hand.tsx";
import { SupportDetails, supportOf } from "../connections/support-details.tsx";
import {
  usePageChoices,
  useReadsAllowed,
} from "../connections/tool-choice-reads.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { connectionErrorMessage } from "../errors/connection-errors.ts";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import { PageBanner } from "../frame/page-banner.tsx";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { PartNotLoaded } from "../frame/part-not-loaded.tsx";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { useDrawn } from "../hooks/use-drawn.tsx";
import { EmptySoul } from "../souls/empty-soul.tsx";

// Connectors: what Grasp can reach, as one calm column. Its head holds the
// title, with the apps people asked for (an icon button that opens them,
// connections/requested-connectors.tsx), the search and Request app at its end
// (an admin's Add menu in its place: a custom MCP, or a request); under it the
// quiet pills that narrow it to what is connected, what the company connects,
// or what each person connects (`?show=`). Then what is connected (what needs
// someone first), the apps to connect first, each saying why
// (connections/recommended-connectors.tsx; Ruben's direction B, 20 Nov 2026),
// and each kind of app, a few of each, its title opening it whole (`?group=`,
// as the sidebar's kinds do, connections/connectors-sidebar.tsx). Every app is
// one row (connector-row.tsx, the skills library's): the row opens its own
// page, and an unconnected one's + opens the connect dialog. The search narrows
// every app. What an admin still has to revoke by hand stands above. Core's
// callback sends a flow that failed back here with `connectionError=<code>`,
// and one that worked with `connection=<id>` (and `approval=pending` where
// Grasp's app at the vendor still awaits an owner's approval).

/** Which apps the pills narrow the page to: all, or one of these. */
type Show = "connected" | "company" | "personal";

/** What the address holds. */
interface ConnectorsSearch {
  q?: string;
  /** One kind of app, all of it, in place of a few of each. */
  group?: CatalogGroup;
  /** What the pills narrow the overview to; all where unset. */
  show?: Show;
  connectionError?: string;
  /**
   * The release core runs, when core's callback named it beside a failed
   * flow: only as its fixed form has it, for support.
   */
  connectionRelease?: string;
  /** A connection a flow just made, when core sent it back here. */
  connection?: string;
  /** Grasp's app at the vendor still awaits an owner's approval (core's callback). */
  approval?: "pending";
}

/** How many apps are drawn at first, and with every step further down. */
const step = 80;

const styles = stylex.create({
  logoCredit: {
    justifySelf: "center",
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  // The room #2503's Empty kept round its words for the faint cards it
  // drew behind them (its `shape`), which Damsko's Empty doesn't draw
  // (registry gap of 24 Nov 2026): a band's 32px and the words' 20px.
  nothingFound: { marginBlock: `calc(${space["8"]} + ${space["5"]})` },
});

/** The search, in the address as it is typed. */
const Search = ({ q }: { q: string | undefined }) => {
  const { t } = useLingui();
  const navigate = useNavigate({ from: "/connectors/" });
  const [text, setText] = useState(q ?? "");
  // The search the address had when the box last followed it: a new one
  // from elsewhere (back) replaces what the box shows.
  const [followed, setFollowed] = useState(q);
  if (q !== followed) {
    setFollowed(q);
    if ((q ?? "") !== text.trim()) {
      setText(q ?? "");
    }
  }
  return (
    <InputGroup style={overviewStyles.search}>
      <InputGroupAddon>
        <Icon icon={SearchIcon} />
      </InputGroupAddon>
      <InputGroupInput
        aria-label={t`Search connectors`}
        onValueChange={(typed) => {
          setText(typed);
          void navigate({
            replace: true,
            search: (last) => ({
              ...last,
              q: typed.trim() === "" ? undefined : typed,
            }),
          });
        }}
        placeholder={t`Search connectors`}
        type="search"
        value={text}
      />
      <InputGroupClear aria-label={t`Clear search`} />
    </InputGroup>
  );
};

/** Whether the company has it, or connects it: shared with everyone, or only an admin connects it. */
const forCompany = (connector: Connector): boolean =>
  !connectsPersonally(connector) ||
  connector.connections.some(({ scope }) => scope === "shared");

/** Whether `show` keeps `connector`: every app, or what it narrows to. */
const showing = (show: Show | undefined, connector: Connector): boolean => {
  if (show === "connected") {
    return connector.connections.length > 0;
  }
  if (show === "company") {
    return forCompany(connector);
  }
  if (show === "personal") {
    return connectsPersonally(connector);
  }
  return true;
};

/** A run of rows, one per app, as one list named `label`; a kind's first few, with `group`. */
const Rows = ({
  connectors,
  label,
  group,
  uses,
}: {
  connectors: readonly Connector[];
  label: string;
  group?: CatalogGroup;
  uses?: readonly ConnectionWorkflows[] | undefined;
}) => {
  const { identity } = Route.useRouteContext();
  return (
    <ConnectorRows
      label={label}
      rows={connectors.map((connector) => ({
        key: connector.key,
        name: connector.name,
        row: (
          <ConnectorRow identity={identity} connector={connector} uses={uses} />
        ),
      }))}
      {...(group === undefined ? {} : { group })}
    />
  );
};

/** What is connected, every app this person can see, needing someone first. */
const Connected = ({
  sections,
  uses,
}: {
  sections: ConnectorSections;
  uses: readonly ConnectionWorkflows[] | undefined;
}) => {
  const { t } = useLingui();
  const shown = [...sections.lapsed, ...sections.connected, ...sections.unused];
  if (shown.length === 0) {
    return null;
  }
  const title = t({
    message: "Connected",
    context: "apps that are connected",
  });
  return (
    <ConnectorSection count={shown.length} title={title}>
      <Rows connectors={shown} label={title} uses={uses} />
    </ConnectorSection>
  );
};

/** A run of apps, the first `step` drawn and more as the reader nears its end. */
const Drawn = ({
  connectors,
  label,
}: {
  connectors: readonly Connector[];
  label: string;
}) => {
  const { drawn, mark } = useDrawn(connectors.length, step);
  return (
    <>
      <Rows connectors={connectors.slice(0, drawn)} label={label} />
      {mark}
    </>
  );
};

/**
 * Every kind of app, a few of each, its title and its last line opening it
 * whole. A kind with one app alone is no section of its own: those stand
 * together under one title, two to a line, rather than one a line each.
 */
const Kinds = ({
  others,
  recommended,
}: {
  others: readonly Connector[];
  /** The recommended apps' keys: they stand in their own run above. */
  recommended: ReadonlySet<string>;
}) => {
  const { t, i18n } = useLingui();
  const kinds = catalogGroups.map((group) => ({
    group,
    apps: others.filter(
      (connector) =>
        connector.group === group && !recommended.has(connector.key)
    ),
  }));
  const many = kinds.filter(({ apps }) => apps.length > 1);
  const alone = kinds.flatMap(({ apps }) => (apps.length === 1 ? apps : []));
  const rest = t({
    message: "More connectors",
    context: "connectors of kinds with one",
  });
  return (
    <>
      {many.map(({ group, apps }) => {
        const label = i18n._(groupLabel[group]);
        return (
          <ConnectorSection group={group} key={group} title={label}>
            <Rows group={group} connectors={apps} label={label} />
          </ConnectorSection>
        );
      })}
      {alone.length === 0 ? null : (
        <ConnectorSection title={rest}>
          <Rows connectors={alone} label={rest} />
        </ConnectorSection>
      )}
    </>
  );
};

/**
 * Every app nobody connected yet: every kind, a few of each; one kind's
 * rest; or, while someone searches, what else the search finds.
 */
const Others = ({
  others,
  recommended,
  group,
  q,
}: {
  others: readonly Connector[];
  recommended: ReadonlySet<string>;
  group: CatalogGroup | undefined;
  q: string | undefined;
}) => {
  const { t, i18n } = useLingui();
  if (others.length === 0) {
    return null;
  }
  if (q === undefined && group === undefined) {
    return <Kinds others={others} recommended={recommended} />;
  }
  const title =
    group === undefined
      ? t({
          message: "Search results",
          context: "apps a search found that can still be connected",
        })
      : i18n._(groupLabel[group]);
  return (
    <ConnectorSection count={others.length} title={title}>
      {/* Mounted anew for another search or kind, so it starts at its first apps again. */}
      <Drawn
        connectors={others}
        key={`${group ?? ""}·${q ?? ""}`}
        label={title}
      />
    </ConnectorSection>
  );
};

/**
 * The success toast for the connection a flow just made, once core sent
 * the browser back here with it. Only a connection the page lists: anyone
 * can put an ID in a link.
 */
const Returned = ({
  connection,
  pending,
  connectors,
}: {
  connection: string | undefined;
  pending: boolean;
  connectors: readonly Connector[];
}) => {
  const navigate = useNavigate({ from: "/connectors/" });
  const connectedTo =
    connection === undefined
      ? undefined
      : connectors.find((connector) =>
          connector.connections.some(({ id }) => id === connection)
        );
  // Only one that works, and "again" where it took a stopped one's place.
  const returned = returnedOf(connectedTo?.connections ?? [], connection);
  const pageChoices = usePageChoices("connectors");
  const reads = useReadsAllowed(
    pageChoices,
    startedWithReads(returned.connection, returned.again)
      ? returned.connection.id
      : undefined
  );
  return (
    <ConnectedToast
      again={returned.again}
      app={connectedTo?.name ?? ""}
      connection={returned.connection}
      pending={pending}
      reads={reads}
      onShown={() => {
        void navigate({
          replace: true,
          search: (last) => ({
            ...last,
            connection: undefined,
            approval: undefined,
          }),
        });
      }}
    />
  );
};

/** What the page must say before its tiles: a failed flow, revokes to make. */
const Notices = ({
  connectionError,
  support,
  connectors,
  toRevoke,
}: {
  connectionError: string | undefined;
  /** What core's callback named for support beside the failed flow. */
  support: Pick<ConnectorsSearch, "connectionRelease">;
  connectors: readonly Connector[];
  toRevoke: Parameters<typeof RevocationsByHand>[0]["toDos"];
}) => {
  const { identity } = Route.useRouteContext();
  const navigate = useNavigate({ from: "/connectors/" });
  return (
    <>
      {/* Closed, the failed flow leaves the address, so the next one shows. */}
      <PageBanner
        cause="connection-error"
        key={connectionError}
        onClose={() => {
          void navigate({
            replace: true,
            resetScroll: false,
            search: (last) => ({
              ...last,
              connectionError: undefined,
              connectionRelease: undefined,
            }),
          });
        }}
        shows={connectionError !== undefined}
        variant="destructive"
      >
        {connectionError === undefined ? null : (
          <AlertTitle>{connectionErrorMessage(connectionError)}</AlertTitle>
        )}
        {connectionError !== undefined && isAdmin(identity.role) ? (
          <SupportDetails
            {...supportOf({ release: support.connectionRelease })}
          />
        ) : null}
      </PageBanner>
      <RevocationsByHand
        nameOf={(provider) =>
          connectors.find(
            (each) => each.source === "native" && each.id === provider
          )?.name ?? provider
        }
        toDos={toRevoke}
      />
    </>
  );
};

/**
 * A search that finds nothing: say so, and offer to ask for the app, which
 * an admin adds. An admin can have Grasp look for the app's own server by
 * its website first (`find-server.tsx`).
 */
const NothingFound = ({
  admin,
  q,
  onRequest,
}: {
  admin: boolean;
  q: string | undefined;
  onRequest: () => void;
}) => {
  const { t } = useLingui();
  if (admin) {
    // Another search is for another app.
    return <FindServer key={q} onRequest={onRequest} q={q ?? ""} />;
  }
  return (
    <Empty style={styles.nothingFound}>
      <EmptyHeader>
        <EmptySoul mood="search" />
        <EmptyTitle>{t`No apps match your search`}</EmptyTitle>
        <EmptyDescription>
          {t`Ask for the app you need, and an admin can add it.`}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={onRequest} variant="outline">
          <Icon icon={PlusIcon} />
          {t`Request app`}
        </Button>
      </EmptyContent>
    </Empty>
  );
};

/** Connected, with nothing connected yet and nothing searched: say so, and lead to every app. */
const NothingConnected = ({ onAll }: { onAll: () => void }) => {
  const { t } = useLingui();
  return (
    <Empty style={styles.nothingFound}>
      <EmptyHeader>
        <EmptySoul mood="nothing" size="lg" />
        <EmptyTitle>{t`Nothing connected yet`}</EmptyTitle>
        <EmptyDescription>{t`Apps connected for you or your company show here.`}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={onAll} variant="outline">
          {t`See all connectors`}
        </Button>
      </EmptyContent>
    </Empty>
  );
};

/**
 * Where the page shows no app: on Connected with nothing searched, that
 * nothing is connected yet; else that nothing matches.
 */
const NothingShown = ({
  connectedTab,
  searched,
  q,
  onRequest,
}: {
  connectedTab: boolean;
  q: string | undefined;
  /** A search or a kind narrows the page. */
  searched: boolean;
  onRequest: () => void;
}) => {
  const { identity } = Route.useRouteContext();
  const navigate = useNavigate({ from: "/connectors/" });
  if (connectedTab && !searched) {
    return (
      <NothingConnected
        onAll={() => {
          void navigate({
            replace: true,
            resetScroll: false,
            search: (last) => ({ ...last, show: undefined }),
          });
        }}
      />
    );
  }
  return (
    <NothingFound admin={isAdmin(identity.role)} onRequest={onRequest} q={q} />
  );
};

/** Whether `connector` is on the page: every app, or one kind's. */
const inKind = (
  group: CatalogGroup | undefined,
  connector: Connector
): boolean => group === undefined || connector.group === group;

/** How many apps the page shows for a kind or a search, the connected ones too. */
const countOf = ({
  lapsed,
  connected,
  unused,
  others,
}: ConnectorSections): number =>
  lapsed.length + connected.length + unused.length + others.length;

/** The crumbs to the page: Connectors, then the kind of app it shows, if one. */
const crumbsOf = (connectors: string, kind: string | undefined) =>
  kind === undefined
    ? [{ label: connectors }]
    : [{ label: connectors, to: "/connectors" as const }, { label: kind }];

/** What the overview, a kind or a search shows: what is connected, recommended, and the rest. */
const Lists = ({
  narrowed,
  first,
  identity,
  group,
  q,
  show,
  recommended,
  uses,
  nothing,
}: {
  /** The apps of the kind and the pill chosen, before any search. */
  narrowed: readonly Connector[];
  /** Their sections, until it is known which workflows use what. */
  first: ConnectorSections;
  identity: Identity;
  group: CatalogGroup | undefined;
  q: string | undefined;
  show: Show | undefined;
  recommended: ReturnType<typeof recommendedOf>;
  uses: Promise<Loaded<ConnectionWorkflows[]>>;
  nothing: ReactNode;
}) => {
  const { others } = first;
  const recommendedKeys = new Set(
    recommended.map(({ connector }) => connector.key)
  );
  return (
    <div {...stylex.props(overviewStyles.lists)}>
      <Await
        fallback={<Connected sections={first} uses={undefined} />}
        promise={uses}
      >
        {(read) => {
          const used = read.state === "ready" ? read.data : undefined;
          return (
            <Connected
              sections={sectionsOf(narrowed, { show: "all" }, q, used)}
              uses={used}
            />
          );
        }}
      </Await>
      {show === undefined ? (
        <RecommendedConnectors
          divided={others.some(({ key }) => !recommendedKeys.has(key))}
          identity={identity}
          recommended={recommended}
        />
      ) : null}
      {show === "connected" ? null : (
        <Others
          group={group}
          others={others}
          q={q}
          recommended={recommendedKeys}
        />
      )}
      {nothing}
    </div>
  );
};

/** Said to a screen reader as a search narrows the list: how many connectors it shows. */
const ShownCount = ({
  searched,
  shown,
}: {
  searched: boolean;
  shown: number;
}) => {
  const { t } = useLingui();
  return (
    <output {...stylex.props(visuallyHidden)}>
      {searched
        ? t`${plural(shown, { one: "# connector shown", other: "# connectors shown" })}`
        : ""}
    </output>
  );
};

/** An admin's one way to add: a custom MCP by its URL, or asking for an app. */
const AddMenu = ({ onRequest }: { onRequest: () => void }) => {
  const { t } = useLingui();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <AddButton />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            icon={LinkIcon}
            onSelect={() => {
              setAdding(true);
            }}
          >
            {t`Add custom MCP`}
          </DropdownMenuItem>
          <DropdownMenuItem icon={PlusIcon} onSelect={onRequest}>
            {t`Request an app`}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AddConnector onOpenChange={setAdding} open={adding} />
    </>
  );
};

/**
 * The search the list shows: what is `typed`, once the box shows that, as
 * every letter draws up to `step` rows, which would hold up the next one.
 * Never an old search in another kind, though: opening one, or going back,
 * shows it at once.
 */
const useListed = (
  typed: string | undefined,
  group: ConnectorsSearch["group"]
): string | undefined => {
  const lastTyped = useDeferredValue(typed);
  const lastGroup = useDeferredValue(group);
  return lastGroup === group ? lastTyped : typed;
};

const Connectors = () => {
  const { catalog, connections, known, requests, toRevoke, uses } =
    Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  const {
    q: typed,
    group,
    show,
    connectionError,
    connectionRelease,
    connection,
    approval,
  } = Route.useSearch();
  const q = useListed(typed, group);
  const { t, i18n } = useLingui();
  const listed = connections.state === "ready" ? connections.data : undefined;
  const connectors = connectorsOf(
    catalog.state === "ready" ? catalog.data.entries : [],
    listed ?? []
  );
  const tabs = useOverviewTabs(
    connectors.filter(({ connections: held }) => held.length > 0).length
  );
  // The pills, and what they narrow the list to, are the overview's: a
  // kind's page shows the kind whole.
  const narrowedTo = group === undefined ? show : undefined;
  // Before it is known which workflows use what: the sections as they
  // stand then; the count of what shows doesn't change after.
  const narrowed = connectors.filter(
    (connector) => showing(narrowedTo, connector) && inKind(group, connector)
  );
  const first = sectionsOf(narrowed, { show: "all" }, q);
  const shown = countOf(first);
  const [requesting, setRequesting] = useState(false);
  const navigate = useNavigate({ from: "/connectors/" });
  // The overview itself: no kind chosen and nothing searched.
  const overview = group === undefined && q === undefined;
  const recommended = overview ? recommendedOf(connectors, known) : [];
  const kind = group === undefined ? undefined : i18n._(groupLabel[group]);
  const crumbs = crumbsOf(t`Connectors`, kind);
  // The apps and the connections are the page: without both, it failed as
  // a whole, and says so across the card; with one, it shows what it has
  // and says beside it what didn't load.
  if (catalog.state !== "ready" && connections.state !== "ready") {
    return <PageNotLoaded crumbs={crumbs} page={catalog} />;
  }
  const loaded = catalog.state === "ready" && connections.state === "ready";
  const lists = (
    <Lists
      first={first}
      group={group}
      identity={identity}
      narrowed={narrowed}
      nothing={
        loaded && shown === 0 ? (
          <NothingShown
            connectedTab={show === "connected"}
            onRequest={() => {
              setRequesting(true);
            }}
            q={q}
            searched={!overview}
          />
        ) : null
      }
      q={q}
      recommended={recommended}
      show={narrowedTo}
      uses={uses}
    />
  );
  return (
    <>
      <RequestConnectorDialog
        connectors={connectors}
        onOpenChange={setRequesting}
        open={requesting}
      />
      <CalmPage>
        <div {...stylex.props(overviewStyles.column)}>
          <PageHeader
            style={calmPageStyles.heading}
            actions={
              <div {...stylex.props(overviewStyles.actions)}>
                {/* Before the search, so nothing moves as it arrives. */}
                <RequestedConnectors requests={requests} />
                <Search q={typed} />
                {isAdmin(identity.role) ? (
                  <AddMenu
                    onRequest={() => {
                      setRequesting(true);
                    }}
                  />
                ) : (
                  <RequestButton
                    onClick={() => {
                      setRequesting(true);
                    }}
                  />
                )}
              </div>
            }
            breadcrumb={kind === undefined ? undefined : <BackToAll />}
            size="sm"
            title={kind ?? t`Connectors`}
          />
          <Returned
            connection={connection}
            connectors={connectors}
            pending={approval === "pending"}
          />
          <Notices
            connectionError={connectionError}
            support={{ connectionRelease }}
            connectors={connectors}
            toRevoke={toRevoke}
          />
          <PartNotLoaded page={catalog} />
          <PartNotLoaded page={connections} />
          <ShownCount searched={q !== undefined} shown={shown} />
          {group === undefined ? (
            <div>
              <PillTabs
                label={t`Which connectors`}
                onChange={(value) => {
                  void navigate({
                    replace: true,
                    resetScroll: false,
                    search: (last) => ({
                      ...last,
                      show: value === "all" ? undefined : value,
                    }),
                  });
                }}
                style={overviewStyles.tabs}
                tabs={tabs}
                value={show ?? "all"}
              >
                {lists}
              </PillTabs>
            </div>
          ) : (
            lists
          )}
          {overview && shown > 0 && (
            <a
              href="https://www.logo.dev/"
              target="_blank"
              rel="noopener noreferrer"
              {...stylex.props(styles.logoCredit)}
            >
              {t`Logos provided by Logo.dev`}
            </a>
          )}
        </div>
      </CalmPage>
    </>
  );
};

/** Text from the address; the router reads `?q=365` as a number. */
const textOf = (value: unknown): string | undefined => {
  const text = typeof value === "number" ? String(value) : value;
  return typeof text === "string" && text.trim() !== "" ? text : undefined;
};

export const Route = createFileRoute("/_shell/connectors/")({
  validateSearch: (search: Record<string, unknown>): ConnectorsSearch => ({
    q: textOf(search.q),
    group: catalogGroups.find((each) => each === search.group),
    show:
      search.show === "connected" ||
      search.show === "company" ||
      search.show === "personal"
        ? search.show
        : undefined,
    connectionError: textOf(search.connectionError),
    connectionRelease: releaseNameSchema.safeParse(
      textOf(search.connectionRelease)
    ).data,
    connection: textOf(search.connection),
    approval: search.approval === "pending" ? search.approval : undefined,
  }),
  // No `shouldReload`: the router reads the page again as it is entered,
  // when another admin may have connected, and not when only the search
  // changes (a kind, a filter), which narrows what was read. A change
  // reads it again (use-change.ts invalidates it).
  loader: async ({ context: { core, identity } }) => {
    // Every read goes out at once.
    const requests = loadFromCore(
      core,
      async (session) => await session.connections.requestedConnectors()
    );
    // Admins' only, and never waited for.
    const toRevoke = isAdmin(identity.role)
      ? loadFromCore(
          core,
          async (session) => await session.connections.revocationsByHand()
        )
      : undefined;
    // What Recommended's reasons are read from comes with the catalog, so
    // the kinds never lose an app under the reader's eyes; each read has
    // core's deadline, and one that fails only leaves its reasons out.
    const [connectors, known] = await Promise.all([
      loadConnectors(core, identity, { held: false }),
      knownOf(core, identity, requests),
    ]);
    return { ...connectors, known, requests, toRevoke };
  },
  pendingComponent: ConnectorsSkeleton,
  component: Connectors,
});
