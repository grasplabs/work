import type {
  Opportunity,
  OpportunityBaseline,
  VersionOutcome,
  WorkflowOutcome,
  WorkflowProposal,
} from "@grasp-os/shared/opportunities";
import { Button } from "@grasp-os/ui/components/button";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import { ErrorText } from "../error-text.tsx";
import {
  formatDateTime,
  formatDecimal,
  formatNumber,
  formatShare,
} from "../format.ts";
import { PartNotLoaded } from "../frame/part-not-loaded.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { RunAssessments } from "./opportunity-assessments.tsx";

const styles = stylex.create({
  body: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    paddingBlock: space["3"],
    paddingInline: space.sidePanelPadding,
  },
  action: { alignSelf: "flex-start" },
});

const figure = (value: number | null): string =>
  value === null ? "–" : formatDecimal(value);

const Estimate = ({
  hoursPerWeek,
  casesPerWeek,
  casesRange,
  linked = false,
}: OpportunityBaseline & {
  linked?: boolean;
}) => {
  const { t } = useLingui();
  if (hoursPerWeek === null && casesPerWeek === null && !linked) {
    return null;
  }
  const title = linked
    ? t`Interview estimate when linked`
    : t`What it takes now`;
  return (
    <SidePanelSection card={false} title={title}>
      <StatGroup
        aria-label={title}
        columns={2}
        items={[
          { label: t`Hours a week`, value: figure(hoursPerWeek) },
          {
            label: t`Cases a week`,
            value: figure(casesPerWeek),
            ...(casesRange === null || casesRange === undefined
              ? {}
              : {
                  change:
                    casesRange.between === "people"
                      ? t`${figure(casesRange.low)}–${figure(casesRange.high)}, going by the quietest to the busiest person`
                      : t`${figure(casesRange.low)}–${figure(casesRange.high)}, quiet to busy week`,
                }),
          },
        ]}
      />
    </SidePanelSection>
  );
};

/** Titles and release labels can repeat. The fixed name distinguishes workflows. */
const workflowName = (title: string | null, name: string) =>
  title === null ? name : `${title} · ${name}`;

/** Reported minutes over the timed runs alone: none, no difference, saved or lost. */
const useMinutes = () => {
  const { t } = useLingui();
  return ({ savedMinutes, timed }: VersionOutcome) => {
    if (savedMinutes === null || timed === 0) {
      return { value: "–", change: t`No timed runs yet` };
    }
    const minutes = Math.abs(savedMinutes);
    let value = t`No difference`;
    if (savedMinutes > 0) {
      value = plural(minutes, {
        one: "# minute saved",
        other: "# minutes saved",
      });
    } else if (savedMinutes < 0) {
      value = plural(minutes, {
        one: "# minute lost",
        other: "# minutes lost",
      });
    }
    return {
      value,
      change: plural(timed, {
        one: "across # timed run",
        other: "across # timed runs",
      }),
    };
  };
};

/** One tracked version's runs and what admins reported of them, apart from any other's. */
const VersionFigures = ({
  name,
  title,
  assessedTitle,
  figures,
}: {
  name: string;
  title: string;
  assessedTitle: string;
  figures: VersionOutcome;
}) => {
  const { t } = useLingui();
  const minutesOf = useMinutes();
  const { runs, completed, failed, reviewed } = figures;
  const useful = formatNumber(figures.useful);
  const assessed = formatNumber(figures.assessed);
  const finished = formatNumber(completed + failed);
  const version = figures.label ?? formatNumber(figures.version);
  const date = formatDateTime(figures.since);
  const stat = (label: string, value: number) => ({
    label,
    value: formatNumber(value),
    ...(runs === 0 ? {} : { change: formatShare(value / runs) }),
  });
  return (
    <SidePanelSection card={false} title={title}>
      <div {...stylex.props(styles.body)}>
        <Text size="sm">
          <Trans>
            {name} · Version {version} · Since {date}
          </Trans>
        </Text>
      </div>
      <StatGroup
        aria-label={title}
        columns={2}
        items={[
          { label: t`Runs started`, value: formatNumber(runs) },
          stat(t`Completed`, completed),
          stat(t`Failed`, failed),
          stat(t`Reviewed by a person`, reviewed),
        ]}
      />
      <StatGroup
        aria-label={assessedTitle}
        columns={2}
        items={[
          {
            label: t`Useful`,
            value: t`${useful} of ${assessed} assessed`,
          },
          {
            label: t`Assessed`,
            value: t`${assessed} of ${finished} finished`,
          },
          { label: t`Reported time`, ...minutesOf(figures) },
        ]}
      />
      <div {...stylex.props(styles.body)}>
        <Text size="sm" color="muted">
          <Trans>
            Percentages include all runs started since tracking began. A review
            counts once per run when someone approves or rejects a step.
          </Trans>
        </Text>
      </div>
    </SidePanelSection>
  );
};

