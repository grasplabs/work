import { runMinutesMax } from "@grasp-os/shared/opportunities";
import type {
  AssessableRun,
  WorkflowOutcome,
  WorkflowProposal,
} from "@grasp-os/shared/opportunities";
import { Button } from "@grasp-os/ui/components/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { NumberField } from "@grasp-os/ui/components/number-field";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import type { Session } from "../core.ts";
import { ErrorText } from "../error-text.tsx";
import { formatDateTime, formatNumber } from "../format.ts";
import { PartNotLoaded } from "../frame/part-not-loaded.tsx";
import { useCoreAction } from "../use-core-action.ts";

// What organization admins report of each finished run of a linked
// workflow (core's opportunity-workflows.ts): useful or not and, when they
// timed it, the hands-on minutes by hand and with the workflow. Each run
// opens on its own page, never here: the list holds status and dates only.

const styles = stylex.create({
  body: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    paddingBlock: space["3"],
    paddingInline: space.sidePanelPadding,
  },
  run: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
});

type Judgment = "useful" | "not-useful";

const judgmentOf = (
  assessment: AssessableRun["assessment"]
): Judgment | null => {
  if (assessment === null) {
    return null;
  }
  return assessment.useful ? "useful" : "not-useful";
};

/**
 * The form to assess `run`, or correct or withdraw what an admin reported.
 * Keyed by the revision it opened on: a read that brings another admin's
 * change opens it afresh, so a draft never goes out with a newer token.
 * The list makes the change (`change`) and is `busy` while it runs or
 * reads another page.
 */
const AssessForm = ({
  proposal,
  run,
  busy,
  change,
}: {
  proposal: WorkflowProposal;
  run: AssessableRun;
  busy: boolean;
  change: (send: (session: Session) => Promise<void>) => Promise<void>;
}) => {
  const { t } = useLingui();
  const { assessment } = run;
  const [judgment, setJudgment] = useState<Judgment | null>(
    judgmentOf(assessment)
  );
  const [manual, setManual] = useState(assessment?.minutes?.manual ?? null);
  const [actual, setActual] = useState(assessment?.minutes?.actual ?? null);
  const half = (manual === null) !== (actual === null);
  const save = async () => {
    if (judgment === null || half) {
      return;
    }
    await change(async (session) => {
      await session.opportunities.assessRun({
        ...proposal,
        runId: run.id,
        revision: assessment?.revision ?? null,
        useful: judgment === "useful",
        minutes: manual === null || actual === null ? null : { manual, actual },
      });
    });
  };
  const withdraw = async () => {
    if (assessment === null) {
      return;
    }
    await change(async (session) => {
      await session.opportunities.withdrawAssessment({
        ...proposal,
        runId: run.id,
        revision: assessment.revision,
      });
    });
  };
  const judgments = [
    { value: "useful", label: t`Useful` },
    { value: "not-useful", label: t`Not useful` },
  ];
  return (
    <>
      <Select
        items={judgments}
        disabled={busy}
        value={judgment}
        onValueChange={(next) => {
          setJudgment(next === "useful" || next === "not-useful" ? next : null);
        }}
      >
        <SelectTrigger aria-label={t`Was this run useful?`} size="sm">
          <SelectValue placeholder={t`Was this run useful?`} />
        </SelectTrigger>
        <SelectContent />
      </Select>
      <Field>
        <FieldLabel>
          <Trans>Minutes by hand</Trans>
        </FieldLabel>
        <NumberField
          disabled={busy}
          min={0}
          max={runMinutesMax}
          size="sm"
          value={manual}
          onValueChange={setManual}
        />
        <FieldDescription>
          <Trans>
            Hands-on minutes the same work takes people without the workflow.
          </Trans>
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel>
          <Trans>Minutes with the workflow</Trans>
        </FieldLabel>
        <NumberField
          disabled={busy}
          min={0}
          max={runMinutesMax}
          size="sm"
          value={actual}
          onValueChange={setActual}
        />
        <FieldDescription>
          <Trans>
            Hands-on minutes people spent on this run, including corrections,
            review and doing the work by hand when the run fell short.
          </Trans>
        </FieldDescription>
      </Field>
      <Text size="sm" color="muted">
        {half ? (
          <Trans>Give both minutes, or leave both empty.</Trans>
        ) : (
          <Trans>Leave both minutes empty if you didn’t time this run.</Trans>
        )}
      </Text>
      <div {...stylex.props(styles.actions)}>
        <Button
          size="sm"
          type="button"
          disabled={busy || judgment === null || half}
          onClick={() => {
            void save();
          }}
        >
          <Trans>Save assessment</Trans>
        </Button>
        {assessment === null ? null : (
          <Button
            size="sm"
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              void withdraw();
            }}
          >
            <Trans>Withdraw assessment</Trans>
          </Button>
        )}
      </div>
    </>
  );
};

/** What an admin reported of `run`, in a line. */
const Reported = ({ run }: { run: AssessableRun }) => {
  const { assessment } = run;
  if (assessment === null) {
    return (
      <Text size="sm" color="muted">
        <Trans>Not assessed</Trans>
      </Text>
    );
  }
  const { minutes } = assessment;
  if (minutes === null) {
    return (
      <Text size="sm">
        {assessment.useful ? (
          <Trans>Useful · not timed</Trans>
        ) : (
          <Trans>Not useful · not timed</Trans>
        )}
      </Text>
    );
  }
  const manual = formatNumber(minutes.manual);
  const actual = formatNumber(minutes.actual);
  return (
    <Text size="sm">
      {assessment.useful ? (
        <Trans>
          Useful · {manual} min by hand, {actual} min with the workflow
        </Trans>
      ) : (
        <Trans>
          Not useful · {manual} min by hand, {actual} min with the workflow
        </Trans>
      )}
    </Text>
  );
};

