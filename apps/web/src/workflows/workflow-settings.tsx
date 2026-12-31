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
import { Card } from "@grasp-os/ui/components/card";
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
import { font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";
import type { ReactNode } from "react";

import type { Loaded } from "../core/load-from-core.tsx";
import { useCoreAction } from "../core/use-core-action.ts";
import { DraftHistory } from "../drafts/draft-history.tsx";
import { LinkBar } from "../drafts/share-dialog.tsx";
import { Sharing } from "../drafts/sharing.tsx";
import { formatList } from "../format.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import { SavedField } from "../frame/saved-field.tsx";
import { FactRow, SettingRow, SettingsGroup } from "../settings/section.tsx";
import type { Names } from "./activity-words.ts";
import { AskStephen } from "./ask-stephen.tsx";
import { DeleteWorkflow } from "./delete-workflow.tsx";
import { FilesAndApps } from "./files-and-apps.tsx";
import { KeptState } from "./kept-state.tsx";
import { listedVersion } from "./live-version.ts";
import { workflowBlock } from "./overview.ts";
import type { StartsWith } from "./overview.ts";
import type { WorkflowView } from "./page-search.ts";
import { ResourceParams } from "./resource-params.tsx";
import { SavedAgo } from "./saved-ago.tsx";
import { sectionLabels } from "./settings-sections.ts";
import type { WorkflowSettingsSection } from "./settings-sections.ts";
import { StartInputs } from "./start-inputs.tsx";
import { asksOf } from "./trigger-inputs.ts";
import { VersionSourceItem, VersionSource } from "./version-source.tsx";
import { WorkflowTriggers } from "./workflow-triggers.tsx";

// Everything about a workflow besides its drawing and its runs, as one
// calm column, as an agent's page is (agents/agent-page.tsx): what it is
// and where it stands, a row each (its name, its owner, its status with
// Pause, its draft), then a row each for what opens in a dialog: When it
// runs (its triggers), What it asks for (its inputs, parameters and what
// it keeps between runs), What it may use (its connections, apps and
// files), Who can use it (sharing, its builders') and History (its
// checkpoints and versions, each version's source in its menu). The dialog
// open is the address's `?section=`, so a link to a section opens it, over
// the column or over the Flow.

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
  // A row's value: status and Pause side by side, a long status wrapping
  // before Pause.
  inline: {
    display: "flex",
    alignItems: "center",
    columnGap: space[3],
    minWidth: 0,
  },
  // A long status in even lines, never a last word alone.
  status: { maxWidth: "17rem", minWidth: 0, textWrap: "balance" },
  // A dot on the middle of the words after it.
  asks: { display: "inline-flex" },
  // A row's opener as wide as its words, up to a little over half the row
  // (the field's own width): a long value gives way before the row's name.
  // On a phone one too long to stand beside the name goes under it.
  opener: {
    minWidth: 0,
    maxWidth: { default: "min(20rem, 55cqi)", [media.maxSm]: "100%" },
  },
  // On the row's end edge, under its name too, as on a phone: its words and
  // chevron end where the other rows' values end, its fill past them.
  end: {
    marginInlineStart: "auto",
    marginInlineEnd: `calc(-1 * ${space["3"]})`,
  },
  // With no actions under it, a dialog's body keeps clear of its edge.
  dialog: { marginBlockEnd: space[6] },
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
 * publish it again, in place of a review of a build it doesn't have; one
 * whose stored build is damaged says that.
 */
const VersionDetails = ({ version }: { version: WorkflowResourceVersion }) => {
  const { t } = useLingui();
  if (version.refused !== undefined) {
    return (
      <span>
        <Badge size="sm" variant="warning">
          {version.refused.code === "version.outdated"
            ? t`Needs publishing again after an update`
            : t`Can't be read: contact Grasp support`}
        </Badge>
      </span>
    );
  }
  return version.modelSteeredWrites.length === 0 ? null : (
    <span {...stylex.props(styles.wrap)}>
      <Text as="span" color="muted" size="sm">
        {t`Changes AI can make:`}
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
  /** What its live version asks of them. */
  startsWith: StartsWith;
  askable: Loaded<boolean>;
  names: Names;
  /** Whom it is shared with, by name, for its builders, once read. */
  who: readonly string[] | undefined;
  /** Who reads it: what History offers them. */
  identity: Pick<Identity, "userId" | "role">;
  /** Whether the reader is one of the organization's admins, who approve its bindings. */
  admin: boolean;
  /** How many of the things it uses wait for an admin's approval; undefined while that isn't known. */
  waitingAccess: number | undefined;
  /** Told once something it uses was approved or revoked here, which changes how many wait. */
  onAccessChanged: () => void;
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

/** What an OpenRow says it holds: words, and whether there is anything yet to open. */
interface Summary {
  words: string;
  /** Whether someone has to look at it. */
  asks?: true;
  /** Nothing to open yet, before a version is published: its words alone, no press. */
  closed?: true;
}

/**
 * A row that opens one of the dialogs, what it holds said at its end; one
 * with nothing to open yet says why, and is no press.
 */
const OpenRow = ({
  section,
  summary,
  onOpen,
}: {
  section: WorkflowSettingsSection;
  /** What it holds, in a few words; where it isn't known, the row only says it opens. */
  summary: Summary | undefined;
  onOpen: (section: WorkflowSettingsSection) => void;
}) => {
  const { t, i18n } = useLingui();
  const label = i18n._(sectionLabels[section]);
  const words = summary?.words ?? t`Details`;
  if (summary?.closed === true) {
    return (
      <FactRow label={label}>
        <Text as="span" color="muted" size="sm">
          {words}
        </Text>
      </FactRow>
    );
  }
  return (
    <SettingRow label={label}>
      <Button
        aria-label={`${label}: ${words}`}
        onClick={() => {
          onOpen(section);
        }}
        size="sm"
        style={[styles.opener, styles.end]}
        truncate
        variant="ghost"
      >
        {summary?.asks === true ? (
          <span aria-hidden {...stylex.props(styles.asks)}>
            <Badge dot variant="warning" />
          </span>
        ) : null}
        {words}
        <Icon icon={ChevronRightIcon} />
      </Button>
    </SettingRow>
  );
};

/** What starts it, in a few words, where the reader manages its triggers. */
const useTriggersSummary = (
  triggers: Loaded<WorkflowTrigger[]> | undefined,
  startsWith: StartsWith
): Summary | undefined => {
  const { t } = useLingui();
  if (triggers?.state !== "ready") {
    return undefined;
  }
  const blocked = workflowBlock(triggers.data, startsWith);
  if (blocked !== null) {
    return {
      words:
        blocked.why === "waiting"
          ? t`Waiting for approval`
          : t`Needs attention`,
      asks: true,
    };
  }
  const on = triggers.data.filter(({ enabled }) => enabled).length;
  return {
    words:
      on === 0
        ? t`Started by hand`
        : t`${plural(on, { one: "# trigger on", other: "# triggers on" })}`,
  };
};

/**
 * What a run of its live version is given as it starts, and apart from
 * that how many settings (its parameters) its builders set for every run,
 * from what the page read; none where neither is known. Both are its live
 * version's: nothing to open before one is published.
 */
const useAsksSummary = ({
  resource,
  startsWith: { args },
  params,
}: WorkflowRead): Summary | undefined => {
  const { t } = useLingui();
  if (resource.currentVersion === null) {
    return { words: t`Shown once published`, closed: true };
  }
  const said: string[] = [];
  // Null where core couldn't read them, which isn't asking for nothing.
  if (args !== undefined && args !== null) {
    // Without named fields a run starts with one value (start-inputs.tsx).
    const inputs = asksOf(args)?.length ?? 1;
    said.push(
      t`${plural(inputs, { 0: "No inputs", one: "# input", other: "# inputs" })}`
    );
  }
  const count = params.state === "ready" ? params.data.params.length : 0;
  if (count > 0) {
    said.push(
      t({
        message: plural(count, { one: "# setting", other: "# settings" }),
        context: "a workflow's parameters, set for every run",
      })
    );
  }
  return said.length === 0 ? undefined : { words: formatList(said) };
};

/**
 * What its live version may use: that some of it waits for approval, else
 * how many permissions its dialog lists; none where the page has neither,
 * and nothing to open before a version is published.
 */
const useAccessSummary = ({
  resource: { currentVersion },
  versions,
  waitingAccess = 0,
}: WorkflowRead): Summary | undefined => {
  const { t } = useLingui();
  if (currentVersion === null) {
    return { words: t`Shown once published`, closed: true };
  }
  if (waitingAccess > 0) {
    return { words: t`Waiting for approval`, asks: true };
  }
  const permissions = listedVersion(versions, currentVersion)?.bindings.length;
  return permissions === undefined
    ? undefined
    : {
        words: t`${plural(permissions, { 0: "No permissions", one: "# permission", other: "# permissions" })}`,
      };
};

/** Its live version by label; before one is, what its history holds: the draft's checkpoints. */
const useHistorySummary = (resource: WorkflowResource): Summary => {
  const { t } = useLingui();
  const { liveLabel } = resource;
  return {
    words: liveLabel === null ? t`Draft checkpoints` : t`${liveLabel} is live`,
  };
};

/** Whom it is shared with, in a few words, for its builders. */
const useSharingSummary = (
  who: readonly string[] | undefined
): Summary | undefined => {
  const { t } = useLingui();
  if (who === undefined) {
    return undefined;
  }
  return { words: who.length === 0 ? t`Only its builders` : formatList(who) };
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

/** What a section holds: in its dialog, or in Publish's own panel. */
export const WorkflowSection = ({
  section,
  read,
}: {
  section: WorkflowSettingsSection;
  read: WorkflowRead;
}) => {
  const { resource, names, admin, versions } = read;
  const builder = resource.role === "builder";
  if (section === "sharing") {
    // Its link too, as Share has it: a phone's bar has no Share, only this.
    return (
      <div {...stylex.props(styles.body)}>
        <LinkBar path={`/workflows/${resource.id}`} />
        <Sharing
          bare
          mode={builder ? "edit" : "view"}
          identity={{ userId: names.me }}
          owner={resource.owner}
          subject={{ kind: "workflow", id: resource.id }}
        />
      </div>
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
        unapproved={read.waitingAccess}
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
        onChanged={() => {
          read.onAccessChanged();
        }}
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

/** The sections whose dialog holds a page's worth: what it may use. History's list reads best at a dialog's own width. */
const wideSections: ReadonlySet<WorkflowSettingsSection> = new Set(["files"]);

/** Shows a section's dialog over the view the page is on, or closes it. */
const useShowSection = (workflow: string, view: WorkflowView | undefined) => {
  const navigate = useNavigate();
  return (section?: WorkflowSettingsSection): void => {
    void navigate({
      to: "/workflows/$workflow",
      params: { workflow },
      search: { view, section },
      replace: true,
    });
  };
};

/**
 * The dialog of the section the address names, over whichever view shows:
 * what starts a workflow is set from its Flow without leaving it. Sharing
 * is its builders' alone.
 */
export const WorkflowSectionDialog = ({
  section: asked,
  view,
  read,
  onSharingClosed,
}: {
  section: WorkflowSettingsSection | undefined;
  /** The view it opens over, which stays as it closes. */
  view: WorkflowView | undefined;
  read: WorkflowRead;
  /**
   * Who can use it closed: whom it is shared with may have changed, which
   * the page reads itself (its row's words, and the bar's), not by its
   * loaders.
   */
  onSharingClosed: () => void;
}) => {
  const { i18n } = useLingui();
  const router = useRouter();
  const { resource } = read;
  const show = useShowSection(resource.id, view);
  const open: WorkflowSettingsSection | undefined =
    asked === undefined || (asked === "sharing" && resource.role !== "builder")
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
  return (
    <Dialog
      open={open !== undefined}
      onOpenChange={(next) => {
        if (!next) {
          show();
          // What the rows say of it is read again, as it may have changed.
          void router.invalidate();
        }
      }}
    >
      <DialogContent
        size={open !== undefined && wideSections.has(open) ? "full" : "default"}
      >
        <DialogHeader>
          <DialogTitle>
            {open === undefined ? null : i18n._(sectionLabels[open])}
          </DialogTitle>
        </DialogHeader>
        <DialogBody style={styles.dialog}>
          {open === undefined ? null : (
            <WorkflowSection read={read} section={open} />
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
};

/** A workflow's settings, one column; a row's dialog is the page's (`WorkflowSectionDialog`). */
export const WorkflowSettings = ({ read }: { read: WorkflowRead }) => {
  const { t } = useLingui();
  const { resource, names, savedAt, askable, status, pause } = read;
  const show = useShowSection(resource.id, "settings");
  const builder = resource.role === "builder";
  const triggers = useTriggersSummary(read.triggers, read.startsWith);
  const asks = useAsksSummary(read);
  const access = useAccessSummary(read);
  const history = useHistorySummary(resource);
  const sharing = useSharingSummary(read.who);
  const askableNow =
    resource.owner === names.me && askable.state === "ready"
      ? askable.data
      : undefined;
  return (
    <div {...stylex.props(styles.scroll)}>
      <div {...stylex.props(styles.column)}>
        <SettingsGroup
          flush
          title={t({ message: "About", context: "a workflow" })}
        >
          <FieldGroup>
            {builder ? <NameRow resource={resource} /> : null}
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
                <span {...stylex.props(styles.status)}>{status}</span>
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
          flush
          title={t({ message: "How it works", context: "a workflow" })}
        >
          {/* Each control its own width, so a switch leaves its row's name the room. */}
          <FieldGroup controls="fit">
            <OpenRow onOpen={show} section="triggers" summary={triggers} />
            <OpenRow onOpen={show} section="parameters" summary={asks} />
            <OpenRow onOpen={show} section="files" summary={access} />
            {builder ? (
              <OpenRow onOpen={show} section="sharing" summary={sharing} />
            ) : null}
            <OpenRow onOpen={show} section="history" summary={history} />
            {askableNow === undefined ? null : (
              <AskStephen askable={askableNow} workflow={resource.id} />
            )}
          </FieldGroup>
        </SettingsGroup>
        {/* Apart from what is set day to day, as it can't be undone. */}
        {builder ? (
          <Card padding="none">
            <FieldGroup controls="fit">
              <DeleteWorkflow admin={read.admin} resource={resource} />
            </FieldGroup>
          </Card>
        ) : null}
      </div>
    </div>
  );
};
