import type { RunFilterStatus } from "@grasp-os/shared/run-filter";
import type {
  ListedRun,
  RunActivity,
  RunFilter,
  RunsPage,
} from "@grasp-os/shared/workflows";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  createFileRoute,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import { PageCrumbs } from "../frame/page-crumbs.tsx";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { runsSearchOf } from "../workflows/page-search.ts";
import type { RunsSearch } from "../workflows/page-search.ts";
import {
  listRuns,
  readActivity,
  readWorkflowNames,
} from "../workflows/reads.ts";
import { RunsActivity } from "../workflows/runs-activity.tsx";
import {
  FilterChips,
  RunsToolbar,
  statusWords,
} from "../workflows/runs-toolbar.tsx";
import type { FilterChip, WorkflowChoice } from "../workflows/runs-toolbar.tsx";
import { countsOf, isNarrowed, runsIn } from "../workflows/runs-view.ts";
import type { RunsView, StatusCounts } from "../workflows/runs-view.ts";
import { dayName } from "../workflows/runs-week.tsx";
import { RunsLog, starterOf } from "../workflows/runs.tsx";
import { TodayLanes } from "../workflows/today-lanes.tsx";
import type { LaneProcesses } from "../workflows/today-lanes.tsx";

// Workflows › Runs: the runs of every workflow the person has a role in,
// to operate them. At the top the week core counted, as the Workflows
// page draws it, with Refresh: pressing a day's column or a workflow under
// it filters the log. Then today's runs in time, where any ran. Then the
// log, waiting runs first, under its bar: its status (in the address, so
// a link can open the runs it means, and core reads them for it), its
// workflow and a search, then a chip for each filter set and Clear all.
// The day, the workflow and the search narrow the runs core listed on the
// page; the status's counts are those of the last read of every run, when
// it held them all.

const styles = stylex.create({
  log: { display: "grid", gap: space["4"] },
});

/**
 * What `promise` settles to, once it has; what it settled to before
 * while a newer one is on its way, so a refresh never empties the page.
 */
const useSettled = <T,>(promise: Promise<T>): T | undefined => {
  const [settled, setSettled] = useState<T>();
  useEffect(() => {
    let current = true;
    const settle = async (): Promise<void> => {
      const value = await promise;
      if (current) {
        setSettled(value);
      }
    };
    void settle();
    return () => {
      current = false;
    };
  }, [promise]);
  return settled;
};

/**
 * Reads the runs `filter` lets through. Not async: the loader hands on
 * `loadFromCore`'s own promise, which a read ahead keeps only while it
 * loaded (navigation.ts).
 */
// oxlint-disable-next-line typescript/promise-function-async -- see above
const readRuns = (
  core: CoreConnection,
  filter: RunFilter,
  left?: AbortSignal
): Promise<Loaded<RunsPage>> =>
  loadFromCore(core, async (session) => await listRuns(session, filter), left);

/** The run filter `search` sets: what the log reads. */
const filterOf = ({ status }: RunsSearch): RunFilter =>
  status === undefined ? {} : { status };

/** The key of the read of every run, whatever its status. */
const everyKey = JSON.stringify(filterOf({}));

/** Who and what the log names, by ID (`readWorkflowNames`). */
type WorkflowNames = Awaited<ReturnType<typeof readWorkflowNames>>;

const noNames: WorkflowNames = {
  people: new Map(),
  workflows: new Map(),
};

/** One read of the log: the filter it was read for, and what it answers. */
interface LogRead {
  key: string;
  read: Promise<Loaded<RunsPage>>;
}

/** The workflows the log can show: every one the page names, and any its runs name, by name. */
const choicesOf = (
  named: ReadonlyMap<string, string>,
  runs: readonly ListedRun[],
  activity: RunActivity | null | undefined,
  locale: string
): WorkflowChoice[] => {
  const known = new Map(named);
  for (const run of runs) {
    if (!known.has(run.workflowId)) {
      known.set(run.workflowId, run.name);
    }
  }
  for (const workflow of activity?.workflows ?? []) {
    if (!known.has(workflow.workflowId)) {
      known.set(workflow.workflowId, workflow.name);
    }
  }
  return [...known]
    .map(([id, label]) => ({ id, label }))
    .toSorted((one, other) => one.label.localeCompare(other.label, locale));
};

