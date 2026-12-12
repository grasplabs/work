import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  AddWorksheetMergeAllCommand,
  RemoveWorksheetMergeCommand,
  ResetBackgroundColorCommand,
  SetBoldCommand,
  SetItalicCommand,
  SetStrikeThroughCommand,
  SetUnderlineCommand,
  UniverSheetsCorePreset,
} from "@univerjs/preset-sheets-core";
import {
  BooleanNumber,
  BorderStyleTypes,
  BorderType,
  CommandType,
  createUniver,
  defaultTheme,
  HorizontalAlign,
  LocaleType,
  mergeLocales,
  WrapStrategy,
} from "@univerjs/presets";
import type {
  FUniver,
  ILanguagePack,
  IWorkbookData,
  Theme,
} from "@univerjs/presets";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { lightness, rgb, token } from "../../../brain/dot-ink.ts";
import { onResolvedThemeChange } from "../../theme.ts";
import { delimitedOf, jsonOf, loadExcelJs } from "./spreadsheet-model.ts";
import type {
  SheetAlign,
  SheetControls,
  SheetFormat,
  ViewerFile,
  ViewerHandle,
} from "./viewer-handle.ts";
import {
  holdNothing,
  useFileBytes,
  ViewerFailed,
  ViewerLoading,
  ViewerRoot,
} from "./viewer-parts.tsx";
import {
  delimitedOfSnapshot,
  entriesOf,
  rowsOfSheet,
  snapshotOfText,
  snapshotOfXlsx,
  xlsxOfSnapshot,
} from "./workbook-bridge.ts";
import type { ReadWorkbook } from "./workbook-bridge.ts";

// As text, with this chunk: the build keeps one stylesheet of the app's
// own (lean-parts.ts), and Univer's rules, some of them global, hold only
// while a grid is on the page (`showUniverStyles`).
import univerStyles from "@univerjs/preset-sheets-core/lib/index.css?inline";

/** A workbook as Univer's facade gives it. */
type FWorkbook = ReturnType<FUniver["createWorkbook"]>;

// A spreadsheet in the Artifact workspace, drawn by Univer's sheets (its
// open-source preset, Apache-2.0): an Excel workbook as it came (read and
// written through ExcelJS, workbook-bridge.ts), a CSV or TSV file, or
// the text the Brain kept of a table. Full-bleed under the workspace's
// bar: Univer's formula bar over the grid, its sheets' tabs and the sum
// of the cells chosen under it; formulas, number formats, styles,
// resizing, frozen panes, drag-fill and undo are Univer's own. Its own
// header and toolbar are turned off through its options: the ribbon
// docked under the bar is Grasp's (sheet-ribbon.tsx), acting through the
// page's handle (`SheetControls`). Where the person may write the file
// the grid is editable and Save writes the next version (an Excel file
// as the bridge writes one, or the CSV or TSV again); else it is read
// only. Univer is mounted in an effect, outside React's own tree:
// `mountSheet` makes it and gives back how to take it down. Univer draws
// in the page's language where it has one (German, Spanish, French;
// English for Dutch, which it lacks), and in Damsko's colours, light or
// dark (`themeOf`).

const styles = stylex.create({
  // Where Univer is mounted: the viewer's whole ground.
  grid: {
    position: "relative",
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
  },
  // Univer's own mount in it, made fresh each time.
  mount: { position: "absolute", inset: 0 },
});

/** Where a spreadsheet's file came from, as the viewer reads it. */
export type SheetFileKind = "xlsx" | "csv" | "tsv";

/** The file as the viewer takes it. */
interface SheetFile {
  url: string;
  kind: SheetFileKind;
  fileName: string;
}

/** Univer's workbook id: one workbook to each Univer the viewer makes. */
const workbookId = "grasp-sheet";

/** The currency the ribbon's Currency writes. */
const currencyPattern = '"€"#,##0.00';

