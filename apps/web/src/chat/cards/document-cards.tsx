import type { ChatWriting } from "@grasp-os/shared/chat";
import type { ChatDocumentWritten } from "@grasp-os/shared/chat-task";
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
import type { ComponentProps } from "react";

import { DocumentMark } from "../documents/document-mark.tsx";
import { useDocuments } from "../documents/documents.ts";
import { SaveButton } from "../documents/save-buttons.tsx";
import { formatsOf } from "../documents/work-files.ts";
import type { WorkFormat } from "../documents/work-files.ts";
import { citable, titleKey } from "../documents/written.ts";
import type { FoundPages } from "../thread/web-citations.ts";
import { useGliding } from "./animated-size.ts";
import { DocumentComing } from "./document-coming.tsx";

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
  // The room of what saves it, so nothing in the row moves once that is there.
  unsaved: { flexShrink: 0, width: size.controlDefault, aspectRatio: 1 },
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
  return (
    <section aria-label={t`Document: ${title}`} {...stylex.props(styles.row)}>
      <DocumentMark document={document} />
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

/** What `document` is to be, as far as is known: its mark, and what it is called. */
const useComingKind = ({
  callId,
  kind,
  title = "",
  format,
  markdown,
}: ChatWriting): {
  mark: ComponentProps<typeof DocumentMark>["document"];
  about: string | undefined;
  /** What a change's document is called, where that is known. */
  named?: string;
} => {
  const { t } = useLingui();
  const documents = useDocuments();
  if (kind === "change") {
    const changed = documents?.referred(title);
    return changed === undefined
      ? { mark: undefined, about: undefined }
      : {
          mark: changed,
          about: kinds[formatsOf(changed)[0]],
          named: changed.title,
        };
  }
  if (kind === "plan") {
    return {
      mark: kind,
      about: t({
        message: "Plan",
        context: "what Grasp will build, before it builds it",
      }),
    };
  }
  if (kind === "soul") {
    return { mark: kind, about: t`Soul` };
  }
  if (kind === "sheet") {
    return { mark: kind, about: kinds[format ?? "excel"] };
  }
  return format === undefined || format === "excel" || format === "csv"
    ? { mark: undefined, about: undefined }
    : { mark: { callId, title, format, markdown }, about: kinds[format] };
};

/** One being written, on the line it will have once its title came: nothing to open or save yet. */
const ComingRow = ({ document }: { document: ChatWriting }) => {
  const { t } = useLingui();
  const { mark, about, named } = useComingKind(document);
  const { kind } = document;
  const title = named ?? document.title;
  if (title === undefined) {
    return null;
  }
  let label = t`Document: ${title}`;
  if (kind === "plan") {
    label = t`Plan: ${title}`;
  } else if (kind === "soul") {
    label = t`Soul: ${title}`;
  }
  return (
    <section aria-label={label} {...stylex.props(styles.row)}>
      <DocumentMark document={mark} />
      <span {...stylex.props(styles.title)}>{title}</span>
      {about === undefined ? null : (
        <span {...stylex.props(styles.about)}>{about}</span>
      )}
      <div {...stylex.props(styles.unsaved)} />
    </section>
  );
};

/** Whether both change the same document. */
const sameChanged = (one: ChatWriting, two: ChatWriting): boolean =>
  one.kind === "change" &&
  two.kind === "change" &&
  titleKey(one.title ?? "") === titleKey(two.title ?? "");

/** None: an answer that is done writes nothing more. */
const noneComing: readonly ChatWriting[] = [];

/**
 * The documents of one answer, as a card, what it is writing (`coming`, a
 * plan or a Soul too) last, the newest with its words under it. `found`: the pages its web
 * searches found, which they may cite.
 */
export const DocumentCards = ({
  documents,
  coming = noneComing,
  found,
}: {
  documents: readonly ChatDocumentWritten[];
  coming?: readonly ChatWriting[];
  found: FoundPages;
}) => {
  // A document may be changed more than once at a time: it has one line.
  const lines = coming.filter(
    (each, at) =>
      !coming.slice(at + 1).some((later) => sameChanged(each, later))
  );
  // The newest line's words: of a change that has none yet, those of the one before it.
  const newest = lines.at(-1);
  const last = coming.findLast(
    (each) =>
      each.markdown !== "" &&
      (each === newest || (newest !== undefined && sameChanged(each, newest)))
  );
  // One written again is its new words until that is done, in the same place.
  const again = new Set(
    coming.flatMap(({ kind, title }) =>
      title === undefined || kind === "plan" || kind === "soul"
        ? []
        : [titleKey(title)]
    )
  );
  const there = documents.filter(({ title }) => !again.has(titleKey(title)));
  const list = useGliding<HTMLDivElement>(
    `${there.length} ${lines.length} ${last === undefined}`,
    "height"
  );
  return there.length + lines.length === 0 ? null : (
    <div data-slot="chat-card" ref={list} {...stylex.props(styles.list)}>
      {there.map((document) => (
        <DocumentRow document={document} found={found} key={document.title} />
      ))}
      {lines.map((document) => (
        <ComingRow document={document} key={`coming ${document.callId}`} />
      ))}
      {last === undefined ? null : (
        <DocumentComing document={last} found={found} key={last.callId} />
      )}
    </div>
  );
};
