import {
  auditEventTypeOf,
  auditEventTypeSchema,
  auditExportMaxRecords,
  auditExportPath,
} from "@grasp-os/shared/audit-log";
import type {
  AuditEventType,
  AuditExportFormat,
  AuditFilter,
  AuditPage,
  AuditRecord,
} from "@grasp-os/shared/audit-log";
import { identifierMaxLength } from "@grasp-os/shared/ids";
import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Combobox } from "@grasp-os/ui/components/combobox";
import type {
  ComboboxItem,
  ComboboxItems,
} from "@grasp-os/ui/components/combobox";
import { DataTable } from "@grasp-os/ui/components/data-table";
import type { DataTableColumn } from "@grasp-os/ui/components/data-table";
import { DatePicker } from "@grasp-os/ui/components/date-picker";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import {
  InputGroup,
  InputGroupClear,
  InputGroupInput,
  InputGroupAddon,
} from "@grasp-os/ui/components/input-group";
import {
  RadioGroup,
  RadioGroupItem,
} from "@grasp-os/ui/components/radio-group";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
} from "@grasp-os/ui/components/select";
import { Sheet, SheetContent } from "@grasp-os/ui/components/sheet";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { DownloadIcon, Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import type { Session } from "../core.ts";
import { listedOrNone, personName, readDirectory } from "../directory.ts";
import type { Directory } from "../directory.ts";
import { formatDay, formatNumber } from "../format.ts";
import { RowAlert } from "../settings/section.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { actorIcon, actorOf, entryWords } from "./audit-entry.ts";
import { EventInspector } from "./audit-event.tsx";
import { actionWordList, actionWords, isActionFamily } from "./audit-words.ts";
import { byChoices, logSearchOf, recentHours } from "./log-search.ts";
import type { ByChoice, LogSearch, RecentPeriod } from "./log-search.ts";
import { typeLabels } from "./type-labels.ts";

// The audit trail, for admins, on Grasp UI: its events newest first in a
// Data table, 25 a page, narrowed by the filters in the page's address.
// Over the table, one bar of filters that apply as they are chosen: a
// search (a person by name, or any ID), when (a recent stretch or a range
// of days), the type, who did it by kind, the event, and the archive in
// place of the log; then Export, which says what it will hold before it
// downloads. Under the bar, each filter set is a chip to take away. A press
// anywhere on a row opens its details in a sheet over the trail
// (audit-event.tsx). Core records every search and export in the log
// itself.

/** A filter as the page reads with it: every field it sets, none for all. */
export type LogFilter = NonNullable<AuditFilter>;

/** Midnight starting `day`, `days` later, in the viewer's time zone. */
const midnight = (day: string, days = 0): string => {
  const date = new Date(`${day}T00:00`);
  date.setDate(date.getDate() + days);
  return date.toISOString();
};

/**
 * The filters as core takes them: `to` up to the end of its day; a recent
 * stretch from `now` back and up to `now`, both ends fixed, so the pages
 * and the export read the stretch the page shows, not one that has grown
 * since; and workflow runs as what core records for them, Grasp itself
 * acting on a run.
 */
export const auditFilterOf = (
  { type, action, actor, by, target, since, from, to }: LogSearch,
  now: Date = new Date()
): LogFilter => {
  const recent =
    since === undefined
      ? undefined
      : {
          from: new Date(
            now.getTime() - recentHours[since] * 3_600_000
          ).toISOString(),
          to: now.toISOString(),
        };
  return {
    type,
    action,
    actorId: actor,
    ...(by === "run"
      ? { actorType: "system", targetType: "workflow_run" }
      : { actorType: by }),
    targetId: target,
    from: recent?.from ?? (from === undefined ? undefined : midnight(from)),
    to: recent?.to ?? (to === undefined ? undefined : midnight(to, 1)),
  };
};

/**
 * The first page of events that match, with the names to show, and the
 * filter it was read with: older pages and the export read with the same
 * one, so a recent stretch stays the one the page shows.
 */
export interface LogPage {
  page: AuditPage;
  directory: Directory;
  filter: LogFilter;
}

/** The first page of what `search` matches: in the log, or in the archive where it asks for that. */
export const readLog = async (
  session: Session,
  search: LogSearch
): Promise<LogPage> => {
  const filter = auditFilterOf(search);
  const [page, directory, agents] = await Promise.all([
    search.archive === true
      ? session.audit.searchArchive(filter)
      : session.audit.search(filter),
    readDirectory(session),
    // Agents by name, for names only: the trail is for admins, who may list them.
    listedOrNone(session.connections.agents()),
  ]);
  return {
    page,
    filter,
    directory: {
      ...directory,
      agents: new Map(agents.map(({ id, name }) => [id, name])),
    },
  };
};

/**
 * Where the browser downloads what `filter` matches as `format`: core's
 * export route, which it writes to disk as it arrives, however long.
 */
export const exportHref = (
  filter: LogFilter,
  format: AuditExportFormat,
  archive = false
): string => {
  const params = new URLSearchParams();
  params.set("format", format);
  if (archive) {
    // With what retention archived, in the chain's order (`AuditApi.export`).
    params.set("archive", "1");
  }
  for (const [name, value] of Object.entries(filter)) {
    if (typeof value === "string") {
      params.set(name, value);
    }
  }
  return `${auditExportPath}?${params.toString()}`;
};

const anyValue = "any";
const customRange = "custom";

/** The words for each recent stretch. */
const periodWords: Record<RecentPeriod, MessageDescriptor> = {
  "24h": msg`Last 24 hours`,
  "7d": msg`Last 7 days`,
  "30d": msg`Last 30 days`,
  "90d": msg`Last 90 days`,
};

/** The words for who did it, by kind, as the filter offers them. */
const kindWords: Record<ByChoice, MessageDescriptor> = {
  person: msg`People`,
  agent: msg`Agents`,
  teammate: msg`Teammates`,
  app: msg`Apps`,
  // What core records for a run: Grasp itself, acting on the run.
  run: msg`Workflow runs`,
  staff: msg`Grasp staff`,
  // The platform, acting on its own: retention, releases, repairs, and
  // what it does for a workflow run.
  system: msg`Grasp itself, workflow runs included`,
};

const styles = stylex.create({
  // The bar over the table, as the Data table's own: the filters, then
  // Export at the end; it wraps on a phone.
  bar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    paddingInline: space.tableCellInline,
    paddingBlock: space["3"],
  },
  search: { flexGrow: 1, maxWidth: "18rem", minWidth: "12rem" },
  choice: { width: "10rem" },
  event: { width: "16rem" },
  end: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    marginInlineStart: "auto",
  },
  // The filters set, under the bar: a chip each, and Clear all.
  chips: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    paddingInline: space.tableCellInline,
    paddingBlockEnd: space["3"],
  },
  // What an export will hold, in its dialog.
  scope: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["2"],
  },
  formats: { display: "grid", gap: space["3"] },
  section: {
    display: "grid",
    gap: space["2"],
  },
  // A section's name in the dialog: quiet, medium weight.
  sectionTitle: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  pager: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["2"],
    paddingInline: space.tableCellInline,
    paddingBlock: space["2"],
    borderTopStyle: "solid",
    borderTopWidth: size.hairline,
    borderTopColor: colors.border,
  },
  empty: {
    paddingInline: space.tableCellInline,
    paddingBlock: space["4"],
  },
  // What the event did, and its mark where it didn't verify, on one line.
  what: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
  },
  // Who did it: a face (or what kind of actor it is) before the name.
  who: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  // The kind's icon, in the room a face takes.
  kind: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: size.avatarXs,
    height: size.avatarXs,
    color: colors.mutedForeground,
    [iconVars.size]: size.iconSm,
  },
  figures: { fontVariantNumeric: "tabular-nums" },
});

