import { bindingErrors } from "@grasp-os/shared/binding-approvals";
import type {
  BindingApprovalInput,
  BindingTarget,
  DecisionAsks,
  ServedAsks,
  ListedBindingApproval,
  PendingBindings,
} from "@grasp-os/shared/binding-approvals";
import type {
  WorkflowFile,
  WorkflowResourceVersion,
} from "@grasp-os/shared/workflow-resources";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import {
  AlertDialog,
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
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "@grasp-os/ui/components/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import { Text } from "@grasp-os/ui/components/text";
import { CableIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n } from "@lingui/core";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import { integrationsOf, stateOf } from "../connections/integrations.ts";
import type { Integration } from "../connections/integrations.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import type { Session } from "../core/core.ts";
import { loadFromCore, orNull } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCoreAction } from "../core/use-core-action.ts";
import { useCore } from "../core/use-core.ts";
import {
  BindingFrame,
  deciderNames,
  DecidersChoice,
  PendingBindingList,
  targetWords,
} from "../decisions/binding-approvals.tsx";
import type { KnownNames } from "../decisions/binding-approvals.tsx";
import {
  AsksNotes,
  pickedOf,
  uncoveredOf,
  useAskedNames,
} from "../decisions/decision-asks.tsx";
import { ErrorText } from "../errors/error-text.tsx";
import { formatBytes, formatDateTime, formatList } from "../format.ts";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import type { PeopleAndTeams } from "../people/people-teams-picker.tsx";
import { personOf } from "./activity-words.ts";
import type { Names } from "./activity-words.ts";
import { purposesOf } from "./binding-purposes.ts";
import { useHeldDialog } from "./held-dialog.ts";
import { useLiveVersion } from "./live-version.ts";
import { SectionCard } from "./section-card.tsx";
import { servingApproval, workflowAppsOf } from "./workflow-apps.ts";
import type { WorkflowApps } from "./workflow-apps.ts";

// A workflow's What it may use, a dialog of its Settings (prototype `inside-files.tsx`,
// `inside-connectors.tsx`): for the organization's admins, what it reaches
// that waits for their approval, approved here, as a start refused for it
// says; the live version's bindings and the connector approvals that still
// serve runs on other versions, with who approved what and when. Admins
// can revoke each approval independently. The tab also lists the apps
// it works in, each with whether it is connected; and the files its runs
// wrote, what they are and never what they hold.
// Each part is read on its own, each time the tab opens, and says on its
// own why it failed: the apps read the catalog and connections from
// connect (a cold catalog can take seconds), which no other tab needs, so
// the page never waits for them.

const styles = stylex.create({
  tab: { display: "flex", flexDirection: "column", gap: space["6"] },
  versions: { display: "flex", flexDirection: "column", gap: space["4"] },
  version: { display: "flex", flexDirection: "column", gap: space["2"] },
  approved: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  approvedWords: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    minWidth: 0,
  },
  loading: { padding: space["4"] },
});

/** One part of the tab, on a card of its own under its title. */
const Section = ({
  title,
  flush = false,
  info,
  children,
}: {
  title: string;
  flush?: boolean;
  /** More about it behind the info mark beside its title. */
  info?: string;
  children: ReactNode;
}) => (
  <SectionCard
    flush={flush}
    title={title}
    {...(info === undefined ? {} : { info })}
  >
    {children}
  </SectionCard>
);

/** How a connected app stands, in words: a badge only when it needs someone. */
const ConnectedState = ({ integration }: { integration: Integration }) => {
  const { t } = useLingui();
  const state = stateOf(integration);
  if (state === "needs_reauth") {
    return (
      <Badge size="sm" variant="warning">
        {t`Needs someone to sign in again`}
      </Badge>
    );
  }
  return (
    <Badge size="sm" variant="success">
      {t({ message: "Connected", context: "state of one app" })}
    </Badge>
  );
};

