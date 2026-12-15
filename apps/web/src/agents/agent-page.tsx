import type {
  Agent,
  AgentDocument,
  AgentFace,
  AgentSettings,
  AgentWake,
} from "@grasp-os/shared/agents";
import { agentNameMax } from "@grasp-os/shared/agents";
import type { ToolClassSetting } from "@grasp-os/shared/connect";
import type { InstructionFileText } from "@grasp-os/shared/instruction-files";
import type { Member } from "@grasp-os/shared/members";
import type { StephenReach } from "@grasp-os/shared/stephen-reach";
import type { StephenWeek } from "@grasp-os/shared/stephen-requests";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { FieldGroup } from "@grasp-os/ui/components/field";
import { Separator } from "@grasp-os/ui/components/separator";
import { Text } from "@grasp-os/ui/components/text";
import {
  Icon,
  CalendarIcon,
  HistoryIcon,
  LayoutGridIcon,
  FileIcon,
  LockIcon,
  ShareIcon,
  SparklesIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  TrashIcon,
} from "@grasp-os/ui/lib/icons";
import {
  focusRing,
  focusRingText,
  visuallyHidden,
} from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import type { RefObject } from "react";

import { modelName } from "../chat/composer.tsx";
import { ErrorText } from "../error-text.tsx";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import { PageCrumbs } from "../frame/page-crumbs.tsx";
import { pageText } from "../frame/page-text.ts";
import { SettingRow } from "../frame/setting-row.tsx";
import { SettingsGroup } from "../frame/settings-group.tsx";
import { useInstructionDraft } from "../settings/instruction-file.tsx";
import {
  AudienceControl,
  agentAudienceOf,
  appAudienceOf,
  chosenOf,
} from "../settings/stephen-audience.tsx";
import { classNames, StephenSettings } from "../settings/stephen-settings.tsx";
import type { AskableWorkflow } from "../settings/stephen-settings.tsx";
import {
  AgentActivityPanel,
  useCanDockActivity,
} from "./agent-activity-panel.tsx";
import { AgentAppsPanel } from "./agent-apps-card.tsx";
import type { AgentAppsShown } from "./agent-apps-card.tsx";
import { AgentArrival } from "./agent-arrival.tsx";
import { AgentDocuments } from "./agent-documents.tsx";
import { AgentFailure } from "./agent-facts.tsx";
import { AgentForm } from "./agent-form.tsx";
import type { Typed } from "./agent-form.tsx";
import { AgentLook } from "./agent-look.tsx";
import { AgentOrbPicker } from "./agent-orb-picker.tsx";
import { ShareAgent } from "./agent-share.tsx";
import {
  StatusLine,
  LastUpdated,
  FailingAlert,
  failingRun,
  RunHistory,
} from "./agent-status.tsx";
import { AgentWakes } from "./agent-wakes.tsx";
import { AgentsOff, AssistantSettingsNote } from "./agents-off.tsx";
import type { AgentTab } from "./tabs.tsx";
import { forgetUnsaved } from "./unsaved-instructions.ts";
import type { UnsavedInstructions } from "./unsaved-instructions.ts";
import { useAgentChange } from "./use-agent-change.ts";
import type { Change } from "./use-agent-change.ts";

/** What the first agent's access is read from, as Settings › Stephen read it. */
export interface FirstAgentAccess {
  reach: StephenReach;
  classes: ToolClassSetting[];
  week: StephenWeek | null;
  workflows: AskableWorkflow[] | null;
}

