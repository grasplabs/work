import { lazy } from "react";

// The Artifact workspace's viewers of a file as it came (viewers/), each
// a file of the build of its own with its engine in another (pdf.js and
// its worker, ExcelJS, docx-preview, pptx-preview): none is in the app's
// start, and each loads the first time a file of its kind opens. A card
// on the shelf starts that load as the pointer or focus comes to it
// (`preloadViewer`), so by the press the viewer is there.

/** The kinds of file a viewer draws. */
export type ViewerKind = "pdf" | "sheet" | "docx" | "pptx" | "image";

// Each viewer's module, as the build splits it. Outside any component:
// the React Compiler doesn't compile `import()`.
const pdfModule = async () => await import("./viewers/pdf-viewer.tsx");
const sheetModule = async () =>
  await import("./viewers/spreadsheet-viewer.tsx");
const docxModule = async () => await import("./viewers/docx-viewer.tsx");
const pptxModule = async () => await import("./viewers/pptx-viewer.tsx");
const imageModule = async () => await import("./viewers/image-viewer.tsx");

/** Each kind's viewer and engine, loaded: the engine only warmed, not run. */
const loads: Record<ViewerKind, () => Promise<unknown>> = {
  pdf: async () => {
    const { warmPdfEngine } = await pdfModule();
    await warmPdfEngine();
  },
  sheet: async () => {
    const { warmSheetEngine } = await sheetModule();
    await warmSheetEngine();
  },
  docx: async () => {
    const { warmDocxEngine } = await docxModule();
    await warmDocxEngine();
  },
  pptx: async () => {
    const { warmPptxEngine } = await pptxModule();
    await warmPptxEngine();
  },
  image: imageModule,
};

/** The kinds whose load started: dropped if it failed, so the next hover tries again. */
const started = new Set<ViewerKind>();

/** Starts loading the viewer of `kind` and its engine, once. */
export const preloadViewer = (kind: ViewerKind): void => {
  if (started.has(kind)) {
    return;
  }
  started.add(kind);
  void (async () => {
    try {
      await loads[kind]();
    } catch {
      started.delete(kind);
    }
  })();
};

/** The viewer of a source's format (source-mark.tsx's ids), if it has one. */
export const viewerKindOfFormat = (
  formatId: string
): ViewerKind | undefined => {
  switch (formatId) {
    case "pdf": {
      return "pdf";
    }
    case "excel": {
      return "sheet";
    }
    case "word": {
      return "docx";
    }
    case "powerpoint": {
      return "pptx";
    }
    case "image": {
      return "image";
    }
    default: {
      return undefined;
    }
  }
};

/** Each type of file a viewer draws as it came, by its media type. */
const byMediaType: Readonly<Record<string, ViewerKind>> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "sheet",
  "text/csv": "sheet",
  "text/tab-separated-values": "sheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "pptx",
};

/** The viewer of a file of `mediaType` as it came: none for text, which the document editor writes. */
export const viewerKindOfMedia = (
  mediaType: string
): ViewerKind | undefined => {
  const type = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type.startsWith("image/")) {
    return "image";
  }
  return Object.hasOwn(byMediaType, type) ? byMediaType[type] : undefined;
};

/** The viewers, each loaded as it is first drawn. */
export const LazyPdfViewer = lazy(async () => {
  const { PdfViewer } = await pdfModule();
  return { default: PdfViewer };
});
export const LazySpreadsheetViewer = lazy(async () => {
  const { SpreadsheetViewer } = await sheetModule();
  return { default: SpreadsheetViewer };
});
export const LazyDocxViewer = lazy(async () => {
  const { DocxViewer } = await docxModule();
  return { default: DocxViewer };
});
export const LazyPptxViewer = lazy(async () => {
  const { PptxViewer } = await pptxModule();
  return { default: PptxViewer };
});
export const LazyImageViewer = lazy(async () => {
  const { ImageViewer } = await imageModule();
  return { default: ImageViewer };
});
