import type { Identity } from "@grasp-os/shared/rpc";
import { workflowTitleMaxLength } from "@grasp-os/shared/workflow-resources";
import type {
  SteeredWrite,
  WorkflowParams,
  WorkflowResource,
  WorkflowResourceVersion,
  WorkflowState,
} from "@grasp-os/shared/workflow-resources";
import type { WorkflowTrigger } from "@grasp-os/shared/workflow-triggers";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { FieldGroup } from "@grasp-os/ui/components/field";
import { Text } from "@grasp-os/ui/components/text";
import { ChevronRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";
import type { ReactNode } from "react";

import { DraftHistory } from "../drafts/draft-history.tsx";
import { Sharing } from "../drafts/sharing.tsx";
import { formatList } from "../format.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import { SavedField } from "../frame/saved-field.tsx";
import { FactRow, SettingRow } from "../frame/setting-row.tsx";
import { SettingsGroup } from "../frame/settings-group.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCoreAction } from "../use-core-action.ts";
import type { Names } from "./activity-words.ts";
import { AskStephen } from "./ask-stephen.tsx";
import {
  ProcessBadge,
  ProcessPicker,
  processCovers,
} from "./business-process.tsx";
import { DeleteWorkflow } from "./delete-workflow.tsx";
import { FilesAndApps } from "./files-and-apps.tsx";
import { KeptState } from "./kept-state.tsx";
import { ResourceParams } from "./resource-params.tsx";
import { SavedAgo } from "./saved-ago.tsx";
import { sectionLabels } from "./settings-sections.ts";
import type { WorkflowSettingsSection } from "./settings-sections.ts";
import { StartInputs } from "./start-inputs.tsx";
import { VersionSourceItem, VersionSource } from "./version-source.tsx";
import { WorkflowTriggers } from "./workflow-triggers.tsx";

// Everything about a workflow besides its drawing and its runs, as one
// calm column, as an agent's page is (agents/agent-page.tsx): what it is
// and where it stands, a row each (its name, the business process it
// serves, its owner, its status with Pause, its draft), then a row each
// for what opens in a dialog: When it runs (its triggers), What it asks
// for (its inputs, parameters and what it keeps between runs), What it
// may use (its connections, apps and files), Who can use it (sharing, its
// builders') and History (its checkpoints and versions, each version's
// source in its menu). The dialog open is the address's `?section=`, so a
// link to a section opens it over the column.

const styles = stylex.create({
  scroll: { flexGrow: 1, minHeight: 0, minWidth: 0, overflowY: "auto" },
  // The agent page's column: its measure, its room and its gaps.
  column: {
    // The text the reference's shell gives a page, which what isn't sized
    // itself inherits (the item shell here sets a smaller one).
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "42rem",
    marginInline: "auto",
    paddingBlock: space[8],
    paddingInline: space[4],
    display: "grid",
    gridTemplateColumns: "minmax(0,1fr)",
    gap: space[6],
  },
  // A row's value on its one line: status and Pause side by side.
  inline: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    minWidth: 0,
    whiteSpace: "nowrap",
  },
  // A row's opener as wide as its words, up to the row's room.
  opener: { minWidth: 0, maxWidth: "100%" },
  // A dialog's parts, a step apart.
  body: {
    display: "grid",
    gridTemplateColumns: "minmax(0,1fr)",
    gap: space[6],
  },
  wrap: { display: "flex", flexWrap: "wrap", gap: space[1] },
});

/**
 * What a version's model tasks may steer (GRA-718, GRA-727), which no
 * reviewer should have to piece together: each connector's alias and the
 * operations that may write.
 */
const SteeredWrites = ({ writes }: { writes: readonly SteeredWrite[] }) => (
  <span {...stylex.props(styles.wrap)}>
    {writes.map((write) => (
      <Badge key={write.alias} size="sm" variant="warning">
        {`${write.alias}: ${formatList(write.operations)}`}
      </Badge>
    ))}
  </span>
);

/**
 * What a version's model tasks may steer, under it in History (GRA-718,
 * GRA-727). A version an earlier platform release published, in a format
 * this one doesn't read (`refused`), never runs: it says so, and to
 * publish it again, in place of a review of a build it doesn't have.
 */
