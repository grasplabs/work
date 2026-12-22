import type {
  AppBindingApproval,
  AppBindingsReview,
  BindingApproval,
  BindingState,
  BindingTarget,
  DeclaredResource,
  PendingBindings,
} from "@grasp-os/shared/binding-approvals";
import type {
  ConnectionScope,
  ListedConnection,
  OfferedCatalog,
} from "@grasp-os/shared/connect";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@grasp-os/ui/components/alert-dialog";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import type { KeyValueItem } from "@grasp-os/ui/components/key-value";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Separator } from "@grasp-os/ui/components/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import { Text } from "@grasp-os/ui/components/text";
import { toast } from "@grasp-os/ui/components/toast";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link as RouterLink, useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { ReactElement } from "react";

import { PendingBindingList } from "../binding-approvals.tsx";
import type { PendingBinding } from "../binding-approvals.tsx";
import { changeThenRefresh } from "../change-then-refresh.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import type { Session } from "../core.ts";
import { formatList } from "../format.ts";
import { WithInfo } from "../frame/info-tip.tsx";
import { useCoreAction } from "../use-core-action.ts";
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
import { brainGrantName } from "./brain-grant-name.ts";

// What an App's actions reach through its declared resources (core's
// resource-bindings.ts): the models, integrations and the Brain
// its current version declares, whether an approval serves each now and,
// when it doesn't, why. An admin approves what serves each one that
// waits, as the inbox and a workflow's page do (binding-approvals.tsx),
// grants and binds an unbound connector or Brain in one click, and
// revokes an approval. Non-admin builders can request access in one click
// with the exact tools declared. Core decides who may and checks every
// approval again.

type CatalogEntry = OfferedCatalog["entries"][number];

/** An App's resources, what of them waits, and the teams to name them by. */
export interface ResourcesPage {
  review: AppBindingsReview;
  /** Its live version, while bindings of it wait: for an admin alone. */
  pending: PendingBindings[];
  /**
   * Teams' names by ID, to name a Brain permission's teams (`organization.teams`);
   * a team not here is named by its ID.
   */
  teams: ReadonlyMap<string, string>;
  /** Connections the viewer sees, to offer 1-click connect or access request. */
  connections?: readonly ListedConnection[];
  /** Catalog entries for friendly connector labels and logos. */
  catalog?: readonly CatalogEntry[] | null;
}

const kindLabels: Readonly<
  Record<DeclaredResource["kind"], MessageDescriptor>
> = {
  model: msg`AI`,
  connector: msg`Connector`,
  brain: msg`Brain`,
};

const stateLabels: Readonly<Record<BindingState, MessageDescriptor>> = {
  served: msg`Bound`,
  unbound: msg`Not bound`,
  contract_changed: msg`Not served`,
  grant_lost: msg`Not served`,
  unchecked: msg`Not checked`,
};

const scopeLabels: Readonly<Record<ConnectionScope, MessageDescriptor>> = {
  shared: msg`Shared`,
  personal: msg`Personal — works only for you`,
};

/** Why a binding no longer serves its resource, by its state (never naming "the admin" in an alert). */
const reasonFor = (
  state: BindingState,
  decides: boolean
): MessageDescriptor | undefined => {
  switch (state) {
    case "unbound": {
      return decides
        ? msg`Connect this before this app can use it.`
        : msg`This app can't use this until access is approved.`;
    }
    case "contract_changed": {
      return msg`What it is bound to has changed since the binding was approved. Revoke it and approve it again once you've checked it still fits.`;
    }
    case "grant_lost": {
      return msg`This no longer works: its access was withdrawn, or the AI model is no longer allowed.`;
    }
    case "unchecked": {
      return msg`The App has too many connectors to check them all on this page, so this binding wasn't checked. Its next request is checked as always.`;
    }
    case "served": {
      return undefined;
    }
    default: {
      return state satisfies never;
    }
  }
};

