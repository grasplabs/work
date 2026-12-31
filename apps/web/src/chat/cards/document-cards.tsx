import { isChatSheet } from "@grasp-os/shared/chat-task";
import type { ChatDocumentWritten } from "@grasp-os/shared/chat-task";
import { FileIcon, Icon, MonitorIcon, TableIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRingInset } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { useDocuments } from "../documents/reader.tsx";
import { SaveButton } from "../documents/save-buttons.tsx";
import { formatsOf, isSlides } from "../documents/work-files.ts";
import type { WorkFormat } from "../documents/work-files.ts";
import { citable } from "../documents/written.ts";
import type { FoundPages } from "../thread/web-citations.ts";

// What the agent wrote for the person to keep, as one slim list under its
// answer: a line each, with its title and the kind of file it is. A press on one
// opens it over the whole window (documents/reader.tsx), and the mark at
// its end saves it as the file it was asked for as.

const styles = stylex.create({
  list: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: size.confirmationWidth,
    minWidth: 0,
    overflow: "hidden",
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    backgroundColor: colors.card,
    color: colors.foreground,
    fontFamily: font.sans,
  },
  row: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["2"],
    paddingInlineStart: space["3"],
    paddingInlineEnd: space["2"],
    borderBlockStartWidth: { default: size.hairline, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    backgroundColor: {
      default: "transparent",
      ":has(> button:hover)": colors.muted,
    },
  },
  mark: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: space["8"],
    height: space["8"],
    borderRadius: space["2"],
  },
  text: { backgroundColor: colors.infoSubtle, color: colors.info },
  sheet: { backgroundColor: colors.successSubtle, color: colors.success },
  slides: { backgroundColor: colors.warningSubtle, color: colors.warning },
  title: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightSemibold,
  },
  about: {
    flexShrink: 0,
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
    borderRadius: radius.xl,
    backgroundColor: "transparent",
    cursor: "pointer",
  },
  save: { position: "relative", flexShrink: 0 },
});

/** What each file is called by whoever opens it. */
const kinds: Readonly<Record<WorkFormat, string>> = {
  word: "Word",
  pdf: "PDF",
  markdown: "Markdown",
  powerpoint: "PowerPoint",
  excel: "Excel",
  csv: "CSV",
};

/** The mark of `document`, by what it is to read, whatever file it is saved as. */
const markOf = (
  document: ChatDocumentWritten
): { icon: IconData; look: stylex.StyleXStyles } => {
  if (isChatSheet(document)) {
    return { icon: TableIcon, look: styles.sheet };
  }
  return isSlides(document)
    ? { icon: MonitorIcon, look: styles.slides }
    : { icon: FileIcon, look: styles.text };
};

/** One document, on its line. */
const DocumentRow = ({
  document,
  found,
}: {
  document: ChatDocumentWritten;
  found: FoundPages;
}) => {
  const { t } = useLingui();
  const documents = useDocuments();
  const version = documents?.versionOf(document) ?? {
    document,
    found: citable(document, found),
  };
  const { title } = document;
  const { icon, look } = markOf(document);
  return (
    <section aria-label={t`Document: ${title}`} {...stylex.props(styles.row)}>
      <span aria-hidden="true" {...stylex.props(styles.mark, look)}>
        <Icon icon={icon} />
      </span>
      <span {...stylex.props(styles.title)}>{title}</span>
      <span {...stylex.props(styles.about)}>
        {kinds[formatsOf(document)[0]]}
      </span>
      <button
        aria-label={t`Open the document: ${title}`}
        onClick={() => {
          documents?.open(document);
        }}
        type="button"
        {...stylex.props(styles.open, focusRingInset)}
      />
      <div {...stylex.props(styles.save)}>
        <SaveButton version={version} />
      </div>
    </section>
  );
};

/** The documents of one answer, as a card. `found`: the pages its web searches found, which they may cite. */
export const DocumentCards = ({
  documents,
  found,
}: {
  documents: readonly ChatDocumentWritten[];
  found: FoundPages;
}) =>
  documents.length === 0 ? null : (
    <div data-slot="chat-card" {...stylex.props(styles.list)}>
      {documents.map((document) => (
        <DocumentRow document={document} found={found} key={document.title} />
      ))}
    </div>
  );
