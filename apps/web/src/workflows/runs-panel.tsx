import type { DecisionPage } from "@grasp-os/shared/decisions";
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
  SidePanelHeader,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useRef, useState } from "react";

import { useAnswersPause } from "../chat/approvals/answer-pause.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { DecisionCard } from "../decisions/decision-card.tsx";
import { failureText } from "../errors/error-words.ts";
import { formatSince } from "../format.ts";
import { PagePanel } from "../frame/page-panel.tsx";
import { NotLoadedState } from "../frame/page-states.tsx";
import type { Names } from "./activity-words.ts";
import { useFocusLanding } from "./focus-landing.ts";
import { NoRuns } from "./resource-runs.tsx";
import { RunReadFailed, useRunPerson, useRunTitle } from "./run-detail.tsx";
import { runStatusLabels, runToneOf } from "./run-status.ts";
import { OlderRunsLink } from "./runs.tsx";
import { useWaitingPages } from "./waiting-pages.ts";

// A workflow's runs beside its canvas, in the frame's page panel
// (frame/page-panel.tsx), as the concept has them: what waits on the
// reader in the one approval shape (decisions/decision-card.tsx), then its
// runs, newest first, each opening its own page (run-page.tsx). For its
// builders, All runs opens Runs and tests, where the draft is tested too.
// The page's bar holds the menu that shows and hides it (`WorkflowMenu`),
// for anyone, as it is a sheet where the card is too narrow for it; the
// button says how many answers wait, as the panel may be closed. Whether it
// shows is the frame's to keep (frame/page-panel.tsx), so the button and
// the panel never disagree. An answer given in it is said to a screen
// reader, and its card goes at once as the page is read again, the cards
// under it holding their answers a moment (chat/approvals/answer-pause.tsx);
// focus the answered card took with it goes on in the panel as it goes, as the
// Inbox's does (focus-landing.ts): into the next card, its heading while
// its answers are held, else to the runs. The runs and what
// waits follow the runs that go on (live-runs.ts).

const styles = stylex.create({
  // One element round the panel's content, to find where focus goes on
  // in, laid out as the content's own.
  content: { display: "contents" },
  // The way to more of what waits, under its cards, no wider than its words.
  further: { display: "grid", rowGap: space["2"], justifyItems: "start" },
});

/** What a person uses in a card or a run: a link, a button, a comment's box. */
const usable = "a[href], button:not(:disabled), textarea:not(:disabled)";

/**
 * Where focus goes on in the panel: in the next card that waits (`cards`)
 * the first thing to use, or its heading while its answers are held a
 * moment (chat/approvals/answer-pause.tsx); with no card left, the first thing
 * to use, Try again or the first run, or, with nothing there, the panel's
 * heading, beside the canvas as in the sheet.
 */
const landingIn = (
  cards: HTMLElement | null,
  content: HTMLElement | null
): HTMLElement | undefined => {
  const card = cards?.firstElementChild;
  const next =
    card === null || card === undefined
      ? (content?.querySelector<HTMLElement>(usable) ??
        content
          ?.closest('[data-slot="side-panel"]')
          ?.querySelector<HTMLElement>('[data-slot="side-panel-header"] h2'))
      : (card.querySelector<HTMLElement>(usable) ??
        card.querySelector<HTMLElement>("[data-item-heading]"));
  if (next === null || next === undefined) {
    return undefined;
  }
  // A heading takes focus from here only, never a Tab stop.
  if (!next.hasAttribute("tabindex") && next.matches("h2, h3, h4")) {
    next.tabIndex = -1;
  }
  return next;
};

/** How many of its runs show before the rest are asked for. */
const firstRuns = 10;

