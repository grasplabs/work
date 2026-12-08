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
  SidePanelHeader,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { HistoryIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { announce } from "@grasp-os/ui/lib/utils";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { useAnswersPause } from "../answer-pause.tsx";
import { failureText } from "../error-words.ts";
import { formatNumber, formatSince } from "../format.ts";
import { PagePanel, usePagePanelShown } from "../frame/page-panel.tsx";
import { NotLoadedState } from "../frame/page-states.tsx";
import { DecisionCard } from "../inbox/decision-card.tsx";
import type { Loaded } from "../load-from-core.tsx";
import type { Names } from "./activity-words.ts";
import { RunReadFailed, useStartedBy } from "./run-detail.tsx";
import { useRunTitle } from "./run-page.tsx";
import { runStatusLabels, runToneOf } from "./run-status.ts";

// A workflow's runs beside its canvas, in the frame's page panel
// (frame/page-panel.tsx), as the concept has them: what waits on the
// reader in the one approval shape (inbox/decision-card.tsx), then its
// runs, newest first, each opening its own page (run-page.tsx). For its
// builders, All runs opens Runs and tests, where the draft is tested too.
// The page's bar holds the button that shows and hides it (`RunsToggle`),
// for anyone, as it is a sheet where the card is too narrow for it; the
// button says how many answers wait, as the panel may be closed. Whether it
// shows is the frame's to keep (frame/page-panel.tsx), so the button and
// the panel never disagree. An answer given in it is said to a screen
// reader, and its card goes as the page is read again, as the Inbox's item
// does, the cards under it holding their answers a moment
// (answer-pause.tsx); focus the answered card took with it goes on in the
// panel, as the Inbox's does (inbox-page.tsx): into the next card, its
// heading while its answers are held, else to the runs. The runs and what
// waits follow the runs that go on (live-runs.ts).

/** The bar's width (frame/item-shell.tsx) below which Runs is its icon alone, as Publish is (drafts/share-with-team.tsx). */
const narrowBar = "@container bar (width < 36rem)";

const styles = stylex.create({
  // Runs with its word where the bar has room; where it is narrow, its
  // icon alone, named in the kit's own tooltip, so the workflow's name
  // keeps its room on a phone. Either says how many wait in its name.
  wide: { display: { default: "contents", [narrowBar]: "none" } },
  narrow: {
    display: { default: "none", [narrowBar]: "inline-flex" },
    alignItems: "center",
    gap: space["1"],
  },
  // One element round the panel's content, to find where focus goes on
  // in, laid out as the content's own.
  content: { display: "contents" },
});

/** Whether focus fell to the page: its element went, or was turned off. */
const focusFell = (): boolean => {
  const active = document.activeElement;
  return (
    active === null ||
    active === document.body ||
    !active.isConnected ||
    active.matches(":disabled")
  );
};

/** What a person uses in a card or a run: a link, a button, a comment's box. */
const usable = "a[href], button:not(:disabled), textarea:not(:disabled)";

/**
 * Where focus goes on in the panel: in the next card that waits (`cards`)
 * the first thing to use, or its heading while its answers are held a
 * moment (answer-pause.tsx); with no card left, the first run, or, with
 * nothing there, the panel's heading, beside the canvas as in the sheet.
 */
const landIn = (
  cards: HTMLElement | null,
  content: HTMLElement | null
): void => {
  const card = cards?.firstElementChild;
  const next =
    card === null || card === undefined
      ? (content?.querySelector<HTMLElement>(usable) ??
        content
          ?.closest('[data-slot="side-panel"]')
          ?.querySelector<HTMLElement>('[data-slot="side-panel-header"] h2'))
      : (card.querySelector<HTMLElement>(usable) ??
        card.querySelector<HTMLElement>('[data-slot="card-title"]'));
  if (next === null || next === undefined) {
    return;
  }
  // A heading takes focus from here only, never a Tab stop.
  if (!next.hasAttribute("tabindex") && next.matches("h2, h3, h4")) {
    next.tabIndex = -1;
  }
  next.focus({ preventScroll: true });
};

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
  const label = t`Recent runs`;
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
 * The bar's button that shows and hides the runs beside the canvas, with
 * how many answers wait for the reader: the panel may be closed (a
 * phone's, or beside the docked chat).
 */
export const RunsToggle = ({ waiting }: { waiting: number }) => {
  const { t } = useLingui();
  const count = waiting;
  const { shown, show } = usePagePanelShown();
  // Its name, with how many wait where any do: what the kit's tooltip
  // shows of the icon alone, too.
  const named =
    waiting > 0
      ? t`${plural(count, { one: "Runs, # thing waiting for you", other: "Runs, # things waiting for you" })}`
      : t({ message: "Runs", context: "a workflow's runs" });
  const toggle = {
    "aria-label": named,
    "aria-expanded": shown,
    // Pressed while its panel shows, as a button whose popover is open.
    "data-open": shown ? "" : undefined,
    onClick: () => {
      show(!shown);
    },
    variant: "ghost",
  } as const;
  // The number shown, the words said.
  const number =
    waiting > 0 ? (
      <Badge aria-hidden size="sm">
        {formatNumber(waiting)}
      </Badge>
    ) : null;
  return (
    <>
      <span {...stylex.props(styles.wide)}>
        <Button {...toggle} size="sm">
          <Icon icon={HistoryIcon} />
          {t({ message: "Runs", context: "a workflow's runs" })}
          {number}
        </Button>
      </span>
      <span {...stylex.props(styles.narrow)}>
        {/* Named in the kit's own tooltip, from its name; the count beside it. */}
        <Button {...toggle} size="icon-sm">
          <Icon icon={HistoryIcon} />
        </Button>
        {number}
      </span>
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
  /** The answers its runs wait for that the reader may give, as read. */
  decisions: Loaded<readonly DecisionView[]>;
  names: Names;
  builder: boolean;
  /** Opens every run and the draft's tests: for its builders. */
  onAllRuns: () => void;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const content = useRef<HTMLDivElement>(null);
  const cards = useRef<HTMLDivElement>(null);
  const label = t({ message: "Runs", context: "a workflow's runs" });
  // The cards answered, gone at once: the outcome is said once, not read
  // again on the card while the page is read again.
  const [gone, setGone] = useState<readonly string[]>([]);
  const waiting =
    decisions.state === "ready"
      ? decisions.data.filter(({ id }) => !gone.includes(id))
      : [];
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
  // Once the page is read again, focus that fell to the page (it went with
  // the answered card, which keeps it on its heading until then) goes on
  // in the panel.
  const [landed, setLanded] = useState(0);
  useEffect(() => {
    if (landed > 0 && focusFell()) {
      landIn(cards.current, content.current);
    }
  }, [landed]);
  /** Reads the page again; a read that failed says so, with Try again. */
  const reread = async (): Promise<void> => {
    try {
      // `sync` waits for the read, so focus goes on in what it shows.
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
    void (async () => {
      await reread();
      // Focus goes on in the panel, read again or not.
      setLanded((count) => count + 1);
    })();
  };
  return (
    <PagePanel label={label}>
      <SidePanel aria-label={label}>
        {/* Its title only: beside the canvas Runs in the bar closes it, and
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
            {waiting.length > 0 ? (
              <SidePanelSection card={false} title={t`Waiting for you`}>
                <div ref={cards} {...stylex.props(styles.content)}>
                  {waiting.map((decision) => (
                    <DecisionCard
                      decision={decision}
                      held={pause.held}
                      keepsFocus
                      key={decision.id}
                      level={4}
                      onAnswered={(said) => {
                        answered(decision.id, said);
                      }}
                    />
                  ))}
                </div>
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