const styles = stylex.create({
  body: { display: "flex", flexDirection: "column", gap: space[4] },
  resource: { display: "flex", flexDirection: "column", gap: space[3] },
  badges: { display: "flex", flexWrap: "wrap", gap: space[1] },
  titleWithMark: {
    display: "inline-flex",
    alignItems: "center",
    gap: space[2],
  },
  actionRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[2],
  },
  quickBlock: {
    display: "flex",
    flexDirection: "column",
    gap: space[2],
  },
  optionRow: {
    display: "inline-flex",
    alignItems: "center",
    gap: space[2],
  },
});

/** A change to what core holds, then the page read again. */
type Decide = (change: (session: Session) => Promise<unknown>) => Promise<void>;

/**
 * A connection as an admin binds it: "<account> on <integration>" (its
 * integration's name for an account it has none of), with the one
 * resource a permission is limited to, where it is.
 */
const useConnectorName = () => {
  const { t } = useLingui();
  return (
    name: string,
    accountName: string | null,
    resource: string | null = null
  ): string => {
    const account = accountName ?? name;
    return resource === null
      ? t`${account} on ${name}`
      : t`${account} on ${name}, ${resource}`;
  };
};

/** What a resource's binding binds it to, named as far as the page can. */
const useBoundTo = (teams: ReadonlyMap<string, string>) => {
  const { t } = useLingui();
  const connectorName = useConnectorName();
  return (approval: NonNullable<DeclaredResource["approval"]>): string => {
    const { target, label } = approval;
    if (target.kind === "model") {
      return target.model;
    }
    const { permissionId: permission } = target;
    if (target.kind === "connector") {
      // Core names the bound connection for everyone who reads the review,
      // while they can see it; its permission otherwise.
      return label.connection === null
        ? t`Permission ${permission}`
        : connectorName(label.connection.name, label.connection.account);
    }
    if (target.kind === "brain" && label.teams !== null) {
      // Core names the bound permission's teams for everyone who reads
      // the review, builders too, who get no choices to name them from.
      return brainGrantName(label.teams, teams);
    }
    // A Brain permission no longer found.
    return t`Permission ${permission}`;
  };
};

