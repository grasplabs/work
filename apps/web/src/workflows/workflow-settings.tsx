import type { Identity } from "@grasp-os/shared/rpc";
import {
  workflowLabel,
  workflowTitleMaxLength,
} from "@grasp-os/shared/workflow-resources";
import type {
  SteeredWrite,
  WorkflowDraft,
  WorkflowParams,
  WorkflowResource,
  WorkflowResourceVersion,
  WorkflowState,
} from "@grasp-os/shared/workflow-resources";
import { Badge } from "@grasp-os/ui/components/badge";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from "@grasp-os/ui/components/field";
import { TabsLink, TabsNav } from "@grasp-os/ui/components/tabs";
import { Text } from "@grasp-os/ui/components/text";
import { font, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { DraftHistory } from "../drafts/draft-history.tsx";
import { Sharing } from "../drafts/sharing.tsx";
import { formatList } from "../format.ts";
import { WithInfo } from "../frame/info-tip.tsx";
import { NotLoadedState } from "../frame/page-states.tsx";
import { SavedField } from "../frame/saved-field.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCoreAction } from "../use-core-action.ts";
import type { Names } from "./activity-words.ts";
import { AskStephen } from "./ask-stephen.tsx";
import {
  ProcessBadge,
  ProcessPicker,
  processCovers,
} from "./business-process.tsx";
import { DefinitionEditor } from "./definition-editor.tsx";
import { DeleteWorkflow } from "./delete-workflow.tsx";
import { FilesAndApps } from "./files-and-apps.tsx";
import { KeptState } from "./kept-state.tsx";
import { ResourceParams } from "./resource-params.tsx";
import { SavedAgo } from "./saved-ago.tsx";
import { SectionCard } from "./section-card.tsx";
import { workflowSettingsSections } from "./settings-sections.ts";
import type { WorkflowSettingsSection } from "./settings-sections.ts";
import { VersionSource } from "./version-source.tsx";
import { PauseControl } from "./workflow-status.tsx";
import { WorkflowTriggers } from "./workflow-triggers.tsx";

// Everything about a workflow besides its Flow and its runs, in one place,
// a section at a time, as an App's settings are (apps/app-settings.tsx):
// what it serves and whose it is (General), whom it is shared with and as
// what (Sharing), what starts it on its own (Triggers), the files its runs
// wrote and the apps and Brain it works in (Files and apps), its
// parameters and what it keeps between runs (Parameters), the JSON behind
// its Flow, for its builders (Definition), and its changes and published
// versions, as an App's History has them (drafts/draft-history.tsx). Each
// section is an address of its own (`?section=`).

export const sectionLabels: Record<WorkflowSettingsSection, MessageDescriptor> =
  {
    general: msg({
      message: "General",
      context: "a workflow's settings section",
    }),
    sharing: msg({
      message: "Sharing",
      context: "a workflow's settings section",
    }),
    triggers: msg({
      message: "Triggers",
      context: "a workflow's settings section",
    }),
    files: msg({
      message: "Files and apps",
      context: "a workflow's settings section",
    }),
    parameters: msg({
      message: "Parameters",
      context: "a workflow's settings section",
    }),
    definition: msg({
      message: "Definition",
      context: "a workflow's settings section",
    }),
    history: msg({
      message: "History",
      context: "a workflow's settings section",
    }),
  };

// How wide a section's column grows, as an App's settings have it
// (apps/app-settings.tsx): Damsko has no token for a settings page's
// measure.
const SETTINGS_MEASURE = "56rem";

const styles = stylex.create({
  settings: {
    // The text the reference's shell gives a page, which what isn't sized
    // itself inherits (the item shell here sets a smaller one).
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    gap: space["2"],
    // The room round it the reference's shell gives a page (28px above,
    // 32px below, 24px at its sides): the frame's item shell gives none.
    paddingTop: `calc(${space["7"]} + ${space["2"]})`,
    paddingBottom: space["8"],
    paddingInline: space["6"],
  },
  scroll: { flexGrow: 1, minHeight: 0, minWidth: 0, overflowY: "auto" },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    width: "100%",
    maxWidth: SETTINGS_MEASURE,
    marginInline: "auto",
    paddingBlock: space["6"],
    paddingInline: space["4"],
    boxSizing: "border-box",
  },
  writes: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["1"],
  },
  // A fact's name and its info mark on one line.
  control: { width: "100%" },
});

/**
 * What a version's model tasks may steer (GRA-718, GRA-727), which no
 * reviewer should have to piece together: each connector's alias and the
 * operations that may write.
 */
const SteeredWrites = ({ writes }: { writes: readonly SteeredWrite[] }) => (
  <span {...stylex.props(styles.writes)}>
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
    <span {...stylex.props(styles.writes)}>
      <Text as="span" color="muted" size="sm">
        {t`Writes a model may steer:`}
      </Text>
      <SteeredWrites writes={version.modelSteeredWrites} />
    </span>
  );
};