const styles = stylex.create({
  page: { position: "relative" },
  workspace: {
    display: "flex",
    alignItems: "flex-start",
    gap: space[6],
    minWidth: 0,
    flexGrow: 1,
  },
  main: {
    flexGrow: 1,
    minWidth: 0,
  },
  bar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
  },
  headerActions: { flexShrink: 0 },
  actions: {
    display: "flex",
    alignItems: "center",
    gap: space[1],
  },
  column: {
    width: "100%",
    maxWidth: "42rem",
    marginInline: "auto",
    paddingBlock: space[8],
    display: "grid",
    gridTemplateColumns: "minmax(0,1fr)",
    gap: space[6],
  },
  stage: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    textAlign: "center",
    gap: space[2],
  },
  field: {
    width: "100%",
    minWidth: 0,
    boxSizing: "border-box",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: {
      default: colors.foreground,
      "::placeholder": colors.mutedForeground,
    },
    fontFamily: font.sans,
  },
  name: {
    fontFamily: font.serif,
    fontSize: font.headingLg,
    lineHeight: font.headingLgLine,
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingTitle,
    textAlign: "center",
  },
  job: {
    maxWidth: "min(34rem, 100%)",
    margin: 0,
    paddingBlock: space[1],
    paddingInline: space[2],
    borderWidth: 0,
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": { default: null, [media.hover]: colors.muted },
    },
    color: {
      default: colors.mutedForeground,
      ":hover:not(:disabled)": {
        default: null,
        [media.hover]: colors.foreground,
      },
    },
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    cursor: { default: "pointer", ":disabled": "default" },
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    transitionProperty: "background-color, color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  statusPill: {
    display: "inline-flex",
    alignItems: "center",
    maxWidth: "100%",
    marginBlockStart: space[1],
    paddingBlock: space[1],
    paddingInline: space[3],
    borderRadius: radius.full,
    backgroundColor: colors.muted,
  },
  pills: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: space[2],
  },
  document: {
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    resize: "vertical",
    minHeight: "16rem",
    fieldSizing: "content",
  },
  label: {
    display: "grid",
    gridTemplateColumns: "minmax(0,1fr)",
    gap: space[3],
    fontSize: font.textSm,
    color: colors.mutedForeground,
  },
});

