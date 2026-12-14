import type {
  AppBindingApproval,
  AppBindingsReview,
  BindingApproval,
  BindingState,
  BindingTarget,
  DeclaredResource,
  PendingBindings,
} from "@grasp-os/shared/binding-approvals";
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
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useId } from "react";

import { PendingBindingList } from "../binding-approvals.tsx";
import { changeThenRefresh } from "../change-then-refresh.ts";
import type { Session } from "../core.ts";
import { formatList } from "../format.ts";
import { WithInfo } from "../frame/info-tip.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { brainGrantName } from "./brain-grant-name.ts";

// What an App's actions reach through its declared resources (core's
// resource-bindings.ts): the models, integrations and the Brain
// its current version declares, whether an approval serves each now and,
// when it doesn't, why. An admin approves what serves each one that
// waits, as the inbox and a workflow's page do (binding-approvals.tsx),
// and revokes an approval. Core decides who may (the organization's
// admins, never builders) and checks every approval again.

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

/** Why a binding no longer serves its resource, by its state. */
const stateReasons: Readonly<Partial<Record<BindingState, MessageDescriptor>>> =
  {
    unbound: msg`The app can't use this until an admin connects it.`,
    contract_changed: msg`What it is bound to has changed since the binding was approved. Revoke it and approve it again once you've checked it still fits.`,
    grant_lost: msg`This no longer works: its access was withdrawn, or the AI model is no longer allowed.`,
    unchecked: msg`The app has too many connectors to check them all on this page, so this binding wasn't checked. Its next request is checked as always.`,
  };

const styles = stylex.create({
  body: { display: "flex", flexDirection: "column", gap: space[4] },
  resource: { display: "flex", flexDirection: "column", gap: space[3] },
  badges: { display: "flex", flexWrap: "wrap", gap: space[1] },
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
            {t`The app can no longer use it, and actions waiting on it are cancelled. Connect it again to use it.`}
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

/** One declared resource: what it is, how it is bound, and for admins Revoke. */
const ResourcePart = ({
  app,
  resource,
  teams,
  decides,
  busy,
  decide,
}: {
  app: string;
  resource: DeclaredResource;
  teams: ReadonlyMap<string, string>;
  decides: boolean;
  busy: boolean;
  decide: Decide;
}) => {
  const { t, i18n } = useLingui();
  const facts = useFacts(teams);
  const { alias, kind, state, approval } = resource;
  const reason = stateReasons[state];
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
            <Badge>{i18n._(kindLabels[kind])}</Badge>
            <Badge variant={state === "served" ? "success" : "warning"}>
              {i18n._(stateLabels[state])}
            </Badge>
          </span>
        }
        headingLevel={4}
        id={headingId}
        size="sm"
        title={alias}
      />
      <KeyValueList items={facts(resource)} orientation="horizontal" />
      {kind === "brain" &&
      resource.operations.some(
        (operation) => operation === "remember" || operation === "forget"
      ) ? (
        // What approving the App's writes means, in plain words (core's
        // brain-app-writes.ts): who reads what it saves, and through what.
        <Text size="sm" color="muted">
          {t`This app can save memories in the Brain in its own name, which everyone who uses the app reads through it, and only through it, and it can take its own back.`}
        </Text>
      ) : null}
      {reason === undefined ? null : (
        <Alert live="off" variant="warning">
          <AlertDescription>{i18n._(reason)}</AlertDescription>
        </Alert>
      )}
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
            info={t`The current version of the app no longer uses these, so they do nothing for now.`}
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
 * when the viewer `decides` them (an admin of the organization).
 */
export const ResourceBindings = ({
  page,
  decides,
}: {
  page: ResourcesPage;
  decides: boolean;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { busy, failure, run } = useCoreAction();
  const { review, pending, teams } = page;
  const { app, version, resources, undeclared } = review;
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
            { alias, target, reviewed: { version: reviewed } }
          )
      );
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
                  ? t`The app's actions reach a model, a connector or the Brain only through a binding an admin approves here. Declaring one grants nothing, and revoking a binding stops the next request through it.`
                  : t`The app's actions reach a model, a connector or the Brain only through a binding an admin of your organization approves.`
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
                    onApprove={approve(each.version)}
                    pending={each}
                  />
                </div>
              ))}
              {version === null || resources.length === 0 ? (
                <Text size="sm" color="muted">
                  {t`The app's current version declares no resource for its actions.`}
                </Text>
              ) : (
                // One part each, with a line between them.
                resources.flatMap((resource, index) => [
                  index === 0 ? null : (
                    <Separator decorative key={`line-${resource.alias}`} />
                  ),
                  <ResourcePart
                    app={app}
                    busy={busy}
                    decide={decide}
                    decides={decides}
                    key={resource.alias}
                    resource={resource}
                    teams={teams}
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