/**
 * Whom the workflow belongs to: you, or its owner by name; someone else
 * while their name isn't known (not listed, or not read yet), never an ID.
 */
const OwnedBy = ({ owner, names }: { owner: string; names: Names }) => {
  const { t } = useLingui();
  if (owner === names.me) {
    return t`Owned by you`;
  }
  const name = names.people.get(owner);
  return name === undefined ? t`Owned by someone else` : t`Owned by ${name}`;
};

/**
 * The name people see for the workflow, as its builders give it: saved as
 * the field is left, and emptied to show its own name again. Core checks
 * they may, and audits it.
 */
const TitleRow = ({
  resource,
  name,
}: {
  resource: Pick<WorkflowResource, "id" | "title">;
  /** Its own name, which shows while it has no title. */
  name: string;
}) => {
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
  return (
    <Field
      orientation="responsive"
      {...(failure === undefined ? {} : { "data-invalid": true })}
    >
      <FieldContent>
        <FieldLabel>{t`Name`}</FieldLabel>
        <FieldDescription>{t`What people see instead of ${name}.`}</FieldDescription>
        {failure === undefined ? null : <FieldError>{failure}</FieldError>}
      </FieldContent>
      <SavedField
        maxLength={workflowTitleMaxLength}
        onSave={(title) => {
          void save(title);
        }}
        readOnly={busy}
        style={styles.control}
        value={resource.title}
      />
    </Field>
  );
};

/** A fact about the workflow, in a row of its settings: its name, and what it is. */
const FactRow = ({
  label,
  info,
  children,
}: {
  label: string;
  info?: string | undefined;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <Field orientation="responsive">
      <FieldContent>
        {info === undefined ? (
          <FieldTitle>{label}</FieldTitle>
        ) : (
          <WithInfo info={info} label={t`More about this setting`}>
            <FieldTitle>{label}</FieldTitle>
          </WithInfo>
        )}
      </FieldContent>
      {/* Where the rows' controls stand, from the start of their column. */}
      <Text as="span" size="sm" style={styles.control}>
        {children}
      </Text>
    </Field>
  );
};

/** What the workflow's page read, and what changes it, as its sections need. */
interface WorkflowRead {
  resource: WorkflowResource;
  /** Its draft, for its builders alone. */
  draft: Loaded<WorkflowDraft> | undefined;
  /** The draft the page goes by: its editor's last save, or the page's read. */
  latest: WorkflowDraft | undefined;
  /** Takes what a save of the draft left. */
  onDraft: (next: WorkflowDraft) => void;
  /** When its draft was last saved, for its builders. */
  savedAt: string | null;
  versions: Loaded<WorkflowResourceVersion[]>;
  params: Loaded<WorkflowParams>;
  /** What it keeps between runs, for its builders and admins only. */
  state: Loaded<WorkflowState> | undefined;
  askable: Loaded<boolean>;
  names: Names;
  /** Who reads it: what History offers them. */
  identity: Pick<Identity, "userId" | "role">;
  /** Whether the reader is one of the organization's admins, who approve its bindings. */
  admin: boolean;
  /** Whether it is paused, and what a pause or resume left: its builders pause it here. */
  pause?: {
    paused: boolean;
    onChange: (changed: WorkflowResource) => void;
  };
}

/** The business process it serves: its builders pick it, anyone else reads it. */
const ProcessRow = ({
  resource,
  builder,
}: {
  resource: WorkflowResource;
  builder: boolean;
}) => {
  const { t, i18n } = useLingui();
  const router = useRouter();
  const { process } = resource;
  const covers = process === null ? undefined : i18n._(processCovers[process]);
  if (builder) {
    return (
      <Field orientation="responsive">
        <FieldContent>
          {covers === undefined ? (
            <FieldLabel>{t`Business process`}</FieldLabel>
          ) : (
            <WithInfo info={covers} label={t`More about this setting`}>
              <FieldLabel>{t`Business process`}</FieldLabel>
            </WithInfo>
          )}
        </FieldContent>
        <ProcessPicker
          name={resource.name}
          onChange={() => {
            void router.invalidate();
          }}
          process={process}
          workflow={resource.id}
        />
      </Field>
    );
  }
  return (
    <FactRow info={covers} label={t`Business process`}>
      {process === null ? t`None` : <ProcessBadge process={process} />}
    </FactRow>
  );
};

