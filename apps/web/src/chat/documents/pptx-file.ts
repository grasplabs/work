import { slidesOf } from "@grasp-os/shared/slides";
import { parseMarkdown } from "@grasp-os/ui/components/markdown";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import Presentation from "pptxgenjs";

import type { MarkdownNode } from "../markdown-words.ts";
import { plainWordsOf } from "../markdown-words.ts";
import { clean, runsOf } from "./markdown-runs.ts";
import type { Definitions, Run } from "./markdown-runs.ts";
import {
  cut,
  gap,
  heightOf,
  pagesOf,
  partsOf,
  rowHeights,
  side,
  sizeWithin,
  slide,
  startThatFits,
  tableSize,
  top,
  width,
} from "./pptx-pages.ts";
import type { Line, Part } from "./pptx-pages.ts";
import { isTitleSlide } from "./title-slide.ts";

// A PowerPoint file of the slides an agent wrote: text, lists and tables as
// PowerPoint's own, to be changed there, and what the speaker says as the
// slide's notes. A slide that holds more than fits a page goes on over more of
// them (pptx-pages.ts). Nothing in it loads or runs.

type Text = Presentation.TextProps;
type Table = Extract<MarkdownNode, { type: "table" }>;

const ink = "1A1A1A";
const muted = "767672";
const line = "C9C9C5";
const ground = "F4F4F2";
/** The ground of a title slide, as the page draws it (work-view.tsx), and the inks on it. */
const pine = "0B5E4E";
const white = "FFFFFF";
const pale = "CFE3DD";
const font = "Calibri";
const mono = "Consolas";

const textOf = (
  { text, bold, italic, strike, code, link }: Run,
  more: Presentation.TextPropsOptions
): Text => ({
  text,
  options: {
    ...more,
    ...(bold === true ? { bold } : {}),
    ...(italic === true ? { italic } : {}),
    ...(strike === true ? { strike: "sngStrike" as const } : {}),
    ...(code === true ? { fontFace: mono } : {}),
    ...(link === undefined ? {} : { hyperlink: { url: link } }),
  },
});

const markOf = (
  { mark }: Line,
  start: number | undefined
): Pick<Presentation.TextPropsOptions, "bullet"> => {
  if (mark === undefined) {
    return {};
  }
  return {
    bullet:
      mark === "bullet"
        ? { indent: 18 }
        : {
            type: "number",
            indent: 22,
            ...(start === undefined ? {} : { numberStartAt: start }),
          },
  };
};

/** Where each list of `lines` starts to count: at the first of it that stands here. Said for each of them, as PowerPoint counts on only among the same. */
const startsOf = (
  lines: readonly Line[]
): ReadonlyMap<MarkdownNode, number> => {
  const starts = new Map<MarkdownNode, number>();
  for (const { item } of lines) {
    if (item !== undefined && !starts.has(item.of)) {
      starts.set(item.of, item.number);
    }
  }
  return starts;
};

const paragraphsOf = (lines: readonly Line[], size: number): Text[] => {
  const starts = startsOf(lines);
  return lines.flatMap((each) => {
    const { runs, level, bold, item } = each;
    const standing: Presentation.TextPropsOptions = {
      indentLevel: level,
      paraSpaceAfter: size * gap,
      ...(bold === true ? { bold } : {}),
    };
    // An empty line is a line too.
    const words = runs.length === 0 ? [{ text: " " }] : runs;
    return words.map((run, at) =>
      textOf(run, {
        ...standing,
        // Each run with a mark would start a line of its own.
        ...(at === 0 ? markOf(each, item && starts.get(item.of)) : {}),
        ...(at === words.length - 1 ? { breakLine: true } : {}),
      })
    );
  });
};