/** A run as a row: what started it and when, whom it acts for, and how it stands. */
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
  const person = useRunPerson(names)(run);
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
              ? person
              : `${person} · ${t({
                  message: `Ended ${ended}`,
                  context: "when a workflow run ended",
                })}`}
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
  const label = t`Recent runs`;
  if (runs.state !== "ready") {
    return <NotLoadedState heading="h3" page={runs} />;
  }
  if (runs.data.length === 0) {
    return <NoRuns of={own ? "own" : "live"} />;
  }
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
      {all && runs.data.length >= workflowRunsListed ? (
        <OlderRunsLink workflow={workflow} />
      ) : null}
    </>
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
  onAllRuns,
  failure,
  onRetry,
}: {
  workflow: string;
  runs: Loaded<WorkflowResourceRun[]>;
  /** Why what shows may be behind: a follow or a read of its runs failed (live-runs.ts). */
  failure: string | undefined;
  /** Reads its runs again, and follows them anew. */
  onRetry: () => void;
  /** The answers its runs wait for that the reader may give, as read: the first page. */
  decisions: Loaded<DecisionPage>;
  names: Names;
  builder: boolean;
  /** Opens every run and the draft's tests: for its builders. */
  onAllRuns: () => void;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  // Keep the space gained by collapsing navigation available to the canvas.
  const [recentOpen, setRecentOpen] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const cards = useRef<HTMLDivElement>(null);
  const label = t({ message: "Runs", context: "a workflow's runs" });
  // The cards answered, gone at once: the outcome is said once, not read
  // again on the card while the page is read again.
  const [gone, setGone] = useState<readonly string[]>([]);
  const { items, further } = useWaitingPages(workflow, decisions);
  const waiting = items.filter(({ id }) => !gone.includes(id));
  // Why the page wasn't read again after an answer, for the read it left
  // standing: a read of the page since takes its place.
  const [unread, setUnread] = useState<{
    reason: string;
    of: typeof decisions;
  }>();
  const behind = unread?.of === decisions ? unread.reason : undefined;
  // The cards under one answered move up into its place: their answers
  // wait a moment, so a second press never answers one unread.
  const pause = useAnswersPause();
  // Focus that went with the answered card (its heading had it) goes on in
  // the panel as the card goes; and to Try again where the page couldn't
  // be read again after it, if it is still where it went on to.
  useFocusLanding(
    gone.length === 0 ? undefined : `${gone.length} ${behind ?? ""}`,
    () => landingIn(cards.current, content.current)
  );
  /** Reads the page again; a read that failed says so, with Try again. */
  const reread = async (): Promise<void> => {
    try {
      // `sync` waits for the read, so one that fails is caught here and
      // said; focus went on already, as the card went.
      await router.invalidate({ sync: true });
      setUnread(undefined);
    } catch (error) {
      // Not read again: the panel shows what it had, the answered card
      // gone, and says it may be behind.
      setUnread({ reason: failureText(error), of: decisions });
    }
  };
  const answered = (id: string, said: string): void => {
    setGone((before) => [...before, id]);
    pause.hold();
    announce(said);
    void reread();
  };
  return (
    <PagePanel
      byRequest={builder}
      label={label}
      onOpenChange={builder ? setRecentOpen : undefined}
      open={builder ? recentOpen : undefined}
    >
      <SidePanel aria-label={label}>
        {/* Its title only: on the canvas Recent runs in the menu closes it, and
          in its sheet the sheet's own close does, on the row the head keeps. */}
        <SidePanelHeader title={label} />
        <SidePanelContent>
          <div ref={content} {...stylex.props(styles.content)}>
            <RunReadFailed
              failure={behind}
              retry={() => {
                void reread();
              }}
            />
            {decisions.state === "ready" ? null : (
              <SidePanelSection card={false} title={t`Waiting for you`}>
                <NotLoadedState heading="h3" page={decisions} />
              </SidePanelSection>
            )}
            {decisions.state === "ready" &&
            (waiting.length > 0 || further !== null) ? (
              <SidePanelSection card={false} title={t`Waiting for you`}>
                <div ref={cards} {...stylex.props(styles.content)}>
                  {waiting.map((decision) => (
                    <DecisionCard
                      decision={decision}
                      held={pause.held}
                      key={decision.id}
                      level={4}
                      onAnswered={(said) => {
                        answered(decision.id, said);
                      }}
                    />
                  ))}
                </div>
                {further === null ? null : (
                  <div {...stylex.props(styles.further)}>{further}</div>
                )}
              </SidePanelSection>
            ) : null}
            <SidePanelSection
              action={
                builder ? (
                  <Button
                    // Runs and tests takes the page's place, and the panel,
                    // its sheet too, goes with the page.
                    onClick={onAllRuns}
                    size="sm"
                    variant="ghost"
                  >
                    {t({
                      message: "All runs",
                      context: "opens every run of a workflow and its tests",
                    })}
                  </Button>
                ) : null
              }
              title={t`Recent runs`}
            >
              <RunReadFailed failure={failure} retry={onRetry} />
              <Runs
                names={names}
                own={!builder}
                runs={runs}
                workflow={workflow}
              />
            </SidePanelSection>
          </div>
        </SidePanelContent>
      </SidePanel>
    </PagePanel>
  );
};
