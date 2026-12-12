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
import { parseTable } from "../frame/artifact-viewer/csv.ts";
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
import { SheetRibbon } from "../frame/artifact-viewer/sheet-ribbon.tsx";
import { viewerKindOfMedia } from "../frame/artifact-viewer/viewer-preload.ts";
import type { ViewerKind } from "../frame/artifact-viewer/viewer-preload.ts";
import { ViewerHandle } from "../frame/artifact-viewer/viewers/viewer-handle.ts";
import type { DroppedPart } from "../frame/artifact-viewer/viewers/workbook-bridge.ts";
import { DocumentEditor } from "../frame/document-editor/document-editor.tsx";
import { useDocumentImport } from "../frame/document-editor/document-import.tsx";
import { DocumentTitle } from "../frame/document-editor/document-title.tsx";
import { DocumentEditorHandle } from "../frame/document-editor/editor-handle.ts";
import type { DocumentAi } from "../frame/document-editor/editor-handle.ts";
import { DocumentRibbon } from "../frame/document-editor/ribbon.tsx";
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
  DroppedPartsWarning,
  SourceTextSheet,
  SourceViewer,
  useViewerExports,
  wordFileOf,
  wordMarkdownOf,
} from "./source-viewer.tsx";

// One source open in the Artifact workspace (frame/artifact-viewer), the
// whole window while it is: its tab among the files open, its mark, title
// and version; at the bar's end Save while it has changes, Export ▾, Share,
// and one "…" for the rest (Import, Details, its raw text, the Word file's
// own layout, and what may be done to an upload). A page of prose or text
// is a document: its title once, in the serif, wrapping as long as it is,
// and its body in the document editor, with Grasp's writing help and the
// ribbon docked under the bar (document-editor/ribbon.tsx), written in place
// when the person may add a version of the upload, the newest is shown and
// it is a document of text (Markdown or plain text, or one written in
// Grasp) or a Word file; else the same page read only. A Word file core
// keeps opens as a document at once: read from the file itself through
// mammoth, its name the title, written in place and saved as its next
// version as a Word file again (export-docx.ts); "Original Word layout" in
// the "…" draws the file as Word laid it out (docx-preview), until Edit
// document. Any other file core keeps as it came (a PDF, an Excel or
// PowerPoint file, a CSV, a picture) is drawn as it came, in its viewer
// (source-viewer.tsx), never written in place but for a spreadsheet's
// cells, saved as its next version; "What the Brain read" in the "…" shows
// the text the Brain read from it and what it learned, until Back to file.
// With no file kept, a PDF's text shows read only, a table in the
// workbook's grid, read only, and slides laid out on the canvas, zoomed; a
// table or slides may also be shown as they are. The inspector, closed
// until asked for, lists what is known of it (its format, who it answers
// for, when it was added, its version), what may be done to an upload, and
// what the Brain learned from the version shown. `NewSourceDocument` is the
// same page for a document not saved yet, with whom it is for under its
// title.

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

/**
 * How a source is laid out as shown: as `layoutOf` lays out its format,
 * but an upload core kept only the text of (`textOnly`) reads as a
 * document unless that text is still a table, for the workbook's grid:
 * text kept of a deck is no deck any more.
 */