const tableOf = (
  { children: rows, align }: Table,
  definitions: Definitions
): Presentation.TableRow[] => {
  const columns = Math.max(1, rows[0]?.children.length ?? 1);
  return rows.map(({ children }, row) =>
    Array.from({ length: columns }, (_, column): Presentation.TableCell => {
      const cell = children[column];
      const runs = cell === undefined ? [] : runsOf(cell, definitions);
      const place = align?.[column];
      return {
        text: cut(runs).flatMap((words, nth, lines) =>
          (words.length === 0 ? [{ text: " " }] : words).map((run, at, all) =>
            textOf(run, {
              ...(row === 0 ? { bold: true } : {}),
              ...(at === all.length - 1 && nth < lines.length - 1
                ? { breakLine: true }
                : {}),
            })
          )
        ),
        options: {
          ...(place === "right" || place === "center" ? { align: place } : {}),
          ...(row === 0 ? { fill: { color: ground } } : {}),
        },
      };
    })
  );
};

const addParts = (
  page: Presentation.Slide,
  parts: readonly Part[],
  size: number
) => {
  let y = top;
  for (const part of parts) {
    const height = heightOf(part, size);
    if (part.kind === "table") {
      page.addTable(tableOf(part.table, part.definitions), {
        x: side,
        y,
        w: width,
        colW: [...part.columns],
        rowH: rowHeights(part, tableSize(size)),
        fontSize: tableSize(size),
        fontFace: font,
        color: ink,
        valign: "middle",
        margin: [0.04, 0.1, 0.04, 0.1],
        border: { type: "solid", pt: 0.5, color: line },
      });
    } else {
      page.addText(paragraphsOf(part.lines, size), {
        x: side,
        y,
        w: width,
        h: height,
        fontSize: size,
        fontFace: font,
        color: ink,
        valign: "top",
        margin: 0,
      });
    }
    y += height;
  }
};

/** A paragraph's own settings, where they stand after its first words. */
const settingsLater = /(?<=<\/a:r>)<a:pPr[^>]*(?:\/>|>.*?<\/a:pPr>)/gsu;

/** The notes' own theme, and where the notes' master and the slides' say theirs. */
const notesTheme = "ppt/theme/theme2.xml";
const notesLinks = "ppt/notesMasters/_rels/notesMaster1.xml.rels";
const slidesTheme = "ppt/theme/theme1.xml";

/**
 * The file as PowerPoint takes it, where PptxGenJS writes it otherwise:
 * - a paragraph's settings stand once, at its start, not again before each
 *   of its words in another look. A `<` in a slide's own words is `&lt;`
 *   there, so none of them is taken for one;
 * - the notes' master is named before the slides, as the format has it, and
 *   has a theme of its own: no two masters share one;
 * - no part is listed that the file doesn't have: it lists a master for each
 *   slide, and a program that looks for the others shows nothing at all;
 * - it holds files alone, no folders.
 */
const mended = (file: Uint8Array): Blob => {
  const files = Object.fromEntries(
    Object.entries(unzipSync(file)).filter(([name]) => !name.endsWith("/"))
  );
  const change = (name: string, to: (text: string) => string) => {
    const bytes = files[name];
    if (bytes !== undefined) {
      files[name] = strToU8(to(strFromU8(bytes)));
    }
  };
  for (const name of Object.keys(files)) {
    if (/^ppt\/slides\/slide\d+\.xml$/u.test(name)) {
      change(name, (text) => text.replaceAll(settingsLater, ""));
    }
  }
  change("ppt/presentation.xml", (text) =>
    text.replace(
      /(?<slides><p:sldIdLst>.*?<\/p:sldIdLst>)(?<notes><p:notesMasterIdLst>.*?<\/p:notesMasterIdLst>)/su,
      "$<notes>$<slides>"
    )
  );
  const theme = files[slidesTheme];
  if (theme !== undefined && Object.hasOwn(files, notesLinks)) {
    files[notesTheme] = theme;
    change(notesLinks, (text) => text.replace("theme1.xml", "theme2.xml"));
  }
  change("[Content_Types].xml", (text) =>
    text
      .replaceAll(
        /<Override PartName="\/(?<part>[^"]+)"[^>]*\/>/gu,
        (listed, part: string) => (Object.hasOwn(files, part) ? listed : "")
      )
      .replace(
        "</Types>",
        Object.hasOwn(files, notesTheme)
          ? `<Override PartName="/${notesTheme}" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>`
          : "</Types>"
      )
  );
  return new Blob([zipSync(files)], {
    type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  });
};

