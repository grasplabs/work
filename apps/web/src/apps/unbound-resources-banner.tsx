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

import { timeoutMs, withTimeout } from "../core.ts";
import type { Session } from "../core.ts";
import { formatList } from "../format.ts";
import { decidesRequests } from "../inbox/waiting.ts";
import { useCoreAction } from "../use-core-action.ts";
import { buildsApp } from "./app-role.ts";
import {
  catalogOrNone,
  connectBrainResource,
  connectConnectorResource,
  connectionsOrEmpty,
  connectorDisplay,
  eligibleConnections,
  isReadOnlyBrainResource,
  parseConnectorContract,
  requestBrainResource,
  requestConnectorResource,
} from "./binding-connect.ts";
import type {
  ConnectorDisplay,
  ParsedConnectorContract,
} from "./binding-connect.ts";
import { useCoreRead } from "./use-core-read.ts";

// Actionable banner shown over a published app's frame for org admins and
// builders whenever declared resources need attention (`unbound`,
// `grant_lost`, or `contract_changed`; never `unchecked`):
// - `unbound` / `grant_lost`: offers 1-click connect when there is a single
//   unambiguous safe target (a single shared connection, a read-only Brain
//   binding, or a single offered AI model) and reloads the frame on success;
// - `contract_changed`, personal-only connections, Brain write declarations,
//   or multiple choices: sends the reviewer straight to Connections settings
//   so they inspect the change or scope warning explicitly.

type CatalogEntry = OfferedCatalog["entries"][number];

interface UnboundState {
  version: number;
  unserved: DeclaredResource[];
  connections: ListedConnection[];
  catalog: CatalogEntry[] | null;
  pending: PendingBindings[];
}

interface SingleResolution {
  only: DeclaredResource | undefined;
  /** True only when `only` is `unbound` or `grant_lost` (never `contract_changed`). */
  canQuickConnect: boolean;
  parsed: ParsedConnectorContract | null;
  display: ConnectorDisplay | null;
  eligible: ListedConnection[];
  /** Non-undefined ONLY when there is a single eligible SHARED connection. */
  singleSharedConnection: ListedConnection | undefined;
  singleModelOffer: BindingOffer | undefined;
}

const isActionablyUnserved = (resource: DeclaredResource): boolean =>
  resource.state === "unbound" ||
  resource.state === "grant_lost" ||
  resource.state === "contract_changed";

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

/** Non-fatal read of an app's unserved resources and what can resolve them. */
const readUnboundResources = async (
  session: Session,
  appId: string,
  decides: boolean
): Promise<UnboundState | null> => {
  try {
    const review = await withTimeout(
      session.bindingApprovals.review(appId),
      timeoutMs
    );
    const unserved = review.resources.filter(isActionablyUnserved);
    if (review.version === null || unserved.length === 0) {
      return null;
    }
    const [connections, catalog, pending] = await Promise.all([
      connectionsOrEmpty(session),
      catalogOrNone(session),
      decides ? readPendingOrEmpty(session, appId) : Promise.resolve([]),
    ]);
    return {
      version: review.version,
      unserved,
      connections,
      catalog,
      pending,
    };
  } catch {
    return null;
  }
};

const resolveSingle = (state: UnboundState): SingleResolution => {
  const { unserved, connections, catalog, pending } = state;
  const only = unserved.length === 1 ? unserved[0] : undefined;
  const canQuickConnect =
    only !== undefined &&
    (only.state === "unbound" || only.state === "grant_lost");
  const parsed =
    only?.kind === "connector" ? parseConnectorContract(only.contract) : null;
  const display =
    parsed === null ? null : connectorDisplay(parsed, catalog, connections);
  const eligible =
    parsed === null ? [] : eligibleConnections(parsed, connections);
  const singleSharedConnection =
    eligible.length === 1 && eligible[0]?.scope === "shared"
      ? eligible[0]
      : undefined;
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
    canQuickConnect,
    parsed,
    display,
    eligible,
    singleSharedConnection,
    singleModelOffer,
  };
};

/** In a banner's line, or on the card over an App that can't run without it. */
type ActionSize = "xs" | "default";

/** How the first action stands that leads elsewhere: the card's one main button, or quiet in a line. */
const mainVariant = (size: ActionSize): "default" | "outline" =>
  size === "default" ? "default" : "outline";

