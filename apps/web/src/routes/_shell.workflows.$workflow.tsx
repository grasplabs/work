import type { DecisionView } from "@grasp-os/shared/decisions";
import type { DraftRead } from "@grasp-os/shared/drafts";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { SubjectMember } from "@grasp-os/shared/subject-members";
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
import { Button } from "@grasp-os/ui/components/button";
import { Icon, WorkflowIcon } from "@grasp-os/ui/lib/icons";
import { duration, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  createFileRoute,
  Link,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { setActiveChat } from "../chat/active-chat.ts";
import { chatPresence } from "../chat/chat-presence.ts";
import { slotOf } from "../chat/chat-subject.ts";
import { useChatAbout } from "../chat/global-chat.tsx";
import {
  ShareWithTeam,
  showsUnpublishedChanges,
  UnpublishedChanges,
} from "../drafts/share-with-team.tsx";
import { memberNames, useMembers } from "../drafts/sharing.tsx";
import { useDraft } from "../drafts/use-draft.ts";
import { ItemBar, ItemShell } from "../frame/item-shell.tsx";
import {
  NotLoadedState,
  PageLoading,
  PageNotLoaded,
} from "../frame/page-states.tsx";
import { SettingUp, SettingUpBar } from "../frame/setting-up.tsx";
import type { SetUp } from "../frame/setting-up.tsx";
import type { Crumb } from "../frame/site-header.tsx";
import { loadFromCore, notLoaded, nullIfRefused } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import type { Names } from "../workflows/activity-words.ts";
import { catalogOf, useStepCatalog } from "../workflows/canvas/step-app.tsx";
import type { StepCatalog } from "../workflows/canvas/step-app.tsx";
import { useLiveRuns } from "../workflows/live-runs.ts";
import { workflowBlock } from "../workflows/overview.ts";
import type { TriggerBlock } from "../workflows/overview.ts";
import { workflowSearchOf } from "../workflows/page-search.ts";
import type { WorkflowView } from "../workflows/page-search.ts";
import { readWorkflowNames, workflowVersions } from "../workflows/reads.ts";
import { RunsToggle, WorkflowRunsPanel } from "../workflows/runs-panel.tsx";
import type { WorkflowSettingsSection } from "../workflows/settings-sections.ts";
import { StartIndependentRun } from "../workflows/start-run.tsx";
import type { RunFace } from "../workflows/start-run.tsx";
import { Traces } from "../workflows/traces.tsx";
import type { TracesPart } from "../workflows/traces.tsx";
import { useWorkflowDraft } from "../workflows/use-workflow-draft.ts";
import type { DraftStore } from "../workflows/use-workflow-editing.ts";
import { LiveFlow, WorkflowFlow } from "../workflows/workflow-flow.tsx";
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
// page's bar shows and hides it, and says how many answers wait. Once it is shared, a line under the bar says it has
// changes only its builders see, with Undo, as an App's does.
//
// - Runs and tests, for its builders: every run, a test of the draft on
//   recent real items, and what happened to it lately (`traces.tsx`).
// - Settings (`workflow-settings.tsx`): everything else, a section at a
//   time, as an App's are, where it stands and Pause, Sharing, its
//   triggers and History among them.
//
// For its builders these are the sidebar's rows (workflow-section.tsx), and
// the bar keeps Publish; anyone else has Settings in the bar.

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
    paddingBlockStart: `calc(${space["7"]} + ${space["6"]})`,
    paddingInline: space["6"],
  },
  // In the bar's small words, its "Allow it" too, as #2503's bar draws them.
  state: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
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
 * Where a new workflow Build it made stands, for its builders: being set
 * up while Grasp's agent draws its first draft in the chat beside it,
 * until a draft passes; not set up once the agent's turn ended without
 * one: seen ending here, or answered after the Build it that made it, so
 * a turn over before the page came, or a reload, lands there too. Any
 * other workflow, one with a version or a draft that passed, is ready,
 * and stays so while the page is open.
 */
