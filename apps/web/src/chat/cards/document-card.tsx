import { isChatSheet } from "@grasp-os/shared/chat-task";
import type {
  ChatDocumentWritten,
  ChatSheet,
} from "@grasp-os/shared/chat-task";
import { calculateSheet } from "@grasp-os/shared/sheets";
import { slidesOf } from "@grasp-os/shared/slides";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { useDocuments } from "../documents/reader.tsx";
import { SaveButton } from "../documents/save-buttons.tsx";
import { cellText } from "../documents/sheet-text.ts";
import { formatsOf } from "../documents/work-files.ts";
import type { WorkFormat } from "../documents/work-files.ts";
import { WorkThumb } from "../documents/work-thumb.tsx";
import { citable } from "../documents/written.ts";
import type { FoundPages } from "../thread/web-citations.ts";

// What the agent wrote for the person to keep, as one slim row in its
// answer: the top of it drawn small, its title, and what it is. A press on
// it opens it over the whole window (documents/reader.tsx), and the mark at
// its end saves it as the file it was asked for as.

const styles = stylex.create({
  row: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    width: "100%",
    maxWidth: size.confirmationWidth,
    minWidth: 0,
    padding: space["2"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    backgroundColor: {
      default: colors.card,
      ":has(> button:hover)": colors.muted,
    },
    color: colors.foreground,
    fontFamily: font.sans,
  },
  // One width for all, so their titles stand in one line.
  picture: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: "4rem",
    minHeight: "3.5rem",
  },
  words: { display: "grid", flexGrow: 1, minWidth: 0 },
  line: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  title: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightSemibold,
  },
  about: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  // Over the whole row, under what saves it.
  open: {
    position: "absolute",
    inset: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: "inherit",
    backgroundColor: "transparent",
    cursor: "pointer",
  },
  save: { position: "relative", flexShrink: 0 },
});

/** Between two things a card names on one line. */
const between = " · ";

/** What each file is called by whoever opens it. */
const kinds: Readonly<Record<WorkFormat, string>> = {
  word: "Word",
  pdf: "PDF",
  markdown: "Markdown",
  powerpoint: "PowerPoint",
  excel: "Excel",
  csv: "CSV",
};

/** What a spreadsheet comes to, where its first tab ends in a total. */
const totalOf = (
  { tabs: [first] }: ChatSheet,
  values: ReturnType<typeof calculateSheet>["values"],
  locale: string
): string => {
  const last = first?.total === true ? values[0]?.at(-1) : undefined;
  const texts =
    first === undefined || last === undefined
      ? []
      : first.columns
          .map((column, at) => cellText(last[at] ?? null, column, locale))
          .filter((text) => text !== "");
  return [...new Set([texts.at(0), texts.at(-1)])].join(" ");
};

/** The document, as a card. `found`: the pages its answer's web searches found, which it may cite. */
export const DocumentCard = ({
  document,
  found,
}: {
  document: ChatDocumentWritten;
  found: FoundPages;
}) => {
  const { t, i18n } = useLingui();
  const documents = useDocuments();
  const version = documents?.versionOf(document) ?? {
    document,
    found: citable(document, found),
  };
  const { title, changed = "", version: number = 1 } = document;
  const [format] = formatsOf(document);
  const values = isChatSheet(document)
    ? calculateSheet(document.tabs).values
    : [];
  let holds = "";
  if (isChatSheet(document)) {
    holds = totalOf(document, values, i18n.locale);
  } else if (format === "powerpoint") {
    const slides = slidesOf(document.markdown).length;
    holds = t`${plural(slides, { one: "# slide", other: "# slides" })}`;
  }
  const about = [
    kinds[format],
    ...(number > 1 ? [t`Version ${number}`, changed] : [holds]),
  ]
    .filter((each) => each !== "")
    .join(between);
  return (
    <section
      aria-label={t`Document: ${title}`}
      data-slot="chat-card"
      {...stylex.props(styles.row)}
    >
      <div {...stylex.props(styles.picture)}>
        <WorkThumb values={values} version={version} />
      </div>
      <div {...stylex.props(styles.words)}>
        <span {...stylex.props(styles.line, styles.title)}>{title}</span>
        <span {...stylex.props(styles.line, styles.about)}>{about}</span>
      </div>
      <button
        aria-label={t`Open the document: ${title}`}
        onClick={() => {
          documents?.open(document);
        }}
        type="button"
        {...stylex.props(styles.open, focusRing)}
      />
      <div {...stylex.props(styles.save)}>
        <SaveButton version={version} />
      </div>
    </section>
  );
};