/** Link to the app's Connections settings, either inside the workspace or standalone. */
const ConnectionsLink = ({
  size = "xs",
  app,
  within,
  variant,
  label,
}: {
  size?: ActionSize | undefined;
  app: string;
  within: "workspace" | "page";
  variant: "default" | "outline" | "ghost";
  label: string;
}) => (
  <Button size={size} variant={variant} asChild>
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

/** Banner actions for an org admin: 1-click connect when safe and unambiguous, else Review access. */
const AdminBannerActions = ({
  appId,
  version,
  single,
  within,
  busy,
  runAction,
  onDone,
  size = "xs",
}: {
  size?: ActionSize | undefined;
  appId: string;
  version: number;
  single: SingleResolution;
  within: "workspace" | "page";
  busy: boolean;
  runAction: RunAction;
  onDone: (message: string) => void;
}) => {
  const { t } = useLingui();
  const main = mainVariant(size);
  const {
    only,
    canQuickConnect,
    parsed,
    display,
    eligible,
    singleSharedConnection,
    singleModelOffer,
  } = single;

  if (!canQuickConnect || only === undefined) {
    return (
      <ConnectionsLink
        app={appId}
        label={t`Review access`}
        variant={main}
        size={size}
        within={within}
      />
    );
  }

  if (
    only.kind === "connector" &&
    parsed !== null &&
    display !== null &&
    only.actions.length > 0
  ) {
    const providerLabel = display.label;
    if (singleSharedConnection !== undefined) {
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
                  connectionId: singleSharedConnection.id,
                });
                onDone(t`Connected ${providerLabel}`);
              });
            }}
            size={size}
            variant="default"
          >
            {t`Connect ${providerLabel}`}
          </Button>
          <ConnectionsLink
            app={appId}
            label={t`Review access`}
            variant="ghost"
            size={size}
            within={within}
          />
        </>
      );
    }
    if (eligible.length === 0) {
      return (
        <>
          <Button size={size} variant={main} asChild>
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
            size={size}
            within={within}
          />
        </>
      );
    }
  }

  if (isReadOnlyBrainResource(only)) {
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
              onDone(t`Connected the Brain`);
            });
          }}
          size={size}
          variant="default"
        >
          {t`Connect the Brain`}
        </Button>
        <ConnectionsLink
          app={appId}
          label={t`Review access`}
          variant="ghost"
          size={size}
          within={within}
        />
      </>
    );
  }

  if (only.kind === "model" && singleModelOffer !== undefined) {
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
                  reviewed: { version, approval: null },
                }
              );
              onDone(t`Approved AI access`);
            });
          }}
          size={size}
          variant="default"
        >
          {t`Approve AI`}
        </Button>
        <ConnectionsLink
          app={appId}
          label={t`Review access`}
          variant="ghost"
          size={size}
          within={within}
        />
      </>
    );
  }

  return (
    <ConnectionsLink
      app={appId}
      label={t`Review access`}
      variant={main}
      size={size}
      within={within}
    />
  );
};

/** Banner actions for a non-admin builder: 1-click Request access when safe and unambiguous, else Open Connections. */
const BuilderBannerActions = ({
  appId,
  single,
  within,
  busy,
  runAction,
  size = "xs",
}: {
  size?: ActionSize | undefined;
  appId: string;
  single: SingleResolution;
  within: "workspace" | "page";
  busy: boolean;
  runAction: RunAction;
}) => {
  const { t } = useLingui();
  const main = mainVariant(size);
  const { only, canQuickConnect, parsed, display, singleSharedConnection } =
    single;
  if (!canQuickConnect || only === undefined) {
    return (
      <ConnectionsLink
        app={appId}
        label={t`Open Connections`}
        variant={main}
        size={size}
        within={within}
      />
    );
  }
  if (
    only.kind === "connector" &&
    parsed !== null &&
    display !== null &&
    only.actions.length > 0 &&
    singleSharedConnection !== undefined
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
                connectionId: singleSharedConnection.id,
              });
              toast.success(
                outcome.alreadyExists
                  ? t`Access for ${providerLabel} is already waiting for approval.`
                  : t`Requested access to ${providerLabel}`
              );
            });
          }}
          size={size}
          variant={main}
        >
          {t`Request access`}
        </Button>
        <ConnectionsLink
          app={appId}
          label={t`Open Connections`}
          variant="ghost"
          size={size}
          within={within}
        />
      </>
    );
  }
  if (isReadOnlyBrainResource(only)) {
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
          size={size}
          variant={main}
        >
          {t`Request access`}
        </Button>
        <ConnectionsLink
          app={appId}
          label={t`Open Connections`}
          variant="ghost"
          size={size}
          within={within}
        />
      </>
    );
  }
  return (
    <ConnectionsLink
      app={appId}
      label={t`Open Connections`}
      variant={main}
      size={size}
      within={within}
    />
  );
};

