import type {
  Opportunity,
  OpportunityBaseline,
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
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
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

const Measured = ({ outcome }: { outcome: WorkflowOutcome }) => {
  const { t } = useLingui();
  const { linkedAt, runs, completed, failed, reviewed } = outcome;
  const name = workflowName(outcome.title, outcome.name);
  const version = outcome.label ?? formatNumber(outcome.version);
  const date = formatDateTime(linkedAt);
  const stat = (label: string, value: number) => ({
    label,
    value: formatNumber(value),
    ...(runs === 0 ? {} : { change: formatShare(value / runs) }),
  });
  return (
    <>
      <Estimate linked {...outcome.baseline} />
      <SidePanelSection card={false} title={t`Workflow runs`}>
        <div {...stylex.props(styles.body)}>
          <Text size="sm">
            <Trans>
              {name} · Version {version} · Since {date}
            </Trans>
          </Text>
        </div>
        <StatGroup
          aria-label={t`Workflow runs`}
          columns={2}
          items={[
            { label: t`Runs started`, value: formatNumber(runs) },
            stat(t`Completed`, completed),
            stat(t`Failed`, failed),
            stat(t`Reviewed by a person`, reviewed),
          ]}
        />
        <div {...stylex.props(styles.body)}>
          <Text size="sm" color="muted">
            <Trans>
              Percentages include all runs started since linking. A review
              counts once per run when someone approves or rejects a step.
            </Trans>
          </Text>
        </div>
      </SidePanelSection>
    </>
  );
};

const LinkWorkflow = ({
  proposal,
  evidence,
  refresh,
}: {
  proposal: WorkflowProposal;
  evidence: string;
  refresh: () => void;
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
      refresh();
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
        disabled={busy}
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
        disabled={busy || chosen === undefined}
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

/** Read counts only for the open proposal, never for the whole list. */
const WorkflowFigures = ({
  opportunity,
  proposal,
}: {
  opportunity: Opportunity;
  proposal: WorkflowProposal;
}) => {
  const { t } = useLingui();
  const { loaded, again } = useHeldCoreRead(
    opportunity.evidence,
    async (session) => await session.opportunities.workflowOutcome(proposal)
  );
  if (loaded?.state === "ready" && loaded.data !== null) {
    return <Measured outcome={loaded.data} />;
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
                refresh={again}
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
