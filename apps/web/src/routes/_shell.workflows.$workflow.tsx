import type { DecisionPage } from "@grasp-os/shared/decisions";
import type { DraftRead } from "@grasp-os/shared/drafts";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  workflowLabel,
  workflowTitleMaxLength,
} from "@grasp-os/shared/workflow-resources";
import type {
  WorkflowActivity,
  WorkflowDraft,
  WorkflowParams,
  WorkflowPublishedDiagram,
  WorkflowResource,
  WorkflowResourceRun,
  WorkflowResourceVersion,
  WorkflowState,
} from "@grasp-os/shared/workflow-resources";
import type {
  TriggerKind,
  WorkflowTrigger,
} from "@grasp-os/shared/workflow-triggers";
import { HistoryIcon, Icon, WorkflowIcon } from "@grasp-os/ui/lib/icons";
import {
  duration,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  createFileRoute,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useState } from "react";
import type { ReactElement } from "react";

import {
  crowdedQuery,
  useCanvasFirst,
  useStudioChat,
} from "../chat/chat-layout.ts";
import { chatPresence } from "../chat/chat-presence.ts";
import { useChatAbout } from "../chat/global-chat.tsx";
import {
  loadFromCore,
  notLoaded,
  nullIfRefused,
  useLastData,
  useSameRead,
} from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import type { Worked } from "../drafts/publish-review.ts";
import { ShareWithTeam } from "../drafts/share-with-team.tsx";
import {
  memberNames,
  membersKnown,
  useMembersRead,
} from "../drafts/sharing.tsx";
import type { MembersRead } from "../drafts/sharing.tsx";
import type { Unsaved } from "../drafts/unsaved-note.tsx";
import { useDraft } from "../drafts/use-draft.ts";
import type { DraftUnread } from "../drafts/use-draft.ts";
import { CanvasBar } from "../frame/canvas-bar.tsx";
import type { LinkedCrumb } from "../frame/crumb.tsx";
import { ItemBar, ItemShell } from "../frame/item-shell.tsx";
import {
  NotLoadedState,
  PageLoading,
  PageNotLoaded,
} from "../frame/page-states.tsx";
import {
  SettingUp,
  SettingUpBadge,
  ShareOnceReady,
} from "../frame/setting-up.tsx";
import { StudioShell } from "../frame/studio-frame.tsx";
import { StudioSettings } from "../frame/studio-settings.tsx";
import { StudioTabs } from "../frame/studio-tabs.tsx";
import { TitleEdit } from "../frame/title-edit.tsx";
import { useMediaQuery } from "../hooks/use-media-query.ts";
import { LeaveConfirmDialog } from "../pages/leave-confirm-dialog.tsx";
import type { Names } from "../workflows/activity-words.ts";
import { useStepCatalog } from "../workflows/canvas/step-app.tsx";
import type { StepCatalog } from "../workflows/canvas/step-app.tsx";
import { useLiveRuns } from "../workflows/live-runs.ts";
import { rowTriggersOf, workflowBlock } from "../workflows/overview.ts";
import type { StartsWith, TriggerBlock } from "../workflows/overview.ts";
import { workflowSearchOf } from "../workflows/page-search.ts";
import type {
  CanvasAsk,
  WorkflowSearch,
  WorkflowView,
} from "../workflows/page-search.ts";
import type { PublishedWorkflow } from "../workflows/publish-facts.tsx";
import { ReaderActions } from "../workflows/reader-actions.tsx";
import {
  labelsOf,
  readWorkflowNames,
  workflowVersions,
} from "../workflows/reads.ts";
import {
  RunButton,
  TestControl,
  useTestLink,
} from "../workflows/run-control.tsx";
import type { TestLink } from "../workflows/run-control.tsx";
import { WorkflowRunsPanel } from "../workflows/runs-panel.tsx";
import type { WorkflowSettingsSection } from "../workflows/settings-sections.ts";
import { Traces } from "../workflows/traces.tsx";
import type { TracesPart } from "../workflows/traces.tsx";
import { useCanvasAsk } from "../workflows/use-canvas-ask.ts";
import { useLeaveUnsaved } from "../workflows/use-leave-unsaved.ts";
import { useCanvasDraft } from "../workflows/use-workflow-draft.ts";
import type { DraftStore } from "../workflows/use-workflow-editing.ts";
import {
  useWaitingAccess,
  WaitingAccessNotice,
} from "../workflows/waiting-access.tsx";
import { coreActions } from "../workflows/workflow-actions.ts";
import { LiveFlow, DraftFlow } from "../workflows/workflow-flow.tsx";
import type { StartAt } from "../workflows/workflow-flow.tsx";
import {
  WorkflowSection,
  WorkflowSectionDialog,
  WorkflowSettings,
} from "../workflows/workflow-settings.tsx";
import type { WorkflowRead } from "../workflows/workflow-settings.tsx";
import {
  BarNews,
  BarStatus,
  PauseControl,
  WorkflowStatus,
} from "../workflows/workflow-status.tsx";
import { WorkflowTriggers } from "../workflows/workflow-triggers.tsx";