/** What `app`'s live version declares and isn't given, and connecting it. */
const useUnbound = ({
  app,
  version,
  decides,
  onConnected,
}: {
  app: ViewedApp;
  version: number;
  decides: boolean;
  onConnected: () => void;
}) => {
  const { busy, failure, run } = useCoreAction();
  const [rechecks, setRechecks] = useState(0);
  const readKey = `${app.id}/${version}/${decides}/${rechecks}`;
  const loaded = useCoreRead<UnboundState | null>(
    readKey,
    async (session) => await readUnboundResources(session, app.id, decides)
  );

  const read = loaded?.state === "ready" ? loaded.data : null;
  const runAction: RunAction = (action) => {
    void run(action);
  };
  return {
    state: read === null || read.unserved.length === 0 ? null : read,
    busy,
    failure,
    runAction,
    onDone: (message: string): void => {
      toast.success(message);
      setRechecks((count) => count + 1);
      onConnected();
    },
  };
};

/** What gives the App the access `state` says it misses, as the person may. */
const AccessActions = ({
  app,
  state,
  busy,
  decides,
  runAction,
  onDone,
  within,
  size,
}: {
  app: ViewedApp;
  state: UnboundState;
  busy: boolean;
  decides: boolean;
  runAction: RunAction;
  onDone: (message: string) => void;
  within: "workspace" | "page";
  size?: ActionSize | undefined;
}) => {
  const single = resolveSingle(state);
  return decides ? (
    <AdminBannerActions
      appId={app.id}
      busy={busy}
      onDone={onDone}
      runAction={runAction}
      single={single}
      size={size}
      version={state.version}
      within={within}
    />
  ) : (
    <BuilderBannerActions
      appId={app.id}
      busy={busy}
      runAction={runAction}
      single={single}
      size={size}
      within={within}
    />
  );
};

/**
 * What gives live App `app` the access it misses, beside the words of an App
 * that can't run without it (pages/call-failed.tsx), in its workspace: the
 * banner's own actions, or, where nothing is known to be missing, its
 * settings. Why an action didn't go through is said in a toast.
 */
export const MissingAccess = ({
  app,
  version,
  identity,
  size,
  onConnected,
}: {
  app: ViewedApp;
  version: number;
  identity: Identity;
  size: ActionSize;
  /** Told right after a connection was made, so the App loads again. */
  onConnected: () => void;
}) => {
  const { t } = useLingui();
  const decides = decidesRequests(identity);
  const { state, failure, ...unbound } = useUnbound({
    app,
    version,
    decides,
    onConnected,
  });
  useEffect(() => {
    if (failure !== undefined) {
      toast.error(failure);
    }
  }, [failure]);
  return state === null ? (
    <ConnectionsLink
      app={app.id}
      label={t`Open settings`}
      size={size}
      variant={mainVariant(size)}
      within="workspace"
    />
  ) : (
    <AccessActions
      {...unbound}
      app={app}
      decides={decides}
      size={size}
      state={state}
      within="workspace"
    />
  );
};

/** Inner banner mounted only for eligible viewers (org admins and app builders). */
const EligibleUnboundBanner = ({
  app,
  version,
  decides,
  within,
  onConnected,
  style,
}: {
  app: ViewedApp;
  version: number;
  decides: boolean;
  within: "workspace" | "page";
  onConnected: () => void;
  style?: LayoutStyle | undefined;
}) => {
  const { t } = useLingui();
  const { state, failure, ...unbound } = useUnbound({
    app,
    version,
    decides,
    onConnected,
  });
  if (state === null) {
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
    ...new Set(state.unserved.map((resource) => labelOf(resource))),
  ]);
  const onlyContractChanged = state.unserved.every(
    ({ state: bindingState }) => bindingState === "contract_changed"
  );

  return (
    <Alert
      appearance="banner"
      style={style}
      variant={failure === undefined ? "warning" : "destructive"}
    >
      <AlertTitle>
        {onlyContractChanged
          ? t`Access to ${needed} needs review after an update before this app can use it.`
          : t`This app needs access to ${needed} before it can run.`}
      </AlertTitle>
      {failure === undefined ? null : (
        <AlertDescription>{failure}</AlertDescription>
      )}
      <AlertAction>
        <AccessActions
          {...unbound}
          app={app}
          decides={decides}
          state={state}
          within={within}
        />
      </AlertAction>
    </Alert>
  );
};

/**
 * Calm banner shown above a published app's frame when one or more declared
 * resources need attention (`unbound`, `grant_lost`, or `contract_changed`).
 * Visible only to org admins and app builders; non-fatal if the review fails.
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
  /** Called right after a 1-click connect succeeds, so the app frame reloads. */
  onConnected: () => void;
  style?: LayoutStyle;
}) => {
  const decides = decidesRequests(identity);
  const builds = buildsApp(app);
  if (app.currentVersion === null || app.archived || (!decides && !builds)) {
    return null;
  }
  return (
    <EligibleUnboundBanner
      app={app}
      decides={decides}
      onConnected={onConnected}
      style={style}
      version={app.currentVersion}
      within={within}
    />
  );
};