/**
 * Every finished run of the versions tracked, failures included, to
 * assess one by one, a page at a time. The page shown is read again after
 * each change, so every revision shown is the one stored. While a change
 * runs or another page is read, nothing can be changed and no other form
 * opens: a change's outcome closes or explains the form it came from,
 * never a draft opened meanwhile. Turning the page closes the form, so
 * coming back never shows a draft or refusal of a page since read again.
 */
export const RunAssessments = ({
  outcome,
  proposal,
  changed,
}: {
  outcome: WorkflowOutcome;
  proposal: WorkflowProposal;
  changed: () => void;
}) => {
  const { t } = useLingui();
  // The cursor of each page read so far, the one shown last: Older adds
  // one, Newer drops it.
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const after = cursors.at(-1) ?? null;
  const [open, setOpen] = useState<string | null>(null);
  // Counts the changes answered: each reads the page again under a key of
  // its own, so the page stays shut (`current` false) until that read lands
  // rather than unlocking on the read before the change.
  const [changes, setChanges] = useState(0);
  const scope = `${proposal.routine}\n${proposal.drawingSource}`;
  const { loaded, current, again } = useHeldCoreRead(
    `${scope}\n${after ?? ""}\n${String(changes)}`,
    async (session) =>
      await session.opportunities.assessableRuns({ ...proposal, after }),
    scope
  );
  const labels = new Map(
    [outcome.linked, outcome.improved].flatMap((each) =>
      each === null
        ? []
        : [[each.version, each.label ?? formatNumber(each.version)]]
    )
  );
  const [refusal, setRefusal] = useState<string>();
  const { busy, run: act } = useCoreAction();
  const locked = busy || !current;
  const turn = (to: (before: (string | null)[]) => (string | null)[]) => {
    setOpen(null);
    setRefusal(undefined);
    setCursors(to);
  };
  const answered = () => {
    setChanges((before) => before + 1);
    changed();
  };
  const change = async (send: (session: Session) => Promise<void>) => {
    const done = await act(
      async (session) => {
        await send(session);
        return true;
      },
      (reason) => {
        setRefusal(reason);
        answered();
      }
    );
    if (done === true) {
      setRefusal(undefined);
      setOpen(null);
      answered();
    }
  };
  return (
    <SidePanelSection card={false} title={t`Assess runs`}>
      <div {...stylex.props(styles.body)}>
        <Text size="sm" color="muted">
          <Trans>
            Only your organization’s admins see and change these assessments;
            Grasp staff don’t. Minutes are what admins report, not what Grasp
            measures. Only runs with both minutes count toward time saved or
            lost.
          </Trans>
        </Text>
        {loaded === undefined || loaded.state === "ready" ? null : (
          <PartNotLoaded page={loaded} onRetry={again} />
        )}
        {loaded?.state === "ready" ? (
          <>
            {loaded.data.runs.length === 0 ? (
              <Text size="sm">
                <Trans>No finished runs to assess yet.</Trans>
              </Text>
            ) : null}
            {loaded.data.runs.map((run) => {
              const version = labels.get(run.version) ?? "";
              const date = formatDateTime(run.startedAt);
              return (
                <div key={run.id} {...stylex.props(styles.run)}>
                  <Text size="sm">
                    {run.status === "completed" ? (
                      <Trans>
                        Completed · Version {version} · Started {date}
                      </Trans>
                    ) : (
                      <Trans>
                        Failed · Version {version} · Started {date}
                      </Trans>
                    )}
                  </Text>
                  <Reported run={run} />
                  <div {...stylex.props(styles.actions)}>
                    <TextLink asChild>
                      <Link
                        params={{ workflow: outcome.workflowId, run: run.id }}
                        to="/workflows/$workflow/runs/$run"
                      >
                        <Trans>Open run</Trans>
                      </Link>
                    </TextLink>
                    {open === run.id ? null : (
                      <Button
                        size="sm"
                        type="button"
                        variant="outline"
                        disabled={locked}
                        onClick={() => {
                          setRefusal(undefined);
                          setOpen(run.id);
                        }}
                      >
                        {run.assessment === null ? (
                          <Trans>Assess</Trans>
                        ) : (
                          <Trans>Correct</Trans>
                        )}
                      </Button>
                    )}
                  </div>
                  {open === run.id ? (
                    <AssessForm
                      key={run.assessment?.revision ?? ""}
                      proposal={proposal}
                      run={run}
                      busy={locked}
                      change={change}
                    />
                  ) : null}
                  {open === run.id ? <ErrorText>{refusal}</ErrorText> : null}
                </div>
              );
            })}
            {cursors.length === 1 && loaded.data.next === null ? null : (
              <div {...stylex.props(styles.actions)}>
                <Button
                  size="sm"
                  type="button"
                  variant="outline"
                  disabled={locked || cursors.length === 1}
                  onClick={() => {
                    turn((before) => before.slice(0, -1));
                  }}
                >
                  {t`Newer`}
                </Button>
                <Button
                  size="sm"
                  type="button"
                  variant="outline"
                  disabled={locked || loaded.data.next === null}
                  onClick={() => {
                    const { next } = loaded.data;
                    if (next !== null) {
                      turn((before) => [...before, next]);
                    }
                  }}
                >
                  {t`Older`}
                </Button>
              </div>
            )}
          </>
        ) : null}
      </div>
    </SidePanelSection>
  );
};
