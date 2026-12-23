import type { DecisionView } from "@grasp-os/shared/decisions";
import type { DraftRead } from "@grasp-os/shared/drafts";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { workflowLabel } from "@grasp-os/shared/workflow-resources";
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
import { Icon, WorkflowIcon } from "@grasp-os/ui/lib/icons";
import { duration, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  createFileRoute,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import type { PageStance } from "../chat/active-chat.ts";
import { chatPresence } from "../chat/chat-presence.ts";
import { useChatAbout } from "../chat/global-chat.tsx";
import {
  ShareWithTeam,
  showsUnpublishedChanges,
  UnpublishedChanges,
} from "../drafts/share-with-team.tsx";
import {
  memberNames,
  membersKnown,
  useMembersRead,
} from "../drafts/sharing.tsx";
import type { MembersRead } from "../drafts/sharing.tsx";
import { useDraft } from "../drafts/use-draft.ts";
import { useSidebarAway } from "../frame/back-pill.tsx";
import { CanvasBar } from "../frame/canvas-bar.tsx";
import type { LinkedCrumb } from "../frame/crumb.tsx";
import { ItemShell } from "../frame/item-shell.tsx";
import { OverPage } from "../frame/page-banner.tsx";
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
import { loadFromCore, notLoaded, nullIfRefused } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import type { Names } from "../workflows/activity-words.ts";
import { useStepCatalog } from "../workflows/canvas/step-app.tsx";
import type { StepCatalog } from "../workflows/canvas/step-app.tsx";
import { useLiveRuns } from "../workflows/live-runs.ts";
import { workflowBlock } from "../workflows/overview.ts";
import type { TriggerBlock } from "../workflows/overview.ts";
import { workflowSearchOf } from "../workflows/page-search.ts";
import type { WorkflowView } from "../workflows/page-search.ts";
import { readWorkflowNames, workflowVersions } from "../workflows/reads.ts";
import { WorkflowRunsPanel } from "../workflows/runs-panel.tsx";
import type { WorkflowSettingsSection } from "../workflows/settings-sections.ts";
import { StartIndependentRun } from "../workflows/start-run.tsx";
import type { RunFace } from "../workflows/start-run.tsx";
import { Traces } from "../workflows/traces.tsx";
import type { TracesPart } from "../workflows/traces.tsx";
import { useWorkflowDraft } from "../workflows/use-workflow-draft.ts";
import type { DraftStore } from "../workflows/use-workflow-editing.ts";
import { LiveFlow, WorkflowFlow } from "../workflows/workflow-flow.tsx";
import { WorkflowMenu } from "../workflows/workflow-menu.tsx";
import { WorkflowSettings } from "../workflows/workflow-settings.tsx";
import { PauseControl, WorkflowStatus } from "../workflows/workflow-status.tsx";

// One independent workflow (platform specification 13). It opens on its
// canvas (`workflow-flow.tsx`), for anyone: for its builders its draft,
// with Grasp's chat about it docked beside (chat/chat-subject.ts), which
// draws it, the canvas following the draft as anyone writes it
// (`workflows/use-workflow-draft.ts`); for anyone else it is shared with,
// its live version, never its draft, which can hold a sensitive default.
// Run, which starts its live version by hand in a dialog, is on the
// canvas's toolbar. Beside the canvas, in the page's panel
// (`runs-panel.tsx`), what waits on the reader and its runs, each opening
// its own page (routes/_shell.workflows.$workflow_.runs.$run.tsx); the
// page's menu shows and hides it, and says how many answers wait. Once it
// is shared, a line over the page says it has changes only its builders
// see, with Undo.
//
// - Runs and tests, for its builders: every run, a test of the draft on
//   recent real items, and what happened to it lately (`traces.tsx`).
// - Settings (`workflow-settings.tsx`): everything else, in one column
//   as an agent's are: where it stands and Pause, then a row each for
//   when it runs, what it asks for, what it may use, who can use it and
//   its History, each opening in a dialog (`?section=` names the open one).
//
// For its builders these are the sidebar's rows (workflow-section.tsx),
// its way back and its name too. No bar crosses the page: the menu and, for
// its builders, Publish float over the canvas's top corner, and stand on a
// line over the other views (frame/canvas-bar.tsx). Everyone can open
// Settings from the menu.

// The canvas comes in softly as it is shown again.
const fadeIn = stylex.keyframes({
  from: { opacity: 0 },
  to: { opacity: 1 },
});

const styles = stylex.create({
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
  // The room below the reference's shell gives a page stands outside what
  // scrolls, so the runs stop short of the card's foot.
  runs: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    paddingBlockEnd: space["8"],
  },
  runsScroll: { flexGrow: 1, minHeight: 0, overflowY: "auto" },
  // As wide as the page, with the room round it the reference's shell
  // gives a page: the frame's item shell here gives none of its own.
  column: {
    // The text the reference's shell gives a page, which what isn't sized
    // itself inherits (the item shell here sets a smaller one).
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    boxSizing: "border-box",
    width: "100%",
    paddingBlockStart: space["6"],
    paddingInline: space["6"],
  },
});

