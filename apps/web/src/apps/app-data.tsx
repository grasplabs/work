import { appDataErrors } from "@grasp-os/shared/app-data";
import type {
  AppDataImportPreview,
  AppDataImportResult,
  AppDataRecord,
  AppDataTable,
  RecordChange,
} from "@grasp-os/shared/app-data";
import type { AuditActor } from "@grasp-os/shared/audit";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { DataTable } from "@grasp-os/ui/components/data-table";
import type { DataTableColumn } from "@grasp-os/ui/components/data-table";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { FileUpload } from "@grasp-os/ui/components/file-upload";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@grasp-os/ui/components/sheet";
import { tableVars } from "@grasp-os/ui/components/table.stylex";
import { Text } from "@grasp-os/ui/components/text";
import {
  DatabaseIcon,
  DownloadIcon,
  EllipsisIcon,
  Icon,
  SearchIcon,
  UploadIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";

import { downloadCsv } from "../csv.ts";
import { readPeople } from "../directory.ts";
import { formatDateTime, formatList, valueText } from "../format.ts";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { useCoreAction } from "../use-core-action.ts";

// An App's data, for its builders and the admins (core's apps/data.ts):
// pick a table, page through its records, open one to read its fields and
// its change history, export a table as CSV and import CSV rows into one.
// Reading only, but for an import, which core checks row by row and lands
// whole or not at all.

// Damsko has no token for a toolbar field's measure: the find-by-ID
// field is as wide as the old grid's bar had it.
const BAR_FIELD = "14rem";

/**
 * A record by what people call it: its `title` or `name` field where it
 * has one as text, else the end of its ID, as the table shows it.
 */
const recordName = (record: {
  id: string;
  fields: Record<string, unknown>;
}): string => {
  for (const field of ["title", "name"]) {
    const value = record.fields[field];
    if (typeof value === "string" && value.trim() !== "") {
      return value;
    }
  }
  return `…${record.id.slice(-6)}`;
};

const styles = stylex.create({
  // The live tables fill the canvas edge to edge: the pills, in from its
  // edges as the bar under them is, then the chosen one's records.
  tables: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  tabs: {
    flexShrink: 0,
    marginBlockStart: space[3],
    marginInline: space[4],
  },
  panel: { display: "flex", flexGrow: 1, minHeight: 0 },
  empty: { flexGrow: 1 },
  // The records: their bar, what a read ran into, then the table, which
  // scrolls on its own while the bar stays.
  records: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  // In from the edges as far as the table's own cells, so its controls
  // stand over the first column's words.
  bar: {
    display: "flex",
    flexShrink: 0,
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[2],
    paddingBlock: space[3],
    paddingInline: space.tableCellInline,
    borderBottomStyle: "solid",
    borderBottomWidth: size.hairline,
    borderBottomColor: colors.border,
  },
  spacer: { flexGrow: 1 },
  barField: { width: BAR_FIELD, maxWidth: "100%" },
  notes: {
    display: "grid",
    flexShrink: 0,
    gap: space[2],
    paddingBlock: space[3],
    paddingInline: space.tableCellInline,
  },
  // The table runs flush to the pane's edges, so its box has no corners.
  grid: {
    flexGrow: 1,
    minHeight: 0,
    overflow: "auto",
    [tableVars.corner]: 0,
  },
  // A record's sheet and a history entry: their parts, one under the other.
  stack: { display: "grid", gap: space[4] },
  entry: { display: "grid", gap: space[2] },
  entryHead: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[2],
  },
  list: {
    display: "grid",
    gap: space[4],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  start: { justifySelf: "start" },
  // The import's columns, each beside the field it lands in.
  mapping: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 2fr)",
    alignItems: "center",
    gap: space[3],
  },
  errors: {
    maxHeight: "12rem",
    overflowY: "auto",
    margin: 0,
    paddingInlineStart: space[4],
  },
});