const VersionDetails = ({ version }: { version: WorkflowResourceVersion }) => {
  const { t } = useLingui();
  if (version.refused !== undefined) {
    return (
      <span>
        <Badge size="sm" variant="warning">
          {t`Made by an earlier platform release: publish it again`}
        </Badge>
      </span>
    );
  }
  return version.modelSteeredWrites.length === 0 ? null : (
    <span {...stylex.props(styles.wrap)}>
      <Text as="span" color="muted" size="sm">
        {t`Writes a model may steer:`}
      </Text>
      <SteeredWrites writes={version.modelSteeredWrites} />
    </span>
  );
};

/** Whom the workflow belongs to: you, or its owner by name. */
const OwnerName = ({ owner, names }: { owner: string; names: Names }) => {
  const { t } = useLingui();
  if (owner === names.me) {
    return t({ message: "You", context: "a workflow's owner" });
  }
  return names.people.get(owner) ?? t`Someone else`;
};

/** What the workflow's page read, and what changes it, as Settings needs. */
export interface WorkflowRead {
  resource: WorkflowResource;
  /** When its draft was last saved, for its builders. */
  savedAt: string | null;
  versions: Loaded<WorkflowResourceVersion[]>;
  params: Loaded<WorkflowParams>;
  /** What it keeps between runs, for its builders and admins only. */
  state: Loaded<WorkflowState> | undefined;
  /** What starts it, where the reader manages its triggers. */
  triggers: Loaded<WorkflowTrigger[]> | undefined;
  askable: Loaded<boolean>;
  names: Names;
  /** Whom it is shared with, by name, for its builders, once read. */
  who: readonly string[] | undefined;
  /** Who reads it: what History offers them. */
  identity: Pick<Identity, "userId" | "role">;
  /** Whether the reader is one of the organization's admins, who approve its bindings. */
  admin: boolean;
  /** Where it stands, in words (workflow-status.tsx). */
  status: ReactNode;
  /** Pause, or Resume while paused, for its builders; none for anyone else. */
  pause: ReactNode;
}

/**
 * The name people see for the workflow, as its builders give it: saved as
 * the field is left, and emptied to show its own name again. Core checks
 * they may, and audits it.
 */
const NameRow = ({ resource }: { resource: WorkflowResource }) => {
  const { t } = useLingui();
  const router = useRouter();
  const { busy, failure, run } = useCoreAction();
  const save = async (title: string | null): Promise<void> => {
    const changed = await run(
      async (session) =>
        await session.workflowResources.setTitle(resource.id, title)
    );
    if (changed !== undefined) {
      void router.invalidate();
    }
  };
  const { name } = resource;
  return (
    <SettingRow
      error={failure}
      info={t`What people see instead of ${name}.`}
      label={t`Name`}
    >
      <SavedField
        maxLength={workflowTitleMaxLength}
        onSave={(title) => {
          void save(title);
        }}
        readOnly={busy}
        value={resource.title}
      />
    </SettingRow>
  );
};

/** The business process it serves: its builders pick it, anyone else reads it. */
const ProcessRow = ({ resource }: { resource: WorkflowResource }) => {
  const { t, i18n } = useLingui();
  const router = useRouter();
  const { process } = resource;
  const covers = process === null ? undefined : i18n._(processCovers[process]);
  if (resource.role === "builder") {
    return (
      <SettingRow info={covers} label={t`Business process`}>
        <ProcessPicker
          name={resource.name}
          onChange={() => {
            void router.invalidate();
          }}
          process={process}
          workflow={resource.id}
        />
      </SettingRow>
    );
  }
  return (
    <FactRow info={covers} label={t`Business process`}>
      {process === null ? t`None` : <ProcessBadge process={process} />}
    </FactRow>
  );
};