/** A chip for each filter set on the log, which takes it away, and Clear all. */
const ActiveFilters = ({
  status: chosen,
  view,
  choices,
  onStatus,
  onView,
  onClear,
}: {
  status: RunFilterStatus | undefined;
  view: RunsView;
  choices: readonly WorkflowChoice[];
  onStatus: (status?: RunFilterStatus) => void;
  onView: (view: RunsView) => void;
  onClear: () => void;
}) => {
  const { t, i18n } = useLingui();
  const status = chosen === undefined ? undefined : i18n._(statusWords[chosen]);
  const date = view.day === undefined ? undefined : dayName(view.day, i18n);
  const workflow =
    view.workflow === undefined
      ? undefined
      : (choices.find(({ id }) => id === view.workflow)?.label ??
        view.workflow);
  const query = view.query.trim();
  const chips: FilterChip[] = [
    status === undefined
      ? undefined
      : {
          key: "status",
          words: t`Status: ${status}`,
          remove: () => {
            onStatus();
          },
        },
    date === undefined
      ? undefined
      : {
          key: "day",
          words: t`Day: ${date}`,
          remove: () => {
            onView({ ...view, day: undefined });
          },
        },
    workflow === undefined
      ? undefined
      : {
          key: "workflow",
          words: t`Workflow: ${workflow}`,
          remove: () => {
            onView({ ...view, workflow: undefined });
          },
        },
    query === ""
      ? undefined
      : {
          key: "query",
          words: t`Search: ${query}`,
          remove: () => {
            onView({ ...view, query: "" });
          },
        },
  ].filter((chip) => chip !== undefined);
  return <FilterChips chips={chips} onClear={onClear} />;
};

/**
 * The log of runs under its bar. The page's loader starts its read beside
 * today's lanes, and again on every refresh ("Try again", Refresh, a
 * decision answered in the lanes), so the log never waits for them and
 * never stays stale. A status changed here reads the log alone, never the
 * lanes or the week. What was read stays while the next read comes;
 * before the first, its lines are loading. The day, the workflow and the
 * search narrow what was read, on the page.
 */
const RunsLogRead = ({
  log,
  named,
  activity,
  view,
  onView,
}: {
  log: LogRead;
  named: WorkflowNames;
  activity: RunActivity | null | undefined;
  view: RunsView;
  onView: (view: RunsView) => void;
}) => {
  const core = useCore();
  const { t, i18n } = useLingui();
  const { identity } = Route.useRouteContext();
  const { status } = Route.useSearch();
  const navigate = useNavigate({ from: "/workflows/runs" });
  const headingId = useId();
  const key = JSON.stringify(filterOf({ status }));
  // The loader's read is taken once, on the first read after that loader
  // run: a later change of filter, back to this one too, reads again, as
  // the runs may have moved on since.
  const taken = useRef<LogRead | null>(null);
  const [read, setRead] = useState<{ key: string; runs: Loaded<RunsPage> }>();
  // Every run, as last read whole: what the statuses count.
  const [every, setEvery] = useState<ListedRun[]>();
  useEffect(() => {
    const left = new AbortController();
    const filter = filterOf({ status });
    const fresh = taken.current !== log;
    taken.current = log;
    const load = async (): Promise<void> => {
      const shown = JSON.stringify(filter);
      const runs =
        fresh && shown === log.key
          ? await log.read
          : await readRuns(core, filter, left.signal);
      if (left.signal.aborted) {
        return;
      }
      setRead({ key: shown, runs });
      if (shown === everyKey && runs.state === "ready") {
        setEvery(runs.data.more ? undefined : runs.data.runs);
      }
    };
    void load();
    return () => {
      left.abort();
    };
  }, [core, log, status]);

  const names = { people: named.people, me: identity.userId };
  const workflowOf = (run: ListedRun): string =>
    named.workflows.get(run.workflowId) ?? run.name;
  const wordsOf = (run: ListedRun): string[] => [
    workflowOf(run),
    starterOf(names, run.startedBy.userId),
    named.people.get(run.startedBy.userId) ?? "",
    run.id,
  ];
  const narrowed = (runs: readonly ListedRun[]): ListedRun[] =>
    runsIn(runs, view, wordsOf, i18n.locale);
  const counts: StatusCounts | undefined =
    every === undefined ? undefined : countsOf(narrowed(every));

  const setStatus = (chosen?: RunFilterStatus): void => {
    void navigate({ search: { status: chosen } });
  };
  const clear = (): void => {
    onView({ query: "" });
    // Only where it changes the address: a navigation reads the page again.
    if (status !== undefined) {
      setStatus();
    }
  };
  const choices = choicesOf(
    named.workflows,
    read?.runs.state === "ready" ? read.runs.data.runs : [],
    activity,
    i18n.locale
  );
  // Read for another filter than the one now chosen: the filter stays, and
  // the log is loading rather than showing runs the filter doesn't say.
  const current = read !== undefined && read.key === key;
  const filtered = status !== undefined || isNarrowed(view);
  return (
    <section aria-labelledby={headingId} {...stylex.props(styles.log)}>
      <Heading id={headingId} level={2} size="xs">
        {t`All runs`}
      </Heading>
      <RunsToolbar
        counts={counts}
        onQuery={(query) => {
          onView({ ...view, query });
        }}
        onStatus={setStatus}
        onWorkflow={(workflow) => {
          onView({ ...view, workflow });
        }}
        query={view.query}
        status={status}
        workflow={view.workflow}
        workflows={choices}
      />
      <ActiveFilters
        choices={choices}
        onClear={clear}
        onStatus={setStatus}
        onView={onView}
        status={status}
        view={view}
      />
      {current ? null : <LoadingLines lines={4} />}
      {current && read.runs.state === "ready" ? (
        <RunsLog
          empty={
            filtered
              ? {
                  description: t`No runs match these filters.`,
                  action: (
                    <Button onClick={clear} size="sm" variant="outline">
                      {t`Clear filters`}
                    </Button>
                  ),
                }
              : undefined
          }
          more={read.runs.data.more}
          names={names}
          runs={narrowed(read.runs.data.runs)}
          workflows={named.workflows}
        />
      ) : null}
      {current && read.runs.state !== "ready" ? (
        <NotLoadedState page={read.runs} />
      ) : null}
    </section>
  );
};