const Apps = ({ apps }: { apps: WorkflowApps }) => {
  const { t, i18n } = useLingui();
  const unconnected = apps.unconnected.map(({ alias, contractId }) => ({
    alias,
    contractId,
    kind: "connector" as const,
  }));
  const purposeFor = purposesOf(unconnected, i18n);
  if (apps.connected.length === 0 && apps.unconnected.length === 0) {
    return (
      <Empty size="sm">
        <EmptyHeader>
          <EmptyDescription>{t`It works in no app.`}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <ItemGroup separated>
      {apps.connected.map((integration) => (
        <Item asChild key={integration.key} size="xs">
          <Link
            params={{ integration: integration.key }}
            to="/connectors/$integration"
          >
            <ItemMedia>
              {/* The app's own mark, as Integrations draws it. */}
              <ProviderMark
                id={integration.id}
                logo={integration.logo}
                name={integration.name}
              />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{integration.name}</ItemTitle>
            </ItemContent>
            <ItemActions>
              <ConnectedState integration={integration} />
            </ItemActions>
          </Link>
        </Item>
      ))}
      {unconnected.map((binding) => (
        <Item key={binding.alias} size="xs">
          <ItemMedia>
            <Icon icon={CableIcon} />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{purposeFor(binding).title}</ItemTitle>
          </ItemContent>
          <ItemActions>
            <Badge size="sm" variant="warning">{t`Not connected`}</Badge>
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
  );
};

const Files = ({ files }: { files: WorkflowFile[] }) => {
  const { t } = useLingui();
  if (files.length === 0) {
    return (
      <Empty size="sm">
        <EmptyHeader>
          <EmptyDescription>{t`Its runs have written no file you may see.`}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <Table aria-label={t`Files its runs wrote`}>
      <TableHeader>
        <TableRow>
          <TableHead>{t`Name`}</TableHead>
          <TableHead>{t`Type`}</TableHead>
          <TableHead>{t`Size`}</TableHead>
          <TableHead>{t`Written`}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {files.map((file) => (
          <TableRow key={file.id}>
            <TableCell>{file.name}</TableCell>
            <TableCell>{file.type}</TableCell>
            <TableCell>{formatBytes(file.size)}</TableCell>
            <TableCell>{formatDateTime(file.writtenAt)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
};

/** What the page calls binding `alias` of `bindings`. */
const calledIn = (
  bindings: Parameters<typeof purposesOf>[0],
  alias: string,
  i18n: I18n
): string => {
  const binding = bindings.find((each) => each.alias === alias);
  return binding === undefined
    ? alias
    : purposesOf(bindings, i18n)(binding).called;
};

/**
 * What of whom the live version asks its approval `approval` leaves out,
 * and what to do: an admin approves again, who answers as approved with
 * whom it asks to add; its builders are told who can.
 */
const LeftOut = ({
  asks,
  approval,
  called,
  known,
  busy,
  approves,
  onApprove,
}: {
  asks: DecisionAsks;
  approval: ListedBindingApproval;
  called: string;
  /** The names of those approved. */
  known: KnownNames;
  busy: boolean;
  approves: boolean;
  onApprove: (alias: string, target: BindingTarget) => Promise<void>;
}) => {
  const { t } = useLingui();
  const nameOf = useAskedNames(asks);
  const [changing, setChanging] = useState(false);
  const out = uncoveredOf(asks);
  const { target } = approval;
  if (out.length === 0 || target.kind !== "decision") {
    return <AsksNotes asks={asks} />;
  }
  const names = formatList(out.map(nameOf));
  const approved = deciderNames(target.deciders, known);
  return (
    <>
      <Alert appearance="subtle" variant="warning">
        <AlertTitle>{t`This approval leaves someone out`}</AlertTitle>
        <AlertDescription>
          {/* Changing who answers says it by itself, as they are picked. */}
          {changing
            ? null
            : `${t`Not included: ${names}. Runs stop when they ask someone who isn't included.`} `}
          {approves
            ? t`Approving again replaces this approval, and runs still waiting for an answer under it stop.`
            : t`Ask an admin to include them, or change who decides in the workflow.`}
        </AlertDescription>
        {approves ? (
          <AlertAction>
            {/* One button, so focus stays on it: Cancel leaves it as approved. */}
            <Button
              disabled={busy}
              onClick={() => {
                setChanging(!changing);
              }}
              size="xs"
              variant="outline"
            >
              {changing ? t`Cancel` : t`Change who answers`}
            </Button>
          </AlertAction>
        ) : null}
      </Alert>
      {changing ? (
        <DecidersChoice
          alias={approval.alias}
          asks={asks}
          busy={busy}
          called={called}
          chosen={target.deciders.map((decider, index) =>
            pickedOf(decider, (id) => approved[index] ?? id)
          )}
          onApprove={onApprove}
        />
      ) : (
        <AsksNotes asks={asks} />
      )}
    </>
  );
};

/**
 * Approves as reviewed, or says another admin's change came first
 * ("conflict"): never tried again over it. Outside the components, as `try` is.
 */
const approveReviewed = async (
  session: Session,
  workflow: string,
  input: BindingApprovalInput
): Promise<"approved" | "conflict"> => {
  try {
    await session.bindingApprovals.approve(
      { type: "workflow", id: workflow },
      input
    );
    return "approved";
  } catch (error) {
    if (bindingErrors.codeOf(error) === "binding.conflict") {
      return "conflict";
    }
    throw error;
  }
};

/** What an approval comes to, told to the tab, which says it. */
interface ApprovingHeard {
  /** One starts. */
  onApproving: () => void;
  /** One is made, of what the page calls the binding. */
  onApproved: (called: string) => void;
  /** Another admin, or a new version, came first: what is shown is no longer so. */
  onConflict: () => void;
}

/**
 * Approves a binding of version `version` of workflow `workflow`, in place
 * of `approval`, the one shown serving it (null for none).
 */
const useApproving = (
  workflow: string,
  { onApproving, onApproved, onConflict }: ApprovingHeard
) => {
  const { busy, failure, run } = useCoreAction();
  const approve =
    (
      version: number,
      approval: string | null,
      calledOf: (alias: string) => string
    ) =>
    async (alias: string, target: BindingTarget): Promise<void> => {
      onApproving();
      const went = await run(
        async (session) =>
          await approveReviewed(session, workflow, {
            alias,
            target,
            reviewed: { version, approval },
          })
      );
      if (went === "approved") {
        onApproved(calledOf(alias));
      } else if (went === "conflict") {
        onConflict();
      }
    };
  return { busy, failure, approve };
};

/**
 * The live version of workflow `workflow`, while its bindings wait, each
 * binding approved for it.
 * What was approved is said by the tab, not here: approving the last one
 * leaves nothing waiting, and this part goes with it.
 */
const Waiting = ({
  workflow,
  pending,
  heard,
}: {
  workflow: string;
  pending: readonly PendingBindings[];
  heard: ApprovingHeard;
}) => {
  const { i18n } = useLingui();
  const { busy, failure, approve } = useApproving(workflow, heard);
  return (
    <div {...stylex.props(styles.versions)}>
      {pending.map((each) => (
        <div key={each.version} {...stylex.props(styles.version)}>
          <PendingBindingList
            busy={busy}
            onApprove={approve(each.version, null, (alias) =>
              calledIn(each.bindings, alias, i18n)
            )}
            pending={each}
            purposes={purposesOf(each.bindings, i18n)}
          />
        </div>
      ))}
      <ErrorText>{failure}</ErrorText>
    </div>
  );
};

/**
 * What an active approval serves: the live version; the other version, by
 * number, its connection was approved for; or only "earlier" ones, whose
 * declaration the live version dropped or changed, and a later one may
 * have again.
 */
type Serves = "live" | "earlier" | number;

/** What revoking an approval says, by what it serves: its button, and what the dialog asks. */
const useRevokeWords = (): ((
  alias: string,
  serves: Serves
) => { label: string; title: string; about: string }) => {
  const { t } = useLingui();
  return (alias, serves) => {
    if (serves === "live") {
      return {
        label: t`Revoke permission for ${alias}`,
        title: t`Revoke permission for ${alias}?`,
        about: t`The workflow can't start until ${alias} is approved again. Runs that rely on this approval will fail the next time they use it.`,
      };
    }
    if (serves === "earlier") {
      return {
        label: t`Revoke earlier permission for ${alias}`,
        title: t`Revoke earlier permission for ${alias}?`,
        about: t`The live version doesn't use this. Runs of earlier versions that rely on it will fail the next time they use it, and a later version that asks for it needs a new approval.`,
      };
    }
    return {
      label: t`Revoke permission for ${alias} in version ${{ otherVersion: serves }}`,
      title: t`Revoke permission for ${alias} in version ${{ otherVersion: serves }}?`,
      about: t`Runs on version ${{ otherVersion: serves }} will fail the next time they use ${alias}. Other versions keep their access.`,
    };
  };
};

/** Revoke, asked again first: the dialog stays open while it works, and says why it failed. */
const RevokeBinding = ({
  alias,
  serves,
  busy,
  revoke,
}: {
  alias: string;
  serves: Serves;
  busy: boolean;
  revoke: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const dialog = useHeldDialog();
  const words = useRevokeWords()(alias, serves);
  return (
    <AlertDialog onOpenChange={dialog.handleOpenChange} open={dialog.open}>
      <AlertDialogTrigger asChild>
        <Button
          aria-label={words.label}
          disabled={busy}
          size="sm"
          variant="outline"
        >
          {t`Revoke`}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{words.title}</AlertDialogTitle>
          <AlertDialogDescription>{words.about}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel />
          <Button
            errorText={t`Not revoked`}
            onClick={async () => {
              await dialog.hold(revoke);
            }}
            variant="destructive"
          >
            {t`Revoke`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/**
 * What serves the live version, then, for who may revoke them, the active
 * approvals it doesn't use: they still serve runs of other versions, and a
 * later version that asks for the same. Each revoke names one approval.
 */
const Approved = ({
  workflow,
  current,
  currentVersion,
  read: { approvals, asks },
  names,
  known,
  revokes,
  heard,
  onSaid,
  onChanged,
}: {
  workflow: string;
  current: WorkflowResourceVersion | undefined;
  currentVersion: number | null;
  read: ApprovalsRead;
  names: Names;
  /** Whom its approvals may name. */
  known: KnownNames;
  revokes: boolean;
  heard: ApprovingHeard;
  /** What was done last, which the tab says, or nothing once another starts. */
  onSaid: (said?: string) => void;
  onChanged: () => void;
}) => {
  const { t, i18n } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const approving = useApproving(workflow, heard);
  const serving = new Set(
    (current?.bindings ?? []).map(
      (binding) =>
        servingApproval(binding, current?.version ?? 0, approvals)?.id
    )
  );
  const others = revokes
    ? approvals.filter(
        ({ id, status }) => status === "active" && !serving.has(id)
      )
    : [];
  const servesOf = (approval: ListedBindingApproval): Serves => {
    if (serving.has(approval.id)) {
      return "live";
    }
    return approval.kind === "connector" ? approval.reviewedVersion : "earlier";
  };
  const purposeFor = purposesOf(
    [...others, ...(current?.bindings ?? [])],
    i18n
  );
  const revoke = async (approval: ListedBindingApproval): Promise<void> => {
    onSaid();
    const { called: alias } = purposeFor(approval);
    const revoked = await run(async (session) => {
      await session.bindingApprovals.revoke(
        { type: "workflow", id: workflow },
        approval.id
      );
      return true;
    });
    if (revoked !== true) {
      // The dialog stays open; why is said under the bindings.
      throw new Error("It wasn't revoked.");
    }
    const serves = servesOf(approval);
    onSaid(
      typeof serves === "number"
        ? t`Revoked ${alias} for version ${{ otherVersion: serves }}.`
        : t`Revoked: ${alias}.`
    );
    onChanged();
  };
  const row = (approval: ListedBindingApproval) => {
    const { alias, kind, reviewedVersion } = approval;
    const serves = servesOf(approval);
    const approver = personOf(
      { ...names, people: known.people },
      approval.approvedBy
    );
    const at = formatDateTime(approval.approvedAt);
    const purpose = purposeFor(approval);
    // Only what core compared with this very approval, for the version shown.
    const asked = asks?.find(
      (each) =>
        each.alias === alias &&
        each.version === currentVersion &&
        each.approval === approval.id
    );
    return (
      <BindingFrame
        alias={alias}
        contractId={approval.contractId}
        key={approval.id}
        kind={kind}
        purpose={purpose.title}
      >
        <div {...stylex.props(styles.approved)}>
          <span {...stylex.props(styles.approvedWords)}>
            {typeof serves === "number" ? (
              <Text
                as="span"
                size="sm"
                weight="medium"
              >{t`Version ${{ otherVersion: serves }}`}</Text>
            ) : null}
            <span>{targetWords(approval.target, approval.label, known)}</span>
            <Text
              as="span"
              color="muted"
              size="sm"
            >{t`Approved by ${approver} on ${at}`}</Text>
          </span>
          {revokes ? (
            <RevokeBinding
              alias={purpose.called}
              serves={serves}
              busy={busy}
              revoke={async () => {
                await revoke(approval);
              }}
            />
          ) : null}
        </div>
        {kind === "decision" && asked !== undefined ? (
          <LeftOut
            approval={approval}
            approves={revokes}
            asks={asked}
            busy={busy || approving.busy}
            called={purpose.called}
            known={known}
            onApprove={approving.approve(
              currentVersion ?? reviewedVersion,
              approval.id,
              () => purpose.called
            )}
          />
        ) : null}
        {kind === "decision" && serves === "live" && asks === null ? (
          <Text color="muted" size="sm">
            {t`Grasp couldn't check whom this workflow asks. Reload the page in a moment.`}
          </Text>
        ) : null}
      </BindingFrame>
    );
  };
  const currentBindings = ({
    version,
    label,
    bindings,
  }: WorkflowResourceVersion) => {
    const named = label ?? t`v${version}`;
    if (bindings.length === 0) {
      return (
        <Empty size="sm">
          <EmptyHeader>
            <EmptyDescription>{t`Live version ${named} needs no approval.`}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      );
    }
    return (
      <div {...stylex.props(styles.version)}>
        <Text as="p" size="sm" weight="medium">{t`Live version ${named}`}</Text>
        <ItemGroup aria-label={t`Permissions of version ${named}`}>
          {bindings.map((binding) => {
            const approval = servingApproval(binding, version, approvals);
            return approval === undefined ? (
              <BindingFrame
                alias={binding.alias}
                contractId={binding.contractId}
                key={binding.alias}
                kind={binding.kind}
                purpose={purposeFor(binding).title}
              >
                <span>
                  <Badge
                    size="sm"
                    variant="warning"
                  >{t`Waiting for an admin's approval`}</Badge>
                </span>
              </BindingFrame>
            ) : (
              row(approval)
            );
          })}
        </ItemGroup>
      </div>
    );
  };
  return (
    <>
      {current === undefined ? null : (
        <Section title={t`Permissions`}>{currentBindings(current)}</Section>
      )}
      {others.length === 0 ? null : (
        <Section title={t`Not used by the live version`}>
          <ItemGroup>{others.map(row)}</ItemGroup>
        </Section>
      )}
      <ErrorText>{failure ?? approving.failure}</ErrorText>
    </>
  );
};

/**
 * A part of the tab: loading until read, then its content or why not,
 * read again with `reread` or `again`.
 */
const Part = <T,>({
  loaded,
  again,
  reread,
  children,
}: {
  loaded: Loaded<T> | undefined;
  /** Starts reading it again, where nothing says when that is done. */
  again?: (() => void) | undefined;
  reread?: (() => Promise<void>) | undefined;
  children: (data: T) => ReactNode;
}): ReactNode => {
  if (loaded === undefined) {
    return (
      <div {...stylex.props(styles.loading)}>
        <LoadingLines />
      </div>
    );
  }
  return loaded.state === "ready" ? (
    children(loaded.data)
  ) : (
    <NotLoadedState again={again} page={loaded} reread={reread} />
  );
};

/** What approves the workflow's bindings, and whom its live version asks to decide. */
interface ApprovalsRead {
  approvals: readonly ListedBindingApproval[];
  /** None for who doesn't build it; null when only that couldn't be read. */
  asks: readonly ServedAsks[] | null;
}

/** Read together, so no approval shows against whom it was asked of before. */
const readApprovals = async (
  session: Session,
  workflow: string,
  builds: boolean
): Promise<ApprovalsRead> => {
  const [approvals, asks] = await Promise.all([
    session.bindingApprovals.list({ type: "workflow", id: workflow }),
    builds
      ? orNull(async () => await session.bindingApprovals.asks(workflow))
      : [],
  ]);
  return { approvals, asks };
};

/**
 * The apps workflow `workflow` works in: the catalog and the connections
 * Integrations reads, which of them serve it, and the connector bindings
 * of `current`, its live version, that nothing serves yet.
 */
const readApps = async (
  session: Session,
  workflow: string,
  currentVersion: number | null,
  current: WorkflowResourceVersion | undefined
): Promise<WorkflowApps> => {
  const [catalog, connections, uses, approvals] = await Promise.all([
    session.connections.catalog(),
    session.connections.list(),
    session.workflows.byConnection(),
    session.bindingApprovals.list({ type: "workflow", id: workflow }),
  ]);
  return workflowAppsOf({
    workflow,
    integrations: integrationsOf(catalog.entries, connections),
    uses,
    currentVersion,
    bindings: current?.bindings ?? [],
    approvals,
  });
};

/** The names of whom approvals name: those the page has, and whom the workflow's builders may name. */
const knownNames = (
  { people }: Names,
  read: Loaded<PeopleAndTeams> | undefined
): KnownNames => {
  const named = read?.state === "ready" ? read.data : { people: [], teams: [] };
  return {
    people: new Map([
      ...people,
      ...named.people.map(({ id, name }) => [id, name] as const),
    ]),
    teams: new Map(named.teams.map(({ id, name }) => [id, name])),
  };
};

/** Reads the page again, and with it all this shows, once core says another version than `shown` is live. */
const useReadAgainOnceMoved = (
  approvals: Loaded<ApprovalsRead> | undefined,
  shown: number | null
): void => {
  const router = useRouter();
  const moved =
    approvals?.state === "ready" &&
    (approvals.data.asks ?? []).some(({ version }) => version !== shown);
  useEffect(() => {
    if (moved) {
      void router.invalidate();
    }
  }, [router, moved]);
};

/**
 * What workflow `workflow` may use, read each time it is shown;
 * `versions` and `currentVersion` as the page read them, and
 * `names` who approved its bindings. `approves` for one of the
 * organization's admins, who approve and revoke its bindings here.
 */
export const FilesAndApps = ({
  workflow,
  currentVersion,
  versions,
  names,
  approves,
  builds,
}: {
  workflow: string;
  currentVersion: number | null;
  versions: Loaded<WorkflowResourceVersion[]>;
  names: Names;
  approves: boolean;
  /** Whether the reader builds it, as its admins do: who may know whom it asks. */
  builds: boolean;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const router = useRouter();
  const [pending, setPending] = useState<Loaded<PendingBindings[]>>();
  const [approvals, setApprovals] = useState<Loaded<ApprovalsRead>>();
  // Whom its builders may name; nobody to anyone else, or where it can't be read.
  const [people, setPeople] = useState<Loaded<PeopleAndTeams>>();
  // What was approved or revoked last, said by the tab, once: even after
  // the last binding waiting is approved and its section goes.
  const [said, setSaid] = useState<string>();
  const [files, setFiles] = useState<Loaded<WorkflowFile[]>>();
  // Without its live version, which bindings it declares isn't known.
  const { loaded: live, again: readLive } = useLiveVersion(
    workflow,
    currentVersion,
    versions
  );
  const liveRead = live?.state === "ready";
  const current = liveRead ? live.data : undefined;

  // Its apps, once its live version is known, apart from the tab's other
  // reads: a version read by itself reads none of those again.
  const { loaded: apps, again: readAppsAgain } = useHeldCoreRead(
    liveRead ? `${workflow}/${currentVersion}` : "none",
    async (session): Promise<WorkflowApps> =>
      liveRead
        ? await readApps(session, workflow, currentVersion, current)
        : { connected: [], unconnected: [] }
  );

  // One rule for every part: read each time the tab opens, and again when
  // the current version moves (its bindings, so its apps, move with it).
  const rereads = useRef(0);
  useEffect(() => {
    const left = new AbortController();
    // A read started now, whose answer any later read supersedes: an
    // approval's, or this effect's next.
    rereads.current += 1;
    const started = rereads.current;
    const latest = async <T,>(
      part: (session: Session) => Promise<T>,
      set: (loaded: Loaded<T>) => void
    ): Promise<void> => {
      const loaded = await loadFromCore(core, part, left.signal);
      if (!left.signal.aborted && started === rereads.current) {
        set(loaded);
      }
    };
    const read = async <T,>(
      part: (session: Session) => Promise<T>,
      set: (loaded: Loaded<T>) => void
    ): Promise<void> => {
      const loaded = await loadFromCore(core, part, left.signal);
      if (!left.signal.aborted) {
        set(loaded);
      }
    };
    void read(
      async (session) => await session.workflowResources.files(workflow),
      setFiles
    );
    void latest(
      async (session) => await readApprovals(session, workflow, builds),
      setApprovals
    );
    // Who approved and who answers, by name, as a builder may know them.
    if (builds) {
      void read(
        async (session) =>
          await session.workflowResources.members.candidates(workflow),
        setPeople
      );
    }
    if (approves) {
      void latest(
        async (session) =>
          await session.bindingApprovals.pendingOf({
            type: "workflow",
            id: workflow,
          }),
        setPending
      );
    }
    return () => {
      left.abort();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `currentVersion` says when to read again
  }, [core, workflow, currentVersion, approves, builds]);

  useReadAgainOnceMoved(approvals, currentVersion);
  const known = knownNames(names, people);
  // Shown once its names are in, so none is named twice over.
  const approvalsNamed = builds && people === undefined ? undefined : approvals;

  // Once a binding is approved or revoked: what waits and what is
  // approved, read again and shown as soon as they land, and the apps its
  // approvals connect, apart. Only the latest of each read is shown, the
  // tab's first reads among them, as one started before a later change
  // would miss it.
  const changed = async (): Promise<void> => {
    rereads.current += 1;
    const reread = rereads.current;
    const latest = (): boolean => reread === rereads.current;
    const waiting = approves
      ? loadFromCore(
          core,
          async (session) =>
            await session.bindingApprovals.pendingOf({
              type: "workflow",
              id: workflow,
            })
        )
      : undefined;
    const approved = loadFromCore(
      core,
      async (session) => await readApprovals(session, workflow, builds)
    );
    readAppsAgain();
    const waited = await waiting;
    if (waited !== undefined && latest()) {
      setPending(waited);
    }
    const approvedRead = await approved;
    if (latest()) {
      setApprovals(approvedRead);
    }
  };

  const heard: ApprovingHeard = {
    onApproving: () => {
      setSaid(undefined);
    },
    onApproved: (called) => {
      setSaid(t`Approved: ${{ alias: called }}.`);
      void changed();
    },
    onConflict: () => {
      setSaid(
        t`Someone else changed this at the same time. Check how it is now before you approve it again.`
      );
      void changed();
      // The version too: another may be live by now.
      void router.invalidate();
    },
  };

  // A part read again (Try again, or core back after a blip): every part
  // the tab reads, what was read staying until it lands.
  const again = async (): Promise<void> => {
    const filesRead = loadFromCore(
      core,
      async (session) => await session.workflowResources.files(workflow)
    );
    await changed();
    setFiles(await filesRead);
  };

  return (
    <div {...stylex.props(styles.tab)}>
      {pending === undefined ||
      (pending.state === "ready" && pending.data.length === 0) ? null : (
        <Section
          info={t`It can't run until you approve each of these for its live version.`}
          title={t`Waiting for your approval`}
        >
          <Part reread={again} loaded={pending}>
            {(data) => (
              <Waiting heard={heard} pending={data} workflow={workflow} />
            )}
          </Part>
        </Section>
      )}
      {said === undefined ? null : <output>{said}</output>}
      {/* Without its live version, that is what is read again: its apps follow. */}
      <Part
        again={liveRead ? undefined : readLive}
        loaded={liveRead ? approvalsNamed : live}
        reread={liveRead ? again : undefined}
      >
        {(data) => (
          <Approved
            read={data}
            current={current}
            currentVersion={currentVersion}
            names={names}
            known={known}
            onChanged={() => {
              void changed();
            }}
            onSaid={setSaid}
            revokes={approves}
            heard={heard}
            workflow={workflow}
          />
        )}
      </Part>
      <Section flush title={t`Apps it works in`}>
        <Part
          again={liveRead ? readAppsAgain : readLive}
          loaded={liveRead ? apps : live}
        >
          {(data) => <Apps apps={data} />}
        </Part>
      </Section>
      <Section flush title={t`Files its runs wrote`}>
        <Part reread={again} loaded={files}>
          {(data) => <Files files={data} />}
        </Part>
      </Section>
    </div>
  );
};
