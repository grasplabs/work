import { isAdmin } from "@grasp-os/shared/roles";
import type { RunFilterStatus } from "@grasp-os/shared/run-filter";
import { runActivityDefaultDays } from "@grasp-os/shared/workflows";
import type {
  ListedRun,
  RunActivity,
  RunFilter,
  RunsPage,
} from "@grasp-os/shared/workflows";
import { Combobox, ComboboxEmpty } from "@grasp-os/ui/components/combobox";
import { Heading } from "@grasp-os/ui/components/heading";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";

import type { CoreConnection } from "../core-connection.ts";
import { formatNumber } from "../format.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import { PageCrumbs } from "../frame/page-crumbs.tsx";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import { PillTabs } from "../frame/pill-tabs.tsx";
import type { PillTab } from "../frame/pill-tabs.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { isRunFilterStatus, runsSearchOf } from "../workflows/page-search.ts";
import type { RunsSearch } from "../workflows/page-search.ts";
import {
  listRuns,
  readActivity,
  readWorkflowNames,
} from "../workflows/reads.ts";
import { RunPanel } from "../workflows/run-panel.tsx";
import type { OpenedRun } from "../workflows/run-panel.tsx";
import { RunsList, RunsListLoading } from "../workflows/runs.tsx";
import { TodayLanes } from "../workflows/today-lanes.tsx";
import type { LaneProcesses } from "../workflows/today-lanes.tsx";

// Workflow runs: the runs of every workflow the person has a role in, its
// title alone in the bar's place (no crumbs: the sidebar names where it
// is). Under the title one quiet line of what core counted over the last
// days; then today's runs in time, where any ran; then every run, one calm
// row each (workflows/runs.tsx), a page at a time, under the pills the
// Workflows page filters with: their status, and a workflow to show the
// runs of, found by typing. Both are in the address, so a link can open
// the runs it means, and core reads them for both. A row opens its run over the list
// (workflows/run-panel.tsx), named in the address too.

const styles = stylex.create({
  log: { display: "grid", gap: space["3"] },
  // "All runs", and the workflow to show at its end.
  head: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
  },
  workflow: { width: "16rem", maxWidth: "100%" },
  pills: { marginBlockEnd: space["2"] },
});

/** The value of the status that filters nothing. */
const all = "all";

/**
 * What `promise` settles to, once it has; what it settled to before
 * while a newer one is on its way, so a refresh never empties the page.
 */