/** Where to improve the workflow, and tracking the version published since apart. */
const Improve = ({
  outcome,
  current,
  proposal,
  changed,
}: {
  outcome: WorkflowOutcome;
  current: boolean;
  proposal: WorkflowProposal;
  changed: () => void;
}) => {
  const { t } = useLingui();
  const { busy, run, failure } = useCoreAction();
  const { trackable, improved } = outcome;
  const linked = outcome.linked.label ?? formatNumber(outcome.linked.version);
  const later = trackable?.label ?? "";
  const track = async (version: number) => {
    const tracked = await run(async (session) => {
      await session.opportunities.trackVersion({ ...proposal, version });
      return true;
    });
    if (tracked === true) {
      changed();
    }
  };
  return (
    <SidePanelSection card={false} title={t`Improve the workflow`}>
      <div {...stylex.props(styles.body)}>
        <Text size="sm">
          <Trans>
            Open the workflow to look at its runs, change its steps and publish
            a new version.
          </Trans>
        </Text>
        <Button asChild size="sm" style={styles.action} variant="outline">
          <Link
            params={{ workflow: outcome.workflowId }}
            to="/workflows/$workflow"
          >
            <Trans>Open the workflow</Trans>
          </Link>
        </Button>
        {trackable === null && improved === null ? (
          <Text size="sm" color="muted">
            <Trans>
              Once you publish an improved version, you can track its runs here
              apart from version {linked}.
            </Trans>
          </Text>
        ) : null}
        {trackable === null ? null : (
          <>
            <Text size="sm">
              <Trans>
                Version {later} is published. Track it to count its runs apart
                from version {linked}. You can do this once, and the figures so
                far stay as they are.
              </Trans>
            </Text>
            <Button
              size="sm"
              style={styles.action}
              type="button"
              disabled={busy || !current}
              onClick={() => {
                void track(trackable.version);
              }}
            >
              <Trans>Track version {later}</Trans>
            </Button>
          </>
        )}
        <ErrorText>{failure}</ErrorText>
      </div>
    </SidePanelSection>
  );
};

/**
 * The linked workflow's figures, and the changes made to them. `current`
 * is false while `outcome` is read again after `changes`, the count of
 * changes made here, which the run assessments read their page again by.
 */
const Measured = ({
  outcome,
  current,
  changes,
  proposal,
  changed,
}: {
  outcome: WorkflowOutcome;
  current: boolean;
  changes: number;
  proposal: WorkflowProposal;
  changed: () => void;
}) => {
  const { t } = useLingui();
  const name = workflowName(outcome.title, outcome.name);
  return (
    <>
      <Estimate linked {...outcome.baseline} />
      <VersionFigures
        name={name}
        title={t`Workflow runs`}
        assessedTitle={t`Assessments`}
        figures={outcome.linked}
      />
      {outcome.improved === null ? null : (
        <VersionFigures
          name={name}
          title={t`Runs after improving`}
          assessedTitle={t`Assessments after improving`}
          figures={outcome.improved}
        />
      )}
      <Improve
        outcome={outcome}
        current={current}
        proposal={proposal}
        changed={changed}
      />
      <RunAssessments
        outcome={outcome}
        current={current}
        changes={changes}
        proposal={proposal}
        changed={changed}
      />
    </>
  );
};