// One independent workflow (platform specification 13). It opens on its
// canvas (`workflow-flow.tsx`), for anyone: for its builders its draft,
// with Grasp's chat about it docked beside (chat/chat-subject.ts), which
// draws it, the canvas following the draft as anyone writes it
// (`workflows/use-workflow-draft.ts`); for anyone else it is shared with,
// its live version, never its draft, which can hold a sensitive default.
// What tries it is in the bar, whichever view shows (run-control.tsx): for
// its builders Test, the draft's dry run by the canvas, with its live
// version's real one in a menu beside it; for anyone else Run, which starts
// that by hand in a dialog. For those who don't build it, beside the canvas
// in the page's panel (`runs-panel.tsx`), what waits on them and their runs,
// each opening its own page
// (routes/_shell.workflows.$workflow_.runs.$run.tsx); Recent runs in the bar
// shows and hides it, and says how many answers wait (`reader-actions.tsx`),
// as its builders' Runs tab does. That it has changes only its builders see,
// Publish in the bar says, with Discard (drafts/share-with-team.tsx).
//
// - Runs, for its builders: what waits for their answer, every run and what
//   happened to it lately (`traces.tsx`).
// - Settings (`workflow-settings.tsx`): everything else, in one column
//   as an agent's are: where it stands and Pause, then a row each for
//   when it runs, what it asks for, what it may use, who can use it and
//   its History, each opening in a dialog (`?section=` names the open one)
//   over whichever view asked for it: When it runs, over the canvas.
//
// Builders switch between the canvas and Runs in the same workspace bar as
// Apps, and open and close Settings by its icon before Test. On a phone that
// bar holds these, Test, Share and Publish alone: the workflow's name and
// where it stands have a slim line of their own under it.

// The canvas comes in softly as it is shown again.
const fadeIn = stylex.keyframes({
  from: { opacity: 0 },
  to: { opacity: 1 },
});

/** A builder's bar with no room for the workflow's name beside its views and actions: a phone's. */
const PHONE_BAR = "@container bar (width < 32rem)";
/** The same in a small window, whose bar holds the sidebar's button too. */
const SMALL_BAR = "@container bar (32rem <= width < 35rem)";

