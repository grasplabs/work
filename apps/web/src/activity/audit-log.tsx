import type { AuditActor, AuditEvent } from "@grasp-os/shared/audit";
import {
  auditExportPath,
  auditEventTypeSchema,
} from "@grasp-os/shared/audit-log";
import type {
  AuditExportFormat,
  AuditFilter,
  AuditPage,
  AuditRecord,
} from "@grasp-os/shared/audit-log";
import { chatPlatformName } from "@grasp-os/shared/chat";
import { identifierMaxLength } from "@grasp-os/shared/ids";
import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { DataTable } from "@grasp-os/ui/components/data-table";
import type { DataTableColumn } from "@grasp-os/ui/components/data-table";
import { DatePicker } from "@grasp-os/ui/components/date-picker";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  InputGroup,
  InputGroupClear,
  InputGroupInput,
  InputGroupAddon,
} from "@grasp-os/ui/components/input-group";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverFooter,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
} from "@grasp-os/ui/components/select";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import {
  AppWindowIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleUserIcon,
  DownloadIcon,
  Icon,
  SearchIcon,
  ServerIcon,
  SlidersHorizontalIcon,
  WandSparklesIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { i18n } from "@lingui/core";
import { msg, ph, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import type { Session } from "../core.ts";
import {
  agentName,
  appName,
  listedOrNone,
  personName,
  readDirectory,
} from "../directory.ts";
import type { Directory } from "../directory.ts";
import { RowAlert } from "../settings/section.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { actionWords, detailWords } from "./audit-words.ts";
import { logSearchOf } from "./log-search.ts";
import type { LogSearch } from "./log-search.ts";
import { typeLabels } from "./type-labels.ts";

// The audit log, for admins, on Grasp UI: its events newest first in a
// Data table, 25 a page, narrowed by the filters in the page's address.
// Over the table, the Data table's own kind of bar: one search (a person
// by name, or any ID), one Filters control that holds the rest (type,
// dates, action, what it was about, and the archive in place of the log),
// and Export at the end. Each event's details open beside the table
// (audit-event.tsx). Core records every search and export in the log
// itself.

/** Midnight starting `day`, `days` later, in the viewer's time zone. */
const midnight = (day: string, days = 0): string => {
  const date = new Date(`${day}T00:00`);
  date.setDate(date.getDate() + days);
  return date.toISOString();
};

/** The filters as core takes them: `to` up to the end of its day. */
export const auditFilterOf = ({
  type,
  action,
  actor,
  staff,
  target,
  from,
  to,
}: LogSearch): AuditFilter => ({
  type,
  action,
  actorId: actor,
  actorType: staff === undefined ? undefined : "staff",
  targetId: target,
  from: from === undefined ? undefined : midnight(from),
  to: to === undefined ? undefined : midnight(to, 1),
});

/** The first page of events that match, with the names to show. */
interface LogPage {
  page: AuditPage;
  directory: Directory;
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
    directory: {
      ...directory,
      agents: new Map(agents.map(({ id, name }) => [id, name])),
    },
  };
};

/**
 * Where the browser downloads what `search` matches as `format`: core's
 * export route, which it writes to disk as it arrives, however long.
 */
const exportHref = (
  search: LogSearch,
  format: AuditExportFormat,
  archive = false
): string => {
  const params = new URLSearchParams();
  params.set("format", format);
  if (archive) {
    // With what retention archived, in the chain's order (`AuditApi.export`).
    params.set("archive", "1");
  }
  for (const [name, value] of Object.entries(auditFilterOf(search) ?? {})) {
    if (typeof value === "string") {
      params.set(name, value);
    }
  }
  return `${auditExportPath}?${params.toString()}`;
};

const anyType = "any";

/** The types to filter by, in the page's language. */
const typeItems = (): { label: string; value: string }[] => [
  { label: i18n._(msg`Any type`), value: anyType },
  ...auditEventTypeSchema.options.map((type) => ({
    label: i18n._(typeLabels[type]),
    value: type,
  })),
];

const styles = stylex.create({
  // The bar over the table, as the Data table's own: the search, then
  // Filters, then Export at the end; it wraps on a phone.
  bar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["3"],
    paddingInline: space.tableCellInline,
    paddingBlock: space["3"],
  },
  search: { flexGrow: 1, maxWidth: "20rem", minWidth: "12rem" },
  end: { marginInlineStart: "auto" },
  filters: { display: "grid", gap: space["4"] },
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
  event: {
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
});

/** The filters as the Filters control holds them while they are set. */
interface Shown {
  type: string;
  action: string;
  target: string;
  from: string | undefined;
  to: string | undefined;
  staff: boolean;
  archive: boolean;
}

/** The filters as the address has them, ready to set. */
const shownOf = (search: LogSearch): Shown => ({
  type: search.type ?? anyType,
  action: search.action ?? "",
  target: search.target ?? "",
  from: search.from,
  to: search.to,
  staff: search.staff === true,
  archive: search.archive === true,
});

/** How many of the Filters control's filters the address sets. */
const filtersSet = (search: LogSearch): number =>
  [
    search.type,
    search.from ?? search.to,
    search.action,
    search.target,
    search.staff,
    search.archive,
  ].filter((value) => value !== undefined).length;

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
  const navigate = useNavigate();
  const known =
    search.actor === undefined ? undefined : directory.people.get(search.actor);
  const [text, setText] = useState(known ?? search.actor ?? "");
  const go = (next: string): void => {
    void navigate({
      to: "/settings/audit",
      search: logSearchOf({ ...search, actor: actorFor(next, directory) }),
    });
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        go(text);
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
              go("");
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
 * Filters: the type, the dates, Grasp staff alone and the archive in
 * place of the log, set together and shown at once; its trigger counts
 * those set. The action and what an event was about are set from an
 * event's details, and show here while they are set, to change or clear.
 */
const LogFiltersControl = ({ search }: { search: LogSearch }) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const [shown, setShown] = useState<Shown>(() => shownOf(search));
  const set = filtersSet(search);
  const period: [string, string] | null =
    shown.from === undefined || shown.to === undefined
      ? null
      : [shown.from, shown.to];
  const show = (next?: Shown): void => {
    void navigate({
      to: "/settings/audit",
      search: logSearchOf(
        next === undefined
          ? { actor: search.actor }
          : {
              actor: search.actor,
              type: next.type === anyType ? undefined : next.type,
              action: next.action,
              target: next.target,
              from: next.from,
              to: next.to,
              staff: next.staff ? true : undefined,
              archive: next.archive ? true : undefined,
            }
      ),
    });
  };
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) {
          setShown(shownOf(search));
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline">
          <Icon icon={SlidersHorizontalIcon} />
          {set === 0
            ? t`Filters`
            : t`${plural(set, { one: "Filters, # set", other: "Filters, # set" })}`}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start">
        <div {...stylex.props(styles.filters)}>
          <Field name="type">
            <FieldLabel>{t`Type`}</FieldLabel>
            <Select
              items={typeItems()}
              onValueChange={(type) => {
                setShown({ ...shown, type: type ?? anyType });
              }}
              value={shown.type}
            >
              <SelectTrigger size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent />
            </Select>
          </Field>
          <Field name="when">
            <FieldLabel>{t`When`}</FieldLabel>
            <DatePicker
              mode="range"
              numberOfMonths={2}
              presets
              onValueChange={(range) => {
                setShown({ ...shown, from: range?.[0], to: range?.[1] });
              }}
              size="sm"
              triggerLabel={t`Choose dates`}
              value={period}
            />
          </Field>
          {/* Set from an event's details ("Find similar"): shown only while set. */}
          {search.action === undefined ? null : (
            <Field name="action">
              <FieldLabel>{t`Action`}</FieldLabel>
              <Input
                maxLength={identifierMaxLength}
                onValueChange={(action: string) => {
                  setShown({ ...shown, action });
                }}
                size="sm"
                value={shown.action}
              />
            </Field>
          )}
          {/* Set from an event's details ("Events about this"): shown only while set. */}
          {search.target === undefined ? null : (
            <Field name="target">
              <FieldLabel>{t`About, by ID`}</FieldLabel>
              <Input
                maxLength={identifierMaxLength}
                onValueChange={(target: string) => {
                  setShown({ ...shown, target });
                }}
                size="sm"
                value={shown.target}
              />
            </Field>
          )}
          <Field orientation="horizontal">
            <FieldLabel>{t`Only Grasp staff`}</FieldLabel>
            <Switch
              checked={shown.staff}
              onCheckedChange={(staff: boolean) => {
                setShown({ ...shown, staff });
              }}
            />
          </Field>
          <Field orientation="horizontal">
            <FieldLabel>{t`Search the archive`}</FieldLabel>
            <Switch
              checked={shown.archive}
              onCheckedChange={(archive: boolean) => {
                setShown({ ...shown, archive });
              }}
            />
          </Field>
        </div>
        <PopoverFooter>
          <PopoverClose asChild>
            <Button
              errorText={t`Not cleared`}
              onClick={() => {
                show();
              }}
              size="sm"
              variant="ghost"
            >
              {t`Clear`}
            </Button>
          </PopoverClose>
          <PopoverClose asChild>
            <Button
              errorText={t`Not shown`}
              onClick={() => {
                show(shown);
              }}
              size="sm"
            >
              {t`Show events`}
            </Button>
          </PopoverClose>
        </PopoverFooter>
      </PopoverContent>
    </Popover>
  );
};