/** Each number format the ribbon offers, as Excel's pattern. */
const numberPatterns = {
  general: "General",
  number: "#,##0.00",
  currency: currencyPattern,
  percent: "0.00%",
  date: "yyyy-mm-dd",
} as const;

/** A language pack's module as its pack: Univer types each module's default as `any`. */
const packOf = async (
  loading: Promise<{ default: ILanguagePack }>
): Promise<ILanguagePack> => {
  const { default: pack } = await loading;
  return pack;
};

/** Univer's language for the page's, and its pack, loaded as it is needed (Univer has no Dutch). */
const languages: Readonly<
  Record<string, readonly [LocaleType, () => Promise<ILanguagePack>]>
> = {
  de: [
    LocaleType.DE_DE,
    async () =>
      await packOf(import("@univerjs/preset-sheets-core/locales/de-DE")),
  ],
  es: [
    LocaleType.ES_ES,
    async () =>
      await packOf(import("@univerjs/preset-sheets-core/locales/es-ES")),
  ],
  fr: [
    LocaleType.FR_FR,
    async () =>
      await packOf(import("@univerjs/preset-sheets-core/locales/fr-FR")),
  ],
};

const english = [
  LocaleType.EN_US,
  async () =>
    await packOf(import("@univerjs/preset-sheets-core/locales/en-US")),
] as const;

/** Univer's language for the page's `locale`, English where it has none. */
const languageOf = (locale: string) =>
  languages[locale.split("-")[0] ?? ""] ?? english;

/** Loads Univer's engine and ExcelJS, for a card's hover: nothing is read. */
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