const useSetUp = (
  resource: WorkflowResource,
  latest: WorkflowDraft | undefined,
  chat: { busy: boolean; built: boolean }
): SetUp => {
  // The workflow whose agent was seen at work on this page.
  const [worked, setWorked] = useState<string>();
  // The workflow whose draft was seen passing on this page.
  const [passed, setPassed] = useState<string>();
  if (chat.busy && worked !== resource.id) {
    setWorked(resource.id);
  }
  if (testableOf(latest) !== null && passed !== resource.id) {
    setPassed(resource.id);
  }
  if (
    resource.role !== "builder" ||
    resource.currentVersion !== null ||
    passed === resource.id ||
    testableOf(latest) !== null
  ) {
    return "ready";
  }
  if (chat.busy) {
    return "setting-up";
  }
  return chat.built || worked === resource.id ? "failed" : "ready";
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

/** What each view is called, in the trail after the workflow's name. */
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

/**
 * Its bar: the trail to it, and past it to the view open; where it stands
 * only while it is paused or its triggers can't start it (General, in its
 * Settings, says it always); on its canvas, the button that shows its runs;
 * Settings for anyone who doesn't build it, whose sidebar has it; for its
 * builders, Publish, the one lime action.
 */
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
  pending,
  runs,
  onShared,
}: {
  resource: WorkflowResource;
  blocked: TriggerBlock | null;
  /** Whether the reader is an admin, who allows triggers. */
  admin: boolean;
  back: Crumb;
  /** The view open; none on its canvas. */
  view: WorkflowView | undefined;
  paused: boolean;
  builder: boolean;
  /** Its draft, for its builders, as read last. */
  draft: DraftRead | undefined;
  /** Whom it is shared with, for its builders, once read. */
  members: readonly SubjectMember[] | undefined;
  /** Whether Grasp works on it, or checks it. */
  running: boolean;
  /** Whether it is shared and has changes only its builders see. */
  pending: boolean;
  /** The button that shows its runs beside the canvas; none on a view. */
  runs: ReactNode;
  onShared: () => void;
}) => {
  const viewNames = useViewNames();
  const live = resource.currentVersion;
  const label = workflowLabel(resource);
  const crumbs: Crumb[] =
    view === undefined
      ? [back, { label }]
      : [
          back,
          {
            label,
            to: "/workflows/$workflow",
            params: { workflow: resource.id },
          },
          { label: viewNames[view] },
        ];
  // Where it stands, said in the bar only where it stops runs from starting.
  const stopped = paused || (live !== null && blocked !== null);
  return (
    <ItemBar
      actions={
        <>
          {runs}
          {builder || view === "settings" ? null : (
            <Button asChild size="sm" variant="ghost">
              <Link
                params={{ workflow: resource.id }}
                search={{ view: "settings" }}
                to="/workflows/$workflow"
              >
                {viewNames.settings}
              </Link>
            </Button>
          )}
          {builder ? (
            <ShareWithTeam
              // Sharing is a row of its sidebar (workflow-section.tsx).
              alone
              draft={draft}
              members={members ?? []}
              onShared={onShared}
              pending={pending}
              running={running}
              shared={{
                subject: { kind: "workflow", id: resource.id },
                name: label,
                owner: resource.owner,
                live,
              }}
            />
          ) : null}
        </>
      }
      back={back}
      // Short, and to be seen where it opens: beside the docked chat too.
      compactState
      crumbs={crumbs}
      name={label}
      state={
        stopped ? (
          <span {...stylex.props(styles.state)}>
            <WorkflowStatus
              admin={admin}
              blocked={blocked}
              builder={builder}
              live={live}
              paused={paused}
              who={members === undefined ? undefined : memberNames(members)}
            />
          </span>
        ) : undefined
      }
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
  trigger,
  run,
  workflow,
  runs,
  activity,
  names,
  catalog,
  busy,
  onTriggers,
}: {
  view: WorkflowView | undefined;
  draft: Loaded<WorkflowDraft> | undefined;
  /** Its draft as written last, on this page. */
  latest: WorkflowDraft | undefined;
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
              busy={busy}
              catalog={catalog}
              draft={latest ?? draft.data}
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
  live: number | null,
  ways: RunWays
): ((face: RunFace) => ReactNode) | undefined =>
  live === null
    ? undefined
    : (face) => (
        <StartIndependentRun
          face={face}
          live={live}
          workflow={workflow}
          {...ways}
        />
      );

const WorkflowResourceView = ({
  back,
  view: asked,
  section,
  handedOver,
  ...read
}: WorkflowPageRead & {
  back: Crumb;
  /** The view the address asks for, if any. */
  view: WorkflowView | undefined;
  section: WorkflowSettingsSection | undefined;
  /** The chat the person came from, building it in Chat. */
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
  // Grasp's chat about it, docked beside its canvas for its builders, draws it.
  const chat = useChatAbout(
    view === undefined ? built : undefined,
    label,
    resource.currentVersion === null
  );
  // Read as the page loaded, so its draft shows from its first render.
  const { draft: shared, reread } = useDraft(built, chat.worked, {
    seed: read.shared,
  });
  const latest = useWorkflowDraft(resource.id, draft, shared?.revision);
  const [shares, setShares] = useState(0);
  // Whom it is shared with, for one who builds it; none for anyone else.
  const members = useMembers(built, shares);
  const { paused, pauses, onChange } = usePaused(resource);
  // Its runs and what waits, as they go (live-runs.ts).
  const going = useLiveRuns(resource.id, read.runs, read.decisions);
  useEffect(() => {
    if (handedOver === undefined) {
      return;
    }
    setActiveChat(handedOver, slotOf({ kind: "workflow", id: resource.id }));
    // Carried on: the address no longer needs it.
    void navigate({
      to: ".",
      search: (held: Record<string, unknown>) => ({ ...held, chat: undefined }),
      replace: true,
    });
  }, [navigate, resource.id, handedOver]);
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
  const setUp = useSetUp(resource, latest, chat);
  if (setUp !== "ready") {
    return (
      <ItemShell bar={<SettingUpBar back={back} name={label} />}>
        {/* What the person calls it: its chat's title, which the plan
          named, as its own name is one for good, in core's letters. */}
        <SettingUp failed={setUp === "failed"} name={chat.title ?? label} />
      </ItemShell>
    );
  }
  const live = resource.currentVersion;
  const unpublished =
    builder && showsUnpublishedChanges(live, shared, members ?? []);
  const run = runOf(resource.id, live, {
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
          members={members}
          onShared={() => {
            reread();
            setShares((before) => before + 1);
          }}
          pending={unpublished}
          resource={resource}
          runs={
            view === undefined ? (
              <RunsToggle
                waiting={
                  going.decisions.state === "ready"
                    ? going.decisions.data.length
                    : 0
                }
              />
            ) : null
          }
          running={chat.busy}
          paused={paused}
          view={view}
        />
      }
    >
      {unpublished && shared !== undefined ? (
        <UnpublishedChanges
          subject={{ kind: "workflow", id: resource.id }}
          draft={shared}
          onChanged={reread}
          running={chat.busy}
        />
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
          busy={chat.busy}
          catalog={read.catalog}
          draft={draft}
          latest={latest}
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
  const back: Crumb = { label: t`Workflows`, to: "/workflows" };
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
  // Grasp's chat has no place here but its builders', about the workflow,
  // docked beside its canvas (chat/chat-subject.ts).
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
      return catalogOf(entries);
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
    // Its builders see the draft drawn; anyone else, what runs.
    const published: Loaded<WorkflowPublishedDiagram | null> | undefined =
      role !== undefined && role !== "builder" ? publishedRead : undefined;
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
      blocked:
        triggers?.state === "ready" ? workflowBlock(triggers.data) : null,
      people,
      catalog,
    };
  },
  component: WorkflowResourcePage,
});
