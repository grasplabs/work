import { Badge } from "@grasp-os/ui/components/badge";
import { Input } from "@grasp-os/ui/components/input";
import { Tabs, TabsList, TabsTrigger } from "@grasp-os/ui/components/tabs";
import { ArrowDownIcon, ArrowUpIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent, RefObject } from "react";

import {
  cellText,
  columnName,
  columnStarts,
  delimitedOf,
  editedWorkbook,
  gridWindow,
  jsonOf,
  loadExcelJs,
  maxColumnWidth,
  minColumnWidth,
  readXlsx,
  rowOrder,
  sheetFromText,
  valueOfInput,
  withEdits,
  xlsxOf,
  xlsxWithEdits,
} from "./spreadsheet-model.ts";
import type {
  CellEdit,
  CellValue,
  SortDirection,
  Workbook,
} from "./spreadsheet-model.ts";
import type { ViewerFile, ViewerHandle } from "./viewer-handle.ts";
import {
  holdNothing,
  typing,
  useDocumentKeys,
  useFileBytes,
  ViewerFailed,
  ViewerLoading,
  ViewerRoot,
} from "./viewer-parts.tsx";

// A spreadsheet in the Artifact workspace: an Excel workbook as it came
// (ExcelJS, loaded only with one), a CSV or TSV file, or the text the Brain
// kept of a table. A grid drawn only where it is in view, so a sheet of
// many thousand rows scrolls as smoothly as one of ten: the columns'
// letters kept at its top and the rows' numbers at its start, each
// column as wide as the file says, dragged wider at its header's edge, a
// press on the header sorting by it (up, down, as it came), and a filter
// keeping the rows that hold its words. Above it, the cell chosen and its
// value; below it, the workbook's sheets, where it has more than one.
// Where the person may write the file, a cell is edited in place
// (double-click, Enter, F2 or typing; Enter, Tab and the arrows move on,
// Escape lets it be), and the page's Save writes the next version: an
// Excel file with every other cell, style and formula kept, or the CSV.

/** The grid's measures, in pixels. */
const rowHeight = 28;
const headHeight = 28;
const rowHeadWidth = 56;

