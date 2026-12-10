import { Badge } from "@grasp-os/ui/components/badge";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@grasp-os/ui/components/code-block";
import { Markdown } from "@grasp-os/ui/components/markdown";
import { Spinner } from "@grasp-os/ui/components/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import {
  colors,
  font,
  radius,
  shadow,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { parseTable } from "./csv.ts";
import { slidesOf } from "./format.ts";

// What the Artifact workspace's canvas draws (artifact-workspace.tsx), by
// the kind of text it is, for every page that opens one: a page of prose
// in an inset sheet, a table with its head in view, a deck's slides, or
// the text as it is with its lines numbered; and how a canvas waits or
// says why it has nothing to draw, in the same calm rhythm. The workspace
// zooms and finds in whatever is drawn here.

const styles = stylex.create({
  // A page: the card's ground on the canvas's, at a reading measure.
  page: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "48rem",
    marginInline: "auto",
    paddingBlock: {
      default: space["10"],
      "@container artifact-workspace (width < 48rem)": space["6"],
    },
    paddingInline: {
      default: space["12"],
      "@container artifact-workspace (width < 48rem)": space["4"],
    },
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
  },
  table: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  tableHead: { display: "flex", alignItems: "center", gap: space["2"] },
  figures: { fontVariantNumeric: "tabular-nums" },
  slides: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["6"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  slide: {
    position: "relative",
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "56rem",
    aspectRatio: "16 / 9",
    overflow: "hidden",
    padding: space["10"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
  },
  slideNumber: {
    position: "absolute",
    insetBlockEnd: space["3"],
    insetInlineEnd: space["4"],
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  code: { width: "100%", maxWidth: "64rem", marginInline: "auto" },
  // Waiting, or why there is nothing: in the canvas's middle.
  centre: {
    display: "grid",
    placeItems: "center",
    alignContent: "center",
    gap: space["3"],
    flexGrow: 1,
    minHeight: "12rem",
    paddingInline: space["4"],
    textAlign: "center",
  },
});

/** A page of prose: the Markdown in an inset sheet, its headings in order for the outline. */
export const MarkdownDocument = ({ text }: { text: string }) => (
  <article {...stylex.props(styles.page)}>
    <Markdown codeMaxLines={false} headingLevel={2}>
      {text}
    </Markdown>
  </article>
);

/**
 * A table: its head kept in view over rows that scroll, with how many
 * rows and columns it has. A text that doesn't read cleanly as a table
 * (csv.ts) is drawn as a page.
 */
export const DataTableDocument = ({
  text,
  label,
}: {
  text: string;
  /** The table's name ("Budget.xlsx"). */
  label: string;
}) => {
  const { t } = useLingui();
  const table = parseTable(text);
  if (table === undefined) {
    return <MarkdownDocument text={text} />;
  }
  const rows = table.rows.length;
  const columns = table.head.length;
  return (
    <div {...stylex.props(styles.table)}>
      <div {...stylex.props(styles.tableHead)}>
        <Badge variant="secondary">
          {t`${plural(rows, { one: "# row", other: "# rows" })} · ${plural(columns, { one: "# column", other: "# columns" })}`}
        </Badge>
      </div>
      <Table aria-label={label} density="compact" height="calc(100dvh - 12rem)">
        <TableHeader>
          <TableRow>
            {table.head.map((name, column) => (
              // Columns are their places: two may share a name.
              <TableHead key={column}>{name}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {table.rows.map((row, at) => (
            <TableRow key={at}>
              {row.map((cell, column) => (
                <TableCell key={column}>
                  <span {...stylex.props(styles.figures)}>{cell}</span>
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
};

/** A deck: its slides as 16:9 cards, split at its rules or top headings, each numbered. */
export const SlidesDocument = ({ text }: { text: string }) => {
  const { t } = useLingui();
  const slides = slidesOf(text);
  const total = slides.length;
  return (
    <ol aria-label={t`Slides`} {...stylex.props(styles.slides)}>
      {slides.map((slide, at) => {
        const number = at + 1;
        return (
          <li key={at} {...stylex.props(styles.slide)}>
            <Markdown codeMaxLines={false} headingLevel={2} size="sm">
              {slide}
            </Markdown>
            <span
              aria-label={t`Slide ${number} of ${total}`}
              {...stylex.props(styles.slideNumber)}
            >
              {t`${number} / ${total}`}
            </span>
          </li>
        );
      })}
    </ol>
  );
};

/** The text as it is: its lines numbered, in monospace, with Copy. */
export const SourceCodeDocument = ({
  text,
  label,
  language = "text",
}: {
  text: string;
  /** Its name ("Code of Handbook"). */
  label: string;
  /** Its language, when it has one (`markdown`, `csv`). */
  language?: string;
}) => (
  <CodeBlock aria-label={label} language={language} style={styles.code}>
    <CodeBlockActions>
      <CodeBlockCopyButton value={text} />
    </CodeBlockActions>
    <CodeBlockContent lineNumbers maxLines={false} wrap>
      {text}
    </CodeBlockContent>
  </CodeBlock>
);

/** The canvas while what it draws is read. */
export const ArtifactLoading = ({ label }: { label: string }) => (
  <div {...stylex.props(styles.centre)}>
    <Spinner aria-label={label} size="lg" />
  </div>
);

/** The canvas with nothing to draw: why, and what to do next (Text or ErrorText). */
export const ArtifactError = ({ children }: { children: ReactNode }) => (
  <output {...stylex.props(styles.centre)}>{children}</output>
);
