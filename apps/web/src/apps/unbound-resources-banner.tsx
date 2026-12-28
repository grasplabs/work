import type { ViewedApp } from "@grasp-os/shared/apps";
import type {
  BindingOffer,
  DeclaredResource,
  PendingBindings,
} from "@grasp-os/shared/binding-approvals";
import type { ListedConnection } from "@grasp-os/shared/connections";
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

import { timeoutMs, withTimeout } from "../core/core.ts";
import type { Session } from "../core/core.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { decidesRequests } from "../decisions/decides-requests.ts";
import { formatList } from "../format.ts";
import { buildsApp } from "./app-role.ts";
import {
  catalogOrNone,
  connectionsOrEmpty,
  connectorDisplay,
  eligibleConnections,
  isReadOnlyBrainResource,
  parseConnectorContract,
} from "./binding-connect.ts";
import type {
  CatalogEntry,
  ConnectorDisplay,
  ParsedConnectorContract,
} from "./binding-connect.ts";
import { useResourceAccess } from "./resource-access.ts";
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

/** What an action does, answering what to say once it went through. */
type Act = (session: Session) => Promise<string>;

/** An action the banner offers itself: one it does, or connecting an integration first. */
type FirstAction =
  | { label: string; act: Act }
  | { label: string; integration: string };

/**
 * What gives App `appId` the one resource it misses in one click: for an
 * admin (`decides`) connecting it, for a builder asking for it. Undefined
 * where that isn't safe and unambiguous: the App's connections say more.
 */
const useFirstAction = (
  appId: string,
  version: number,
  decides: boolean,
  {
    only,
    canQuickConnect,
    parsed,
    display,
    eligible,
    singleSharedConnection,
    singleModelOffer,
  }: SingleResolution
): FirstAction | undefined => {
  const { t } = useLingui();
  const access = useResourceAccess(appId);
  if (!canQuickConnect || only === undefined) {
    return undefined;
  }
  if (parsed !== null && display !== null && only.actions.length > 0) {
    const { label: providerLabel } = display;
    if (singleSharedConnection === undefined) {
      return decides && eligible.length === 0
        ? {
            label: t`Connect ${providerLabel}`,
            integration: parsed.integrationKey,
          }
        : undefined;
    }
    const connector = {
      contract: parsed.contract,
      connectionId: singleSharedConnection.id,
      label: providerLabel,
    };
    return decides
      ? {
          label: t`Connect ${providerLabel}`,
          act: async (session) =>
            await access.connect(session, version, only, connector),
        }
      : {
          label: t`Request access`,
          act: async (session) =>
            await access.request(session, only, connector),
        };
  }
  if (isReadOnlyBrainResource(only)) {
    return decides
      ? {
          label: t`Connect the Brain`,
          act: async (session) => await access.connect(session, version, only),
        }
      : {
          label: t`Request access`,
          act: async (session) => await access.request(session, only),
        };
  }
  if (decides && singleModelOffer !== undefined) {
    return {
      label: t`Approve AI`,
      act: async (session) => {
        await session.bindingApprovals.approve(
          { type: "app", id: appId },
          {
            alias: only.alias,
            target: singleModelOffer.target,
            reviewed: { version, approval: null },
          }
        );
        return t`Approved AI access`;
      },
    };
  }
  return undefined;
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
  return {
    state: read === null || read.unserved.length === 0 ? null : read,
    busy,
    failure,
    onAct: (act: Act): void => {
      void run(async (session) => {
        toast.success(await act(session));
        // An admin's gives the access at once; a builder's only asks.
        if (decides) {
          setRechecks((count) => count + 1);
          onConnected();
        }
      });
    },
  };
};

/** What gives the App the access `state` says it misses, as the person may. */
const AccessActions = ({
  app,
  state,
  busy,
  decides,
  onAct,
  within,
  size = "xs",
}: {
  app: ViewedApp;
  state: UnboundState;
  busy: boolean;
  decides: boolean;
  onAct: (act: Act) => void;
  within: "workspace" | "page";
  size?: ActionSize | undefined;
}) => {
  const { t } = useLingui();
  const main = mainVariant(size);
  const first = useFirstAction(
    app.id,
    state.version,
    decides,
    resolveSingle(state)
  );
  return (
    <>
      {first !== undefined && "act" in first ? (
        <Button
          disabled={busy}
          onClick={() => {
            onAct(first.act);
          }}
          size={size}
          variant={decides ? "default" : main}
        >
          {first.label}
        </Button>
      ) : null}
      {first !== undefined && "integration" in first ? (
        <Button size={size} variant={main} asChild>
          <Link
            params={{ integration: first.integration }}
            to="/connectors/$integration"
          >
            {first.label}
          </Link>
        </Button>
      ) : null}
      <ConnectionsLink
        app={app.id}
        label={decides ? t`Review access` : t`Open Connections`}
        size={size}
        variant={first === undefined ? main : "ghost"}
        within={within}
      />
    </>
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
