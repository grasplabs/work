import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/app-kit/components/alert";
import { Button } from "@grasp-os/app-kit/components/button";
import { Checkbox } from "@grasp-os/app-kit/components/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@grasp-os/app-kit/components/dropdown-menu";
import { Input } from "@grasp-os/app-kit/components/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/app-kit/components/native-select";
import { Skeleton } from "@grasp-os/app-kit/components/skeleton";
import { Spinner } from "@grasp-os/app-kit/components/spinner";
import { Switch } from "@grasp-os/app-kit/components/switch";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/app-kit/components/table";
import { useSettled } from "@grasp-os/app-kit/hooks/use-settled";
import type { FunctionReference } from "@grasp-os/runtime/app";
import { declaredReturns } from "@grasp-os/runtime/forms";
import type { ValueDescriptor } from "@grasp-os/runtime/forms";
import {
  useClient,
  usePaginatedQuery,
  useRetryFailed,
} from "@grasp-os/runtime/react";
import type { PageItemOf, PaginatedArgsOf } from "@grasp-os/runtime/react";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  MoreHorizontalIcon,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import {
  draftOf,
  editorKindOf,
  parsedDraft,
  recordFieldsOf,
  shownCell,
} from "../internal/data-table-cells.ts";
import type { EditorKind } from "../internal/data-table-cells.ts";
import { dataTableTexts } from "../internal/data-table-text.ts";
import type { DataTableText } from "../internal/data-table-text.ts";
import { lastInput } from "../internal/date-input.ts";
import { documentLanguage, pageText } from "../internal/language.ts";
import { QueryBoundary } from "../internal/query-boundary.tsx";
import { idOf } from "../internal/record-id.ts";

export type { DataTableText } from "../internal/data-table-text.ts";

// A table of an App's records, read page by page from one of its queries
// (`usePaginatedQuery`): what a page would otherwise wire by hand around
// `Table`. The data table owns what a person does to the table (search, sort,
// filters, which columns show, which rows are selected) and hands the
// first three to the query through `args`, so the App's query does the
// searching, sorting and filtering on the server, over every record, not
// just those loaded. Each cell shows and edits its field as the query
// declares it (its `returns`): a moment as a date, money in its currency,
// a nullable number edited as a number.
//
// What could go wrong, and how it is closed:
// - A search per keystroke: the search settles before it reaches `args`.
// - A bulk action on rows no longer shown, or on the wrong ones: rows are
//   selected by their `_id` (a data table with bulk actions needs one), and the
//   selection is of the rows loaded now; a row gone from the list drops out.
// - An inline edit saved twice, lost, or overtaken: Enter and the blur
//   after it are one edit, and a cell saves one edit at a time, so a
//   later edit never lands before an earlier one.
// - A failure that takes the person back, or saves again on its own: it
//   is said under the cell (announced, and the cell described by it),
//   which takes no focus and opens nothing; what was typed waits for the
//   person to open the cell again.
// - An edit that shows as saved before Grasp has it: while it saves, the
//   cell keeps what the person gave as its own pending input, in the
//   kit's muted text and marked busy, and nothing else on the page changes
//   until Grasp answers; then the cell shows its row as the App's query
//   does (an App's own optimistic update included). An inline value has
//   no room for a spinner, and needs none. Every other cell stays
//   editable.
// - An action failing unseen: a row's or bulk action's failure is shown
//   above the table, as an edit's is in its cell.
// - A failed query blanking the page: the data table shows the failure in its
//   place, with Try again, and the search and filters stay usable.
// - A cell left as it was though it should show something else: a cell is
//   drawn again whenever its value isn't the very same, so one holding an
//   object is at every push, and a column's own `cell` at every push too,
//   as it may read anything.

/** A query a data table reads its records with: one that answers pages. */
type AnyQuery = FunctionReference<"query">;

/** Which way a sorted column runs. */
export type SortDirection = "asc" | "desc";

/** A record's fields a column can show. */
type FieldOf<Row> = keyof Row & string;

/** The values a person can filter a field by: those of its values that are text. */
type FilterValue<Value> = Extract<Value, string>;

/**
 * What the person did to the table that the query answers for, typed by
 * the records `Row`: hand it on to the query's arguments as it takes them.
 */
export interface DataTableState<Row> {
  /** What the person searched for, once they stopped typing; "" for nothing. */
  readonly search: string;
  /** The column sorted by, if any. */
  readonly sort:
    | { readonly field: FieldOf<Row>; readonly direction: SortDirection }
    | undefined;
  /** Each filtered column's chosen value, by its field: one of its `filter`'s. */
  readonly filters: {
    readonly [Name in FieldOf<Row>]?: FilterValue<Row[Name]>;
  };
}

/** The same, as the data table keeps it, of any record. */
interface TableState {
  readonly search: string;
  readonly sort:
    | { readonly field: string; readonly direction: SortDirection }
    | undefined;
  readonly filters: Readonly<Record<string, string>>;
}

