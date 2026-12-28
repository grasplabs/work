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
import type { Session } from "../core/core.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { formatDateTime, formatNumber } from "../format.ts";
import { PartNotLoaded } from "../frame/part-not-loaded.tsx";

// What organization admins report of each finished run of a linked
// workflow (core's opportunities/workflows.ts): useful or not and, when they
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
  action: { alignSelf: "flex-start" },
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
 * anything it shows is read again; `cancel` closes the form unsaved.
 */
const AssessForm = ({
  proposal,
  run,
  busy,
  change,
  cancel,
}: {
  proposal: WorkflowProposal;
  run: AssessableRun;
  busy: boolean;
  change: (
    run: AssessableRun,
    send: (session: Session) => Promise<void>
  ) => Promise<void>;
  cancel: () => void;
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
    await change(run, async (session) => {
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
    await change(run, async (session) => {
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
        <Button
          size="sm"
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={cancel}
        >
          <Trans>Cancel</Trans>
        </Button>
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
 * Where to improve the workflow, and tracking the version published since
 * apart (`track`). Shut while anything is `locked`, and while a run's
 * form is open (`editing`): the read after tracking may move that run to
 * another page, and its draft with it.
 */
const Improve = ({
  outcome,
  locked,
  editing,
  failure,
  track,
}: {
  outcome: WorkflowOutcome;
  locked: boolean;
  editing: boolean;
  failure: string | undefined;
  track: (version: number) => Promise<void>;
}) => {
  const { t } = useLingui();
  const { trackable, improved } = outcome;
  const linked = outcome.linked.label ?? formatNumber(outcome.linked.version);
  const later = trackable?.label ?? "";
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
              disabled={locked || editing}
              onClick={() => {
                void track(trackable.version);
              }}
            >
              <Trans>Track version {later}</Trans>
            </Button>
            {editing ? (
              <Text size="sm" color="muted">
                <Trans>
                  Save or cancel the run assessment you’re editing to track
                  version {later}.
                </Trans>
              </Text>
            ) : null}
          </>
        )}
        <ErrorText>{failure}</ErrorText>
      </div>
    </SidePanelSection>
  );
};

/**
 * What can be changed of the linked workflow's outcome: tracking an
 * improved version, and assessing every finished run of the versions
 * tracked, failures included, one by one, a page at a time. Every change
 * goes through one action and counts in `changes` (kept by the figures
 * beside it, which read `outcome` again too), after which the page shown
 * is read again, so every revision shown is the one stored. While any
 * change runs, or the page or `outcome` is read again (`current` false),
 * nothing can be changed and no form opens: a change's outcome closes or
 * explains the form it came from, never a draft opened meanwhile, and no
 * draft is begun that a failed read of `outcome` would take away. Nothing
 * is tracked while a form is open, as the read after it could move the
 * run off the page. Turning the page closes the form, so coming back never
 * shows a draft or failure of a page since read again. Why a change
 * failed stays shown once, by its run, or above the page once the read
 * after it moved the run to another.
 */
export const OutcomeChanges = ({
  outcome,
  current: outcomeCurrent,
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
  // The cursor of each page read so far, the one shown last: Older adds
  // one, Newer drops it.
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const after = cursors.at(-1) ?? null;
  const [open, setOpen] = useState<string | null>(null);
  // Each change reads the page again under a key of its own, so the page
  // stays shut (`current` false) until that read lands rather than
  // unlocking on the read before the change.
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
  const [failed, setFailed] = useState<{
    run: AssessableRun;
    reason: string;
  }>();
  const { busy, failure, run: act } = useCoreAction();
  const page = loaded?.state === "ready" ? loaded.data : undefined;
  const onPage = (id: string | null) =>
    page?.runs.some((run) => run.id === id) ?? false;
  const locked = busy || !current || !outcomeCurrent || page === undefined;
  // Said above the page once the read after a failed change moved its run
  // off it: which run, and why, which may be that it went through unseen.
  const started =
    failed === undefined ? "" : formatDateTime(failed.run.startedAt);
  const reason = failed?.reason ?? "";
  const failedElsewhere = t`Run started ${started}: ${reason}`;
  const turn = (to: (before: (string | null)[]) => (string | null)[]) => {
    setOpen(null);
    setFailed(undefined);
    setCursors(to);
  };
  const track = async (version: number) => {
    await act(async (session) => {
      await session.opportunities.trackVersion({ ...proposal, version });
    });
    // The change may have landed even if its answer was lost.
    changed();
  };
  const change = async (
    run: AssessableRun,
    send: (session: Session) => Promise<void>
  ) => {
    const done = await act(
      async (session) => {
        await send(session);
        return true;
      },
      (why) => {
        setFailed({ run, reason: why });
        changed();
      }
    );
    if (done === true) {
      setFailed(undefined);
      setOpen(null);
      changed();
    }
  };
  return (
    <>
      <Improve
        outcome={outcome}
        locked={locked}
        editing={onPage(open)}
        failure={failure}
        track={track}
      />
      <SidePanelSection card={false} title={t`Assess runs`}>
        <div {...stylex.props(styles.body)}>
          <Text size="sm" color="muted">
            <Trans>
              Only your company’s admins see and change these assessments; Grasp
              staff don’t. Minutes are what admins report, not what Grasp
              measures. Only runs with both minutes count toward time saved or
              lost.
            </Trans>
          </Text>
          {loaded === undefined ? null : (
            <PartNotLoaded page={loaded} onRetry={again} />
          )}
          {page === undefined ? null : (
            <>
              {failed === undefined || onPage(failed.run.id) ? null : (
                <ErrorText>{failedElsewhere}</ErrorText>
              )}
              {page.runs.length === 0 ? (
                <Text size="sm">
                  <Trans>No finished runs to assess yet.</Trans>
                </Text>
              ) : null}
              {page.runs.map((run) => {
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
                            setFailed(undefined);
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
                        cancel={() => {
                          setOpen(null);
                        }}
                      />
                    ) : null}
                    {failed?.run.id === run.id ? (
                      <ErrorText>{failed.reason}</ErrorText>
                    ) : null}
                  </div>
                );
              })}
              {cursors.length === 1 && page.next === null ? null : (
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
                    disabled={locked || page.next === null}
                    onClick={() => {
                      const { next } = page;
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
          )}
        </div>
      </SidePanelSection>
    </>
  );
};
