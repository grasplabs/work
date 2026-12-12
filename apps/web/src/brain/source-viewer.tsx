import type { BrainOriginalFile } from "@grasp-os/shared/brain-sources";
import { uploadTypes } from "@grasp-os/shared/uploads";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@grasp-os/ui/components/alert-dialog";
import { FileCodeIcon, ImageIcon, TableIcon } from "@grasp-os/ui/lib/icons";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Suspense } from "react";
import type { ReactElement } from "react";

import { formatList } from "../format.ts";
import { fetchBinaryCached } from "../frame/artifact-viewer/binary-cache.ts";
import type { ExportAction } from "../frame/artifact-viewer/export-menu.tsx";
import { ArtifactLoading } from "../frame/artifact-viewer/renderers.tsx";
import { saveBlob } from "../frame/artifact-viewer/save-file.ts";
import {
  LazyDocxViewer,
  LazyImageViewer,
  LazyPdfViewer,
  LazyPptxViewer,
  LazySpreadsheetViewer,
} from "../frame/artifact-viewer/viewer-preload.ts";
import type { ViewerKind } from "../frame/artifact-viewer/viewer-preload.ts";
import type { SheetFileKind } from "../frame/artifact-viewer/viewers/spreadsheet-viewer.tsx";
import type {
  ViewerFile,
  ViewerHandle,
} from "../frame/artifact-viewer/viewers/viewer-handle.ts";
import type { DroppedPart } from "../frame/artifact-viewer/viewers/workbook-bridge.ts";
import { documentMarkdownOfHtml } from "../frame/document-editor/document-json.ts";
import { stemOf } from "./source-document.ts";

// An upload drawn as it came, on Brain › Sources (source-artifact.tsx):
// its viewer (frame/artifact-viewer/viewers/), loaded the first time a
// file of its kind opens, and what that viewer adds to Export; before a
// workbook's first save, what of it a version Grasp writes leaves out
// (`DroppedPartsWarning`). A Word
// file is written in place as a Grasp document read from the file itself
// (`wordMarkdownOf`), through mammoth, as the editor's Import reads one,
// and saved as a Word file again (`wordFileOf`).

/** Which of a spreadsheet's kinds a file of `mediaType` is. */
const sheetKindOf = (mediaType: string): SheetFileKind => {
  const type = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type === "text/csv") {
    return "csv";
  }
  return type === "text/tab-separated-values" ? "tsv" : "xlsx";
};

/** A file the viewer made, as a download. */
const blobOf = (file: ViewerFile): Blob =>
  new Blob([new Uint8Array(file.bytes)]);

/**
 * The file as it came, in its viewer: `editable` where the person may
 * write its next version (a spreadsheet's cells), `onDirtyChange` saying
 * whether they have.
 */