const LinkWorkflow = ({
  proposal,
  evidence,
  current,
  changed,
}: {
  proposal: WorkflowProposal;
  evidence: string;
  current: boolean;
  changed: () => void;
}) => {
  const { t } = useLingui();
  const [selected, setSelected] = useState<string | null>(null);
  const { busy, run, failure } = useCoreAction();
  const { loaded, again } = useHeldCoreRead(evidence, async (session) => {
    const workflows = await session.workflowResources.list();
    return workflows.flatMap(({ id, name, title, currentVersion, liveLabel }) =>
      currentVersion === null || liveLabel === null
        ? []
        : [
            {
              value: id,
              version: currentVersion,
              label: `${workflowName(title, name)} · ${liveLabel}`,
            },
          ]
    );
  });
  if (loaded === undefined) {
    return null;
  }
  if (loaded.state !== "ready") {
    return <PartNotLoaded page={loaded} onRetry={again} />;
  }
  const options = loaded.data;
  if (options.length === 0) {
    return (
      <Text size="sm">
        <Trans>Publish a workflow to track its runs here.</Trans>
      </Text>
    );
  }
  const chosen = options.find(({ value }) => value === selected);
  const link = async () => {
    if (chosen === undefined) {
      return;
    }
    const linked = await run(async (session) => {
      await session.opportunities.linkWorkflow({
        ...proposal,
        evidence,
        workflowId: chosen.value,
        version: chosen.version,
      });
      return true;
    });
    if (linked === true) {
      changed();
    }
  };
  return (
    <>
      <Text size="sm">
        <Trans>
          Link one published version to track future runs. You can’t change this
          link.
        </Trans>
      </Text>
      <Select
        items={options}
        disabled={busy || !current}
        value={selected}
        onValueChange={setSelected}
      >
        <SelectTrigger aria-label={t`Published workflow`} size="sm">
          <SelectValue placeholder={t`Choose a workflow`} />
        </SelectTrigger>
        <SelectContent />
      </Select>
      <Button
        size="sm"
        style={styles.action}
        variant="outline"
        type="button"
        disabled={busy || !current || chosen === undefined}
        onClick={() => {
          void link();
        }}
      >
        <Trans>Link workflow</Trans>
      </Button>
      <ErrorText>{failure}</ErrorText>
    </>
  );
};

/**
 * Read counts only for the open proposal, never for the whole list. Each
 * change made here (`changes`) reads the outcome again under a key of its
 * own, the one before held only for the same evidence and shut until the
 * read lands (`current`), as the run assessments read their page again: no
 * control opens on one read while the other is still under way.
 */
const WorkflowFigures = ({
  opportunity,
  proposal,
}: {
  opportunity: Opportunity;
  proposal: WorkflowProposal;
}) => {
  const { t } = useLingui();
  const [changes, setChanges] = useState(0);
  const changed = () => {
    setChanges((before) => before + 1);
  };
  const { loaded, current, again } = useHeldCoreRead(
    `${opportunity.evidence}\n${String(changes)}`,
    async (session) => await session.opportunities.workflowOutcome(proposal),
    opportunity.evidence
  );
  if (loaded?.state === "ready" && loaded.data !== null) {
    return (
      <Measured
        outcome={loaded.data}
        current={current}
        changes={changes}
        proposal={proposal}
        changed={changed}
      />
    );
  }
  return (
    <>
      <Estimate {...opportunity} />
      {loaded === undefined || opportunity.dismissed ? null : (
        <SidePanelSection title={t`Workflow runs`}>
          <div {...stylex.props(styles.body)}>
            {loaded.state === "ready" ? (
              <LinkWorkflow
                proposal={proposal}
                evidence={opportunity.evidence}
                current={current}
                changed={changed}
              />
            ) : (
              <PartNotLoaded page={loaded} onRetry={again} />
            )}
          </div>
        </SidePanelSection>
      )}
    </>
  );
};

export const OpportunityFigures = ({
  opportunity,
}: {
  opportunity: Opportunity;
}) =>
  opportunity.drawingSource === undefined ? (
    <Estimate {...opportunity} />
  ) : (
    <WorkflowFigures
      opportunity={opportunity}
      proposal={{
        routine: opportunity.routine,
        drawingSource: opportunity.drawingSource,
      }}
    />
  );
