import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import { Text } from "@grasp-os/ui/components/text";
import {
  ClockIcon,
  Icon,
  LinkIcon,
  MailIcon,
  PauseIcon,
  PencilIcon,
  SearchIcon,
  WorkflowIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { formatDate, formatDayMonth } from "../format.ts";
import { PillTabs } from "../frame/pill-tabs.tsx";
import type { PillTab } from "../frame/pill-tabs.tsx";
import { useDrawnOnPage } from "../hooks/use-drawn.tsx";
import { stateOf } from "./overview.ts";
import type {
  OverviewRow,
  Phase,
  RowTrigger,
  WorkflowState,
} from "./overview.ts";
import { triggerBlockText } from "./trigger-block.ts";
import { exactlyWhen, whenOf } from "./when-words.ts";

// The Workflows page, composed from Damsko's own parts: the workflows in
// three sections (needs attention, live, paused and drafts), each a plain
// heading over a Card of Items that open their workflow, under the pills
// that keep one phase, each with its phase's dot of standing and how many it holds, and, once
// there are many, a search by name or owner. A row's mark is its
// trigger's icon in the Item's square; one that needs attention says what
// is wrong first, with the way straight to it at its end: the runs that
// failed or wait, or what it waits for before it can run.
// Every run is a page of its own (Workflows › Runs), and so are the
// webhooks (Workflows › Webhooks): the page's header leads to both.

/** What starts a workflow, where no time or address says it. */
const startWords: Readonly<Record<TriggerKind, MessageDescriptor>> = {
  schedule: msg({
    message: "On a schedule",
    context: "what starts a workflow",
  }),
  connector: msg({
    message: "On each event",
    context: "what starts a workflow",
  }),
  email: msg({ message: "On each email", context: "what starts a workflow" }),
  webhook: msg({
    message: "On each webhook call",
    context: "what starts a workflow",
  }),
};

/** What starts a trigger's run: its next time, the address it reads, or its kind. */
const triggerWords = (trigger: RowTrigger, i18n: I18n): string => {
  const { name, nextAt } = trigger;
  if (nextAt !== null) {
    return whenOf(nextAt, i18n);
  }
  // By its name: its address, a code nobody can guess, says nothing.
  if (name !== null) {
    return i18n._(msg`On each email to ${name}`);
  }
  return i18n._(startWords[trigger.kind]);
};

/** What starts a workflow with `triggers`, of those that can: the next, and how many more; by hand without any. */
export const startsWords = (
  triggers: readonly RowTrigger[],
  i18n: I18n
): string => {
  const starting = triggers.filter(({ blocked }) => blocked === null);
  const [first] = starting.toSorted((one, other) =>
    (one.nextAt ?? "~").localeCompare(other.nextAt ?? "~")
  );
  if (first === undefined) {
    return i18n._(
      msg({ message: "By hand", context: "what starts a workflow" })
    );
  }
  const words = triggerWords(first, i18n);
  const more = starting.length - 1;
  return more > 0
    ? i18n._(
        msg`${plural(more, {
          one: `${words}, and # more`,
          other: `${words}, and # more`,
        })}`
      )
    : words;
};

/**
 * What starts a live workflow next, from its triggers that can start it;
 * undefined where nothing does (paused, blocked, not live yet).
 */
const nextOf = (row: OverviewRow, i18n: I18n): string | undefined => {
  const { triggers } = row;
  if (row.paused || row.blocked !== null) {
    return undefined;
  }
  if (row.version === null || row.unapproved > 0 || triggers === null) {
    return undefined;
  }
  return startsWords(triggers, i18n);
};

/** The row's mark: what starts it, or that it is paused or still being made. */
const iconOf = (row: OverviewRow, state: WorkflowState): IconData => {
  if (state === "paused") {
    return PauseIcon;
  }
  if (state === "building") {
    return PencilIcon;
  }
  const primary =
    row.triggers?.find((trigger) => trigger.blocked === null) ??
    row.triggers?.[0];
  const kind = primary?.kind ?? row.blocked?.kind;
  if (kind === "email") {
    return MailIcon;
  }
  if (kind === "schedule") {
    return ClockIcon;
  }
  if (kind === "webhook") {
    return LinkIcon;
  }
  if (kind === "connector") {
    return ZapIcon;
  }
  return WorkflowIcon;
};

// ---- The workflows -------------------------------------------------------------------------

const rowLook = stylex.create({
  // The row's end: its runs and when it last ran. Plain words, so not above
  // the row's stretched link as actions are: a press on them opens the workflow.
  words: { position: "static", zIndex: "auto" },
  // Two short lines on the lines of the row's own words, so the ends of a list
  // read down as one column.
  end: {
    display: "grid",
    justifyItems: "end",
    rowGap: space["1"],
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  },
  // On a phone the count gives way: the last run says enough.
  count: { display: { default: null, [media.maxSm]: "none" } },
  // Whose it is gives way there too, to how it stands.
  owner: { display: { default: null, [media.maxSm]: "none" } },
  // The way to what is wrong goes on a line of its own there in every row, so
  // a short one never narrows its row's words beside the rows round it.
  asks: { flexBasis: { default: null, [media.maxSm]: "100%" } },
  // On that line, at the row's end.
  ask: { marginInlineStart: "auto" },
});

/** The way straight to what a row that needs attention is about, where there is one for this reader. */
const RowAction = ({
  row,
  state,
  admin,
}: {
  row: OverviewRow;
  state: WorkflowState;
  /** Whether the reader is an admin, who allows a trigger and approves what it uses. */
  admin: boolean;
}) => {
  const { t } = useLingui();
  const { id: workflow, name } = row;
  // What it uses and what starts it are its builders' to see, and an admin's.
  const builder = row.role === "builder";
  const allows = admin && row.blocked?.why === "waiting";
  let words: string;
  let link: (props: { "aria-label": string; children: string }) => ReactElement;
  if (state === "failing") {
    words = t`See failed runs`;
    link = (props) => (
      <Link
        {...props}
        search={{ workflow, status: "failed" }}
        to="/workflows/runs"
      />
    );
  } else if (state === "waiting") {
    words = t`Review`;
    link = (props) => (
      <Link
        {...props}
        search={{ workflow, status: "waiting" }}
        to="/workflows/runs"
      />
    );
  } else if (!builder) {
    return null;
  } else if (state === "blocked" && allows) {
    words = t`Allow`;
    link = (props) => <Link {...props} to="/inbox" />;
  } else {
    const approves = state === "unapproved";
    words = approves && admin ? t`Approve` : t`See what it needs`;
    link = (props) => (
      <Link
        {...props}
        params={{ workflow }}
        search={{ view: "settings", section: approves ? "files" : "triggers" }}
        to="/workflows/$workflow"
      />
    );
  }
  return (
    <Button asChild size="xs" style={rowLook.ask} variant="outline">
      {link({ "aria-label": `${words}: ${name}`, children: words })}
    </Button>
  );
};

/**
 * How a row stands, where that is news, every part of it, what matters
 * most first: its failures, its decisions, then that it is paused or what
 * keeps it from running, else which of its triggers can't start it while
 * others do. A draft says so at its end.
 */
const standingOf = (row: OverviewRow, i18n: I18n): string[] => {
  const { failed, waiting, blocked } = row;
  const news: string[] = [];
  if (failed > 0) {
    news.push(plural(failed, { one: "# failed", other: "# failed" }));
  }
  if (waiting > 0) {
    news.push(
      plural(waiting, {
        one: "# waiting for a decision",
        other: "# waiting for a decision",
      })
    );
  }
  if (row.paused) {
    news.push(
      i18n._(msg({ message: "Paused", context: "a workflow someone paused" }))
    );
  } else if (row.version !== null && row.unapproved > 0) {
    news.push(i18n._(msg`Can’t run until an admin approves what it uses`));
  } else if (row.version !== null && blocked !== null) {
    news.push(triggerBlockText(blocked, i18n));
  } else if (row.version !== null) {
    const stuck = (row.triggers ?? []).filter(
      (trigger) => trigger.blocked !== null
    ).length;
    if (stuck > 0) {
      news.push(
        i18n._(
          msg`${plural(stuck, {
            one: "# trigger can’t start it",
            other: "# triggers can’t start it",
          })}`
        )
      );
    }
  }
  return news;
};

/** The day a workflow was made, with its year only where that isn't this one. */
const madeOn = (at: string): string =>
  new Date(at).getFullYear() === new Date().getFullYear()
    ? formatDayMonth(at)
    : formatDate(at);

/** A row's line of what matters: how it stands, then what starts it, or when it was made. */
const aboutOf = (
  row: OverviewRow,
  state: WorkflowState,
  i18n: I18n
): string => {
  const next = nextOf(row, i18n);
  const never =
    next === undefined && state === "live" && row.lastRun === null
      ? i18n._(
          msg({
            message: "On, not used yet",
            context: "how a workflow stands: live, never run",
          })
        )
      : undefined;
  // Drafts often share a name: by when each was made (to the second under the pointer).
  const date =
    state === "building" && row.madeAt !== null
      ? madeOn(row.madeAt)
      : undefined;
  const made = date === undefined ? undefined : i18n._(msg`Made on ${date}`);
  return [...standingOf(row, i18n), next ?? never, made]
    .filter((part) => part !== undefined)
    .join(" · ");
};

/** A row's end: when it last ran and the runs it completed this week, else that it never ran. */
const RowEnd = ({ row, state }: { row: OverviewRow; state: WorkflowState }) => {
  const { t, i18n } = useLingui();
  const runs = row.runs ?? 0;
  const done =
    row.role === "user"
      ? plural(runs, {
          one: "# of yours completed in 7 days",
          other: "# of yours completed in 7 days",
        })
      : plural(runs, {
          one: "# completed in 7 days",
          other: "# completed in 7 days",
        });
  if (row.lastRun === null) {
    return (
      <Text as="span" color="subtle" size="xs">
        {state === "building" ? t`Draft` : t`No runs yet`}
      </Text>
    );
  }
  return (
    <>
      <Text as="span" color="secondary" size="xs">
        <span title={exactlyWhen(row.lastRun, i18n.locale)}>
          {whenOf(row.lastRun, i18n)}
        </span>
      </Text>
      {row.phase === "running" ? (
        <Text as="span" color="subtle" size="xs" style={rowLook.count}>
          {done}
        </Text>
      ) : null}
    </>
  );
};

/** One workflow: its mark, its name, one line about it, and the way to what is wrong or its runs. Opens it. */
const WorkflowItem = ({
  row,
  admin,
  at,
  onFocusAt,
}: {
  row: OverviewRow;
  admin: boolean;
  /** Its place in its section, from 0. */
  at: number;
  /**
   * Called as its link takes focus, so more is drawn before the keyboard
   * reaches the end. The same function on every draw, so drawing more rows
   * draws none of the others again.
   */
  onFocusAt: (at: number) => void;
}) => {
  const { i18n } = useLingui();
  const state = stateOf(row);
  const asks = row.phase === "needsYou";
  const about = aboutOf(row, state, i18n);
  return (
    <Item asChild showChevron={false} size="sm">
      <Link
        data-workflow-row={row.id}
        onFocus={() => {
          onFocusAt(at);
        }}
        params={{ workflow: row.id }}
        // On the link, as its press lies over the whole row, the date too.
        title={
          state === "building" && row.madeAt !== null
            ? exactlyWhen(row.madeAt, i18n.locale)
            : undefined
        }
        to="/workflows/$workflow"
      >
        <ItemMedia variant="icon">
          <Icon icon={iconOf(row, state)} />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{row.name}</ItemTitle>
          <ItemDescription>
            {about}
            {row.owner === null ? null : (
              <span {...stylex.props(about !== "" && rowLook.owner)}>
                {about === "" ? row.owner : ` · ${row.owner}`}
              </span>
            )}
          </ItemDescription>
        </ItemContent>
        {/* The Item's own child, which is what lets it drop under the words in a narrow row. */}
        <ItemActions style={asks ? rowLook.asks : rowLook.words}>
          {asks ? (
            <RowAction admin={admin} row={row} state={state} />
          ) : (
            <span {...stylex.props(rowLook.end)}>
              <RowEnd row={row} state={state} />
            </span>
          )}
        </ItemActions>
      </Link>
    </Item>
  );
};

/** The phases as the page shows them, with the filter that keeps one. */
type Filter = "all" | Phase;

const filterDot = stylex.create({
  // A phase's standing as a small dot before its filter's name; in forced colours the text's own.
  dot: {
    flexShrink: 0,
    width: size.severityDot,
    height: size.severityDot,
    borderRadius: "50%",
    forcedColorAdjust: "none",
  },
  needsYou: {
    backgroundColor: {
      default: colors.warning,
      [media.forcedColors]: "CanvasText",
    },
  },
  running: {
    backgroundColor: {
      default: colors.success,
      [media.forcedColors]: "CanvasText",
    },
  },
  building: {
    backgroundColor: {
      default: colors.subtleForeground,
      [media.forcedColors]: "GrayText",
    },
  },
});

const page = stylex.create({
  sections: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space["8"],
  },
  // A heading stands close over its card, clear of the one before.
  section: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space["3"],
  },
  // The filters stand over all they filter.
  filters: { marginBlockEnd: space["6"] },
  // Under the filters on a phone, as wide as the rows.
  search: { width: { default: "16rem", [media.maxSm]: "100%" } },
});

/** How many of a phase's workflows are drawn at first, and with every step further down. */
const step = 50;

/**
 * A phase's workflows: its heading in plain words over a Card of their rows,
 * the first `step` drawn and more as the reader nears their end.
 */
const PhaseSection = ({
  phase,
  label,
  rows,
  admin,
  scope,
}: {
  phase: Phase;
  label: string;
  rows: readonly OverviewRow[];
  admin: boolean;
  /** Changes on a new search or filter, so the section starts over from the first part. */
  scope: string;
}) => {
  const { t } = useLingui();
  const id = useId();
  const total = rows.length;
  const { drawn, mark, drawFor } = useDrawnOnPage(phase, total, step, scope);
  return (
    <section aria-labelledby={id} {...stylex.props(page.section)}>
      <SectionHeader id={id} title={label} variant="group" />
      <Card padding="none">
        <ItemGroup
          // A screen reader counts the rows that are drawn: with more to come, the list says how many there are.
          aria-label={
            total > step
              ? t`${plural(total, { one: "# workflow", other: "# workflows" })}`
              : undefined
          }
          separated
        >
          {rows.slice(0, drawn).map((row, at) => (
            <WorkflowItem
              admin={admin}
              at={at}
              key={row.id}
              onFocusAt={drawFor}
              row={row}
            />
          ))}
        </ItemGroup>
      </Card>
      {mark}
    </section>
  );
};

/** From how many workflows on they can be searched: fewer are read at a glance. */
const searchFrom = 8;

/**
 * Every workflow the person can open, by what they need (overview.ts's phases), filtered to one
 * phase where there are several, and by name or owner where there are many.
 */
export const WorkflowRows = ({
  rows,
  admin,
  create,
}: {
  /** The way to a first workflow, while there are none; undefined for who can't make one. */
  create?: ReactNode;
  /** Whether the reader is an admin, who allows a trigger. */
  admin: boolean;
  /** In the order of their phases (overview.ts). */
  rows: readonly OverviewRow[];
}) => {
  const { t, i18n } = useLingui();
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const nextScope = () => {
    setRevision((count) => count + 1);
  };

  if (rows.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia icon={WorkflowIcon} />
          <EmptyTitle>{t`No workflows yet`}</EmptyTitle>
          <EmptyDescription>
            {t`A workflow does repeated work for you: it reads, drafts and asks people when it needs a yes.`}
          </EmptyDescription>
        </EmptyHeader>
        {create === undefined ? null : <EmptyContent>{create}</EmptyContent>}
      </Empty>
    );
  }

  const groups = [
    {
      phase: "needsYou" as const,
      label: t`Needs attention`,
      filter: t`Needs attention`,
    },
    {
      phase: "running" as const,
      label: t({ message: "Live", context: "workflows that are on" }),
      filter: t({ message: "Live", context: "a filter of workflows" }),
    },
    {
      phase: "building" as const,
      label: t`Paused & drafts`,
      filter: t`Paused & drafts`,
    },
  ]
    .map((group) => ({
      ...group,
      rows: rows.filter((row) => row.phase === group.phase),
    }))
    .filter((group) => group.rows.length > 0);

  // A filter that no longer matches a group (its last workflow left it) shows them all.
  const kept = groups.some((group) => group.phase === filter) ? filter : "all";
  const lower = (text: string): string => text.toLocaleLowerCase(i18n.locale);
  const sought = lower(query.trim());
  const shown = groups
    .filter((group) => kept === "all" || group.phase === kept)
    .map((group) => ({
      ...group,
      rows: group.rows.filter(({ name, owner }) =>
        lower(`${name} ${owner ?? ""}`).includes(sought)
      ),
    }))
    .filter((group) => group.rows.length > 0);
  const search =
    rows.length < searchFrom ? undefined : (
      <InputGroup style={page.search}>
        <InputGroupAddon>
          <Icon icon={SearchIcon} />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={t`Search workflows`}
          onValueChange={(value: string) => {
            setQuery(value);
            nextScope();
          }}
          placeholder={t`Search workflows`}
          type="search"
          value={query}
        />
      </InputGroup>
    );
  const sections =
    shown.length === 0 ? (
      <Text color="muted" size="sm">
        {t`No workflows match your search.`}
      </Text>
    ) : (
      <div {...stylex.props(page.sections)}>
        {shown.map((group) => (
          <PhaseSection
            admin={admin}
            key={group.phase}
            phase={group.phase}
            label={group.label}
            rows={group.rows}
            scope={String(revision)}
          />
        ))}
      </div>
    );

  const filters: PillTab<Filter>[] = [
    {
      value: "all",
      label: t({ message: "All", context: "a filter of workflows" }),
    },
    ...groups.map((group): PillTab<Filter> => ({
      value: group.phase,
      label: group.filter,
      count: group.rows.length,
      leading: (
        <span
          aria-hidden="true"
          {...stylex.props(filterDot.dot, filterDot[group.phase])}
        />
      ),
    })),
  ];

  return groups.length > 1 ? (
    <div>
      <PillTabs
        label={t`Filter workflows`}
        onChange={(next) => {
          setFilter(next);
          nextScope();
        }}
        style={page.filters}
        tabs={filters}
        trailing={search}
        value={kept}
      >
        {sections}
      </PillTabs>
    </div>
  ) : (
    <>
      {search === undefined ? null : (
        <div {...stylex.props(page.filters)}>{search}</div>
      )}
      {sections}
    </>
  );
};
