import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
} from "@grasp-os/ui/components/code-block";
import { Markdown } from "@grasp-os/ui/components/markdown";
import { Spinner } from "@grasp-os/ui/components/spinner";
import {
  colors,
  font,
  radius,
  shadow,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { slidesOf } from "./format.ts";

// What the Artifact workspace's canvas draws (artifact-workspace.tsx), by
// the kind of text it is, for every page that opens one: a page of prose
// in an editorial column, a deck's slides, or the text as it is with its
// lines numbered; and how a canvas waits or says why it has nothing to
// draw, in the same calm rhythm. The workspace zooms and finds in
// whatever is drawn here; a table is the spreadsheet viewer's
// (viewers/spreadsheet-viewer.tsx).

const styles = stylex.create({
  // A page: an editorial column centred on the document's paper, which
  // runs from edge to edge (the workspace's `document` surface), with
  // generous room above and below.
  page: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "46rem",
    marginInline: "auto",
    paddingBlockStart: {
      default: space["16"],
      "@container artifact-workspace (width < 48rem)": space["8"],
    },
    paddingBlockEnd: {
      default: space["24"],
      "@container artifact-workspace (width < 48rem)": space["12"],
    },
    paddingInline: {
      default: space["6"],
      "@container artifact-workspace (width < 48rem)": space["4"],
    },
  },
  // Full width: the column runs the canvas's whole width, its room kept.
  wide: { maxWidth: "none" },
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
  // Text as it is: on a document's paper, with the room a page has.
  code: {
    width: "100%",
    maxWidth: `min(64rem, calc(100% - 2 * ${space["6"]}))`,
    marginInline: "auto",
    marginBlock: space["6"],
  },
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

/** An editorial column at a reading measure: what a page of prose, or a page's own editor, stands in. */
export const ArtifactPage = ({
  children,
  fullWidth = false,
}: {
  children: ReactNode;
  /** The column runs the canvas's whole width (the ribbon's Full width). @default false */
  fullWidth?: boolean;
}) => (
  <article {...stylex.props(styles.page, fullWidth && styles.wide)}>
    {children}
  </article>
);

/**
 * A page of prose: the Markdown in an editorial column, its headings in order
 * for the outline; with what a page says of it above (`lead`) and below
 * (`foot`), which hold no headings, so the outline's stay the Markdown's.
 */
export const MarkdownDocument = ({
  text,
  lead,
  foot,
}: {
  text: string;
  lead?: ReactNode;
  foot?: ReactNode;
}) => (
  <ArtifactPage>
    {lead}
    <Markdown codeMaxLines={false} headingLevel={2}>
      {text}
    </Markdown>
    {foot}
  </ArtifactPage>
);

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
