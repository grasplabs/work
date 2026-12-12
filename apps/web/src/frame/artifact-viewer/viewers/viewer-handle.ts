import type { DroppedPart } from "./workbook-bridge.ts";

// What a page holds of the file viewer it draws (pdf-viewer.tsx and the
// others beside it), to act on it from the Artifact workspace's bar:
// Export's current page or slide as a picture, the workbook as Excel, CSV
// or JSON, the file as edited, for Save, and a spreadsheet's controls for
// the ribbon docked under the bar (sheet-ribbon.tsx), with the look of
// the cells chosen. Made once by the page, as the document editor's
// handle is (editor-handle.ts); the viewer puts its actions in it while
// drawn, and takes them out as it goes. The ribbon hears it change
// (`subscribe`), the viewer coming and going and the cells chosen.
//
//   const [handle] = useState(() => new ViewerHandle());
//   <PdfViewer handle={handle} … />
//   onSelect: () => handle.actions.snapshot?.()

/** A file the viewer made: its name and bytes. */
export interface ViewerFile {
  name: string;
  bytes: Uint8Array;
}

/** How the ribbon shows numbers in the cells chosen. */
export type SheetNumberFormat =
  | "general"
  | "number"
  | "currency"
  | "percent"
  | "date";

/** The borders the ribbon draws round the cells chosen. */
export type SheetBorders = "all" | "outside" | "none";

/** What the ribbon holds still as the sheet scrolls. */
export type SheetFreeze = "topRow" | "firstColumn" | "selection" | "none";

/** A horizontal alignment the ribbon sets. */
export type SheetAlign = "left" | "center" | "right";

/** The look of the cells chosen, as the ribbon shows it pressed. */
export interface SheetFormat {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  align: SheetAlign | undefined;
  wrap: boolean;
  merged: boolean;
  /** Whether rows or columns are held still. */
  frozen: boolean;
}

/** The ribbon's controls of a spreadsheet, acting on the cells chosen. */
export interface SheetControls {
  undo: () => void;
  redo: () => void;
  toggle: (mark: "bold" | "italic" | "underline" | "strike") => void;
  numberFormat: (format: SheetNumberFormat) => void;
  /** A solid fill as `#rrggbb`, or none. */
  fill: (color: string | null) => void;
  borders: (borders: SheetBorders) => void;
  align: (align: SheetAlign) => void;
  toggleWrap: () => void;
  toggleMerge: () => void;
  freeze: (freeze: SheetFreeze) => void;
}

/** What a drawn viewer offers its page. */
export interface ViewerActions {
  /** The page or slide shown, drawn as a PNG. */
  snapshot?: () => Promise<Blob>;
  /** The workbook as shown now, with what was written in it, as a file of `format` (CSV and JSON: the sheet shown). */
  download?: (format: "xlsx" | "csv" | "json") => Promise<ViewerFile>;
  /** The file as edited, to save as the upload's next version. */
  edited?: () => Promise<ViewerFile>;
  /** What the file has that a version Grasp writes leaves out (workbook-bridge.ts): Save names it first. */
  dropped?: readonly DroppedPart[];
  /** A spreadsheet's controls, where it may be written. */
  sheet?: SheetControls;
}

/** The look before any cell is read. */
const plainFormat: SheetFormat = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  align: undefined,
  wrap: false,
  merged: false,
  frozen: false,
};

export class ViewerHandle {
  #owner: object | null = null;
  #actions: ViewerActions = {};
  #format: SheetFormat = plainFormat;
  readonly #listeners = new Set<() => void>();

  /** Hears the viewer come and go, and the look of the cells chosen change; returns how to stop. */
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #tell(): void {
    for (const listener of this.#listeners) {
      listener();
    }
  }

  /** Puts a drawn viewer's actions in the handle; done by the viewer itself. */
  attach(owner: object, actions: ViewerActions): void {
    this.#owner = owner;
    this.#actions = actions;
    this.#tell();
  }

  /** Takes them out as the viewer goes; done by the viewer itself. */
  detach(owner: object): void {
    if (this.#owner === owner) {
      this.#owner = null;
      this.#actions = {};
      this.#format = plainFormat;
      this.#tell();
    }
  }

  /** Says the look of the cells chosen now; done by the viewer itself. */
  showFormat(owner: object, format: SheetFormat): void {
    if (this.#owner === owner) {
      this.#format = format;
      this.#tell();
    }
  }

  /** What the viewer drawn now offers: nothing while none is. */
  get actions(): ViewerActions {
    return this.#actions;
  }

  /** The look of the cells chosen, the same object until it changes. */
  get format(): SheetFormat {
    return this.#format;
  }
}
