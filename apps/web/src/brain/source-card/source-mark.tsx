// The mark on a source card's miniature sheet (source-card.tsx): what the
// source is, told at a glance. A file wears its format's mark, read from
// the extension its title ends in (a Word document, a PDF); a source synced
// from a connected system wears that system's (Outlook, SharePoint, Google
// Drive); anything else wears the mark of what wrote it (a staff list, an
// interview, a chat), drawn in Damsko's pine. Each format also picks the
// sheet's anatomy under its words: a page of prose, a table, a slide or a
// thread, drawn as faint bars, never as words nobody wrote.
//
// The formats' and systems' marks are filled and in each company's own
// colours, drawn on the 24 grid as frame/brands.ts draws its marks: a
// format's tile, its letter cut in white, before the page or the shapes it
// stands for.
import {
  BuildingIcon,
  FileIcon,
  filledMark,
  Icon,
  MessageSquareIcon,
  UsersIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

import { LinearLogo, NotionLogo } from "../../connections/brand-logos.ts";
import {
  BrandGoogle,
  BrandMicrosoft,
  BrandSlack,
  BrandTeams,
} from "../../frame/brands.ts";

interface Part {
  d: string;
  fill: string;
  /** How its overlapping shapes fill: `evenodd` leaves a shape inside another empty. */
  rule?: "evenodd";
}

/** A mark's filled parts as drawing data, on the 24 grid. */
const mark = (parts: Part[]): IconData =>
  filledMark(
    parts.map(
      (part, index) =>
        [
          "path",
          {
            key: `part-${index}`,
            d: part.d,
            fill: part.fill,
            ...(part.rule === undefined
              ? {}
              : { fillRule: part.rule, clipRule: part.rule }),
          },
        ] as const
    )
  );

/** The white a format's letter is cut in. */
const paper = "#FFFFFF";

/** The front tile every Office mark stands its letter on. */
const officeTile =
  "M3.5 6.5h8A1.5 1.5 0 0 1 13 8v8a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 2 16V8a1.5 1.5 0 0 1 1.5-1.5z";

/** Microsoft Word: its page in four blues, and its W. */
const WordMark: IconData = mark([
  {
    d: "M8.5 2h12A1.5 1.5 0 0 1 22 3.5V7H7V3.5A1.5 1.5 0 0 1 8.5 2z",
    fill: "#41A5EE",
  },
  { d: "M7 7h15v5H7z", fill: "#2B7CD3" },
  { d: "M7 12h15v5H7z", fill: "#185ABD" },
  {
    d: "M7 17h15v3.5a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 7 20.5z",
    fill: "#103F91",
  },
  { d: officeTile, fill: "#185ABD" },
  {
    d: "M3.9 9h1.3l.9 4.2.9-4.2h1l.9 4.2.9-4.2h1.3L9.6 15H8.4l-.9-4-.9 4H5.4z",
    fill: paper,
  },
]);

/** Microsoft Excel: its sheet in greens, and its X. */
const ExcelMark: IconData = mark([
  {
    d: "M8.5 2H14.5v5H7V3.5A1.5 1.5 0 0 1 8.5 2z",
    fill: "#21A366",
  },
  {
    d: "M14.5 2h6A1.5 1.5 0 0 1 22 3.5V7h-7.5z",
    fill: "#33C481",
  },
  { d: "M7 7h15v5H7z", fill: "#107C41" },
  {
    d: "M7 12h15v8.5a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 7 20.5z",
    fill: "#185C37",
  },
  { d: "M14.5 12H22v5h-7.5z", fill: "#107C41" },
  { d: officeTile, fill: "#107C41" },
  {
    d: "M4.2 9h1.6l1.7 2.6L9.2 9h1.6l-2.5 3 2.5 3H9.2l-1.7-2.6L5.8 15H4.2l2.5-3z",
    fill: paper,
  },
]);

/** Microsoft PowerPoint: its pie in corals, and its P. */
const PowerPointMark: IconData = mark([
  { d: "M14 2.5a9.5 9.5 0 1 1 0 19 9.5 9.5 0 0 1 0-19z", fill: "#ED6C47" },
  { d: "M4.5 12h19a9.5 9.5 0 0 1-19 0z", fill: "#D24726" },
  { d: "M14 2.5a9.5 9.5 0 0 1 9.5 9.5H14z", fill: "#F39B7F" },
  { d: officeTile, fill: "#B7472A" },
  {
    d: "M5 9h3.3a2.1 2.1 0 0 1 0 4.2H6.4V15H5zm1.4 1.2V12h1.8a.9.9 0 0 0 0-1.8z",
    fill: paper,
    rule: "evenodd",
  },
]);

/** Outlook: its envelope in blues, and its O. */
const OutlookMark: IconData = mark([
  {
    d: "M8.5 4h12A1.5 1.5 0 0 1 22 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 7 18.5v-13A1.5 1.5 0 0 1 8.5 4z",
    fill: "#0364B8",
  },
  {
    d: "M7 6.5 14.5 12 22 6.5v-1A1.5 1.5 0 0 0 20.5 4h-12A1.5 1.5 0 0 0 7 5.5z",
    fill: "#28A8EA",
  },
  { d: officeTile, fill: "#0078D4" },
  {
    d: "M7.5 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm0 1.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2z",
    fill: paper,
    rule: "evenodd",
  },
]);

/** SharePoint: its three circles in teals, and its S. */
const SharePointMark: IconData = mark([
  { d: "M14 2a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13z", fill: "#036C70" },
  { d: "M17.5 10a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z", fill: "#1A9BA1" },
  { d: "M13.5 15a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z", fill: "#37C6D0" },
  { d: officeTile, fill: "#038387" },
  {
    d: "M10 10.2c-.5-.6-1.4-1-2.5-1-1.5 0-2.5.8-2.5 1.9 0 2.4 4 1.5 4 3 0 .5-.6.9-1.5.9-1 0-1.8-.4-2.3-1l-.9 1c.7.8 1.9 1.2 3.2 1.2 1.7 0 2.8-.9 2.8-2.1 0-2.6-4-1.7-4-3 0-.5.5-.8 1.2-.8.8 0 1.4.3 1.8.8z",
    fill: paper,
  },
]);

/** OneDrive: its cloud in blues. */
const OneDriveMark: IconData = mark([
  {
    d: "M9.6 7.2a5.6 5.6 0 0 1 9.3 2.9 4.2 4.2 0 0 1-.4 8.4H6.3a4.3 4.3 0 0 1-.9-8.5 5.5 5.5 0 0 1 4.2-2.8z",
    fill: "#0364B8",
  },
  {
    d: "M12.4 11.2a4.6 4.6 0 0 1 6.5-1.1 4.2 4.2 0 0 1 3.1 4.1 4.3 4.3 0 0 1-3.5 4.3H8.3a3.5 3.5 0 0 1 .1-7 4.6 4.6 0 0 1 4 .3z",
    fill: "#28A8EA",
  },
]);

/** Gmail: its M in Google's four colours. */
const GmailMark: IconData = mark([
  {
    d: "M2 6.5v12A1.5 1.5 0 0 0 3.5 20H6V9.5z",
    fill: "#4285F4",
  },
  {
    d: "M18 9.5V20h2.5a1.5 1.5 0 0 0 1.5-1.5v-12z",
    fill: "#34A853",
  },
  {
    d: "M6 9.5 12 14l6-4.5v-4l-6 4.5-6-4.5z",
    fill: "#EA4335",
  },
  {
    d: "M18 5.5v4l4-3v-1a1.5 1.5 0 0 0-2.4-1.2z",
    fill: "#FBBC04",
  },
  {
    d: "M2 5.5v1l4 3v-4L4.4 4.3A1.5 1.5 0 0 0 2 5.5z",
    fill: "#C5221F",
  },
]);

/** Google Drive: its triangle in three colours. */
const DriveMark: IconData = mark([
  { d: "M8.5 3h7l7 12h-7z", fill: "#FFBA00" },
  { d: "M8.5 3 1.5 15 5 21l7-12z", fill: "#0F9D58" },
  { d: "M5 21h14l3.5-6h-14z", fill: "#4285F4" },
]);

/** A Google editor's page, its fold and what it draws on it in white. */
const googlePage = (fill: string, fold: string, drawn: Part): IconData =>
  mark([
    {
      d: "M6.5 2H15l5 5v13.5a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 5 20.5v-17A1.5 1.5 0 0 1 6.5 2z",
      fill,
    },
    { d: "M15 2v3.5A1.5 1.5 0 0 0 16.5 7H20z", fill: fold },
    drawn,
  ]);

/** Google Docs: a blue page of lines. */
const DocsMark: IconData = googlePage("#4285F4", "#A1C2FA", {
  d: "M8.5 11h7v1.3h-7zm0 2.8h7v1.3h-7zm0 2.8H13v1.3H8.5z",
  fill: paper,
});

/** Google Sheets: a green page and its grid. */
const SheetsMark: IconData = googlePage("#0F9D58", "#87CEAC", {
  d: "M8 10.5h8V18H8zm.9.9v2.4h2.7v-2.4zm3.5 0v2.4h2.7v-2.4zm-3.5 3.2v2.5h2.7v-2.5zm3.5 0v2.5h2.7v-2.5z",
  fill: paper,
  rule: "evenodd",
});

/** Google Slides: an amber page and its slide. */
const SlidesMark: IconData = googlePage("#F4B400", "#FADA80", {
  d: "M8 10.5h8V17H8zm1.2 1.2v4.1h5.6v-4.1z",
  fill: paper,
  rule: "evenodd",
});

/** A PDF: a red page, its fold, and the ribbon that names it. */
const PdfMark: IconData = mark([
  {
    d: "M7.5 2H16l5 5v13.5a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 6 20.5v-17A1.5 1.5 0 0 1 7.5 2z",
    fill: "#DC2626",
  },
  { d: "M16 2v3.5A1.5 1.5 0 0 0 17.5 7H21z", fill: "#FCA5A5" },
  {
    d: "M3 11.5h13a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-5.5a1 1 0 0 1 1-1z",
    fill: "#B91C1C",
  },
  {
    d: "M3.5 13h2.2a1.5 1.5 0 0 1 0 3H4.6v1.5H3.5zm1.1 1v1h1.1a.5.5 0 0 0 0-1zM8 13h1.8a2.25 2.25 0 0 1 0 4.5H8zm1.1 1v2.5h.7a1.25 1.25 0 0 0 0-2.5zm3.5-1h3.2v1h-2.1v.9h1.9v1h-1.9v1.6h-1.1z",
    fill: paper,
    rule: "evenodd",
  },
]);

/** Markdown: its M and arrow on a charcoal plate. */
const MarkdownMark: IconData = mark([
  {
    d: "M2.5 5h19A1.5 1.5 0 0 1 23 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-19A1.5 1.5 0 0 1 1 17.5v-11A1.5 1.5 0 0 1 2.5 5z",
    fill: "#24292F",
  },
  {
    d: "M4.5 15.5v-7h2l2 2.5 2-2.5h2v7h-2v-4l-2 2.5-2-2.5v4zm11-7h2V12h2l-3 3.5-3-3.5h2z",
    fill: paper,
  },
]);

/** Plain text: a slate page of lines. */
const TextMark: IconData = mark([
  {
    d: "M6.5 2H15l5 5v13.5a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 5 20.5v-17A1.5 1.5 0 0 1 6.5 2z",
    fill: "#475569",
  },
  { d: "M15 2v3.5A1.5 1.5 0 0 0 16.5 7H20z", fill: "#94A3B8" },
  {
    d: "M8.5 11h7v1.3h-7zm0 2.8h7v1.3h-7zm0 2.8H13v1.3H8.5z",
    fill: paper,
  },
]);

/** A picture (a PNG, a JPEG, a WebP, a GIF): a violet frame, a sun and hills. */
const ImageMark: IconData = mark([
  {
    d: "M4.5 3h15A2.5 2.5 0 0 1 22 5.5v13a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 18.5v-13A2.5 2.5 0 0 1 4.5 3z",
    fill: "#7C3AED",
  },
  { d: "M16 6.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4z", fill: "#FDE68A" },
  {
    d: "M3.5 18.5 8 12.5l4.5 4.5 3-3 4.5 4.5z",
    fill: paper,
  },
]);

/** The anatomy a sheet draws under its words: a page of prose, a table, a slide, a picture or a thread. */
export type SheetAnatomy = "prose" | "table" | "slide" | "picture" | "thread";

/** What wrote a source, when neither its title nor its system names a format. */
export type SourceOrigin =
  | "document"
  | "directory"
  | "interview"
  | "foundation"
  | "chat"
  | "run";

/** A source's format: the mark it wears and the anatomy of its sheet. */
export interface SourceFormat {
  /** Which it is, said on the mark (`data-format`). */
  id: string;
  /** Drawn in its company's own colours, or a Damsko icon on Damsko's pine. */
  mark: { brand: IconData } | { icon: IconData };
  anatomy: SheetAnatomy;
}

const formats = {
  word: { mark: { brand: WordMark }, anatomy: "prose" },
  powerpoint: {
    mark: { brand: PowerPointMark },
    anatomy: "slide",
  },
  excel: { mark: { brand: ExcelMark }, anatomy: "table" },
  pdf: { mark: { brand: PdfMark }, anatomy: "prose" },
  image: { mark: { brand: ImageMark }, anatomy: "picture" },
  markdown: {
    mark: { brand: MarkdownMark },
    anatomy: "prose",
  },
  text: { mark: { brand: TextMark }, anatomy: "prose" },
  docs: { mark: { brand: DocsMark }, anatomy: "prose" },
  sheets: {
    mark: { brand: SheetsMark },
    anatomy: "table",
  },
  slides: {
    mark: { brand: SlidesMark },
    anatomy: "slide",
  },
  outlook: { mark: { brand: OutlookMark }, anatomy: "thread" },
  gmail: { mark: { brand: GmailMark }, anatomy: "thread" },
  sharepoint: { mark: { brand: SharePointMark }, anatomy: "prose" },
  onedrive: { mark: { brand: OneDriveMark }, anatomy: "prose" },
  drive: { mark: { brand: DriveMark }, anatomy: "prose" },
  teams: { mark: { brand: BrandTeams }, anatomy: "thread" },
  slack: { mark: { brand: BrandSlack }, anatomy: "thread" },
  notion: { mark: { brand: NotionLogo }, anatomy: "prose" },
  linear: { mark: { brand: LinearLogo }, anatomy: "prose" },
  microsoft: { mark: { brand: BrandMicrosoft }, anatomy: "prose" },
  google: { mark: { brand: BrandGoogle }, anatomy: "prose" },
  document: { mark: { icon: FileIcon }, anatomy: "prose" },
  directory: { mark: { icon: UsersIcon }, anatomy: "table" },
  interview: { mark: { icon: MessageSquareIcon }, anatomy: "thread" },
  foundation: { mark: { icon: BuildingIcon }, anatomy: "prose" },
  chat: { mark: { icon: MessageSquareIcon }, anatomy: "thread" },
  run: { mark: { icon: WorkflowIcon }, anatomy: "prose" },
} as const satisfies Record<string, Omit<SourceFormat, "id">>;

/** Each file extension the shelf knows, lower case, and its format. */
const extensions: Readonly<Record<string, keyof typeof formats>> = {
  doc: "word",
  docx: "word",
  rtf: "word",
  odt: "word",
  ppt: "powerpoint",
  pptx: "powerpoint",
  key: "powerpoint",
  odp: "powerpoint",
  xls: "excel",
  xlsx: "excel",
  csv: "excel",
  tsv: "excel",
  ods: "excel",
  pdf: "pdf",
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  md: "markdown",
  markdown: "markdown",
  txt: "text",
};

/**
 * The connected systems by a word their name holds, lower case, most
 * particular first: "Google Drive" is Drive, not Google.
 */
const systems: readonly (readonly [string, keyof typeof formats])[] = [
  ["outlook", "outlook"],
  ["sharepoint", "sharepoint"],
  ["onedrive", "onedrive"],
  ["teams", "teams"],
  ["slack", "slack"],
  ["gmail", "gmail"],
  ["google docs", "docs"],
  ["google sheets", "sheets"],
  ["google slides", "slides"],
  ["drive", "drive"],
  ["notion", "notion"],
  ["linear", "linear"],
  ["microsoft", "microsoft"],
  ["google", "google"],
];

/** The extension a title ends in, lower case, if it ends in one. */
const extensionOf = (title: string): string | undefined =>
  /\.(?<extension>[a-z0-9]{1,8})$/iu
    .exec(title.trim())
    ?.groups?.extension?.toLowerCase();

/**
 * A source's format: by the extension its title ends in, else by the
 * connected system it came from (its name), else by what wrote it.
 */
export const sourceFormat = ({
  title,
  system,
  origin,
}: {
  title: string;
  /** The name of the connected system it came from, if any. */
  system?: string | undefined;
  origin: SourceOrigin;
}): SourceFormat => {
  const extension = extensionOf(title);
  const byExtension =
    extension !== undefined && Object.hasOwn(extensions, extension)
      ? extensions[extension]
      : undefined;
  if (byExtension !== undefined) {
    return { id: byExtension, ...formats[byExtension] };
  }
  const named = system?.toLowerCase();
  const bySystem =
    named === undefined
      ? undefined
      : systems.find(([word]) => named.includes(word))?.[1];
  const id = bySystem ?? origin;
  return { id, ...formats[id] };
};

/** The mark's side on the miniature sheet. */
const side = "26px";

const styles = stylex.create({
  // A Damsko icon on a pine tile, the mark of what Grasp itself wrote.
  tile: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: side,
    height: side,
    borderRadius: "6px",
    backgroundColor: colors.pine,
    color: colors.primaryForegroundOnColor,
    [iconVars.size]: "15px",
  },
  brand: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: side,
    height: side,
    [iconVars.size]: side,
  },
});

/** A source's mark, at the miniature sheet's size. */
export const SourceMark = ({ format }: { format: SourceFormat }) =>
  "brand" in format.mark ? (
    <span data-format={format.id} {...stylex.props(styles.brand)}>
      <Icon icon={format.mark.brand} />
    </span>
  ) : (
    <span data-format={format.id} {...stylex.props(styles.tile)}>
      <Icon icon={format.mark.icon} />
    </span>
  );
