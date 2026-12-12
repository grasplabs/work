import { aiProviderIdSchema, aiProviders } from "@grasp-os/shared/ai-providers";
import { runsPageSize } from "@grasp-os/shared/workflows";
import type {
  ListedRun,
  RunAiProviderWait,
  RunStatus,
} from "@grasp-os/shared/workflows";
import { Button } from "@grasp-os/ui/components/button";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { Text } from "@grasp-os/ui/components/text";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { msg, ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { formatSince } from "../format.ts";
import { useMinute } from "../use-minute.ts";
import { personOf } from "./activity-words.ts";
import type { Names } from "./activity-words.ts";
import { runStatusLabels } from "./run-status.ts";
import { durationWords, ranWhen, tookMs } from "./runs-view.ts";
import { exactlyWhen } from "./when-words.ts";

// Runs as Workflows › Runs lists them: one calm row a run, at the sidebar's
// and the chats window's size (14px, regular), on the page's own ground with
// no box round it. A small mark says how it stands (red only where it
// failed, amber where it waits for someone, the words in the mark for a
// screen reader), then its workflow, who it ran for, how long it took and
// when it started, the figures set to the end in quiet ink. The row is its
// run's link: under the pointer it fills at once and lets go in a short
// fade, as a sidebar row does, and nothing in it moves. A run waiting for a
// decision the reader may answer has Decide beside its name, its own press.

/** A run's status, in words, in the page's language. */
const runStatusLabel = (status: RunStatus): string =>
  i18n._(runStatusLabels[status]);

/**
 * What a run waits for when its AI provider failed a model call, in words:
 * what the provider showed, by what was seen, and since when. It goes on
 * by itself once calls work.
 */
export const WaitingForAiProvider = ({ wait }: { wait: RunAiProviderWait }) => {
  const { t } = useLingui();
  const since = formatSince(wait.since);
  const provider = aiProviderIdSchema.safeParse(wait.provider);
  const label = provider.success
    ? aiProviders[provider.data].label
    : wait.provider;
  switch (wait.trouble) {
    case "refused": {
      return t`Waiting for ${ph({ label })}, which has been refusing its key since ${ph({ since })}. The run goes on by itself once ${ph({ label })} accepts it.`;
    }
    case "not_answering": {
      return t`Waiting for ${ph({ label })}, which hasn't responded since ${ph({ since })}. The run goes on by itself once ${ph({ label })} responds.`;
    }
    case "limiting": {
      return t`Waiting for ${ph({ label })}, which has been limiting requests since ${ph({ since })}. The run goes on by itself once ${ph({ label })} responds normally.`;
    }
    default: {
      return wait.trouble satisfies never;
    }
  }
};

/** Who a run ran for, as the list says it: "You", or them by name. */
export const starterOf = (names: Names, userId: string): string =>
  userId === names.me ? i18n._(msg`You`) : personOf(names, userId);

const look = stylex.create({
  // The rows' columns, shared by every row (subgrid), so the figures line up:
  // the mark, the name, who it ran for, how long it took, when it started. On
  // a phone, the mark, the name and when.
  list: {
    display: "grid",
    gridTemplateColumns: {
      default: "auto minmax(0, 1fr) minmax(0, 12rem) auto auto",
      [media.maxSm]: "auto minmax(0, 1fr) auto",
    },
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  row: {
    position: "relative",
    display: "grid",
    gridColumn: "1 / -1",
    gridTemplateColumns: "subgrid",
    alignItems: "center",
    columnGap: space["4"],
    minHeight: space["10"],
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderRadius: radius.md,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
    backgroundColor: {
      default: "transparent",
      ":hover": {
        default: "transparent",
        [media.hover]: `color-mix(in oklab, ${colors.foreground} 4%, transparent)`,
      },
    },
    // In at once, out in a short fade: the sidebar's rows' hover.
    transitionProperty: "background-color",
    transitionDuration: { default: duration.hover, ":hover": "0s" },
    transitionTimingFunction: duration.ease,
    // The keyboard's focus on the run's link rings the whole row.
    outlineStyle: { default: "none", ":has(> * > a:focus-visible)": "solid" },
    outlineWidth: size.ringWidth,
    outlineColor: colors.ring,
    outlineOffset: 0,
  },
  // The run's name, and Decide beside it where the reader may answer.
  name: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  // The run's link: its name, its press stretched over the whole row.
  link: {
    minWidth: 0,
    overflow: "hidden",
    color: colors.foreground,
    textDecoration: "none",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    outline: "none",
    "::after": {
      content: "''",
      position: "absolute",
      inset: 0,
      borderRadius: "inherit",
    },
  },
  // What the run waits for, under its name, where its AI provider holds it.
  waits: { gridColumn: "2 / -1" },
  // Over the row's press, so it stays a press of its own.
  above: { position: "relative", zIndex: 1, flexShrink: 0 },
  cell: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  figure: {
    textAlign: "end",
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  wide: { display: { default: null, [media.maxSm]: "none" } },
  // The status mark: a small dot, filled where the run has ended, a ring
  // while it goes on or was stopped.
  mark: {
    display: "block",
    boxSizing: "border-box",
    width: size.severityDot,
    height: size.severityDot,
    borderRadius: "50%",
    borderStyle: "solid",
    borderWidth: size.hairline,
    forcedColorAdjust: "none",
  },
  done: {
    backgroundColor: {
      default: colors.subtleForeground,
      [media.forcedColors]: "GrayText",
    },
    borderColor: {
      default: colors.subtleForeground,
      [media.forcedColors]: "GrayText",
    },
  },
  failed: {
    backgroundColor: {
      default: colors.destructive,
      [media.forcedColors]: "CanvasText",
    },
    borderColor: {
      default: colors.destructive,
      [media.forcedColors]: "CanvasText",
    },
  },
  waiting: {
    backgroundColor: {
      default: colors.warning,
      [media.forcedColors]: "CanvasText",
    },
    borderColor: {
      default: colors.warning,
      [media.forcedColors]: "CanvasText",
    },
  },
  going: {
    backgroundColor: "transparent",
    borderColor: {
      default: colors.mutedForeground,
      [media.forcedColors]: "CanvasText",
    },
  },
  stopped: {
    backgroundColor: "transparent",
    borderColor: {
      default: colors.subtleForeground,
      [media.forcedColors]: "GrayText",
    },
  },
  // A row waiting for its run: as tall as a row, its lines its words' height.
  waitingRow: {
    display: "grid",
    gridColumn: "1 / -1",
    gridTemplateColumns: "subgrid",
    alignItems: "center",
    columnGap: space["4"],
    minHeight: space["10"],
    paddingBlock: space["2"],
    paddingInline: space["3"],
  },
  waitingName: { width: "40%" },
  waitingWhen: { width: space["12"], justifySelf: "end" },
  more: { paddingInline: space["3"], paddingBlockStart: space["3"] },
});

/** Each status's mark. */
const marks: Readonly<
  Record<RunStatus, "going" | "waiting" | "done" | "failed" | "stopped">
> = {
  queued: "going",
  running: "going",
  paused: "going",
  waiting: "waiting",
  completed: "done",
  failed: "failed",
  cancelled: "stopped",
};

/** One run's row: its mark, its name, who it ran for, how long it took and when it started. */
const RunRow = ({
  run,
  names,
  workflows,
  now,
}: {
  run: ListedRun;
  names: Names;
  workflows: ReadonlyMap<string, string>;
  now: Date;
}) => {
  const { t } = useLingui();
  const took = tookMs(run);
  const status = runStatusLabel(run.status);
  return (
    <li {...stylex.props(look.row)}>
      <span
        aria-hidden="true"
        {...stylex.props(look.mark, look[marks[run.status]])}
      />
      <span {...stylex.props(look.name)}>
        <Link
          data-row-target=""
          params={{ workflow: run.workflowId, run: run.id }}
          to="/workflows/$workflow/runs/$run"
          {...stylex.props(look.link)}
        >
          {workflows.get(run.workflowId) ?? run.name}
          <span {...stylex.props(visuallyHidden)}>{`, ${status}`}</span>
        </Link>
        {run.decision === undefined ? null : (
          <Button asChild size="xs" style={look.above} variant="outline">
            <Link params={{ decision: run.decision }} to="/decisions/$decision">
              {t`Decide`}
            </Link>
          </Button>
        )}
      </span>
      <span {...stylex.props(look.cell, look.wide)}>
        {starterOf(names, run.startedBy.userId)}
      </span>
      <span {...stylex.props(look.figure, look.wide)}>
        {took === undefined ? "" : durationWords(took, i18n.locale)}
      </span>
      <time
        dateTime={run.createdAt}
        title={exactlyWhen(run.createdAt, i18n.locale)}
        {...stylex.props(look.figure)}
      >
        {ranWhen(run.createdAt, now, i18n.locale)}
      </time>
      {run.status === "queued" && run.aiProvider !== undefined ? (
        <span {...stylex.props(look.waits)}>
          <Text as="span" color="muted" size="xs">
            <WaitingForAiProvider wait={run.aiProvider} />
          </Text>
        </span>
      ) : null}
    </li>
  );
};

/** The list while its runs are read: rows as tall as a run's, so nothing moves when they come. */
export const RunsListLoading = () => {
  const { t } = useLingui();
  return (
    <output
      aria-busy="true"
      aria-label={t`Loading…`}
      {...stylex.props(look.list)}
    >
      {Array.from({ length: 6 }, (_, row) => (
        <span key={row} {...stylex.props(look.waitingRow)}>
          <span aria-hidden="true" {...stylex.props(look.mark, look.stopped)} />
          <Skeleton animation={false} style={look.waitingName} />
          <span {...stylex.props(look.wide)} />
          <span {...stylex.props(look.wide)} />
          <Skeleton animation={false} style={look.waitingWhen} />
        </span>
      ))}
    </output>
  );
};

/**
 * The runs, in the order core lists them (waiting runs first, then the
 * newest), every one core sent; `more` says core had more than it sends,
 * and the list says it shows its newest. `empty` is what to say when there
 * are none.
 */
export const RunsList = ({
  runs,
  more,
  names,
  workflows,
  empty,
}: {
  runs: readonly ListedRun[];
  more: boolean;
  names: Names;
  workflows: ReadonlyMap<string, string>;
  empty: string;
}) => {
  const { t } = useLingui();
  const now = useMinute();
  if (runs.length === 0) {
    return (
      <Text color="muted" size="sm">
        {empty}
      </Text>
    );
  }
  return (
    <div>
      <ul aria-label={t`Runs`} {...stylex.props(look.list)}>
        {runs.map((run) => (
          <RunRow
            key={run.id}
            names={names}
            now={now}
            run={run}
            workflows={workflows}
          />
        ))}
      </ul>
      {more ? (
        <div {...stylex.props(look.more)}>
          <Text color="muted" size="sm">
            {t`Showing the first ${runsPageSize} runs of more.`}
          </Text>
        </div>
      ) : null}
    </div>
  );
};