const styles = stylex.create({
  // Its name and where it stands, after its views: the name takes the room
  // the bar has left, and gives way before anything else. Never cut to a
  // letter or two: on a phone they stand under the bar instead.
  named: {
    display: {
      default: "flex",
      [SMALL_BAR]: { default: "flex", [media.maxMd]: "none" },
      [PHONE_BAR]: "none",
    },
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  name: { fontWeight: font.weightMedium, minWidth: 0 },
  // The line under a phone's bar, on the bar's own edges and ground.
  under: {
    display: {
      default: "none",
      [SMALL_BAR]: { default: "none", [media.maxMd]: "flex" },
      [PHONE_BAR]: "flex",
    },
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    paddingInline: { default: size.appShellPageInline, [media.lg]: 0 },
    paddingBlockEnd: space["2"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  underName: { fontWeight: font.weightMedium, minWidth: 0 },
  // The field's ground runs a little past its words.
  renaming: { marginInline: space["1"] },
  words: {
    display: "block",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    overflow: "hidden",
  },
  // A view kept while another shows: its state stays.
  away: { display: "none" },
  // The canvas fills the page's card edge to edge, as the concept canvas does.
  flow: {
    // The text the reference's shell gives a page, which what isn't sized
    // itself inherits (the item shell here sets a smaller one).
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    animationName: { default: fadeIn, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.ease,
  },
  runs: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  runsScroll: { flexGrow: 1, minHeight: 0, overflowY: "auto" },
  // As wide as the page, with the room round it the reference's shell
  // gives a page: the frame's item shell here gives none of its own. The
  // room under it scrolls with it, so the pager under the last run is
  // never cut off at the card's foot.
  column: {
    // The text the reference's shell gives a page, which what isn't sized
    // itself inherits (the item shell here sets a smaller one).
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    boxSizing: "border-box",
    width: "100%",
    paddingBlockStart: space["6"],
    paddingBlockEnd: space["8"],
    paddingInline: space["6"],
  },
});

/**
 * The workflow as core answered the last change made on the page (its
 * name, Pause) until the page reads it again; `onChange` takes a change.
 */
const useChanged = (read: WorkflowResource) => {
  const router = useRouter();
  const [changed, setChanged] = useState<WorkflowResource>();
  const [seen, setSeen] = useState(read);
  if (read !== seen) {
    setSeen(read);
    setChanged(undefined);
  }
  return {
    resource: changed ?? read,
    onChange: (next: WorkflowResource): void => {
      setChanged(next);
      void router.invalidate();
    },
  };
};

/** Whether a draft was written and passes: revision 0 is the live version's definition. */
const passes = (draft: WorkflowDraft | undefined): boolean =>
  draft !== undefined && draft.revision > 0 && draft.diagram !== null;

/**
 * Whether a new workflow is being set up, for its builders: while Grasp's
 * agent works on it in the chat beside it, until a draft passes. Else its
 * page as it is, an empty canvas when nothing came of it: the chat says
 * what happened. Any other workflow, one with a version or a draft that
 * passed, shows as it is, and stays so while the page is open.
 */
const useSettingUp = (
  resource: WorkflowResource,
  latest: WorkflowDraft | undefined,
  { busy, waiting }: { busy: boolean; waiting: boolean }
): { settingUp: boolean; waiting: boolean } => {
  // The workflow whose draft was seen passing on this page.
  const [passed, setPassed] = useState<string>();
  if (passes(latest) && passed !== resource.id) {
    setPassed(resource.id);
  }
  const settingUp =
    (busy || waiting) &&
    resource.role === "builder" &&
    resource.currentVersion === null &&
    passed !== resource.id &&
    !passes(latest);
  return { settingUp, waiting: !busy && waiting };
};

/**
 * The view the page shows: the one asked for, but Runs and tests only for
 * its builders; anyone else, and anyone who asked for none, has its canvas.
 */
const shownView = (
  asked: WorkflowView | undefined,
  builder: boolean
): WorkflowView | undefined =>
  asked === "runs" && !builder ? undefined : asked;

/** What the workflow's page read. */
interface WorkflowPageRead {
  resource: WorkflowResource;
  draft: Loaded<WorkflowDraft> | undefined;
  /** Its draft as its builders share it, as the page loaded: for its builders alone. */
  shared: DraftRead | undefined;
  /** Its live version drawn, for anyone who doesn't build it. */
  published: Loaded<WorkflowPublishedDiagram | null> | undefined;
  versions: Loaded<WorkflowResourceVersion[]>;
  params: Loaded<WorkflowParams>;
  /** What it keeps between runs, for its builders and admins only. */
  state: Loaded<WorkflowState> | undefined;
  runs: Loaded<WorkflowResourceRun[]>;
  /** The answers its runs wait for that the reader may give. */
  decisions: Loaded<DecisionPage>;
  /** What starts it, where the reader manages its triggers. */
  triggers: Loaded<WorkflowTrigger[]> | undefined;
  /** What its live version asks of them. */
  startsWith: StartsWith;
  askable: Loaded<boolean>;
  activity: Loaded<WorkflowActivity[]>;
  /** Why its triggers start nothing, if they can't; null where they can or core didn't list them. */
  blocked: TriggerBlock | null;
  names: Names;
  /** The catalog as it lists to the reader, for the app each step acts in. */
  catalog: StepCatalog;
  /** Who reads it: what its History offers them. */
  identity: Pick<Identity, "userId" | "role">;
  /** Whether the reader is one of the organization's admins, who approve its bindings. */
  admin: boolean;
}

/** What each view is called, after the way back to the canvas. */
const useViewNames = () => {
  const { t } = useLingui();
  return {
    runs: t({
      message: "Runs and tests",
      context: "a workflow's builder view",
    }),
    settings: t({ message: "Settings", context: "a workflow's view" }),
  } satisfies Record<WorkflowView, string>;
};

/** Where Run leads from its dialog: a run it started, or where a refused binding is approved. */
interface BarRun {
  onFiles: () => void;
  onOpenRun: (id: string) => void;
  /** Takes a run it started, by its ID, to follow first. */
  onStarted: (id: string) => void;
}

/** For its builders its views, its name and where it stands, then Settings, Test, Share and Publish; for anyone else the way back, what needs a look, the ways to its runs and Settings, and Run. */
const WorkflowBar = ({
  resource,
  blocked,
  admin,
  back,
  view,
  paused,
  builder,
  draft,
  unread,
  members,
  running,
  waiting,
  latest,
  worked,
  unapproved,
  publish,
  run,
  test,
  onTest,
  onRenamed,
  onShared,
}: {
  resource: WorkflowResource;
  blocked: TriggerBlock | null;
  /** Whether the reader is an admin, who allows triggers. */
  admin: boolean;
  back: LinkedCrumb;
  /** The view open; none on its canvas. */
  view: WorkflowView | undefined;
  paused: boolean;
  builder: boolean;
  /** Its draft, for its builders, as read last. */
  draft: DraftRead | undefined;
  /** Why there is none, where it couldn't be read. */
  unread: DraftUnread | undefined;
  /** Whom it is shared with, for its builders, as read last. */
  members: MembersRead;
  /** Whether Grasp works on it, or checks it. */
  running: boolean;
  waiting: number;
  latest: WorkflowDraft | undefined;
  /** The draft on its canvas, against the one Publish takes. */
  worked: Worked;
  /** How many of the things its live version uses no admin approved; undefined while that isn't known. */
  unapproved: number | undefined;
  /** What Publish says of it besides its check (publish-facts.tsx). */
  publish: Omit<PublishedWorkflow, "draft" | "onOpen">;
  /** Where a run started from here leads. */
  run: BarRun;
  /** Test, for its builders: its window docks by the canvas. */
  test: TestLink;
  /** Opens that window, from whichever view shows, or closes it. */
  onTest: () => void;
  /** Takes the workflow as core has it once its builder renamed it. */
  onRenamed: (changed: WorkflowResource) => void;
  onShared: () => void;
}) => {
  const viewNames = useViewNames();
  const live = resource.currentVersion;
  const label = workflowLabel(resource);
  const { t } = useLingui();
  const navigate = useNavigate();
  const core = useCore();
  const [renaming, setRenaming] = useState(false);
  const standing = {
    workflow: resource.id,
    view,
    live,
    paused,
    unapproved,
    blocked,
    builder,
    admin,
  };
  if (builder) {
    /** Shows a view in place of the one open; its canvas for none. */
    const show = (next: WorkflowView | undefined): void => {
      void navigate({
        to: "/workflows/$workflow",
        params: { workflow: resource.id },
        replace: true,
        search: next === undefined ? {} : { view: next },
      });
    };
    let testBlocked: string | undefined;
    if (running) {
      testBlocked = t`Grasp is updating the draft…`;
    } else if (latest?.diagram === null) {
      testBlocked = t`You can test once the draft passes its check.`;
    }
    return (
      <>
        <ItemBar
          seamless
          name={label}
          back={back}
          // Settings, then in the order it goes: tried, shared, published.
          actions={
            <>
              <StudioSettings
                label={viewNames.settings}
                onOpenChange={(open) => {
                  show(open ? "settings" : undefined);
                }}
                open={view === "settings"}
              />
              <TestControl
                {...run}
                blocked={testBlocked}
                link={test}
                live={live}
                name={label}
                onTest={onTest}
                paused={paused}
                shown={view === undefined}
                workflow={resource.id}
              />
              <ShareWithTeam
                workflow={{ ...publish, draft: latest }}
                draft={draft}
                unread={unread}
                members={members}
                onShared={onShared}
                draftBlocked={
                  latest?.revision === draft?.revision &&
                  (latest?.problems.length ?? 0) > 0
                }
                running={running}
                worked={worked}
                shared={{
                  subject: { kind: "workflow", id: resource.id },
                  name: label,
                  owner: resource.owner,
                  live,
                  liveLabel: resource.liveLabel,
                }}
              />
            </>
          }
          lead={
            <>
              <StudioTabs
                order={["flow", "runs"] as const}
                names={{ flow: t`Flow`, runs: t`Runs` }}
                icons={{ flow: WorkflowIcon, runs: HistoryIcon }}
                view={view === "settings" ? undefined : (view ?? "flow")}
                waiting={{
                  view: "runs",
                  count: waiting,
                  label: t`${plural(waiting, { one: "Runs, # thing waiting for you", other: "Runs, # things waiting for you" })}`,
                }}
                onPick={(next) => {
                  show(next === "flow" ? undefined : next);
                }}
              />
              <span {...stylex.props(styles.named)}>
                <span
                  {...stylex.props(styles.name, renaming && styles.renaming)}
                >
                  <TitleEdit
                    editing={renaming}
                    maxLength={workflowTitleMaxLength}
                    onEditingChange={setRenaming}
                    onRename={async (title) => {
                      onRenamed(
                        await core.withSession(
                          async (session) =>
                            await session.workflowResources.setTitle(
                              resource.id,
                              title
                            )
                        )
                      );
                    }}
                    value={label}
                  >
                    <span title={label} {...stylex.props(styles.words)}>
                      {label}
                    </span>
                  </TitleEdit>
                </span>
                <BarStatus {...standing} />
              </span>
            </>
          }
        />
        <div {...stylex.props(styles.under)}>
          {/* The page's heading says it already. */}
          <span aria-hidden {...stylex.props(styles.words, styles.underName)}>
            {label}
          </span>
          <BarStatus {...standing} whole />
        </div>
      </>
    );
  }
  return (
    <CanvasBar
      actions={
        <>
          <BarNews {...standing} />
          <ReaderActions view={view} waiting={waiting} workflow={resource.id} />
          {live === null ? null : (
            <RunButton
              {...run}
              live={live}
              name={label}
              paused={paused}
              workflow={resource.id}
            />
          )}
        </>
      }
      back={
        view === undefined
          ? back
          : {
              label,
              to: "/workflows/$workflow",
              params: { workflow: resource.id },
            }
      }
      floats={view === undefined}
      name={label}
      title={view === undefined ? label : viewNames[view]}
    />
  );
};

/**
 * What starts it, as its Start says: the kind of the first trigger that is
 * on and can start it, else of the first that is on; null when none is (by
 * hand), unset while unread. How many more are on, and whether a published
 * workflow has some and none can start it.
 */
const startsOf = (
  {
    triggers,
    startsWith,
  }: {
    triggers: Loaded<WorkflowTrigger[]> | undefined;
    startsWith: StartsWith;
  },
  live: number | null
): {
  trigger: TriggerKind | null | undefined;
  more: number;
  blocked: boolean;
} => {
  if (triggers?.state !== "ready") {
    return { trigger: undefined, more: 0, blocked: false };
  }
  const on = rowTriggersOf(triggers.data, startsWith);
  const first = on.find((each) => each.blocked === null) ?? on[0];
  return {
    trigger: first?.kind ?? null,
    more: Math.max(on.length - 1, 0),
    blocked:
      live !== null &&
      on.length > 0 &&
      on.every((each) => each.blocked !== null),
  };
};

/**
 * Its builders' views: the canvas and Runs and tests, each kept while
 * another view shows, so the canvas's zoom and layout stay and a test
 * going on stays followed.
 */
const BuilderViews = ({
  view,
  ask,
  draft,
  latest,
  live,
  starting,
  test,
  workflow,
  runs,
  decisions,
  failure,
  onRetry,
  activity,
  names,
  catalog,
  busy,
  onDraft,
  onUnsaved,
  renderStarts,
  labels,
}: {
  view: WorkflowView | undefined;
  /** What a link asked of its canvas. */
  ask: CanvasAsk | undefined;
  draft: Loaded<WorkflowDraft> | undefined;
  /** Its draft as written last, on this page. */
  latest: WorkflowDraft | undefined;
  /** Its live version drawn, shown while the draft has no drawing. */
  live: Loaded<WorkflowPublishedDiagram | null> | undefined;
  /** What starts it, as its Start says. */
  starting: ReturnType<typeof startsOf>;
  /** The bar's Test, whose window docks by the canvas. */
  test: TestLink;
  workflow: string;
  runs: Loaded<WorkflowResourceRun[]>;
  /** The answers its runs wait for that the reader may give. */
  decisions: Loaded<DecisionPage>;
  /** Why its runs and what waits may be behind, and reading them again (live-runs.ts). */
  failure: string | undefined;
  onRetry: () => void;
  activity: Loaded<WorkflowActivity[]>;
  names: Names;
  /** The catalog, for the app each step acts in. */
  catalog: StepCatalog;
  /** Grasp's chat is changing the draft: the canvas changes nothing meanwhile. */
  busy: boolean;
  /** Takes its draft as core has it, once saved or read again from the canvas. */
  onDraft: (draft: WorkflowDraft) => void;
  /** Hears what of its builder's on the canvas isn't in its draft yet. */
  onUnsaved: (unsaved: Unsaved | undefined) => void;
  /** What starts it, to set in its Start's panel. */
  renderStarts: (at: StartAt) => ReactElement;
  /** Each version's label, as History names it, by its number. */
  labels: ReadonlyMap<number, string> | undefined;
}) => {
  const [part, setPart] = useState<TracesPart>("runs");
  const core = useCore();
  const actions = coreActions(core);
  // Its builders' own changes on the canvas, saved to its draft.
  // What core answers is the draft as it now is, which the page's bar hears
  // of here, not only from the watch: a telling it lost would leave Publish
  // saying nothing changed.
  const store: DraftStore = {
    edit: async (input) => {
      const saved = await core.withSession(
        async (session) => await session.workflowResources.edit(workflow, input)
      );
      onDraft(saved);
      return saved;
    },
    read: async () => {
      const found = await core.withSession(
        async (session) => await session.workflowResources.draft(workflow)
      );
      onDraft(found);
      return found;
    },
  };
  return (
    <>
      {/* Kept while another view shows: its zoom and layout stay. */}
      {draft === undefined ? null : (
        <div {...stylex.props(view === undefined ? styles.flow : styles.away)}>
          <DraftFlow
            actions={actions}
            ask={ask}
            workflow={workflow}
            away={view !== undefined}
            busy={busy}
            catalog={catalog}
            latest={latest}
            loaded={draft}
            live={live?.state === "ready" ? live.data : undefined}
            onUnsaved={onUnsaved}
            moreTriggers={starting.more}
            startsBlocked={starting.blocked}
            test={test}
            renderStarts={renderStarts}
            store={store}
            trigger={starting.trigger}
          />
        </div>
      )}
      {/* Kept while another view shows: a test going on stays followed. */}
      <div {...stylex.props(view === "runs" ? styles.runs : styles.away)}>
        <div {...stylex.props(styles.runsScroll)}>
          <div {...stylex.props(styles.column)}>
            <Traces
              activity={activity}
              decisions={decisions}
              failure={failure}
              labels={labels}
              names={names}
              onPartChange={setPart}
              onRetry={onRetry}
              part={part}
              runs={runs}
              workflow={workflow}
            />
          </div>
        </div>
      </div>
    </>
  );
};

/** The workflow's chat, beside all three builder views where both have room; else a press away. */
const useWorkflowChat = (
  id: string,
  label: string,
  builder: boolean,
  handedOver: string | undefined
) => {
  const crowded = useMediaQuery(crowdedQuery);
  useStudioChat(builder && !crowded);
  useCanvasFirst(builder && crowded, handedOver !== undefined);
  return useChatAbout({ kind: "workflow", id }, label, {
    at: builder ? "building" : "reading",
    handedOver,
  });
};

/**
 * Its canvas for anyone who doesn't build it: its live version, read
 * only; kept while Settings shows, so its zoom, place and open step stay.
 */
const ReaderFlow = ({
  published,
  catalog,
  away,
}: {
  published: Loaded<WorkflowPublishedDiagram | null> | undefined;
  /** The catalog, for the app each step acts in. */
  catalog: StepCatalog;
  /** Whether another view shows in its place. */
  away: boolean;
}) =>
  published === undefined ? null : (
    <div {...stylex.props(away ? styles.away : styles.flow)}>
      {published.state === "ready" ? (
        <LiveFlow catalog={catalog} published={published.data} />
      ) : (
        <NotLoadedState page={published} />
      )}
    </div>
  );

const WorkflowResourceView = ({
  back,
  view: asked,
  section,
  handedOver,
  ask,
  ...read
}: WorkflowPageRead & {
  /** What a link asked of its canvas. */
  ask: CanvasAsk | undefined;
  back: LinkedCrumb;
  /** The view the address asks for, if any. */
  view: WorkflowView | undefined;
  section: WorkflowSettingsSection | undefined;
  /** The chat the address names, to carry on beside it if it is about it. */
  handedOver: string | undefined;
}) => {
  const { draft, activity, names } = read;
  const { resource, onChange } = useChanged(read.resource);
  const navigate = useNavigate();
  const builder = resource.role === "builder";
  // What its builders build: none for anyone else.
  const built = builder
    ? ({ kind: "workflow", id: resource.id } as const)
    : undefined;
  const view = shownView(asked, builder);
  const label = workflowLabel(resource);
  const chat = useWorkflowChat(resource.id, label, builder, handedOver);
  // Read as the page loaded, so its draft shows from its first render.
  const {
    draft: shared,
    unread,
    reread,
    wrote,
  } = useDraft(built, chat.worked, {
    seed: read.shared,
  });
  // A section opens in its dialog over the view shown, which stays.
  const open = (to: WorkflowSearch): void => {
    void navigate({
      to: "/workflows/$workflow",
      params: { workflow: resource.id },
      search: to,
    });
  };
  const { latest, hold, readLatest, worked, handleUnsaved } = useCanvasDraft(
    resource.id,
    draft,
    shared?.revision,
    () => {
      if (view !== undefined) {
        open({});
      }
    }
  );
  const leave = useLeaveUnsaved(worked.unsaved);
  const test = useTestLink();
  const [shares, setShares] = useState(0);
  // Whom it is shared with, for one who builds it; none for anyone else.
  const membersRead = useMembersRead(built, shares);
  const members = membersKnown(membersRead);
  const { paused } = resource;

  // Its runs and what waits, as they go (live-runs.ts).
  const going = useLiveRuns(resource.id, read.runs, read.decisions);
  const openRun = (id: string): void => {
    void navigate({
      to: "/workflows/$workflow/runs/$run",
      params: { workflow: resource.id, run: id },
    });
  };
  // What its live version waits for before it can run, for who can do
  // something about it.
  const access = useWaitingAccess({
    resource,
    versions: read.versions,
    admin: read.admin,
    view,
    section,
  });
  const setup = useSettingUp(resource, latest, chat);
  if (setup.settingUp) {
    return (
      <ItemShell
        bar={
          <CanvasBar
            actions={
              <>
                <SettingUpBadge />
                <ShareOnceReady />
              </>
            }
            back={back}
            inSidebar
            name={label}
          />
        }
      >
        {/* What the person calls it: its chat's title, which the plan
          named, as its own name is one for good, in core's letters. */}
        <SettingUp name={chat.title ?? label} waiting={setup.waiting} />
      </ItemShell>
    );
  }
  const Shell = builder ? StudioShell : ItemShell;
  const live = resource.currentVersion;
  const starting = startsOf(read, live);
  const run: BarRun = {
    onFiles: () => {
      open({ view, section: "files" });
    },
    onOpenRun: openRun,
    onStarted: going.started,
  };
  const status = (
    <WorkflowStatus
      admin={read.admin}
      blocked={read.blocked}
      builder={builder}
      live={live}
      paused={paused}
      unapproved={access.waiting}
    />
  );
  const settings: WorkflowRead = {
    ...read,
    resource,
    who: members === undefined ? undefined : memberNames(members),
    savedAt: shared?.updatedAt ?? null,
    waitingAccess: access.waiting,
    onAccessChanged: access.again,
    status,
    pause: builder ? (
      <PauseControl
        live={live}
        name={label}
        onChange={onChange}
        paused={paused}
        workflow={resource.id}
      />
    ) : null,
  };
  const rereadShared = (): void => {
    reread();
    readLatest();
    setShares((before) => before + 1);
  };
  return (
    <Shell
      bar={
        <WorkflowBar
          admin={read.admin}
          back={back}
          blocked={read.blocked}
          builder={builder}
          draft={shared}
          unread={unread}
          members={membersRead}
          onRenamed={onChange}
          onShared={rereadShared}
          resource={resource}
          run={run}
          test={test}
          onTest={() => {
            // Its window docks by the canvas, which shows first.
            if (view !== undefined) {
              open({});
            }
            test.toggle.current?.();
          }}
          waiting={
            going.decisions.state === "ready" ? going.decisions.data.total : 0
          }
          latest={latest}
          worked={worked}
          running={chat.busy}
          paused={paused}
          publish={{
            id: resource.id,
            triggers: read.triggers,
            startsWith: read.startsWith,
            catalog: read.catalog,
            renderPart: (part) => (
              <WorkflowSection read={settings} section={part} />
            ),
            onPartLeft: (part) => {
              // What it may use may have been approved or revoked there.
              if (part === "files") {
                access.again();
              }
            },
            onFill: () => {
              open({});
            },
            onStep: (step) => {
              open({ step });
            },
          }}
          unapproved={access.waiting}
          view={view}
        />
      }
    >
      <WaitingAccessNotice
        access={access}
        admin={read.admin}
        onFiles={() => {
          open({ view, section: "files" });
        }}
        byHand={starting.trigger === null}
        onStarts={() => {
          open({ view, section: "triggers" });
        }}
      />
      {/* Its builders have all of its runs, and what waits, a tab away. */}
      {view === undefined && !builder ? (
        <WorkflowRunsPanel
          decisions={going.decisions}
          failure={going.failure}
          names={names}
          onRetry={() => {
            going.retry();
          }}
          runs={going.runs}
          workflow={resource.id}
        />
      ) : null}
      {builder ? (
        <BuilderViews
          activity={activity}
          ask={ask}
          busy={chat.busy}
          catalog={read.catalog}
          decisions={going.decisions}
          draft={draft}
          failure={going.failure}
          labels={labelsOf(read.versions)}
          latest={latest}
          live={read.published}
          names={names}
          onDraft={(next) => {
            hold(next);
            wrote(next.revision);
          }}
          onRetry={() => {
            going.retry();
          }}
          onUnsaved={handleUnsaved}
          test={test}
          runs={going.runs}
          starting={starting}
          renderStarts={(at) => (
            <WorkflowTriggers
              {...at}
              admin={read.admin}
              builder={builder}
              live={live}
              me={names.me}
              paused={paused}
              unapproved={access.waiting}
              workflow={resource.id}
            />
          )}
          view={view}
          workflow={resource.id}
        />
      ) : null}
      {builder ? null : (
        <ReaderFlow
          away={view !== undefined}
          catalog={read.catalog}
          published={read.published}
        />
      )}
      {view === "settings" ? <WorkflowSettings read={settings} /> : null}
      <LeaveConfirmDialog {...leave} />
      <WorkflowSectionDialog
        onSharingClosed={rereadShared}
        read={settings}
        section={section}
        view={view}
      />
    </Shell>
  );
};

/** People's names by ID. */
interface People {
  people: ReadonlyMap<string, string>;
}

const noPeople: People = { people: new Map() };

const WorkflowResourcePage = () => {
  const {
    resource,
    people: peopleRead,
    catalog: catalogRead,
    ...read
  } = Route.useLoaderData();
  // Read beside the page rather than before it, "Someone else" standing in
  // until the names come.
  const people = useLastData(peopleRead) ?? noPeople;
  const catalog = useStepCatalog(catalogRead);
  // The canvas draws every step anew for another drawing, though most rereads bring the same.
  const draft = useSameRead(read.draft);
  const published = useSameRead(read.published);
  const { identity } = Route.useRouteContext();
  const { workflow } = Route.useParams();
  const { view, section, chat, step, testRun, start } = Route.useSearch();
  const ask = useCanvasAsk({ workflow, step, testRun, start });
  const { t } = useLingui();
  const back: LinkedCrumb = { label: t`Workflows`, to: "/workflows" };
  if (resource.state !== "ready") {
    return (
      <PageNotLoaded
        crumbs={[back, { label: t`Workflow` }]}
        icon={WorkflowMark}
        notFound={t`Workflow not found`}
        page={resource}
      />
    );
  }
  return (
    <WorkflowResourceView
      // Another workflow starts afresh, nothing heard of this one's draft
      // or chat carried over; a new current version of this one keeps
      // the page as it stands.
      key={resource.data.id}
      {...read}
      admin={isAdmin(identity.role)}
      ask={ask}
      back={back}
      blocked={
        read.triggers?.state === "ready"
          ? workflowBlock(read.triggers.data, read.startsWith)
          : null
      }
      catalog={catalog}
      draft={draft}
      handedOver={chat}
      identity={identity}
      names={{ people: people.people, me: identity.userId }}
      published={published}
      resource={resource.data}
      section={section}
      view={view}
    />
  );
};

/**
 * A read the reader's role says they may have, as the page shows it: one
 * core refused all the same (their role changed since) is a refusal.
 */
const refusedIfNone = <T,>(read: Loaded<T | null>): Loaded<T> => {
  if (read.state !== "ready") {
    return read;
  }
  return read.data === null
    ? notLoaded(roleErrors.create("role.forbidden"))
    : { state: "ready", data: read.data };
};

/** A workflow's mark, where a page says it wasn't found. */
const WorkflowMark = () => <Icon icon={WorkflowIcon} />;

export const Route = createFileRoute("/_shell/workflows/$workflow")({
  // Grasp's chat has no place until the page says which workflow is open
  // (chat/chat-subject.ts): its own docks beside its builders' canvas, the
  // person's beside everything else.
  staticData: { chat: chatPresence.hidden },
  validateSearch: workflowSearchOf,
  pendingComponent: PageLoading,
  loader: async ({ context: { core, identity }, params: { workflow } }) => {
    // Names only, and not waited for: "Someone else" stands in until they come.
    const people = loadFromCore(
      core,
      async (session): Promise<People> => await readWorkflowNames(session)
    );
    // The catalog, for the app each step acts in, not waited for either: steps
    // show their kind until it comes.
    const catalog = loadFromCore(core, async (session) => {
      const { entries } = await session.connections.catalog();
      return new Map(
        entries.map((entry) => [`${entry.source}:${entry.id}`, entry])
      );
    });
    // Every read at once, those of its builders and admins too: core
    // refuses a draft or kept state to anyone else, which reads as none
    // (`nullIfRefused`), and the reader's role, which comes with the
    // workflow, decides below which the page keeps.
    const [
      resource,
      draftRead,
      sharedRead,
      publishedRead,
      versions,
      params,
      stateRead,
      runs,
      askable,
      activity,
      triggersRead,
      waiting,
      startForm,
      organization,
    ] = await Promise.all([
      loadFromCore(
        core,
        async (session) => await session.workflowResources.get(workflow)
      ),
      loadFromCore(
        core,
        async (session) =>
          await nullIfRefused(session.workflowResources.draft(workflow))
      ),
      // Its draft as its builders share it, so the page has it from the start.
      loadFromCore(
        core,
        async (session) =>
          await nullIfRefused(
            session.drafts.get({ kind: "workflow", id: workflow })
          )
      ),
      // Its live version drawn, for anyone it is shared with.
      loadFromCore(
        core,
        async (session) => await session.workflowResources.published(workflow)
      ),
      loadFromCore(
        core,
        async (session) => await workflowVersions(session, workflow)
      ),
      loadFromCore(
        core,
        async (session) => await session.workflowResources.params(workflow)
      ),
      loadFromCore(
        core,
        async (session) =>
          await nullIfRefused(session.workflowResources.state(workflow))
      ),
      loadFromCore(
        core,
        async (session) => await session.workflowResources.runs(workflow)
      ),
      loadFromCore(
        core,
        async (session) => await session.workflowResources.askable(workflow)
      ),
      loadFromCore(
        core,
        async (session) => await session.workflowResources.activity(workflow)
      ),
      loadFromCore(
        core,
        async (session) =>
          await session.workflowResources.triggers.list(workflow)
      ),
      // The answers its runs wait for that the reader may give.
      loadFromCore(
        core,
        async (session) => await session.decisions.waiting(workflow)
      ),
      // What a run starts with, and whether email arrives at all: with its
      // triggers, whether each can start it.
      loadFromCore(
        core,
        async (session) => await session.workflowResources.startForm(workflow)
      ),
      loadFromCore(core, async (session) => await session.organization.get()),
    ]);
    const startsWith: StartsWith = {
      args: startForm.state === "ready" ? startForm.data.args : undefined,
      inbox:
        organization.state === "ready" ? organization.data.inbox : undefined,
    };
    const role = resource.state === "ready" ? resource.data.role : undefined;
    const manages =
      role !== undefined && (role === "builder" || isAdmin(identity.role));
    // Its draft, for its builders alone. What it keeps between runs, as
    // its runs' results, for its builders and the organization's admins.
    const draft: Loaded<WorkflowDraft> | undefined =
      role === "builder" ? refusedIfNone(draftRead) : undefined;
    const state: Loaded<WorkflowState> | undefined = manages
      ? refusedIfNone(stateRead)
      : undefined;
    // What starts it, for whether anything can: only where the reader
    // manages its triggers. Core lists anyone else their own alone, which
    // says nothing of it.
    const triggers: Loaded<WorkflowTrigger[]> | undefined = manages
      ? triggersRead
      : undefined;
    // What runs: anyone else sees it drawn; its builders see the draft,
    // and this while the draft has no drawing.
    const published: Loaded<WorkflowPublishedDiagram | null> | undefined =
      role === undefined ? undefined : publishedRead;
    // Not read is not read yet: the page reads it again as it follows it.
    const shared =
      role === "builder" && sharedRead.state === "ready"
        ? (sharedRead.data ?? undefined)
        : undefined;
    return {
      resource,
      draft,
      shared,
      published,
      versions,
      params,
      state,
      runs,
      askable,
      activity,
      // A read that failed says so where they show: none of them is not
      // the same as none waiting.
      decisions: waiting,
      triggers,
      startsWith,
      people,
      catalog,
    };
  },
  component: WorkflowResourcePage,
});