/**
 * The person `text` names, by their whole name or the one name it is part
 * of; otherwise the text itself, as an ID (a person's, an agent's, an
 * App's or a run's), which is what core filters by.
 */
const actorFor = (text: string, directory: Directory): string | undefined => {
  const wanted = text.trim().toLocaleLowerCase(i18n.locale);
  if (wanted === "") {
    return undefined;
  }
  const people = [...directory.people];
  const named = (part: boolean) =>
    people.filter(([, name]) => {
      const own = name.toLocaleLowerCase(i18n.locale);
      return part ? own.includes(wanted) : own === wanted;
    });
  const [whole] = named(false);
  if (whole !== undefined) {
    return whole[0];
  }
  const parts = named(true);
  const [only] = parts;
  return parts.length === 1 && only !== undefined ? only[0] : text.trim();
};

/** Shows the trail with `change` made to its filters. */
const useRefilter = (search: LogSearch) => {
  const navigate = useNavigate();
  return (change: Partial<LogSearch>): void => {
    void navigate({
      to: "/settings/audit",
      search: logSearchOf({ ...search, ...change }),
    });
  };
};

/**
 * The search: who did it, by a person's name or any ID. Enter searches;
 * clearing it shows everyone's events again.
 */
const LogSearchField = ({
  search,
  directory,
}: {
  search: LogSearch;
  directory: Directory;
}) => {
  const { t } = useLingui();
  const refilter = useRefilter(search);
  const known =
    search.actor === undefined ? undefined : directory.people.get(search.actor);
  const [text, setText] = useState(known ?? search.actor ?? "");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        refilter({ actor: actorFor(text, directory) });
      }}
      {...stylex.props(styles.search)}
    >
      <InputGroup size="sm">
        <InputGroupAddon>
          <Icon icon={SearchIcon} />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={t`Search events by person or ID`}
          maxLength={identifierMaxLength}
          onValueChange={(value: string) => {
            setText(value);
            // Cleared: everyone's events again.
            if (value === "" && search.actor !== undefined) {
              refilter({ actor: undefined });
            }
          }}
          placeholder={t`Person or ID`}
          type="search"
          value={text}
        />
        <InputGroupClear aria-label={t`Clear the search`} />
      </InputGroup>
    </form>
  );
};

