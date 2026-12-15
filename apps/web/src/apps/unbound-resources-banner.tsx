import type { ViewedApp } from "@grasp-os/shared/apps";
import type {
  BindingOffer,
  DeclaredResource,
  PendingBindings,
} from "@grasp-os/shared/binding-approvals";
import type {
  ListedConnection,
  OfferedCatalog,
} from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { toast } from "@grasp-os/ui/components/toast";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { timeoutMs, withTimeout } from "../core.ts";
import type { Session } from "../core.ts";
import { formatList } from "../format.ts";
import { decidesRequests } from "../inbox/waiting.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { buildsApp } from "./app-role.ts";
import {
  connectBrainResource,
  connectConnectorResource,
  connectorDisplay,
  eligibleConnections,
  parseConnectorContract,
  requestBrainResource,
  requestConnectorResource,
} from "./binding-connect.ts";
import type {
  ConnectorDisplay,
  ParsedConnectorContract,
} from "./binding-connect.ts";

// Actionable banner shown over a published App's frame for org admins and
// builders whenever one or more declared resources aren't served yet:
// names what's missing in plain words, lets an admin grant & connect in
// one click (reloading the App frame immediately on success), or jump
// straight to Connections settings when multiple choices need review.

type CatalogEntry = OfferedCatalog["entries"][number];

interface UnboundState {
  version: number;
  missing: DeclaredResource[];
  connections: ListedConnection[];
  catalog: CatalogEntry[] | null;
  pending: PendingBindings[];
}

interface SingleResolution {
  only: DeclaredResource | undefined;
  parsed: ParsedConnectorContract | null;
  display: ConnectorDisplay | null;
  eligible: ListedConnection[];
  singleConnection: ListedConnection | undefined;
  singleModelOffer: BindingOffer | undefined;
}

const readConnectionsOrEmpty = async (
  session: Session
): Promise<ListedConnection[]> => {
  try {
    return await withTimeout(session.connections.list(), timeoutMs / 2);
  } catch {
    return [];
  }
};

const readCatalogOrNull = async (
  session: Session
): Promise<CatalogEntry[] | null> => {
  try {
    const { entries } = await withTimeout(
      session.connections.catalog(),
      timeoutMs / 2
    );
    return entries;
  } catch {
    return null;
  }
};

const readPendingOrEmpty = async (
  session: Session,
  appId: string
): Promise<PendingBindings[]> => {
  try {
    return await withTimeout(
      session.bindingApprovals.pendingOf({ type: "app", id: appId }),
      timeoutMs / 2
    );
  } catch {
    return [];
  }
};

/** Non-fatal read of an App's unbound resources and what can resolve them. */
const loadUnboundResources = async (
  core: CoreConnection,
  appId: string,
  decides: boolean,
  signal: AbortSignal
): Promise<UnboundState | null> => {
  try {
    return await core.withSession(async (session) => {
      const review = await withTimeout(
        session.bindingApprovals.review(appId),
        timeoutMs
      );
      const missing = review.resources.filter(
        (resource) => resource.state !== "served"
      );
      if (review.version === null || missing.length === 0) {
        return null;
      }
      const [connections, catalog, pending] = await Promise.all([
        readConnectionsOrEmpty(session),
        readCatalogOrNull(session),
        decides ? readPendingOrEmpty(session, appId) : Promise.resolve([]),
      ]);
      return {
        version: review.version,
        missing,
        connections,
        catalog,
        pending,
      };
    }, signal);
  } catch {
    return null;
  }
};

const resolveSingle = (state: UnboundState): SingleResolution => {
  const { missing, connections, catalog, pending } = state;
  const only = missing.length === 1 ? missing[0] : undefined;
  const parsed =
    only?.kind === "connector" ? parseConnectorContract(only.contract) : null;
  const display =
    parsed === null ? null : connectorDisplay(parsed, catalog, connections);
  const eligible =
    parsed === null ? [] : eligibleConnections(parsed, connections);
  const singleConnection = eligible.length === 1 ? eligible[0] : undefined;
  const modelOffers =
    only?.kind === "model"
      ? pending
          .flatMap(({ bindings }) => bindings)
          .find(({ alias }) => alias === only.alias)?.offered
      : undefined;
  const singleModelOffer =
    modelOffers !== undefined && modelOffers.length === 1
      ? modelOffers[0]
      : undefined;
  return {
    only,
    parsed,
    display,
    eligible,
    singleConnection,
    singleModelOffer,
  };
};

