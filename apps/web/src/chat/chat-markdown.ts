import type {
  ChatMessage,
  ChatPartial,
  ChatProvenance,
} from "@grasp-os/shared/chat";
import { isChatSheet } from "@grasp-os/shared/chat-task";
import type { SheetValue } from "@grasp-os/shared/sheet-formulas";
import { calculateSheet } from "@grasp-os/shared/sheets";
import type { SheetTab } from "@grasp-os/shared/sheets";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { withoutTitleLine } from "../export/export-file.tsx";
import { escapeMarkdown } from "../markdown-text.ts";
import { bubbleText } from "./chat-files.tsx";
import { cellText } from "./documents/sheet-text.ts";
import { documentsIn, isSameVersion, versionsIn } from "./documents/written.ts";
import type { Version } from "./documents/written.ts";
import { answerFailureMessage } from "./thread/failure.ts";
import type { SourceName } from "./thread/sources.tsx";
import { webPagesOf, withAddresses } from "./thread/web-citations.ts";
import type { FoundPages } from "./thread/web-citations.ts";

// A chat as Markdown, for its export (export/export-file.tsx): its title,
// each question and answer in turn with how each answer ended, and the
// sources its answers draw on. What
// the agent's code returned stays out, as it does in the thread unless
// opened: the answers say what came of it.

/**
 * A question as its asker typed it: plain text, its line breaks kept, as
 * the thread shows it, never read as Markdown.
 */
export const plainText = (text: string): string =>
  escapeMarkdown(text).replaceAll("\n", " \\\n");

/** How an answer ended, as the thread says it, if it says anything. */
const endNote = (
  reply: Extract<ChatMessage, { role: "assistant" }>,
  i18n: I18n
): string | undefined => {
  switch (reply.end) {
    case "cancelled": {
      return i18n._(msg`Stopped.`);
    }
    case "cut_off": {
      return i18n._(msg`The answer reached its length limit.`);
    }
    case "failed": {
      return answerFailureMessage(reply.failure, i18n);
    }
    case "done": {
      return undefined;
    }
    default: {
      return undefined;
    }
  }
};

/** One row of a Markdown table, its cells as plain text. */
const line = (cells: readonly string[]): string =>
  `| ${cells.map((cell) => escapeMarkdown(cell).replaceAll(/\s+/gu, " ")).join(" | ")} |`;

/** A tab of a spreadsheet as a Markdown table, with what its formulas come to. */
const tableOf = (
  { name, columns }: SheetTab,
  rows: readonly (readonly SheetValue[])[],
  locale: string
): string =>
  [
    `### ${plainText(name)}`,
    [
      line(columns.map((column) => column.name)),
      `| ${columns.map(() => "---").join(" | ")} |`,
      ...rows.map((row) =>
        line(
          columns.map((column, at) => cellText(row[at] ?? null, column, locale))
        )
      ),
    ].join("\n"),
  ].join("\n\n");

/** One document an answer wrote, titled under the chat's own heading. */
const documentOf = ({ document, found }: Version, locale: string): string => {
  const { title } = document;
  if (isChatSheet(document)) {
    const { values } = calculateSheet(document.tabs);
    return [
      `## ${plainText(title)}`,
      ...document.tabs.map((tab, at) => tableOf(tab, values[at] ?? [], locale)),
    ].join("\n\n");
  }
  const body = withAddresses(
    withoutTitleLine(document.markdown.trim(), title),
    found.ids,
    { inlineReferences: true }
  ).trim();
  return [`## ${plainText(title)}`, body].filter(Boolean).join("\n\n");
};