/** `[r, g, b]` as `#rrggbb`. */
const hexOf = (color: readonly number[]): string =>
  `#${color.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;

/** The colour `t` of the way from `from` to `to`. */
const mixOf = (
  from: readonly number[],
  to: readonly number[],
  t: number
): string =>
  hexOf(
    from.map((channel, at) =>
      Math.round(channel + ((to[at] ?? channel) - channel) * t)
    )
  );

/**
 * Univer's theme in Damsko's colours where `host` stands: its primary
 * ramp round the page's primary green (the brand's pine in dark, where
 * Damsko's primary is the light ink), its grays from the page's card to
 * its ink. Univer's ramps run light to dark whatever the mode: its own
 * dark mode picks the dark end.
 */
const themeOf = (host: Element, dark: boolean): Theme => {
  const card = rgb(token(host, "--damsko-card"));
  const ink = rgb(token(host, "--damsko-foreground"));
  const primary = rgb(
    token(host, dark ? "--damsko-brand-pine" : "--damsko-primary")
  );
  const [light, deep] =
    lightness(card) >= lightness(ink) ? [card, ink] : [ink, card];
  const white = [255, 255, 255];
  const black = [0, 0, 0];
  return {
    ...defaultTheme,
    primary: {
      50: mixOf(white, primary, 0.06),
      100: mixOf(white, primary, 0.12),
      200: mixOf(white, primary, 0.24),
      300: mixOf(white, primary, 0.4),
      400: mixOf(white, primary, 0.6),
      500: mixOf(white, primary, 0.8),
      600: hexOf(primary),
      700: mixOf(primary, black, 0.2),
      800: mixOf(primary, black, 0.4),
      900: mixOf(primary, black, 0.6),
    },
    gray: {
      0: hexOf(light),
      50: mixOf(light, deep, 0.03),
      100: mixOf(light, deep, 0.06),
      200: mixOf(light, deep, 0.12),
      300: mixOf(light, deep, 0.2),
      400: mixOf(light, deep, 0.38),
      500: mixOf(light, deep, 0.5),
      600: mixOf(light, deep, 0.6),
      700: mixOf(light, deep, 0.75),
      800: mixOf(light, deep, 0.85),
      900: mixOf(light, deep, 0.92),
      1000: hexOf(deep),
    },
  };
};

/** Whether the page is dark now: the root's `dark` class, as theme.js sets it. */
const isDark = (): boolean =>
  document.documentElement.classList.contains("dark");

/** The workbook read, with Univer's pack of the page's language. */
interface ReadSheet extends ReadWorkbook {
  language: LocaleType;
  pack: ILanguagePack;
}

/** Reads the workbook in `bytes` of `kind`, or text kept. Outside the component: the React Compiler doesn't compile `try`. */
const readSheet = async (
  source: { bytes: ArrayBuffer; kind: SheetFileKind } | { text: string },
  name: string,
  locale: string
): Promise<ReadSheet | undefined> => {
  try {
    const [language, loadPack] = languageOf(locale);
    const pack = await loadPack();
    if ("text" in source) {
      return {
        snapshot: snapshotOfText(source.text, name, workbookId),
        dropped: [],
        language,
        pack,
      };
    }
    if (source.kind === "xlsx") {
      const read = await snapshotOfXlsx(
        source.bytes,
        await loadExcelJs(),
        workbookId
      );
      return { ...read, language, pack };
    }
    const text = new TextDecoder().decode(source.bytes);
    return {
      snapshot: snapshotOfText(
        text,
        name,
        workbookId,
        source.kind === "tsv" ? "\t" : undefined
      ),
      dropped: [],
      language,
      pack,
    };
  } catch {
    return undefined;
  }
};

/** The workbook to draw: loading, read, or that it couldn't be. */
type SheetRead =
  | { state: "loading" }
  | { state: "ready"; read: ReadSheet }
  | { state: "failed" };

/** Reads the file (once its bytes are fetched), or the text kept, in the page's `locale`. */
const useSheetRead = (
  file: SheetFile | undefined,
  text: string | undefined,
  name: string,
  locale: string
): SheetRead => {
  const bytes = useFileBytes(file?.url);
  const [read, setRead] = useState<{ key: string; read: SheetRead }>();
  const fileBytes = bytes.state === "ready" ? bytes.bytes : undefined;
  const kind = file?.kind;
  const key = `${file?.url ?? "text"}#${locale}`;
  useEffect(() => {
    let source: Parameters<typeof readSheet>[0] | undefined;
    if (kind === undefined) {
      source = { text: text ?? "" };
    } else if (fileBytes !== undefined) {
      source = { bytes: fileBytes, kind };
    }
    if (source === undefined) {
      return holdNothing;
    }
    let gone = false;
    void (async () => {
      const made = await readSheet(source, name, locale);
      if (!gone) {
        setRead({
          key,
          read:
            made === undefined
              ? { state: "failed" }
              : { state: "ready", read: made },
        });
      }
    })();
    return () => {
      gone = true;
    };
  }, [kind, fileBytes, text, name, locale, key]);
  if (bytes.state === "failed") {
    return { state: "failed" };
  }
  return read?.key === key ? read.read : { state: "loading" };
};

/** What `mountSheet` takes. */
interface MountOptions {
  host: HTMLElement;
  read: ReadSheet;
  /** Whether the person may write it: an editable grid, Save and the ribbon. */
  writes: boolean;
  /** The file it came from; none for the text kept. */
  file: SheetFile | undefined;
  title: string;
  handle: ViewerHandle;
  onDirtyChange: (dirty: boolean) => void;
}

/**
 * The workbook as Univer holds it now, each formula in its cell: one
 * Univer shares between cells (`si`) is written into each from Univer.
 */
const resolvedSnapshot = (book: FWorkbook): IWorkbookData => {
  const snapshot = book.save();
  for (const [sheetId, sheet] of Object.entries(snapshot.sheets)) {
    const drawn = book.getSheetBySheetId(sheetId);
    for (const [row, cells] of entriesOf(sheet.cellData)) {
      for (const [column, cell] of entriesOf(cells)) {
        if (typeof cell.si === "string" && (cell.f ?? "") === "") {
          cell.f = drawn?.getRange(row, column).getFormula() ?? null;
        }
      }
    }
  }
  return snapshot;
};