/**
 * When: any time, a recent stretch up to now, or a range of days, which
 * shows its calendar beside it once chosen.
 */
const WhenFilter = ({ search }: { search: LogSearch }) => {
  const { t } = useLingui();
  const refilter = useRefilter(search);
  const ranged = search.from !== undefined || search.to !== undefined;
  // Custom range, once chosen, wins over a recent stretch still in the
  // address: its calendar shows, and the stretch stays until dates are
  // chosen in it.
  const [custom, setCustom] = useState(ranged);
  let chosen: string = anyValue;
  if (custom) {
    chosen = customRange;
  } else if (search.since !== undefined) {
    chosen = search.since;
  }
  const items = [
    { label: t`Any time`, value: anyValue },
    ...Object.entries(periodWords).map(([value, words]) => ({
      label: i18n._(words),
      value,
    })),
    { label: t`Custom range`, value: customRange },
  ];
  const period: [string, string] | null =
    search.from === undefined || search.to === undefined
      ? null
      : [search.from, search.to];
  return (
    <>
      <Select
        items={items}
        onValueChange={(value) => {
          if (value === customRange) {
            setCustom(true);
            return;
          }
          setCustom(false);
          refilter({
            since:
              value === null || value === anyValue
                ? undefined
                : logSearchOf({ since: value }).since,
            from: undefined,
            to: undefined,
          });
        }}
        value={chosen}
      >
        <SelectTrigger aria-label={t`When`} size="sm" style={styles.choice}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent />
      </Select>
      {chosen === customRange ? (
        <DatePicker
          aria-label={t`Dates`}
          mode="range"
          numberOfMonths={2}
          onValueChange={(range) => {
            if (Array.isArray(range)) {
              refilter({ since: undefined, from: range[0], to: range[1] });
            }
          }}
          size="sm"
          triggerLabel={t`Choose dates`}
          value={period}
        />
      ) : null}
    </>
  );
};

/** The type of event: a read, an action, a decision… */
const TypeFilter = ({ search }: { search: LogSearch }) => {
  const { t } = useLingui();
  const refilter = useRefilter(search);
  const items = [
    { label: t`Any type`, value: anyValue },
    ...auditEventTypeSchema.options.map((type) => ({
      label: i18n._(typeLabels[type]),
      value: type,
    })),
  ];
  return (
    <Select
      items={items}
      onValueChange={(value) => {
        refilter({ type: auditEventTypeSchema.safeParse(value).data });
      }}
      value={search.type ?? anyValue}
    >
      <SelectTrigger aria-label={t`Type`} size="sm" style={styles.choice}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent />
    </Select>
  );
};