/** What every text of a file says of itself. */
const wordsIn = (language: string) => ({
  x: side,
  w: width,
  margin: 0,
  fontFace: font,
  color: ink,
  lang: language,
});

/** Adds a slide that says a title and a line or two; none where they don't fit it. */
const addTitleSlide = (
  file: Presentation,
  title: string,
  parts: readonly Part[],
  language: string
): Presentation.Slide | undefined => {
  const lines = parts.flatMap((part) =>
    part.kind === "lines" ? part.lines : []
  );
  const size = sizeWithin(title, [44, 40, 36, 32, 28], 1.9);
  if (size === undefined || heightOf({ kind: "lines", lines }, 20) > 1.9) {
    return undefined;
  }
  const words = wordsIn(language);
  const page = file.addSlide();
  page.background = { color: pine };
  page.addText(title, {
    ...words,
    color: white,
    y: 2.1,
    h: 1.9,
    fontSize: size,
    bold: true,
    valign: "bottom",
  });
  page.addText(paragraphsOf(lines, 20), {
    ...words,
    y: 4.2,
    h: 1.9,
    fontSize: 20,
    color: pale,
    valign: "top",
  });
  return page;
};

/** The sizes of a slide's title, and how high it stands at most. */
const titleSizes = [32, 28, 26, 24, 22, 20, 18];
const titleHeight = 1.1;

/** Whether `title` stands over a slide, also with the page it is on after it. */
const standsOver = (title: string): boolean =>
  sizeWithin(`${title}… (999/999)`, titleSizes, titleHeight) !== undefined;

/** As much of `title` as stands over a slide, and all of it as a line of its own where that isn't all. */
const headOf = (title: string): { head: string; rest: Part[] } =>
  standsOver(title)
    ? { head: title, rest: [] }
    : {
        head: `${startThatFits(title, standsOver)}…`,
        rest: [
          { kind: "lines", lines: [{ runs: [{ text: title }], level: 0 }] },
        ],
      };

/** Adds a slide, on as many pages as it takes: the first of them. */
const addSlide = (
  file: Presentation,
  title: string,
  parts: readonly Part[],
  language: string
): Presentation.Slide | undefined => {
  const { head, rest } = headOf(title);
  const { pages, size } = pagesOf([...rest, ...parts]);
  const added = pages.map((each, at) => {
    const page = file.addSlide();
    if (head !== "") {
      const said =
        pages.length === 1 ? head : `${head} (${at + 1}/${pages.length})`;
      page.addText(said, {
        ...wordsIn(language),
        y: 0.5,
        h: titleHeight,
        fontSize: sizeWithin(said, titleSizes, titleHeight) ?? 18,
        bold: true,
        valign: "middle",
      });
    }
    addParts(page, each, size);
    page.slideNumber = {
      x: slide.width - side - 0.6,
      y: 6.95,
      w: 0.6,
      h: 0.3,
      fontFace: font,
      fontSize: 11,
      color: muted,
      align: "right",
    };
    return page;
  });
  return added[0];
};

/** The PowerPoint file of the slides `markdown` holds. */
export const pptxOf = async ({
  title,
  markdown,
  language,
}: {
  title: string;
  markdown: string;
  language: string;
}): Promise<Blob> => {
  const file = new Presentation();
  file.layout = "LAYOUT_WIDE";
  file.title = clean(title);
  file.subject = "";
  // Whose it is, is for the person to say.
  file.author = "";
  file.company = "";
  file.theme = { headFontFace: font, bodyFontFace: font };
  for (const [at, each] of slidesOf(markdown).entries()) {
    const parts = partsOf(each.body);
    // A title may hold emphasis, which PowerPoint gives no mark.
    const said = plainWordsOf(parseMarkdown(clean(each.title)));
    const page =
      (isTitleSlide(each, at)
        ? addTitleSlide(file, said, parts, language)
        : undefined) ?? addSlide(file, said, parts, language);
    if (each.notes !== "") {
      page?.addNotes(clean(each.notes));
    }
  }
  const written = await file.write({ outputType: "uint8array" });
  if (!(written instanceof Uint8Array)) {
    throw new TypeError("No file came of the slides");
  }
  return mended(written);
};