/**
 * What the person may have changed of the workbook, to compare with what
 * it opened as: its sheets, cells, styles, merges, sizes and freeze. A
 * formula's result is left out (Univer works it out again as it opens),
 * as are the scroll and the zoom.
 */
const fingerprintOf = (snapshot: IWorkbookData): string =>
  JSON.stringify({
    order: snapshot.sheetOrder,
    styles: snapshot.styles,
    sheets: snapshot.sheetOrder.map((id) => {
      const sheet = snapshot.sheets[id];
      return {
        name: sheet?.name,
        hidden: sheet?.hidden,
        merges: sheet?.mergeData,
        freeze: sheet?.freeze,
        widths: entriesOf(sheet?.columnData).map(([column, data]) => [
          column,
          data.w,
        ]),
        heights: entriesOf(sheet?.rowData).map(([row, data]) => [row, data.h]),
        cells: entriesOf(sheet?.cellData).map(([row, cells]) => [
          row,
          entriesOf(cells).map(([column, cell]) => [
            column,
            cell.f ?? cell.si ?? null,
            cell.f === undefined && cell.si === undefined ? cell.v : null,
            cell.s ?? null,
          ]),
        ]),
      };
    }),
  });

/** Univer's `HorizontalAlign` as the ribbon's. */
const aligns = new Map<HorizontalAlign, SheetAlign>([
  [HorizontalAlign.LEFT, "left"],
  [HorizontalAlign.CENTER, "center"],
  [HorizontalAlign.RIGHT, "right"],
]);

/** The look of the cells chosen in `book`. */
const formatOf = (book: FWorkbook): SheetFormat => {
  const range = book.getActiveRange();
  const style = range?.getCellStyleData() ?? null;
  const freeze = book.getActiveSheet().getFreeze();
  return {
    bold: style?.bl === BooleanNumber.TRUE,
    italic: style?.it === BooleanNumber.TRUE,
    underline: style?.ul?.s === BooleanNumber.TRUE,
    strike: style?.st?.s === BooleanNumber.TRUE,
    align: aligns.get(style?.ht ?? HorizontalAlign.UNSPECIFIED),
    wrap: style?.tb === WrapStrategy.WRAP,
    merged: range?.isMerged() ?? false,
    frozen: freeze.xSplit > 0 || freeze.ySplit > 0,
  };
};

/** The ribbon's controls, acting on the cells chosen in `book`. */
const controlsOf = (api: FUniver, book: FWorkbook): SheetControls => {
  const chosen = () => book.getActiveRange();
  const marks = {
    bold: SetBoldCommand.id,
    italic: SetItalicCommand.id,
    underline: SetUnderlineCommand.id,
    strike: SetStrikeThroughCommand.id,
  };
  return {
    undo: () => {
      void api.undo();
    },
    redo: () => {
      void api.redo();
    },
    toggle: (mark) => {
      void api.executeCommand(marks[mark]);
    },
    numberFormat: (format) => {
      chosen()?.setNumberFormat(numberPatterns[format]);
    },
    fill: (color) => {
      if (color === null) {
        void api.executeCommand(ResetBackgroundColorCommand.id);
      } else {
        chosen()?.setBackgroundColor(color);
      }
    },
    borders: (borders) => {
      const kind = {
        all: BorderType.ALL,
        outside: BorderType.OUTSIDE,
        none: BorderType.NONE,
      }[borders];
      chosen()?.setBorder(kind, BorderStyleTypes.THIN, "#000000");
    },
    align: (align) => {
      // Univer's Facade names the right alignment `normal`.
      chosen()?.setHorizontalAlignment(align === "right" ? "normal" : align);
    },
    toggleWrap: () => {
      chosen()?.setWrap(!formatOf(book).wrap);
    },
    toggleMerge: () => {
      void api.executeCommand(
        formatOf(book).merged
          ? RemoveWorksheetMergeCommand.id
          : AddWorksheetMergeAllCommand.id
      );
    },
    freeze: (freeze) => {
      const sheet = book.getActiveSheet();
      const range = chosen()?.getRange();
      if (freeze === "none") {
        sheet.cancelFreeze();
        return;
      }
      const rows = {
        topRow: 1,
        firstColumn: 0,
        selection: range?.startRow ?? 0,
      }[freeze];
      const columns = {
        topRow: 0,
        firstColumn: 1,
        selection: range?.startColumn ?? 0,
      }[freeze];
      sheet.setFreeze({
        ySplit: rows,
        xSplit: columns,
        startRow: rows > 0 ? rows : -1,
        startColumn: columns > 0 ? columns : -1,
      });
    },
  };
};

