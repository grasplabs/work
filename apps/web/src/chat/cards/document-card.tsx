import { isChatSheet } from "@grasp-os/shared/chat-task";
import type {
  ChatDocumentWritten,
  ChatSheet,
} from "@grasp-os/shared/chat-task";
import { calculateSheet } from "@grasp-os/shared/sheets";
import { slidesOf } from "@grasp-os/shared/slides";
import { FileIcon, MonitorIcon, TableIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";

import { useDocuments } from "../documents/reader.tsx";
import { SaveButtons } from "../documents/save-buttons.tsx";
import { cellText } from "../documents/sheet-text.ts";
import { isSlides, openingOf } from "../documents/work-files.ts";
import { citable } from "../documents/written.ts";
import type { Version } from "../documents/written.ts";
import { citedAnswer, linesOf } from "../thread/web-citations.ts";
import type { FoundPages } from "../thread/web-citations.ts";
import { OpeningPreview, planButton } from "./app-plan-card.tsx";
import { CardFoot, ChatCard } from "./chat-card.tsx";

// What the agent wrote for the person to keep, as a card in its answer:
// what it is, its title and its start, or, of a later version, what changed
// in it. It opens beside the chat (documents/reader.tsx), and is saved as a
// file from here too.

/** Between two things a card names on one line. */
const between = " · ";

/** What a spreadsheet comes to, where its first tab ends in a total; else what its columns are. */
const sheetStart = ({ tabs }: ChatSheet, locale: string): string => {
  const [first] = tabs;
  if (first === undefined) {
    return "";
  }
  const { columns, total = false } = first;
  const last = total ? calculateSheet(tabs).values[0]?.at(-1) : undefined;
  return (
    last === undefined
      ? columns.map(({ name }) => name)
      : columns
          .map((column, at) => cellText(last[at] ?? null, column, locale))
          .filter((text) => text !== "")
  ).join(between);
};

/** The start of what `version` holds, as plain words. */
const startOf = ({ document, found }: Version, locale: string): string => {
  if (isChatSheet(document)) {
    return sheetStart(document, locale);
  }
  const { title, markdown } = document;
  return isSlides(document)
    ? slidesOf(markdown)
        .flatMap((slide) => (slide.title === "" ? [] : [slide.title]))
        .join(between)
    : linesOf(citedAnswer(openingOf(title, markdown).body, found, false).words);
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
  const { title, changed, version: number = 1 } = document;
  let icon = FileIcon;
  let label = t({
    message: "Document",
    context: "what Grasp wrote for the person to keep",
  });
  if (isChatSheet(document)) {
    icon = TableIcon;
    label = t`Spreadsheet`;
  } else if (isSlides(document)) {
    icon = MonitorIcon;
    label = t`Slides`;
  }
  return (
    <ChatCard label={t`Document: ${title}`} region>
      <button
        aria-label={t`Open the document: ${title}`}
        onClick={() => {
          documents?.open(document);
        }}
        type="button"
        {...planButton}
      >
        <OpeningPreview
          compact
          icon={icon}
          label={number > 1 ? t`${label}, version ${number}` : label}
          preview={
            number > 1 && changed !== undefined
              ? changed
              : startOf(version, i18n.locale)
          }
          title={title}
        />
      </button>
      <CardFoot>
        <SaveButtons version={version} />
      </CardFoot>
    </ChatCard>
  );
};