/** Whom an agent but the first answers and what it may do, a row each. */
const Access = ({
  agent,
  settings,
  teams,
  can,
  change,
}: {
  agent: Agent;
  settings: AgentSettings | undefined;
  teams: StephenReach["teams"];
  can: boolean;
  change: Change;
}) => {
  const { t, i18n } = useLingui();
  const { name } = agent;
  if (settings === undefined) {
    // Core didn't say: said, never left blank or shown as anyone's.
    return (
      <Empty size="default" variant="destructive">
        <EmptyHeader>
          <EmptyTitle>{t`Access isn't shown`}</EmptyTitle>
          <EmptyDescription>
            {t`It couldn't be read. Load the page again.`}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <>
      {/* A card per topic, each titled (Damsko's settings pattern); the
          row doesn't name the agent again under the page's title. */}
      <SettingsGroup title={t`Who may use it`}>
        <FieldGroup>
          <SettingRow
            info={t`Nobody outside it can ask it anything, in Grasp or a chat app.`}
            label={t`Answers`}
          >
            {() => (
              <AudienceControl
                editable={can}
                key={JSON.stringify(settings.audience)}
                label={t`Who may use ${name}`}
                // Its maker alone is chosen as an agent is made; offered
                // here only to keep it, as this page doesn't say who that is.
                offers={
                  settings.audience.who === "maker"
                    ? ["everyone", "teams", "maker", "nobody"]
                    : ["everyone", "teams", "nobody"]
                }
                onSave={async (chosen) => {
                  await change(async (session) => {
                    await session.connections.setAgentReach(
                      agent.id,
                      settings.on,
                      agentAudienceOf(chosen)
                    );
                  });
                }}
                teams={teams}
                value={chosenOf(settings.audience)}
              />
            )}
          </SettingRow>
        </FieldGroup>
      </SettingsGroup>
      <SettingsGroup
        info={t`Each as the company has it, or for fewer people. Never more.`}
        title={t`What it may do`}
      >
        <FieldGroup>
          {settings.classes.map(({ toolClass, audience }) => {
            const className = i18n._(classNames[toolClass]);
            return (
              <SettingRow key={toolClass} label={className}>
                {() => (
                  <AudienceControl
                    editable={can}
                    key={JSON.stringify(audience)}
                    label={t`${className}, for ${name}`}
                    offers={["same", "teams", "nobody"]}
                    onSave={async (chosen) => {
                      await change(async (session) => {
                        await session.connections.setAgentToolClass(
                          agent.id,
                          toolClass,
                          appAudienceOf(chosen)
                        );
                      });
                    }}
                    same={t`As the company has it`}
                    teams={teams}
                    value={chosenOf(audience)}
                  />
                )}
              </SettingRow>
            );
          })}
        </FieldGroup>
      </SettingsGroup>
    </>
  );
};

const EditAgent = ({
  agent,
  first,
  typed,
  busy,
  models,
  can,
  save,
  open,
  setOpen,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  agent: Agent;
  /** The company's first agent, whose look is fixed. */
  first: boolean;
  typed: Typed;
  busy: boolean;
  models: readonly string[];
  can: boolean;
  save: (
    said: Partial<Typed>,
    report?: (why: string) => void
  ) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const formId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const { name } = agent;

  const [edited, setEdited] = useState<Typed>();
  // The picture picked, saved with the rest on Save; Cancel drops it.
  const [face, setFace] = useState<AgentFace>();
  // Why the last Save didn't go through, in the dialog the person is in.
  const [why, setWhy] = useState<string>();
  const close = (next: boolean): void => {
    if (!next) {
      setEdited(undefined);
      setFace(undefined);
      setWhy(undefined);
    }
    setOpen(next);
  };
  return (
    <Dialog
      onDismissAttempt={() => {
        cancel.current?.focus();
      }}
      dismissible={
        (face === undefined || face === agent.face) &&
        (edited === undefined ||
          (edited.job === typed.job && edited.model === typed.model))
      }
      onOpenChange={(next, details) => {
        if (busy) {
          details.cancel();
          return;
        }
        close(next);
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Edit ${name}`}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {/* Mounted only while open, so it starts from what core keeps. */}
          {open ? (
            <AgentForm
              can={can}
              id={formId}
              typed={edited ?? typed}
              setTyped={setEdited}
              models={models}
              onSave={async (said) => {
                setWhy(undefined);
                if (
                  await save(
                    face === undefined ? said : { ...said, face },
                    setWhy
                  )
                ) {
                  close(false);
                }
              }}
            />
          ) : null}
          {open && !first ? (
            <AgentLook
              agent={face === undefined ? agent : { ...agent, face }}
              can={can}
              pick={(picked) => {
                setFace(picked);
              }}
            />
          ) : null}
          <ErrorText>{why}</ErrorText>
        </DialogBody>
        <DialogFooter>
          <DialogClose ref={cancel}>{t`Cancel`}</DialogClose>
          <Button
            disabled={!can}
            focusableWhenDisabled
            tooltip={can ? undefined : t`Saving…`}
            form={formId}
            type="submit"
            variant="default"
          >
            {t`Save`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** Delete, for good, behind a question the head's menu opens; never the first agent. */
const DeleteAgent = ({
  name,
  remove,
  open,
  setOpen,
}: {
  name: string;
  remove: (report: (why: string) => void) => Promise<void>;
  open: boolean;
  setOpen: (open: boolean) => void;
}) => {
  const { t } = useLingui();
  // Held open while it deletes: Escape and Cancel wait for the answer.
  const [working, setWorking] = useState(false);
  const [why, setWhy] = useState<string>();
  return (
    <AlertDialog
      onOpenChange={(next, details) => {
        if (working) {
          details.cancel();
          return;
        }
        setWhy(undefined);
        setOpen(next);
      }}
      open={open}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Delete ${name}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {t`It answers nobody, and its schedule and settings are removed. The chats people had with it stay theirs. To stop it for a while, pause it instead.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ErrorText>{why}</ErrorText>
        <AlertDialogFooter>
          <AlertDialogCancel />
          <Button
            errorText={t`Couldn't delete`}
            onClick={async () => {
              setWorking(true);
              setWhy(undefined);
              await remove(setWhy).finally(() => {
                setWorking(false);
              });
            }}
            variant="destructive"
          >
            {t`Delete for good`}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

interface PageProps {
  agent: Agent;
  /** The company's first agent, whose reach is Settings › Stephen's. */
  first: boolean;
  settings: AgentSettings | undefined;
  teams: StephenReach["teams"];
  wakes: readonly AgentWake[];
  /**
   * Its instruction file as it is now, null while never written;
   * undefined where core didn't say it.
   */
  instructions: InstructionFileText | null | undefined;
  /** What was typed as it was made and couldn't be saved (unsaved-instructions.ts). */
  unsaved?: UnsavedInstructions | undefined;
  /**
   * Its apps and the apps the company offers; undefined where core didn't
   * say them, and for the first agent, which has none of its own.
   */
  apps?: AgentAppsShown | undefined;
  /** The documents it answers from; undefined where core didn't say. */
  documents: readonly AgentDocument[] | undefined;
  /** The company's people, whom a wake-up can work for. */
  people: readonly Member[];
  /** Who reads the page. */
  userId: string;
  /**
   * The first agent's access: who reaches it in each chat app, what it
   * may do in each app, and the workflows people start by asking it. None
   * for any other agent.
   */
  firstAccess?: FirstAgentAccess | undefined;
  /** The models the organization chose, which an agent can be given. */
  models: readonly string[];
  tab: AgentTab;
}

const useEditor = (props: PageProps) => {
  const { agent, instructions, unsaved, tab } = props;

  const { t } = useLingui();
  const navigate = useNavigate();
  const { busy, failure, run, clear, change } = useAgentChange();
  const draft = useInstructionDraft({
    file: { scope: "agent", agentId: agent.id },
    saved: instructions ?? null,
    unsaved,
  });
  useEffect(() => {
    if (unsaved !== undefined && instructions !== undefined) {
      forgetUnsaved(agent.id);
    }
  }, [agent.id, unsaved, instructions]);
  const can = !busy && !draft.busy;
  const [title, setTitle] = useState<string>();
  const [panel, setPanel] = useState<"apps" | "documents" | "sharing">();
  const [action, setAction] = useState<"edit" | "delete">();
  const [activityOpen, setActivityOpen] = useState(false);
  const setEditing = (open: boolean) => {
    setAction(open ? "edit" : undefined);
  };
  const setDeleting = (open: boolean) => {
    setAction(open ? "delete" : undefined);
  };
  const { name } = agent;
  const typed: Typed = {
    name: agent.name,
    job: agent.job,
    face: agent.face,
    model: agent.model,
  };
  const save = async (said: Partial<Typed>, report?: (why: string) => void) =>
    await change(async (session) => {
      await session.connections.changeAgent(agent.id, {
        ...typed,
        ...said,
        modelRole: agent.modelRole,
      });
    }, report);
  const remove = async (report: (why: string) => void): Promise<void> => {
    const done = await run(async (session) => {
      await session.connections.deleteAgent(agent.id);
      return true;
    }, report);
    if (done !== true) {
      // The dialog's button then says it failed, and why is in the dialog.
      throw new Error("The agent wasn't deleted.");
    }
    await navigate({ to: "/agents", replace: true });
  };
  const own = agent.ownerId !== null;

  const on = agent.state === "on";
  const failing = failingRun(agent, props.wakes);
  const current =
    !own && (tab === "access" || tab === "schedule") ? tab : panel;
  // This includes dialogs opened directly through their address.
  const dialog = action ?? current;
  const [previousDialog, setPreviousDialog] = useState(dialog);
  if (previousDialog !== dialog) {
    setPreviousDialog(dialog);
    clear();
  }
  const show = (next?: "schedule" | "access") => {
    void navigate({
      to: "/agents/$agent",
      params: { agent: agent.id },
      search: next === undefined ? {} : { tab: next },
      replace: true,
    });
  };
  const labels = {
    apps: t`Apps`,
    documents: t`Documents`,
    sharing: t`Sharing`,
    access: t`Access`,
    schedule: t`Schedule`,
  };
  const value = title ?? name;
  const renamed = value.trim() !== name;
  const changed = renamed || draft.changed;
  let reason: string | undefined;
  if (!can) {
    reason = t`Saving…`;
  } else if (!value.trim()) {
    reason = t`Give it a name.`;
  } else if (draft.stale || (draft.changed && instructions === undefined)) {
    reason = t`Check the instructions.`;
  }
  const savePage = async () => {
    if (reason !== undefined) {
      return;
    }
    if (renamed) {
      if (!(await save({ name: value.trim() }))) {
        return;
      }
      setTitle(undefined);
    }
    if (draft.changed) {
      await draft.save();
    }
  };
  return {
    ...props,
    name,
    typed,
    can,
    save,
    remove,
    change,
    failure,
    draft,
    own,
    on,
    failing,
    current,
    show,
    labels,
    value,
    setTitle,
    changed,
    reason,
    savePage,
    busy,
    setPanel,
    editing: action === "edit",
    setEditing,
    deleting: action === "delete",
    setDeleting,
    activityOpen,
    setActivityOpen,
  };
};

type Editor = ReturnType<typeof useEditor>;

const AgentHeader = ({
  editor,
  activityButtonRef,
}: {
  editor: Editor;
  activityButtonRef: RefObject<HTMLButtonElement | null>;
}) => {
  const { t } = useLingui();
  const {
    agent,
    name,
    changed,
    reason,
    savePage,
    own,
    labels,
    can,
    setEditing,
    setPanel,
    on,
    change,
    first,
    setDeleting,
    activityOpen,
    setActivityOpen,
  } = editor;
  return (
    <header {...stylex.props(styles.bar, calmPageStyles.heading)}>
      <PageCrumbs
        crumbs={[{ label: t`Agents`, to: "/agents" }, { label: name }]}
      />
      <div {...stylex.props(styles.actions, styles.headerActions)}>
        {changed ? (
          <Button
            shape="pill"
            size="xs"
            disabled={reason !== undefined}
            focusableWhenDisabled
            aria-label={t`Save`}
            tooltip={reason}
            onClick={() => {
              void savePage();
            }}
          >{t`Save`}</Button>
        ) : null}
        <Button
          ref={activityButtonRef}
          aria-label={t`Activity`}
          aria-pressed={activityOpen}
          variant="ghost"
          size="icon-xs"
          onClick={() => {
            setActivityOpen(!activityOpen);
          }}
        >
          <Icon icon={HistoryIcon} />
        </Button>
        <DropdownMenuMore
          size="icon-xs"
          aria-label={t`More for ${name}`}
          items={[
            {
              label: t`Edit`,
              icon: PencilIcon,
              disabled: !can,
              onSelect: () => {
                setEditing(true);
              },
            },
            ...(own
              ? [
                  {
                    label: labels.sharing,
                    icon: ShareIcon,
                    onSelect: () => {
                      setPanel("sharing");
                    },
                  },
                ]
              : []),
            {
              label: on ? t`Pause` : t`Resume`,
              icon: on ? PauseIcon : PlayIcon,
              disabled: !can,
              onSelect: () => {
                void change(async (session) => {
                  await session.connections.setAgentPaused(agent.id, on);
                });
              },
            },
            ...(first
              ? []
              : [
                  {
                    label: t`Delete`,
                    icon: TrashIcon,
                    variant: "destructive" as const,
                    disabled: !can,
                    onSelect: () => {
                      setDeleting(true);
                    },
                  },
                ]),
          ]}
        />
      </div>
    </header>
  );
};

const AgentColumn = ({ editor }: { editor: Editor }) => {
  const { t } = useLingui();
  const {
    agent,
    on,
    value,
    can,
    save,
    setTitle,
    failing,
    current,
    failure,
    setEditing,
    own,
    show,
    labels,
    first,
    setPanel,
    instructions,
    draft,
  } = editor;
  const { people, settings, unsaved, userId, wakes } = editor;
  const told = useRef<HTMLTextAreaElement>(null);
  const model = agent.model === null ? null : modelName(agent.model);
  const modelLabel =
    model === null ? t`Model: picked in the chat` : t`Model: ${model}`;
  return (
    <div {...stylex.props(styles.column)}>
      <div {...stylex.props(styles.stage)}>
        <AgentOrbPicker
          agent={agent}
          first={first}
          can={can}
          on={on}
          save={save}
        />
        <h1 {...stylex.props(visuallyHidden)}>{agent.name}</h1>
        <input
          {...stylex.props(styles.field, styles.name, focusRingText)}
          aria-label={t`Name`}
          placeholder={t`Agent name`}
          autoComplete="off"
          maxLength={agentNameMax}
          value={value}
          readOnly={!can}
          onChange={(event) => {
            setTitle(event.currentTarget.value);
          }}
        />
        <button
          type="button"
          disabled={!can}
          onClick={() => {
            setEditing(true);
          }}
          {...stylex.props(styles.job, focusRing)}
        >
          {agent.job || t`Add a short description`}
        </button>
        <div {...stylex.props(styles.statusPill)}>
          <StatusLine agent={agent} failing={failing} wakes={wakes} />
        </div>
      </div>
      <AgentArrival
        agentId={agent.id}
        name={agent.name}
        nobody={settings?.audience.who === "nobody"}
        onAccess={() => {
          show("access");
        }}
        onInstructions={() => {
          told.current?.focus();
        }}
        onSchedule={() => {
          show("schedule");
        }}
        own={own}
        scheduled={wakes.length > 0}
        told={
          instructions === undefined ||
          (instructions?.text ?? unsaved?.text ?? "").trim() !== ""
        }
      />
      <div {...stylex.props(styles.pills)}>
        <Button
          truncate
          size="sm"
          variant="outline"
          shape="pill"
          disabled={!can}
          focusableWhenDisabled
          tooltip={can ? modelLabel : t`Saving…`}
          onClick={() => {
            setEditing(true);
          }}
        >
          <Icon icon={SparklesIcon} />
          {modelLabel}
        </Button>
        {own ? null : (
          <Button
            size="sm"
            variant="outline"
            shape="pill"
            onClick={() => {
              show("access");
            }}
          >
            <Icon icon={LockIcon} />
            {t`Access & connections`}
          </Button>
        )}
        {first ? null : (
          <Button
            size="sm"
            variant="outline"
            shape="pill"
            onClick={() => {
              setPanel("apps");
            }}
          >
            <Icon icon={LayoutGridIcon} />
            {labels.apps}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          shape="pill"
          onClick={() => {
            setPanel("documents");
          }}
        >
          <Icon icon={FileIcon} />
          {labels.documents}
        </Button>
        {own ? null : (
          <Button
            size="sm"
            variant="outline"
            shape="pill"
            onClick={() => {
              show("schedule");
            }}
          >
            <Icon icon={CalendarIcon} />
            {labels.schedule}
          </Button>
        )}
      </div>
      <AgentsOff />
      {current === undefined ? <AgentFailure>{failure}</AgentFailure> : null}
      {failing === undefined ? null : (
        <FailingAlert agent={agent} run={failing} />
      )}
      <Separator decorative />
      {instructions === undefined ? (
        <div {...stylex.props(styles.label)}>
          {t`Instructions`}
          <Text color="muted">{t`Not shown`}</Text>
        </div>
      ) : (
        <label {...stylex.props(styles.label)}>
          {t`Instructions`}
          <textarea
            {...stylex.props(styles.field, styles.document, focusRingText)}
            aria-label={t`Instructions`}
            ref={told}
            placeholder={t`What it should know and how it should work.`}
            value={draft.text}
            readOnly={!can}
            onChange={(event) => {
              draft.setText(event.currentTarget.value);
            }}
          />
        </label>
      )}
      {draft.feedback}
      <LastUpdated agent={agent} people={people} userId={userId} />
    </div>
  );
};

const AgentDialog = ({ editor }: { editor: Editor }) => {
  const {
    agent,
    current,
    busy,
    setPanel,
    show,
    labels,
    failure,
    instructions,
    can,
    change,
    first,
    own,
  } = editor;
  const { apps, documents, firstAccess, teams, wakes, people, settings } =
    editor;
  const [dirty, setDirty] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  if (current !== "schedule" && dirty) {
    setDirty(false);
  }
  return (
    <Dialog
      open={current !== undefined}
      onDismissAttempt={() => {
        cancel.current?.focus();
      }}
      dismissible={current !== "schedule" || !dirty}
      onOpenChange={(open, details) => {
        if (busy) {
          details.cancel();
          return;
        }
        if (!open) {
          if (current === "access" || current === "schedule") {
            show();
          }
          setPanel(undefined);
        }
      }}
    >
      <DialogContent
        size={
          current === "schedule" || current === "access" ? "full" : "default"
        }
      >
        <DialogHeader>
          <DialogTitle>
            {current === undefined ? null : labels[current]}
          </DialogTitle>
        </DialogHeader>
        {current === "schedule" ? (
          <AgentWakes
            failure={failure}
            cancel={cancel}
            setDirty={setDirty}
            agent={agent}
            can={can}
            change={change}
            people={people}
            wakes={wakes}
          >
            <RunHistory agent={agent} wakes={wakes} />
          </AgentWakes>
        ) : (
          <DialogBody>
            <AgentFailure>{failure}</AgentFailure>
            {current === "apps" ? (
              <AgentAppsPanel
                told={instructions?.text ?? ""}
                agent={agent}
                apps={apps}
                can={can}
                change={change}
                first={first}
              />
            ) : null}
            {current === "documents" ? (
              <AgentDocuments
                agent={agent}
                can={can}
                change={change}
                documents={documents}
              />
            ) : null}
            {current === "sharing" && own ? (
              <ShareAgent agent={agent} can={can} change={change} />
            ) : null}
            {current === "access" && firstAccess === undefined ? (
              <Access
                agent={agent}
                can={can}
                change={change}
                settings={settings}
                teams={teams}
              />
            ) : null}
            {current === "access" && firstAccess !== undefined ? (
              <>
                <AssistantSettingsNote />
                <StephenSettings
                  change={change}
                  can={can}
                  classes={firstAccess.classes}
                  reach={firstAccess.reach}
                  week={firstAccess.week}
                  workflows={firstAccess.workflows}
                />
              </>
            ) : null}
          </DialogBody>
        )}
      </DialogContent>
    </Dialog>
  );
};

export const AgentPage = (props: PageProps) => {
  const editor = useEditor(props);
  const pageRef = useRef<HTMLDivElement>(null);
  const activityButtonRef = useRef<HTMLButtonElement>(null);
  const canDockActivity = useCanDockActivity(pageRef);
  const {
    agent,
    first,
    can,
    models,
    editing,
    save,
    setEditing,
    typed,
    name,
    deleting,
    remove,
    setDeleting,
    wakes,
    activityOpen,
    setActivityOpen,
  } = editor;
  return (
    <CalmPage>
      <div
        ref={pageRef}
        data-slot="agent-page"
        {...stylex.props(pageText.text, styles.page)}
      >
        <AgentHeader editor={editor} activityButtonRef={activityButtonRef} />
        <div {...stylex.props(styles.workspace)}>
          <div {...stylex.props(styles.main)}>
            <AgentColumn editor={editor} />
          </div>
          <AgentActivityPanel
            agent={agent}
            wakes={wakes}
            open={activityOpen}
            docked={canDockActivity}
            onOpenChange={setActivityOpen}
            returnFocusTo={activityButtonRef}
          />
        </div>
        <EditAgent
          busy={editor.busy}
          agent={agent}
          first={first}
          can={can}
          models={models}
          open={editing}
          save={save}
          setOpen={setEditing}
          typed={typed}
        />
        {first ? null : (
          <DeleteAgent
            name={name}
            open={deleting}
            remove={remove}
            setOpen={setDeleting}
          />
        )}
        <AgentDialog editor={editor} />
      </div>
    </CalmPage>
  );
};