/** The workbook shown now as a download of `format`: CSV and JSON the sheet shown. */
const downloadOf = async (
  book: FWorkbook,
  title: string,
  format: "xlsx" | "csv" | "json"
): Promise<ViewerFile> => {
  const snapshot = resolvedSnapshot(book);
  if (format === "xlsx") {
    return {
      name: fileNameOf(title, "xlsx"),
      bytes: await xlsxOfSnapshot(snapshot, await loadExcelJs()),
    };
  }
  const rows = rowsOfSheet(snapshot, book.getActiveSheet().getSheetId());
  return {
    name: fileNameOf(title, format),
    bytes: new TextEncoder().encode(
      format === "csv" ? delimitedOf(rows) : jsonOf(rows)
    ),
  };
};

/** The file as edited, to save: an Excel file as the bridge writes one, or the CSV or TSV again. */
const editedOf = async (
  book: FWorkbook,
  file: SheetFile
): Promise<ViewerFile> => {
  const snapshot = resolvedSnapshot(book);
  if (file.kind === "xlsx") {
    return {
      name: file.fileName,
      bytes: await xlsxOfSnapshot(snapshot, await loadExcelJs()),
    };
  }
  return {
    name: file.fileName,
    bytes: new TextEncoder().encode(
      delimitedOfSnapshot(snapshot, file.kind === "tsv" ? "\t" : ",")
    ),
  };
};

/** Univer's stylesheet, made the first time a grid shows. */
let univerSheet: CSSStyleSheet | undefined;
/** How many grids are on the page. */
let gridsShown = 0;

/** Univer's stylesheet on the page while a grid is; how to take it off again. */
const showUniverStyles = (): (() => void) => {
  if (univerSheet === undefined) {
    univerSheet = new CSSStyleSheet();
    univerSheet.replaceSync(univerStyles);
  }
  const sheet = univerSheet;
  gridsShown += 1;
  if (gridsShown === 1) {
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }
  return () => {
    gridsShown -= 1;
    if (gridsShown === 0) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
        (each) => each !== sheet
      );
    }
  };
};

/**
 * Univer, mounted in `host` with the workbook read, its actions in the
 * page's handle; how to take it all down, or none where Univer couldn't
 * start. Outside any component: the React Compiler doesn't compile `try`.
 */
