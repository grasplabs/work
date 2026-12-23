import { aiProviderIdSchema, aiProviders } from "@grasp-os/shared/ai-providers";
import type {
  ListedRun,
  RunAiProviderWait,
  RunStatus,
} from "@grasp-os/shared/workflows";
import { Button } from "@grasp-os/ui/components/button";
import { Skeleton } from "@grasp-os/ui/components/skeleton";
import { Text } from "@grasp-os/ui/components/text";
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
import { useEffect, useId, useRef } from "react";

import { ErrorText } from "../error-text.tsx";
import { formatSince } from "../format.ts";
import { useSkeletonReveal } from "../frame/delayed-skeleton.ts";
import { useMinute } from "../use-minute.ts";
import { personOf } from "./activity-words.ts";
import type { Names } from "./activity-words.ts";
import type { OpenedRun } from "./run-panel.tsx";
import { runSourceLabels, runStatusLabels } from "./run-status.ts";
import { durationWords, ranWhen, tookMs } from "./runs-view.ts";
import { exactlyWhen } from "./when-words.ts";

// Runs as Workflows › Runs lists them: one calm row a run, at the sidebar's
// and the chats window's size (14px, regular), on the page's own ground with
// no box round it. A small mark says how it stands (red only where it
// failed, amber where it waits for someone), then its workflow, how it
// stands and what started it in words, who it ran for, how long it took and
// when it started, the figures set to the end in quiet ink. The row is its
// run's link, which opens the run over the list (run-panel.tsx): under
// the pointer it fills at once and lets go in a short fade, as a sidebar
// row does, and nothing in it moves; the open run's row stays filled. The
// arrow keys go from row to row.
// A run waiting for a decision the reader may answer has Decide beside its
// name, its own press. Narrower than 36rem (beside the chat, on a phone),
// a row is its mark, its name and when, how it stands under its name.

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

/** Under this width of the list, a row is its mark, its name and when, how it stands under them. */
const narrow = "@container (width < 36rem)";