/**
 * Whether it is paused, as core answered the last change made on the
 * page until the page reads it again, and whether the reader may pause
 * and resume it (a builder of it); `onChange` takes a change.
 */
const usePaused = (resource: WorkflowResource) => {
  const router = useRouter();
  // As core answered the last change made here, until the next read.
  const [changed, setChanged] = useState<WorkflowResource>();
  const [seen, setSeen] = useState(resource);
  if (resource !== seen) {
    setSeen(resource);
    setChanged(undefined);
  }
  const onChange = (next: WorkflowResource): void => {
    setChanged(next);
    void router.invalidate();
  };
  return {
    paused: (changed ?? resource).paused,
    pauses: resource.role === "builder",
    onChange,
  };
};

/**
 * The revision a test on recent items runs: the draft's, while it passes
 * and has been written (revision 0 is the live version's definition).
 */
const testableOf = (draft: WorkflowDraft | undefined): number | null =>
  draft !== undefined && draft.revision > 0 && draft.diagram !== null
    ? draft.revision
    : null;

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
  if (testableOf(latest) !== null && passed !== resource.id) {
    setPassed(resource.id);
  }
  const settingUp =
    (busy || waiting) &&
    resource.role === "builder" &&
    resource.currentVersion === null &&
    passed !== resource.id &&
    testableOf(latest) === null;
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
  decisions: Loaded<DecisionView[]>;
  /** What starts it, where the reader manages its triggers. */
  triggers: Loaded<WorkflowTrigger[]> | undefined;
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