/** General: what it serves, whose it is, and deleting it. */
const General = ({
  resource,
  savedAt,
  askable,
  names,
  admin,
  pause,
}: WorkflowRead) => {
  const { t } = useLingui();
  const builder = resource.role === "builder";
  const owner = resource.owner === names.me;
  const { name } = resource;
  return (
    <>
      <SectionCard
        flush
        title={t({ message: "About", context: "a workflow's settings card" })}
      >
        <FieldGroup>
          {builder ? <TitleRow name={name} resource={resource} /> : null}
          <ProcessRow builder={builder} resource={resource} />
          <FactRow label={t`Owner`}>
            <OwnedBy names={names} owner={resource.owner} />
          </FactRow>
          {pause === undefined ||
          (resource.currentVersion === null && !pause.paused) ? null : (
            <FactRow
              info={t`A paused workflow starts no new runs until it is resumed.`}
              label={t({ message: "Status", context: "a workflow's" })}
            >
              <Badge dot variant={pause.paused ? "warning" : "success"}>
                {pause.paused
                  ? t({
                      message: "Paused",
                      context: "a workflow someone paused",
                    })
                  : t({ message: "Active", context: "a workflow that runs" })}
              </Badge>
              <PauseControl
                live={resource.currentVersion}
                name={workflowLabel(resource)}
                onChange={(changed) => {
                  pause.onChange(changed);
                }}
                paused={pause.paused}
                workflow={resource.id}
              />
            </FactRow>
          )}
          {savedAt === null ? null : (
            <FactRow label={t`Draft`}>
              <SavedAgo at={savedAt} />
            </FactRow>
          )}
        </FieldGroup>
      </SectionCard>
      {owner && askable.state === "ready" ? (
        <SectionCard flush title={t`Stephen`}>
          <AskStephen askable={askable.data} workflow={resource.id} />
        </SectionCard>
      ) : null}
      <DeleteWorkflow admin={admin} resource={resource} />
    </>
  );
};

/** The section open: what it shows of the workflow. */
const SectionBody = ({
  section,
  read,
}: {
  section: WorkflowSettingsSection;
  read: WorkflowRead;
}) => {
  const { resource, names, admin, versions, identity } = read;
  const builder = resource.role === "builder";
  const { currentVersion } = resource;
  if (section === "sharing") {
    return (
      <Sharing
        editable={builder}
        identity={{ userId: names.me }}
        owner={resource.owner}
        subject={{ kind: "workflow", id: resource.id }}
      />
    );
  }
  if (section === "triggers") {
    return (
      <WorkflowTriggers
        builder={builder}
        me={names.me}
        workflow={resource.id}
      />
    );
  }
  if (section === "files") {
    return (
      <FilesAndApps
        approves={admin}
        currentVersion={currentVersion}
        names={names}
        versions={versions}
        workflow={resource.id}
      />
    );
  }
  if (section === "parameters") {
    return (
      <>
        {read.params.state === "ready" ? (
          <ResourceParams
            editable={builder}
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
      </>
    );
  }
  if (section === "definition" && read.draft !== undefined) {
    return read.draft.state === "ready" ? (
      <DefinitionEditor
        loaded={read.latest ?? read.draft.data}
        onDraft={(next) => {
          read.onDraft(next);
        }}
        workflow={resource.id}
      />
    ) : (
      <NotLoadedState page={read.draft} />
    );
  }
  if (section === "history") {
    return (
      <>
        <DraftHistory
          builds={builder}
          renderDetails={(version) =>
            version.kind === "workflow" ? (
              <VersionDetails version={version} />
            ) : null
          }
          identity={identity}
          live={currentVersion}
          subject={{ kind: "workflow", id: resource.id }}
        />
        <VersionSource
          builder={builder}
          versions={versions}
          workflow={resource.id}
        />
      </>
    );
  }
  return <General {...read} />;
};

/** A section's link in the list, an address of its own. */
const SectionLink = ({
  workflow,
  section,
  current,
  children,
}: {
  workflow: string;
  section: WorkflowSettingsSection;
  current: boolean;
  children: string;
}) => (
  <TabsLink asChild current={current}>
    <Link
      params={{ workflow }}
      replace
      search={(held) => ({
        project: held.project,
        view: "settings",
        section,
      })}
      to="/workflows/$workflow"
    >
      {children}
    </Link>
  </TabsLink>
);

/**
 * A workflow's settings: the sections the reader sees as a list, and the
 * one open (`section`, or General) beside it. Sharing and Definition are
 * its builders' alone, who read its draft.
 */
export const WorkflowSettings = ({
  section: asked,
  read,
}: {
  section: WorkflowSettingsSection | undefined;
  read: WorkflowRead;
}) => {
  const { t, i18n } = useLingui();
  const sections = workflowSettingsSections.filter(
    (each) =>
      (each !== "definition" && each !== "sharing") || read.draft !== undefined
  );
  const section =
    asked === undefined || !sections.includes(asked) ? "general" : asked;
  return (
    <div {...stylex.props(styles.settings)}>
      {/* Its builders find the sections in the sidebar (workflow-section.tsx). */}
      {read.draft === undefined ? (
        <TabsNav aria-label={t`Settings sections`} variant="line">
          {sections.map((each) => (
            <SectionLink
              current={each === section}
              key={each}
              section={each}
              workflow={read.resource.id}
            >
              {i18n._(sectionLabels[each])}
            </SectionLink>
          ))}
        </TabsNav>
      ) : null}
      <div {...stylex.props(styles.scroll)}>
        <div {...stylex.props(styles.column)}>
          <SectionBody read={read} section={section} />
        </div>
      </div>
    </div>
  );
};
