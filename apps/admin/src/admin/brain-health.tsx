/**
 * How a client's Brain is doing, for Grasp's staff (GRA-1733): its work
 * queue, its store's size against its limit, its erasure ledger and the
 * steps of its tick that failed, as its core reported it as the section
 * opened (src/clients/brain.ts), with its embedding's progress and how
 * its recall does by each way since its store started, and what its
 * model calls spent this month by purpose, as the model gateway recorded
 * them; and the
 * three things staff may do: put a parked item back in the queue, rebuild
 * the word indexes, and re-embed; and whether one source or person was
 * erased (brain-erasure-lookup.tsx). Every read, action and lookup is in
 * the company's audit log, by the staff member.
 *
 * Operational state only: counts, ages, kinds of work, error codes,
 * sizes, recall's counts, erasures as counts alone, and each synced
 * connection by a hash of it (GRA-1817). Amber marks what
 * needs someone: parked items, a store near its limit, a ledger that
 * isn't read through, a step that failed, a way of recall that failed.
 * What is fine is said in a line or folded: the queue's one kind, upkeep
 * that got through, the erasure counters, and the engine's rebuilds.
 *
 * For an investigation: the report opens with when its core answered, a
 * read again (audited as every read is), and every part that needs
 * someone in one list, each a press away from its part (`Overview`); a
 * long list of parked items or synced connections narrows by what it
 * holds, in the page only.
 */

import {
  brainSearchWays,
  brainSteps,
  brainWithoutMeaningReasons,
  storeNearLimit,
} from "@grasp-os/shared/brain-report";
import type {
  BrainAction,
  BrainActionOutcome,
  BrainReport,
  BrainSearchWay,
  BrainStep,
  BrainSyncConnection,
  BrainSyncPhase,
  BrainWithoutMeaningReason,
} from "@grasp-os/shared/brain-report";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { ItemGroup } from "@grasp-os/ui/components/item";
import { StatGroup } from "@grasp-os/ui/components/stat";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Await, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { brainActionFn } from "../clients/brain-functions.ts";
import { notThroughWords, thenRefresh } from "../use-action.ts";
import { agoWords } from "./ai-status-words.ts";
import { BrainErasureLookupSection } from "./brain-erasure-lookup.tsx";
import type { BrainRead } from "./brain-loads.ts";
import { Choice } from "./choice.tsx";
import { EmptyPart, PagePart } from "./page-part.tsx";
import { PartRow, PartRows } from "./part-rows.tsx";
import {
  dollars,
  formatDate,
  formatList,
  formatMonth,
  formatPercent,
  plural,
  shortCount,
  whole,
} from "./words.ts";

const styles = stylex.create({
  figure: { fontVariantNumeric: "tabular-nums" },
  muted: { color: colors.mutedForeground },
  // A cell of two lines: what it is, and a quiet line under it.
  lines: { display: "flex", flexDirection: "column", gap: "2px" },
  // The same, its lines at the cell's end.
  linesEnd: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: space["1"],
  },
  small: { fontSize: font.textXs, color: colors.mutedForeground },
  mono: { fontFamily: font.mono, fontSize: font.textXs },
  // A row's badge beside its button.
  pair: { display: "flex", alignItems: "center", gap: space["3"] },
  // A Choice fills its box (it takes no style of its own): the box sizes it beside a part's title.
  choice: { width: "12rem", maxWidth: "100%" },
});

/**
 * Rows folded under a panel's Details, edge to edge as its other rows. Kept
 * on the page while folded: found by the page's search.
 */
const FoldedRows = ({ children }: { children: ReactNode }) => (
  <CollapsibleContent asChild>
    <div>
      <ItemGroup separated>{children}</ItemGroup>
    </div>
  </CollapsibleContent>
);

/** What an action did, as staff read it: its kind's line when done. */
const doneWords: Readonly<Record<BrainAction["type"], string>> = {
  requeue: "Item returned to the queue. It will run on the next cycle.",
  rebuild_words:
    "Word index rebuild started. It processes one batch per minute while recall continues.",
  reembed:
    "Embedding rebuild restarted. Passages without vectors have been returned to the queue.",
};

/** What an action that changed nothing answered, as staff read it. */
const notDoneWords: Readonly<
  Record<Exclude<BrainActionOutcome, "done"> | "not_answered", string>
> = {
  nothing:
    "No change needed. The item is no longer parked, a word index rebuild is already running, or no embedding model is configured.",
  unavailable:
    "The Brain is still replaying its erasure ledger and cannot accept actions yet. Try again shortly.",
  not_answered: "The organization's workspace did not respond. Try again.",
};

/** What staff read when the action failed otherwise. */
const failedWords = notThroughWords;

/** The line an action leaves, and whether it says something went wrong. */
interface Said {
  text: string;
  wrong: boolean;
}

/** The line `outcome` of `action` leaves. */
const saidOf = (
  action: BrainAction,
  outcome: BrainActionOutcome | "not_answered"
): Said =>
  outcome === "done"
    ? { text: doneWords[action.type], wrong: false }
    : { text: notDoneWords[outcome], wrong: outcome !== "nothing" };

const replayWords: Record<BrainReport["ledger"]["replay"], string> = {
  through: "Up to date",
  replaying: "Replaying after restore",
  unreadable: "Unreadable",
};

const stepWords: Record<BrainStep, string> = {
  ledger: "Writing erasures to the ledger",
  erase: "Deleting erased data",
  sweep: "Removing unreferenced files",
  repack: "Repacking vector codes",
  reindex: "Rebuilding word indexes",
  quotes: "Verifying memories against sources",
  embedding: "Queueing passages for embedding",
};

const wayWords: Record<BrainSearchWay, string> = {
  words: "Words",
  exact: "Exact match",
  entities: "Entities",
  meaning: "Semantic",
};