const useLastSettled = <T,>(promise: Promise<T>): T | undefined => {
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

/** The run filter `search` sets: what the list reads. */
const filterOf = ({ status, workflow }: RunsSearch): RunFilter => ({
  ...(status === undefined ? {} : { status }),
  ...(workflow === undefined ? {} : { workflow }),
});

/** Who and what the list names, by ID (`readWorkflowNames`). */
type WorkflowNames = Awaited<ReturnType<typeof readWorkflowNames>>;

const noNames: WorkflowNames = {
  people: new Map(),
  workflows: new Map(),
};

/** One read of the list: the filter it was read for, and what it answers. */
interface LogRead {
  key: string;
  read: Promise<Loaded<RunsPage>>;
}

/** The workflows the list can show the runs of: every one the page names, and any its runs name where those couldn't be read, by name. */
const choicesOf = (
  named: ReadonlyMap<string, string>,
  runs: readonly ListedRun[],
  locale: string
): { value: string; label: string }[] => {
  const known = new Map(named);
  for (const run of runs) {
    if (!known.has(run.workflowId)) {
      known.set(run.workflowId, run.name);
    }
  }
  return [...known]
    .map(([value, label]) => ({ value, label }))
    .toSorted((one, other) => one.label.localeCompare(other.label, locale));
};

/**
 * What core counted over the last days, in one line under the title: how
 * many runs started, and how many of them failed where any did.
 */
const RunsSummary = ({ activity }: { activity: RunActivity }) => {
  const { t } = useLingui();
  const days = runActivityDefaultDays;
  const { total } = activity.runs;
  const runs = formatNumber(total);
  const count = activity.days.reduce((sum, day) => sum + day.failed, 0);
  const failed = formatNumber(count);
  return count === 0
    ? t`${plural(total, {
        one: `${runs} run in the last ${days} days`,
        other: `${runs} runs in the last ${days} days`,
      })}`
    : t`${plural(total, {
        one: `${runs} run in the last ${days} days · ${failed} failed`,
        other: `${runs} runs in the last ${days} days · ${failed} failed`,
      })}`;
};

/**
 * Every run under its filters. The page's loader starts its read beside
 * today's lanes, and again on every refresh ("Try again", a decision
 * answered in the lanes), so the list never waits for them and never stays
 * stale. A status or a workflow chosen here reads the list alone; what was
 * read stays while the next read comes, and before the first its rows are
 * loading. Older runs come under it as asked for, until it is read again.
 */
const RunsLogRead = ({
  log,
  named,
}: {
  log: LogRead;
  named: WorkflowNames;
}) => {
  const core = useCore();
  const { t, i18n } = useLingui();
  const { identity } = Route.useRouteContext();
  const { status, workflow, run: openRun, of } = Route.useSearch();
  const navigate = useNavigate({ from: "/workflows/runs" });
  const headingId = useId();
  const key = JSON.stringify(filterOf({ status, workflow }));
  // The loader's read is taken once, on the first read after that loader
  // run: a later change of filter, back to this one too, reads again, as
  // the runs may have moved on since.
  const taken = useRef<LogRead | null>(null);
  const generation = useRef(0);
  const [read, setRead] = useState<{
    key: string;
    generation: number;
    runs: Loaded<RunsPage>;
  }>();
  useEffect(() => {
    generation.current += 1;
    const currentGeneration = generation.current;
    const left = new AbortController();
    const filter = filterOf({ status, workflow });
    const fresh = taken.current !== log;
    taken.current = log;
    const load = async (): Promise<void> => {
      const shown = JSON.stringify(filter);
      const runs =
        fresh && shown === log.key
          ? await log.read
          : await readRuns(core, filter, left.signal);
      if (!left.signal.aborted) {
        setRead({ key: shown, generation: currentGeneration, runs });
      }
    };
    void load();
    return () => {
      left.abort();
    };
  }, [core, log, status, workflow]);
  const more = useCoreAction();
  /** Reads the page after `from`, under the runs that end there. */
  const showOlder = async (from: string): Promise<void> => {
    const filter = filterOf({ status, workflow });
    const requestKey = JSON.stringify(filter);
    const requestGeneration = read?.generation;
    if (requestGeneration === undefined || read?.key !== requestKey) {
      return;
    }
    const page = await more.run(
      async (session) =>
        await listRuns(session, {
          ...filter,
          after: from,
        })
    );
    if (page === undefined) {
      return;
    }
    setRead((before) => {
      // Read again, or for another filter, meanwhile: these don't follow it.
      if (
        before?.runs.state !== "ready" ||
        before.key !== requestKey ||
        before.generation !== requestGeneration ||
        before.runs.data.next !== from
      ) {
        return before;
      }
      // A run that moved between the reads is listed once, where it was.
      const listed = new Set(before.runs.data.runs.map(({ id }) => id));
      return {
        ...before,
        runs: {
          state: "ready",
          data: {
            runs: [
              ...before.runs.data.runs,
              ...page.runs.filter(({ id }) => !listed.has(id)),
            ],
            next: page.next,
          },
        },
      };
    });
  };

  const shown = read?.runs.state === "ready" ? read.runs.data.runs : [];
  const after = read?.runs.state === "ready" ? read.runs.data.next : null;
  const choices = choicesOf(named.workflows, shown, i18n.locale);
  const statuses: PillTab<RunFilterStatus | typeof all>[] = [
    { value: all, label: t({ message: "All", context: "a filter of runs" }) },
    {
      value: "failed",
      label: t({ message: "Failed", context: "a filter of runs" }),
    },
    {
      value: "running",
      label: t({ message: "Running", context: "a filter of runs" }),
    },
    {
      value: "waiting",
      label: t({ message: "Waiting on someone", context: "a filter of runs" }),
    },
    {
      value: "done",
      label: t({ message: "Done", context: "a filter of runs" }),
    },
  ];
  const opened: OpenedRun | undefined =
    openRun === undefined || of === undefined
      ? undefined
      : { run: openRun, workflow: of };
  const at = shown.findIndex(
    ({ id, workflowId }) => id === opened?.run && workflowId === opened.workflow
  );
  /** The run at `place` in the list, as the address names it. */
  const placed = (place: number): OpenedRun | undefined => {
    const neighbour = at === -1 ? undefined : shown[place];
    return neighbour === undefined
      ? undefined
      : { run: neighbour.id, workflow: neighbour.workflowId };
  };
  const show = (next?: OpenedRun) => {
    void navigate({
      search: (before) => ({
        ...before,
        run: next?.run,
        of: next?.workflow,
      }),
      replace: true,
    });
  };
  // Read for another filter than the one now chosen: the filter stays, and
  // the list is loading rather than showing runs the filter doesn't say.
  const current = read !== undefined && read.key === key;
  const filtered = status !== undefined || workflow !== undefined;
  return (
    <section aria-labelledby={headingId} {...stylex.props(styles.log)}>
      <div {...stylex.props(styles.head)}>
        <Heading id={headingId} level={2} size="xs">
          {t`All runs`}
        </Heading>
        <Combobox
          aria-label={t`Workflow`}
          items={choices}
          onValueChange={(chosen) => {
            void navigate({
              search: (before) => ({
                ...before,
                workflow: chosen ?? undefined,
              }),
            });
          }}
          placeholder={t`All workflows`}
          size="sm"
          style={styles.workflow}
          value={workflow ?? null}
        >
          <ComboboxEmpty>{t`No workflow found.`}</ComboboxEmpty>
        </Combobox>
      </div>
      <PillTabs
        label={t`Status`}
        onChange={(chosen) => {
          void navigate({
            // The run open beside the list stays open.
            search: (before) => ({
              ...before,
              status: isRunFilterStatus(chosen) ? chosen : undefined,
            }),
          });
        }}
        style={styles.pills}
        tabs={statuses}
        value={status ?? all}
      >
        {current ? null : <RunsListLoading />}
        {current && read.runs.state === "ready" ? (
          <RunsList
            empty={
              filtered ? t`No runs match this filter.` : t`Nothing has run yet.`
            }
            older={
              after === null
                ? undefined
                : {
                    busy: more.busy,
                    failure: more.failure,
                    onShow: () => {
                      void showOlder(after);
                    },
                  }
            }
            names={{ people: named.people, me: identity.userId }}
            opened={opened}
            runs={shown}
            workflows={named.workflows}
          />
        ) : null}
        {current && read.runs.state !== "ready" ? (
          <NotLoadedState page={read.runs} />
        ) : null}
      </PillTabs>
      {opened === undefined ? null : (
        <RunPanel
          admin={isAdmin(identity.role)}
          names={{ people: named.people, me: identity.userId }}
          next={placed(at + 1)}
          onClose={() => {
            show();
          }}
          onOpen={show}
          opened={opened}
          previous={placed(at - 1)}
          workflows={named.workflows}
        />
      )}
    </section>
  );
};

/** The page's title, also shown on its tab. */
const useTitle = (): string => {
  const { t } = useLingui();
  return t({ message: "Workflow runs", context: "a page's title" });
};

const WorkflowRuns = () => {
  const page = Route.useLoaderData();
  const activity = useLastSettled(page.activity);
  const summary =
    activity?.state === "ready" && activity.data !== null ? (
      <RunsSummary activity={activity.data} />
    ) : undefined;
  const { t } = useLingui();
  const title = useTitle();
  return (
    <CalmPage>
      <PageHeader
        breadcrumb={
          <PageCrumbs crumbs={[{ label: t`Workflows`, to: "/workflows" }]} />
        }
        description={summary}
        title={title}
      />
      {page.today.state === "ready" ? (
        <TodayLanes
          names={page.named.workflows}
          processes={page.processes}
          today={page.today.data}
        />
      ) : (
        <NotLoadedState page={page.today} />
      )}
      <RunsLogRead log={page.log} named={page.named} />
    </CalmPage>
  );
};

/**
 * The runs before they are read: the heading and its breadcrumb, with the page's
 * parts waiting as lines under them.
 */
const RunsPending = () => {
  const { t } = useLingui();
  const title = useTitle();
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
  // Not read again while it stays: a run opened or closed beside the list,
  // or a filter chosen, which reads the list alone (RunsLogRead). As it is
  // entered, and on an `invalidate` (Try again, an answer given), the
  // router's own rules: it is read again.
  shouldReload: ({ cause }) => (cause === "stay" ? false : undefined),
  pendingComponent: RunsPending,
  // Nothing of the address: a filter changed on the page reads the list on
  // its own (RunsLogRead), never today's lanes again. A refresh runs the
  // loader, which reads the list for the address's status again too.
  loader: async ({ context: { core }, location }) => {
    // The list's read starts now, beside the others, and isn't waited for:
    // for the filter in the address as the page loads or refreshes.
    const filter = filterOf(runsSearchOf(location.search));
    const log: LogRead = {
      key: JSON.stringify(filter),
      read: readRuns(core, filter),
    };
    // The count over the last days likewise: started now, taken once it settles.
    const activity = loadFromCore(core, readActivity);
    const [today, resources, named] = await Promise.all([
      loadFromCore(core, async (session) => await session.workflows.today()),
      // The process each workflow serves, for its lane's mark: none shown
      // where they can't be read.
      loadFromCore(
        core,
        async (session) => await session.workflowResources.list()
      ),
      // Who each run ran for and each workflow's name, for names only.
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