/** The way back where the sidebar has none, the workflow menu and, for builders, Publish. */
const WorkflowBar = ({
  resource,
  blocked,
  admin,
  back,
  view,
  paused,
  builder,
  draft,
  members,
  running,
  waiting,
  latest,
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
  /** Whom it is shared with, for its builders, once read. */
  members: MembersRead;
  /** Whether Grasp works on it, or checks it. */
  running: boolean;
  waiting: number;
  latest: WorkflowDraft | undefined;
  onShared: () => void;
}) => {
  const viewNames = useViewNames();
  const live = resource.currentVersion;
  const label = workflowLabel(resource);
  return (
    <CanvasBar
      actions={
        <>
          <WorkflowMenu
            admin={admin}
            builder={builder}
            blocked={live === null ? null : blocked}
            name={label}
            paused={paused}
            view={view}
            waiting={waiting}
            workflow={resource.id}
          />
          {builder ? (
            <ShareWithTeam
              draft={draft}
              members={members}
              onShared={onShared}
              draftBlocked={
                latest?.revision === draft?.revision && latest?.diagram === null
              }
              running={running}
              shared={{
                subject: { kind: "workflow", id: resource.id },
                name: label,
                owner: resource.owner,
                live,
                liveLabel: resource.liveLabel,
              }}
            />
          ) : null}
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
      inSidebar={builder}
      name={label}
      title={view === undefined ? label : viewNames[view]}
    />
  );
};

/** What starts it: its first trigger that is on, null when none is (by hand), unset while unread. */
const firstTrigger = (
  triggers: Loaded<WorkflowTrigger[]> | undefined
): TriggerKind | null | undefined =>
  triggers?.state === "ready"
    ? (triggers.data.find(({ enabled }) => enabled)?.kind ?? null)
    : undefined;

/**
 * Its builders' views: the canvas and Runs and tests, each kept while
 * another view shows, so the canvas's zoom and layout stay and a test
 * going on stays followed.
 */
const BuilderViews = ({
  view,
  draft,
  latest,
  live,
  trigger,
  run,
  workflow,
  runs,
  activity,
  names,
  catalog,
  busy,
  onTriggers,
  labels,
  backOver,
}: {
  view: WorkflowView | undefined;
  draft: Loaded<WorkflowDraft> | undefined;
  /** Its draft as written last, on this page. */
  latest: WorkflowDraft | undefined;
  /** Its live version drawn, shown while the draft has no drawing. */
  live: Loaded<WorkflowPublishedDiagram | null> | undefined;
  /** What starts it: its first trigger's kind, null by hand, unset while unread. */
  trigger: TriggerKind | null | undefined;
  /** Run, on the canvas's toolbar, in the face asked for. */
  run: ((face: RunFace) => ReactNode) | undefined;
  workflow: string;
  runs: Loaded<WorkflowResourceRun[]>;
  activity: Loaded<WorkflowActivity[]>;
  names: Names;
  /** The catalog, for the app each step acts in. */
  catalog: StepCatalog;
  /** Grasp's chat is changing the draft: the canvas changes nothing meanwhile. */
  busy: boolean;
  /** Opens its triggers, in its settings. */
  onTriggers: () => void;
  /** Each version's label, as History names it, by its number. */
  labels: ReadonlyMap<number, string> | undefined;
  /** Whether the page's way back floats over the canvas's top left corner. */
  backOver: boolean;
}) => {
  const [part, setPart] = useState<TracesPart>("runs");
  const core = useCore();
  // Its builders' own changes on the canvas, saved to its draft.
  const store: DraftStore = {
    edit: async (input) =>
      await core.withSession(
        async (session) => await session.workflowResources.edit(workflow, input)
      ),
    read: async () =>
      await core.withSession(
        async (session) => await session.workflowResources.draft(workflow)
      ),
  };
  return (
    <>
      {/* Kept while another view shows: its zoom and layout stay. */}
      {draft === undefined ? null : (
        <div {...stylex.props(view === undefined ? styles.flow : styles.away)}>
          {draft.state === "ready" ? (
            <WorkflowFlow
              away={view !== undefined}
              backOver={backOver}
              busy={busy}
              catalog={catalog}
              draft={latest ?? draft.data}
              live={live?.state === "ready" ? live.data : undefined}
              onTriggers={onTriggers}
              run={run}
              store={store}
              trigger={trigger}
            />
          ) : (
            <NotLoadedState page={draft} />
          )}
        </div>
      )}
      {/* Kept while another view shows: a test going on stays followed. */}
      <div {...stylex.props(view === "runs" ? styles.runs : styles.away)}>
        <div {...stylex.props(styles.runsScroll)}>
          <div {...stylex.props(styles.column)}>
            <Traces
              activity={activity}
              labels={labels}
              names={names}
              onPartChange={setPart}
              part={part}
              runs={runs}
              testable={testableOf(latest)}
              workflow={workflow}
            />
          </div>
        </div>
      </div>
    </>
  );
};

/** How the person stands to the workflow on `view`: its builders draw it on its canvas. */
const stanceOn = (
  view: WorkflowView | undefined,
  builder: boolean
): PageStance => {
  if (!builder) {
    return "reading";
  }
  return view === undefined ? "building" : "live";
};

/**
 * Its canvas for anyone who doesn't build it: its live version, read
 * only; kept while Settings shows, so its zoom, place and open step stay.
 */
const ReaderFlow = ({
  published,
  catalog,
  run,
  away,
}: {
  published: Loaded<WorkflowPublishedDiagram | null> | undefined;
  /** The catalog, for the app each step acts in. */
  catalog: StepCatalog;
  /** Run, on the canvas's toolbar, in the face asked for. */
  run: ((face: RunFace) => ReactNode) | undefined;
  /** Whether another view shows in its place. */
  away: boolean;
}) =>
  published === undefined ? null : (
    <div {...stylex.props(away ? styles.away : styles.flow)}>
      {published.state === "ready" ? (
        <LiveFlow catalog={catalog} published={published.data} run={run} />
      ) : (
        <NotLoadedState page={published} />
      )}
    </div>
  );

/** Where Run leads from its dialog: a run it started, or where a refused binding is approved. */
interface RunWays {
  onFiles: () => void;
  onOpenRun: (id: string) => void;
  /** Takes a run it started, by its ID, to follow first. */
  onStarted: (id: string) => void;
}

/**
 * Run, which starts its live version by hand, in the face the canvas asks
 * for (its icon on the toolbar, with its word where nothing is drawn);
 * nothing to start before a version is live.
 */
const runOf = (
  workflow: string,
  name: string,
  live: number | null,
  ways: RunWays
): ((face: RunFace) => ReactNode) | undefined =>
  live === null
    ? undefined
    : (face) => (
        <StartIndependentRun
          face={face}
          live={live}
          name={name}
          workflow={workflow}
          {...ways}
        />
      );

/**
 * Each published version's label, by its number, as History names it;
 * undefined when the versions couldn't be read.
 */
const labelsOf = (
  versions: Loaded<WorkflowResourceVersion[]>
): ReadonlyMap<number, string> | undefined =>
  versions.state === "ready"
    ? new Map(
        versions.data.flatMap(({ version, label }) =>
          label === null ? [] : [[version, label] as const]
        )
      )
    : undefined;

const WorkflowResourceView = ({
  back,
  view: asked,
  section,
  handedOver,
  ...read
}: WorkflowPageRead & {
  back: LinkedCrumb;
  /** The view the address asks for, if any. */
  view: WorkflowView | undefined;
  section: WorkflowSettingsSection | undefined;
  /** The chat the address names, to carry on beside it if it is about it. */
  handedOver: string | undefined;
}) => {
  const { resource, draft, activity, names } = read;
  const navigate = useNavigate();
  const builder = resource.role === "builder";
  // What its builders build: none for anyone else.
  const built = builder
    ? ({ kind: "workflow", id: resource.id } as const)
    : undefined;
  const view = shownView(asked, builder);
  const label = workflowLabel(resource);
  // Grasp's chat about it, docked beside its canvas for its builders, draws
  // it; beside its other views, and for anyone else, the person's own stays.
  const chat = useChatAbout({ kind: "workflow", id: resource.id }, label, {
    at: stanceOn(view, builder),
    handedOver,
  });
  // Read as the page loaded, so its draft shows from its first render.
  const { draft: shared, reread } = useDraft(built, chat.worked, {
    seed: read.shared,
  });
  const latest = useWorkflowDraft(resource.id, draft, shared?.revision);
  const [shares, setShares] = useState(0);
  // Whom it is shared with, for one who builds it; none for anyone else.
  const membersRead = useMembersRead(built, shares);
  const members = membersKnown(membersRead);
  const { paused, pauses, onChange } = usePaused(resource);
  const sidebarAway = useSidebarAway();
  // Its runs and what waits, as they go (live-runs.ts).
  const going = useLiveRuns(resource.id, read.runs, read.decisions);
  const openRun = (id: string): void => {
    void navigate({
      to: "/workflows/$workflow/runs/$run",
      params: { workflow: resource.id, run: id },
    });
  };
  const open = (
    to:
      | { view: "runs" }
      | { view: "settings"; section: WorkflowSettingsSection }
  ): void => {
    void navigate({
      to: "/workflows/$workflow",
      params: { workflow: resource.id },
      search: to,
    });
  };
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
  const live = resource.currentVersion;
  const unpublished =
    builder && showsUnpublishedChanges(live, shared, members ?? []);
  const run = runOf(resource.id, label, live, {
    onFiles: () => {
      open({ view: "settings", section: "files" });
    },
    onOpenRun: openRun,
    onStarted: going.started,
  });
  const status = (
    <WorkflowStatus
      admin={read.admin}
      blocked={read.blocked}
      builder={builder}
      live={live}
      paused={paused}
      unapproved={undefined}
      who={members === undefined ? undefined : memberNames(members)}
    />
  );
  return (
    <ItemShell
      bar={
        <WorkflowBar
          admin={read.admin}
          back={back}
          blocked={read.blocked}
          builder={builder}
          draft={shared}
          members={membersRead}
          onShared={() => {
            reread();
            setShares((before) => before + 1);
          }}
          resource={resource}
          waiting={
            going.decisions.state === "ready" ? going.decisions.data.length : 0
          }
          latest={latest}
          running={chat.busy}
          paused={paused}
          view={view}
        />
      }
    >
      {unpublished && shared !== undefined ? (
        <OverPage>
          <UnpublishedChanges
            subject={{ kind: "workflow", id: resource.id }}
            draft={shared}
            onChanged={reread}
            running={chat.busy}
          />
        </OverPage>
      ) : null}
      {view === undefined ? (
        <WorkflowRunsPanel
          builder={builder}
          decisions={going.decisions}
          failure={going.failure}
          names={names}
          onAllRuns={() => {
            open({ view: "runs" });
          }}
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
          backOver={sidebarAway}
          busy={chat.busy}
          catalog={read.catalog}
          draft={draft}
          labels={labelsOf(read.versions)}
          latest={latest}
          live={read.published}
          names={names}
          onTriggers={() => {
            open({ view: "settings", section: "triggers" });
          }}
          run={run}
          runs={going.runs}
          trigger={firstTrigger(read.triggers)}
          view={view}
          workflow={resource.id}
        />
      ) : null}
      {builder ? null : (
        <ReaderFlow
          away={view !== undefined}
          catalog={read.catalog}
          published={read.published}
          run={run}
        />
      )}
      {view === "settings" ? (
        <WorkflowSettings
          read={{
            ...read,
            who: members === undefined ? undefined : memberNames(members),
            savedAt: shared?.updatedAt ?? null,
            status,
            pause: pauses ? (
              <PauseControl
                live={live}
                name={label}
                onChange={onChange}
                paused={paused}
                workflow={resource.id}
              />
            ) : null,
          }}
          onSharingClosed={() => {
            reread();
            setShares((before) => before + 1);
          }}
          section={section}
        />
      ) : null}
    </ItemShell>
  );
};

/** People's names by ID. */
interface People {
  people: ReadonlyMap<string, string>;
}

const noPeople: People = { people: new Map() };

/**
 * People's names by ID, for the names on runs and activity lines: read
 * beside the page rather than before it, "Someone else" standing in until
 * they come.
 */
const usePeople = (read: Promise<Loaded<People>>): People => {
  const [people, setPeople] = useState<People>(noPeople);
  useEffect(() => {
    let left = false;
    const settle = async (): Promise<void> => {
      const loaded = await read;
      if (!left && loaded.state === "ready") {
        setPeople(loaded.data);
      }
    };
    void settle();
    return () => {
      left = true;
    };
  }, [read]);
  return people;
};

const WorkflowResourcePage = () => {
  const {
    resource,
    people: peopleRead,
    catalog: catalogRead,
    ...read
  } = Route.useLoaderData();
  const people = usePeople(peopleRead);
  const catalog = useStepCatalog(catalogRead);
  const { identity } = Route.useRouteContext();
  const { view, section, chat } = Route.useSearch();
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
      back={back}
      blocked={
        read.triggers?.state === "ready"
          ? workflowBlock(read.triggers.data, {
              args: undefined,
              inbox: undefined,
            })
          : null
      }
      catalog={catalog}
      handedOver={chat}
      identity={identity}
      names={{ people: people.people, me: identity.userId }}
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
    ]);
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
      people,
      catalog,
    };
  },
  component: WorkflowResourcePage,
});