/**
 * `call`'s answer, or undefined once core says the App's version moved
 * on from the one the page read (`app_data.version_changed`), which
 * `onStale` hears: the page offers a reload rather than an error.
 */
const unlessStale = async <T,>(
  call: () => Promise<T>,
  onStale: () => void
): Promise<T | undefined> => {
  try {
    return await call();
  } catch (error) {
    if (appDataErrors.codeOf(error) === "app_data.version_changed") {
      onStale();
      return undefined;
    }
    throw error;
  }
};

const ops = {
  insert: msg({ message: "Added", context: "a record was added" }),
  update: msg({ message: "Changed", context: "a record's fields changed" }),
  delete: msg({ message: "Deleted", context: "a record was deleted" }),
} as const satisfies Record<RecordChange["op"], unknown>;

const sources = {
  commit: msg({ message: "by the App", context: "a change's source" }),
  cascade: msg({
    message: "with a record it referred to",
    context: "a change's source: deleted with a record it pointed at",
  }),
  import: msg({ message: "by an import", context: "a change's source" }),
} as const satisfies Record<RecordChange["source"], unknown>;

const leftOut = {
  sensitive: msg`Values aren't kept: the table is sensitive.`,
  too_large: msg`Values aren't kept: they were too large.`,
  unread: msg`Values couldn't be loaded.`,
  erased: msg`Values were erased with the person who wrote them.`,
} as const satisfies Record<
  NonNullable<RecordChange["valuesLeftOut"]>,
  unknown
>;

/** Who made a change, as people read it: a person by name, where it is known. */
const actorText = (
  actor: AuditActor,
  people: ReadonlyMap<string, string>
): string => {
  switch (actor.type) {
    case "person":
    case "staff": {
      return (
        people.get(actor.userId) ?? i18n._(msg`Someone in the organization`)
      );
    }
    case "teammate": {
      return i18n._(msg`Soul`);
    }
    case "agent": {
      const person =
        people.get(actor.onBehalfOf) ??
        i18n._(msg`someone in the organization`);
      return i18n._(msg`Agent for ${person}`);
    }
    case "app": {
      const app = actor.appId;
      return i18n._(msg`App ${app}`);
    }
    case "system": {
      return i18n._(msg`Grasp`);
    }
    default: {
      return i18n._(msg`Grasp`);
    }
  }
};

/** A value a change held, or a dash where it held none. */
const heldText = (
  values: Record<string, unknown> | null,
  field: string
): string =>
  values !== null && Object.hasOwn(values, field)
    ? valueText(values[field])
    : "–";

/** One change of a record's history: what, by whom and when, and each field before and after. */
const ChangeItem = ({
  change,
  people,
}: {
  change: RecordChange;
  people: ReadonlyMap<string, string>;
}) => {
  const { t } = useLingui();
  const who = actorText(change.actor, people);
  const when = formatDateTime(change.at);
  const fields = formatList(change.fields);
  return (
    <li {...stylex.props(styles.entry)}>
      <div {...stylex.props(styles.entryHead)}>
        <Badge size="sm">{i18n._(ops[change.op])}</Badge>
        <Text as="span" size="sm" color="muted">
          {i18n._(sources[change.source])}
        </Text>
      </div>
      <Text size="sm">{t`${who}, ${when}`}</Text>
      {change.valuesLeftOut === null ? (
        // Each field it changed, before then after: a list, which a narrow
        // sheet holds whole where a table's columns would be cut off.
        <KeyValueList
          items={change.fields.map((field) => {
            const before = heldText(change.before, field);
            const after = heldText(change.after, field);
            return {
              id: field,
              label: field,
              value: t({
                message: `${before} → ${after}`,
                comment: "A field's value before a change, then after it.",
              }),
            };
          })}
          orientation="horizontal"
        />
      ) : (
        <Text size="sm" color="muted">
          {fields} {i18n._(leftOut[change.valuesLeftOut])}
        </Text>
      )}
    </li>
  );
};