/** One question or answer: who, on a line of its own, then what. */
const turnOf = (
  message: ChatMessage,
  i18n: I18n,
  ids: FoundPages["ids"],
  documents: readonly Version[]
): string | undefined => {
  // A question a stop withdrew was never asked: no turn of the chat's.
  if (message.role === "result" || message.role === "unanswered") {
    return undefined;
  }
  if (message.role === "user") {
    const label = i18n._(
      msg({ message: "**You:**", comment: "Who asked, in an exported chat." })
    );
    const words =
      bubbleText(message.text, message.files).trim() || message.text.trim();
    return `${label}\n\n${plainText(words)}`;
  }
  const body = withAddresses(message.text.trim(), ids, {
    inlineReferences: true,
  }).trim();
  const docs = documents.map((document) => documentOf(document, i18n.locale));
  const parts = [body, endNote(message, i18n), ...docs].filter(
    (part): part is string => part !== undefined && part !== ""
  );
  if (parts.length === 0) {
    return undefined;
  }
  const label = i18n._(
    msg({
      message: "**Grasp:**",
      comment: "Who answered, in an exported chat.",
    })
  );
  return [label, ...parts].join("\n\n");
};

/** Short citation IDs and documents resolved per answer turn, matching the thread's scoping. */
const extrasByMessage = (
  messages: readonly ChatMessage[]
): {
  ids: ReadonlyMap<number, FoundPages["ids"]>;
  documents: ReadonlyMap<number, readonly Version[]>;
} => {
  const empty: FoundPages["ids"] = new Map();
  const resolvedIds = new Map<number, FoundPages["ids"]>();
  const resolvedDocs = new Map<number, readonly Version[]>();
  const versions = versionsIn(messages).flat();
  let replies: Extract<ChatMessage, { role: "assistant" }>[] = [];
  let results: Extract<ChatMessage, { role: "result" }>[] = [];
  const flush = () => {
    if (replies.length === 0) {
      return;
    }
    const { ids } =
      results.length === 0 ? { ids: empty } : webPagesOf(replies, results);
    for (const reply of replies) {
      resolvedIds.set(reply.id, ids);
    }
    const docs = documentsIn(replies, results).flatMap(
      (document) =>
        versions.find((each) => isSameVersion(each.document, document)) ?? []
    );
    if (docs.length > 0) {
      const host =
        replies.findLast(
          (reply) => reply.text.trim() !== "" || reply.end !== "done"
        ) ?? replies.at(-1);
      if (host !== undefined) {
        resolvedDocs.set(host.id, docs);
      }
    }
    replies = [];
    results = [];
  };
  for (const message of messages) {
    if (message.role === "user" || message.role === "unanswered") {
      flush();
    } else if (message.role === "assistant") {
      replies.push(message);
    } else {
      results.push(message);
    }
  }
  flush();
  return { ids: resolvedIds, documents: resolvedDocs };
};

/**
 * The chat titled `title` as Markdown. `names` names its sources as the
 * page does; one it doesn't know keeps its ID.
 */
export const chatMarkdown = ({
  title,
  messages,
  partial = null,
  provenance,
  names,
  i18n,
}: {
  title: string;
  messages: readonly ChatMessage[];
  /** The answer being written now, as far as it has come, as the thread shows it. */
  partial?: ChatPartial | null;
  provenance: ChatProvenance;
  names: ReadonlyMap<string, SourceName>;
  i18n: I18n;
}): string => {
  const writing =
    partial === null || partial.text.trim() === ""
      ? []
      : [
          {
            id: Number.MAX_SAFE_INTEGER,
            role: "assistant" as const,
            text: partial.text,
            code: [],
            tools: [],
            end: "done" as const,
            at: "",
          },
        ];
  const all = [...messages, ...writing];
  const { ids, documents } = extrasByMessage(all);
  const emptyIds: FoundPages["ids"] = new Map();
  const turns = all.flatMap((message) => {
    const turn = turnOf(
      message,
      i18n,
      ids.get(message.id) ?? emptyIds,
      documents.get(message.id) ?? []
    );
    return turn === undefined ? [] : [turn];
  });
  const sources = provenance.sources.map(
    (id) => `- ${plainText(names.get(id)?.name ?? i18n._(msg`Unknown source`))}`
  );
  return [
    `# ${plainText(title)}`,
    ...turns,
    // What the answers draw on.
    ...(sources.length === 0
      ? []
      : [`## ${i18n._(msg`Sources`)}`, sources.join("\n")]),
  ].join("\n\n");
};
