// What a page holds of the file viewer it draws (pdf-viewer.tsx and the
// others beside it), to act on it from the Artifact workspace's bar:
// Export's current page or slide as a picture, the workbook as Excel, CSV
// or JSON, and the file as edited, for Save. Made once by the page, as
// the document editor's handle is (editor-handle.ts); the viewer puts its
// actions in it while drawn, and takes them out as it goes.
//
//   const [handle] = useState(() => new ViewerHandle());
//   <PdfViewer handle={handle} … />
//   onSelect: () => handle.actions.snapshot?.()

/** A file the viewer made: its name and bytes. */
export interface ViewerFile {
  name: string;
  bytes: Uint8Array;
}

/** What a drawn viewer offers its page. */
export interface ViewerActions {
  /** The page or slide shown, drawn as a PNG. */
  snapshot?: () => Promise<Blob>;
  /** The workbook as shown now, with what was typed in it, as a file of `format` (CSV and JSON: the sheet shown). */
  download?: (format: "xlsx" | "csv" | "json") => Promise<ViewerFile>;
  /** The file as edited, to save as the upload's next version. */
  edited?: () => Promise<ViewerFile>;
}

export class ViewerHandle {
  #owner: object | null = null;
  #actions: ViewerActions = {};

  /** Puts a drawn viewer's actions in the handle; done by the viewer itself. */
  attach(owner: object, actions: ViewerActions): void {
    this.#owner = owner;
    this.#actions = actions;
  }

  /** Takes them out as the viewer goes; done by the viewer itself. */
  detach(owner: object): void {
    if (this.#owner === owner) {
      this.#owner = null;
      this.#actions = {};
    }
  }

  /** What the viewer drawn now offers: nothing while none is. */
  get actions(): ViewerActions {
    return this.#actions;
  }
}