const styles = stylex.create({
  // Above the grid: the cell chosen and its value, then the filter.
  bar: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    flexShrink: 0,
    boxSizing: "border-box",
    minHeight: "2.75rem",
    paddingInline: space["3"],
    paddingBlock: space["1"],
    backgroundColor: colors.card,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  address: {
    flexShrink: 0,
    minWidth: "3.5rem",
    fontFamily: font.mono,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  formula: { flexGrow: 1, minWidth: "6rem" },
  filter: { width: "14rem", flexShrink: 1, minWidth: "8rem" },
  // The grid's view, scrolling both ways.
  view: {
    position: "relative",
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
    overflow: "auto",
    overscrollBehavior: "contain",
    backgroundColor: colors.card,
    outline: "none",
  },
  // The grid: a table whose rows and cells are placed where they fall,
  // only those in view drawn.
  sheet: {
    display: "block",
    position: "relative",
    borderCollapse: "separate",
    borderSpacing: 0,
    outline: "none",
  },
  group: { display: "contents" },
  sheetSize: (width: number, height: number) => ({
    width: `${width}px`,
    height: `${height}px`,
  }),
  // The columns' letters, kept at the top as the rows scroll.
  head: {
    position: "sticky",
    insetBlockStart: 0,
    zIndex: 2,
    height: `${headHeight}px`,
    backgroundColor: colors.muted,
  },
  row: { position: "absolute", insetInlineStart: 0, height: `${rowHeight}px` },
  rowAt: (top: number, width: number) => ({
    top: `${top}px`,
    width: `${width}px`,
  }),
  cell: {
    position: "absolute",
    insetBlockStart: 0,
    textAlign: "start",
    fontWeight: "inherit",
    boxSizing: "border-box",
    height: "100%",
    overflow: "hidden",
    paddingInline: space["2"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: `${rowHeight - 1}px`,
    color: colors.foreground,
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontVariantNumeric: "tabular-nums",
    borderInlineEndWidth: size.hairline,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
    cursor: "cell",
    userSelect: "none",
  },
  cellAt: (left: number, width: number) => ({
    left: `${left}px`,
    width: `${width}px`,
  }),
  number: { textAlign: "end" },
  headRow: { fontWeight: font.weightMedium },
  // The cell written in place: its field may run wider than it.
  editing: { overflow: "visible", zIndex: 2 },
  chosen: {
    outlineWidth: "2px",
    outlineStyle: "solid",
    outlineColor: colors.ring,
    outlineOffset: "-2px",
    zIndex: 1,
  },
  // The columns' and rows' own heads: quiet, kept in view.
  colHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: space["1"],
    paddingInline: space["2"],
    borderWidth: 0,
    borderInlineEndWidth: size.hairline,
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
    backgroundColor: colors.muted,
    color: colors.mutedForeground,
    fontSize: font.textXs,
    cursor: "pointer",
  },
  colHeadSorted: { color: colors.foreground },
  rowHead: {
    position: "sticky",
    insetInlineStart: 0,
    zIndex: 1,
    width: `${rowHeadWidth}px`,
    textAlign: "end",
    backgroundColor: colors.muted,
    color: colors.mutedForeground,
    fontSize: font.textXs,
    cursor: "default",
  },
  corner: {
    position: "sticky",
    insetInlineStart: 0,
    zIndex: 3,
    width: `${rowHeadWidth}px`,
    backgroundColor: colors.muted,
    cursor: "default",
  },
  // A column header's edge, dragged to widen or narrow its column.
  resize: {
    position: "absolute",
    insetBlock: 0,
    insetInlineEnd: "-4px",
    zIndex: 1,
    width: "8px",
    cursor: "col-resize",
    backgroundColor: {
      default: "transparent",
      ":hover": `color-mix(in oklch, ${colors.ring} 40%, transparent)`,
    },
  },
  // The header's letters, a press sorting by the column.
  sortButton: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: space["1"],
    width: "100%",
    height: "100%",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.ring}` },
  },
  sortMark: { display: "flex", flexShrink: 0 },
  // The cell edited in place.
  editor: {
    position: "absolute",
    insetBlockStart: 0,
    zIndex: 2,
    boxSizing: "border-box",
    height: "100%",
    margin: 0,
    paddingInline: space["2"],
    borderWidth: "2px",
    borderStyle: "solid",
    borderColor: colors.ring,
    backgroundColor: colors.card,
    fontFamily: font.sans,
    fontSize: font.textSm,
    color: colors.foreground,
    outline: "none",
  },
  // Below the grid: the workbook's sheets.
  tabs: {
    flexShrink: 0,
    overflowX: "auto",
    paddingInline: space["3"],
    backgroundColor: colors.card,
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
});

/** Where a spreadsheet's file came from, as the viewer reads it. */
export type SheetFileKind = "xlsx" | "csv" | "tsv";

/** The workbook read: its kind, and for an Excel file its bytes, which Save writes into. */
interface Loaded {
  key: string;
  book: Workbook | undefined;
  original: ArrayBuffer | undefined;
}

/** Reads the workbook of `kind` in `bytes`. Outside the component: the React Compiler doesn't compile `try`. */
const readBook = async (
  bytes: ArrayBuffer,
  kind: SheetFileKind,
  name: string
): Promise<Workbook | undefined> => {
  try {
    if (kind === "xlsx") {
      return await readXlsx(bytes, await loadExcelJs());
    }
    const text = new TextDecoder().decode(bytes);
    return {
      sheets: [sheetFromText(text, name, kind === "tsv" ? "\t" : undefined)],
    };
  } catch {
    return undefined;
  }
};

/** Loads ExcelJS, for a card's hover: nothing is read. */
export const warmSheetEngine = async (): Promise<void> => {
  await loadExcelJs();
};

/** A name a file system takes, from `title`, ending in `.extension`. */
const fileNameOf = (title: string, extension: string): string =>
  `${
    title
      .replace(/\.[a-z0-9]{1,8}$/iu, "")
      .replaceAll(/[\\/:*?"<>|]/gu, " ")
      .trim() || "Spreadsheet"
  }.${extension}`;

/** The grid's scroll and view, followed as they change. */
const useScrollView = (view: RefObject<HTMLElement | null>, ready: boolean) => {
  const [at, setAt] = useState({ top: 0, left: 0, width: 0, height: 0 });
  useEffect(() => {
    const element = view.current;
    if (element === null || !ready) {
      return holdNothing;
    }
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        setAt({
          top: element.scrollTop,
          left: element.scrollLeft,
          width: element.clientWidth,
          height: element.clientHeight,
        });
      });
    };
    measure();
    element.addEventListener("scroll", measure, { passive: true });
    const watcher =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    watcher?.observe(element);
    return () => {
      cancelAnimationFrame(frame);
      element.removeEventListener("scroll", measure);
      watcher?.disconnect();
    };
  }, [view, ready]);
  return at;
};

/** A cell chosen: its row in the sheet (not as sorted) and its column. */
interface Spot {
  row: number;
  column: number;
}

/** A cell being written: where, what is typed so far, and whether in the cell or above the grid. */
interface Draft extends Spot {
  text: string;
  inCell: boolean;
}

/** How a column is sorted, as `aria-sort` says it. */
const ariaSortOf = (
  sorted: SortDirection | undefined
): "none" | "ascending" | "descending" => {
  if (sorted === undefined) {
    return "none";
  }
  return sorted === "asc" ? "ascending" : "descending";
};

/** A column's edge being dragged: which, from where, and how wide it was. */
interface Resizing {
  column: number;
  x: number;
  width: number;
}

/** Where the file came from, as the viewer takes it. */
interface SheetFile {
  url: string;
  kind: SheetFileKind;
  fileName: string;
}

/**
 * The workbook shown: the text kept, read at once, or the file once its
 * bytes are fetched and read; `failed` where the file couldn't be.
 */
const useWorkbook = (
  file: SheetFile | undefined,
  text: string | undefined,
  title: string
) => {
  const bytes = useFileBytes(file?.url);
  const [loaded, setLoaded] = useState<Loaded>();
  const fileBytes = bytes.state === "ready" ? bytes.bytes : undefined;
  useEffect(() => {
    if (file === undefined || fileBytes === undefined) {
      return holdNothing;
    }
    let gone = false;
    void (async () => {
      const book = await readBook(fileBytes, file.kind, title);
      if (!gone) {
        setLoaded({ key: file.url, book, original: fileBytes });
      }
    })();
    return () => {
      gone = true;
    };
  }, [file, fileBytes, title]);
  if (file === undefined) {
    const book = { sheets: [sheetFromText(text ?? "", title)] };
    return {
      current: { key: "text", book, original: undefined },
      failed: false,
    };
  }
  const current = loaded?.key === file.url ? loaded : undefined;
  return {
    current,
    failed:
      bytes.state === "failed" ||
      (current !== undefined && current.book === undefined),
  };
};

/** The sheet shown, as typed over, sorted and filtered, and the part of its grid in view. */
const useSheetLayout = ({
  book,
  active,
  edits,
  widths,
  sort,
  query,
  view,
}: {
  book: Workbook | undefined;
  active: number;
  edits: readonly CellEdit[];
  widths: Record<number, number[]>;
  sort: { column: number; direction: SortDirection } | undefined;
  query: string;
  view: RefObject<HTMLElement | null>;
}) => {
  const sheetAt = Math.min(active, (book?.sheets.length ?? 1) - 1);
  const sheet = book?.sheets[sheetAt];
  const rows = sheet === undefined ? [] : withEdits(sheet.rows, edits, sheetAt);
  const columns = rows[0]?.length ?? 0;
  const columnWidths = widths[sheetAt] ?? sheet?.widths ?? [];
  const starts = columnStarts(columnWidths);
  const order = rowOrder(rows, { sort, query });
  const scroll = useScrollView(view, sheet !== undefined);
  // Before the view is measured (or where it never is): a large window's worth.
  const viewHeight = scroll.height || 600;
  const shown = gridWindow({
    rows: order.length,
    rowHeight,
    starts,
    top: Math.max(0, scroll.top - headHeight),
    left: Math.max(0, scroll.left - rowHeadWidth),
    height: viewHeight,
    width: scroll.width || 1200,
  });
  return {
    sheetAt,
    sheet,
    rows,
    columns,
    columnWidths,
    starts,
    order,
    viewHeight,
    visibleColumns: Array.from(
      { length: Math.max(0, shown.lastColumn - shown.firstColumn + 1) },
      (_, at) => shown.firstColumn + at
    ),
    visibleRows: order.slice(shown.firstRow, shown.lastRow + 1),
    firstRow: shown.firstRow,
    width: rowHeadWidth + (starts.at(-1) ?? 0),
    height: headHeight + order.length * rowHeight,
  };
};

/** The file as edited, to save: an Excel file written over the original, or the delimited text. */
const editedFileOf = async ({
  file,
  original,
  book,
  edits,
}: {
  file: SheetFile;
  original: ArrayBuffer | undefined;
  book: Workbook;
  edits: readonly CellEdit[];
}): Promise<ViewerFile> => {
  if (file.kind === "xlsx" && original !== undefined) {
    return {
      name: file.fileName,
      bytes: await xlsxWithEdits(
        original,
        book,
        [...edits],
        await loadExcelJs()
      ),
    };
  }
  const rows = editedWorkbook(book, [...edits]).sheets[0]?.rows ?? [];
  return {
    name: file.fileName,
    bytes: new TextEncoder().encode(
      delimitedOf(rows, file.kind === "tsv" ? "\t" : ",")
    ),
  };
};

/** The workbook as shown, as a download of `format`: CSV and JSON the sheet shown. */
const downloadOf = async (
  book: Workbook,
  sheetAt: number,
  title: string,
  format: "xlsx" | "csv" | "json"
): Promise<ViewerFile> => {
  if (format === "xlsx") {
    return {
      name: fileNameOf(title, "xlsx"),
      bytes: await xlsxOf(book, await loadExcelJs()),
    };
  }
  const rows = book.sheets[sheetAt]?.rows ?? [];
  return {
    name: fileNameOf(title, format),
    bytes: new TextEncoder().encode(
      format === "csv" ? delimitedOf(rows) : jsonOf(rows)
    ),
  };
};

/** What Export and Save take from the viewer, put in `handle` while it is drawn. */
const useSheetActions = ({
  handle,
  loaded,
  edits,
  sheetAt,
  file,
  writes,
  title,
}: {
  handle: ViewerHandle;
  loaded: Loaded | undefined;
  edits: readonly CellEdit[];
  sheetAt: number;
  file: SheetFile | undefined;
  writes: boolean;
  title: string;
}) => {
  useEffect(() => {
    const owner = {};
    const book = loaded?.book;
    if (book !== undefined) {
      const edited = editedWorkbook(book, [...edits]);
      handle.attach(owner, {
        download: async (format) =>
          await downloadOf(edited, sheetAt, title, format),
        ...(file === undefined || !writes
          ? {}
          : {
              edited: async () =>
                await editedFileOf({
                  file,
                  original: loaded?.original,
                  book,
                  edits,
                }),
            }),
      });
    }
    return () => {
      handle.detach(owner);
    };
  }, [handle, loaded, edits, sheetAt, file, writes, title]);
};

/** Above the grid: the cell chosen and its value (written there too), the filter, and how many rows and columns. */
const SheetBar = ({
  address,
  value,
  writes,
  query,
  filter,
  rows,
  columns,
  onValueChange,
  onValueKey,
  onQueryChange,
  onQueryEscape,
}: {
  address: string;
  value: string;
  writes: boolean;
  query: string;
  filter: RefObject<HTMLInputElement | null>;
  rows: number;
  columns: number;
  onValueChange: (typed: string) => void;
  onValueKey: (event: KeyboardEvent<HTMLInputElement>) => void;
  onQueryChange: (query: string) => void;
  onQueryEscape: () => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.bar)}>
      <span aria-label={t`Cell chosen`} {...stylex.props(styles.address)}>
        {address}
      </span>
      <Input
        aria-label={t`Value of ${address}`}
        onKeyDown={onValueKey}
        onValueChange={onValueChange}
        readOnly={!writes}
        size="sm"
        style={styles.formula}
        value={value}
      />
      <Input
        aria-label={t`Filter rows`}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onQueryEscape();
          }
        }}
        onValueChange={onQueryChange}
        placeholder={t`Filter rows`}
        ref={filter}
        size="sm"
        style={styles.filter}
        type="search"
        value={query}
      />
      <Badge variant="secondary">
        {t`${plural(rows, { one: "# row", other: "# rows" })} · ${plural(columns, { one: "# column", other: "# columns" })}`}
      </Badge>
    </div>
  );
};

/** A column's head: its letters, sorting by it when pressed, and its edge, dragged to widen it. */
const ColumnHead = ({
  column,
  left,
  width,
  sorted,
  onSort,
  onResizeStart,
  onResizeMove,
  onResizeEnd,
}: {
  column: number;
  left: number;
  width: number;
  sorted: SortDirection | undefined;
  onSort: () => void;
  onResizeStart: (x: number) => void;
  onResizeMove: (event: PointerEvent<HTMLElement>) => void;
  onResizeEnd: () => void;
}) => {
  const { t } = useLingui();
  const letters = columnName(column);
  return (
    <th
      aria-colindex={column + 2}
      aria-sort={ariaSortOf(sorted)}
      scope="col"
      {...stylex.props(
        styles.cell,
        styles.colHead,
        sorted !== undefined && styles.colHeadSorted,
        styles.cellAt(left, width)
      )}
    >
      <button
        aria-label={t`Sort by column ${letters}`}
        onClick={onSort}
        type="button"
        {...stylex.props(styles.sortButton)}
      >
        {letters}
        {sorted === undefined ? null : (
          <span {...stylex.props(styles.sortMark)}>
            <Icon icon={sorted === "asc" ? ArrowUpIcon : ArrowDownIcon} />
          </span>
        )}
      </button>
      <span
        aria-hidden="true"
        onPointerCancel={onResizeEnd}
        onPointerDown={(event) => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          onResizeStart(event.clientX);
        }}
        onPointerMove={onResizeMove}
        onPointerUp={onResizeEnd}
        {...stylex.props(styles.resize)}
      />
    </th>
  );
};

/** The cell being written in place: Enter and Tab write it and move on, Escape lets it be. */
const CellEditor = ({
  address,
  text,
  width,
  onText,
  onFinish,
}: {
  address: string;
  text: string;
  width: number;
  onText: (text: string) => void;
  /** Ends editing, writing what was typed where `keep`, then moves by `step` (rows, columns). */
  onFinish: (keep: boolean, step?: readonly [number, number]) => void;
}) => {
  const { t } = useLingui();
  // Set as editing ends, so the field's blur as it goes writes nothing more.
  const closing = useRef(false);
  const finish = (keep: boolean, step?: readonly [number, number]) => {
    closing.current = true;
    onFinish(keep, step);
  };
  return (
    <input
      aria-label={t`Edit ${address}`}
      // The cell is written as soon as editing starts.
      autoFocus
      onBlur={() => {
        if (!closing.current) {
          finish(true);
        }
      }}
      onChange={(event) => {
        onText(event.target.value);
      }}
      onKeyDown={(event) => {
        const moves: Record<string, readonly [number, number]> = {
          Enter: [event.shiftKey ? -1 : 1, 0],
          Tab: [0, event.shiftKey ? -1 : 1],
        };
        const step = moves[event.key];
        if (step !== undefined) {
          event.preventDefault();
          finish(true, step);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }
      }}
      value={text}
      {...stylex.props(styles.editor, styles.cellAt(0, Math.max(width, 120)))}
    />
  );
};

/** A spreadsheet (see the file's head). */
export const SpreadsheetViewer = ({
  title,
  file,
  text,
  editable,
  handle,
  onDirtyChange,
}: {
  title: string;
  /** The file as it came, when kept: an Excel file, a CSV or a TSV. */
  file?: SheetFile | undefined;
  /** The text the Brain kept, read where no file is. */
  text?: string | undefined;
  /** Whether the person may write its next version: cells are edited in place. */
  editable: boolean;
  handle: ViewerHandle;
  /** Whether a cell was changed since it was read: the page's Save shows. */
  onDirtyChange: (dirty: boolean) => void;
}) => {
  const { t } = useLingui();
  const { current, failed } = useWorkbook(file, text, title);
  const [active, setActive] = useState(0);
  const [edits, setEdits] = useState<CellEdit[]>([]);
  const [sort, setSort] = useState<{
    column: number;
    direction: SortDirection;
  }>();
  const [query, setQuery] = useState("");
  const [widths, setWidths] = useState<Record<number, number[]>>({});
  const [spot, setSpot] = useState<Spot>({ row: 0, column: 0 });
  const [draft, setDraft] = useState<Draft>();
  const [resizing, setResizing] = useState<Resizing>();
  const view = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLTableElement>(null);
  const filter = useRef<HTMLInputElement>(null);
  const dirtySaid = useRef(onDirtyChange);
  // Only a file kept as it came is written, by one who may.
  const writes = editable && file !== undefined;
  const book = current?.book;
  const layout = useSheetLayout({
    book,
    active,
    edits,
    widths,
    sort,
    query,
    view,
  });
  const { sheetAt, rows, columns, columnWidths, starts, order } = layout;
  // Save shows once a cell changed.
  useEffect(() => {
    dirtySaid.current = onDirtyChange;
  });
  useEffect(() => {
    dirtySaid.current(edits.length > 0);
  }, [edits.length]);
  useSheetActions({
    handle,
    loaded: current,
    edits,
    sheetAt,
    file,
    writes,
    title,
  });
  // ⌘F filters the rows.
  useDocumentKeys((event) => {
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      event.key.toLowerCase() === "f"
    ) {
      event.preventDefault();
      filter.current?.select();
    }
  });
  /** Brings `target` into the grid's view, its row and column. */
  const reveal = (target: Spot) => {
    const element = view.current;
    const place = order.indexOf(target.row);
    if (element === null || place === -1) {
      return;
    }
    const top = place * rowHeight;
    const bottom = top + rowHeight + headHeight;
    if (top < element.scrollTop) {
      element.scrollTop = top;
    } else if (bottom > element.scrollTop + element.clientHeight) {
      element.scrollTop = bottom - element.clientHeight;
    }
    const left = starts[target.column] ?? 0;
    const right = (starts[target.column + 1] ?? left) + rowHeadWidth;
    if (left < element.scrollLeft) {
      element.scrollLeft = left;
    } else if (right > element.scrollLeft + element.clientWidth) {
      element.scrollLeft = right - element.clientWidth;
    }
  };
  /** Chooses the cell `rowsDown` rows and `columnsAcross` columns from the one chosen, as shown. */
  const move = (rowsDown: number, columnsAcross: number) => {
    const place = Math.max(0, order.indexOf(spot.row));
    const row =
      order[Math.min(order.length - 1, Math.max(0, place + rowsDown))];
    const column = Math.min(
      columns - 1,
      Math.max(0, spot.column + columnsAcross)
    );
    if (row === undefined || column < 0) {
      return;
    }
    setSpot({ row, column });
    reveal({ row, column });
  };
  const write = (at: Spot, typed: string) => {
    const value: CellValue = valueOfInput(typed);
    const before = rows[at.row]?.[at.column] ?? null;
    if (cellText(before) === cellText(value)) {
      return;
    }
    setEdits([
      ...edits,
      { sheet: sheetAt, row: at.row, column: at.column, value },
    ]);
  };
  const startEditing = (at: Spot, typed?: string) => {
    if (!writes) {
      return;
    }
    setDraft({
      ...at,
      text: typed ?? cellText(rows[at.row]?.[at.column] ?? null),
      inCell: true,
    });
  };
  const finish = (keep: boolean, step?: readonly [number, number]) => {
    if (draft !== undefined && keep) {
      write(draft, draft.text);
    }
    setDraft(undefined);
    grid.current?.focus({ preventScroll: true });
    if (step !== undefined) {
      move(step[0], step[1]);
    }
  };
  const onGridKey = (event: KeyboardEvent<HTMLTableElement>) => {
    if (
      typing(event.target) ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return;
    }
    const page = Math.floor(layout.viewHeight / rowHeight) - 1;
    const keys: Record<string, () => void> = {
      ArrowDown: () => {
        move(1, 0);
      },
      ArrowUp: () => {
        move(-1, 0);
      },
      ArrowRight: () => {
        move(0, 1);
      },
      ArrowLeft: () => {
        move(0, -1);
      },
      Tab: () => {
        move(0, event.shiftKey ? -1 : 1);
      },
      Enter: () => {
        if (writes) {
          startEditing(spot);
        } else {
          move(event.shiftKey ? -1 : 1, 0);
        }
      },
      F2: () => {
        startEditing(spot);
      },
      Home: () => {
        move(0, -columns);
      },
      End: () => {
        move(0, columns);
      },
      PageDown: () => {
        move(page, 0);
      },
      PageUp: () => {
        move(-page, 0);
      },
      Delete: () => {
        if (writes) {
          write(spot, "");
        }
      },
      Backspace: () => {
        if (writes) {
          write(spot, "");
        }
      },
    };
    const action = keys[event.key];
    if (action !== undefined) {
      event.preventDefault();
      action();
      return;
    }
    // Typing a character writes over the cell, as in a spreadsheet.
    if (event.key.length === 1 && writes) {
      event.preventDefault();
      startEditing(spot, event.key);
    }
  };
  const onResizeMove = (event: PointerEvent<HTMLElement>) => {
    if (resizing === undefined) {
      return;
    }
    const next = Math.min(
      maxColumnWidth,
      Math.max(minColumnWidth, resizing.width + event.clientX - resizing.x)
    );
    const changed = [...columnWidths];
    changed[resizing.column] = next;
    setWidths({ ...widths, [sheetAt]: changed });
  };
  const toggleSort = (column: number) => {
    if (sort?.column !== column) {
      setSort({ column, direction: "asc" });
    } else if (sort.direction === "asc") {
      setSort({ column, direction: "desc" });
    } else {
      setSort(undefined);
    }
  };
  if (failed) {
    return (
      <ViewerRoot kind="sheet" label={title}>
        <ViewerFailed />
      </ViewerRoot>
    );
  }
  if (book === undefined || layout.sheet === undefined) {
    return (
      <ViewerRoot kind="sheet" label={title}>
        <ViewerLoading label={t`Opening the spreadsheet`} />
      </ViewerRoot>
    );
  }
  const address = `${columnName(spot.column)}${spot.row + 1}`;
  const drafted =
    draft !== undefined &&
    draft.row === spot.row &&
    draft.column === spot.column;
  return (
    <ViewerRoot kind="sheet" label={title}>
      <SheetBar
        address={address}
        columns={columns}
        filter={filter}
        onQueryChange={setQuery}
        onQueryEscape={() => {
          setQuery("");
          grid.current?.focus({ preventScroll: true });
        }}
        onValueChange={(typed) => {
          setDraft({ ...spot, text: typed, inCell: false });
        }}
        onValueKey={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            finish(true, [1, 0]);
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            finish(false);
          }
        }}
        query={query}
        rows={order.length - 1}
        value={
          drafted ? draft.text : cellText(rows[spot.row]?.[spot.column] ?? null)
        }
        writes={writes}
      />
      <div ref={view} {...stylex.props(styles.view)}>
        <table
          aria-colcount={columns + 1}
          aria-label={layout.sheet.name}
          aria-rowcount={order.length + 1}
          onKeyDown={onGridKey}
          ref={grid}
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-to-interactive-role -- a table the keys move through is a grid, ARIA's own grid pattern
          role="grid"
          tabIndex={0}
          {...stylex.props(
            styles.sheet,
            styles.sheetSize(layout.width, layout.height)
          )}
        >
          <thead {...stylex.props(styles.group)}>
            <tr
              aria-rowindex={1}
              {...stylex.props(
                styles.head,
                styles.sheetSize(layout.width, headHeight)
              )}
            >
              <td {...stylex.props(styles.cell, styles.corner)} />
              {layout.visibleColumns.map((column) => (
                <ColumnHead
                  column={column}
                  key={column}
                  left={rowHeadWidth + (starts[column] ?? 0)}
                  onResizeEnd={() => {
                    setResizing(undefined);
                  }}
                  onResizeMove={onResizeMove}
                  onResizeStart={(x) => {
                    setResizing({
                      column,
                      x,
                      width: columnWidths[column] ?? 0,
                    });
                  }}
                  onSort={() => {
                    toggleSort(column);
                  }}
                  sorted={sort?.column === column ? sort.direction : undefined}
                  width={columnWidths[column] ?? 0}
                />
              ))}
            </tr>
          </thead>
          <tbody {...stylex.props(styles.group)}>
            {layout.visibleRows.map((row, offset) => {
              const place = layout.firstRow + offset;
              return (
                <tr
                  aria-rowindex={place + 2}
                  key={row}
                  {...stylex.props(
                    styles.row,
                    styles.rowAt(headHeight + place * rowHeight, layout.width),
                    row === 0 && styles.headRow
                  )}
                >
                  <th
                    scope="row"
                    {...stylex.props(styles.cell, styles.rowHead)}
                  >
                    {row + 1}
                  </th>
                  {layout.visibleColumns.map((column) => {
                    const value = rows[row]?.[column] ?? null;
                    const isChosen = spot.row === row && spot.column === column;
                    const editing =
                      draft !== undefined &&
                      draft.inCell &&
                      draft.row === row &&
                      draft.column === column;
                    return (
                      <td
                        aria-colindex={column + 2}
                        aria-selected={isChosen}
                        key={column}
                        onDoubleClick={() => {
                          if (!editing) {
                            startEditing({ row, column });
                          }
                        }}
                        onPointerDown={() => {
                          setSpot({ row, column });
                        }}

                        // The grid keeps the focus; the cell chosen is marked.
                        tabIndex={-1}
                        {...stylex.props(
                          styles.cell,
                          typeof value === "number" && styles.number,
                          isChosen && styles.chosen,
                          editing && styles.editing,
                          styles.cellAt(
                            rowHeadWidth + (starts[column] ?? 0),
                            columnWidths[column] ?? 0
                          )
                        )}
                      >
                        {editing ? (
                          <CellEditor
                            address={address}
                            onFinish={finish}
                            onText={(typed) => {
                              setDraft({ ...draft, text: typed });
                            }}
                            text={draft.text}
                            width={columnWidths[column] ?? 0}
                          />
                        ) : (
                          cellText(value)
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {book.sheets.length > 1 ? (
        <div {...stylex.props(styles.tabs)}>
          <Tabs
            onValueChange={(value) => {
              if (value !== null) {
                setActive(Number(value));
                setSpot({ row: 0, column: 0 });
                setSort(undefined);
                setDraft(undefined);
              }
            }}
            value={String(sheetAt)}
          >
            <TabsList aria-label={t`Sheets`} variant="line">
              {book.sheets.map((each, at) => (
                <TabsTrigger key={each.name} value={String(at)}>
                  {each.name}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>
      ) : null}
    </ViewerRoot>
  );
};
