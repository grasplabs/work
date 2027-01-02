import type { ChatSheet } from "@grasp-os/shared/chat-task";
import { isChatSheet } from "@grasp-os/shared/chat-task";
import { calculateSheet } from "@grasp-os/shared/sheets";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { IWorkbookData } from "@univerjs/presets";
import { useEffect, useState } from "react";

import { isFileGone } from "../../errors/error-reports.ts";
import type * as DocxViewerModule from "../../frame/artifact-viewer/viewers/docx-viewer.tsx";
import type * as PptxViewerModule from "../../frame/artifact-viewer/viewers/pptx-viewer.tsx";
import type * as SpreadsheetViewerModule from "../../frame/artifact-viewer/viewers/spreadsheet-viewer.tsx";
import {
  ViewerFailed,
  ViewerLoading,
} from "../../frame/artifact-viewer/viewers/viewer-parts.tsx";
import type { LinkAddress } from "../../link-address.ts";
import { leavingAddress, LeavingQuestion } from "../thread/answer-words.tsx";
import { cellText } from "./sheet-text.ts";
import { isSlides, officeFileOf } from "./work-files.ts";
import type { Version } from "./written.ts";
import { inExcel } from "./xlsx-file.ts";

// What an agent wrote as Office shows it: a Word file's pages, a deck's
// slides, a spreadsheet's grid (frame/artifact-viewer/viewers), each drawn
// from the very file that is saved, and loaded only as one opens.

/** What a viewer draws of a version, and the viewer. */
type Made =
  | {
      kind: "word";
      bytes: ArrayBuffer;
      Viewer: typeof DocxViewerModule.DocxViewer;
    }
  | {
      kind: "slides";
      bytes: ArrayBuffer;
      Viewer: typeof PptxViewerModule.PptxViewer;
    }
  | {
      kind: "sheet";
      snapshot: IWorkbookData;
      Viewer: typeof SpreadsheetViewerModule.SpreadsheetViewer;
    }
  /** A file of Grasp's own a new release took away: the page loads anew. */
  | { kind: "gone"; error: unknown }
  | { kind: "failed" };

/**
 * Makes what a viewer draws while its viewer loads beside it. Outside the
 * component: the React Compiler compiles neither `try` nor `import()`.
 */
const madeOf = async (
  { document, found }: Version,
  locale: string
): Promise<Made> => {
  try {
    if (isChatSheet(document)) {
      const [{ snapshotOf }, { SpreadsheetViewer }] = await Promise.all([
        import("./sheet-snapshot.ts"),
        import("../../frame/artifact-viewer/viewers/spreadsheet-viewer.tsx"),
      ]);
      return {
        kind: "sheet",
        snapshot: snapshotOf(document, document.language ?? locale),
        Viewer: SpreadsheetViewer,
      };
    }
    const bytesOf = async () => {
      const file = await officeFileOf(document, found, locale);
      return await file.arrayBuffer();
    };
    if (isSlides(document)) {
      const [bytes, { PptxViewer }] = await Promise.all([
        bytesOf(),
        import("../../frame/artifact-viewer/viewers/pptx-viewer.tsx"),
      ]);
      return { kind: "slides", bytes, Viewer: PptxViewer };
    }
    const [bytes, { DocxViewer }] = await Promise.all([
      bytesOf(),
      import("../../frame/artifact-viewer/viewers/docx-viewer.tsx"),
    ]);
    return { kind: "word", bytes, Viewer: DocxViewer };
  } catch (error) {
    // Offline looks like a missing script to the browser: reloading there
    // would drop the open chat onto the browser's offline page.
    return isFileGone(error) && navigator.onLine
      ? { kind: "gone", error }
      : { kind: "failed" };
  }
};

/** Where a link in a document leads, asked about before it opens. */
const useLinks = () => {
  const [address, setAddress] = useState<LinkAddress>();
  const [asking, setAsking] = useState(false);
  return {
    onLink: (href: string) => {
      const found = leavingAddress(href);
      if (found !== undefined) {
        setAddress(found);
        setAsking(true);
      }
    },
    question:
      address === undefined ? null : (
        <LeavingQuestion
          address={address}
          onOpenChange={setAsking}
          open={asking}
        />
      ),
  };
};

/** The most rows of a tab read out: past them the file is the place. */
const rowsRead = 200;

/** A spreadsheet's cells for a screen reader: to it the grid is a picture. */
const SheetWords = ({ sheet: { tabs } }: { sheet: ChatSheet }) => {
  const { i18n } = useLingui();
  const { values } = calculateSheet(tabs);
  return (
    <div {...stylex.props(visuallyHidden)}>
      {tabs.map(({ name, columns }, tab) => (
        <table key={name}>
          <caption>{name}</caption>
          <thead>
            <tr>
              {columns.map((column, at) => (
                <th key={at}>{column.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(values[tab] ?? []).slice(0, rowsRead).map((row, rowAt) => (
              <tr key={rowAt}>
                {columns.map((column, at) => (
                  <td key={at}>
                    {cellText(inExcel(row[at] ?? null), column, i18n.locale)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </div>
  );
};

/** One version, as Office shows it: another version is another view (its `key`). */
export const OfficeView = ({
  version,
  tab,
  onTab,
}: {
  version: Version;
  /** The tab of a spreadsheet it opens at. */
  tab: number;
  /** The tab of a spreadsheet the person goes to. */
  onTab: (tab: number) => void;
}) => {
  const { t, i18n } = useLingui();
  const { locale } = i18n;
  // A message that comes in makes the versions anew: this one stays as it was.
  // oxlint-disable-next-line react/hook-use-state -- held, never replaced
  const [drawn] = useState(version);
  const [made, setMade] = useState<Made>();
  const { onLink, question } = useLinks();
  const { title } = drawn.document;
  useEffect(() => {
    let gone = false;
    void (async () => {
      const next = await madeOf(drawn, locale);
      if (!gone) {
        setMade(next);
      }
    })();
    return () => {
      gone = true;
    };
  }, [drawn, locale]);
  if (made === undefined) {
    return <ViewerLoading label={t`Opening the document`} />;
  }
  if (made.kind === "gone") {
    throw made.error;
  }
  if (made.kind === "failed") {
    return <ViewerFailed />;
  }
  return (
    <>
      {made.kind === "word" ? (
        <made.Viewer bytes={made.bytes} onLink={onLink} title={title} />
      ) : null}
      {made.kind === "slides" ? (
        <made.Viewer bytes={made.bytes} title={title} />
      ) : null}
      {made.kind === "sheet" ? (
        <>
          <made.Viewer
            onSheet={onTab}
            sheet={tab}
            snapshot={made.snapshot}
            title={title}
          />
          {isChatSheet(drawn.document) ? (
            <SheetWords sheet={drawn.document} />
          ) : null}
        </>
      ) : null}
      {question}
    </>
  );
};