/** Revoking `approval` of `app`'s `alias`, once confirmed, as disconnecting is. */
const Revoke = ({
  app,
  alias,
  approval,
  busy,
  decide,
}: {
  app: string;
  alias: string;
  approval: BindingApproval;
  busy: boolean;
  decide: Decide;
}) => {
  const { t } = useLingui();
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          aria-label={t`Revoke the binding of ${alias}`}
          disabled={busy}
          size="sm"
          variant="outline"
        >
          {t`Revoke`}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Revoke the binding of ${alias}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {t`The App can no longer use it, and actions waiting on it are cancelled. Connect it again to use it.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel />
          <AlertDialogAction
            onClick={() => {
              void decide(async (session) => {
                await session.bindingApprovals.revoke(
                  { type: "app", id: app },
                  approval.id
                );
              });
            }}
            variant="destructive"
          >
            {t`Revoke`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

const accountLabelOf = (
  connection: ListedConnection,
  providerLabel: string
): string =>
  connection.accountName !== null && connection.accountName.trim() !== ""
    ? connection.accountName
    : providerLabel;

/** Account selector shown when two or more active connections match a provider. */
const AccountPicker = ({
  eligible,
  parsed,
  display,
  value,
  onChoose,
}: {
  eligible: readonly ListedConnection[];
  parsed: ParsedConnectorContract;
  display: ConnectorDisplay;
  value: string | null;
  onChoose: (id: string) => void;
}) => {
  const { t, i18n } = useLingui();
  const providerLabel = display.label;
  if (eligible.length < 2) {
    return null;
  }
  const selectItems = eligible.map((connection) => ({
    value: connection.id,
    label: accountLabelOf(connection, providerLabel),
    description: i18n._(scopeLabels[connection.scope]),
  }));
  return (
    <Select
      items={selectItems}
      onValueChange={(next) => {
        if (next !== null) {
          onChoose(next);
        }
      }}
      value={value}
    >
      <SelectTrigger
        aria-label={t`Choose a ${providerLabel} account`}
        size="sm"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {eligible.map((connection) => {
          const account = accountLabelOf(connection, providerLabel);
          return (
            <SelectItem
              description={i18n._(scopeLabels[connection.scope])}
              key={connection.id}
              label={account}
              value={connection.id}
            >
              <span {...stylex.props(styles.optionRow)}>
                <ProviderMark
                  id={parsed.iconId}
                  logo={display.logo}
                  name={providerLabel}
                  size="xs"
                />
                <span>{account}</span>
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
};

/** 1-click admin Grant & Bind or builder Request access for a connector resource. */
const ConnectorQuickResolve = ({
  app,
  version,
  resource,
  parsed,
  display,
  eligible,
  decides,
  builds,
  busy,
  decide,
}: {
  app: string;
  version: number;
  resource: DeclaredResource;
  parsed: ParsedConnectorContract;
  display: ConnectorDisplay;
  eligible: readonly ListedConnection[];
  decides: boolean;
  builds: boolean;
  busy: boolean;
  decide: Decide;
}) => {
  const { t } = useLingui();
  const [chosenId, setChosenId] = useState<string>(eligible[0]?.id ?? "");
  if (resource.actions.length === 0 || (!decides && !builds)) {
    return null;
  }
  const providerLabel = display.label;
  const selected = eligible.find(({ id }) => id === chosenId) ?? eligible.at(0);

  if (eligible.length === 0) {
    return (
      <div {...stylex.props(styles.actionRow)}>
        <Button size="sm" variant="outline" asChild>
          <RouterLink
            params={{ integration: parsed.integrationKey }}
            to="/connectors/$integration"
          >
            {t`Connect ${providerLabel}`}
          </RouterLink>
        </Button>
      </div>
    );
  }

  const single = eligible.length === 1 ? eligible[0] : undefined;
  const account =
    single === undefined ? undefined : accountLabelOf(single, providerLabel);
  const isPersonal = selected?.scope === "personal";

  return (
    <div {...stylex.props(styles.quickBlock)}>
      <div {...stylex.props(styles.actionRow)}>
        <AccountPicker
          display={display}
          eligible={eligible}
          onChoose={setChosenId}
          parsed={parsed}
          value={selected?.id ?? null}
        />
        {decides ? (
          <Button
            disabled={busy || selected === undefined}
            onClick={() => {
              if (selected === undefined) {
                return;
              }
              void decide(async (session) => {
                await connectConnectorResource(session, {
                  appId: app,
                  version,
                  alias: resource.alias,
                  contract: parsed.contract,
                  actions: resource.actions,
                  connectionId: selected.id,
                });
                toast.success(t`Connected ${providerLabel}`);
              });
            }}
            size="sm"
            variant="default"
          >
            {account === undefined ? t`Connect` : t`Connect ${account}`}
          </Button>
        ) : (
          <Button
            disabled={busy || selected === undefined}
            onClick={() => {
              if (selected === undefined) {
                return;
              }
              void decide(async (session) => {
                const outcome = await requestConnectorResource(session, {
                  appId: app,
                  alias: resource.alias,
                  contract: parsed.contract,
                  actions: resource.actions,
                  connectionId: selected.id,
                });
                toast.success(
                  outcome.alreadyExists
                    ? t`Access for ${providerLabel} is already waiting for approval.`
                    : t`Requested access to ${providerLabel}`
                );
              });
            }}
            size="sm"
            variant="outline"
          >
            {t`Request access`}
          </Button>
        )}
      </div>
      {isPersonal ? (
        <Text color="muted" size="xs">
          {t`Personal connection — works only for you.`}
        </Text>
      ) : null}
    </div>
  );
};

/** 1-click admin Grant & Bind or builder Request access for a Brain resource. */
const BrainQuickResolve = ({
  app,
  version,
  alias,
  decides,
  builds,
  busy,
  decide,
}: {
  app: string;
  version: number;
  alias: string;
  decides: boolean;
  builds: boolean;
  busy: boolean;
  decide: Decide;
}) => {
  const { t } = useLingui();
  if (!decides && !builds) {
    return null;
  }
  if (decides) {
    return (
      <div {...stylex.props(styles.actionRow)}>
        <Button
          disabled={busy}
          onClick={() => {
            void decide(async (session) => {
              await connectBrainResource(session, {
                appId: app,
                version,
                alias,
              });
              toast.success(t`Connected the Brain`);
            });
          }}
          size="sm"
          variant="default"
        >
          {t`Connect the Brain`}
        </Button>
      </div>
    );
  }
  return (
    <div {...stylex.props(styles.actionRow)}>
      <Button
        disabled={busy}
        onClick={() => {
          void decide(async (session) => {
            const outcome = await requestBrainResource(session, {
              appId: app,
              alias,
            });
            toast.success(
              outcome.alreadyExists
                ? t`Brain access is already waiting for approval.`
                : t`Requested access to the Brain`
            );
          });
        }}
        size="sm"
        variant="outline"
      >
        {t`Request access`}
      </Button>
    </div>
  );
};

/** What `resource` declares, and what it is bound to, as facts. */
const useFacts = (teams: ReadonlyMap<string, string>) => {
  const { t } = useLingui();
  const boundTo = useBoundTo(teams);
  return (resource: DeclaredResource): KeyValueItem[] => {
    const { contract, actions, operations, approval } = resource;
    const tokens = resource.maxOutputTokens;
    const facts: (KeyValueItem | null)[] = [
      contract === null
        ? null
        : { id: "contract", label: t`Contract`, value: contract, mono: true },
      actions.length === 0
        ? null
        : { id: "actions", label: t`Actions`, value: formatList(actions) },
      operations.length === 0
        ? null
        : {
            id: "operations",
            label: t`Operations`,
            value: formatList(operations),
          },
      tokens === null
        ? null
        : {
            id: "output",
            label: t`Output`,
            value: t`At most ${tokens} tokens an answer`,
          },
      approval === null
        ? null
        : {
            id: "bound",
            label: t`Bound to`,
            value: boundTo(approval),
            mono: approval.target.kind === "model",
          },
    ];
    return facts.filter((fact) => fact !== null);
  };
};

/** Renders quick-resolve controls for an unbound/lost connector or Brain resource. */
const ResourceQuickResolve = ({
  app,
  version,
  resource,
  parsed,
  display,
  eligible,
  decides,
  builds,
  busy,
  decide,
}: {
  app: string;
  version: number;
  resource: DeclaredResource;
  parsed: ParsedConnectorContract | null;
  display: ConnectorDisplay | null;
  eligible: readonly ListedConnection[];
  decides: boolean;
  builds: boolean;
  busy: boolean;
  decide: Decide;
}) => {
  if (resource.kind === "connector" && parsed !== null && display !== null) {
    return (
      <ConnectorQuickResolve
        app={app}
        builds={builds}
        busy={busy}
        decide={decide}
        decides={decides}
        display={display}
        eligible={eligible}
        parsed={parsed}
        resource={resource}
        version={version}
      />
    );
  }
  if (resource.kind === "brain") {
    return (
      <BrainQuickResolve
        alias={resource.alias}
        app={app}
        builds={builds}
        busy={busy}
        decide={decide}
        decides={decides}
        version={version}
      />
    );
  }
  return null;
};

/** One declared resource: what it is, how it is bound, and quick actions. */
const ResourcePart = ({
  app,
  version,
  resource,
  teams,
  connections,
  catalog,
  decides,
  builds,
  inPending,
  busy,
  decide,
}: {
  app: string;
  version: number | null;
  resource: DeclaredResource;
  teams: ReadonlyMap<string, string>;
  connections: readonly ListedConnection[];
  catalog: readonly CatalogEntry[] | null;
  decides: boolean;
  builds: boolean;
  /** Whether an admin pending-approval card above already offers controls for this alias. */
  inPending: boolean;
  busy: boolean;
  decide: Decide;
}) => {
  const { t, i18n } = useLingui();
  const facts = useFacts(teams);
  const { alias, kind, state, approval } = resource;
  const reason = reasonFor(state, decides);
  const parsed =
    kind === "connector" ? parseConnectorContract(resource.contract) : null;
  const display =
    parsed === null ? null : connectorDisplay(parsed, catalog, connections);
  const eligible =
    parsed === null ? [] : eligibleConnections(parsed, connections);
  const canQuickResolve =
    version !== null &&
    (state === "unbound" || state === "grant_lost") &&
    !(decides && inPending);
  const brainWrites =
    kind === "brain" &&
    resource.operations.some(
      (operation) => operation === "remember" || operation === "forget"
    );
  // Named by its heading, so a screen reader lists each resource by its alias.
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} {...stylex.props(styles.resource)}>
      <SectionHeader
        actions={
          approval === null || !decides ? undefined : (
            <Revoke
              alias={alias}
              app={app}
              approval={approval}
              busy={busy}
              decide={decide}
            />
          )
        }
        badge={
          <span {...stylex.props(styles.badges)}>
            {parsed === null ? (
              <Badge>{i18n._(kindLabels[kind])}</Badge>
            ) : (
              <Badge variant="secondary">{alias}</Badge>
            )}
            <Badge variant={state === "served" ? "success" : "warning"}>
              {i18n._(stateLabels[state])}
            </Badge>
          </span>
        }
        headingLevel={4}
        id={headingId}
        size="sm"
        title={
          parsed === null || display === null ? (
            alias
          ) : (
            <span {...stylex.props(styles.titleWithMark)}>
              <ProviderMark
                id={parsed.iconId}
                logo={display.logo}
                name={display.label}
                size="xs"
              />
              <span>{display.label}</span>
            </span>
          )
        }
      />
      <KeyValueList items={facts(resource)} orientation="horizontal" />
      {brainWrites ? (
        // What approving the App's writes means, in plain words (core's
        // brain/app-write-gate.ts): who reads what it saves, and through what.
        <Text size="sm" color="muted">
          {t`This App can save memories in the Brain in its own name, which everyone who uses the App reads through it, and only through it, and it can take its own back.`}
        </Text>
      ) : null}
      {reason === undefined ? null : (
        <Alert live="off" variant="warning">
          <AlertDescription>{i18n._(reason)}</AlertDescription>
        </Alert>
      )}
      {canQuickResolve ? (
        <ResourceQuickResolve
          app={app}
          builds={builds}
          busy={busy}
          decide={decide}
          decides={decides}
          display={display}
          eligible={eligible}
          parsed={parsed}
          resource={resource}
          version={version}
        />
      ) : null}
    </section>
  );
};

/** Approvals of declarations the current version no longer makes. */
const Undeclared = ({
  app,
  bindings,
  decides,
  busy,
  decide,
}: {
  app: string;
  bindings: AppBindingApproval[];
  decides: boolean;
  busy: boolean;
  decide: Decide;
}) => {
  const { t, i18n } = useLingui();
  return (
    <Card size="sm" asChild>
      <section aria-label={t`No longer declared`}>
        <CardHeader>
          <WithInfo
            of="title"
            info={t`The current version of the App no longer uses these, so they do nothing for now.`}
          >
            <CardTitle level={3}>{t`No longer declared`}</CardTitle>
          </WithInfo>
        </CardHeader>
        <CardContent flush>
          <Table aria-label={t`No longer declared`} density="compact">
            <TableHeader>
              <TableRow>
                <TableHead>{t`Resource`}</TableHead>
                <TableHead>{t`Kind`}</TableHead>
                <TableHead aria-label={t`Actions`} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {bindings.map((binding) => (
                <TableRow key={binding.id}>
                  <TableCell rowHeader>{binding.alias}</TableCell>
                  <TableCell>{i18n._(kindLabels[binding.kind])}</TableCell>
                  <TableCell align="end">
                    {decides ? (
                      <Revoke
                        alias={binding.alias}
                        app={app}
                        approval={binding}
                        busy={busy}
                        decide={decide}
                      />
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </section>
    </Card>
  );
};

/**
 * The App's declared resources and their bindings; with the controls
 * when the viewer `decides` them (an admin of the organization) or
 * `builds` the App (to request access in one click).
 */
export const ResourceBindings = ({
  page,
  decides,
  builds = false,
}: {
  page: ResourcesPage;
  decides: boolean;
  builds?: boolean;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { busy, failure, run } = useCoreAction();
  const { review, pending, teams, connections = [], catalog = null } = page;
  const { app, version, resources, undeclared } = review;
  const resourcesByAlias = new Map(
    resources.map((resource) => [resource.alias, resource])
  );
  const pendingAliases = new Set(
    pending.flatMap((each) => each.bindings.map(({ alias }) => alias))
  );
  const decide: Decide = async (change) => {
    await run(async (session) => {
      await changeThenRefresh(
        async () => await change(session),
        async () => {
          // `sync` waits for the loader, so the controls stay off until
          // what they act on is back.
          await router.invalidate({ sync: true });
        }
      );
    });
  };
  const approve =
    (reviewed: number) =>
    async (alias: string, target: BindingTarget): Promise<void> => {
      await decide(
        async (session) =>
          await session.bindingApprovals.approve(
            { type: "app", id: app },
            {
              alias,
              target,
              // Listed as it waits: nothing served it.
              reviewed: { version: reviewed, approval: null },
            }
          )
      );
    };
  const emptyBindingControl = (
    reviewedVersion: number,
    binding: PendingBinding
  ): ReactElement | null => {
    const resource = resourcesByAlias.get(binding.alias);
    if (binding.kind === "connector" && resource !== undefined) {
      const parsed = parseConnectorContract(
        resource.contract ?? binding.contractId
      );
      if (parsed !== null && resource.actions.length > 0) {
        const display = connectorDisplay(parsed, catalog, connections);
        const eligible = eligibleConnections(parsed, connections);
        return (
          <ConnectorQuickResolve
            app={app}
            builds={builds}
            busy={busy}
            decide={decide}
            decides={decides}
            display={display}
            eligible={eligible}
            parsed={parsed}
            resource={resource}
            version={reviewedVersion}
          />
        );
      }
    }
    if (binding.kind === "brain") {
      return (
        <BrainQuickResolve
          alias={binding.alias}
          app={app}
          builds={builds}
          busy={busy}
          decide={decide}
          decides={decides}
          version={reviewedVersion}
        />
      );
    }
    return null;
  };
  return (
    <>
      <Card size="sm" asChild>
        <section aria-label={t`Resources`}>
          <CardHeader>
            <WithInfo
              of="title"
              info={
                decides
                  ? t`The App's actions reach a model, a connector or the Brain only through a binding an admin approves here. Declaring one grants nothing, and revoking a binding stops the next request through it.`
                  : t`The App's actions reach a model, a connector or the Brain only through a binding an admin of your organization approves.`
              }
            >
              <CardTitle level={3}>{t`Resources`}</CardTitle>
            </WithInfo>
          </CardHeader>
          <CardContent>
            <div {...stylex.props(styles.body)}>
              {pending.map((each) => (
                <div key={each.version} {...stylex.props(styles.resource)}>
                  <Text as="p" size="sm" weight="medium">
                    {t`Waiting for your approval`}
                  </Text>
                  <PendingBindingList
                    busy={busy}
                    catalog={catalog}
                    connections={connections}
                    onApprove={approve(each.version)}
                    pending={each}
                    renderEmpty={(binding): ReactElement | null =>
                      emptyBindingControl(each.version, binding)
                    }
                  />
                </div>
              ))}
              {version === null || resources.length === 0 ? (
                <Text size="sm" color="muted">
                  {t`The App's current version declares no resource for its actions.`}
                </Text>
              ) : (
                // One part each, with a line between them.
                resources.flatMap((resource, index) => [
                  index === 0 ? null : (
                    <Separator decorative key={`line-${resource.alias}`} />
                  ),
                  <ResourcePart
                    app={app}
                    builds={builds}
                    busy={busy}
                    catalog={catalog}
                    connections={connections}
                    decide={decide}
                    decides={decides}
                    inPending={pendingAliases.has(resource.alias)}
                    key={resource.alias}
                    resource={resource}
                    teams={teams}
                    version={version}
                  />,
                ])
              )}
              {failure === undefined ? null : (
                <Alert variant="destructive">
                  <AlertDescription>{failure}</AlertDescription>
                </Alert>
              )}
            </div>
          </CardContent>
        </section>
      </Card>
      {undeclared.length === 0 ? null : (
        <Undeclared
          app={app}
          bindings={undeclared}
          busy={busy}
          decide={decide}
          decides={decides}
        />
      )}
    </>
  );
};
