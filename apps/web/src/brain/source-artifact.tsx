import type {
  BrainOriginalFile,
  BrainUploadReaders,
} from "@grasp-os/shared/brain-sources";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import type { DropdownMenuMoreItem } from "@grasp-os/ui/components/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import { toast } from "@grasp-os/ui/components/toast";
import {
  BrainIcon,
  CodeIcon,
  FileDocIcon,
  FileIcon,
  FilePenIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { useAskInChat } from "../chat/global-chat.tsx";
import { formatDate } from "../format.ts";
import { ArtifactWorkspace } from "../frame/artifact-viewer/artifact-workspace.tsx";
import type { ArtifactMode } from "../frame/artifact-viewer/artifact-workspace.tsx";
import { ExportMenu } from "../frame/artifact-viewer/export-menu.tsx";
import { headingsOf } from "../frame/artifact-viewer/format.ts";
import {
  ArtifactError,
  ArtifactLoading,
  ArtifactPage,
  SlidesDocument,
  SourceCodeDocument,
} from "../frame/artifact-viewer/renderers.tsx";
import { SharePopover } from "../frame/artifact-viewer/share-popover.tsx";
import { viewerKindOfMedia } from "../frame/artifact-viewer/viewer-preload.ts";
import type { ViewerKind } from "../frame/artifact-viewer/viewer-preload.ts";
import { ViewerHandle } from "../frame/artifact-viewer/viewers/viewer-handle.ts";
import { WritingTools } from "../frame/artifact-viewer/writing-tools.tsx";
import { DocumentEditor } from "../frame/document-editor/document-editor.tsx";
import { useDocumentImport } from "../frame/document-editor/document-import.tsx";
import { DocumentTitle } from "../frame/document-editor/document-title.tsx";
import { DocumentEditorHandle } from "../frame/document-editor/editor-handle.ts";
import type { DocumentAi } from "../frame/document-editor/editor-handle.ts";
import { useDocumentAi } from "../frame/document-editor/use-document-ai.ts";
import { SourceMark, sourceFormat } from "./source-card/source-mark.tsx";
import type { SourceFormat } from "./source-card/source-mark.tsx";
import {
  markdownOfDocument,
  splitSourceDocument,
  stemOf,
} from "./source-document.ts";
import type { SourceDocument } from "./source-document.ts";
import {
  editedFileOf,
  SourceTextSheet,
  SourceViewer,
  useViewerExports,
  wordMarkdownOf,
} from "./source-viewer.tsx";

// One source open in the Artifact workspace (frame/artifact-viewer), the
// whole of Brain › Sources while it is: `Sources /` its mark, its title
// and version in the bar's breadcrumb; at its end whether it is saved
// (Save while it has changes), the writing tools while it is written in
// place (`Aa`, Check writing), Export ▾, Share, and one "…" for the rest
// (Import, Details, its raw text, and what may be done to an upload). A
// page of prose or text is a document: its title once, in the serif,
// wrapping as long as it is, and its body in the document editor, with
// Grasp's writing help, written in place when the person may add a
// version of the upload, the newest is shown and it is a document of
// text (Markdown or plain text, or one written in Grasp); else the same
// page read only. A file core keeps as it came (a PDF, a Word, Excel or
// PowerPoint file, a CSV, a picture) is drawn as it came, in its viewer
// (source-viewer.tsx), never written in place but for a spreadsheet's
// cells, saved as its next version; "What the Brain read" in the "…"
// shows the text the Brain read from it and what it learned, until Back
// to file. A Word file's text may be taken on as a Grasp document (Edit
// as Grasp Doc), saved as its next version. With no file kept, a PDF's or
// a Word file's text shows read only, a table in the workbook's grid,
// read only, and slides laid out on the canvas, zoomed; a table or slides
// may also be shown as they are. The
// inspector, closed until asked for, lists what is known of it (its
// format, who it answers for, when it was added, its version), what may
// be done to an upload, and what the Brain learned from the version shown.
// `NewSourceDocument` is the same page
// for a document not saved yet, with whom it is for under its title.

const styles = stylex.create({
  stack: { display: "flex", flexDirection: "column", gap: space["6"] },
  // What is known of it: a row each, a hairline between.
  facts: { display: "flex", flexDirection: "column", margin: 0 },
  fact: {
    display: "grid",
    gridTemplateColumns: "6rem minmax(0, 1fr)",
    alignItems: "center",
    gap: space["3"],
    minHeight: "2.25rem",
    paddingBlock: space["1"],
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  factName: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  factValue: {
    margin: 0,
    minWidth: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  // The document's head: its title, and whom a new one is for.
  lead: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["3"],
    marginBlockEnd: space["8"],
  },
  // Whether what was written is saved: quiet words before Save.
  saved: {
    paddingInline: space["2"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
});

/** The kinds of original a document written in place may come from: text. */
const textTypes = new Set(["text/markdown", "text/plain"]);

/** The formats of a document of text, by its name, when core kept no file. */
const textFormats = new Set(["markdown", "text", "document"]);

/**
 * Whether a source is a document of text: its file kept as Markdown or
 * plain text, or, with none kept, named as one.
 */
const isText = (
  originalFile: BrainOriginalFile | undefined,
  format: SourceFormat
): boolean =>
  originalFile === undefined
    ? textFormats.has(format.id)
    : textTypes.has(originalFile.mediaType.split(";")[0]?.trim() ?? "");

/** Whether a source came as a Word file. */
const isWord = (
  originalFile: BrainOriginalFile | undefined,
  format: SourceFormat
): boolean =>
  originalFile === undefined
    ? format.id === "word"
    : /\.docx$/iu.test(originalFile.fileName);

/** The version's text for the canvas: loading while it is read, why it isn't there, or the text. */
export type SourceSaid =
  | { state: "loading" }
  | { state: "notice"; notice: ReactNode }
  | { state: "text"; text: string };

/** How the canvas lays out a source's text. */
type SourceLayout = "prose" | "slides" | "table" | "plain";

/** How a source of `format` is laid out: plain text as it is, else as its kind of file would be. */
const layoutOf = (format: SourceFormat): SourceLayout => {
  if (format.id === "text") {
    return "plain";
  }
  if (format.anatomy === "table") {
    return "table";
  }
  return format.anatomy === "slide" ? "slides" : "prose";
};

/** What kind of file each format is, in a few words: none for one Grasp itself wrote. */
const kinds: Readonly<Record<string, MessageDescriptor>> = {
  word: msg({ message: "Word document", context: "a file's kind" }),
  powerpoint: msg({ message: "PowerPoint deck", context: "a file's kind" }),
  excel: msg({ message: "Spreadsheet", context: "a file's kind" }),
  pdf: msg({ message: "PDF", context: "a file's kind" }),
  image: msg({ message: "Picture", context: "a file's kind" }),
  markdown: msg({ message: "Markdown", context: "a file's kind" }),
  text: msg({ message: "Plain text", context: "a file's kind" }),
  docs: msg({ message: "Google Docs", context: "a file's kind" }),
  sheets: msg({ message: "Google Sheets", context: "a file's kind" }),
  slides: msg({ message: "Google Slides", context: "a file's kind" }),
};

/** The views of a table or slides: laid out, or its text as it is. A document has none in the bar. */
const useModes = (layout: SourceLayout): ArtifactMode[] => {
  const { t } = useLingui();
  if (layout === "table") {
    return [
      {
        value: "laid",
        label: t({ message: "Table", context: "a view of a file" }),
      },
      {
        value: "raw",
        label: t({ message: "Raw", context: "a view of a file" }),
      },
    ];
  }
  if (layout === "slides") {
    return [
      {
        value: "laid",
        label: t({ message: "Preview", context: "a view of a file" }),
      },
      {
        value: "raw",
        label: t({ message: "Source", context: "a view of a file" }),
      },
    ];
  }
  return [];
};

/** An effect's cleanup when it started nothing. */
const holdNothing = () => {
  // Nothing was started.
};

/** ⌘S (Ctrl+S) runs `save` while `on`, never the browser's own Save. */
const useSaveKey = (on: boolean, save: () => void) => {
  useEffect(() => {
    if (!on) {
      return holdNothing;
    }
    const onKey = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "s"
      ) {
        event.preventDefault();
        save();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  });
};

/**
 * A document's page: its title once, in the serif (a field while it may
 * be written, Enter on into the body), what is said under it, and its body
 * in the document editor, with Grasp's writing help while it is written.
 */
const DocumentPage = ({
  heading,
  body,
  editable,
  under,
  after,
  toolbar,
  ai,
  handle,
  onHeadingChange,
  onBodyChange,
}: {
  heading: string;
  body: string;
  editable: boolean;
  /** Under the title: whom a new document is for. */
  under?: ReactNode;
  /** After the body: what the Brain learned from a file's text. */
  after?: ReactNode;
  /** Whether the format bar shows (`Aa`). */
  toolbar: boolean;
  ai: DocumentAi | undefined;
  handle: DocumentEditorHandle;
  onHeadingChange: (heading: string) => void;
  onBodyChange: (body: string) => void;
}) => {
  const { t } = useLingui();
  const untitled = t`Untitled document`;
  return (
    <ArtifactPage>
      <div {...stylex.props(styles.lead)}>
        <DocumentTitle
          ariaLabel={t`Title`}
          editable={editable}
          onChange={onHeadingChange}
          onEnter={() => {
            handle.focusStart();
          }}
          placeholder={untitled}
          value={heading}
        />
        {under}
      </div>
      <DocumentEditor
        ai={editable ? ai : undefined}
        ariaLabel={heading === "" ? untitled : heading}
        documentTitle={heading === "" ? untitled : heading}
        editable={editable}
        handle={handle}
        onValueChange={onBodyChange}
        showToolbar={toolbar}
        value={body}
      />
      {after}
    </ArtifactPage>
  );
};

/** Whom a file answers for, and what that means, for Share. */
export interface SourceAccess {
  audience: ReactNode;
  explanation: ReactNode;
}

/**
 * The page's own bar for a document: whether it is saved and Save while
 * it has changes; then, while it is written in place, its writing tools.
 */
const useDocumentBar = ({
  dirty,
  saving,
  saved,
  writing,
  handle,
  ai,
  onSave,
}: {
  dirty: boolean;
  saving: boolean;
  saved: boolean;
  writing: boolean;
  handle: DocumentEditorHandle;
  ai: DocumentAi | undefined;
  onSave: () => void;
}) => {
  const { t } = useLingui();
  const [toolbar, setToolbar] = useState(false);
  let status: ReactNode = null;
  if (saving) {
    status = <span {...stylex.props(styles.saved)}>{t`Saving…`}</span>;
  } else if (!dirty && saved) {
    status = <span {...stylex.props(styles.saved)}>{t`Saved`}</span>;
  }
  return {
    toolbar,
    actions:
      status === null && !dirty ? undefined : (
        <>
          {status}
          {dirty && !saving ? (
            <Button onClick={onSave} size="sm">
              {t`Save`}
            </Button>
          ) : null}
        </>
      ),
    tools: writing ? (
      <WritingTools
        onCheck={
          ai === undefined
            ? undefined
            : () => {
                handle.check();
              }
        }
        onToolbarChange={setToolbar}
        toolbar={toolbar}
      />
    ) : undefined,
  };
};

/** The canvas: the version's text as `layout` lays it out, or as it is; or why it isn't there. */
const Canvas = ({
  said,
  unavailable,
  layout,
  raw,
  title,
  document,
  sheet,
}: {
  said: SourceSaid;
  unavailable: ReactNode;
  layout: SourceLayout;
  raw: boolean;
  title: string;
  /** The page of a document, once its text is read. */
  document: ReactElement;
  /** What a table's workbook offers Export. */
  sheet: ViewerHandle;
}): ReactElement => {
  const { t } = useLingui();
  if (unavailable !== undefined) {
    return <ArtifactError>{unavailable}</ArtifactError>;
  }
  if (said.state === "loading") {
    return <ArtifactLoading label={t`Reading the source`} />;
  }
  if (said.state === "notice") {
    return (
      <ArtifactError>
        <Text color="muted" size="sm">
          {said.notice}
        </Text>
      </ArtifactError>
    );
  }
  const { text } = said;
  if (raw) {
    return <SourceCodeDocument label={t`Code of ${title}`} text={text} />;
  }
  if (layout === "table") {
    return <SourceTextSheet handle={sheet} text={text} title={title} />;
  }
  return layout === "slides" ? <SlidesDocument text={text} /> : document;
};

/** One row of what is known of a source: its name, and its value. */
const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div {...stylex.props(styles.fact)}>
    <dt {...stylex.props(styles.factName)}>{name}</dt>
    <dd {...stylex.props(styles.factValue)}>{children}</dd>
  </div>
);

/** The version shown, to pick another the person may read. */
const VersionPicker = ({
  versions,
  shown,
  onChoose,
}: {
  versions: readonly { version: number; addedAt: string }[];
  shown: number | undefined;
  onChoose: (version: number) => void;
}) => {
  const { t } = useLingui();
  return (
    <Select
      items={versions.map(({ version, addedAt }) => {
        const added = formatDate(addedAt);
        return {
          value: String(version),
          label: t`Version ${version}, ${added}`,
        };
      })}
      onValueChange={(value) => {
        if (value !== null) {
          onChoose(Number(value));
        }
      }}
      value={shown === undefined ? null : String(shown)}
    >
      <SelectTrigger aria-label={t`Version`} size="sm" variant="ghost">
        <SelectValue />
      </SelectTrigger>
      <SelectContent />
    </Select>
  );
};

/** What the person typed over the document as read: its title and its body. */
interface Draft {
  heading: string;
  body: string;
}

/**
 * The document as written over `read`: its title and body, whether it
 * may be written now (`save` given, its text read, not shown raw), whether
 * it differs from what was read, and its save, which keeps what was typed
 * until it is saved.
 */
const useDocumentDraft = ({
  read,
  fallbackTitle,
  save,
  raw,
}: {
  read: SourceDocument | undefined;
  fallbackTitle: string;
  save: ((heading: string, body: string) => Promise<boolean>) | undefined;
  raw: boolean;
}) => {
  const [draft, setDraft] = useState<Draft>();
  const [saving, setSaving] = useState(false);
  // Saved once here: the bar says so until the next change.
  const [saved, setSaved] = useState(false);
  const editing = save !== undefined && read !== undefined && !raw;
  const heading = draft?.heading ?? read?.heading ?? stemOf(fallbackTitle);
  const body = draft?.body ?? read?.body ?? "";
  const dirty =
    editing &&
    draft !== undefined &&
    (draft.heading !== read.heading || draft.body !== read.body);
  const commit = () => {
    if (!dirty || saving || save === undefined) {
      return;
    }
    setSaving(true);
    void (async () => {
      const done = await save(heading, body);
      setSaving(false);
      setSaved(done);
      if (done) {
        setDraft(undefined);
      }
    })();
  };
  useSaveKey(editing, commit);
  return {
    heading,
    body,
    editing,
    dirty,
    saving,
    saved,
    handleSave: commit,
    handleHeadingChange: (next: string) => {
      setDraft({ heading: next, body });
    },
    handleBodyChange: (next: string) => {
      setDraft({ heading, body: next });
    },
    /** Takes on `next` as written, to be saved (a Word file's text). */
    adopt: (next: Draft) => {
      setDraft(next);
    },
  };
};

/** A document's item in the "…": its raw text, or back to the document. */
const useRawItem = (
  shown: boolean,
  raw: boolean,
  onRaw: (raw: boolean) => void
): DropdownMenuMoreItem[] => {
  const { t } = useLingui();
  if (!shown) {
    return [];
  }
  return [
    raw
      ? {
          label: t`Back to document`,
          icon: FileDocIcon,
          onSelect: () => {
            onRaw(false);
          },
        }
      : {
          label: t`View raw text`,
          icon: CodeIcon,
          onSelect: () => {
            onRaw(true);
          },
        },
  ];
};

/** The version shown, in the bar, where there is more than one. */
const useVersionBadge = (
  count: number,
  shown: number | undefined
): ReactNode => {
  const { t } = useLingui();
  return count > 1 && shown !== undefined ? (
    <Badge variant="secondary">
      {t({ message: `v${shown}`, context: "a source's version, short" })}
    </Badge>
  ) : undefined;
};

/** Edit as Grasp Doc in the "…", where `offered`: a Word file's text taken on. */
const useTakeOn = (
  offered: boolean,
  onTake: () => void
): DropdownMenuMoreItem[] => {
  const { t } = useLingui();
  return offered
    ? [{ label: t`Edit as Grasp Doc`, icon: FilePenIcon, onSelect: onTake }]
    : [];
};

/**
 * "What the Brain read" in the "…", for a file drawn as it came: the text
 * the Brain read from it and what it learned, or back to the file.
 */
const useBrainReadItem = (
  shown: boolean,
  reading: boolean,
  onReading: (reading: boolean) => void
): DropdownMenuMoreItem[] => {
  const { t } = useLingui();
  if (!shown) {
    return [];
  }
  return [
    reading
      ? {
          label: t`Back to file`,
          icon: FileIcon,
          onSelect: () => {
            onReading(false);
          },
        }
      : {
          label: t`What the Brain read`,
          icon: BrainIcon,
          onSelect: () => {
            onReading(true);
          },
        },
  ];
};

/** Download Markdown's words for a file of `kind`, where they say more: a deck's outline. */
const useMarkdownLabel = (kind: ViewerKind | undefined): string | undefined => {
  const { t } = useLingui();
  return kind === "pptx" ? t`Download outline (.md)` : undefined;
};

/**
 * A spreadsheet's Save, for one drawn as it came whose cells were
 * changed: the file as edited, saved through `saveFile` as its next
 * version. ⌘S saves it too.
 */
const useSheetSave = ({
  on,
  handle,
  originalFile,
  saveFile,
}: {
  on: boolean;
  handle: ViewerHandle;
  originalFile: BrainOriginalFile | undefined;
  saveFile: ((file: File) => Promise<boolean>) | undefined;
}) => {
  const { t } = useLingui();
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const commit = () => {
    if (
      !on ||
      !dirty ||
      saving ||
      saveFile === undefined ||
      originalFile === undefined
    ) {
      return;
    }
    setSaving(true);
    void (async () => {
      const file = await editedFileOf(handle, originalFile.mediaType);
      if (file === undefined) {
        toast.error(
          t`Grasp couldn't write this spreadsheet. Try again in a moment.`
        );
      } else {
        await saveFile(file);
      }
      setSaving(false);
    })();
  };
  useSaveKey(on, commit);
  return { dirty: on && dirty, saving, commit, handleDirtyChange: setDirty };
};

/** Share: whom the source answers for, and Open in chat; none where that isn't known. */
const SourceShare = ({
  access,
  title,
}: {
  access: SourceAccess | undefined;
  title: string;
}) => {
  const { t } = useLingui();
  const askInChat = useAskInChat();
  if (access === undefined) {
    return null;
  }
  return (
    <SharePopover
      audience={access.audience}
      explanation={access.explanation}
      onOpenInChat={
        askInChat === undefined
          ? undefined
          : () => {
              askInChat(t`About the source “${title}”: `);
            }
      }
    />
  );
};

/**
 * The headings the bar's outline lists: a deck's. A document keeps its
 * own on the page's right edge (the editor's floating outline), and a
 * table or a text shown raw has none.
 */
const outlineOf = (
  layout: SourceLayout,
  raw: boolean,
  text: string | undefined
): ReturnType<typeof headingsOf> =>
  layout === "slides" && !raw && text !== undefined ? headingsOf(text) : [];

/** The inspector: what is known of the source, a row each, then `foot` and `learned`. */
const SourceDetails = ({
  format,
  producer,
  scope,
  added,
  versions,
  shown,
  onChoose,
  foot,
  learned,
}: {
  format: SourceFormat;
  producer: string;
  scope: ReactNode;
  added: ReactNode;
  versions: readonly { version: number; addedAt: string }[];
  shown: number | undefined;
  onChoose: (version: number) => void;
  foot: ReactNode;
  learned: ReactNode;
}) => {
  const { t, i18n } = useLingui();
  const kind = Object.hasOwn(kinds, format.id) ? kinds[format.id] : undefined;
  return (
    <div {...stylex.props(styles.stack)}>
      <dl {...stylex.props(styles.facts)}>
        <Fact name={t`Format`}>
          {kind === undefined ? producer : i18n._(kind)}
        </Fact>
        {scope === undefined ? null : <Fact name={t`Audience`}>{scope}</Fact>}
        {added === undefined ? null : <Fact name={t`Added`}>{added}</Fact>}
        {versions.length === 0 ? null : (
          <Fact name={t`Version`}>
            <VersionPicker
              onChoose={onChoose}
              shown={shown}
              versions={versions}
            />
          </Fact>
        )}
      </dl>
      {foot}
      {learned}
    </div>
  );
};

/**
 * The viewer of the file core keeps, by its type, and the file it draws:
 * none while what the Brain read from it is asked for, or its text is
 * taken on, or it can't be shown.
 */
const fileDrawnOf = ({
  originalFile,
  unavailable,
  brainRead,
  asDocument,
}: {
  originalFile: BrainOriginalFile | undefined;
  unavailable: ReactNode;
  brainRead: boolean;
  asDocument: boolean;
}) => {
  const kind =
    originalFile === undefined
      ? undefined
      : viewerKindOfMedia(originalFile.mediaType);
  return {
    kind,
    drawnFile:
      kind === undefined ||
      originalFile === undefined ||
      unavailable !== undefined ||
      brainRead ||
      asDocument
        ? undefined
        : { kind, file: originalFile },
  };
};

/**
 * The canvas for what is shown: a viewer of its own, edge to edge (a
 * file drawn as it came, or a table core kept as text, in the workbook's
 * grid, read only); slides as fixed-size pages, zoomed; a document read
 * at its own size. And what Export adds for the viewer.
 */
const canvasOf = ({
  drawnFile,
  layout,
  raw,
}: {
  drawnFile: { kind: ViewerKind } | undefined;
  layout: SourceLayout;
  raw: boolean;
}) => {
  const sheetShown = drawnFile === undefined && layout === "table" && !raw;
  const drawn = drawnFile !== undefined || sheetShown;
  const fixed = layout === "slides" || layout === "table";
  return {
    drawn,
    surface: drawn || fixed ? ("canvas" as const) : ("document" as const),
    zoomable: fixed && !drawn,
    exportKind: sheetShown ? ("sheet" as const) : drawnFile?.kind,
  };
};

/**
 * How a source is shown: a file core keeps drawn as it came, in its
 * viewer, unless what the Brain read from it is asked for or its text is
 * taken on; else its text as a document, a table's workbook or slides,
 * laid out or as it is.
 */
const useSourceView = ({
  format,
  originalFile,
  unavailable,
  said,
  title,
}: {
  format: SourceFormat;
  originalFile: BrainOriginalFile | undefined;
  unavailable: ReactNode;
  said: SourceSaid;
  title: string;
}) => {
  const [mode, setMode] = useState("laid");
  // A document's text as it is, from the "…".
  const [rawText, setRawText] = useState(false);
  // A Word file's text taken on as a document written in Grasp.
  const [asDocument, setAsDocument] = useState(false);
  // What the Brain read from a file drawn as it came, from the "…".
  const [brainRead, setBrainRead] = useState(false);
  const { kind, drawnFile } = fileDrawnOf({
    originalFile,
    unavailable,
    brainRead,
    asDocument,
  });
  const viewing = drawnFile !== undefined;
  // A file's text, asked for or taken on, is read as a document.
  const layout = brainRead || asDocument ? "prose" : layoutOf(format);
  const isDocument = !viewing && (layout === "prose" || layout === "plain");
  const raw = isDocument ? rawText : mode === "raw";
  const text = said.state === "text" ? said.text : undefined;
  const textFile = isText(originalFile, format);
  const read =
    isDocument && text !== undefined
      ? splitSourceDocument(text, title)
      : undefined;
  return {
    mode,
    handleModeChange: setMode,
    rawText,
    setRawText,
    asDocument,
    setAsDocument,
    brainRead,
    setBrainRead,
    kind,
    drawnFile,
    viewing,
    layout,
    isDocument,
    raw,
    text,
    read,
    textFile,
    // A document of text, read: Export takes it away as written now.
    written: read !== undefined && textFile,
    outline: viewing ? [] : outlineOf(layout, raw, text),
    // Only a document of text is written in place; a Word file's, once taken on.
    writable: textFile || asDocument,
    ...canvasOf({ drawnFile, layout, raw }),
  };
};

/** Whether the bar shows Save, and how: a spreadsheet's, while one is drawn, else the document's. */
const barStateOf = (
  viewing: boolean,
  sheet: { dirty: boolean; saving: boolean; commit: () => void },
  doc: {
    dirty: boolean;
    saving: boolean;
    saved: boolean;
    editing: boolean;
    handleSave: () => void;
  }
) =>
  viewing
    ? {
        dirty: sheet.dirty,
        saving: sheet.saving,
        saved: false,
        writing: false,
        onSave: sheet.commit,
      }
    : {
        dirty: doc.dirty,
        saving: doc.saving,
        saved: doc.saved,
        writing: doc.editing,
        onSave: doc.handleSave,
      };

/** The title the bar shows: a document's own (`heading`), else the source's. */
const titleShown = (
  view: { isDocument: boolean; brainRead: boolean },
  heading: string,
  title: string
): string => (view.isDocument && !view.brainRead ? heading : title);

/**
 * Edit as Grasp Doc in the "…", where `offered` (a Word file the person
 * may write the next version of) and it is shown as it came or as its
 * text: a file core keeps is read again from the file itself, as Word
 * laid it out; else the Brain's text is taken on as it is.
 */
const useWordTakeOn = ({
  offered,
  view,
  originalFile,
  title,
  onAdopt,
}: {
  offered: boolean;
  view: ReturnType<typeof useSourceView>;
  originalFile: BrainOriginalFile | undefined;
  title: string;
  onAdopt: (draft: Draft) => void;
}) => {
  const { t } = useLingui();
  // A Word file being read to be taken on.
  const [taking, setTaking] = useState(false);
  const failed = t`Grasp couldn't read this Word file. Try again in a moment.`;
  const { text, setAsDocument, setBrainRead } = view;
  return useTakeOn(
    offered &&
      !view.writable &&
      !taking &&
      text !== undefined &&
      (view.viewing || view.read !== undefined) &&
      !view.raw,
    () => {
      if (view.kind !== "docx" || originalFile === undefined) {
        setAsDocument(true);
        return;
      }
      setTaking(true);
      void (async () => {
        const body = await wordMarkdownOf(originalFile.url);
        setTaking(false);
        if (body === undefined) {
          toast.error(failed);
          return;
        }
        onAdopt({
          heading:
            text === undefined
              ? stemOf(title)
              : splitSourceDocument(text, title).heading,
          body,
        });
        setBrainRead(false);
        setAsDocument(true);
      })();
    }
  );
};

/** What a source's inspector shows, as `SourceArtifact` takes it. */
interface SourceFacts {
  /** What wrote it, in a few words: its kind where its format names none. */
  producer: string;
  /** When the version shown was added, or read from its system. */
  added: ReactNode;
  /** Who it answers for, when known. */
  scope: ReactNode;
  /** What the Brain learned from the version shown. */
  learned: ReactNode;
  /** Older versions, and what may be done to an upload. */
  foot: ReactNode;
}

/**
 * One source in the Artifact workspace (see the file's head). What the
 * page reads of it comes in its props; what may be done to it, in `menu`
 * and `foot`; `save` while it may be written.
 */
export const SourceArtifact = ({
  title,
  format,
  versions,
  shown,
  onChoose,
  said,
  unavailable,
  menu,
  details,
  onDetailsChange,
  onClose,
  save,
  saveFile,
  originalFile,
  access,
  ...facts
}: SourceFacts & {
  /** Its name: its first line, or what wrote it until that is read. */
  title: string;
  format: SourceFormat;
  versions: readonly { version: number; addedAt: string }[];
  /** The version shown, once known. */
  shown: number | undefined;
  onChoose: (version: number) => void;
  said: SourceSaid;
  /** Why it can't be shown at all, in the canvas's place. */
  unavailable: ReactNode;
  /** What may be done to it, in the bar's "…". */
  menu: readonly DropdownMenuMoreItem[];
  /** Whether the inspector is open. */
  details: boolean;
  onDetailsChange: (open: boolean) => void;
  onClose: () => void;
  /**
   * Saves the document as written as its next version, true once saved;
   * left out when it can't be written (another's, an older version, a
   * synced file).
   */
  save?: (heading: string, body: string) => Promise<boolean>;
  /** Saves a file as its next version (a spreadsheet as edited), true once saved; left out as `save` is. */
  saveFile?: (file: File) => Promise<boolean>;
  /** The file the version shown came from, as it came, when core keeps it. */
  originalFile?: BrainOriginalFile | undefined;
  /** Who it answers for, for Share. */
  access?: SourceAccess | undefined;
}) => {
  const { t } = useLingui();
  const ai = useDocumentAi();
  // oxlint-disable-next-line react/hook-use-state -- made once, never replaced
  const [handle] = useState(() => new DocumentEditorHandle());
  // oxlint-disable-next-line react/hook-use-state -- made once, never replaced
  const [viewerHandle] = useState(() => new ViewerHandle());
  const view = useSourceView({
    format,
    originalFile,
    unavailable,
    said,
    title,
  });
  const modes = useModes(view.viewing ? "prose" : view.layout);
  const doc = useDocumentDraft({
    read: view.read,
    fallbackTitle: title,
    save: view.writable ? save : undefined,
    raw: view.raw,
  });
  const sheet = useSheetSave({
    on: view.kind === "sheet" && view.viewing && saveFile !== undefined,
    handle: viewerHandle,
    originalFile,
    saveFile,
  });
  const rawItem = useRawItem(
    view.read !== undefined,
    view.rawText,
    view.setRawText
  );
  const brainItem = useBrainReadItem(
    view.kind !== undefined && !view.asDocument,
    view.brainRead,
    view.setBrainRead
  );
  const imports = useDocumentImport(handle);
  const versionBadge = useVersionBadge(versions.length, shown);
  const bar = useDocumentBar({
    ...barStateOf(view.viewing, sheet, doc),
    handle,
    ai,
  });
  const takeOn = useWordTakeOn({
    offered: save !== undefined && isWord(originalFile, format),
    view,
    originalFile,
    title,
    onAdopt: doc.adopt,
  });
  const markdownLabel = useMarkdownLabel(view.kind);
  const exports = useViewerExports(view.exportKind, viewerHandle, title);
  const untitled = t`Untitled document`;
  const shownTitle = titleShown(view, doc.heading || untitled, title);
  const { written } = view;
  return (
    <ArtifactWorkspace
      actions={bar.actions}
      exportMenu={
        <ExportMenu
          actions={exports}
          document={written}
          markdown={
            written ? markdownOfDocument(doc.heading, doc.body) : view.text
          }
          markdownLabel={markdownLabel}
          originalFile={originalFile}
          printable={view.kind === "docx"}
          title={shownTitle}
        />
      }
      share={<SourceShare access={access} title={shownTitle} />}
      tools={bar.tools}
      backLabel={t`Back to sources`}
      badge={versionBadge}
      icon={<SourceMark format={format} />}
      inspector={{
        label: t`Details`,
        open: details,
        onOpenChange: onDetailsChange,
        content: (
          <SourceDetails
            format={format}
            onChoose={onChoose}
            shown={shown}
            versions={versions}
            {...facts}
          />
        ),
      }}
      mode={view.mode}
      modes={modes}
      onClose={onClose}
      onModeChange={view.handleModeChange}
      outline={view.outline}
      overflowMenu={[
        ...(doc.editing ? [imports.item] : []),
        ...takeOn,
        ...brainItem,
        ...rawItem,
        ...menu,
      ]}
      searchable={!view.drawn}
      sectionLabel={t`Sources`}
      surface={view.surface}
      title={shownTitle}
      viewer={view.drawn}
      zoomable={view.zoomable}
    >
      {imports.picker}
      {view.drawnFile === undefined ? (
        <Canvas
          document={
            <DocumentPage
              after={view.brainRead ? facts.learned : undefined}
              ai={ai}
              body={doc.body}
              editable={doc.editing}
              handle={handle}
              heading={doc.heading}
              onBodyChange={doc.handleBodyChange}
              onHeadingChange={doc.handleHeadingChange}
              toolbar={bar.toolbar}
            />
          }
          layout={view.layout}
          raw={view.raw}
          said={said}
          sheet={viewerHandle}
          title={title}
          unavailable={unavailable}
        />
      ) : (
        <SourceViewer
          editable={saveFile !== undefined}
          handle={viewerHandle}
          kind={view.drawnFile.kind}
          onDirtyChange={sheet.handleDirtyChange}
          originalFile={view.drawnFile.file}
          title={title}
        />
      )}
    </ArtifactWorkspace>
  );
};

/** A team the person is in, whom a new document may be for. */
interface Team {
  id: string;
  name: string;
}

/** Whom a new document is for, as the picker's value: `me`, `everyone`, or `team:<id>`. */
const readersOf = (value: string): BrainUploadReaders => {
  if (value.startsWith("team:")) {
    return { kind: "team", teamId: value.slice("team:".length) };
  }
  return value === "everyone" ? { kind: "everyone" } : { kind: "me" };
};

/** Whom a new document is for: only them, everyone, or a team of theirs. */
const AudiencePicker = ({
  value,
  teams,
  disabled,
  onChange,
}: {
  value: string;
  teams: readonly Team[];
  disabled: boolean;
  onChange: (value: string) => void;
}) => {
  const { t } = useLingui();
  return (
    <Select
      disabled={disabled}
      items={[
        { value: "me", label: t`Only you` },
        { value: "everyone", label: t`Everyone` },
        ...teams.map(({ id, name }) => ({
          value: `team:${id}`,
          label: t`Team ${name}`,
        })),
      ]}
      onValueChange={(chosen) => {
        if (chosen !== null) {
          onChange(chosen);
        }
      }}
      value={value}
    >
      <SelectTrigger aria-label={t`Who can read it`} size="sm" variant="ghost">
        <SelectValue />
      </SelectTrigger>
      <SelectContent />
    </Select>
  );
};

/**
 * A new document on Sources, written in place: its title, whom it is for
 * under it, and its body; Create document (or ⌘S) adds it to the Brain
 * through `create`, true once added.
 */
export const NewSourceDocument = ({
  teams,
  create,
  onClose,
}: {
  teams: readonly Team[];
  create: (
    heading: string,
    body: string,
    readers: BrainUploadReaders
  ) => Promise<boolean>;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const ai = useDocumentAi();
  // oxlint-disable-next-line react/hook-use-state -- made once, never replaced
  const [handle] = useState(() => new DocumentEditorHandle());
  const [draft, setDraft] = useState<Draft>({ heading: "", body: "" });
  const [audience, setAudience] = useState("me");
  const [saving, setSaving] = useState(false);
  const imports = useDocumentImport(handle);
  const [toolbar, setToolbar] = useState(false);
  const ready =
    !saving && (draft.heading.trim() !== "" || draft.body.trim() !== "");
  const commit = () => {
    if (!ready) {
      return;
    }
    setSaving(true);
    void (async () => {
      const created = await create(
        draft.heading,
        draft.body,
        readersOf(audience)
      );
      if (!created) {
        setSaving(false);
      }
    })();
  };
  useSaveKey(true, commit);
  return (
    <ArtifactWorkspace
      actions={
        <Button disabled={!ready} onClick={commit} size="sm">
          {saving ? t`Saving…` : t`Create document`}
        </Button>
      }
      backLabel={t`Back to sources`}
      icon={
        <SourceMark
          format={sourceFormat({ title: "a.md", origin: "document" })}
        />
      }
      onClose={onClose}
      overflowMenu={[imports.item]}
      sectionLabel={t`Sources`}
      surface="document"
      title={draft.heading.trim() === "" ? t`Untitled document` : draft.heading}
      tools={
        <WritingTools
          onCheck={() => {
            handle.check();
          }}
          onToolbarChange={setToolbar}
          toolbar={toolbar}
        />
      }
    >
      {imports.picker}
      <DocumentPage
        ai={ai}
        body={draft.body}
        editable
        handle={handle}
        heading={draft.heading}
        toolbar={toolbar}
        onBodyChange={(body) => {
          setDraft({ ...draft, body });
        }}
        onHeadingChange={(heading) => {
          setDraft({ ...draft, heading });
        }}
        under={
          <AudiencePicker
            disabled={saving}
            onChange={setAudience}
            teams={teams}
            value={audience}
          />
        }
      />
    </ArtifactWorkspace>
  );
};