/** Link to the App's Connections settings, either inside the workspace or standalone. */
const ConnectionsLink = ({
  app,
  within,
  variant,
  label,
}: {
  app: string;
  within: "workspace" | "page";
  variant: "outline" | "ghost";
  label: string;
}) => (
  <Button size="xs" variant={variant} asChild>
    {within === "workspace" ? (
      <Link
        params={{ app }}
        search={(held) => ({
          chat: held.chat,
          env: held.env,
          view: "settings",
          section: "connections",
        })}
        to="/apps/$app"
      >
        {label}
      </Link>
    ) : (
      <Link
        params={{ app }}
        search={{ section: "connections" }}
        to="/apps/$app/settings"
      >
        {label}
      </Link>
    )}
  </Button>
);

type RunAction = (action: (session: Session) => Promise<void>) => void;

/** Banner actions for an org admin: 1-click connect when unambiguous, else Review access. */
const AdminBannerActions = ({
  appId,
  version,
  single,
  within,
  busy,
  runAction,
  onDone,
}: {
  appId: string;
  version: number;
  single: SingleResolution;
  within: "workspace" | "page";
  busy: boolean;
  runAction: RunAction;
  onDone: (message: string) => void;
}) => {
  const { t } = useLingui();
  const {
    only,
    parsed,
    display,
    eligible,
    singleConnection,
    singleModelOffer,
  } = single;
  if (
    only !== undefined &&
    only.kind === "connector" &&
    parsed !== null &&
    display !== null &&
    only.actions.length > 0
  ) {
    const providerLabel = display.label;
    if (singleConnection !== undefined) {
      return (
        <>
          <Button
            disabled={busy}
            onClick={() => {
              runAction(async (session) => {
                await connectConnectorResource(session, {
                  appId,
                  version,
                  alias: only.alias,
                  contract: parsed.contract,
                  actions: only.actions,
                  connectionId: singleConnection.id,
                });
                onDone(t`Connected ${providerLabel}`);
              });
            }}
            size="xs"
            variant="default"
          >
            {t`Connect ${providerLabel}`}
          </Button>
          <ConnectionsLink
            app={appId}
            label={t`Review access`}
            variant="ghost"
            within={within}
          />
        </>
      );
    }
    if (eligible.length === 0) {
      return (
        <>
          <Button size="xs" variant="outline" asChild>
            <Link
              params={{ integration: parsed.integrationKey }}
              to="/connectors/$integration"
            >
              {t`Connect ${providerLabel}`}
            </Link>
          </Button>
          <ConnectionsLink
            app={appId}
            label={t`Review access`}
            variant="ghost"
            within={within}
          />
        </>
      );
    }
  }
  if (only !== undefined && only.kind === "brain") {
    return (
      <>
        <Button
          disabled={busy}
          onClick={() => {
            runAction(async (session) => {
              await connectBrainResource(session, {
                appId,
                version,
                alias: only.alias,
              });
              onDone(t`Connected Brain`);
            });
          }}
          size="xs"
          variant="default"
        >
          {t`Connect Brain`}
        </Button>
        <ConnectionsLink
          app={appId}
          label={t`Review access`}
          variant="ghost"
          within={within}
        />
      </>
    );
  }
  if (
    only !== undefined &&
    only.kind === "model" &&
    singleModelOffer !== undefined
  ) {
    return (
      <>
        <Button
          disabled={busy}
          onClick={() => {
            runAction(async (session) => {
              await session.bindingApprovals.approve(
                { type: "app", id: appId },
                {
                  alias: only.alias,
                  target: singleModelOffer.target,
                  reviewed: { version },
                }
              );
              onDone(t`Approved AI access`);
            });
          }}
          size="xs"
          variant="default"
        >
          {t`Approve AI`}
        </Button>
        <ConnectionsLink
          app={appId}
          label={t`Review access`}
          variant="ghost"
          within={within}
        />
      </>
    );
  }
  return (
    <ConnectionsLink
      app={appId}
      label={t`Review access`}
      variant="outline"
      within={within}
    />
  );
};