/** A row that opens one of the dialogs, what it holds said at its end. */
const OpenRow = ({
  section,
  summary,
  onOpen,
}: {
  section: WorkflowSettingsSection;
  /** What it holds, in a few words; none where it isn't known. */
  summary: string | undefined;
  onOpen: (section: WorkflowSettingsSection) => void;
}) => {
  const { i18n } = useLingui();
  const label = i18n._(sectionLabels[section]);
  const press = (): void => {
    onOpen(section);
  };
  return (
    <SettingRow label={label}>
      {summary === undefined ? (
        <Button
          aria-label={label}
          onClick={press}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={ChevronRightIcon} />
        </Button>
      ) : (
        <Button
          aria-label={`${label}: ${summary}`}
          onClick={press}
          size="sm"
          style={styles.opener}
          truncate
          variant="ghost"
        >
          {summary}
          <Icon icon={ChevronRightIcon} />
        </Button>
      )}
    </SettingRow>
  );
};

/** What starts it, in a few words, where the reader manages its triggers. */
const useTriggersSummary = (
  triggers: Loaded<WorkflowTrigger[]> | undefined
): string | undefined => {
  const { t } = useLingui();
  if (triggers?.state !== "ready") {
    return undefined;
  }
  const on = triggers.data.filter(({ enabled }) => enabled).length;
  return on === 0
    ? t`Started by hand`
    : t`${plural(on, { one: "# trigger on", other: "# triggers on" })}`;
};

/**
 * How many parameters its builders set, from what the page read; none
 * where there is nothing to count. What a run asks for is read only once
 * its dialog opens (start-inputs.tsx).
 */
const useAsksSummary = (params: Loaded<WorkflowParams>): string | undefined => {
  const { t } = useLingui();
  const count = params.state === "ready" ? params.data.params.length : 0;
  return count === 0
    ? undefined
    : t`${plural(count, { one: "# parameter", other: "# parameters" })}`;
};

/** Its live version by label, or that none is. */
const useHistorySummary = (resource: WorkflowResource): string => {
  const { t } = useLingui();
  const { liveLabel } = resource;
  return liveLabel === null ? t`Not published yet` : t`${liveLabel} is live`;
};

/** Whom it is shared with, in a few words, for its builders. */
const useSharingSummary = (
  who: readonly string[] | undefined
): string | undefined => {
  const { t } = useLingui();
  if (who === undefined) {
    return undefined;
  }
  return who.length === 0 ? t`Only its builders` : formatList(who);
};

/** History's dialog: its checkpoints and versions, each version's source in its menu. */
const History = ({ read }: { read: WorkflowRead }) => {
  const { resource, identity, versions } = read;
  const builder = resource.role === "builder";
  return (
    <VersionSource builder={builder} versions={versions} workflow={resource.id}>
      {(open) => (
        <DraftHistory
          builds={builder}
          identity={identity}
          live={resource.currentVersion}
          renderDetails={(version) =>
            version.kind === "workflow" ? (
              <VersionDetails version={version} />
            ) : null
          }
          renderMenuItems={
            builder
              ? (version) => (
                  <VersionSourceItem
                    onSelect={() => {
                      open(version.version);
                    }}
                  />
                )
              : undefined
          }
          subject={{ kind: "workflow", id: resource.id }}
        />
      )}
    </VersionSource>
  );
};

/** What a dialog holds. */
const DialogPart = ({
  section,
  read,
}: {
  section: WorkflowSettingsSection;
  read: WorkflowRead;
}) => {
  const { resource, names, admin, versions } = read;
  const builder = resource.role === "builder";
  if (section === "sharing") {
    return (
      <Sharing
        mode={builder ? "edit" : "view"}
        identity={{ userId: names.me }}
        owner={resource.owner}
        subject={{ kind: "workflow", id: resource.id }}
      />
    );
  }
  if (section === "triggers") {
    return (
      <WorkflowTriggers
        admin={admin}
        builder={builder}
        live={resource.currentVersion}
        me={names.me}
        paused={resource.paused}
        unapproved={undefined}
        workflow={resource.id}
      />
    );
  }
  if (section === "files") {
    return (
      <FilesAndApps
        approves={admin}
        builds={builder}
        currentVersion={resource.currentVersion}
        names={names}
        versions={versions}
        workflow={resource.id}
      />
    );
  }
  if (section === "parameters") {
    return (
      <div {...stylex.props(styles.body)}>
        <StartInputs
          editable={builder}
          live={resource.currentVersion}
          workflow={resource.id}
        />
        {read.params.state === "ready" ? (
          <ResourceParams
            editable={builder}
            live={resource.currentVersion}
            loaded={read.params.data}
            workflow={resource.id}
          />
        ) : (
          <NotLoadedState page={read.params} />
        )}
        <KeptState
          editable={builder || admin}
          read={read.state}
          workflow={resource.id}
        />
      </div>
    );
  }
  return <History read={read} />;
};