/**
 * What an inline edit of a value of type `Value` saves: text (an enum's
 * value among them), a number (a moment's too), a yes or no, or null for a
 * field that allows it, cleared. Never a record's ID, which isn't typed in.
 */
type EditValue<Value> = Value extends { readonly __tableName: string }
  ? never
  : Value extends undefined
    ? undefined
    : Value extends string
      ? Value
      : Value extends number
        ? number
        : Value extends boolean
          ? boolean
          : Value extends null
            ? null
            : never;

/** A record the data table can tell apart from the others whatever moves: one with an `_id`. */
interface KeyedRow {
  readonly _id: string;
}

/**
 * How a column saves an inline edit: only of records with an `_id`, so a
 * draft is always saved to the record it was typed for, however the list
 * moves while it is open.
 */
type EditOf<Row, Name extends FieldOf<Row>> = [Row] extends [KeyedRow]
  ? (row: Row, value: EditValue<Row[Name]>) => Promise<unknown>
  : never;

/** One column, showing one field of the record. */
interface ColumnOf<Row, Name extends FieldOf<Row>> {
  readonly field: Name;
  /** Its heading; the field's name, in words, otherwise. */
  readonly label?: string;
  /** Whether the person can sort by it: the query gets `sort`. */
  readonly sortable?: boolean;
  /** The values the person can filter it by, each by its label: the query gets `filters[field]`. */
  readonly filter?: Readonly<Partial<Record<FilterValue<Row[Name]>, string>>>;
  /** Whether it starts hidden; the person can show it. */
  readonly hidden?: boolean;
  /**
   * Whether the field, a moment (`v.timestamp()`), holds a day, as a date
   * field keeps it (the moment the day starts in UTC): shown and edited as
   * that day, wherever the person is. A moment shows its date and time
   * otherwise.
   */
  readonly day?: boolean;
  /**
   * How a cell shows the record; as the query declares the field
   * otherwise. Formatted text (Markdown) shows with `Markdown`:
   * `cell: (row) => <Markdown>{row.notes}</Markdown>`.
   */
  readonly cell?: (row: Row) => ReactNode;
  /**
   * Saves a new value the person gave in the cell, with a mutation of the
   * App's: the cell becomes editable, as the query declares the field
   * (text, an enum's values, a number, a moment or a day, a yes or no).
   * While it saves, the cell shows the new value muted, marked as saving;
   * its rejection is shown in the cell. Other fields stay read-only, their
   * `edit` never called: a record's ID (typed `never`), a file, money, a
   * duration, a list or an object. Don't combine it with a `cell` that
   * renders something interactive (a link, a button): the cell is the
   * edit button, and can't hold another.
   */
  readonly edit?: EditOf<Row, Name>;
}

/** A column: a field's name alone, or how it shows. */
export type DataTableColumn<Row> =
  | FieldOf<Row>
  | { [Name in FieldOf<Row>]: ColumnOf<Row, Name> }[FieldOf<Row>];

/** Something the person can do to one row, from its menu. */
export interface DataTableRowAction<Row> {
  readonly label: string;
  /** Its rejection is shown above the table. */
  readonly onSelect: (row: Row) => unknown;
  readonly destructive?: boolean;
}

/** Something the person can do to the selected rows at once. */
export interface DataTableBulkAction<Row> {
  readonly label: string;
  /**
   * Called with the selected rows; the selection clears once it resolves,
   * and stays, its rejection shown above the table, if it fails.
   */
  readonly onSelect: (rows: readonly Row[]) => unknown;
  readonly destructive?: boolean;
}

/** What every column of a data table is, read from its spec and the query. */
interface ReadColumn<Row> {
  readonly field: FieldOf<Row>;
  readonly label: string;
  readonly sortable: boolean;
  readonly filter: Readonly<Partial<Record<string, string>>> | undefined;
  readonly hidden: boolean;
  readonly day: boolean;
  readonly cell: ((row: Row) => ReactNode) | undefined;
  readonly edit: ((row: Row, value: unknown) => Promise<unknown>) | undefined;
  /** What the query declares of the field. */
  readonly descriptor: ValueDescriptor | undefined;
}

const camelBreak = /(?<=[a-z0-9])(?=[A-Z])/gu;
const leadingUnderscores = /^_+/u;