/** A record's change history as read, and reading older changes. */
const RecordHistory = ({
  changes,
  people,
  failure,
  busy,
  onOlder,
}: {
  changes: RecordChange[] | undefined;
  /** People's names by ID, where they could be read. */
  people: ReadonlyMap<string, string>;
  failure: string | undefined;
  busy: boolean;
  onOlder: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  return (
    <section {...stylex.props(styles.stack)}>
      <Heading level={3} size="xs">
        {t`History`}
      </Heading>
      {failure === undefined ? null : (
        <Alert variant="destructive">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}
      {changes?.length === 0 ? (
        <Text size="sm" color="muted">
          {t`No changes are kept for this record.`}
        </Text>
      ) : (
        <ul {...stylex.props(styles.list)}>
          {changes?.map((change) => (
            <ChangeItem change={change} key={change.id} people={people} />
          ))}
        </ul>
      )}
      {onOlder === undefined ? null : (
        <Button
          disabled={busy}
          style={styles.start}
          onClick={onOlder}
          size="sm"
          variant="outline"
        >
          {t`Older changes`}
        </Button>
      )}
    </section>
  );
};

/**
 * Runs `read` after render each time it falls `due`. It begins a moment on,
 * so that an effect taken back at once, as React does in development, reads
 * nothing.
 */
const useReadWhenDue = (due: boolean, read: () => Promise<void>): void => {
  const onDue = useEffectEvent(read);
  useEffect(() => {
    let current = true;
    const begin = async (): Promise<void> => {
      await Promise.resolve();
      if (current) {
        await onDue();
      }
    };
    if (due) {
      void begin();
    }
    return () => {
      current = false;
    };
  }, [due]);
};

/**
 * A record's fields and its change history, in a sheet: the history of
 * the live App's version `version`'s record; none for test data.
 */
const RecordSheet = ({
  app,
  table,
  version,
  record,
  stale,
  onStale,
  onClose,
}: {
  app: string;
  table: string;
  version: number | null;
  record: AppDataRecord;
  stale: boolean;
  onStale: () => void;
  onClose: () => void;
}) => {
  const { busy, failure, run } = useCoreAction();
  const [changes, setChanges] = useState<RecordChange[]>();
  const [next, setNext] = useState<number | null>(null);
  const [people, setPeople] = useState<ReadonlyMap<string, string>>(new Map());
  const load = async (before: number | null) => {
    if (version === null) {
      return;
    }
    const read = await run(
      async (session) =>
        await Promise.all([
          unlessStale(
            async () =>
              await session.apps.data.history(
                app,
                table,
                version,
                record.id,
                before
              ),
            onStale
          ),
          // Names for whoever made a change, once: none where they can't be listed.
          before === null ? readPeople(session) : undefined,
        ]),
      undefined,
      { repeatable: true }
    );
    const [page, named] = read ?? [];
    if (named !== undefined) {
      setPeople(named);
    }
    if (page !== undefined) {
      setChanges([
        ...(before === null ? [] : (changes ?? [])),
        ...page.changes,
      ]);
      setNext(page.next);
    }
  };
  const first =
    version !== null &&
    changes === undefined &&
    !busy &&
    failure === undefined &&
    !stale;
  useReadWhenDue(first, async () => {
    await load(null);
  });
  const shown = recordName(record);
  return (
    <Sheet
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      open
    >
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{shown}</SheetTitle>
          <SheetDescription>
            {formatDateTime(record.updatedAt)}
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          <div {...stylex.props(styles.stack)}>
            <KeyValueList
              items={Object.entries(record.fields).map(([field, value]) => ({
                id: field,
                label: field,
                value: valueText(value),
              }))}
            />
            {version === null ? null : (
              <RecordHistory
                busy={busy || first}
                changes={changes}
                people={people}
                failure={failure}
                onOlder={
                  next === null
                    ? undefined
                    : () => {
                        void load(next);
                      }
                }
              />
            )}
          </div>
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
};

/** The field to leave a column out of an import with. */
const leaveOut = "-";

/** What core refused of an import: each row's problem, and whether there were more. */
const ImportErrors = ({
  errors,
  more,
}: {
  errors: Extract<AppDataImportResult, { ok: false }>["errors"];
  more: boolean;
}) => {
  const { t } = useLingui();
  return (
    <Alert variant="destructive">
      <AlertTitle>{t`Nothing was added. Fix these rows and try again.`}</AlertTitle>
      <AlertDescription>
        <ul {...stylex.props(styles.errors)}>
          {errors.map((error) => {
            const { row, message } = error;
            const where = error.field ?? error.column ?? "";
            return (
              <li key={`${row}:${where}:${error.message}`}>
                {row === 0
                  ? t`File ${where}: ${message}`
                  : t`Row ${row} ${where}: ${message}`}
              </li>
            );
          })}
        </ul>
        {more ? t`And more.` : null}
      </AlertDescription>
    </Alert>
  );
};

/** Importing a CSV file into `table`: pick it, map its columns, import. */
const ImportDialog = ({
  app,
  table,
  version,
  onStale,
  onDone,
  onClose,
}: {
  app: string;
  table: AppDataTable;
  version: number;
  onStale: () => void;
  onDone: () => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const [csv, setCsv] = useState<string>();
  const [preview, setPreview] = useState<AppDataImportPreview>();
  const [mapping, setMapping] = useState<Record<string, string | null>>({});
  const [result, setResult] = useState<AppDataImportResult>();
  const choose = async (file: File | undefined) => {
    // Whatever the last file showed goes at once: Import waits for this
    // one's preview, and stays off should it fail.
    setCsv(undefined);
    setPreview(undefined);
    setMapping({});
    setResult(undefined);
    if (file === undefined) {
      return;
    }
    const text = await file.text();
    const read = await run(
      async (session) =>
        await session.apps.data.previewImport(app, table.name, text),
      undefined,
      { repeatable: true }
    );
    if (read !== undefined) {
      setCsv(text);
      setPreview(read);
      setMapping(read.mapping);
    }
  };
  const start = async () => {
    if (csv === undefined) {
      return;
    }
    const done = await run(
      async (session) =>
        await unlessStale(
          async () =>
            await session.apps.data.import(app, table.name, {
              version,
              csv,
              mapping,
            }),
          onStale
        )
    );
    setResult(done);
    if (done?.ok === true) {
      onDone();
    }
  };
  const { name } = table;
  const rows = preview?.rows ?? 0;
  const inserted = result?.ok === true ? result.inserted : 0;
  const fieldItems = [
    { value: leaveOut, label: t`Leave out` },
    ...table.fields.map((field) => ({ value: field.name, label: field.name })),
  ];
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Import into ${name}`}</DialogTitle>
          <DialogDescription>
            {t`Every row is checked first. If one is wrong, nothing is added.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div {...stylex.props(styles.stack)}>
            <Field>
              <FieldLabel>{t`CSV file`}</FieldLabel>
              <FileUpload
                accept={[".csv", "text/csv"]}
                disabled={busy}
                onValueChange={(files) => {
                  void choose(files[0]);
                }}
              />
            </Field>
            {preview === undefined ? null : (
              <>
                <Text size="sm" color="muted">
                  {t`${plural(rows, {
                    one: "# row to import.",
                    other: "# rows to import.",
                  })}`}
                </Text>
                <div {...stylex.props(styles.mapping)}>
                  {preview.columns.map((column) => (
                    <Field key={column} orientation="horizontal">
                      <Text as="span" size="sm" truncate>
                        {column}
                      </Text>
                      <Select
                        items={fieldItems}
                        onValueChange={(value) => {
                          if (typeof value === "string") {
                            setMapping({
                              ...mapping,
                              [column]: value === leaveOut ? null : value,
                            });
                          }
                        }}
                        value={mapping[column] ?? leaveOut}
                      >
                        <SelectTrigger aria-label={t`Field for ${column}`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent />
                      </Select>
                    </Field>
                  ))}
                </div>
              </>
            )}
            {failure === undefined ? null : (
              <Alert variant="destructive">
                <AlertDescription>{failure}</AlertDescription>
              </Alert>
            )}
            {result?.ok === true ? (
              <Alert variant="success">
                <AlertDescription>
                  {t`${plural(inserted, {
                    one: "# record added.",
                    other: "# records added.",
                  })}`}
                </AlertDescription>
              </Alert>
            ) : null}
            {result?.ok === false ? (
              <ImportErrors errors={result.errors} more={result.more} />
            ) : null}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button
            disabled={busy || preview === undefined || result?.ok === true}
            onClick={() => {
              void start();
            }}
            variant="default"
          >
            <Icon icon={UploadIcon} />
            {t`Import`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const dayMs = 24 * hourMs;

/** How long ago `value` was ("3 hours ago"), as the page's language says it. */
const formatAgo = (value: string, now: Date = new Date()): string => {
  const ago = Math.max(0, now.getTime() - new Date(value).getTime());
  const say = new Intl.RelativeTimeFormat(i18n.locale, { numeric: "auto" });
  if (ago >= dayMs) {
    return say.format(-Math.floor(ago / dayMs), "day");
  }
  if (ago >= hourMs) {
    return say.format(-Math.floor(ago / hourMs), "hour");
  }
  return say.format(-Math.floor(ago / minuteMs), "minute");
};

/**
 * A field's name as a column's head reads it: its words apart, the first
 * capitalised (`createdAt` and `created_at` both "Created at"). The App's
 * own word, not translated.
 */
const fieldLabel = (name: string): string => {
  const words = name
    .replaceAll(/(?<before>[a-z0-9])(?<after>[A-Z])/gu, "$<before> $<after>")
    .replaceAll(/[_-]+/gu, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** A column of a table's records: the field whose values it shows, and its name in the head. */
interface RecordColumn {
  field: string;
  header: string;
  /** A number: aligned to the end, as a table's numbers are. */
  number?: boolean;
}

/** The words the record columns say, translated where they are made. */
interface RecordColumnWords {
  record: string;
  changed: string;
}

/**
 * The table's columns: each record by what people call it (`recordName`),
 * which opens it (the table's `onRowOpen`), its fields, and when it last changed. The first column
 * names the row, as a table's does, so the field that names it (`title`,
 * else `name`) has no column of its own besides; numbers and the time
 * stand at the row's end.
 */
const recordColumns = (
  columns: readonly RecordColumn[],
  words: RecordColumnWords
): DataTableColumn<AppDataRecord>[] => {
  const naming =
    columns.find(({ field }) => field === "title") ??
    columns.find(({ field }) => field === "name");
  return [
    {
      id: "_id",
      // Named after the field that names a record, where it has one.
      header: naming === undefined ? words.record : fieldLabel(naming.field),
      // The row's name: it wraps in whole words where the row is narrow,
      // as a table's first column does, so it stands in no control's box.
      value: (record) => recordName(record),
      // Its whole ID on hover, for whoever looks a record up by it.
      cell: (record) => <span title={record.id}>{recordName(record)}</span>,
    },
    ...columns
      .filter((column) => column !== naming)
      .map(({ field, header, number }): DataTableColumn<AppDataRecord> => ({
        id: field,
        header: fieldLabel(header),
        ...(number === true ? { align: "end" } : {}),
        value: (record) => {
          const value = record.fields[field];
          return value === undefined || value === null ? "" : valueText(value);
        },
      })),
    {
      id: "_updatedAt",
      header: words.changed,
      align: "end",
      value: (record) => record.updatedAt,
      // How long ago, the full time on hover: the same date five times
      // over says nothing a row needs.
      cell: (record) => (
        <span title={formatDateTime(record.updatedAt)}>
          <Text as="span" size="sm" color="muted">
            {formatAgo(record.updatedAt)}
          </Text>
        </span>
      ),
    },
  ];
};

/**
 * What finding, exporting or importing ran into: the App moved on, an ID
 * found nothing, a call that failed. A page of records that failed to
 * load is the table's own to say (its `failed`), with Try again.
 */
const RecordNotes = ({
  stale,
  missing,
  failure,
}: {
  stale: boolean;
  missing: boolean;
  failure: string | undefined;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  if (!stale && !missing && failure === undefined) {
    return null;
  }
  return (
    <div {...stylex.props(styles.notes)}>
      {stale ? (
        <Alert variant="warning">
          <AlertDescription>
            {t`This App changed. Reload to see its current version.`}
          </AlertDescription>
          <AlertAction>
            <Button
              onClick={() => {
                void router.invalidate();
              }}
              size="xs"
              variant="outline"
            >
              {t`Reload`}
            </Button>
          </AlertAction>
        </Alert>
      ) : null}
      {missing ? (
        <Alert>
          <AlertDescription>{t`No record of this table has that ID.`}</AlertDescription>
        </Alert>
      ) : null}
      {failure === undefined ? null : (
        <Alert variant="destructive">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}
    </div>
  );
};

/**
 * Where a table's records are read: the live App's, under the version
 * whose tables the page read; or the test data of the preview of the
 * App's draft (`apps.preview.records`), which nothing records,
 * exports or imports.
 */
type RecordSource = { kind: "live"; version: number } | { kind: "test" };

/** A table, and where its records are read. */
interface ReadTable {
  table: AppDataTable;
  source: RecordSource;
}

/**
 * The records of `read`'s table, a page at a time, read apart from what
 * else the page does: the first page at once, the next one on `handleEnd`
 * (none while a read is out, once the last came, or after one failed),
 * all again on `reload`, and the first page again in place each time
 * `reads` moves on.
 */
const useRecordPages = (
  app: string,
  live: ReadTable | undefined,
  {
    stale,
    onStale,
    reads,
  }: { stale: boolean; onStale: () => void; reads: number | undefined }
) => {
  const { busy, failure, run } = useCoreAction();
  const [records, setRecords] = useState<AppDataRecord[]>();
  const [cursor, setCursor] = useState<string | null>(null);
  // Which of `reads` the records are read for.
  const [readFor, setReadFor] = useState(reads);
  // Where the last read began: what Try again reads again.
  const [asked, setAsked] = useState<string | null>(null);
  const load = async (from: string | null) => {
    if (live === undefined) {
      return;
    }
    setAsked(from);
    const { table, source } = live;
    const page = await run(
      async (session) =>
        await (source.kind === "test"
          ? session.apps.preview.records(app, table.name, from)
          : unlessStale(
              async () =>
                await session.apps.data.records(
                  app,
                  table.name,
                  source.version,
                  from
                ),
              onStale
            )),
      undefined,
      { repeatable: true }
    );
    if (page !== undefined) {
      setRecords([...(from === null ? [] : (records ?? [])), ...page.records]);
      setCursor(page.cursor);
    }
  };
  const idle = !busy && failure === undefined;
  const first = live !== undefined && records === undefined && idle && !stale;
  // Read again in place: the records shown stay until the new ones land.
  const anew = live !== undefined && readFor !== reads && idle;
  useReadWhenDue(first || anew, async () => {
    setReadFor(reads);
    await load(null);
  });
  return {
    records: records ?? [],
    failure,
    /** The first page is on its way. */
    loading: records === undefined && (busy || first),
    /** A next page is on its way. */
    loadingMore: records !== undefined && busy,
    /** There is a next page to read. */
    more: records !== undefined && cursor !== null,
    /** Reads again the page that failed: the one the last read asked for. */
    retry: () => {
      void load(asked);
    },
    handleEnd: () => {
      if (cursor !== null && idle && !anew) {
        void load(cursor);
      }
    },
    reload: () => {
      void load(null);
    },
  };
};

/**
 * The records bar's actions: one field that finds a record by its ID,
 * and one menu to export the table's records, or import some.
 */
const RecordActions = ({
  busy,
  importable,
  onFind,
  onExport,
  onImport,
}: {
  busy: boolean;
  importable: boolean;
  onFind: (id: string) => void;
  onExport: () => void;
  onImport: () => void;
}) => {
  const { t } = useLingui();
  const [wanted, setWanted] = useState("");
  return (
    <>
      <search>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (wanted.trim() !== "" && !busy) {
              onFind(wanted);
            }
          }}
          {...stylex.props(styles.barField)}
        >
          <InputGroup>
            <InputGroupAddon>
              <Icon icon={SearchIcon} />
            </InputGroupAddon>
            <InputGroupInput
              aria-label={t`Find a record by its ID`}
              onValueChange={(value: string) => {
                setWanted(value);
              }}
              placeholder={t`Find a record by its ID`}
              type="search"
              value={wanted}
            />
          </InputGroup>
        </form>
      </search>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={t`Import or export`}
            disabled={busy}
            size="icon-sm"
            title={t`Import or export`}
            variant="ghost"
          >
            <Icon icon={EllipsisIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem icon={DownloadIcon} onSelect={onExport}>
            {t`Export as CSV`}
          </DropdownMenuItem>
          {importable ? (
            <DropdownMenuItem icon={UploadIcon} onSelect={onImport}>
              {t`Import from CSV`}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
};

/**
 * One table's records in a table, a page at a time, read from `source`:
 * the live App's, with find, export and import, the App's version read;
 * or the draft preview's test data. Its columns are the page's
 * (`columns`, by field), and the start of the bar above it (`toolbar`)
 * the page's too, its end too (`end`). The next page loads as the last
 * row comes into view, so a table of any size scrolls through. None for
 * a table the source doesn't have (`table` undefined), or with no source.
 */
export const TableRecords = ({
  app,
  source,
  table,
  label,
  columns,
  toolbar,
  end,
  emptyAction,
  reads,
  instead,
}: {
  app: string;
  source: RecordSource | null;
  table: AppDataTable | undefined;
  label: string;
  columns: RecordColumn[];
  toolbar?: ReactNode;
  end?: ReactNode;
  /** The way on under an empty table of test data: Add test data. */
  emptyAction?: ReactNode;
  /** Each time the records may have changed: read again, in place. */
  reads?: number;
  /** What the page shows in place of the records (the table's fields), if anything. */
  instead?: ReactNode;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  // An export or a lookup that fails never stops the paging.
  const action = useCoreAction();
  // Core has another version current than the one this page read.
  const [stale, setStale] = useState(false);
  const onStale = () => {
    setStale(true);
  };
  const [open, setOpen] = useState<AppDataRecord>();
  const [importing, setImporting] = useState(false);
  const [missing, setMissing] = useState(false);
  const read =
    table !== undefined && source !== null ? { table, source } : undefined;
  const pages = useRecordPages(app, read, { stale, onStale, reads });
  // The live App's version read: what find, export and import name.
  const live =
    table !== undefined && source?.kind === "live"
      ? { table, version: source.version }
      : undefined;
  const exportTable = async (name: string) => {
    const text = await action.run(
      async (session) =>
        await new Response(await session.apps.data.export(app, name)).text()
    );
    if (text !== undefined) {
      downloadCsv(text, `${name}.csv`);
    }
  };
  const find = async (wanted: string) => {
    if (live === undefined) {
      return;
    }
    setMissing(false);
    const found = await action.run(
      async (session) =>
        await unlessStale(
          async () =>
            await session.apps.data.record(
              app,
              live.table.name,
              live.version,
              wanted.trim()
            ),
          onStale
        )
    );
    if (found === null) {
      setMissing(true);
    } else if (found !== undefined) {
      setOpen(found);
    }
  };
  const tableColumns = recordColumns(columns, {
    record: t`Record`,
    changed: t`Changed`,
  });
  return (
    <div {...stylex.props(styles.records)}>
      <div {...stylex.props(styles.bar)}>
        {toolbar}
        <span {...stylex.props(styles.spacer)} />
        {end}
        {live === undefined || instead !== undefined ? null : (
          <RecordActions
            busy={action.busy}
            importable={live.table.write !== "none"}
            onExport={() => {
              void exportTable(live.table.name);
            }}
            onFind={(id) => {
              void find(id);
            }}
            onImport={() => {
              setImporting(true);
            }}
          />
        )}
      </div>
      {instead}
      {instead === undefined ? (
        <RecordNotes failure={action.failure} missing={missing} stale={stale} />
      ) : null}
      {instead === undefined ? (
        <div {...stylex.props(styles.grid)}>
          <DataTable
            aria-label={label}
            columns={tableColumns}
            density="compact"
            emptyState={
              read?.source.kind === "test"
                ? {
                    title: t`No test data yet`,
                    description: t`Grasp can add a few records so you can try the App.`,
                    action: emptyAction,
                  }
                : {
                    title: t`No records yet`,
                    description: t`They show here as people use the App.`,
                  }
            }
            {...(pages.failure === undefined
              ? {}
              : {
                  error: { description: pages.failure, onRetry: pages.retry },
                })}
            getRowId={(record) => record.id}
            hasMore={pages.more && pages.failure === undefined}
            isRowActive={(record) => record.id === open?.id}
            loading={pages.loading}
            loadingMore={pages.loadingMore}
            onEndReached={pages.handleEnd}
            onRowClick={setOpen}
            rows={pages.records}
            unit={{ one: t`record`, other: t`records` }}
          />
        </div>
      ) : null}
      {open === undefined || read === undefined ? null : (
        <RecordSheet
          app={app}
          onClose={() => {
            setOpen(undefined);
          }}
          onStale={onStale}
          record={open}
          stale={stale}
          table={read.table.name}
          version={live?.version ?? null}
        />
      )}
      {importing && live !== undefined ? (
        <ImportDialog
          app={app}
          onClose={() => {
            setImporting(false);
          }}
          onDone={() => {
            pages.reload();
            // The table list's counts, read again.
            void router.invalidate();
          }}
          onStale={onStale}
          table={live.table}
          version={live.version}
        />
      ) : null}
    </div>
  );
};

/**
 * An App's live tables, one picked at a time, and its records: its state
 * is of one App's version, which its key names.
 */
export const AppData = ({
  app,
  version,
  tables,
}: {
  app: string;
  /** The version whose tables these are: every read and import names it. */
  version: number | null;
  tables: AppDataTable[];
}) => {
  const { t } = useLingui();
  const [picked, setPicked] = useState<string>();
  const table = tables.find(({ name }) => name === picked) ?? tables.at(0);
  if (table === undefined || version === null) {
    return (
      <Empty style={styles.empty}>
        <EmptyHeader>
          <EmptyMedia icon={DatabaseIcon} />
          <EmptyTitle>{t`No tables`}</EmptyTitle>
          <EmptyDescription>
            {t`The App's live version keeps no data.`}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    // The App's tables as pills, each with how many records it holds, over
    // the panel; the chosen one's panel holds its records. The pills stay
    // put as another is chosen, so focus stays on them.
    <div {...stylex.props(styles.tables)}>
      <PillTabs
        label={t`Tables`}
        onChange={setPicked}
        panelStyle={styles.panel}
        style={styles.tabs}
        tabs={tables.map(({ name, records }) => ({
          value: name,
          label: name,
          count: records ?? undefined,
        }))}
        value={table.name}
      >
        <TableRecords
          app={app}
          // Its own state for each table: nothing read of one is shown, or
          // kept, for another.
          key={table.name}
          columns={table.fields.map(({ name, kind }) => ({
            field: name,
            header: name,
            number: kind === "number",
          }))}
          label={table.name}
          source={{ kind: "live", version }}
          table={table}
        />
      </PillTabs>
    </div>
  );
};