/** Banner actions for a non-admin builder: 1-click Request access when unambiguous, else Open Connections. */
const BuilderBannerActions = ({
  appId,
  single,
  within,
  busy,
  runAction,
}: {
  appId: string;
  single: SingleResolution;
  within: "workspace" | "page";
  busy: boolean;
  runAction: RunAction;
}) => {
  const { t } = useLingui();
  const { only, parsed, display, singleConnection } = single;
  if (
    only !== undefined &&
    only.kind === "connector" &&
    parsed !== null &&
    display !== null &&
    only.actions.length > 0 &&
    singleConnection !== undefined
  ) {
    const providerLabel = display.label;
    return (
      <>
        <Button
          disabled={busy}
          onClick={() => {
            runAction(async (session) => {
              const outcome = await requestConnectorResource(session, {
                appId,
                alias: only.alias,
                contract: parsed.contract,
                actions: only.actions,
                connectionId: singleConnection.id,
              });
              toast.success(
                outcome.alreadyExists
                  ? t`Access for ${providerLabel} is already waiting for approval.`
                  : t`Requested access to ${providerLabel}`
              );
            });
          }}
          size="xs"
          variant="default"
        >
          {t`Request access`}
        </Button>
        <ConnectionsLink
          app={appId}
          label={t`Open Connections`}
          variant="ghost"
          within={within}
        />
      </>
    );
  }
  if (only !== undefined && only.kind === "brain") {
    return (
      <>
        <Button
          disabled={busy}
          onClick={() => {
            runAction(async (session) => {
              const outcome = await requestBrainResource(session, {
                appId,
                alias: only.alias,
              });
              toast.success(
                outcome.alreadyExists
                  ? t`Brain access is already waiting for approval.`
                  : t`Requested access to the Brain`
              );
            });
          }}
          size="xs"
          variant="default"
        >
          {t`Request access`}
        </Button>
        <ConnectionsLink
          app={appId}
          label={t`Open Connections`}
          variant="ghost"
          within={within}
        />
      </>
    );
  }
  return (
    <ConnectionsLink
      app={appId}
      label={t`Open Connections`}
      variant="outline"
      within={within}
    />
  );
};

/**
 * Calm banner shown above a published App's frame when one or more declared
 * resources aren't served yet. Visible only to org admins and App builders;
 * non-fatal if the review read fails.
 */
export const UnboundResourcesBanner = ({
  app,
  identity,
  within,
  onConnected,
  style,
}: {
  app: ViewedApp;
  identity: Identity;
  within: "workspace" | "page";
  /** Called right after a 1-click connect succeeds, so the App frame reloads. */
  onConnected: () => void;
  style?: LayoutStyle;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const { busy, failure, run } = useCoreAction();
  const decides = decidesRequests(identity);
  const builds = buildsApp(app);
  const eligibleViewer =
    app.currentVersion !== null && !app.archived && (decides || builds);
  const [state, setState] = useState<UnboundState | null>(null);
  const [rechecks, setRechecks] = useState(0);
  const readKey = `${app.id}/${app.currentVersion ?? ""}/${rechecks}`;

  useEffect(() => {
    const controller = new AbortController();
    const load = async (): Promise<void> => {
      // `readKey` triggers a fresh review whenever the App version or a local connect changes.
      const loaded =
        eligibleViewer && readKey !== ""
          ? await loadUnboundResources(core, app.id, decides, controller.signal)
          : null;
      if (!controller.signal.aborted) {
        setState(loaded);
      }
    };
    void load();
    return () => {
      controller.abort();
    };
  }, [app.id, core, decides, eligibleViewer, readKey]);

  if (!eligibleViewer || state === null || state.missing.length === 0) {
    return null;
  }

  const labelOf = (resource: DeclaredResource): string => {
    if (resource.kind === "connector") {
      const parsed = parseConnectorContract(resource.contract);
      if (parsed !== null) {
        return connectorDisplay(parsed, state.catalog, state.connections).label;
      }
      return resource.alias;
    }
    if (resource.kind === "brain") {
      return t`the Brain`;
    }
    return t`AI`;
  };

  const needed = formatList([
    ...new Set(state.missing.map((resource) => labelOf(resource))),
  ]);
  const single = resolveSingle(state);
  const runAction: RunAction = (action) => {
    void run(action);
  };
  const handleDone = (message: string): void => {
    toast.success(message);
    setRechecks((count) => count + 1);
    onConnected();
  };

  return (
    <Alert
      appearance="banner"
      style={style}
      variant={failure === undefined ? "warning" : "destructive"}
    >
      <AlertTitle>
        {t`This App needs access to ${needed} before it can run.`}
      </AlertTitle>
      {failure === undefined ? null : (
        <AlertDescription>{failure}</AlertDescription>
      )}
      <AlertAction>
        {decides ? (
          <AdminBannerActions
            appId={app.id}
            busy={busy}
            onDone={handleDone}
            runAction={runAction}
            single={single}
            version={state.version}
            within={within}
          />
        ) : (
          <BuilderBannerActions
            appId={app.id}
            busy={busy}
            runAction={runAction}
            single={single}
            within={within}
          />
        )}
      </AlertAction>
    </Alert>
  );
};
