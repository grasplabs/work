import type { DecisionView } from "@grasp-os/shared/decisions";
import { workflowRunsListed } from "@grasp-os/shared/workflow-resources";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  SidePanel,
  SidePanelContent,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { HistoryIcon, Icon } from "@grasp-os/ui/lib/icons";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { formatSince } from "../format.ts";
import { PagePanel, usePanelBeside } from "../frame/page-panel.tsx";
import { NotLoadedState } from "../frame/page-states.tsx";
import { DecisionCard } from "../inbox/decision-card.tsx";
import type { Loaded } from "../load-from-core.tsx";
import type { Names } from "./activity-words.ts";
import { useStartedBy } from "./run-detail.tsx";
import { useRunTitle } from "./run-page.tsx";
import { runStatusLabels, runToneOf } from "./run-status.ts";

// A workflow's runs beside its canvas, in the frame's page panel
// (frame/page-panel.tsx), as the concept has them: what waits on the
// reader in the one approval shape (inbox/decision-card.tsx), then its
// runs, newest first, each opening its own page (run-page.tsx). For its
// builders, All runs opens Runs and tests, where the draft is tested too.
// The page's bar holds the button that shows and hides it (`RunsToggle`),
// for anyone, as it is a sheet where the card is too narrow for it.

/** The bar's width (frame/item-shell.tsx) below which Runs is its icon alone, as Share is (frame/setting-up.tsx). */
const narrowBar = "@container bar (width < 36rem)";

const styles = stylex.create({
  // Its words, hidden from the eye where the bar is narrow, still its
  // name: the workflow's name keeps its room on a phone.
  barWords: {
    position: { default: null, [narrowBar]: "absolute" },
    width: { default: null, [narrowBar]: 1 },
    height: { default: null, [narrowBar]: 1 },
    overflow: { default: null, [narrowBar]: "hidden" },
    clipPath: { default: null, [narrowBar]: "inset(50%)" },
    whiteSpace: { default: null, [narrowBar]: "nowrap" },
  },
});

/** How many of its runs show before the rest are asked for. */
const firstRuns = 10;

/** A run as a row: when it started, who started it, and how it stands. */
const RunRow = ({
  workflow,
  run,
  names,
}: {
  workflow: string;
  run: WorkflowResourceRun;
  names: Names;
}) => {
  const { t, i18n } = useLingui();
  const title = useRunTitle()(run);
  const startedBy = useStartedBy(names);
  const who = startedBy(run.principal);
  const ended = run.endedAt === null ? "" : formatSince(run.endedAt);
  return (
    <Item asChild size="sm">
      <Link
        params={{ workflow, run: run.id }}
        to="/workflows/$workflow/runs/$run"
      >
        <ItemContent>
          <ItemTitle>{title}</ItemTitle>
          <ItemDescription>
            {run.endedAt === null
              ? t({
                  message: `By ${who}`,
                  context: "who started a workflow run",
                })
              : t({
                  message: `By ${who} · ended ${ended}`,
                  context: "who started a workflow run, and when it ended",
                })}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Badge dot variant={runToneOf(run.status)}>
            {i18n._(runStatusLabels[run.status])}
          </Badge>
        </ItemActions>
      </Link>
    </Item>
  );
};

/** Its runs, newest first; for a reader who sees only their own (`own`), said so when there are none. */
const Runs = ({
  workflow,
  runs,
  names,
  own,
}: {
  workflow: string;
  runs: Loaded<WorkflowResourceRun[]>;
  names: Names;
  own: boolean;
}) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const label = t({ message: "Runs", context: "a workflow's runs" });
  if (runs.state !== "ready") {
    return <NotLoadedState heading="h3" page={runs} />;
  }
  if (runs.data.length === 0) {
    return (
      <ItemGroup aria-label={label}>
        <Item size="sm">
          <ItemContent>
            <ItemDescription>
              {own
                ? t`You haven't run it yet. Only your own runs show here.`
                : t`No runs yet.`}
            </ItemDescription>
          </ItemContent>
        </Item>
      </ItemGroup>
    );
  }
  const newest = workflowRunsListed;
  const shown = all ? runs.data : runs.data.slice(0, firstRuns);
  const more = runs.data.length - shown.length;
  return (
    <>
      <ItemGroup aria-label={label} separated>
        {shown.map((run) => (
          <RunRow key={run.id} names={names} run={run} workflow={workflow} />
        ))}
      </ItemGroup>
      {more > 0 ? (
        <Button
          onClick={() => {
            setAll(true);
          }}
          size="sm"
          variant="ghost"
        >
          {t`${plural(more, { one: "Show # more run", other: "Show # more runs" })}`}
        </Button>
      ) : null}
      {/* Core lists the newest runs only. */}
      {all && runs.data.length >= newest ? (
        <Text color="muted" size="sm">
          {t`Only the newest ${newest} runs show here.`}
        </Text>
      ) : null}
    </>
  );
};

/**
 * Whether its runs show: as the person last chose on this page, else
 * beside the canvas where the card has room for them, and not over it
 * where they would be a sheet.
 */
export const useRunsOpen = () => {
  const beside = usePanelBeside();
  const [chosen, setChosen] = useState<boolean>();
  return { open: chosen ?? beside, onOpenChange: setChosen };
};

/** The bar's button that shows and hides the runs beside the canvas. */
export const RunsToggle = ({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const { t } = useLingui();
  return (
    <Button
      aria-expanded={open}
      // Pressed while its panel shows, as a button whose popover is open.
      data-open={open ? "" : undefined}
      onClick={() => {
        onOpenChange(!open);
      }}
      size="sm"
      variant="ghost"
    >
      <Icon icon={HistoryIcon} />
      <span {...stylex.props(styles.barWords)}>
        {t({ message: "Runs", context: "a workflow's runs" })}
      </span>
    </Button>
  );
};

/**
 * A workflow's runs beside its canvas, and the answers they wait for from
 * the reader; for its builders, a way to all of its runs and its tests.
 */
export const WorkflowRunsPanel = ({
  workflow,
  runs,
  decisions,
  names,
  builder,
  open,
  onOpenChange,
  onAllRuns,
}: {
  workflow: string;
  runs: Loaded<WorkflowResourceRun[]>;
  /** The answers its runs wait for that the reader may give. */
  decisions: readonly DecisionView[];
  names: Names;
  builder: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opens every run and the draft's tests: for its builders. */
  onAllRuns: () => void;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const label = t({ message: "Runs", context: "a workflow's runs" });
  return (
    <PagePanel label={label} onOpenChange={onOpenChange} open={open}>
      <SidePanel aria-label={label}>
        <SidePanelContent>
          {decisions.length > 0 ? (
            <SidePanelSection card={false} title={t`Waiting for you`}>
              {decisions.map((decision) => (
                <DecisionCard
                  decision={decision}
                  key={decision.id}
                  onAnswered={() => {
                    void router.invalidate();
                  }}
                />
              ))}
            </SidePanelSection>
          ) : null}
          <SidePanelSection
            action={
              builder ? (
                <Button onClick={onAllRuns} size="sm" variant="ghost">
                  {t({
                    message: "All runs",
                    context: "opens every run of a workflow and its tests",
                  })}
                </Button>
              ) : null
            }
            title={label}
          >
            <Runs
              names={names}
              own={!builder}
              runs={runs}
              workflow={workflow}
            />
          </SidePanelSection>
        </SidePanelContent>
      </SidePanel>
    </PagePanel>
  );
};