/**
 * A workflow's settings, one column, and the dialog its address names
 * (`section`) over it. Sharing is its builders' alone.
 */
export const WorkflowSettings = ({
  section: asked,
  read,
  onSharingClosed,
}: {
  section: WorkflowSettingsSection | undefined;
  read: WorkflowRead;
  /**
   * Who can use it closed: whom it is shared with may have changed, which
   * the page reads itself (its row's words, and the bar's), not by its
   * loaders.
   */
  onSharingClosed: () => void;
}) => {
  const { t, i18n } = useLingui();
  const navigate = useNavigate();
  const router = useRouter();
  const { resource, names, savedAt, askable, status, pause } = read;
  const builder = resource.role === "builder";
  const triggers = useTriggersSummary(read.triggers);
  const asks = useAsksSummary(read.params);
  const history = useHistorySummary(resource);
  const sharing = useSharingSummary(read.who);
  const open: WorkflowSettingsSection | undefined =
    asked === undefined || (asked === "sharing" && !builder)
      ? undefined
      : asked;
  // Who can use it no longer open, however it went (Escape, its close
  // button, Back, or the page leaving Settings): whom it is shared with is
  // read again. It follows the address, which says what is open.
  const sharingClosed = useEffectEvent(onSharingClosed);
  useEffect(() => {
    const wasSharing = open === "sharing";
    return () => {
      if (wasSharing) {
        sharingClosed();
      }
    };
  }, [open]);
  const show = (section?: WorkflowSettingsSection): void => {
    void navigate({
      to: "/workflows/$workflow",
      params: { workflow: resource.id },
      search: { view: "settings", section },
      replace: true,
    });
    // Closed: what the rows say of it is read again, as it may have changed.
    if (section === undefined) {
      void router.invalidate();
    }
  };
  return (
    <div {...stylex.props(styles.scroll)}>
      <div {...stylex.props(styles.column)}>
        <SettingsGroup title={t({ message: "About", context: "a workflow" })}>
          <FieldGroup>
            {builder ? <NameRow resource={resource} /> : null}
            <ProcessRow resource={resource} />
            <FactRow label={t`Owner`}>
              <OwnerName names={names} owner={resource.owner} />
            </FactRow>
            <FactRow
              info={t`A paused workflow starts no new runs until it is resumed.`}
              label={t({
                message: "Status",
                context: "where a workflow stands",
              })}
            >
              <span {...stylex.props(styles.inline)}>
                {status}
                {pause}
              </span>
            </FactRow>
            {savedAt === null ? null : (
              <FactRow label={t`Draft`}>
                <SavedAgo at={savedAt} />
              </FactRow>
            )}
          </FieldGroup>
        </SettingsGroup>
        <SettingsGroup
          title={t({ message: "How it works", context: "a workflow" })}
        >
          <FieldGroup>
            <OpenRow onOpen={show} section="triggers" summary={triggers} />
            <OpenRow onOpen={show} section="parameters" summary={asks} />
            <OpenRow onOpen={show} section="files" summary={undefined} />
            {builder ? (
              <OpenRow onOpen={show} section="sharing" summary={sharing} />
            ) : null}
            <OpenRow onOpen={show} section="history" summary={history} />
            {resource.owner === names.me && askable.state === "ready" ? (
              <AskStephen askable={askable.data} workflow={resource.id} />
            ) : null}
            <DeleteWorkflow admin={read.admin} resource={resource} />
          </FieldGroup>
        </SettingsGroup>
      </div>
      <Dialog
        open={open !== undefined}
        onOpenChange={(next) => {
          if (!next) {
            show();
          }
        }}
      >
        <DialogContent size={open === "sharing" ? "default" : "full"}>
          <DialogHeader>
            <DialogTitle>
              {open === undefined ? null : i18n._(sectionLabels[open])}
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            {open === undefined ? null : (
              <DialogPart read={read} section={open} />
            )}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </div>
  );
};
