import {
  composioReasonSchema,
  connectVersionSchema,
  releaseNameSchema,
} from "@grasp-os/shared/connect";
import type { ComposioReason } from "@grasp-os/shared/connect";
import { catalogGroups } from "@grasp-os/shared/connect-names";
import type { CatalogGroup } from "@grasp-os/shared/connect-names";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ConnectionWorkflows } from "@grasp-os/shared/workflows";
import { AppShellPage } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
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
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  Icon,
  LinkIcon,
  PlusIcon,
  SearchIcon,
} from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  Await,
  createFileRoute,
  Link,
  useNavigate,
} from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { ScopeTabs } from "../brain/scope-tabs.tsx";
import { connectionErrorMessage } from "../connection-errors.ts";
import { AddConnector } from "../connections/add-connector.tsx";
import { ConnectedToast, returnedOf } from "../connections/connected-toast.tsx";
import {
  ConnectorRow,
  ConnectorRows,
  ConnectorSection,
} from "../connections/connector-row.tsx";
import type { OpenApp } from "../connections/connector-row.tsx";
import { groupLabel } from "../connections/groups.ts";
import { IntegrationPanel } from "../connections/integration-panel.tsx";
import { knownOf, loadIntegrations } from "../connections/integrations-data.ts";
import { IntegrationsSkeleton } from "../connections/integrations-skeleton.tsx";
import {
  connectsPersonally,
  integrationsOf,
  sectionsOf,
} from "../connections/integrations.ts";
import type {
  Integration,
  IntegrationSections,
} from "../connections/integrations.ts";
import { RecommendedApps } from "../connections/recommended-apps.tsx";
import { recommendedOf } from "../connections/recommended.ts";
import { RequestAppDialog } from "../connections/request-app-dialog.tsx";
import { RequestedApps } from "../connections/requested-apps.tsx";
import { RevocationsByHand } from "../connections/revocations-by-hand.tsx";
import { SupportDetails, supportOf } from "../connections/support-details.tsx";
import { formatNumber } from "../format.ts";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { PartNotLoaded } from "../frame/part-not-loaded.tsx";
import { SiteHeader } from "../frame/site-header.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";

// Connectors: what Grasp can reach, as one calm column. Its head says what
// the page is for, with the search and Request app at its end (an admin's
// Add menu in its place: a connector by URL, or a request); under it the quiet pills that narrow it to what is
// connected, what the company connects, or what each person connects
// (`?show=`). Then what is connected (what needs someone first), the apps
// to connect first, each saying why (recommended-apps.tsx; Ruben's
// direction B, 20 Nov 2026), and each kind of app, a few of each, its
// title opening it whole (`?group=`, as the sidebar's kinds do,
// integrations-sidebar.tsx). Every app is one row (connector-row.tsx, the
// skills library's): the row opens its own page, its ⋯ its panel over the
// list (`?app=`), its + the connect dialog. The search narrows every app.
// The apps people asked for and what an admin still has to revoke by hand
// follow. Core's callback sends a flow that failed back here with
// `connectionError=<code>`, and one that worked with `connection=<id>`.

/** Which apps the pills narrow the page to: all, or one of these. */
type Show = "connected" | "company" | "personal";

/** What the address holds. */
interface IntegrationsSearch {
  q?: string;
  /** One kind of app, all of it, in place of a few of each. */
  group?: CatalogGroup;
  /** What the pills narrow the overview to; all where unset. */
  show?: Show;
  /** The app open over the page, by its key. */
  app?: string;
  connectionError?: string;
  /**
   * Why a Composio flow was refused, the release core runs and which
   * version of connect refused, when core's callback named them: each
   * only as its fixed form has it, for support.
   */
  connectionReason?: ComposioReason;
  connectionRelease?: string;
  connectionVersion?: string;
  /** A connection a flow just made, when core sent it back here. */
  connection?: string;
}

/** How many apps are drawn at first, and with every step further down. */
const step = 80;

const PHONE = "@container page-header (width < 40rem)";