const withoutMeaningWords: Record<BrainWithoutMeaningReason, string> = {
  timed_out: "timed out",
  failed: "failed",
  refused: "refused",
  unusable: "unusable",
};

const reasonOrder = [
  "deleted",
  "retention",
  "person_erased",
  "withdrawn",
] as const;

const reasonWords: Record<(typeof reasonOrder)[number], string> = {
  deleted: "permanently deleted",
  retention: "past retention",
  person_erased: "people erased",
  withdrawn: "withdrawn",
};

const pauseWords: Record<string, string> = {
  rate_limited: "the model provider is rate-limiting requests",
  unavailable: "the model provider is not responding",
  account: "the model provider account is rejecting requests",
};

const oneDecimal = new Intl.NumberFormat("en", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** Bytes in GB or MB, as Cloudflare counts them (10^9, 10^6). */
const sizeWords = (bytes: number): string =>
  bytes >= 1e9
    ? `${oneDecimal.format(bytes / 1e9)} GB`
    : `${oneDecimal.format(bytes / 1e6)} MB`;

/**
 * Runs `action` on the Brain, then reads the section again. Held above
 * the report, so what the action answered stays shown while the report
 * is read again, and when the part that asked is gone from it (the last
 * parked item, say).
 */
const useBrainAction = (clientId: string) => {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const act = (action: BrainAction) => {
    setBusy(true);
    setSaid(null);
    void (async () => {
      let next: Said = { text: failedWords, wrong: true };
      try {
        const { outcome } = await thenRefresh(
          async () => await brainActionFn({ data: { clientId, action } }),
          async () => {
            await router.invalidate({ sync: true });
          }
        );
        next = saidOf(action, outcome);
      } catch {
        // Said as failed: nothing of the error is for staff.
      }
      setSaid(next);
      setBusy(false);
    })();
  };
  // The section read again, as opening it reads it: in the company's audit log too.
  const readAgain = () => {
    setReading(true);
    setSaid(null);
    void (async () => {
      try {
        await router.invalidate({ sync: true });
      } catch {
        // The read that failed says so where the report shows.
      }
      setReading(false);
    })();
  };
  return { busy, reading, said, act, readAgain };
};

/** What staff may do to the Brain, as the report's parts are given it. */
interface Acting {
  busy: boolean;
  act: (action: BrainAction) => void;
  /** While the report is being read again. */
  reading: boolean;
  readAgain: () => void;
}

/** Where each part that can need someone is, for the overview to lead to it. */
const partIds = {
  parked: "brain-parked",
  queue: "brain-queue",
  synced: "brain-synced",
  recall: "brain-recall",
  erasures: "brain-erasures",
  upkeep: "brain-upkeep",
  ownStores: "brain-own-stores",
} as const;
type PartKey = keyof typeof partIds;

/** Each part's title, as the overview's buttons name it. */
const partTitles: Record<PartKey, string> = {
  parked: "Parked items",
  queue: "Queue",
  synced: "Synced connections",
  recall: "Recall",
  erasures: "Erasures",
  upkeep: "Upkeep",
  ownStores: "Personal stores",
};

/** Moves the focus to part `key`'s title, which brings it into view. */
const showPart = (key: PartKey) => {
  const heading = document.querySelector<HTMLElement>(`#${partIds[key]}`);
  if (heading === null) {
    return;
  }
  // Focusable from here, as a link to it would make it, and not in the tab order.
  heading.tabIndex = -1;
  heading.focus();
};

/** When its core answered: "12 Nov 2026, 10:00 UTC". */
const readAtWords = (iso: string): string =>
  `${formatDate(iso.slice(0, 10))}, ${iso.slice(11, 16)} UTC`;

/** A filter's value that keeps every row. */
const everything = "";

/**
 * A filter's options over `values`: every row first, then each value
 * with how many rows hold it, the most first.
 */
const optionsOf = (
  every: string,
  values: readonly string[]
): { value: string; label: string }[] => {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [
    { value: everything, label: every },
    ...[...counts]
      .toSorted(([a, one], [b, other]) => other - one || a.localeCompare(b))
      .map(([value, count]) => ({
        value,
        label: `${value} (${whole(count)})`,
      })),
  ];
};

/** `chosen`, while `options` still hold it; else the value that keeps every row. */
const heldOr = (
  options: readonly { value: string }[],
  chosen: string
): string =>
  options.some((option) => option.value === chosen) ? chosen : everything;

/** In how long `at` comes after `now`, in a few words: "in 5 min". */
const inWords = (at: number, now: number): string => {
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
  if (minutes < 60) {
    return `in ${whole(minutes)} min`;
  }
  const hours = Math.round(minutes / 60);
  return `in ${whole(hours)} ${plural(hours, "hour", "hours")}`;
};

/** The figures first: what waits, what is parked, the store and the ledger. */
const Figures = ({ report }: { report: BrainReport }) => {
  const now = Date.parse(report.now);
  const { queue, store, ledger } = report;
  const waiting = queue.waiting.reduce((sum, { count }) => sum + count, 0);
  const oldest = Math.min(
    ...queue.waiting.map(({ oldestAddedAt }) => Date.parse(oldestAddedAt))
  );
  const near = storeNearLimit(store);
  // One kind of work has no table of its own (`Waiting`): the tile names it.
  const [only] = queue.waiting.length === 1 ? queue.waiting : [];
  const kind = only === undefined ? "" : `${only.kind}: `;
  return (
    <StatGroup
      aria-label="Brain status summary"
      items={[
        {
          label: "Waiting",
          value: whole(waiting),
          change:
            waiting === 0
              ? `${whole(queue.running)} running`
              : `${kind}oldest added ${agoWords(oldest, now)}, ${whole(queue.running)} running`,
        },
        {
          label: "Parked",
          value: whole(queue.parkedCount),
          ...(queue.parkedCount > 0
            ? {
                change: "Exceeded retries. Fix the cause, then requeue below.",
                variant: "warning" as const,
              }
            : {}),
        },
        {
          label: "Storage",
          value: sizeWords(store.bytes),
          change: near
            ? `Near ${sizeWords(store.limitBytes)} limit. Writes fail when full.`
            : `${formatPercent(store.bytes / store.limitBytes)} of ${sizeWords(store.limitBytes)}`,
          variant: near ? "warning" : "default",
        },
        {
          label: "Erasure ledger",
          value: replayWords[ledger.replay],
          ...(ledger.replay === "through"
            ? {}
            : {
                change:
                  "The Brain rejects all requests until ledger replay finishes",
                variant: "warning" as const,
              }),
        },
      ]}
    />
  );
};

/** Something that needs someone, and the part that shows it, if another part does. */
interface Need {
  key: string;
  label: string;
  description: string;
  part?: PartKey;
}

/**
 * Whether a synced connection needs someone: failing, behind, its relist
 * past its day (a native sync's: a declared one never says), or where it
 * stands unknown, as connect didn't answer or doesn't read it.
 */
const needsSomeone = (row: BrainSyncConnection): boolean =>
  row.failing ||
  row.behindSince !== null ||
  row.relistOverdue ||
  row.unread !== undefined;

/** Why where a sync stands couldn't be read at connect, in words. */
const unreadWords: Record<
  NonNullable<BrainSyncConnection["unread"]>,
  string
> = {
  unreachable: "Unknown: connect didn’t answer",
  not_read: "Not read by connect",
};

/**
 * Whether connect didn't answer how the syncs it reads stand: some may not
 * be listed, so nothing here is called healthy for want of one.
 */
const connectUnanswered = (report: BrainReport): boolean =>
  report.sync?.connectAnswered === false;

/** The tick's own steps that failed, those the admin knows, in their order. */
const failedSteps = (report: BrainReport) =>
  brainSteps.flatMap((step) => {
    // Not reported (undefined) by a core of an older release: nothing.
    const failed = report.stepsFailed[step];
    return failed === null || failed === undefined ? [] : [{ step, failed }];
  });

/** Everything in the report that needs someone, in the order of the parts. */
const needsOf = (report: BrainReport): Need[] => {
  const { queue, ledger } = report;
  const needs: Need[] = [];
  if (queue.parkedCount > 0) {
    needs.push({
      key: "parked",
      label: `${whole(queue.parkedCount)} parked ${plural(queue.parkedCount, "item", "items")}`,
      description: "Exceeded retries. Fix the underlying cause, then requeue.",
      part: "parked",
    });
  }
  if (queue.paused !== null) {
    needs.push({
      key: "paused",
      label: "Queue paused for model provider",
      description: `Paused because ${pauseWords[queue.paused.reason] ?? queue.paused.reason}.`,
      part: "queue",
    });
  }
  if (queue.overdue > 0) {
    needs.push({
      key: "overdue",
      label: `${whole(queue.overdue)} overdue ${plural(queue.overdue, "item", "items")}`,
      description:
        "Handlers ran past their timeout and still hold queue slots.",
      part: "queue",
    });
  }
  if (storeNearLimit(report.store)) {
    needs.push({
      key: "store",
      label: "Brain storage is near its limit",
      description: "Writes fail once storage is full.",
    });
  }
  if (ledger.replay !== "through") {
    needs.push({
      key: "ledger",
      label: "Erasure ledger is not up to date",
      description:
        "The Brain rejects all requests until ledger replay finishes.",
    });
  }
  const attention = (report.sync?.connections ?? []).filter((row) =>
    needsSomeone(row)
  );
  if (attention.length > 0) {
    needs.push({
      key: "synced",
      label: `${whole(attention.length)} synced ${plural(attention.length, "connection needs", "connections need")} attention`,
      description:
        "Failing, behind schedule, overdue for daily relist, or unknown.",
      part: "synced",
    });
  }
  if (connectUnanswered(report)) {
    needs.push({
      key: "unanswered",
      label: "Connect didn’t answer how its syncs stand",
      description:
        "Some may be missing from the list. Refresh to ask it again.",
      part: "synced",
    });
  }
  const failedRecalls = brainSearchWays.reduce(
    (sum, way) => sum + (report.recall.ways[way]?.failed ?? 0),
    0
  );
  if (failedRecalls > 0) {
    needs.push({
      key: "recall",
      label: `${whole(failedRecalls)} failed recall ${plural(failedRecalls, "search", "searches")}`,
      description: "Counted since the Brain store last restarted.",
      part: "recall",
    });
  }
  if (ledger.source.unwritten > 0) {
    needs.push({
      key: "unwritten",
      label: `${whole(ledger.source.unwritten)} ${plural(ledger.source.unwritten, "erasure", "erasures")} not yet written to ledger`,
      description: "Already hidden from recall. Retried on each upkeep cycle.",
      part: "erasures",
    });
  }
  const steps = failedSteps(report).length;
  if (steps > 0) {
    needs.push({
      key: "steps",
      label: `${whole(steps)} upkeep ${plural(steps, "step", "steps")} failed`,
      description: "Clears after a later upkeep cycle succeeds.",
      part: "upkeep",
    });
  }
  const own = report.ownStores;
  if (own !== undefined && own.failing + own.parked + own.nearLimit > 0) {
    needs.push({
      key: "own",
      label: "Personal stores need attention",
      description: formatList(
        [
          own.failing > 0 ? `${whole(own.failing)} failing` : "",
          own.parked > 0 ? `${whole(own.parked)} parked` : "",
          own.nearLimit > 0 ? `${whole(own.nearLimit)} near limit` : "",
        ].filter((part) => part !== "")
      ),
      part: "ownStores",
    });
  }
  return needs;
};

/**
 * The report's opening: when its core answered, with a read again; its
 * figures; and what needs someone, each a press away from its part.
 */
const Overview = ({
  acting: { reading, readAgain },
  report,
}: {
  acting: Acting;
  report: BrainReport;
}) => {
  const needs = needsOf(report);
  return (
    <PagePart
      action={
        <Button
          disabled={reading}
          onClick={() => {
            readAgain();
          }}
          size="sm"
          variant="outline"
        >
          {reading ? "Refreshing…" : "Refresh"}
        </Button>
      }
      description={`Last checked ${readAtWords(report.now)}. Every check is recorded in the organization's audit log under your name.`}
      title="Brain health"
    >
      <Figures report={report} />
      <PartRows>
        {needs.length === 0 ? (
          <PartRow label="No issues found">
            <Badge variant="success">Healthy</Badge>
          </PartRow>
        ) : (
          needs.map((need) => (
            <PartRow
              description={need.description}
              key={need.key}
              label={need.label}
            >
              {need.part === undefined ? (
                <Badge variant="warning">Needs attention</Badge>
              ) : (
                <Button
                  onClick={() => {
                    if (need.part !== undefined) {
                      showPart(need.part);
                    }
                  }}
                  size="sm"
                  variant="outline"
                >
                  {`Go to ${partTitles[need.part]}`}
                </Button>
              )}
            </PartRow>
          ))
        )}
      </PartRows>
    </PagePart>
  );
};

/**
 * What waits, kind by kind, once there is more than one kind (one alone
 * is the tile's own number), and whether the queue waits for its model.
 */
const Waiting = ({ report }: { report: BrainReport }) => {
  const now = Date.parse(report.now);
  const { queue } = report;
  const pause = queue.paused;
  const kinds = queue.waiting.length > 1;
  if (pause === null && queue.overdue === 0 && !kinds) {
    return null;
  }
  return (
    <PagePart id={partIds.queue} title="Queue">
      {pause === null && queue.overdue === 0 ? null : (
        <PartRows>
          {pause === null ? null : (
            <PartRow
              description={`Since ${agoWords(Date.parse(pause.since), now)}: ${pauseWords[pause.reason] ?? pause.reason}. Next retry ${inWords(Date.parse(pause.until), now)}.`}
              label="Paused for model provider"
            >
              <Badge variant="warning">Paused</Badge>
            </PartRow>
          )}
          {queue.overdue > 0 ? (
            <PartRow
              description="Handlers ran past their timeout and still hold queue slots."
              label="Overdue items"
            >
              <Badge variant="warning">{whole(queue.overdue)}</Badge>
            </PartRow>
          ) : null}
        </PartRows>
      )}
      {kinds ? (
        <Table aria-label="Queued items by kind">
          <TableHeader>
            <TableRow>
              <TableHead>Kind</TableHead>
              <TableHead align="end">Waiting</TableHead>
              <TableHead align="end">Oldest added</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {queue.waiting.map(({ kind, count, oldestAddedAt }) => (
              <TableRow key={kind}>
                <TableCell>
                  <span {...stylex.props(styles.figure)}>{kind}</span>
                </TableCell>
                <TableCell align="end">
                  <span {...stylex.props(styles.figure)}>{whole(count)}</span>
                </TableCell>
                <TableCell align="end">
                  {agoWords(Date.parse(oldestAddedAt), now)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </PagePart>
  );
};

/** The parked items, the latest first, each with its error and a requeue. */
const Parked = ({
  acting: { busy, act },
  report,
}: {
  acting: Acting;
  report: BrainReport;
}) => {
  const [kindChosen, setKindChosen] = useState(everything);
  const [errorChosen, setErrorChosen] = useState(everything);
  const now = Date.parse(report.now);
  const { parked, parkedCount } = report.queue;
  if (parkedCount === 0) {
    return null;
  }
  const kinds = optionsOf(
    "All kinds",
    parked.map((item) => item.kind)
  );
  const errors = optionsOf(
    "All errors",
    parked.map((item) => item.error)
  );
  // A choice the report read again no longer holds (its last item requeued) keeps every row.
  const kind = heldOr(kinds, kindChosen);
  const error = heldOr(errors, errorChosen);
  const listed = parked.filter(
    (item) =>
      (kind === everything || item.kind === kind) &&
      (error === everything || item.error === error)
  );
  const reported =
    parked.length < parkedCount
      ? ` Showing the latest ${whole(parked.length)} of ${whole(parkedCount)}.`
      : "";
  const narrowed =
    listed.length < parked.length ? ` ${whole(listed.length)} matching.` : "";
  return (
    <PagePart
      action={
        <>
          {kinds.length > 2 ? (
            <div {...stylex.props(styles.choice)}>
              <Choice
                items={kinds}
                label="Kind"
                onValueChange={setKindChosen}
                size="sm"
                value={kind}
              />
            </div>
          ) : null}
          {errors.length > 2 ? (
            <div {...stylex.props(styles.choice)}>
              <Choice
                items={errors}
                label="Error"
                onValueChange={setErrorChosen}
                size="sm"
                value={error}
              />
            </div>
          ) : null}
        </>
      }
      description={`Items that exceeded retries. Each retries automatically after a day, up to three times. Requeue an item after fixing the cause to run it now.${reported}${narrowed}`}
      id={partIds.parked}
      title="Parked items"
    >
      <Table aria-label="Parked items">
        <TableHeader>
          <TableRow>
            <TableHead>Kind</TableHead>
            <TableHead>Last error</TableHead>
            <TableHead align="end">Attempts</TableHead>
            <TableHead align="end">Parked</TableHead>
            <TableHead align="end" aria-label="Requeue" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {listed.map((item) => (
            <TableRow key={item.item}>
              <TableCell>
                <span {...stylex.props(styles.figure)}>{item.kind}</span>
              </TableCell>
              <TableCell wrap>
                <span {...stylex.props(styles.lines)}>
                  <span>{item.message}</span>
                  <span {...stylex.props(styles.small)}>{item.error}</span>
                </span>
              </TableCell>
              <TableCell align="end">
                <span {...stylex.props(styles.figure)}>
                  {whole(item.attempts)}
                </span>
              </TableCell>
              <TableCell align="end">
                <span {...stylex.props(styles.linesEnd)}>
                  <span>{agoWords(Date.parse(item.parkedAt), now)}</span>
                  {item.final ? (
                    <Badge variant="warning">No auto-retry</Badge>
                  ) : (
                    <span {...stylex.props(styles.small)}>
                      {`Parked ${whole(item.parks)} ${plural(item.parks, "time", "times")}`}
                    </span>
                  )}
                </span>
              </TableCell>
              <TableCell align="end">
                <Button
                  disabled={busy}
                  onClick={() => {
                    act({ type: "requeue", item: item.item });
                  }}
                  size="sm"
                  variant="outline"
                >
                  Requeue
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </PagePart>
  );
};

/**
 * The Brain's engine, folded: its word indexes and its embedding, with
 * the rebuild of each, which staff rarely need. Open by itself while
 * either is being rebuilt.
 */
const Engine = ({
  acting: { busy, act },
  report,
}: {
  acting: Acting;
  report: BrainReport;
}) => {
  const { embedding } = report;
  const rebuilding = report.words === "rebuilding";
  return (
    <Collapsible defaultOpen={rebuilding || embedding.rebuilding}>
      <PagePart
        action={
          <CollapsibleTrigger asChild>
            <Button size="sm" variant="outline">
              Details
            </Button>
          </CollapsibleTrigger>
        }
        description="Word index status, embedding progress, and manual rebuild actions."
        title="Indexing and embeddings"
      >
        <FoldedRows>
          <PartRow
            description="Used for keyword recall. Rebuilding re-indexes all passages at 200 per minute while recall continues."
            label="Word indexes"
          >
            <span {...stylex.props(styles.pair)}>
              {rebuilding ? (
                <Badge>Rebuilding</Badge>
              ) : (
                <Badge variant="success">Up to date</Badge>
              )}
              <Button
                disabled={busy || rebuilding}
                onClick={() => {
                  act({ type: "rebuild_words" });
                }}
                size="sm"
                variant="outline"
              >
                Rebuild
              </Button>
            </span>
          </PartRow>
          {embedding.model === null ? (
            <PartRow label="Embedding">
              <span {...stylex.props(styles.muted)}>
                No embedding model is configured. Recall uses keyword matching
                only.
              </span>
            </PartRow>
          ) : (
            [
              <PartRow key="model" label="Embedding model">
                <span {...stylex.props(styles.figure)}>{embedding.model}</span>
              </PartRow>,
              <PartRow key="embedded" label="Embedded">
                <span {...stylex.props(styles.figure)}>
                  {`${whole(embedding.embedded)} of ${whole(embedding.chunks)} ${plural(embedding.chunks, "passage", "passages")}`}
                </span>
              </PartRow>,
              <PartRow
                description="Passages the model could not embed. Found by keyword matching only until re-embedded."
                key="passed"
                label="Skipped passages"
              >
                <span {...stylex.props(styles.figure)}>
                  {whole(embedding.passedOver)}
                </span>
              </PartRow>,
              <PartRow
                key="rebuild"
                description={
                  embedding.rebuilding && report.queue.parkedCount > 0
                    ? "Waiting on queued and parked items (see Parked items above). Once embeddings work again, select Re-embed to re-queue them now."
                    : "Queues all passages without vectors for embedding, including skipped passages."
                }
                label="Embedding rebuild"
              >
                <span {...stylex.props(styles.pair)}>
                  {embedding.rebuilding ? (
                    <Badge>Running</Badge>
                  ) : (
                    <Badge variant="success">Complete</Badge>
                  )}
                  <Button
                    disabled={busy}
                    onClick={() => {
                      act({ type: "reembed" });
                    }}
                    size="sm"
                    variant="outline"
                  >
                    Re-embed
                  </Button>
                </span>
              </PartRow>,
            ]
          )}
        </FoldedRows>
      </PagePart>
    </Collapsible>
  );
};

/** How recall did by each way, and how often it went without meaning. */
const Recall = ({ report }: { report: BrainReport }) => {
  const { recall } = report;
  return (
    <PagePart
      description={`Since the Brain store last restarted (${agoWords(Date.parse(recall.since), Date.parse(report.now))}). Each recall runs every search method applicable to the query.`}
      id={partIds.recall}
      title="Recall"
    >
      <Table aria-label="Recall by search method">
        <TableHeader>
          <TableRow>
            <TableHead>Method</TableHead>
            <TableHead align="end">Recalls</TableHead>
            <TableHead align="end">Failed</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {brainSearchWays.map((way) => {
            const counts = recall.ways[way];
            if (counts === undefined) {
              // A core of an older release, on a slower channel, doesn't send it.
              return (
                <TableRow key={way}>
                  <TableCell>{wayWords[way]}</TableCell>
                  <TableCell align="end" colSpan={2}>
                    Not available yet
                  </TableCell>
                </TableRow>
              );
            }
            return (
              <TableRow key={way}>
                <TableCell>{wayWords[way]}</TableCell>
                <TableCell align="end">
                  <span {...stylex.props(styles.figure)}>
                    {whole(counts.recalls)}
                  </span>
                </TableCell>
                <TableCell align="end">
                  {counts.failed > 0 ? (
                    <Badge variant="warning">{whole(counts.failed)}</Badge>
                  ) : (
                    <span {...stylex.props(styles.figure)}>0</span>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <PartRows>
        <PartRow
          description="Recalls that fell back to word and exact matching because the embedding model failed, timed out, had no index files, or returned an unusable vector."
          label="Without semantic search"
        >
          <span {...stylex.props(styles.figure)}>
            {formatList(
              brainWithoutMeaningReasons.map(
                (reason) =>
                  `${whole(recall.withoutMeaning[reason])} ${withoutMeaningWords[reason]}`
              )
            )}
          </span>
        </PartRow>
      </PartRows>
    </PagePart>
  );
};

/**
 * What the Brain's model calls spent this month, by purpose, as the
 * model gateway recorded each answered request. An overview: nothing
 * limits it.
 */
const ModelSpend = ({ report }: { report: BrainReport }) => {
  const spend = report.modelSpend;
  if (spend === undefined) {
    // A core of an older release, on a slower channel, doesn't send it.
    return (
      <PagePart title="Model spend">
        <PartRows>
          <PartRow label="Not available yet">
            <span>
              This organization&apos;s release does not report model spend yet.
            </span>
          </PartRow>
        </PartRows>
      </PagePart>
    );
  }
  const month = formatMonth(spend.month);
  return (
    <PagePart
      description={`${month} estimated spend from answered model gateway calls at provider list prices. For organizations using their own keys, the provider's invoice is the authoritative bill.`}
      title="Model spend"
    >
      {spend.purposes.length === 0 ? (
        <PartRows>
          <PartRow label={`No model calls in ${month}`}>
            <span {...stylex.props(styles.figure)}>{dollars(0)}</span>
          </PartRow>
        </PartRows>
      ) : (
        <Table aria-label="Model spend by purpose">
          <TableHeader>
            <TableRow>
              <TableHead>Purpose</TableHead>
              <TableHead align="end">Calls</TableHead>
              <TableHead align="end">Tokens in</TableHead>
              <TableHead align="end">Tokens out</TableHead>
              <TableHead align="end">Cost</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {spend.purposes.map((used) => (
              <TableRow key={used.purpose}>
                <TableCell>
                  <code>{used.purpose}</code>
                </TableCell>
                <TableCell align="end">
                  <span {...stylex.props(styles.figure)}>
                    {whole(used.calls)}
                  </span>
                </TableCell>
                <TableCell align="end">
                  <span {...stylex.props(styles.figure)}>
                    {shortCount(used.inputTokens)}
                  </span>
                </TableCell>
                <TableCell align="end">
                  <span {...stylex.props(styles.figure)}>
                    {shortCount(used.outputTokens)}
                  </span>
                </TableCell>
                <TableCell align="end">
                  <span {...stylex.props(styles.figure)}>
                    {dollars(used.cost)}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </PagePart>
  );
};

/**
 * The erasure ledger in one line, its counters under it: by kind, by
 * reason, and not yet written. Open by itself while an entry is still
 * to write.
 */
const Ledger = ({ report }: { report: BrainReport }) => {
  const { ledger } = report;
  const { unwritten } = ledger.source;
  return (
    <Collapsible defaultOpen={unwritten > 0}>
      <PagePart
        action={
          <CollapsibleTrigger asChild>
            <Button size="sm" variant="outline">
              Details
            </Button>
          </CollapsibleTrigger>
        }
        description="Aggregate erasure counts only. Never shows which sources or people were erased, or when."
        id={partIds.erasures}
        title="Erasures"
      >
        <PartRows>
          <PartRow
            description="Fully erased sources with a completed ledger entry."
            label="Recorded in ledger"
          >
            <span {...stylex.props(styles.pair)}>
              {unwritten > 0 ? (
                <Badge variant="warning">
                  {`${whole(unwritten)} not yet written`}
                </Badge>
              ) : null}
              <span {...stylex.props(styles.figure)}>
                {`${whole(ledger.source.written)} ${plural(ledger.source.written, "source", "sources")}`}
              </span>
            </span>
          </PartRow>
        </PartRows>
        <FoldedRows>
          <PartRow
            description="Already hidden from recall, waiting to be written to the ledger. Retried on each upkeep cycle."
            label="Not yet written"
          >
            <span {...stylex.props(styles.figure)}>{whole(unwritten)}</span>
          </PartRow>
          <PartRow
            description="Already hidden from recall. Underlying data is deleted in batches during upkeep."
            label="Pending deletion"
          >
            <span {...stylex.props(styles.figure)}>
              {whole(ledger.erasing)}
            </span>
          </PartRow>
          <PartRow
            description="Sources with historical versions but no active version, so they cannot be read. Can occur after a ledger replay."
            label="Sources without a current version"
          >
            <span {...stylex.props(styles.figure)}>
              {whole(ledger.sourcesWithoutCurrent)}
            </span>
          </PartRow>
          <PartRow label="By reason">
            <span {...stylex.props(styles.figure)}>
              {formatList(
                reasonOrder.map(
                  (reason) =>
                    `${whole(ledger.byReason[reason])} ${reasonWords[reason]}`
                )
              )}
            </span>
          </PartRow>
        </FoldedRows>
      </PagePart>
    </Collapsible>
  );
};

/** The tick's own steps that failed since the store started, or one line when none did. */
const Steps = ({ report }: { report: BrainReport }) => {
  const now = Date.parse(report.now);
  const failing = failedSteps(report);
  return (
    <PagePart
      description={
        failing.length > 0
          ? "Failures clear once a later upkeep cycle succeeds."
          : undefined
      }
      id={partIds.upkeep}
      title="Upkeep"
    >
      <PartRows>
        {failing.length === 0 ? (
          <PartRow label="All upkeep steps succeeded">
            <Badge variant="success">Healthy</Badge>
          </PartRow>
        ) : (
          failing.map(({ step, failed }) => (
            <PartRow key={step} label={stepWords[step]}>
              <Badge variant="warning">
                {`${failed.reason === "timed_out" ? "Timed out" : "Failed"} ${agoWords(Date.parse(failed.at), now)}`}
              </Badge>
            </PartRow>
          ))
        )}
      </PartRows>
    </PagePart>
  );
};

/**
 * People's own stores, what one person alone may read: totals across
 * them, as each last told its core when its own upkeep ran. Never a
 * store, never a person.
 */
const OwnStores = ({ report }: { report: BrainReport }) => {
  const now = Date.parse(report.now);
  const own = report.ownStores;
  const description =
    "Private content is kept in per-person stores that run independent upkeep. Aggregate totals only, never per-person details.";
  if (own === undefined) {
    // A core of an older release, on a slower channel, doesn't send them.
    return (
      <PagePart
        description={description}
        id={partIds.ownStores}
        title="Personal stores"
      >
        <PartRows>
          <PartRow label="Not available yet">
            <span>
              This organization&apos;s release does not report personal store
              totals yet.
            </span>
          </PartRow>
        </PartRows>
      </PagePart>
    );
  }
  const people = `${whole(own.stores)} ${plural(own.stores, "person", "people")}`;
  return (
    <PagePart
      description={description}
      id={partIds.ownStores}
      title="Personal stores"
    >
      <PartRows>
        <PartRow
          description="Personal stores holding data as of their last upkeep cycle."
          label="Active stores"
        >
          <span {...stylex.props(styles.figure)}>{people}</span>
        </PartRow>
        <PartRow
          description={
            own.oldestWaitingAt === null
              ? undefined
              : `Oldest added ${agoWords(Date.parse(own.oldestWaitingAt), now)}.`
          }
          label="Waiting"
        >
          <span {...stylex.props(styles.figure)}>{whole(own.waiting)}</span>
        </PartRow>
        <PartRow
          description="Items that exceeded retries in personal stores. They retry automatically unless auto-retry is exhausted."
          label="Parked"
        >
          {own.parked > 0 ? (
            <Badge variant="warning">{whole(own.parked)}</Badge>
          ) : (
            <span {...stylex.props(styles.figure)}>{whole(own.parked)}</span>
          )}
        </PartRow>
        <PartRow
          description="Stores with a failed upkeep step, a model pause, or an incomplete erasure ledger replay."
          label="Failing"
        >
          {own.failing > 0 ? (
            <Badge variant="warning">{whole(own.failing)}</Badge>
          ) : (
            <Badge variant="success">None</Badge>
          )}
        </PartRow>
        <PartRow
          description="Stores with passages not yet embedded by the current model."
          label="Pending embedding"
        >
          <span {...stylex.props(styles.figure)}>{whole(own.notRebuilt)}</span>
        </PartRow>
        <PartRow
          description="Stores close to their storage limit. Writes fail once a store is full."
          label="Near storage limit"
        >
          {own.nearLimit > 0 ? (
            <Badge variant="warning">{whole(own.nearLimit)}</Badge>
          ) : (
            <span {...stylex.props(styles.figure)}>{whole(own.nearLimit)}</span>
          )}
        </PartRow>
      </PartRows>
    </PagePart>
  );
};

/** Where a connection's sync stands, in words. */
const phaseWords: Record<BrainSyncPhase, string> = {
  listing: "Initial listing",
  relisting: "Daily relist",
  changes: "Following changes",
};

/** The feed a synced connection reads, as its filter names it: "google · gmail". */
const feedOf = (row: BrainSyncConnection): string =>
  `${row.provider} · ${row.feed}`;

/** Where one synced connection stands: what needs someone in amber, else fine. */
const SyncState = ({ row, now }: { row: BrainSyncConnection; now: number }) => {
  if (!needsSomeone(row)) {
    return <Badge variant="success">Healthy</Badge>;
  }
  return (
    <span {...stylex.props(styles.linesEnd)}>
      {row.failing ? <Badge variant="warning">Failing</Badge> : null}
      {row.behindSince === null ? null : (
        <Badge variant="warning">
          {`Behind since ${agoWords(Date.parse(row.behindSince), now)}`}
        </Badge>
      )}
      {row.relistOverdue ? (
        <Badge variant="warning">Relist overdue</Badge>
      ) : null}
      {row.unread === undefined ? null : (
        <Badge variant="warning">{unreadWords[row.unread]}</Badge>
      )}
    </span>
  );
};

/** Synced connections in a table, each row one sync of one connection. */
const SyncTable = ({
  label,
  rows,
  now,
}: {
  label: string;
  rows: readonly BrainSyncConnection[];
  now: number;
}) => (
  <Table aria-label={label}>
    <TableHeader>
      <TableRow>
        <TableHead>Sync</TableHead>
        <TableHead align="end">Items</TableHead>
        <TableHead align="end">Last synced</TableHead>
        <TableHead>Latest error</TableHead>
        <TableHead align="end">Status</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {rows.map((row) => (
        <TableRow key={`${row.connection} ${row.feed}`}>
          <TableCell wrap>
            <span {...stylex.props(styles.lines)}>
              <span>{`${row.provider} · ${row.feed}`}</span>
              <span {...stylex.props(styles.small)}>
                <span {...stylex.props(styles.mono)}>{row.connection}</span>
                {` · ${phaseWords[row.phase]}`}
              </span>
            </span>
          </TableCell>
          <TableCell align="end">
            <span {...stylex.props(styles.figure)}>{whole(row.items)}</span>
          </TableCell>
          <TableCell align="end">
            {row.syncedAt === null
              ? "Never"
              : agoWords(Date.parse(row.syncedAt), now)}
          </TableCell>
          <TableCell>
            {row.error === null ? (
              <span {...stylex.props(styles.muted)}>None</span>
            ) : (
              <span {...stylex.props(styles.lines)}>
                <span {...stylex.props(styles.mono)}>{row.error.code}</span>
                <span {...stylex.props(styles.small)}>
                  {agoWords(Date.parse(row.error.at), now)}
                </span>
              </span>
            )}
          </TableCell>
          <TableCell align="end">
            <SyncState now={now} row={row} />
          </TableCell>
        </TableRow>
      ))}
    </TableBody>
  </Table>
);

/**
 * Each connection synced into the Brain, sync by sync, natively or by
 * connect: what needs someone (failing, behind, a relist past its day,
 * where it stands unknown) shown, what is
 * fine folded; and that connect didn't answer, as it may read syncs not
 * listed here. Each connection by a hash of its ID alone: never whose it
 * is, its account or anything it holds.
 */
const Synced = ({ report }: { report: BrainReport }) => {
  const [feedChosen, setFeedChosen] = useState(everything);
  const now = Date.parse(report.now);
  const description =
    "Connections synced into the Brain, identified by connection hash only. Never shows the account owner or synced content.";
  const reported = report.sync?.connections;
  if (reported === undefined) {
    // A core of an older release, on a slower channel, doesn't send them.
    return (
      <PagePart
        description={description}
        id={partIds.synced}
        title="Synced connections"
      >
        <PartRows>
          <PartRow label="Not available yet">
            <span>
              This organization&apos;s release does not report synced
              connections yet.
            </span>
          </PartRow>
        </PartRows>
      </PagePart>
    );
  }
  const unanswered = connectUnanswered(report) ? (
    <Badge variant="warning">{unreadWords.unreachable}</Badge>
  ) : null;
  if (reported.length === 0) {
    return (
      <PagePart
        description={description}
        id={partIds.synced}
        title="Synced connections"
      >
        <PartRows>
          <PartRow label="Connections">
            {unanswered ?? (
              <span {...stylex.props(styles.muted)}>
                No synced connections yet
              </span>
            )}
          </PartRow>
        </PartRows>
      </PagePart>
    );
  }
  const feeds = optionsOf("All feeds", reported.map(feedOf));
  const feed = heldOr(feeds, feedChosen);
  const connections = reported.filter(
    (row) => feed === everything || feedOf(row) === feed
  );
  const attention = connections.filter((row) => needsSomeone(row));
  const fine = connections.filter((row) => !needsSomeone(row));
  return (
    <Collapsible>
      <PagePart
        action={
          <>
            {feeds.length > 2 ? (
              <div {...stylex.props(styles.choice)}>
                <Choice
                  items={feeds}
                  label="Feed"
                  onValueChange={setFeedChosen}
                  size="sm"
                  value={feed}
                />
              </div>
            ) : null}
            {fine.length > 0 && attention.length > 0 ? (
              <CollapsibleTrigger asChild>
                <Button size="sm" variant="outline">
                  Details
                </Button>
              </CollapsibleTrigger>
            ) : null}
          </>
        }
        id={partIds.synced}
        description={description}
        title="Synced connections"
      >
        <PartRows>
          <PartRow
            description="Failing, behind schedule (missed a sync cycle), overdue for its daily relist (native syncs only), unknown because connect didn’t answer, or not read by connect."
            label="Needs attention"
          >
            {attention.length > 0 ? (
              <Badge variant="warning">
                {`${whole(attention.length)} of ${whole(connections.length)}`}
              </Badge>
            ) : (
              (unanswered ?? <Badge variant="success">None</Badge>)
            )}
          </PartRow>
          {attention.length > 0 && unanswered !== null ? (
            <PartRow
              description="How the syncs connect reads stand, some of which may not be listed here."
              label="Connect"
            >
              {unanswered}
            </PartRow>
          ) : null}
        </PartRows>
        {attention.length > 0 ? (
          <SyncTable
            label="Synced connections needing attention"
            now={now}
            rows={attention}
          />
        ) : (
          <SyncTable label="Synced connections" now={now} rows={fine} />
        )}
        {attention.length > 0 && fine.length > 0 ? (
          <CollapsibleContent asChild>
            <div>
              <SyncTable
                label="Healthy synced connections"
                now={now}
                rows={fine}
              />
            </div>
          </CollapsibleContent>
        ) : null}
      </PagePart>
    </Collapsible>
  );
};

/** While the section waits for its core, or hasn't asked it (a preload). */
const Reading = () => (
  <EmptyPart>
    Loading Brain health from the organization&apos;s workspace…
  </EmptyPart>
);

/** The Brain at work, or why it isn't shown. */
const Report = ({ acting, read }: { acting: Acting; read: BrainRead }) => {
  // A preload asks nothing: that is no answer yet, not a core that didn't.
  if (read.state === "not_asked") {
    return <Reading />;
  }
  const { report } = read;
  if (report === null) {
    return (
      <PagePart
        action={
          <Button
            disabled={acting.reading}
            onClick={() => {
              acting.readAgain();
            }}
            size="sm"
            variant="outline"
          >
            {acting.reading ? "Retrying…" : "Try again"}
          </Button>
        }
        title="Brain health"
      >
        <EmptyPart>
          The organization&apos;s workspace did not return Brain health.
          Retrying is also recorded in its audit log.
        </EmptyPart>
      </PagePart>
    );
  }
  return (
    <>
      <Overview acting={acting} report={report} />
      <Parked acting={acting} report={report} />
      <Waiting report={report} />
      <Synced report={report} />
      <Recall report={report} />
      <ModelSpend report={report} />
      <Ledger report={report} />
      <Steps report={report} />
      <OwnStores report={report} />
      <Engine acting={acting} report={report} />
    </>
  );
};

/**
 * The Brain at work, once its core answered: the rest of the page shows
 * meanwhile, never held up by a slow or unreachable core.
 */
export const BrainHealth = ({
  clientId,
  read,
}: {
  clientId: string;
  read: Promise<BrainRead>;
}) => {
  const { busy, reading, said, act, readAgain } = useBrainAction(clientId);
  return (
    <>
      {said === null ? null : (
        <Alert
          appearance="subtle"
          variant={said.wrong ? "destructive" : "default"}
        >
          <AlertDescription>{said.text}</AlertDescription>
        </Alert>
      )}
      <Await fallback={<Reading />} promise={read}>
        {(answered) => (
          <Report acting={{ busy, act, reading, readAgain }} read={answered} />
        )}
      </Await>
      <BrainErasureLookupSection clientId={clientId} />
    </>
  );
};
