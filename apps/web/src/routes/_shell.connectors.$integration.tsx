import type { OfferedCatalog } from "@grasp-os/shared/connector-catalog";
import { canConnect } from "@grasp-os/shared/connector-catalog";
import type { ConnectorTools } from "@grasp-os/shared/connector-tools";
import { isAdmin } from "@grasp-os/shared/roles";
import {
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { useLingui } from "@lingui/react/macro";
import {
  createFileRoute,
  Link,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { IntegrationAppPage } from "../connections/app-page.tsx";
import {
  ConnectedToast,
  returnedOf,
  startedWithReads,
} from "../connections/connected-toast.tsx";
import { useConnectionAudiences } from "../connections/connection-audience.tsx";
import {
  choosesAudience,
  ConnectionsAccess,
} from "../connections/connection-list.tsx";
import type { HeldPermissions } from "../connections/connection-list.tsx";
import { InstalledAccounts } from "../connections/installed-accounts.tsx";
import { useWhyNoConnect } from "../connections/integration-facts.ts";
import { loadIntegrations } from "../connections/integrations-data.ts";
import { IntegrationSkeleton } from "../connections/integrations-skeleton.tsx";
import {
  integrationKey,
  integrationsOf,
  parseIntegrationKey,
} from "../connections/integrations.ts";
import type { Integration } from "../connections/integrations.ts";
import { mayRemove } from "../connections/remove-connector.tsx";
import { SuiteAccess } from "../connections/suite-access.tsx";
import {
  usePageChoices,
  useReadsAllowed,
} from "../connections/tool-choice-reads.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import { IntegrationsIcon } from "../frame/integrations-icon.tsx";
import { PageBanner } from "../frame/page-banner.tsx";
import { NotFound, PageNotLoaded } from "../frame/page-states.tsx";
import { PartNotLoaded } from "../frame/part-not-loaded.tsx";
import { loadFromCore, useAnswered } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useTabShown } from "../use-tab-shown.ts";

// One integration, on its app page (connections/app-page.tsx), in one
// column and two views. Its overview: its head, what to ask of it, the
// workflows that use it and its facts (what the Brain keeps of it among
// them). Its settings (`?tab=settings`): a row for each account and what
// Grasp may do with its tools; then what each connection holds
// besides (its consent, who may read in the Brain what agents read through
// it, the Apps and agents holding a permission for it). Either view says
// why the page can't say all it would. A flow comes back here from the provider, through core's callback, with
// `connection=<id>` (and `again=1` when it signed in again, `approval=pending`
// when Grasp's app there still awaits an owner's approval), and opens the
// success toast.

/** Which view of the app: its settings alone; its overview where unset. */
type Tab = "settings";

interface IntegrationSearch {
  tab?: Tab;
  connection?: string;
  /** The flow that made `connection` signed in again (connect-dialog.tsx). */
  again?: true;
  /** Grasp's app at the vendor still awaits an owner's approval (core's callback). */
  approval?: "pending";
}

/** Why the permissions Apps and agents hold can't be shown; nothing once they can. */
const HeldNotLoaded = ({
  held,
}: {
  held: Loaded<HeldPermissions> | undefined;
}) => {
  const { t } = useLingui();
  return held === undefined ? null : (
    <PartNotLoaded
      page={held}
      what={t`Which Apps and agents hold permissions`}
    />
  );
};

/**
 * On a server added by its address that a release now builds in
 * (`supersededBy`): new accounts connect to the built-in, so it leads
 * there, and tells whoever may remove this one to do so once they have.
 * Its accounts keep working: nothing moves them. Where this person's
 * catalog doesn't list the built-in (one hidden from members), it says
 * so, with nowhere to go.
 */
const Superseded = ({
  integration,
  entries,
}: {
  integration: Integration;
  entries: OfferedCatalog["entries"];
}) => {
  const { identity } = Route.useRouteContext();
  const { t } = useLingui();
  const by = integration.supersededBy;
  const builtIn =
    by === undefined
      ? undefined
      : entries.find((each) => each.source === "connector" && each.id === by);
  const app = builtIn?.name ?? integration.name;
  let then = t`It isn't offered to your company. Accounts connected here keep working.`;
  if (builtIn !== undefined) {
    if (mayRemove(integration, identity)) {
      then = t`Connect it there, then remove this connector. Accounts connected here keep working until you remove it.`;
    } else if (canConnect(builtIn, identity)) {
      then = t`Connect it there from now on. Accounts connected here keep working.`;
    } else {
      then = t`New accounts are connected there from now on. Accounts connected here keep working.`;
    }
  }
  return (
    <PageBanner
      cause={`connector-superseded:${integration.id}`}
      shows={by !== undefined}
    >
      <AlertTitle>{t`${app} is now in Grasp's catalog.`}</AlertTitle>
      <AlertDescription>{then}</AlertDescription>
      {builtIn === undefined ? null : (
        <AlertAction>
          <Button asChild size="xs" variant="outline">
            <Link
              to="/connectors/$integration"
              params={{
                integration: integrationKey(builtIn.source, builtIn.id),
              }}
            >
              {t`Open ${app}`}
            </Link>
          </Button>
        </AlertAction>
      )}
    </PageBanner>
  );
};

/**
 * Why the page can't say all it would: the catalog couldn't be read, it
 * doesn't list the app, a built-in took its place, its tools couldn't be
 * read, or this person can't connect it.
 */
const Notices = ({
  integration,
  catalog,
  tools,
}: {
  integration: Integration;
  catalog: Loaded<OfferedCatalog>;
  tools: Loaded<unknown> | undefined;
}) => {
  const { identity } = Route.useRouteContext();
  const { tab } = Route.useSearch();
  const { t } = useLingui();
  const whyNoConnectOf = useWhyNoConnect();
  const app = integration.name;
  const read = catalog.state === "ready";
  // A built-in took its place: offering this one again connects no one,
  // so only that notice speaks.
  const why =
    read && integration.supersededBy === undefined
      ? whyNoConnectOf(integration, identity)
      : undefined;
  // An admin's settings start with the Team access switch, which says it.
  const switchSays =
    why !== undefined && tab === "settings" && isAdmin(identity.role);
  return (
    <>
      {switchSays ? null : (
        <PageBanner
          cause={`connector-no-connect:${integration.id}`}
          shows={why !== undefined}
        >
          <AlertTitle>{why}</AlertTitle>
        </PageBanner>
      )}
      {read ? (
        <Superseded entries={catalog.data.entries} integration={integration} />
      ) : null}
      <PageBanner
        cause={`connector-unlisted:${integration.id}`}
        shows={read && !integration.listed}
      >
        <AlertTitle>{t`The catalog doesn't list ${app}, so its tools can't be shown.`}</AlertTitle>
      </PageBanner>
      <PageBanner cause="connectors-catalog-unread" shows={!read}>
        <AlertTitle>{t`The catalog of connectors couldn't be read, so this page shows only what your accounts say about it.`}</AlertTitle>
      </PageBanner>
      {tools === undefined ? null : (
        <PartNotLoaded page={tools} what={t`${app}'s tools`} />
      )}
    </>
  );
};

/** The other suite whose permissions are the same set as this one's, both by key. */
const otherSuites: Readonly<Record<string, string>> = {
  "native:microsoft": "native:google",
  "native:google": "native:microsoft",
};

/** That other suite's name, where the company is offered it. */
const otherSuiteOf = (
  { key }: Integration,
  catalog: Loaded<OfferedCatalog>
): string | undefined =>
  catalog.state === "ready"
    ? catalog.data.entries.find(
        ({ source, id, offered }) =>
          offered && integrationKey(source, id) === otherSuites[key]
      )?.name
    : undefined;

/** One app's page: the library's app page, with its notices and its connections' access in its column. */
const IntegrationPage = ({
  integration,
  catalog,
}: {
  integration: Integration;
  catalog: Loaded<OfferedCatalog>;
}) => {
  const { held, tools, uses, connectorTools, brain, skills, permissions } =
    Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  const { tab, connection, again = false, approval } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { t } = useLingui();
  const previous =
    tab === "settings" &&
    isAdmin(identity.role) &&
    integration.source === "connector" &&
    catalog.state === "ready"
      ? catalog.data.entries.find(
          (entry) => entry.supersededBy === integration.id
        )
      : undefined;
  const read = useAnswered(integration.listed ? tools : undefined);
  const used = useAnswered(uses);
  const previews = useAnswered(integration.listed ? skills : undefined);
  const blockable = useAnswered(connectorTools);
  // What the Brain keeps of it, said among its facts once read; a read that
  // fails leaves the fact out, saying nothing.
  const kept = useAnswered(brain);
  // Read once for the page: the access cards choose them, and the tools
  // card says when a shared connection is open to nobody.
  const audiences = useConnectionAudiences(
    integration.connections.some((each) => choosesAudience(each, identity))
  );
  // Only a connection the page lists, that works: anyone can put an ID in
  // a link. "Again" where it signed in again (`again`), or took the place
  // of one that stopped working (`returnedOf`).
  const returned = returnedOf(integration.connections, connection);
  const pageChoices = usePageChoices(integration.key);
  const reads = useReadsAllowed(
    pageChoices,
    startedWithReads(returned.connection, again || returned.again)
      ? returned.connection.id
      : undefined
  );
  return (
    <CalmPage>
      <ConnectedToast
        again={again || returned.again}
        app={integration.name}
        connection={returned.connection}
        pending={approval === "pending"}
        reads={reads}
        onShown={() => {
          void navigate({
            replace: true,
            search: (last) => ({
              ...last,
              connection: undefined,
              again: undefined,
              approval: undefined,
            }),
          });
        }}
      />
      <IntegrationAppPage
        audiences={audiences}
        blockable={blockable}
        brain={kept?.state === "ready" ? kept.data : undefined}
        identity={identity}
        integration={integration}
        pageChoices={pageChoices}
        notices={
          <Notices catalog={catalog} integration={integration} tools={read} />
        }
        tools={read}
        skills={previews}
        uses={used}
        view={tab === "settings" ? "settings" : "overview"}
      >
        {previous === undefined ? null : (
          <Button asChild size="sm" variant="link">
            <Link
              to="/connectors/$integration"
              params={{
                integration: integrationKey(previous.source, previous.id),
              }}
            >
              {t`Manage the connector added by address`}
            </Link>
          </Button>
        )}
        {permissions?.state === "ready" ? (
          <SuiteAccess
            readTools={pageChoices.readHeld}
            otherSuite={otherSuiteOf(integration, catalog)}
            settings={permissions.data}
          />
        ) : null}
        {permissions === undefined ? null : (
          <PartNotLoaded
            page={permissions}
            what={t`Permissions Grasp asks for`}
          />
        )}
        <HeldNotLoaded held={held} />
        <ConnectionsAccess
          audiences={audiences}
          held={held}
          identity={identity}
          integration={integration}
          pageChoices={pageChoices}
        />
        <InstalledAccounts identity={identity} integration={integration} />
        {blockable === undefined ? null : (
          <PartNotLoaded page={blockable} what={t`Which tools are blocked`} />
        )}
      </IntegrationAppPage>
    </CalmPage>
  );
};

// A background read can fail while a person is typing in the dialog.
// Keep the last successful value for this page only (see remountDeps).
const useLastReady = <T,>(read: Loaded<T>): Loaded<T> => {
  const [last, setLast] = useState(read);
  if (read.state === "ready" && read !== last) {
    setLast(read);
  }
  return read.state !== "ready" && last.state === "ready" ? last : read;
};

const IntegrationRoute = () => {
  // Another admin may have connected an account while this tab was hidden.
  // Refresh only this page on return, keeping the view and any open dialog.
  const router = useRouter();
  const shown = useTabShown();
  const wasShown = useRef(shown);
  useEffect(() => {
    const returned = shown && !wasShown.current;
    wasShown.current = shown;
    if (returned) {
      void router.invalidate({ filter: (match) => match.routeId === Route.id });
    }
  }, [router, shown]);
  const loaded = Route.useLoaderData();
  const catalog = useLastReady(loaded.catalog);
  const connections = useLastReady(loaded.connections);
  const { integration: key } = Route.useParams();
  const { t } = useLingui();
  const parsed = parseIntegrationKey(key);
  const integrations = { label: t`Connectors`, to: "/connectors" as const };
  if (connections.state !== "ready") {
    return (
      <PageNotLoaded
        crumbs={[integrations, { label: parsed?.id ?? t`Connector` }]}
        page={connections}
      />
    );
  }
  // Without the catalog, an integration someone is connected to still
  // shows from its connections, so they can still see, reconnect or
  // disconnect their accounts; one they aren't connected to needs the
  // catalog. Whether it is offered is unknown then: core, which refuses
  // a flow for one that isn't, decides.
  const listed =
    parsed === undefined
      ? undefined
      : integrationsOf(
          catalog.state === "ready" ? catalog.data.entries : [],
          connections.data,
          key
        ).find((candidate) => candidate.key === key);
  const integration =
    listed === undefined || catalog.state === "ready"
      ? listed
      : { ...listed, offered: true };
  if (integration === undefined && catalog.state !== "ready") {
    return (
      <PageNotLoaded
        crumbs={[integrations, { label: parsed?.id ?? t`Connector` }]}
        icon={IntegrationsIcon}
        notFound={t`App not found`}
        page={catalog}
      />
    );
  }
  if (integration === undefined) {
    return (
      <NotFound
        crumbs={[integrations, { label: t`Not found` }]}
        icon={IntegrationsIcon}
        title={t`App not found`}
      />
    );
  }
  return <IntegrationPage catalog={catalog} integration={integration} />;
};

export const Route = createFileRoute("/_shell/connectors/$integration")({
  remountDeps: ({ params }) => params.integration,
  validateSearch: (search: Record<string, unknown>): IntegrationSearch => ({
    tab: search.tab === "settings" ? search.tab : undefined,
    connection:
      typeof search.connection === "string" ? search.connection : undefined,
    again: search.again === 1 || search.again === "1" ? true : undefined,
    approval: search.approval === "pending" ? search.approval : undefined,
  }),
  loader: async ({ context: { core, identity }, params }) => {
    const parsed = parseIntegrationKey(params.integration);
    // Not awaited: only Overview shows the tools, and a slow read of them
    // shouldn't keep anyone from their account.
    const tools =
      parsed === undefined
        ? undefined
        : loadFromCore(
            core,
            async (session) =>
              await session.connections.catalogTools(parsed.source, parsed.id)
          );
    // The tools as an admin blocks them, not awaited either, and sent with
    // the rest: a connector's (connection-tools.tsx), or a native app's over
    // every connection to it, a person's own too (GRA-2383).
    let blockable: Promise<Loaded<ConnectorTools>> | undefined;
    if (parsed !== undefined && isAdmin(identity.role)) {
      if (parsed.source === "connector") {
        blockable = loadFromCore(
          core,
          async (session) => await session.connections.connectorTools(parsed.id)
        );
      } else if (parsed.source === "native") {
        blockable = loadFromCore(
          core,
          async (session) => await session.connections.suiteTools(parsed.id)
        );
      }
    }
    // What Grasp may ask the suites for, asked for an admin alone.
    const permissions =
      isAdmin(identity.role) && Object.hasOwn(otherSuites, params.integration)
        ? loadFromCore(
            core,
            async (session) => await session.connections.toolClasses()
          )
        : undefined;
    // What the Brain keeps of the shared connections this person may read,
    // not awaited either: a fact on the page, never a reason to wait.
    const brain = loadFromCore(
      core,
      async (session) => await session.brainSources.connections()
    );
    const read = await loadIntegrations(core, identity, { held: true });
    // Admin connections such as the directory have a page but no catalog
    // entry. Their reserved provider IDs aren't valid skill providers.
    const entry =
      parsed !== undefined && read.catalog.state === "ready"
        ? read.catalog.data.entries.find(
            (each) => each.source === parsed.source && each.id === parsed.id
          )
        : undefined;
    const skills =
      entry === undefined
        ? undefined
        : loadFromCore(
            core,
            async (session) => await session.skills.forConnector(entry.id)
          );
    const connectorTools =
      parsed?.source === "native" && !entry?.suite ? undefined : blockable;
    return {
      ...read,
      tools,
      connectorTools,
      brain,
      skills,
      permissions: await permissions,
    };
  },
  // No `shouldReload`: a tab, or a notice dropped (the search), keeps what
  // was read; opening this app or another reads it again, as does a change
  // (use-change.ts invalidates it).
  pendingComponent: IntegrationSkeleton,
  component: IntegrationRoute,
});