const styles = stylex.create({
  // The column: centred, with room between its parts.
  column: {
    display: "grid",
    gap: space["7"],
    width: "100%",
    maxWidth: "58rem",
    marginInline: "auto",
    minWidth: 0,
  },
  // On a phone (the header under 40rem) the row is the column's width: the field takes what the
  // buttons leave, and under 9rem of it they go to the next line (ui#93).
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    width: { default: "auto", [PHONE]: "100cqi" },
  },
  search: {
    width: { default: "16rem", [PHONE]: "auto" },
    flexGrow: { default: 0, [PHONE]: 1 },
    flexShrink: { default: 0, [PHONE]: 1 },
    flexBasis: { default: "auto", [PHONE]: 0 },
    minWidth: { default: null, [PHONE]: "9rem" },
  },
  // The way back from a kind to every app, quiet over the title.
  back: { justifySelf: "start", marginInlineStart: `calc(-1 * ${space["2"]})` },
  lists: {
    display: "flex",
    flexDirection: "column",
    gap: space["10"],
    minWidth: 0,
  },
  tabs: { marginBlockEnd: space["7"] },
  count: {
    fontFamily: font.sans,
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  mark: { display: "block", height: "1px" },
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
    <InputGroup style={styles.search} size="sm">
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
const forCompany = (integration: Integration): boolean =>
  !connectsPersonally(integration) ||
  integration.connections.some(({ scope }) => scope === "shared");

/** Whether `show` keeps `integration`: every app, or what it narrows to. */
const showing = (show: Show | undefined, integration: Integration): boolean => {
  if (show === "connected") {
    return integration.connections.length > 0;
  }
  if (show === "company") {
    return forCompany(integration);
  }
  if (show === "personal") {
    return connectsPersonally(integration);
  }
  return true;
};

/** A run of rows, one per app, as one list named `label`; a kind's first few, with `group`. */
const Rows = ({
  integrations,
  label,
  group,
  uses,
  onOpen,
}: {
  integrations: readonly Integration[];
  label: string;
  group?: CatalogGroup;
  uses?: readonly ConnectionWorkflows[] | undefined;
  onOpen: OpenApp;
}) => {
  const { identity } = Route.useRouteContext();
  return (
    <ConnectorRows
      label={label}
      rows={integrations.map((integration) => ({
        key: integration.key,
        name: integration.name,
        row: (
          <ConnectorRow
            identity={identity}
            integration={integration}
            onOpen={onOpen}
            uses={uses}
          />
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
  onOpen,
}: {
  sections: IntegrationSections;
  uses: readonly ConnectionWorkflows[] | undefined;
  onOpen: OpenApp;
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
      <Rows integrations={shown} label={title} onOpen={onOpen} uses={uses} />
    </ConnectorSection>
  );
};

/** A run of apps, the first `step` drawn and more as the reader nears its end. */
const Drawn = ({
  integrations,
  label,
  onOpen,
}: {
  integrations: readonly Integration[];
  label: string;
  onOpen: OpenApp;
}) => {
  const [drawn, setDrawn] = useState(step);
  // The end of what is drawn: once it is near the page, well before it
  // shows, more is drawn. It is a new mark after every step, so it is
  // looked at again. Measured against the part of the page that scrolls,
  // which is not the window.
  const watch = (mark: HTMLSpanElement | null): (() => void) | undefined => {
    if (mark === null) {
      return undefined;
    }
    const watcher = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting === true) {
          setDrawn((count) => count + step);
        }
      },
      { root: mark.closest("[data-scroller]"), rootMargin: "800px" }
    );
    watcher.observe(mark);
    return () => {
      watcher.disconnect();
    };
  };
  return (
    <>
      <Rows
        integrations={integrations.slice(0, drawn)}
        label={label}
        onOpen={onOpen}
      />
      {integrations.length > drawn ? (
        <span
          aria-hidden="true"
          key={drawn}
          ref={watch}
          {...stylex.props(styles.mark)}
        />
      ) : null}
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
  onOpen,
}: {
  others: readonly Integration[];
  /** The recommended apps' keys: they stand in their own run above. */
  recommended: ReadonlySet<string>;
  onOpen: OpenApp;
}) => {
  const { t, i18n } = useLingui();
  const kinds = catalogGroups.map((group) => ({
    group,
    apps: others.filter(
      (integration) =>
        integration.group === group && !recommended.has(integration.key)
    ),
  }));
  const many = kinds.filter(({ apps }) => apps.length > 1);
  const alone = kinds.flatMap(({ apps }) => (apps.length === 1 ? apps : []));
  const rest =
    many.length === 0
      ? t({ message: "Connectors", context: "every other connector" })
      : t({
          message: "More connectors",
          context: "connectors of kinds with one",
        });
  return (
    <>
      {many.map(({ group, apps }) => {
        const label = i18n._(groupLabel[group]);
        return (
          <ConnectorSection group={group} key={group} title={label}>
            <Rows
              group={group}
              integrations={apps}
              label={label}
              onOpen={onOpen}
            />
          </ConnectorSection>
        );
      })}
      {alone.length === 0 ? null : (
        <ConnectorSection title={rest}>
          <Rows integrations={alone} label={rest} onOpen={onOpen} />
        </ConnectorSection>
      )}
    </>
  );
};

/**
 * Every app nobody connected yet: every kind, a few of each; one kind
 * whole; or, while someone searches, what the search finds.
 */
const Others = ({
  others,
  recommended,
  group,
  q,
  onOpen,
}: {
  others: readonly Integration[];
  recommended: ReadonlySet<string>;
  group: CatalogGroup | undefined;
  q: string | undefined;
  onOpen: OpenApp;
}) => {
  const { t, i18n } = useLingui();
  if (others.length === 0) {
    return null;
  }
  if (q === undefined && group === undefined) {
    return <Kinds onOpen={onOpen} others={others} recommended={recommended} />;
  }
  const title =
    group === undefined
      ? t({
          message: "Add an app",
          context: "apps that can still be connected",
        })
      : i18n._(groupLabel[group]);
  return (
    <ConnectorSection count={others.length} title={title}>
      {/* Mounted anew for another search or kind, so it starts at its first apps again. */}
      <Drawn
        integrations={others}
        key={`${group ?? ""}·${q ?? ""}`}
        label={title}
        onOpen={onOpen}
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
  integrations,
}: {
  connection: string | undefined;
  integrations: readonly Integration[];
}) => {
  const navigate = useNavigate({ from: "/connectors/" });
  const connectedTo =
    connection === undefined
      ? undefined
      : integrations.find((integration) =>
          integration.connections.some(({ id }) => id === connection)
        );
  // Only one that works, and "again" where it took a stopped one's place.
  const returned = returnedOf(connectedTo?.connections ?? [], connection);
  return (
    <ConnectedToast
      again={returned.again}
      app={connectedTo?.name ?? ""}
      connection={returned.connection}
      onShown={() => {
        void navigate({
          replace: true,
          search: (last) => ({ ...last, connection: undefined }),
        });
      }}
    />
  );
};

/** What the page must say before its tiles: a failed flow, Composio down, revokes to make. */
const Notices = ({
  connectionError,
  support,
  integrations,
  toRevoke,
  unlisted,
}: {
  connectionError: string | undefined;
  /** What core's callback named for support beside the failed flow. */
  support: Pick<
    IntegrationsSearch,
    "connectionReason" | "connectionRelease" | "connectionVersion"
  >;
  integrations: readonly Integration[];
  toRevoke: Parameters<typeof RevocationsByHand>[0]["toDos"];
  /** Composio's toolkits couldn't be listed. */
  unlisted: boolean;
}) => {
  const { identity } = Route.useRouteContext();
  const { t } = useLingui();
  const navigate = useNavigate({ from: "/connectors/" });
  return (
    <>
      {connectionError === undefined ? null : (
        // Keyed by what it says: a new failure shows again after one was dismissed.
        <Alert
          key={connectionError}
          onClose={() => {
            void navigate({
              replace: true,
              resetScroll: false,
              search: (last) => ({
                ...last,
                connectionError: undefined,
                connectionReason: undefined,
                connectionRelease: undefined,
                connectionVersion: undefined,
              }),
            });
          }}
          variant="destructive"
        >
          <AlertTitle>{connectionErrorMessage(connectionError)}</AlertTitle>
          {isAdmin(identity.role) ? (
            <SupportDetails
              {...supportOf({
                reason: support.connectionReason,
                release: support.connectionRelease,
                version: support.connectionVersion,
              })}
            />
          ) : null}
        </Alert>
      )}
      {unlisted ? (
        <Alert
          onClose={() => {
            // Gone until the page is read again; it shows then if still so.
          }}
          variant="warning"
        >
          <AlertTitle>{t`Some connectors can't be loaded right now. Try again in a few minutes.`}</AlertTitle>
        </Alert>
      ) : null}
      <RevocationsByHand
        nameOf={(provider) =>
          integrations.find(
            (each) => each.source === "native" && each.id === provider
          )?.name ?? provider
        }
        toDos={toRevoke}
      />
    </>
  );
};

/** A search that finds nothing: say so, and offer to ask for the app. */
const NothingFound = ({ onRequest }: { onRequest: () => void }) => {
  const { t } = useLingui();
  return (
    <Empty style={styles.nothingFound}>
      <EmptyHeader>
        <EmptyMedia illustration="search" />
        <EmptyTitle>{t`No apps match your search`}</EmptyTitle>
        <EmptyDescription>{t`Ask for the app you need, and an admin can add it.`}</EmptyDescription>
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

/**
 * What the page shows for a kind or a search: the apps nobody connected
 * that it keeps, and how many apps show in all.
 */
const shownOf = (
  first: IntegrationSections,
  group: CatalogGroup | undefined
): { others: Integration[]; shown: number } => {
  if (group !== undefined) {
    const others = first.others.filter(
      (integration) => integration.group === group
    );
    return { others, shown: others.length };
  }
  const connected =
    first.lapsed.length + first.connected.length + first.unused.length;
  return {
    others: first.others,
    shown: connected + first.others.length,
  };
};

/** The crumbs to the page: Connectors, then the kind of app it shows, if one. */
const crumbsOf = (integrations: string, kind: string | undefined) =>
  kind === undefined
    ? [{ label: integrations }]
    : [{ label: integrations, to: "/connectors" as const }, { label: kind }];

/** The pills over the overview: every app, what is connected, the company's, each person's own. */
const useTabs = (integrations: readonly Integration[]) => {
  const { t } = useLingui();
  const connected = integrations.filter(
    ({ connections }) => connections.length > 0
  ).length;
  return [
    {
      value: "all" as const,
      label: t({ message: "All", context: "all connectors" }),
    },
    {
      value: "connected" as const,
      label: t({ message: "Connected", context: "apps that are connected" }),
      extra:
        connected === 0 ? undefined : (
          <span {...stylex.props(styles.count)}>{formatNumber(connected)}</span>
        ),
    },
    {
      value: "company" as const,
      label: t({
        message: "Company",
        context: "connectors the company connects",
      }),
    },
    {
      value: "personal" as const,
      label: t({
        message: "Personal",
        context: "connectors each person connects",
      }),
    },
  ];
};

/** What the overview, a kind or a search shows: what is connected, recommended, and the rest. */
const Lists = ({
  integrations,
  identity,
  group,
  q,
  show,
  recommended,
  uses,
  onOpen,
  nothing,
  requests,
}: {
  integrations: readonly Integration[];
  identity: Identity;
  group: CatalogGroup | undefined;
  q: string | undefined;
  show: Show | undefined;
  recommended: ReturnType<typeof recommendedOf>;
  uses: Promise<Loaded<ConnectionWorkflows[]>>;
  onOpen: OpenApp;
  nothing: ReactNode;
  /** What people asked for: shown on the overview alone, all connectors, nothing searched. */
  requests: ReactNode;
}) => {
  const narrowed = integrations.filter((integration) =>
    showing(show, integration)
  );
  const first = sectionsOf(narrowed, { show: "all" }, q);
  const { others } = shownOf(first, group);
  const recommendedKeys = new Set(
    recommended.map(({ integration }) => integration.key)
  );
  return (
    <div {...stylex.props(styles.lists)}>
      {group === undefined ? (
        <Await
          fallback={
            <Connected onOpen={onOpen} sections={first} uses={undefined} />
          }
          promise={uses}
        >
          {(read) => {
            const used = read.state === "ready" ? read.data : undefined;
            return (
              <Connected
                onOpen={onOpen}
                sections={sectionsOf(narrowed, { show: "all" }, q, used)}
                uses={used}
              />
            );
          }}
        </Await>
      ) : null}
      {show === undefined ? (
        <RecommendedApps
          divided={others.some(({ key }) => !recommendedKeys.has(key))}
          identity={identity}
          onOpen={onOpen}
          recommended={recommended}
        />
      ) : null}
      {show === "connected" ? null : (
        <Others
          group={group}
          onOpen={onOpen}
          others={others}
          q={q}
          recommended={recommendedKeys}
        />
      )}
      {nothing}
      {group === undefined && q === undefined && show === undefined
        ? requests
        : null}
    </div>
  );
};

/** Within a kind: the way back to every connector, keeping the rest of the address. */
const BackToAll = () => {
  const { t } = useLingui();
  return (
    <Button asChild size="xs" style={styles.back} variant="ghost">
      <Link
        from="/connectors/"
        search={(last) => ({ ...last, group: undefined })}
        to="."
      >
        <Icon icon={ArrowLeftIcon} />
        {t`All connectors`}
      </Link>
    </Button>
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

/** An admin's one way to add: a connector by its URL, or asking for an app. */
const AddMenu = ({ onRequest }: { onRequest: () => void }) => {
  const { t } = useLingui();
  const [adding, setAdding] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm">
            <Icon icon={PlusIcon} />
            {t({ message: "Add", context: "add a connector or request one" })}
            <Icon icon={ChevronDownIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            icon={LinkIcon}
            onSelect={() => {
              setAdding(true);
            }}
          >
            {t`Add connector by URL`}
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

const Integrations = () => {
  const { catalog, connections, known, requests, toRevoke, uses } =
    Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  const {
    q,
    group,
    show,
    app,
    connectionError,
    connectionReason,
    connectionRelease,
    connectionVersion,
    connection,
  } = Route.useSearch();
  const { t, i18n } = useLingui();
  const listed = connections.state === "ready" ? connections.data : undefined;
  const integrations = integrationsOf(
    catalog.state === "ready" ? catalog.data.entries : [],
    listed ?? []
  );
  const tabs = useTabs(integrations);
  // Before it is known which workflows use what: the sections as they
  // stand then; the count of what shows doesn't change after.
  const first = sectionsOf(
    integrations.filter((integration) => showing(show, integration)),
    { show: "all" },
    q
  );
  const { shown } = shownOf(first, group);
  const opened = integrations.find((integration) => integration.key === app);
  const [requesting, setRequesting] = useState(false);
  // The row an app was opened from, so its panel grows from it.
  const [from, setFrom] = useState<HTMLElement | null>(null);
  const navigate = useNavigate({ from: "/connectors/" });
  const onOpen: OpenApp = (key, row) => {
    setFrom(row);
    void navigate({
      resetScroll: false,
      search: (last) => ({ ...last, app: key }),
    });
  };
  // The overview itself: no kind chosen and nothing searched.
  const overview = group === undefined && q === undefined;
  const recommended = overview ? recommendedOf(integrations, known) : [];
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
      group={group}
      identity={identity}
      integrations={integrations}
      nothing={
        loaded && shown === 0 ? (
          <NothingFound
            onRequest={() => {
              setRequesting(true);
            }}
          />
        ) : null
      }
      onOpen={onOpen}
      q={q}
      recommended={recommended}
      requests={<RequestedApps requests={requests} />}
      show={group === undefined ? show : undefined}
      uses={uses}
    />
  );
  return (
    <>
      <RequestAppDialog
        integrations={integrations}
        onOpenChange={setRequesting}
        open={requesting}
      />
      <SiteHeader crumbs={crumbs} />
      <AppShellPage>
        <div {...stylex.props(styles.column)}>
          <PageHeader
            actions={
              <div {...stylex.props(styles.actions)}>
                <Search q={q} />
                {isAdmin(identity.role) ? (
                  <AddMenu
                    onRequest={() => {
                      setRequesting(true);
                    }}
                  />
                ) : (
                  <Button
                    onClick={() => {
                      setRequesting(true);
                    }}
                    size="sm"
                    variant="outline"
                  >
                    <Icon icon={PlusIcon} />
                    {t`Request app`}
                  </Button>
                )}
              </div>
            }
            breadcrumb={kind === undefined ? undefined : <BackToAll />}
            description={t`Connect the tools your work runs on, so Grasp can read and act across them.`}
            size="sm"
            title={kind ?? t`Connectors`}
          />
          <Returned connection={connection} integrations={integrations} />
          <Notices
            connectionError={connectionError}
            support={{ connectionReason, connectionRelease, connectionVersion }}
            integrations={integrations}
            toRevoke={toRevoke}
            unlisted={
              catalog.state === "ready" &&
              catalog.data.composio === "unavailable"
            }
          />
          <PartNotLoaded page={catalog} />
          <PartNotLoaded page={connections} />
          <ShownCount searched={q !== undefined} shown={shown} />
          {group === undefined ? (
            <div>
              <ScopeTabs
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
                style={styles.tabs}
                tabs={tabs}
                value={show ?? "all"}
              >
                {lists}
              </ScopeTabs>
            </div>
          ) : (
            lists
          )}
        </div>
      </AppShellPage>
      {opened === undefined ? null : (
        <IntegrationPanel
          from={from}
          identity={identity}
          integration={opened}
          key={opened.key}
          onClose={() => {
            void navigate({
              resetScroll: false,
              search: (last) => ({ ...last, app: undefined }),
            });
          }}
          uses={uses}
        />
      )}
    </>
  );
};

/** Text from the address; the router reads `?q=365` as a number. */
const textOf = (value: unknown): string | undefined => {
  const text = typeof value === "number" ? String(value) : value;
  return typeof text === "string" && text.trim() !== "" ? text : undefined;
};

export const Route = createFileRoute("/_shell/connectors/")({
  validateSearch: (search: Record<string, unknown>): IntegrationsSearch => ({
    q: textOf(search.q),
    group: catalogGroups.find((each) => each === search.group),
    show:
      search.show === "connected" ||
      search.show === "company" ||
      search.show === "personal"
        ? search.show
        : undefined,
    app: textOf(search.app),
    connectionError: textOf(search.connectionError),
    connectionReason: composioReasonSchema.safeParse(search.connectionReason)
      .data,
    connectionRelease: releaseNameSchema.safeParse(
      textOf(search.connectionRelease)
    ).data,
    connectionVersion: connectVersionSchema.safeParse(
      textOf(search.connectionVersion)
    ).data,
    connection: textOf(search.connection),
  }),
  // No `shouldReload`: the router reads the page again as it is entered,
  // when another admin may have connected, and not when only the search
  // changes (a kind, the open app), which narrows what was read. A change
  // reads it again (use-change.ts invalidates it).
  loader: async ({ context: { core, identity } }) => {
    // Every read goes out at once.
    const requests = loadFromCore(
      core,
      async (session) => await session.connections.appRequests()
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
    const [integrations, known] = await Promise.all([
      loadIntegrations(core, identity, { held: false }),
      knownOf(core, identity, requests),
    ]);
    return { ...integrations, known, requests, toRevoke };
  },
  pendingComponent: IntegrationsSkeleton,
  component: Integrations,
});