/** Who did it, by kind: people, agents, Apps, runs, Grasp staff or Grasp itself. */
const ByFilter = ({ search }: { search: LogSearch }) => {
  const { t } = useLingui();
  const refilter = useRefilter(search);
  const items = [
    { label: t`Anyone`, value: anyValue },
    ...byChoices.map((kind) => ({
      label: i18n._(kindWords[kind]),
      value: kind,
    })),
  ];
  return (
    <Select
      items={items}
      onValueChange={(value) => {
        refilter({ by: logSearchOf({ by: value }).by });
      }}
      value={search.by ?? anyValue}
    >
      <SelectTrigger aria-label={t`Done by`} size="sm" style={styles.choice}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent />
    </Select>
  );
};

/**
 * What the event filter finds, in words: the one event its words name, or
 * every event under the action, for an action that finds more than one
 * kind of event (`isActionFamily`), as core finds every action under it.
 */
const eventLabel = (action: string): string => {
  const words = actionWords(action);
  return words === undefined || isActionFamily(action)
    ? i18n._(msg`Every ${action} event`)
    : i18n._(words);
};

/**
 * Every event the trail has words for, found by its words or by its action
 * as recorded: one event each, grouped by its type; then, apart, each
 * action that finds several kinds of event at once, said as every event
 * under it; and the one the filter holds, should the trail have no words
 * for it.
 */
const eventItems = (chosen: string | undefined): ComboboxItems => {
  const byType = new Map<AuditEventType | null, ComboboxItem[]>();
  const families: ComboboxItem[] = [];
  const listed = new Set<string>();
  for (const { action, text } of actionWordList) {
    if (!listed.has(action)) {
      listed.add(action);
      if (isActionFamily(action)) {
        families.push({
          value: action,
          label: eventLabel(action),
          description: i18n._(text),
        });
      } else {
        const type = auditEventTypeOf({ action, detail: {} });
        byType.set(type, [
          ...(byType.get(type) ?? []),
          { value: action, label: i18n._(text), description: action },
        ]);
      }
    }
  }
  const groups: ComboboxItems = [...byType]
    .filter(([type]) => type !== null)
    .map(([type, items]) => ({
      type: "group" as const,
      label: type === null ? "" : i18n._(typeLabels[type]),
      items,
    }));
  const rest = byType.get(null) ?? [];
  const several: ComboboxItems =
    families.length === 0
      ? []
      : [
          {
            type: "group" as const,
            label: i18n._(msg`Several kinds of event at once`),
            items: families,
          },
        ];
  const own =
    chosen === undefined || listed.has(chosen)
      ? []
      : [{ value: chosen, label: eventLabel(chosen), description: chosen }];
  return [...own, ...groups, ...rest, ...several];
};

/** The event: what it did, found by its words or its action. */
const EventFilter = ({ search }: { search: LogSearch }) => {
  const { t } = useLingui();
  const refilter = useRefilter(search);
  return (
    <Combobox
      aria-label={t`Event`}
      items={eventItems(search.action)}
      onValueChange={(action) => {
        refilter({ action: action ?? undefined });
      }}
      placeholder={t`Any event`}
      size="sm"
      style={styles.event}
      triggerLabel={t`Show the events`}
      value={search.action ?? null}
    />
  );
};

/** The archive, where retention moved older events, searched in place of the log. */
const ArchiveSwitch = ({ search }: { search: LogSearch }) => {
  const { t } = useLingui();
  const refilter = useRefilter(search);
  return (
    <Field orientation="horizontal">
      <Switch
        checked={search.archive === true}
        onCheckedChange={(archive: boolean) => {
          refilter({ archive: archive ? true : undefined });
        }}
      />
      <FieldLabel>{t`Search the archive`}</FieldLabel>
    </Field>
  );
};

/** One filter set, as a chip says it, and how to take it away. */
interface SetFilter {
  id: string;
  label: string;
  clear: Partial<LogSearch>;
}