const mountSheet = ({
  host,
  read,
  writes,
  file,
  title,
  handle,
  onDirtyChange,
}: MountOptions): (() => void) | undefined => {
  // A mount of its own each time, as Univer's React guide has it.
  const mount = document.createElement("div");
  const { className } = stylex.props(styles.mount);
  mount.className = className ?? "";
  host.append(mount);
  let hideStyles = holdNothing;
  try {
    hideStyles = showUniverStyles();
    const dark = isDark();
    const { univer, univerAPI } = createUniver({
      locale: read.language,
      locales: { [read.language]: mergeLocales(read.pack) },
      theme: themeOf(host, dark),
      darkMode: dark,
      presets: [
        UniverSheetsCorePreset({
          container: mount,
          // Grasp's ribbon is the toolbar, so Univer's own stays off; its
          // header stays on, which holds the formula bar.
          header: true,
          toolbar: false,
          formulaBar: true,
          contextMenu: writes,
          // Univer's own focus stays on: the same switch that keeps the
          // grid from taking focus as it opens stops typing into a cell
          // picked with one click from starting its edit.
          footer: {
            sheetBar: true,
            statisticBar: true,
            menus: false,
            zoomSlider: false,
            // A CSV or TSV file is one sheet.
            addSheetButtonConfig: { show: writes && file?.kind === "xlsx" },
          },
        }),
      ],
    });
    const book = univerAPI.createWorkbook(read.snapshot);
    book.setEditable(writes);
    const owner = {};
    const baseline = fingerprintOf(book.save());
    let checking = 0;
    const check = () => {
      checking = 0;
      onDirtyChange(fingerprintOf(book.save()) !== baseline);
      handle.showFormat(owner, formatOf(book));
    };
    const commands = book.onCommandExecuted((command) => {
      if (command.type === CommandType.COMMAND && checking === 0) {
        checking = requestAnimationFrame(check);
      }
    });
    const selections = book.onSelectionChange(() => {
      handle.showFormat(owner, formatOf(book));
    });
    const stopTheme = onResolvedThemeChange(() => {
      requestAnimationFrame(() => {
        univerAPI.toggleDarkMode(isDark());
        univerAPI.setTheme(themeOf(host, isDark()));
      });
    });
    handle.attach(owner, {
      download: async (format) => await downloadOf(book, title, format),
      ...(writes && file !== undefined
        ? {
            edited: async () => await editedOf(book, file),
            dropped: read.dropped,
            sheet: controlsOf(univerAPI, book),
          }
        : {}),
    });
    handle.showFormat(owner, formatOf(book));
    return () => {
      cancelAnimationFrame(checking);
      commands.dispose();
      selections.dispose();
      stopTheme();
      handle.detach(owner);
      // Univer is taken down after React's commit, as its React guide does.
      queueMicrotask(() => {
        univer.dispose();
        mount.remove();
        hideStyles();
      });
    };
  } catch {
    mount.remove();
    hideStyles();
    return undefined;
  }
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
  /** Whether the person may write its next version. */
  editable: boolean;
  handle: ViewerHandle;
  /** Whether it was changed since it was read: the page's Save shows. */
  onDirtyChange: (dirty: boolean) => void;
}) => {
  const { t, i18n } = useLingui();
  const sheet = useSheetRead(file, text, title, i18n.locale);
  const host = useRef<HTMLDivElement>(null);
  const [broken, setBroken] = useState(false);
  // Only a file kept as it came is written, by one who may.
  const writes = editable && file !== undefined;
  const dirty = useEffectEvent((changed: boolean) => {
    onDirtyChange(changed);
  });
  const read = sheet.state === "ready" ? sheet.read : undefined;
  const url = file?.url;
  const kind = file?.kind;
  const fileName = file?.fileName;
  useEffect(() => {
    const element = host.current;
    if (element === null || read === undefined) {
      return holdNothing;
    }
    const unmount = mountSheet({
      host: element,
      read,
      writes,
      file:
        url === undefined || kind === undefined || fileName === undefined
          ? undefined
          : { url, kind, fileName },
      title,
      handle,
      onDirtyChange: (changed) => {
        dirty(changed);
      },
    });
    if (unmount === undefined) {
      setBroken(true);
      return holdNothing;
    }
    return () => {
      unmount();
      dirty(false);
    };
  }, [read, writes, url, kind, fileName, title, handle]);
  if (sheet.state === "failed" || broken) {
    return (
      <ViewerRoot kind="sheet" label={title}>
        <ViewerFailed />
      </ViewerRoot>
    );
  }
  return (
    <ViewerRoot kind="sheet" label={title}>
      {sheet.state === "loading" ? (
        <ViewerLoading label={t`Opening the spreadsheet`} />
      ) : (
        <div data-slot="sheet-grid" ref={host} {...stylex.props(styles.grid)} />
      )}
    </ViewerRoot>
  );
};