const look = stylex.create({
  // The list's width, which its columns follow.
  box: { containerType: "inline-size" },
  // The rows' columns, shared by every row (subgrid), so the figures line up:
  // the mark, the name, how it stands and what started it, who it ran for,
  // how long it took, when it started. On a phone, the mark, the name and
  // when.
  list: {
    display: "grid",
    gridTemplateColumns: {
      default:
        "auto minmax(0, 1fr) minmax(0, 17rem) minmax(0, 10rem) auto auto",
      [narrow]: "auto minmax(0, 1fr) auto",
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
  // The run open beside the list.
  opened: {
    backgroundColor: `color-mix(in oklab, ${colors.foreground} 6%, transparent)`,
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
  // How it stands and what started it: a column of its own, or a line under
  // the name.
  stands: {
    gridRow: { default: null, [narrow]: 2 },
    gridColumn: { default: null, [narrow]: "2 / -1" },
    fontSize: { default: null, [narrow]: font.textXs },
  },
  wide: { display: { default: null, [narrow]: "none" } },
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
  waitingMark: { width: size.severityDot, height: size.severityDot },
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

/** One run's row: its mark, its name, how it stands, who it ran for, how long it took and when it started. */
const RunRow = ({
  run,
  names,
  workflows,
  now,
  open,
}: {
  run: ListedRun;
  names: Names;
  workflows: ReadonlyMap<string, string>;
  now: Date;
  /** Whether it is the run open beside the list. */
  open: boolean;
}) => {
  const { t } = useLingui();
  const took = tookMs(run);
  const stands = useId();
  return (
    <li {...stylex.props(look.row, open && look.opened)}>
      <span
        aria-hidden="true"
        {...stylex.props(look.mark, look[marks[run.status]])}
      />
      <span {...stylex.props(look.name)}>
        <Link
          aria-current={open ? "true" : undefined}
          aria-describedby={stands}
          data-row-target=""
          from="/workflows/runs"
          replace
          search={(before) => ({ ...before, run: run.id, of: run.workflowId })}
          to="/workflows/runs"
          {...stylex.props(look.link)}
        >
          {workflows.get(run.workflowId) ?? run.name}
        </Link>
        {run.decision === undefined ? null : (
          <Button asChild size="xs" style={look.above} variant="outline">
            <Link params={{ decision: run.decision }} to="/decisions/$decision">
              {t`Decide`}
            </Link>
          </Button>
        )}
      </span>
      <span id={stands} {...stylex.props(look.cell, look.stands)}>
        {`${runStatusLabel(run.status)} · ${i18n._(runSourceLabels[run.source])}`}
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
    <div {...stylex.props(look.box)}>
      <output
        aria-busy="true"
        aria-label={t`Loading…`}
        {...stylex.props(look.list, useSkeletonReveal())}
      >
        {Array.from({ length: 6 }, (_, row) => (
          <span key={row} {...stylex.props(look.waitingRow)}>
            <Skeleton style={look.waitingMark} variant="circular" />
            <Skeleton style={look.waitingName} />
            <span {...stylex.props(look.wide)} />
            <span {...stylex.props(look.wide)} />
            <span {...stylex.props(look.wide)} />
            <Skeleton style={look.waitingWhen} />
          </span>
        ))}
      </output>
    </div>
  );
};

/** The runs after those shown, read as asked for. */
export interface OlderRuns {
  busy: boolean;
  /** Why the last read of them failed. */
  failure: string | undefined;
  onShow: () => void;
}

/**
 * The runs, in the order core lists them (waiting runs first, then failed
 * ones, then the newest), and the way to the ones after them (`older`),
 * while there are any. `empty` is what to say when there are none.
 */
export const RunsList = ({
  runs,
  older,
  names,
  workflows,
  empty,
  opened,
}: {
  runs: readonly ListedRun[];
  older: OlderRuns | undefined;
  names: Names;
  workflows: ReadonlyMap<string, string>;
  empty: string;
  /** The run open beside the list, if one is. */
  opened: OpenedRun | undefined;
}) => {
  const { t } = useLingui();
  const now = useMinute();
  // The arrows go from row to row, on the list's own element: it is no
  // control of its own.
  const list = useRef<HTMLUListElement>(null);
  const hasRows = runs.length > 0;
  useEffect(() => {
    const box = hasRows ? list.current : null;
    const step = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
        return;
      }
      const rows = [
        ...(box?.querySelectorAll<HTMLAnchorElement>("a[data-row-target]") ??
          []),
      ];
      const at =
        event.target instanceof HTMLAnchorElement
          ? rows.indexOf(event.target)
          : -1;
      const next =
        at === -1 ? undefined : rows[at + (event.key === "ArrowDown" ? 1 : -1)];
      if (next === undefined) {
        return;
      }
      event.preventDefault();
      next.focus();
    };
    box?.addEventListener("keydown", step);
    return () => {
      box?.removeEventListener("keydown", step);
    };
  }, [hasRows]);
  if (!hasRows) {
    return (
      <Text color="muted" size="sm">
        {empty}
      </Text>
    );
  }
  return (
    <div {...stylex.props(look.box)}>
      <ul ref={list} aria-label={t`Runs`} {...stylex.props(look.list)}>
        {runs.map((run) => (
          <RunRow
            key={run.id}
            names={names}
            now={now}
            open={opened?.run === run.id && opened.workflow === run.workflowId}
            run={run}
            workflows={workflows}
          />
        ))}
      </ul>
      {older === undefined ? null : (
        <div {...stylex.props(look.more)}>
          <ErrorText>{older.failure}</ErrorText>
          <Button
            onClick={() => {
              older.onShow();
            }}
            size="sm"
            status={older.busy ? "loading" : "idle"}
            variant="ghost"
          >
            {t`Show older runs`}
          </Button>
        </div>
      )}
    </div>
  );
};

/** Under a workflow's newest runs: the way to all of them, which Workflow runs lists page by page. */
export const OlderRunsLink = ({ workflow }: { workflow: string }) => {
  const { t } = useLingui();
  return (
    <Button asChild size="sm" variant="ghost">
      <Link search={{ workflow }} to="/workflows/runs">
        {t`Find older runs`}
      </Link>
    </Button>
  );
};