/**
 * Everything the filters match, oldest first, as a download: CSV or JSON,
 * the formats core writes it in, with the archive where the filters search
 * it. Core records the export before it sends anything, and checks the
 * session again as it reads each page.
 */
const LogExport = ({ search }: { search: LogSearch }) => {
  const { t } = useLingui();
  const archive = search.archive === true;
  const download = (format: AuditExportFormat) => () => {
    // Core sends it as a file to save: the page stays.
    window.location.assign(exportHref(search, format, archive));
  };
  return (
    <span {...stylex.props(styles.end)}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline">
            <Icon icon={DownloadIcon} />
            {t`Export`}
            <Icon icon={ChevronDownIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={download("csv")}>
            {archive ? t`CSV, with the archive` : t`CSV`}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={download("json")}>
            {archive ? t`JSON, with the archive` : t`JSON`}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
};

/** The bar over the events: the search, Filters, and Export at the end. */
export const LogBar = ({
  search,
  directory,
}: {
  search: LogSearch;
  directory: Directory;
}) => (
  <div {...stylex.props(styles.bar)}>
    <LogSearchField directory={directory} search={search} />
    <LogFiltersControl search={search} />
    <LogExport search={search} />
  </div>
);

/** Who did it, by name where the page knows it, and the ID to filter by. */
export const actorOf = (
  actor: AuditActor,
  directory: Directory
): { label: string; id?: string } => {
  if (actor.type === "person") {
    const name = personName(directory, actor.userId);
    if (actor.via !== undefined) {
      const app = chatPlatformName(actor.via);
      return { label: i18n._(msg`${name}, in ${app}`), id: actor.userId };
    }
    return { label: name, id: actor.userId };
  }
  if (actor.type === "staff") {
    const name = personName(directory, actor.userId);
    return { label: i18n._(msg`${name} (Grasp staff)`), id: actor.userId };
  }
  if (actor.type === "agent") {
    const { agentId } = actor;
    // Its name where the page read it; "Agent <id>" where it didn't.
    const agent =
      directory.agents?.has(agentId) === true
        ? agentName(directory, agentId)
        : i18n._(msg`Agent ${agentId}`);
    const person = personName(directory, actor.onBehalfOf);
    if (actor.via !== undefined) {
      const app = chatPlatformName(actor.via);
      return {
        label: i18n._(msg`${agent} for ${person}, in ${app}`),
        id: agentId,
      };
    }
    return {
      label: i18n._(msg`${agent} for ${person}`),
      id: agentId,
    };
  }
  if (actor.type === "app") {
    return {
      label: `${appName(directory, actor.appId)} (${actor.part})`,
      id: actor.appId,
    };
  }
  if (actor.type === "workflow") {
    const app = appName(directory, actor.appId);
    const { workflowId } = actor;
    return {
      label: i18n._(msg`${ph({ app })}: run of ${workflowId}`),
      id: actor.runId,
    };
  }
  // The platform itself: a name, the same in every language.
  return { label: "Grasp" };
};

/**
 * When an entry was received, short, as the page's language writes it:
 * "3 Oct, 14:05", with its year where it isn't this one.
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
  }).format(at);
};

/** What the entry did, in words; the action as recorded where there are none. */
export const entryWords = (
  event: Pick<AuditEvent, "action" | "detail"> | null | undefined
): string => {
  if (event === null || event === undefined) {
    return i18n._(msg`Unreadable event`);
  }
  const text = actionWords(event.action);
  return (
    detailWords(event) ?? (text === undefined ? event.action : i18n._(text))
  );
};

/** The icon for who did it, where they have no face: an agent, an App, a run, Grasp. */
export const actorIcon = (actor: AuditActor): IconData => {
  switch (actor.type) {
    case "agent": {
      return WandSparklesIcon;
    }
    case "app": {
      return AppWindowIcon;
    }
    case "workflow": {
      return WorkflowIcon;
    }
    case "system": {
      return ServerIcon;
    }
    case "person":
    case "staff": {
      return CircleUserIcon;
    }
    default: {
      return actor satisfies never;
    }
  }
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
  details: string;
  notVerified: string;
  detailsOf: (seq: number) => string;
}

/** What kind of event it is (a read, an action, a decision…): words, not a badge, so nothing in the row looks pressable but its button. */
const typeColumn = (header: string): DataTableColumn<AuditRecord> => ({
  id: "type",
  header,
  value: (record) => record.type ?? "",
  cell: (record) =>
    record.type === null ? (
      "–"
    ) : (
      <Text as="span" color="muted" size="sm">
        {i18n._(typeLabels[record.type])}
      </Text>
    ),
});

/**
 * The events table's columns, as Data table takes them: when, what (with
 * a mark where it didn't verify), by whom, its type, and a way to its
 * details.
 */
const columns = ({
  directory,
  onDetails,
  withType,
  words,
}: {
  directory: Directory;
  onDetails: (record: AuditRecord) => void;
  /** Without it while the details stand beside the table, which say the type. */
  withType: boolean;
  words: EventColumnWords;
}): DataTableColumn<AuditRecord>[] => [
  {
    id: "when",
    header: words.when,
    value: (record) => record.receivedAt,
    cell: (record) => entryTime(record.receivedAt),
  },
  {
    id: "event",
    header: words.event,
    value: (record) => record.event?.action ?? "",
    cell: (record) => (
      <span {...stylex.props(styles.event)}>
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
    value: (record) => record.event?.actor.type ?? "",
    cell: (record) => <EntryWho directory={directory} record={record} />,
  },
  ...(withType ? [typeColumn(words.type)] : []),
  {
    id: "details",
    header: words.details,
    align: "end",
    control: true,
    value: () => "",
    cell: (record) => (
      <Button
        aria-label={words.detailsOf(record.seq)}
        onClick={() => {
          onDetails(record);
        }}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={ChevronRightIcon} />
      </Button>
    ),
  },
];

/**
 * The events that match, newest first, 25 a page with Newer and Older:
 * the first of core's pages as the page read it, then each older one asked
 * for once Older reaches past what is here. Keyed by the filters and the
 * first page where it's used, so every new read starts from its own first
 * page. An event's details open beside the table (`onDetails`).
 */
export const LogRecords = ({
  first,
  search,
  directory,
  onDetails,
  beside = false,
}: {
  first: AuditPage;
  search: LogSearch;
  directory: Directory;
  onDetails: (record: AuditRecord) => void;
  /** The details stand beside the table, so it leaves out what they say. */
  beside?: boolean;
}) => {
  const [older, setOlder] = useState<AuditRecord[]>([]);
  const [next, setNext] = useState(first.next);
  const [at, setAt] = useState(0);
  const { busy, failure, run } = useCoreAction();
  const { t } = useLingui();
  const records = [...first.records, ...older];
  const shown = records.slice(at * pageSize, (at + 1) * pageSize);
  // Whether a page lies past this one: one here already, or more in core.
  const hasOlder = records.length > (at + 1) * pageSize || next !== null;
  const archive = search.archive === true;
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
            ? await audit.searchArchive(auditFilterOf(search), before)
            : await audit.search(auditFilterOf(search), before),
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
  const eventColumns = columns({
    directory,
    onDetails,
    withType: !beside,
    words: {
      when: t`When`,
      event: t`Event`,
      by: t`By`,
      type: t`Type`,
      details: t`Details`,
      notVerified: t`Not verified`,
      detailsOf: (seq) => t`Details of event ${seq}`,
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
    </>
  );
};
