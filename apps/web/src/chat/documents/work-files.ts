import type {
  ChatDocument,
  ChatDocumentWritten,
  ChatSheetFormat,
  ChatTextFormat,
  ChatWork,
} from "@grasp-os/shared/chat-task";
import { isChatSheet } from "@grasp-os/shared/chat-task";
import { calculateSheet } from "@grasp-os/shared/sheets";
import { slidesOf } from "@grasp-os/shared/slides";

import { downloadFile, downloadText } from "../../download.ts";
import {
  exportAs,
  fileNameOf,
  withoutTitleLine,
} from "../../export/export-file.tsx";
import type { ExportFile } from "../../export/export-file.tsx";
import { withAddresses } from "../thread/web-citations.ts";
import { writtenLanguage } from "./written-language.ts";
import { titleKey } from "./written.ts";
import type { Version } from "./written.ts";

// What a person saves of what an agent wrote for them, made in their
// browser as they ask for it: what writes a kind of file is loaded only
// then, and no file is ever kept by Grasp.

export type WorkFormat = ChatSheetFormat | ChatTextFormat;

/** The files `work` can be saved as, the one that was asked for first. */
export const formatsOf = (
  work: ChatWork
): readonly [WorkFormat, ...WorkFormat[]] => {
  if (isChatSheet(work)) {
    if (work.format === "pdf") {
      return ["pdf", "excel", "csv"];
    }
    return work.format === "csv"
      ? ["csv", "excel", "pdf"]
      : ["excel", "pdf", "csv"];
  }
  if (work.format === "powerpoint") {
    return ["powerpoint", "pdf", "markdown"];
  }
  if (work.format === "pdf") {
    return ["pdf", "word", "markdown"];
  }
  if (work.format === "markdown") {
    return ["markdown", "word", "pdf"];
  }
  return ["word", "pdf", "markdown"];
};

const extensions: Readonly<Record<WorkFormat, string>> = {
  word: "docx",
  pdf: "pdf",
  markdown: "md",
  powerpoint: "pptx",
  excel: "xlsx",
  csv: "csv",
};

/** What `work` is called as a file, in one line, such as "Plan.docx". */
export const workFile = (work: ChatWork & { title: string }): string =>
  `${work.title.replaceAll(/\s+/gu, " ").trim()}.${extensions[formatsOf(work)[0]]}`;

/** `title` on one line, letter for letter: a line it broke off is marked, so it never reads as a title with a space there. */
const onOneLine = (title: string): string =>
  title.trim().replaceAll(/\r\n|[\n\r]/gu, "↵");

/**
 * The newest version of the document that `reference` means, among all of a
 * chat's, each with its versions: by the name its file has or had, or by its
 * title. None where that could be more than one.
 */
export const referredTo = (
  reference: string,
  documents: readonly (readonly Version[])[]
): ChatDocumentWritten | undefined => {
  const [meant, ...others] = documents.filter((versions) =>
    versions.some(
      ({ document }) =>
        workFile(document) === reference ||
        titleKey(onOneLine(document.title)) === titleKey(reference)
    )
  );
  return others.length === 0 ? meant?.at(-1)?.document : undefined;
};

/**
 * What a question calls `document` by, on one line: its file's name, or its
 * own title, letter for letter as core tells titles apart, where another of
 * the chat's `documents` has a file of that name too.
 */
export const referenceTo = (
  document: ChatDocumentWritten,
  documents: readonly (readonly Version[])[]
): string => {
  const name = workFile(document);
  return referredTo(name, documents) === undefined
    ? onOneLine(document.title)
    : name;
};

/** Whether `work` is slides. */
export const isSlides = (work: ChatWork): boolean =>
  !isChatSheet(work) && work.format === "powerpoint";

/** The name `version` is saved under, without its extension: a later one says so, and never lies over the one before. */
export const workName = ({
  document: { title, version = 1 },
}: Pick<Version, "document">): string =>
  `${fileNameOf(title, "grasp-document")}${version > 1 ? `-v${version}` : ""}`;

/**
 * A document's words under its title, and whether the file puts that title
 * over them: not over a letter or a note, which has no heading at all and
 * whose title is only what it is called.
 */
export const openingOf = (
  title: string,
  markdown: string
): { body: string; heading: boolean } => {
  const whole = markdown.trim();
  const body = withoutTitleLine(whole, title);
  return { body, heading: body !== whole || /^#{1,6}[\t ]/mu.test(body) };
};

/** Slides as pages to read: what their speaker says is for the speaker alone. */
const handout = (markdown: string): string =>
  slidesOf(markdown)
    .map(({ title, body }) =>
      [title === "" ? "" : `## ${title}`, body].filter(Boolean).join("\n\n")
    )
    .join("\n\n---\n\n");

/** The Word or PowerPoint file of `version`, a text document: slides as PowerPoint, the rest as Word. */
export const officeFileOf = async (
  { title, markdown: written, format, language }: ChatDocument,
  found: Version["found"],
  locale: string
): Promise<Blob> => {
  const markdown = withAddresses(written, found.ids);
  const writtenIn = language ?? writtenLanguage(written, locale);
  if (format === "powerpoint") {
    const { pptxOf } = await import("./pptx-file.ts");
    return await pptxOf({ title, markdown, language: writtenIn });
  }
  const { body, heading } = openingOf(title, markdown);
  const { docxOf } = await import("./docx-file.ts");
  return await docxOf({
    title,
    heading,
    markdown: body,
    language: writtenIn,
  });
};

/** Saves `version` as `format`; `tab` is the one of a spreadsheet a CSV file is of. */
export const saveWork = async (
  version: Version,
  format: WorkFormat,
  { locale, tab }: { locale: string; tab: number }
): Promise<void> => {
  const { document, found } = version;
  const { title } = document;
  const language =
    document.language ??
    (isChatSheet(document)
      ? locale
      : writtenLanguage(document.markdown, locale));
  const name = workName(version);
  if (isChatSheet(document)) {
    if (format === "excel") {
      const { xlsxOf } = await import("./xlsx-file.ts");
      downloadFile(
        `${name}.xlsx`,
        new Blob([xlsxOf(document, language)], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        })
      );
      return;
    }
    if (format === "pdf") {
      const { tablesOf } = await import("./sheet-tables.ts");
      await exportAs(
        {
          name,
          title,
          markdown: () => tablesOf(document, language),
          own: { heading: true },
        },
        "pdf",
        language
      );
      return;
    }
    const { csvOf } = await import("./sheet-text.ts");
    const { tabs } = document;
    const shown = tabs[tab] ?? tabs[0];
    const of = shown === undefined ? 0 : tabs.indexOf(shown);
    downloadText(
      tabs.length > 1
        ? `${name}-${fileNameOf(shown?.name ?? "", String(of + 1))}.csv`
        : `${name}.csv`,
      csvOf(
        shown?.columns ?? [],
        calculateSheet(tabs).values[of] ?? [],
        locale
      ),
      "text/csv;charset=utf-8"
    );
    return;
  }
  if (format === "word" || format === "powerpoint") {
    downloadFile(
      `${name}.${format === "word" ? "docx" : "pptx"}`,
      await officeFileOf(document, found, locale)
    );
    return;
  }
  const markdown = withAddresses(document.markdown, found.ids);
  const file: ExportFile = {
    name,
    title,
    markdown: () =>
      format === "pdf" && isSlides(document) ? handout(markdown) : markdown,
    own: {
      heading: openingOf(title, markdown).heading || isSlides(document),
    },
  };
  await exportAs(file, format === "pdf" ? "pdf" : "md", language);
};