const WorkflowRuns = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  const router = useRouter();
  const loaded = useSettled(page.activity);
  const activity = loaded?.state === "ready" ? loaded.data : undefined;
  const [view, setView] = useState<RunsView>({ query: "" });
  const title = t`Runs`;
  return (
    <CalmPage>
      <PageHeader
        breadcrumb={
          <PageCrumbs crumbs={[{ label: t`Workflows`, to: "/workflows" }]} />
        }
        title={title}
      />
      {activity === undefined || activity === null ? null : (
        <RunsActivity
          activity={activity}
          day={view.day}
          names={page.named.workflows}
          onDay={(day) => {
            setView({ ...view, day });
          }}
          onRefresh={async () => {
            await router.invalidate();
          }}
          onWorkflow={(workflow) => {
            setView({ ...view, workflow });
          }}
          workflow={view.workflow}
        />
      )}
      {page.today.state === "ready" ? (
        <TodayLanes
          names={page.named.workflows}
          processes={page.processes}
          today={page.today.data}
        />
      ) : (
        <NotLoadedState page={page.today} />
      )}
      <RunsLogRead
        activity={activity}
        log={page.log}
        named={page.named}
        onView={setView}
        view={view}
      />
    </CalmPage>
  );
};

/**
 * The runs before they are read: the heading and its breadcrumb, with the
 * page's parts waiting as lines under them.
 */
const RunsPending = () => {
  const { t } = useLingui();
  const title = t`Runs`;
  return (
    <CalmPage>
      <PageHeader
        breadcrumb={
          <PageCrumbs crumbs={[{ label: t`Workflows`, to: "/workflows" }]} />
        }
        title={title}
      />
      <LoadingLines lines={6} />
    </CalmPage>
  );
};

export const Route = createFileRoute("/_shell/workflows/runs")({
  validateSearch: runsSearchOf,
  pendingComponent: RunsPending,
  // Nothing of the address: a status changed on the page reads the log on
  // its own (RunsLogRead), never today's lanes again. A refresh runs the
  // loader, which reads the log for the address's status again too.
  loader: async ({ context: { core }, location }) => {
    // The log's read starts now, beside the others, and isn't waited for:
    // for the filter in the address as the page loads or refreshes.
    const filter = filterOf(runsSearchOf(location.search));
    const log: LogRead = {
      key: JSON.stringify(filter),
      read: readRuns(core, filter),
    };
    // The week likewise: started now, taken by the page once it settles.
    const activity = loadFromCore(core, readActivity);
    const [today, resources, named] = await Promise.all([
      loadFromCore(core, async (session) => await session.workflows.today()),
      // The process each workflow serves, for its lane's mark: none shown
      // where they can't be read.
      loadFromCore(
        core,
        async (session) => await session.workflowResources.list()
      ),
      // Who started each run and each workflow's name, for names only.
      loadFromCore(core, readWorkflowNames),
    ]);
    const processes: LaneProcesses = new Map(
      resources.state === "ready"
        ? resources.data.map((workflow) => [workflow.id, workflow.process])
        : []
    );
    return {
      today,
      processes,
      log,
      activity,
      named: named.state === "ready" ? named.data : noNames,
    };
  },
  component: WorkflowRuns,
});