const shownLayoutOf = ({
  format,
  textOnly,
  said,
  asDocument,
}: {
  format: SourceFormat;
  textOnly: boolean;
  said: SourceSaid;
  /** What the Brain read from a file, or a Word file written in place: a document. */
  asDocument: boolean;
}): SourceLayout => {
  const layout = asDocument ? "prose" : layoutOf(format);
  if (!textOnly || layout === "plain" || layout === "prose") {
    return layout;
  }
  return layout === "table" &&
    (said.state !== "text" || parseTable(said.text) !== undefined)
    ? "table"
    : "prose";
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
  autoFocus = false,
  under,
  after,
  fullWidth,
  ai,
  handle,
  onHeadingChange,
  onBodyChange,
}: {
  heading: string;
  body: string;
  editable: boolean;
  /** The cursor in its title as it opens: a new document's. */
  autoFocus?: boolean;
  /** Under the title: whom a new document is for. */
  under?: ReactNode;
  /** After the body: what the Brain learned from a file's text. */
  after?: ReactNode;
  /** The column runs the canvas's whole width (the ribbon's Full width). */
  fullWidth: boolean;
  ai: DocumentAi | undefined;
  handle: DocumentEditorHandle;
  onHeadingChange: (heading: string) => void;
  onBodyChange: (body: string) => void;
}) => {
  const { t } = useLingui();
  const untitled = t`Untitled document`;
  return (
    <ArtifactPage fullWidth={fullWidth}>
      <div {...stylex.props(styles.lead)}>
        <DocumentTitle
          ariaLabel={t`Title`}
          autoFocus={autoFocus}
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
 * The page's own bar for a document: Save while it has changes; and,
 * while it is written in place, the ribbon docked under the bar, which says
 * whether it is saved, the page's width its Full width. A spreadsheet
 * written in place docks its own ribbon (sheet-ribbon.tsx) the same way.
 */
const useDocumentBar = ({
  dirty,
  saving,
  saved,
  writing,
  sheetWriting,
  handle,
  sheet,
  onSave,
}: {
  dirty: boolean;
  saving: boolean;
  saved: boolean;
  writing: boolean;
  /** A spreadsheet is drawn that may be saved as a new version. */
  sheetWriting: boolean;
  handle: DocumentEditorHandle;
  sheet: ViewerHandle;
  onSave: () => void;
}) => {
  const { t } = useLingui();
  const [fullWidth, setFullWidth] = useState(false);
  let status: ReactNode = null;
  if (saving) {
    status = <span {...stylex.props(styles.saved)}>{t`Saving…`}</span>;
  } else if (!dirty && saved) {
    status = <span {...stylex.props(styles.saved)}>{t`Saved`}</span>;
  }
  const save =
    dirty && !saving ? (
      <Button onClick={onSave} size="sm">
        {t`Save`}
      </Button>
    ) : null;
  if (writing) {
    return {
      fullWidth,
      actions: save ?? undefined,
      ribbon: (
        <DocumentRibbon
          fullWidth={fullWidth}
          handle={handle}
          onFullWidthChange={setFullWidth}
          status={status}
        />
      ),
    };
  }
  if (sheetWriting) {
    return {
      fullWidth,
      actions: save ?? undefined,
      ribbon: <SheetRibbon handle={sheet} status={status} />,
    };
  }
  return {
    fullWidth,
    actions:
      status === null && save === null ? undefined : (
        <>
          {status}
          {save}
        </>
      ),
    ribbon: undefined,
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
  // What was typed while it may be written; else what was read.
  const typed = editing ? draft : undefined;
  const heading = typed?.heading ?? read?.heading ?? stemOf(fallbackTitle);
  const body = typed?.body ?? read?.body ?? "";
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

/** "Original Word layout" in the "…", for a Word file shown as a document: the file as Word laid it out, or back to the document. */
const useWordLayoutItem = (
  shown: boolean,
  laidOut: boolean,
  onLaidOut: (laidOut: boolean) => void
): DropdownMenuMoreItem[] => {
  const { t } = useLingui();
  if (!shown) {
    return [];
  }
  return [
    laidOut
      ? {
          label: t`Edit document`,
          icon: FilePenIcon,
          onSelect: () => {
            onLaidOut(false);
          },
        }
      : {
          label: t`Original Word layout`,
          icon: FileDocIcon,
          onSelect: () => {
            onLaidOut(true);
          },
        },
  ];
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
 * version. ⌘S saves it too. Before the first save of a workbook with
 * parts the new version leaves out (charts, macros…), `warning` asks.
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
  // What the warning names, read from the viewer on Save, as it is then;
  // kept while the warning closes, so its words don't empty as it goes.
  const [asking, setAsking] = useState<{
    open: boolean;
    dropped: readonly DroppedPart[];
  }>({ open: false, dropped: [] });
  // The file whose leaving parts out the person accepted: asked once a file.
  const [acceptedFor, setAcceptedFor] = useState<string>();
  const write = () => {
    if (saveFile === undefined || originalFile === undefined) {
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
  const commit = () => {
    if (!on || !dirty || saving) {
      return;
    }
    const parts = handle.actions.dropped ?? [];
    if (acceptedFor !== originalFile?.url && parts.length > 0) {
      setAsking({ open: true, dropped: parts });
      return;
    }
    write();
  };
  const { dropped } = asking;
  const handleAccept = () => {
    setAcceptedFor(originalFile?.url);
    setAsking({ open: false, dropped });
    write();
  };
  useSaveKey(on, commit);
  return {
    on,
    dirty: on && dirty,
    saving,
    commit,
    handleDirtyChange: setDirty,
    warning: (
      <DroppedPartsWarning
        dropped={dropped}
        onOpenChange={(open) => {
          setAsking({ open, dropped });
        }}
        onSave={handleAccept}
        open={asking.open}
      />
    ),
  };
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
 * none while what the Brain read from it is asked for, or a Word file is
 * written in place, or it can't be shown.
 */
const fileDrawnOf = ({
  originalFile,
  unavailable,
  brainRead,
  asWord,
}: {
  originalFile: BrainOriginalFile | undefined;
  unavailable: ReactNode;
  brainRead: boolean;
  asWord: boolean;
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
      asWord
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

/** A Word file read as a document: while it is read, its body as Markdown, or that it couldn't be. */
type WordRead =
  | { state: "loading" }
  | { state: "ready"; body: string }
  | { state: "failed" };

/**
 * The Word file at `url` read as a document through mammoth
 * (`wordMarkdownOf`), once per file; none without one.
 */
const useWordDocument = (url: string | undefined): WordRead | undefined => {
  const [read, setRead] = useState<{ url: string; read: WordRead }>();
  useEffect(() => {
    if (url === undefined) {
      return holdNothing;
    }
    let left = false;
    void (async () => {
      const body = await wordMarkdownOf(url);
      if (!left) {
        setRead({
          url,
          read:
            body === undefined ? { state: "failed" } : { state: "ready", body },
        });
      }
    })();
    return () => {
      left = true;
    };
  }, [url]);
  if (url === undefined) {
    return undefined;
  }
  return read?.url === url ? read.read : { state: "loading" };
};

/** The document a Word file was read as: its name the title, all it says the body. */
const wordDocumentOf = (
  word: WordRead | undefined,
  fileName: string | undefined
): SourceDocument | undefined =>
  word?.state === "ready"
    ? { heading: stemOf(fileName ?? ""), body: word.body, fileName: undefined }
    : undefined;

/**
 * What the canvas waits on: a Word file written in place, while it is read
 * (its body then, where the Brain's text isn't there yet); else the
 * Brain's text.
 */
const saidShown = (
  asWord: boolean,
  word: WordRead | undefined,
  said: SourceSaid
): SourceSaid => {
  if (!asWord || said.state === "text") {
    return said;
  }
  return word?.state === "ready"
    ? { state: "text", text: word.body }
    : { state: "loading" };
};

/** The address of the Word file core keeps: none for any other file, or one that can't be shown. */
const wordUrlOf = (
  originalFile: BrainOriginalFile | undefined,
  unavailable: ReactNode
): string | undefined =>
  originalFile !== undefined &&
  unavailable === undefined &&
  viewerKindOfMedia(originalFile.mediaType) === "docx"
    ? originalFile.url
    : undefined;

/** The document shown: a Word file's as mammoth read it, else the source's text, split. */
const documentOf = ({
  asWord,
  word,
  fileName,
  isDocument,
  text,
  title,
}: {
  asWord: boolean;
  word: WordRead | undefined;
  fileName: string | undefined;
  isDocument: boolean;
  text: string | undefined;
  title: string;
}): SourceDocument | undefined => {
  if (asWord) {
    return wordDocumentOf(word, fileName);
  }
  return isDocument && text !== undefined
    ? splitSourceDocument(text, title)
    : undefined;
};

/**
 * Whether the document shown is written in place, and Export takes it away
 * as written now: a document of text, a Word file's, or a Word file's
 * text where core kept no file (saved as Markdown); never what the Brain
 * read from a file.
 */
const writingOf = ({
  read,
  writes,
  brainRead,
}: {
  read: SourceDocument | undefined;
  writes: boolean;
  brainRead: boolean;
}) => ({
  written: read !== undefined && writes,
  writable: !brainRead && writes,
});

/**
 * How a source is shown: a Word file core keeps written in place, read
 * from the file itself, unless its own layout is asked for; any other file
 * core keeps drawn as it came, in its viewer; what the Brain read from one
 * when asked for; else its text as a document, a table's workbook or
 * slides, laid out or as it is.
 */
const useSourceView = ({
  format,
  originalFile,
  upload,
  unavailable,
  said,
  title,
}: {
  format: SourceFormat;
  originalFile: BrainOriginalFile | undefined;
  /** Whether it is an upload, a file someone added. */
  upload: boolean;
  unavailable: ReactNode;
  said: SourceSaid;
  title: string;
}) => {
  const [mode, setMode] = useState("laid");
  // A document's text as it is, from the "…".
  const [rawText, setRawText] = useState(false);
  // A Word file as Word laid it out, from the "…".
  const [wordLayout, setWordLayout] = useState(false);
  // What the Brain read from a file drawn as it came, from the "…".
  const [brainRead, setBrainRead] = useState(false);
  const word = useWordDocument(wordUrlOf(originalFile, unavailable));
  // Written in place unless its layout or what the Brain read is asked for,
  // or it couldn't be read: then it is drawn as it came.
  const asWord =
    word !== undefined && !wordLayout && !brainRead && word.state !== "failed";
  const { kind, drawnFile } = fileDrawnOf({
    originalFile,
    unavailable,
    brainRead,
    asWord,
  });
  const viewing = drawnFile !== undefined;
  // An upload core kept only the text of.
  const textOnly = upload && originalFile === undefined;
  const layout = shownLayoutOf({
    format,
    textOnly,
    said,
    asDocument: brainRead || asWord,
  });
  const isDocument = !viewing && (layout === "prose" || layout === "plain");
  const raw = isDocument ? rawText : mode === "raw";
  const shownSaid = saidShown(asWord, word, said);
  const text = shownSaid.state === "text" ? shownSaid.text : undefined;
  const read = documentOf({
    asWord,
    word,
    fileName: originalFile?.fileName,
    isDocument,
    text,
    title,
  });
  // A Word file's text, where core kept no file, is written in place too,
  // its first save a Word file from then on.
  const wordText = originalFile === undefined && format.id === "word";
  const wordFile = word !== undefined && word.state !== "failed";
  // A document of text or Word, which Grasp writes as such.
  const textOrWord = isText(originalFile, format) || wordFile || wordText;
  return {
    mode,
    handleModeChange: setMode,
    rawText,
    setRawText,
    wordLayout,
    setWordLayout,
    brainRead,
    setBrainRead,
    kind,
    drawnFile,
    viewing,
    layout,
    isDocument,
    raw,
    said: shownSaid,
    text,
    read,
    asWord,
    wordText,
    textOnly,
    // A Word file core keeps, either way it may be shown.
    wordFile,
    // Whether Grasp can write a file of its kind at all, whoever may.
    editableKind: textOrWord || kind === "sheet",
    outline: viewing ? [] : outlineOf(layout, raw, text),
    ...writingOf({
      read,
      writes: isText(originalFile, format) || asWord || wordText,
      brainRead,
    }),
    ...canvasOf({ drawnFile, layout, raw }),
  };
};

/** Whether the bar shows Save, and how: a spreadsheet's, while one is drawn, else the document's. */
const barStateOf = (
  viewing: boolean,
  sheet: { on: boolean; dirty: boolean; saving: boolean; commit: () => void },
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
        sheetWriting: sheet.on,
        onSave: sheet.commit,
      }
    : {
        dirty: doc.dirty,
        saving: doc.saving,
        saved: doc.saved,
        writing: doc.editing,
        sheetWriting: false,
        onSave: doc.handleSave,
      };

/** The title the bar shows: a document's own (`heading`), else the source's. */
const titleShown = (
  view: { isDocument: boolean; brainRead: boolean },
  heading: string,
  title: string
): string => (view.isDocument && !view.brainRead ? heading : title);

/**
 * Saves a Word file written in place as its next version, a Word file
 * again (`wordFileOf`, named for `fileName` when the document has no
 * title), through `saveFile`; none where it can't be saved.
 */
const useWordSave = (
  on: boolean,
  fileName: string,
  saveFile: ((file: File) => Promise<boolean>) | undefined
): ((heading: string, body: string) => Promise<boolean>) | undefined => {
  const { t } = useLingui();
  if (!on || saveFile === undefined) {
    return undefined;
  }
  return async (heading, body) => {
    const file = await wordFileOf(heading, body, fileName);
    if (file === undefined) {
      toast.error(
        t`Grasp couldn't write this Word file. Try again in a moment.`
      );
      return false;
    }
    return await saveFile(file);
  };
};

/**
 * Why a source shown opens as it does, in one line under the bar: an
 * upload core kept only the text of, read as a document or, a table
 * still, in the grid; an upload of a
 * kind Grasp doesn't write; else why the person can't save it (`locked`).
 * Nothing for one they may write, or anything not shown.
 */
const noticeOf = ({
  shown,
  textOnly,
  editableKind,
  spreadsheet,
  grid,
  upload,
  locked,
  words,
}: {
  shown: boolean;
  textOnly: boolean;
  editableKind: boolean;
  spreadsheet: boolean;
  /** Whether its text is laid out in the workbook's grid. */
  grid: boolean;
  upload: boolean;
  locked: ReactNode;
  words: {
    textOnly: string;
    textOnlySheet: string;
    textOnlyGrid: string;
    readOnlyKind: string;
  };
}): ReactNode => {
  if (!shown) {
    return undefined;
  }
  if (textOnly && !editableKind) {
    if (grid) {
      return words.textOnlyGrid;
    }
    return spreadsheet ? words.textOnlySheet : words.textOnly;
  }
  return upload && !editableKind ? words.readOnlyKind : locked;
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
  upload = false,
  locked,
  access,
  tab,
  newMenu,
  backLabel,
  elsewhere,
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
  /** Whether it is an upload, a file someone added: one Grasp says it can't edit, or kept only the text of. */
  upload?: boolean;
  /** Why the person can't save it, in one line: kept in sync from elsewhere, an older version, not theirs to change. */
  locked?: ReactNode;
  /** Who it answers for, for Share. */
  access?: SourceAccess | undefined;
  /** Its tab among the files open. */
  tab: { id: string; kind: "source" };
  /** `+`: the new files the page offers. */
  newMenu?: readonly DropdownMenuMoreItem[];
  /** Back's words: to the page it was opened from. */
  backLabel: string;
  /**
   * Where it is written instead, for one opened to read that the person
   * may write (a document of Brain › Sources, written in Documents): the
   * bar's one action.
   */
  elsewhere?: { label: string; onOpen: () => void } | undefined;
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
    upload,
    unavailable,
    said,
    title,
  });
  const modes = useModes(view.viewing ? "prose" : view.layout);
  // A Word file written in place is saved as a Word file, and so is a Word
  // file's text where core kept no file; any other document as Markdown.
  const asWordFile = view.asWord || view.wordText;
  const saveWord = useWordSave(
    asWordFile,
    originalFile?.fileName ?? title,
    saveFile
  );
  const saveDocument = asWordFile ? saveWord : save;
  const notice = noticeOf({
    shown: unavailable === undefined && view.said.state === "text",
    textOnly: view.textOnly,
    editableKind: view.editableKind,
    spreadsheet: format.anatomy === "table",
    grid: view.layout === "table",
    upload,
    locked,
    words: {
      textOnly: t`Only its text was kept, so it opens as a document you can read.`,
      textOnlySheet: t`Only its text was kept, so this spreadsheet opens as a document you can read.`,
      textOnlyGrid: t`Only its text was kept, so this spreadsheet opens read only, without its formulas or formatting.`,
      readOnlyKind: t`Grasp can show this kind of file, but not edit it.`,
    },
  });
  const doc = useDocumentDraft({
    read: view.read,
    fallbackTitle: title,
    save: view.writable ? saveDocument : undefined,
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
  const wordItem = useWordLayoutItem(
    view.wordFile && !view.brainRead && !view.raw,
    view.wordLayout,
    view.setWordLayout
  );
  const brainItem = useBrainReadItem(
    view.kind !== undefined,
    view.brainRead,
    view.setBrainRead
  );
  const imports = useDocumentImport(handle);
  const versionBadge = useVersionBadge(versions.length, shown);
  const bar = useDocumentBar({
    ...barStateOf(view.viewing, sheet, doc),
    handle,
    sheet: viewerHandle,
  });
  const markdownLabel = useMarkdownLabel(view.kind);
  const exports = useViewerExports(view.exportKind, viewerHandle, title);
  const untitled = t`Untitled document`;
  const shownTitle = titleShown(view, doc.heading || untitled, title);
  const { written } = view;
  return (
    <ArtifactWorkspace
      actions={
        // Opened elsewhere only to be written there: a kind Grasp can't
        // write keeps its own bar.
        elsewhere === undefined || !view.editableKind ? (
          bar.actions
        ) : (
          <Button
            onClick={() => {
              elsewhere.onOpen();
            }}
            size="sm"
          >
            {elsewhere.label}
          </Button>
        )
      }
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
      backLabel={backLabel}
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
      newMenu={newMenu}
      notice={notice}
      onClose={onClose}
      onModeChange={view.handleModeChange}
      outline={view.outline}
      overflowMenu={[
        ...(doc.editing ? [imports.item] : []),
        ...wordItem,
        ...brainItem,
        ...rawItem,
        ...menu,
      ]}
      ribbon={bar.ribbon}
      searchable={!view.drawn}
      surface={view.surface}
      tab={tab}
      title={shownTitle}
      viewer={view.drawn}
      zoomable={view.zoomable}
    >
      {imports.picker}
      {sheet.warning}
      {view.drawnFile === undefined ? (
        <Canvas
          document={
            <DocumentPage
              after={view.brainRead ? facts.learned : undefined}
              ai={ai}
              body={doc.body}
              editable={doc.editing}
              fullWidth={bar.fullWidth}
              handle={handle}
              heading={doc.heading}
              onBodyChange={doc.handleBodyChange}
              onHeadingChange={doc.handleHeadingChange}
            />
          }
          layout={view.layout}
          raw={view.raw}
          said={view.said}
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
 * A new document, a blank page with the cursor in its title: its title,
 * whom it is for under it, and its body; Create document (or ⌘S) adds it
 * to the Brain through `create`, true once added.
 */
export const NewSourceDocument = ({
  teams,
  create,
  onClose,
  newMenu,
  backLabel,
}: {
  teams: readonly Team[];
  /** Back's words: to the page it was started from. */
  backLabel: string;
  /** `+`: the new files the page offers. */
  newMenu?: readonly DropdownMenuMoreItem[];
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
  const [fullWidth, setFullWidth] = useState(false);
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
      backLabel={backLabel}
      icon={
        <SourceMark
          format={sourceFormat({ title: "a.md", origin: "document" })}
        />
      }
      newMenu={newMenu}
      onClose={onClose}
      overflowMenu={[imports.item]}
      ribbon={
        <DocumentRibbon
          fullWidth={fullWidth}
          handle={handle}
          onFullWidthChange={setFullWidth}
        />
      }
      surface="document"
      tab={{ id: "source:new", kind: "source" }}
      title={draft.heading.trim() === "" ? t`Untitled document` : draft.heading}
    >
      {imports.picker}
      <DocumentPage
        ai={ai}
        autoFocus
        body={draft.body}
        editable
        fullWidth={fullWidth}
        handle={handle}
        heading={draft.heading}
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