/** Each filter `search` sets, in words, in the bar's order. */
const useSetFilters = () => {
  const { t } = useLingui();
  return (search: LogSearch, directory: Directory): SetFilter[] => {
    const set: SetFilter[] = [];
    if (search.actor !== undefined) {
      const name = directory.people.get(search.actor) ?? search.actor;
      set.push({
        id: "actor",
        label: t`Person or ID: ${name}`,
        clear: { actor: undefined },
      });
    }
    if (search.since !== undefined) {
      set.push({
        id: "since",
        label: i18n._(periodWords[search.since]),
        clear: { since: undefined },
      });
    }
    if (search.from !== undefined || search.to !== undefined) {
      const start = search.from === undefined ? "…" : formatDay(search.from);
      const end = search.to === undefined ? "…" : formatDay(search.to);
      set.push({
        id: "dates",
        label: t`${start} to ${end}`,
        clear: { from: undefined, to: undefined },
      });
    }
    if (search.type !== undefined) {
      const type = i18n._(typeLabels[search.type]);
      set.push({
        id: "type",
        label: t`Type: ${type}`,
        clear: { type: undefined },
      });
    }
    if (search.by !== undefined) {
      const kind = i18n._(kindWords[search.by]);
      set.push({
        id: "by",
        label: t`Done by: ${kind}`,
        clear: { by: undefined },
      });
    }
    if (search.action !== undefined) {
      const { action } = search;
      const event = eventLabel(action);
      set.push({
        id: "action",
        // A family says it finds every event under it, as its export holds.
        label: isActionFamily(action)
          ? t`Events: every ${action} event`
          : t`Event: ${event}`,
        clear: { action: undefined },
      });
    }
    if (search.target !== undefined) {
      const { target } = search;
      set.push({
        id: "target",
        label: t`About: ${target}`,
        clear: { target: undefined },
      });
    }
    if (search.archive === true) {
      set.push({
        id: "archive",
        label: t`In the archive`,
        clear: { archive: undefined },
      });
    }
    return set;
  };
};