/** A field's name in words: `_createdAt` as "Created at". */
const labelOfField = (field: string): string => {
  const words = field
    .replace(leadingUnderscores, "")
    .split(camelBreak)
    .join(" ")
    .replaceAll("_", " ")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const readColumn = <Row,>(
  spec: DataTableColumn<Row>,
  fields: Readonly<Record<string, ValueDescriptor>>
): ReadColumn<Row> => {
  const field = typeof spec === "string" ? spec : spec.field;
  const descriptor = Object.hasOwn(fields, field) ? fields[field] : undefined;
  if (typeof spec === "string") {
    return {
      field,
      label: labelOfField(field),
      sortable: false,
      filter: undefined,
      hidden: false,
      day: false,
      cell: undefined,
      edit: undefined,
      descriptor,
    };
  }
  return {
    field,
    label: spec.label ?? labelOfField(field),
    sortable: spec.sortable === true,
    filter: spec.filter,
    hidden: spec.hidden === true,
    day: spec.day === true,
    cell: spec.cell,
    // SAFETY: an editor hands `edit` a value of the type the query
    // declares the field holds (`parsedDraft`), as `EditValue` types it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    edit: spec.edit as ReadColumn<Row>["edit"],
    descriptor,
  };
};

/** `row`'s value of `field`. */
const valueOf = (row: unknown, field: string): unknown =>
  typeof row === "object" && row !== null && Object.hasOwn(row, field)
    ? Reflect.get(row, field)
    : undefined;

/** The next sort when the person picks a column's heading: up, down, then none. */
const nextSort = (
  sort: TableState["sort"],
  field: string
): TableState["sort"] => {
  if (sort?.field !== field) {
    return { field, direction: "asc" };
  }
  return sort.direction === "asc" ? { field, direction: "desc" } : undefined;
};

/** Why something failed, as a person reads it: its own message, if it has one. */
const messageOf = (error: unknown, text: DataTableText): string =>
  error instanceof Error && error.message !== ""
    ? error.message
    : text.actionFailed;

/**
 * A cell as its column shows the record, or as the query declares its
 * field: formatted, or rich text.
 */
const CellValue = <Row,>({
  value,
  whole,
  column,
  text,
}: {
  value: unknown;
  whole: Row | undefined;
  column: ReadColumn<Row>;
  text: DataTableText;
}): ReactNode => {
  if (column.cell !== undefined && whole !== undefined) {
    return column.cell(whole);
  }
  return shownCell(
    value,
    column.descriptor,
    text,
    documentLanguage(),
    column.day
  );
};

/** The input an editor types into, by what it edits. */
const inputTypes: Readonly<Record<EditorKind, string>> = {
  text: "text",
  choice: "text",
  number: "number",
  boolean: "checkbox",
  moment: "datetime-local",
  day: "date",
};

/** A cell the person can edit in place, saving through its column's `edit`. */
const EditableCell = <Row,>({
  value,
  whole,
  latest,
  rowLabel,
  column,
  kind,
  text,
}: {
  value: unknown;
  whole: Row | undefined;
  latest: RefObject<Row>;
  rowLabel: string;
  column: ReadColumn<Row>;
  kind: EditorKind;
  text: DataTableText;
}): React.JSX.Element => {
  const { descriptor } = column;
  const [draft, setDraft] = useState<string>();
  // The value an edit of the cell is saving, one at a time: the cell's
  // own pending input, never the App's data.
  const [saving, setSaving] = useState<{ readonly value: unknown }>();
  // Whether the editor is open for an edit not yet saved: Enter and the
  // blur that follows it are one edit.
  const open = useRef(false);
  // Back to the cell once an edit the person ended there (Enter, Escape,
  // a choice) closes.
  const refocus = useRef(false);
  const [failure, setFailure] = useState<string>();
  // What the latest failed edit typed, which the editor opens with.
  const [kept, setKept] = useState<string>();
  const failureId = useId();
  const name = text.edit(column.label, rowLabel);
  const save = async (typed: string, next: unknown): Promise<void> => {
    if (column.edit === undefined) {
      return;
    }
    setSaving({ value: next });
    setFailure(undefined);
    setKept(undefined);
    setDraft(undefined);
    let failed: string | undefined;
    try {
      await column.edit(latest.current, next);
    } catch (error) {
      failed = messageOf(error, text);
    }
    setSaving(undefined);
    if (failed !== undefined) {
      // Said under the cell, which takes no focus and opens nothing: the
      // person may be elsewhere by now. What was typed is kept for when
      // they open it again; a choice shows its value again.
      setFailure(failed);
      if (kind !== "choice") {
        setKept(typed);
      }
    }
  };
  const busy = saving !== undefined;
  const describedBy = failure === undefined ? undefined : failureId;
  const failureShown =
    failure === undefined ? null : (
      <p className="text-destructive text-xs" id={failureId} role="alert">
        {failure}
      </p>
    );
  if (kind === "boolean") {
    return (
      <div className="flex flex-col gap-1">
        <Switch
          aria-busy={busy}
          aria-describedby={describedBy}
          aria-label={name}
          checked={busy ? saving.value === true : value === true}
          onCheckedChange={(checked) => {
            if (!busy) {
              void save(String(checked), checked);
            }
          }}
        />
        {failureShown}
      </div>
    );
  }
  if (draft === undefined) {
    return (
      <div className="flex flex-col gap-1">
        <Button
          aria-busy={busy}
          aria-describedby={describedBy}
          aria-label={name}
          // Saving: the value given, muted, even while the cell is hovered.
          className={
            busy
              ? "text-muted-foreground hover:text-muted-foreground"
              : undefined
          }
          onClick={() => {
            if (busy) {
              return;
            }
            open.current = true;
            setDraft(kept ?? draftOf(value, kind));
            setKept(undefined);
          }}
          ref={(button: HTMLButtonElement | null) => {
            if (button !== null && refocus.current) {
              refocus.current = false;
              button.focus();
            }
          }}
          size="sm"
          type="button"
          variant="ghost"
        >
          <CellValue
            column={column}
            text={text}
            value={busy ? saving.value : value}
            whole={
              busy && whole !== undefined
                ? { ...whole, [column.field]: saving.value }
                : whole
            }
          />
        </Button>
        {failureShown}
      </div>
    );
  }
  const commit = (typed: string, unread: boolean): void => {
    if (!open.current) {
      return;
    }
    open.current = false;
    if (!unread && typed === draftOf(value, kind)) {
      setDraft(undefined);
      setFailure(undefined);
      return;
    }
    const parsed = parsedDraft(typed, unread, kind, descriptor, text);
    if ("problem" in parsed) {
      open.current = true;
      setFailure(parsed.problem);
      return;
    }
    void save(typed, parsed.value);
  };
  const keys = (
    event: React.KeyboardEvent<HTMLInputElement | HTMLSelectElement>
  ): void => {
    if (event.key === "Enter") {
      event.preventDefault();
      refocus.current = true;
      commit(draft, event.currentTarget.validity.badInput);
    }
    if (event.key === "Escape") {
      event.preventDefault();
      refocus.current = true;
      open.current = false;
      setDraft(undefined);
      setFailure(undefined);
    }
  };
  const choices = descriptor?.kind === "enum" ? descriptor.values : [];
  return (
    <div className="flex flex-col gap-1">
      {kind === "choice" ? (
        <NativeSelect
          aria-describedby={describedBy}
          aria-invalid={failure !== undefined}
          aria-label={name}
          autoFocus
          onBlur={() => {
            // Left without choosing: closed, the cell not taking focus.
            if (open.current) {
              refocus.current = false;
              open.current = false;
              setDraft(undefined);
              setFailure(undefined);
            }
          }}
          onChange={(event) => {
            setDraft(event.target.value);
            refocus.current = true;
            commit(event.target.value, false);
          }}
          onKeyDown={keys}
          value={draft}
        >
          {descriptor?.nullable === true ? (
            <NativeSelectOption value="" />
          ) : null}
          {choices.map((choice) => (
            <NativeSelectOption key={choice} value={choice}>
              {choice}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      ) : (
        <Input
          aria-describedby={describedBy}
          aria-invalid={failure !== undefined}
          aria-label={name}
          autoFocus
          max={
            kind === "day" || kind === "moment" ? lastInput[kind] : undefined
          }
          onBlur={(event) => {
            // Left for elsewhere, an edit still open: saved, and the cell
            // doesn't take focus back.
            if (open.current) {
              refocus.current = false;
              commit(draft, event.currentTarget.validity.badInput);
            }
          }}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onKeyDown={keys}
          type={inputTypes[kind]}
          value={draft}
        />
      )}
      {failureShown}
    </div>
  );
};

/** A cell of a row: editable where its column saves and its field can be edited. */
const RowCell = <Row,>({
  row,
  latest,
  rowLabel,
  column,
  text,
}: {
  row: Row;
  latest: RefObject<Row>;
  rowLabel: string;
  column: ReadColumn<Row>;
  text: DataTableText;
}): React.JSX.Element => {
  const kind = editorKindOf(column.descriptor, column.day);
  const value = valueOf(row, column.field);
  // The whole record only for a column that shows it itself: any other
  // cell shows its value, and one the same as before isn't drawn again.
  const whole = column.cell === undefined ? undefined : row;
  // Only a record with an `_id` is edited: one without has no key that
  // holds still while the list moves. Read before the JSX so an unchanged
  // cell's memoised element doesn't depend on the fresh `row` object.
  const keyed = idOf(row) !== undefined;
  if (column.edit === undefined || kind === undefined || !keyed) {
    return (
      <TableCell>
        <CellValue column={column} text={text} value={value} whole={whole} />
      </TableCell>
    );
  }
  return (
    <TableCell>
      <EditableCell
        column={column}
        kind={kind}
        latest={latest}
        rowLabel={rowLabel}
        text={text}
        value={value}
        whole={whole}
      />
    </TableCell>
  );
};

/** The box that selects row `id`. */
const RowCheckbox = ({
  id,
  rowLabel,
  selected,
  onSelect,
  text,
}: {
  id: string;
  rowLabel: string;
  selected: boolean;
  onSelect: (id: string, chosen: boolean) => void;
  text: DataTableText;
}): React.JSX.Element => (
  <Checkbox
    aria-label={text.selectRow(rowLabel)}
    checked={selected}
    onCheckedChange={(checked) => {
      onSelect(id, checked);
    }}
  />
);

/** The menu of what a person can do to one row. */
const RowMenu = <Row,>({
  latest,
  rowLabel,
  actions,
  onAct,
  text,
}: {
  latest: RefObject<Row>;
  rowLabel: string;
  actions: readonly DataTableRowAction<Row>[];
  onAct: (act: () => unknown) => Promise<boolean>;
  text: DataTableText;
}): React.JSX.Element => (
  <DropdownMenu>
    <DropdownMenuTrigger
      render={
        <Button
          aria-label={text.rowActions(rowLabel)}
          size="icon-sm"
          variant="ghost"
        />
      }
    >
      <MoreHorizontalIcon aria-hidden />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {actions.map((action) => (
        <DropdownMenuItem
          key={action.label}
          onClick={() => {
            void onAct(() => action.onSelect(latest.current));
          }}
          variant={action.destructive === true ? "destructive" : "default"}
        >
          {action.label}
        </DropdownMenuItem>
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);

/**
 * One row. Core pushes a query's whole result again whatever changed in it,
 * so every row gets a new record each time. The row hands its parts the
 * values they show, and those shown already aren't drawn again; what an edit
 * or action of the App's is called with is the latest record itself
 * (`latest`).
 */
const DataRow = <Row,>({
  row,
  rowLabel,
  columns,
  rowActions,
  selectable,
  selected,
  onSelect,
  onAct,
  text,
}: {
  row: Row;
  rowLabel: string;
  columns: readonly ReadColumn<Row>[];
  rowActions: readonly DataTableRowAction<Row>[];
  selectable: boolean;
  selected: boolean;
  onSelect: (id: string, chosen: boolean) => void;
  onAct: (act: () => unknown) => Promise<boolean>;
  text: DataTableText;
}): React.JSX.Element => {
  const id = idOf(row);
  const latest = useRef(row);
  useLayoutEffect(() => {
    latest.current = row;
  }, [row]);
  return (
    <TableRow data-state={selected ? "selected" : undefined}>
      {selectable ? (
        <TableCell>
          {id === undefined ? null : (
            <RowCheckbox
              id={id}
              onSelect={onSelect}
              rowLabel={rowLabel}
              selected={selected}
              text={text}
            />
          )}
        </TableCell>
      ) : null}
      {columns.map((column) => (
        <RowCell
          column={column}
          key={column.field}
          latest={latest}
          row={row}
          rowLabel={rowLabel}
          text={text}
        />
      ))}
      {rowActions.length > 0 ? (
        <TableCell className="w-0">
          {id === undefined ? null : (
            <RowMenu
              actions={rowActions}
              latest={latest}
              onAct={onAct}
              rowLabel={rowLabel}
              text={text}
            />
          )}
        </TableCell>
      ) : null}
    </TableRow>
  );
};

/** What the rows of a data table take. */
interface RowsProps<Reference extends AnyQuery> {
  readonly label: string;
  readonly query: Reference;
  readonly args: PaginatedArgsOf<Reference> | "skip";
  readonly pageSize: number;
  readonly columns: readonly ReadColumn<PageItemOf<Reference>>[];
  readonly rowActions: readonly DataTableRowAction<PageItemOf<Reference>>[];
  readonly bulkActions: readonly DataTableBulkAction<PageItemOf<Reference>>[];
  readonly state: TableState;
  readonly onSort: (field: string) => void;
  readonly narrowed: boolean;
  readonly empty: ReactNode;
  readonly text: DataTableText;
}

/** How a sorted heading says its order to assistive technology. */
const ariaSortOf = (
  state: TableState,
  field: string
): "ascending" | "descending" | "none" => {
  if (state.sort?.field !== field) {
    return "none";
  }
  return state.sort.direction === "asc" ? "ascending" : "descending";
};

const SortIcon = ({
  state,
  field,
}: {
  state: TableState;
  field: string;
}): React.JSX.Element => {
  const sort = ariaSortOf(state, field);
  if (sort === "ascending") {
    return <ArrowUpIcon aria-hidden />;
  }
  if (sort === "descending") {
    return <ArrowDownIcon aria-hidden />;
  }
  return <ArrowUpDownIcon aria-hidden />;
};

/** How many placeholder rows show while the first records load. */
const loadingRows = 3;

/**
 * What names a row in its controls' names (`Select Ada`): its first
 * column as a cell shows it, or where it is.
 */
const rowLabelOf = <Row,>(
  row: Row,
  index: number,
  first: ReadColumn<Row> | undefined,
  text: DataTableText
): string => {
  const shown =
    first === undefined
      ? ""
      : shownCell(
          valueOf(row, first.field),
          first.descriptor,
          text,
          documentLanguage(),
          first.day
        );
  return shown === "" ? `#${index + 1}` : shown;
};

/** The data table's rows: read from the query, with the selection and Load more. */
const DataTableRows = <Reference extends AnyQuery>({
  label,
  query,
  args,
  pageSize,
  columns,
  rowActions,
  bulkActions,
  state,
  onSort,
  narrowed,
  empty,
  text,
}: RowsProps<Reference>): React.JSX.Element => {
  const list = usePaginatedQuery(query, args, { initialPageSize: pageSize });
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [acting, setActing] = useState(false);
  // Why the last row or bulk action failed, until another runs.
  const [failure, setFailure] = useState<string>();
  const [first] = columns;
  const rows = list.items.map((row, index) => ({
    id: idOf(row),
    key: idOf(row) ?? `#${index}`,
    label: rowLabelOf(row, index, first, text),
    row,
  }));
  // The selection is of the rows shown now, by ID: one that left the list
  // is dropped, never selected again should it come back.
  const selectableRows = rows.filter(({ id }) => id !== undefined);
  const shownIds = new Set(selectableRows.map(({ id }) => id));
  if ([...selected].some((id) => !shownIds.has(id))) {
    setSelected(new Set([...selected].filter((id) => shownIds.has(id))));
  }
  const chosen = selectableRows.filter(
    ({ id }) => id !== undefined && selected.has(id)
  );
  const selectable = bulkActions.length > 0;
  const allChosen =
    selectableRows.length > 0 && chosen.length === selectableRows.length;
  const width =
    columns.length + (selectable ? 1 : 0) + (rowActions.length > 0 ? 1 : 0);
  const loadingFirst = list.isLoading && rows.length === 0;
  const run = async (act: () => unknown): Promise<boolean> => {
    setActing(true);
    setFailure(undefined);
    let failed: string | undefined;
    try {
      await act();
    } catch (error) {
      failed = messageOf(error, text);
    }
    setActing(false);
    setFailure(failed);
    return failed === undefined;
  };
  /** Selects row `id`, or no longer. */
  const select = (id: string, choose: boolean): void => {
    setSelected((now) => {
      const next = new Set(now);
      if (choose) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  };
  /** Runs `action` on the rows chosen, and chooses none once it is done. */
  const runBulk = async (
    action: DataTableBulkAction<PageItemOf<Reference>>
  ): Promise<void> => {
    const done = await run(() => action.onSelect(chosen.map(({ row }) => row)));
    if (done) {
      setSelected(new Set());
    }
  };
  const more = async (): Promise<void> => {
    try {
      await list.loadMore();
    } catch {
      // The list's own failure, which it throws while
      // rendering, to the data table's boundary.
    }
  };
  let body: ReactNode;
  if (loadingFirst) {
    body = Array.from({ length: loadingRows }, (_, index) => (
      // Placeholders, all alike, never reordered: keyed by place.
      <TableRow key={index}>
        <TableCell colSpan={width}>
          <Skeleton className="h-5 w-full" />
        </TableCell>
      </TableRow>
    ));
  } else if (rows.length === 0) {
    // As the registry's data table says it has no rows: one cell across.
    body = (
      <TableRow>
        <TableCell className="h-24 text-center" colSpan={width}>
          {narrowed ? text.noMatches : text.empty}
          {empty === undefined ? null : (
            <span className="text-muted-foreground block">{empty}</span>
          )}
        </TableCell>
      </TableRow>
    );
  } else {
    body = rows.map(({ id, key, label: rowLabel, row }) => (
      <DataRow
        columns={columns}
        key={key}
        onAct={run}
        onSelect={select}
        row={row}
        rowActions={rowActions}
        rowLabel={rowLabel}
        selectable={selectable}
        selected={id !== undefined && selected.has(id)}
        text={text}
      />
    ));
  }
  return (
    <div className="flex flex-col gap-3">
      {failure === undefined ? null : (
        <Alert variant="destructive">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}
      {selectable && chosen.length > 0 ? (
        <div
          aria-label={text.bulkActions}
          className="flex flex-wrap items-center gap-2"
          role="group"
        >
          <span className="text-sm">{text.selected(chosen.length)}</span>
          {bulkActions.map((action) => (
            <Button
              disabled={acting}
              key={action.label}
              onClick={() => {
                void runBulk(action);
              }}
              size="sm"
              type="button"
              variant={action.destructive === true ? "destructive" : "outline"}
            >
              {action.label}
            </Button>
          ))}
        </div>
      ) : null}
      {/* In a bordered box of its own, as the registry's data table. */}
      <div className="overflow-hidden rounded-md border">
        <Table aria-busy={list.isLoading}>
          <TableCaption className="sr-only">{label}</TableCaption>
          <TableHeader>
            <TableRow>
              {selectable ? (
                <TableHead>
                  <Checkbox
                    aria-label={text.selectAll}
                    checked={allChosen}
                    disabled={selectableRows.length === 0}
                    indeterminate={chosen.length > 0 && !allChosen}
                    onCheckedChange={(checked) => {
                      setSelected(
                        new Set(
                          checked
                            ? selectableRows.flatMap(({ id }) =>
                                id === undefined ? [] : [id]
                              )
                            : []
                        )
                      );
                    }}
                  />
                </TableHead>
              ) : null}
              {columns.map((column) => (
                <TableHead
                  aria-sort={
                    column.sortable
                      ? ariaSortOf(state, column.field)
                      : undefined
                  }
                  key={column.field}
                >
                  {column.sortable ? (
                    <Button
                      onClick={() => {
                        onSort(column.field);
                      }}
                      type="button"
                      variant="ghost"
                    >
                      {column.label}
                      <SortIcon field={column.field} state={state} />
                    </Button>
                  ) : (
                    column.label
                  )}
                </TableHead>
              ))}
              {rowActions.length > 0 ? (
                <TableHead>
                  <span className="sr-only">{text.actions}</span>
                </TableHead>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>{body}</TableBody>
        </Table>
      </div>
      <div className="flex items-center justify-end gap-2">
        <span className="text-muted-foreground flex-1 text-sm" role="status">
          {loadingFirst ? null : text.shown(rows.length)}
        </span>
        {list.hasMore ? (
          <Button
            aria-busy={list.isLoading}
            disabled={list.isLoading}
            onClick={() => {
              void more();
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {list.isLoading ? <Spinner aria-hidden /> : null}
            {text.loadMore}
          </Button>
        ) : null}
      </div>
    </div>
  );
};

/** The data table's failure, in place of its rows, and a way to read it again. */
const DataTableFailure = ({
  error,
  again,
  text,
}: {
  error: unknown;
  again: () => void;
  text: DataTableText;
}): React.JSX.Element => {
  const retryFailed = useRetryFailed();
  return (
    <Alert variant="destructive">
      <AlertTitle>{text.failed}</AlertTitle>
      <AlertDescription>
        <p>{messageOf(error, text)}</p>
        <p>
          <Button
            onClick={() => {
              retryFailed();
              again();
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {text.tryAgain}
          </Button>
        </p>
      </AlertDescription>
    </Alert>
  );
};

/** How long typing settles before a search reaches the query. */
const searchSettleMs = 300;

/**
 * The search box, if the page asked for one, handing on what is typed once
 * it settles. What is being typed is its own, so a key draws the box and
 * nothing else of the table.
 */
const SearchBox = ({
  label,
  placeholder,
  onSearch,
}: {
  label: string;
  placeholder: string | undefined;
  onSearch: (search: string) => void;
}): React.JSX.Element | null => {
  const [typed, setTyped] = useState("");
  const settled = useSettled(typed, searchSettleMs).trim();
  useEffect(() => {
    onSearch(settled);
  }, [onSearch, settled]);
  return placeholder === undefined ? null : (
    <Input
      aria-label={label}
      className="max-w-sm"
      onChange={(event) => {
        setTyped(event.target.value);
      }}
      placeholder={placeholder}
      type="search"
      value={typed}
    />
  );
};

/** The bulk actions a data table of `Row` takes: only of rows it can select by `_id`. */
type BulkActionsOf<Row> = [Row] extends [KeyedRow]
  ? readonly DataTableBulkAction<Row>[]
  : never;

/** The row actions a data table of `Row` takes: only of rows it knows by `_id`. */
type RowActionsOf<Row> = [Row] extends [KeyedRow]
  ? readonly DataTableRowAction<Row>[]
  : never;

/** What a data table takes. */
export interface DataTableProps<Reference extends AnyQuery> {
  /** What the table is, as its caption says. */
  readonly label: string;
  /** The App's query that answers the records, a page at a time. */
  readonly query: Reference;
  /**
   * The query's arguments (without `pagination`) for what the person did:
   * hand `state.search`, `state.sort` and `state.filters` on as the query
   * takes them. A change starts the list again.
   */
  readonly args: (
    state: DataTableState<PageItemOf<Reference>>
  ) => PaginatedArgsOf<Reference> | "skip";
  /** Its columns, in order: a field's name, or how it shows. */
  readonly columns: readonly DataTableColumn<PageItemOf<Reference>>[];
  /** How many records it loads first, and more by: 1 to 100. */
  readonly pageSize?: number;
  /** Shows a search box; its text is the box's placeholder. */
  readonly search?: string;
  /** The sort it starts with. */
  readonly initialSort?: DataTableState<PageItemOf<Reference>>["sort"];
  /** What a row's menu offers: the records must have an `_id`. */
  readonly rowActions?: RowActionsOf<PageItemOf<Reference>>;
  /**
   * What the selected rows can have done to them: rows become selectable,
   * by their `_id`, which the records must have.
   */
  readonly bulkActions?: BulkActionsOf<PageItemOf<Reference>>;
  /** What it says, besides its title, when there are no records. */
  readonly empty?: ReactNode;
  /** What it says, in the page's language (the page's otherwise). */
  readonly text?: Partial<DataTableText>;
}

const noActions: readonly never[] = [];

/**
 * A table of the records `query` answers, read page by page: search,
 * sorting and filters handed to the query, columns the person can hide,
 * rows they can select for bulk actions, a menu of actions per row, and
 * cells edited in place through a mutation. Each cell shows and edits its
 * field as the query declares it.
 *
 * ```tsx
 * <DataTable
 *   label="Customers"
 *   query={api.customers.list}
 *   args={({ search, sort, filters }) => ({
 *     search,
 *     nameOrder: sort?.field === "name" ? sort.direction : undefined,
 *     status: filters.status,
 *   })}
 *   columns={[
 *     { field: "name", sortable: true, edit: async (row, name) => await rename({ id: row._id, name }) },
 *     { field: "status", filter: { active: "Active", archived: "Archived" } },
 *     { field: "notes", cell: (row) => <Markdown>{row.notes}</Markdown> },
 *     { field: "renewsOn", day: true },
 *     "_createdAt",
 *   ]}
 *   search="Search customers"
 *   bulkActions={[{ label: "Archive", onSelect: async (rows) => await archive({ ids: rows.map((row) => row._id) }) }]}
 *   rowActions={[{ label: "Open", onSelect: async (row) => await navigate({ to: "/customers/$customerId", params: { customerId: row._id } }) }]}
 * />
 * ```
 */
export const DataTable = <Reference extends AnyQuery>({
  label,
  query,
  args,
  columns: specs,
  pageSize = 25,
  search: searchPlaceholder,
  initialSort,
  rowActions,
  bulkActions,
  empty,
  text: ownText,
}: DataTableProps<Reference>): React.JSX.Element => {
  // SAFETY: `BulkActionsOf` and `RowActionsOf` admit actions only of rows
  // with an `_id`, which are the rows these are.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const bulk = (bulkActions ?? noActions) as readonly DataTableBulkAction<
    PageItemOf<Reference>
  >[];
  // SAFETY: as above.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const menu = (rowActions ?? noActions) as readonly DataTableRowAction<
    PageItemOf<Reference>
  >[];

  const text: DataTableText = { ...pageText(dataTableTexts), ...ownText };
  const client = useClient();
  const fields = recordFieldsOf(declaredReturns(client, query));
  const columns = specs.map((spec) => readColumn(spec, fields));
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<TableState["sort"]>(initialSort);
  const [filters, setFilters] = useState<Readonly<Record<string, string>>>({});
  const [hidden, setHidden] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        columns.filter((column) => column.hidden).map(({ field }) => field)
      )
  );
  const state: TableState = { search, sort, filters };
  const shown = columns.filter((column) => !hidden.has(column.field));
  const filtered = columns.filter((column) => column.filter !== undefined);
  const narrowed = state.search !== "" || Object.keys(filters).length > 0;
  // SAFETY: the sort names a column's field, and each filter one of its
  // column's `filter` values, which are the field's own (`FilterValue`).
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const listArgs = args(state as DataTableState<PageItemOf<Reference>>);
  return (
    <div className="flex flex-col gap-3" data-slot="data-table">
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox
          label={text.search}
          onSearch={setSearch}
          placeholder={searchPlaceholder}
        />
        {filtered.map((column) => (
          <NativeSelect
            aria-label={column.label}
            key={column.field}
            onChange={(event) => {
              const { value } = event.target;
              const rest = Object.fromEntries(
                Object.entries(filters).filter(
                  ([field]) => field !== column.field
                )
              );
              setFilters(
                value === "" ? rest : { ...rest, [column.field]: value }
              );
            }}
            value={filters[column.field] ?? ""}
          >
            <NativeSelectOption value="">
              {`${column.label}: ${text.all}`}
            </NativeSelectOption>
            {Object.entries(column.filter ?? {}).map(
              ([value, name = value]) => (
                <NativeSelectOption key={value} value={value}>
                  {name}
                </NativeSelectOption>
              )
            )}
          </NativeSelect>
        ))}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button className="ml-auto" variant="outline" />}
          >
            {text.columns}
            <ChevronDownIcon aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuGroup>
              <DropdownMenuLabel>{text.columns}</DropdownMenuLabel>
              {columns.map((column) => (
                <DropdownMenuCheckboxItem
                  checked={!hidden.has(column.field)}
                  key={column.field}
                  onCheckedChange={(checked) => {
                    const next = new Set(hidden);
                    if (checked) {
                      next.delete(column.field);
                    } else {
                      next.add(column.field);
                    }
                    setHidden(next);
                  }}
                >
                  {column.label}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <QueryBoundary
        renderFailure={(error, again) => (
          <DataTableFailure again={again} error={error} text={text} />
        )}
        reading={JSON.stringify(listArgs)}
      >
        <DataTableRows
          args={listArgs}
          // Other arguments, another list: its selection starts empty.
          key={JSON.stringify(listArgs)}
          bulkActions={bulk}
          columns={shown}
          empty={empty}
          label={label}
          narrowed={narrowed}
          onSort={(field) => {
            setSort(nextSort(sort, field));
          }}
          pageSize={pageSize}
          query={query}
          rowActions={menu}
          state={state}
          text={text}
        />
      </QueryBoundary>
    </div>
  );
};