export const SourceViewer = ({
  kind,
  originalFile,
  title,
  handle,
  editable,
  onDirtyChange,
}: {
  kind: ViewerKind;
  originalFile: BrainOriginalFile;
  title: string;
  handle: ViewerHandle;
  editable: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) => {
  const { t } = useLingui();
  const { url } = originalFile;
  let viewer: ReactElement;
  switch (kind) {
    case "pdf": {
      viewer = <LazyPdfViewer handle={handle} title={title} url={url} />;
      break;
    }
    case "sheet": {
      viewer = (
        <LazySpreadsheetViewer
          editable={editable}
          file={{
            url,
            kind: sheetKindOf(originalFile.mediaType),
            fileName: originalFile.fileName,
          }}
          handle={handle}
          // A new version is a new file: what was typed goes with the old.
          key={url}
          onDirtyChange={onDirtyChange}
          title={title}
        />
      );
      break;
    }
    case "docx": {
      viewer = <LazyDocxViewer title={title} url={url} />;
      break;
    }
    case "pptx": {
      viewer = <LazyPptxViewer handle={handle} title={title} url={url} />;
      break;
    }
    case "image": {
      viewer = (
        <LazyImageViewer
          mediaType={originalFile.mediaType}
          title={title}
          url={url}
        />
      );
      break;
    }
    default: {
      return kind satisfies never;
    }
  }
  return (
    <Suspense fallback={<ArtifactLoading label={t`Opening the file`} />}>
      {viewer}
    </Suspense>
  );
};

/** A viewer that writes nothing heeds no change. */
const ignoreDirty = () => {
  // Nothing is written in a workbook shown read only.
};

/** A table the Brain kept as text, where core keeps no file: the workbook read only. */
export const SourceTextSheet = ({
  title,
  text,
  handle,
}: {
  title: string;
  text: string;
  handle: ViewerHandle;
}) => {
  const { t } = useLingui();
  return (
    <Suspense fallback={<ArtifactLoading label={t`Opening the file`} />}>
      <LazySpreadsheetViewer
        editable={false}
        handle={handle}
        onDirtyChange={ignoreDirty}
        text={text}
        title={title}
      />
    </Suspense>
  );
};

/** Each part of a workbook a version Grasp writes leaves out, as the warning names it. */
const droppedWords: Record<DroppedPart, MessageDescriptor> = {
  charts: msg({ message: "charts", context: "a part of a workbook" }),
  pivotTables: msg({
    message: "pivot tables",
    context: "a part of a workbook",
  }),
  macros: msg({ message: "macros", context: "a part of a workbook" }),
  conditionalFormatting: msg({
    message: "conditional formatting",
    context: "a part of a workbook",
  }),
  pictures: msg({ message: "pictures", context: "a part of a workbook" }),
  dataValidation: msg({
    message: "data validation",
    context: "a part of a workbook",
  }),
  comments: msg({ message: "comments", context: "a part of a workbook" }),
};

/**
 * Before a workbook's first save: what it has that the version Grasp
 * writes leaves out (workbook-bridge.ts), and that the file as it came
 * stays the version before. Save new version writes it all the same.
 */
export const DroppedPartsWarning = ({
  dropped,
  open,
  onOpenChange,
  onSave,
}: {
  /** The parts the new version would leave out. */
  dropped: readonly DroppedPart[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: () => void;
}) => {
  const { t, i18n } = useLingui();
  const parts = formatList(dropped.map((part) => i18n._(droppedWords[part])));
  return (
    <AlertDialog onOpenChange={onOpenChange} open={open}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t`Save a new version without some of this workbook?`}</AlertDialogTitle>
          <AlertDialogDescription>
            {t`Grasp keeps its values, formulas, formats and layout, but the new version won't have its ${parts}. The file as it came stays as the version before.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel />
          <AlertDialogAction onClick={onSave}>
            {t`Save new version`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};

/** What a viewer of `kind` adds to Export, after the original. */
export const useViewerExports = (
  kind: ViewerKind | undefined,
  handle: ViewerHandle,
  title: string
): ExportAction[] => {
  const { t } = useLingui();
  const picture = async () => {
    const { snapshot } = handle.actions;
    if (snapshot === undefined) {
      throw new Error("Nothing is drawn yet.");
    }
    saveBlob(`${stemOf(title)}.png`, await snapshot());
  };
  const table = (format: "xlsx" | "csv" | "json") => async () => {
    const { download } = handle.actions;
    if (download === undefined) {
      throw new Error("Nothing is drawn yet.");
    }
    const file = await download(format);
    saveBlob(file.name, blobOf(file));
  };
  switch (kind) {
    case "pdf": {
      return [
        { label: t`Export current page (.png)`, icon: ImageIcon, run: picture },
      ];
    }
    case "pptx": {
      return [
        {
          label: t`Export current slide (.png)`,
          icon: ImageIcon,
          run: picture,
        },
      ];
    }
    case "sheet": {
      return [
        {
          label: t`Download Excel (.xlsx)`,
          icon: TableIcon,
          run: table("xlsx"),
        },
        {
          label: t`Download CSV (.csv)`,
          icon: TableIcon,
          run: table("csv"),
        },
        {
          label: t`Download JSON (.json)`,
          icon: FileCodeIcon,
          run: table("json"),
        },
      ];
    }
    case "docx":
    case "image":
    case undefined: {
      return [];
    }
    default: {
      return kind satisfies never;
    }
  }
};

/**
 * The file as edited in its viewer, as an upload's next version; none
 * while nothing was, or where it couldn't be written. Outside any
 * component: the React Compiler doesn't compile `try`.
 */
export const editedFileOf = async (
  handle: ViewerHandle,
  mediaType: string
): Promise<File | undefined> => {
  const { edited } = handle.actions;
  if (edited === undefined) {
    return undefined;
  }
  try {
    const made = await edited();
    return new File([new Uint8Array(made.bytes)], made.name, {
      type: mediaType,
    });
  } catch {
    return undefined;
  }
};

/**
 * A Word file's text as Markdown, read from the file at `url` through
 * mammoth; none where it can't be read. Outside any component: the React
 * Compiler doesn't compile `try`.
 */
export const wordMarkdownOf = async (
  url: string
): Promise<string | undefined> => {
  try {
    const bytes = await fetchBinaryCached(url);
    const { default: mammoth } = await import("mammoth/mammoth.browser.js");
    const { value } = await mammoth.convertToHtml({
      arrayBuffer: structuredClone(bytes),
    });
    return documentMarkdownOfHtml(value);
  } catch {
    return undefined;
  }
};

/**
 * A document written in place over a Word file, as a Word file again
 * (export-docx.ts): its body as Word's, named by its title (`fallback`'s
 * stem where it has none); none where it can't be written. Outside any
 * component: the React Compiler doesn't compile `try`.
 */
export const wordFileOf = async (
  heading: string,
  body: string,
  fallback: string
): Promise<File | undefined> => {
  try {
    const { docxNameOf, exportMarkdownToDocx } =
      await import("../frame/artifact-viewer/export-docx.ts");
    const bytes = await exportMarkdownToDocx("", body);
    return new File([bytes], docxNameOf(heading.trim() || stemOf(fallback)), {
      type: uploadTypes.docx,
    });
  } catch {
    return undefined;
  }
};