/** The filters set, a chip each to take one away, and Clear all; nothing while none is. */
const SetFilterChips = ({
  search,
  directory,
}: {
  search: LogSearch;
  directory: Directory;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const refilter = useRefilter(search);
  const set = useSetFilters()(search, directory);
  if (set.length === 0) {
    return null;
  }
  return (
    <div {...stylex.props(styles.chips)}>
      {set.map((filter) => (
        <Badge
          key={filter.id}
          onRemove={() => {
            refilter(filter.clear);
          }}
          variant="secondary"
        >
          {filter.label}
        </Badge>
      ))}
      <Button
        onClick={() => {
          void navigate({ to: "/settings/audit", search: logSearchOf({}) });
        }}
        size="xs"
        variant="ghost"
      >
        {t`Clear all`}
      </Button>
    </div>
  );
};

/**
 * Export: a dialog that says what the export will hold (every event the
 * filters match, oldest first, the archive too where it is searched) and
 * in which form, then downloads it. Core records the export before it
 * sends anything, and checks the session again as it reads each page.
 */
const LogExport = ({
  search,
  filter,
  directory,
}: {
  search: LogSearch;
  filter: LogFilter;
  directory: Directory;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<AuditExportFormat>("csv");
  const archive = search.archive === true;
  const set = useSetFilters()(search, directory).filter(
    ({ id }) => id !== "archive"
  );
  const most = formatNumber(auditExportMaxRecords);
  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Icon icon={DownloadIcon} />
          {t`Export`}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Export the audit trail`}</DialogTitle>
          <DialogDescription>
            {t`Every event the filters match, oldest first, to keep as evidence for an audit or an investigation.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <section {...stylex.props(styles.section)}>
            <h3 {...stylex.props(styles.sectionTitle)}>{t`What it holds`}</h3>
            {set.length === 0 ? (
              <Text color="muted" size="sm">
                {archive
                  ? t`Every event, the archived ones included.`
                  : t`Every event in the trail.`}
              </Text>
            ) : (
              <>
                <div {...stylex.props(styles.scope)}>
                  {set.map(({ id, label }) => (
                    <Badge key={id} variant="outline">
                      {label}
                    </Badge>
                  ))}
                </div>
                {archive ? (
                  <Text color="muted" size="sm">
                    {t`The archived events that match are included.`}
                  </Text>
                ) : null}
              </>
            )}
          </section>
          <section {...stylex.props(styles.section)}>
            <h3 {...stylex.props(styles.sectionTitle)}>{t`Format`}</h3>
            <RadioGroup
              aria-label={t`Format`}
              onValueChange={(value) => {
                setFormat(value === "json" ? "json" : "csv");
              }}
              value={format}
            >
              <div {...stylex.props(styles.formats)}>
                <Field orientation="horizontal">
                  <RadioGroupItem value="csv" />
                  <FieldContent>
                    <FieldLabel>{t`CSV, for a spreadsheet`}</FieldLabel>
                    <FieldDescription>
                      {t`A row per event: when, what, who for whom, what it was about, and its place and hash in the chain.`}
                    </FieldDescription>
                  </FieldContent>
                </Field>
                <Field orientation="horizontal">
                  <RadioGroupItem value="json" />
                  <FieldContent>
                    <FieldLabel>{t`JSON, as evidence`}</FieldLabel>
                    <FieldDescription>
                      {t`Each event exactly as stored and hashed, with the chain's head, a check of every record and the last full verification.`}
                    </FieldDescription>
                  </FieldContent>
                </Field>
              </div>
            </RadioGroup>
            {format === "json" ? (
              // What the filters don't narrow (core's `AuditApi.export`):
              // the calls of unknown outcome as the export ends, and the
              // filter as core ran it, which names staff accounts by ID.
              <Text size="sm">
                {search.by === "staff"
                  ? t`Whatever the filters, a JSON file also lists everyone's calls whose outcome is unknown as it ends, up to 1,000: whose each is, the connection, what it did and when. It also lists the user IDs of the Grasp staff accounts here, which the filter found their events by. For only the events the filters match, choose CSV.`
                  : t`Whatever the filters, a JSON file also lists everyone's calls whose outcome is unknown as it ends, up to 1,000: whose each is, the connection, what it did and when. For only the events the filters match, choose CSV.`}
              </Text>
            ) : null}
          </section>
          <Text color="muted" size="sm">
            {t`Holds up to ${most} events. Grasp records each export in the audit trail.`}
          </Text>
        </DialogBody>
        <DialogFooter>
          <DialogClose variant="outline">{t`Cancel`}</DialogClose>
          <Button
            size="sm"
            onClick={() => {
              // Core sends it as a file to save: the page stays.
              window.location.assign(exportHref(filter, format, archive));
              setOpen(false);
            }}
          >
            <Icon icon={DownloadIcon} />
            {t`Download`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** The bar over the events: the filters, each applied as it's chosen, and Export at the end; the filters set under it. */
export const LogBar = ({
  search,
  directory,
  filter,
}: {
  search: LogSearch;
  directory: Directory;
  filter: LogFilter;
}) => (
  <>
    <div {...stylex.props(styles.bar)}>
      <LogSearchField directory={directory} search={search} />
      <WhenFilter search={search} />
      <TypeFilter search={search} />
      <ByFilter search={search} />
      <EventFilter search={search} />
      <span {...stylex.props(styles.end)}>
        <ArchiveSwitch search={search} />
        <LogExport directory={directory} filter={filter} search={search} />
      </span>
    </div>
    <SetFilterChips directory={directory} search={search} />
  </>
);

/**
 * When an entry was received, to the second, as the page's language
 * writes it: "3 Oct, 14:05:09", with its year where it isn't this one.
 */
const entryTime = (iso: string): string => {
  const at = new Date(iso);
  return new Intl.DateTimeFormat(i18n.locale, {
    day: "numeric",
    month: "short",
    ...(at.getFullYear() === new Date().getFullYear()
      ? {}
      : { year: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(at);
};

/** Who did it: a person's face, or their kind's icon, before the name. */
const EntryWho = ({
  record,
  directory,
}: {
  record: AuditRecord;
  directory: Directory;
}) => {
  const { event } = record;
  if (event === null) {
    return <span>–</span>;
  }
  const { actor } = event;
  const { label } = actorOf(actor, directory);
  const face =
    actor.type === "person" || actor.type === "staff"
      ? personName(directory, actor.userId)
      : undefined;
  return (
    <span {...stylex.props(styles.who)}>
      {face === undefined ? (
        <span {...stylex.props(styles.kind)}>
          <Icon icon={actorIcon(actor)} />
        </span>
      ) : (
        <Avatar name={face} size="xs">
          <AvatarFallback />
        </Avatar>
      )}
      <span>{label}</span>
    </span>
  );
};

/** How many events a page shows. */
const pageSize = 25;

/** The words the columns say, translated where they are made. */
interface EventColumnWords {
  when: string;
  event: string;
  by: string;
  type: string;
  notVerified: string;
  untyped: string;
}

/**
 * The events table's columns, as Data table takes them: when (the row's
 * press area, which opens its details), what (with a mark where it didn't
 * verify), by whom, and its type.
 */
const columns = ({
  directory,
  words,
}: {
  directory: Directory;
  words: EventColumnWords;
}): DataTableColumn<AuditRecord>[] => [
  {
    id: "when",
    header: words.when,
    value: (record) => record.receivedAt,
    text: (record) => entryTime(record.receivedAt),
    cell: (record) => (
      <span {...stylex.props(styles.figures)}>
        {entryTime(record.receivedAt)}
      </span>
    ),
  },
  {
    id: "event",
    header: words.event,
    value: (record) => entryWords(record.event),
    cell: (record) => (
      <span {...stylex.props(styles.what)}>
        {entryWords(record.event)}
        {record.verified ? null : (
          <Badge size="sm" variant="warning">
            {words.notVerified}
          </Badge>
        )}
      </span>
    ),
  },
  {
    id: "by",
    header: words.by,
    value: (record) =>
      record.event === null ? "" : actorOf(record.event.actor, directory).label,
    cell: (record) => <EntryWho directory={directory} record={record} />,
  },
  {
    id: "type",
    header: words.type,
    value: (record) =>
      record.type === null ? words.untyped : i18n._(typeLabels[record.type]),
    hideBelow: "sm",
    // Words, not a badge: nothing in the row looks pressable but the row.
    cell: (record) => (
      <Text as="span" color="muted" size="sm">
        {record.type === null ? words.untyped : i18n._(typeLabels[record.type])}
      </Text>
    ),
  },
];

/**
 * The open event's details, in a sheet over the trail: Escape, the shade
 * or its close button shuts it, and focus goes back to the row that opened
 * it. Newer and Older step to the next event on the page without closing.
 */
const EventSheet = ({
  records,
  open,
  shown,
  directory,
  onShow,
  onClose,
}: {
  records: readonly AuditRecord[];
  /** The event whose details show, kept while the sheet slides out. */
  open: AuditRecord | undefined;
  shown: boolean;
  directory: Directory;
  onShow: (record: AuditRecord) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const at =
    open === undefined ? -1 : records.findIndex(({ seq }) => seq === open.seq);
  const newer = records[at - 1];
  const older = at === -1 ? undefined : records[at + 1];
  return (
    <Sheet
      onOpenChange={(next: boolean) => {
        if (!next) {
          onClose();
        }
      }}
      open={shown}
    >
      <SheetContent
        aria-label={t`Event details`}
        showCloseButton={false}
        size="lg"
      >
        {open === undefined ? null : (
          <EventInspector
            directory={directory}
            framed={false}
            onClose={onClose}
            onNewer={
              newer === undefined
                ? undefined
                : () => {
                    onShow(newer);
                  }
            }
            onOlder={
              older === undefined
                ? undefined
                : () => {
                    onShow(older);
                  }
            }
            record={open}
          />
        )}
      </SheetContent>
    </Sheet>
  );
};

/**
 * The events that match, newest first, 25 a page with Newer and Older:
 * the first of core's pages as the page read it, then each older one asked
 * for once Older reaches past what is here, with the filter the page read
 * with. Keyed by the filters and the first page where it's used, so every
 * new read starts from its own first page. A press anywhere on a row opens
 * its details in a sheet over the trail.
 */
export const LogRecords = ({
  first,
  search,
  filter,
  directory,
}: {
  first: AuditPage;
  search: LogSearch;
  filter: LogFilter;
  directory: Directory;
}) => {
  const [older, setOlder] = useState<AuditRecord[]>([]);
  const [next, setNext] = useState(first.next);
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState<AuditRecord>();
  const [shownOpen, setShownOpen] = useState(false);
  const { busy, failure, run } = useCoreAction();
  const { t } = useLingui();
  const records = [...first.records, ...older];
  const shown = records.slice(at * pageSize, (at + 1) * pageSize);
  // Whether a page lies past this one: one here already, or more in core.
  const hasOlder = records.length > (at + 1) * pageSize || next !== null;
  const archive = search.archive === true;
  const show = (record: AuditRecord): void => {
    setOpen(record);
    setShownOpen(true);
  };
  const goOlder = async (): Promise<void> => {
    // Core's pages hold what it holds (fewer than 25 may match): read on
    // until there is a page past this one, or core has no more. What comes
    // meanwhile fills this page.
    let count = records.length;
    let cursor = next;
    const read: AuditRecord[] = [];
    while (count <= (at + 1) * pageSize && cursor !== null) {
      const before = cursor;
      // oxlint-disable-next-line no-await-in-loop -- one page after the other, by design
      const page = await run(
        async ({ audit }) =>
          archive
            ? await audit.searchArchive(filter, before)
            : await audit.search(filter, before),
        undefined,
        { repeatable: true }
      );
      if (page === undefined) {
        break;
      }
      read.push(...page.records);
      count += page.records.length;
      cursor = page.next;
    }
    setOlder((kept) => [...kept, ...read]);
    setNext(cursor);
    if (count > (at + 1) * pageSize) {
      setAt(at + 1);
    }
  };
  if (records.length === 0) {
    return (
      <div {...stylex.props(styles.empty)}>
        <Text color="muted" size="sm">
          {next === null
            ? t`No events match.`
            : t`No events match in the latest stretch of the log.`}
        </Text>
        {/* Each read searches one stretch: older ones may still match. */}
        {next === null ? null : (
          <Button
            disabled={busy}
            onClick={() => {
              void goOlder();
            }}
            size="sm"
            variant="ghost"
          >
            {busy ? t`Loading…` : t`Older`}
          </Button>
        )}
        {failure === undefined ? null : (
          <RowAlert variant="destructive">{failure}</RowAlert>
        )}
      </div>
    );
  }
  // A missing name is not evidence of deletion.
  const deletedTeammates = new Set<string>();
  for (const { event, verified } of records) {
    if (
      verified &&
      event?.action === "teammate.erased" &&
      event.target?.type === "teammate"
    ) {
      deletedTeammates.add(event.target.id);
    }
  }
  const actors = { ...directory, deletedTeammates };
  const eventColumns = columns({
    directory: actors,
    words: {
      when: t`When`,
      event: t`Event`,
      by: t`By`,
      type: t`Type`,
      notVerified: t`Not verified`,
      untyped: t`Other`,
    },
  });
  const firstShown = at * pageSize + 1;
  const lastShown = at * pageSize + shown.length;
  return (
    <>
      {/* One page of the log at a time: Newer and Older below page through core's. */}
      <DataTable
        aria-label={archive ? t`Archived events` : t`Events`}
        columns={eventColumns}
        density="compact"
        getRowId={(record) => String(record.seq)}
        isRowActive={(record) => shownOpen && record.seq === open?.seq}
        onRowClick={show}
        rows={shown}
      />
      <nav aria-label={t`Pages of events`} {...stylex.props(styles.pager)}>
        <Text color="muted" size="sm">
          {t`${firstShown}–${lastShown}`}
        </Text>
        <Button
          disabled={at === 0}
          onClick={() => {
            setAt(at - 1);
          }}
          size="sm"
          variant="ghost"
        >
          {t`Newer`}
        </Button>
        <Button
          disabled={!hasOlder || busy}
          onClick={() => {
            void goOlder();
          }}
          size="sm"
          variant="ghost"
        >
          {busy ? t`Loading…` : t`Older`}
        </Button>
      </nav>
      {failure === undefined ? null : (
        <RowAlert variant="destructive">{failure}</RowAlert>
      )}
      <EventSheet
        directory={actors}
        onClose={() => {
          setShownOpen(false);
        }}
        onShow={show}
        open={open}
        records={shown}
        shown={shownOpen}
      />
    </>
  );
};
