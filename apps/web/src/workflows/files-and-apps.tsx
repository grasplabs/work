import type {
  BindingTarget,
  ListedBindingApproval,
  PendingBindings,
} from "@grasp-os/shared/binding-approvals";
import type {
  WorkflowFile,
  WorkflowResourceVersion,
} from "@grasp-os/shared/workflow-resources";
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
  ItemDescription,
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
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReactNode } from "react";

import {
  BindingFrame,
  PendingBindingList,
  targetWords,
} from "../binding-approvals.tsx";
import { integrationsOf, stateOf } from "../connections/integrations.ts";
import type { Integration } from "../connections/integrations.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import type { Session } from "../core.ts";
import { ErrorText } from "../error-text.tsx";
import { formatBytes, formatDateTime } from "../format.ts";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import type { Names } from "./activity-words.ts";
import { useHeldDialog } from "./held-dialog.ts";
import { SectionCard } from "./section-card.tsx";
import { workflowAppsOf } from "./workflow-apps.ts";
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
  const { t } = useLingui();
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
      {apps.unconnected.map(({ alias, contractId }) => (
        <Item key={alias} size="xs">
          <ItemMedia>
            <Icon icon={CableIcon} />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>
              <code>{alias}</code>
            </ItemTitle>
            <ItemDescription>{contractId}</ItemDescription>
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

/**
 * The live version of workflow `workflow`, while its bindings wait, each
 * binding approved for it; `onApproved` with the binding once one is.
 * What was approved is said by the tab, not here: approving the last one
 * leaves nothing waiting, and this part goes with it.
 */
const Waiting = ({
  workflow,
  pending,
  onApproving,
  onApproved,
}: {
  workflow: string;
  pending: readonly PendingBindings[];
  onApproving: () => void;
  onApproved: (alias: string) => void;
}) => {
  const { busy, failure, run } = useCoreAction();
  const approve =
    (version: number) =>
    async (alias: string, target: BindingTarget): Promise<void> => {
      onApproving();
      const approved = await run(async (session) => {
        await session.bindingApprovals.approve(
          { type: "workflow", id: workflow },
          { alias, target, reviewed: { version } }
        );
        return true;
      });
      if (approved === true) {
        onApproved(alias);
      }
    };
  return (
    <div {...stylex.props(styles.versions)}>
      {pending.map((each) => (
        <div key={each.version} {...stylex.props(styles.version)}>
          <PendingBindingList
            busy={busy}
            onApprove={approve(each.version)}
            pending={each}
          />
        </div>
      ))}
      <ErrorText>{failure}</ErrorText>
    </div>
  );
};

/** Revoke, asked again first: the dialog stays open while it works, and says why it failed. */
const RevokeBinding = ({
  alias,
  otherVersion,
  busy,
  revoke,
}: {
  alias: string;
  otherVersion: number | undefined;
  busy: boolean;
  revoke: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const dialog = useHeldDialog();
  return (
    <AlertDialog onOpenChange={dialog.handleOpenChange} open={dialog.open}>
      <AlertDialogTrigger asChild>
        <Button
          aria-label={
            otherVersion === undefined
              ? t`Revoke ${alias}`
              : t`Revoke ${alias} for version ${otherVersion}`
          }
          disabled={busy}
          size="sm"
          variant="outline"
        >
          {t`Revoke`}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {otherVersion === undefined
              ? t`Revoke ${alias}?`
              : t`Revoke ${alias} for version ${otherVersion}?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {otherVersion === undefined
              ? t`The workflow can't start until ${alias} is approved again. Runs that rely on this approval will fail the next time they use it.`
              : t`Runs on version ${otherVersion} will fail the next time they use ${alias}. Other versions keep their access.`}
          </AlertDialogDescription>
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

/** What serves the live version, then any connector approvals that still
 * serve runs started on another version. Each revoke names one approval. */
const Approved = ({
  workflow,
  current,
  currentVersion,
  approvals,
  names,
  teams,
  revokes,
  onSaid,
  onChanged,
}: {
  workflow: string;
  current: WorkflowResourceVersion | undefined;
  currentVersion: number | null;
  approvals: readonly ListedBindingApproval[];
  names: Names;
  teams: ReadonlyMap<string, string>;
  revokes: boolean;
  /** What was done last, which the tab says, or nothing once another starts. */
  onSaid: (said?: string) => void;
  onChanged: () => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const others = revokes
    ? approvals.filter(
        (approval) =>
          approval.kind === "connector" &&
          approval.status === "active" &&
          approval.reviewedVersion !== currentVersion
      )
    : [];
  const revoke = async (
    { alias, id }: ListedBindingApproval,
    otherVersion: number | undefined
  ): Promise<void> => {
    onSaid();
    const revoked = await run(async (session) => {
      await session.bindingApprovals.revoke(
        { type: "workflow", id: workflow },
        id
      );
      return true;
    });
    if (revoked !== true) {
      // The dialog stays open; why is said under the bindings.
      throw new Error("It wasn't revoked.");
    }
    onSaid(
      otherVersion === undefined
        ? t`Revoked: ${alias}.`
        : t`Revoked ${alias} for version ${otherVersion}.`
    );
    onChanged();
  };
  const row = (approval: ListedBindingApproval) => {
    const { alias, kind, reviewedVersion } = approval;
    const otherVersion =
      kind === "connector" && reviewedVersion !== currentVersion
        ? reviewedVersion
        : undefined;
    const approver =
      names.people.get(approval.approvedBy) ?? approval.approvedBy;
    const at = formatDateTime(approval.approvedAt);
    return (
      <BindingFrame
        alias={alias}
        contractId={approval.contractId}
        key={approval.id}
        kind={kind}
      >
        <div {...stylex.props(styles.approved)}>
          <span {...stylex.props(styles.approvedWords)}>
            {otherVersion === undefined ? null : (
              <Text
                as="span"
                size="sm"
                weight="medium"
              >{t`Version ${otherVersion}`}</Text>
            )}
            <span>
              {targetWords(approval.target, approval.label, {
                people: names.people,
                teams,
              })}
            </span>
            <Text
              as="span"
              color="muted"
              size="sm"
            >{t`Approved by ${approver} on ${at}`}</Text>
          </span>
          {revokes ? (
            <RevokeBinding
              alias={alias}
              otherVersion={otherVersion}
              busy={busy}
              revoke={async () => {
                await revoke(approval, otherVersion);
              }}
            />
          ) : null}
        </div>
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
            <EmptyDescription>{t`Version ${named} declares no binding to approve.`}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      );
    }
    return (
      <div {...stylex.props(styles.version)}>
        <Text
          as="p"
          size="sm"
          weight="medium"
        >{t`Version ${named}, which runs now`}</Text>
        <ItemGroup aria-label={t`Bindings of version ${named}`}>
          {bindings.map((binding) => {
            const approval = approvals.find(
              (each) =>
                each.status === "active" &&
                (each.kind !== "connector" ||
                  each.reviewedVersion === version) &&
                each.alias === binding.alias &&
                each.kind === binding.kind &&
                each.contractId === binding.contractId &&
                each.declarationHash === binding.fingerprint
            );
            return approval === undefined ? (
              <BindingFrame
                alias={binding.alias}
                contractId={binding.contractId}
                key={binding.alias}
                kind={binding.kind}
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
        <Section title={t`Its bindings`}>{currentBindings(current)}</Section>
      )}
      {others.length === 0 ? null : (
        <Section title={t`Connections for other versions`}>
          <ItemGroup>{others.map(row)}</ItemGroup>
        </Section>
      )}
      <ErrorText>{failure}</ErrorText>
    </>
  );
};

/**
 * A part of the tab: loading until read, then its content or why not,
 * read again with `reread` when it is the tab's own read.
 */
const Part = <T,>({
  loaded,
  reread,
  children,
}: {
  loaded: Loaded<T> | undefined;
  reread?: () => Promise<void>;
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
    <NotLoadedState page={loaded} reread={reread} />
  );
};

/**
 * The apps workflow `workflow` works in: the catalog and the connections
 * Integrations reads, which of them serve it, and the connector bindings
 * of `current`, the version the page already read, that nothing serves yet.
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
}: {
  workflow: string;
  currentVersion: number | null;
  versions: Loaded<WorkflowResourceVersion[]>;
  names: Names;
  approves: boolean;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const [pending, setPending] = useState<Loaded<PendingBindings[]>>();
  const [approvals, setApprovals] = useState<Loaded<ListedBindingApproval[]>>();
  const [teams, setTeams] = useState<ReadonlyMap<string, string>>(new Map());
  // What was approved or revoked last, said by the tab, once: even after
  // the last binding waiting is approved and its section goes.
  const [said, setSaid] = useState<string>();
  const [apps, setApps] = useState<Loaded<WorkflowApps>>();
  const [files, setFiles] = useState<Loaded<WorkflowFile[]>>();
  // Without the versions, which bindings it declares isn't known.
  const versionsRead = versions.state === "ready";
  const current = versionsRead
    ? versions.data.find(({ version }) => version === currentVersion)
    : undefined;
  const appsOf: Loaded<WorkflowApps> | undefined = versionsRead
    ? apps
    : versions;

  // The apps of the version as the page has it now, without reading again
  // for a page refresh that left the version where it was.
  const appsOfVersion = useEffectEvent(
    async (session: Session, version: number | null): Promise<WorkflowApps> =>
      await readApps(session, workflow, version, current)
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
    if (versionsRead) {
      void latest(
        async (session) => await appsOfVersion(session, currentVersion),
        setApps
      );
    }
    void latest(
      async (session) =>
        await session.bindingApprovals.list({ type: "workflow", id: workflow }),
      setApprovals
    );
    // The teams a decision's deciders may name, for its builders and the
    // organization's admins: anyone else, or a read that fails, sees IDs.
    void read(
      async (session) => await session.organization.teams(),
      (loaded) => {
        if (loaded.state === "ready") {
          setTeams(new Map(loaded.data.map(({ id, name }) => [id, name])));
        }
      }
    );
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
  }, [core, workflow, currentVersion, versionsRead, approves]);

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
      async (session) =>
        await session.bindingApprovals.list({ type: "workflow", id: workflow })
    );
    const connected = versionsRead
      ? loadFromCore(
          core,
          async (session) =>
            await readApps(session, workflow, currentVersion, current)
        )
      : undefined;
    const waited = await waiting;
    if (waited !== undefined && latest()) {
      setPending(waited);
    }
    const approvedRead = await approved;
    if (latest()) {
      setApprovals(approvedRead);
    }
    const appsRead = await connected;
    if (appsRead !== undefined && latest()) {
      setApps(appsRead);
    }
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
          info={t`It can't start until you approve what each binding reaches, for the version it runs.`}
          title={t`Waiting for your approval`}
        >
          <Part reread={again} loaded={pending}>
            {(data) => (
              <Waiting
                onApproved={(alias) => {
                  setSaid(t`Approved: ${alias}.`);
                  void changed();
                }}
                onApproving={() => {
                  setSaid(undefined);
                }}
                pending={data}
                workflow={workflow}
              />
            )}
          </Part>
        </Section>
      )}
      {said === undefined ? null : <output>{said}</output>}
      <Part
        reread={versionsRead ? again : undefined}
        loaded={versionsRead ? approvals : versions}
      >
        {(data) => (
          <Approved
            approvals={data}
            current={current}
            currentVersion={currentVersion}
            names={names}
            teams={teams}
            onChanged={() => {
              void changed();
            }}
            onSaid={setSaid}
            revokes={approves}
            workflow={workflow}
          />
        )}
      </Part>
      <Section flush title={t`Apps it works in`}>
        {/* Without the versions, the page's own read failed: its loaders. */}
        <Part reread={versionsRead ? again : undefined} loaded={appsOf}>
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
