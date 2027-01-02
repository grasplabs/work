import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ChatDocumentWritten } from "@grasp-os/shared/chat-task";

import { webPagesOf } from "../thread/web-citations.ts";
import type { FoundPages } from "../thread/web-citations.ts";

// What an agent wrote in a chat for the person to keep: each writing and
// each change of it is a version, and all that stands in the chat's own
// messages.

type Reply = Extract<ChatMessage, { role: "assistant" }>;
type Result = Extract<ChatMessage, { role: "result" }>;

/** The parts of a reply this reads. */
type Writing = Pick<Reply, "id" | "documents" | "tools" | "code">;
/** The parts of a result this reads. */
type Ended = Pick<Result, "id" | "callId" | "failed" | "wrote">;

/** Titles are told apart as core does: whatever their capitals. */
export const titleKey = (title: string): string => title.trim().toLowerCase();

/** Whether one of `calls` alone has the ID `callId`. */
const once = (callId: string, calls: readonly { callId: string }[]): boolean =>
  calls.filter((call) => call.callId === callId).length === 1;

/**
 * All an answer wrote, by its `replies` and the `results` of their calls,
 * in order. A call that has no result of its own response, or a failed
 * one, wrote nothing: a stop may have cut it off halfway, and another
 * response may have used the same call ID.
 */
const writesIn = (
  replies: readonly Writing[],
  results: readonly Ended[]
): ChatDocumentWritten[] =>
  replies.flatMap(({ id, documents = [], tools, code }, at) => {
    const next = replies[at + 1]?.id ?? Number.POSITIVE_INFINITY;
    const own = results.filter((result) => result.id > id && result.id < next);
    const called = [...tools, ...code, ...documents];
    return own.flatMap(({ callId, failed, wrote }): ChatDocumentWritten[] => {
      if (failed || !once(callId, own)) {
        return [];
      }
      const { work, ...version } = wrote ?? {};
      if (work !== undefined) {
        return [{ ...work, callId, ...version }];
      }
      const document = documents.find((each) => each.callId === callId);
      return document === undefined || !once(callId, called)
        ? []
        : [{ ...document, ...version }];
    });
  });

/** The documents an answer wrote: one of each title, as it was written last. */
export const documentsIn = (
  replies: readonly Writing[],
  results: readonly Ended[]
): ChatDocumentWritten[] => {
  const latest = new Map<string, ChatDocumentWritten>();
  for (const document of writesIn(replies, results)) {
    latest.set(titleKey(document.title), document);
  }
  return [...latest.values()];
};

/** One version of a document, and the web pages it may cite. */
export interface Version {
  document: ChatDocumentWritten;
  found: FoundPages;
}

/** The pages `document` may cite: those its own answer `found`, and any found before that it names. */
export const citable = (
  { cited = [] }: ChatDocumentWritten,
  found: FoundPages
): FoundPages => ({
  pages: new Map([
    ...cited
      .filter(({ url }) => url.startsWith("https://"))
      .map((page) => [page.url, page] as const),
    ...found.pages,
  ]),
  ids: new Map([
    ...found.ids,
    ...cited.flatMap(({ id, url }) =>
      id !== undefined && url.startsWith("https://") ? [[id, url] as const] : []
    ),
  ]),
});

/** Every document of a chat's `messages`, each with all its versions there, oldest first. */
export const versionsIn = (messages: readonly ChatMessage[]): Version[][] => {
  const all = new Map<string, Version[]>();
  let replies: Reply[] = [];
  let results: Result[] = [];
  const answered = () => {
    const writes = writesIn(replies, results);
    if (writes.length > 0) {
      const found = webPagesOf(replies, results);
      for (const document of writes) {
        const key = titleKey(document.title);
        const versions = all.get(key) ?? [];
        versions.push({ document, found: citable(document, found) });
        all.set(key, versions);
      }
    }
    replies = [];
    results = [];
  };
  for (const message of messages) {
    if (message.role === "assistant") {
      replies.push(message);
    } else if (message.role === "result") {
      results.push(message);
    } else {
      answered();
    }
  }
  answered();
  return [...all.values()];
};

/** Whether `one` and `other` are the same version of the same document. */
export const isSameVersion = (
  one: ChatDocumentWritten,
  other: ChatDocumentWritten
): boolean =>
  one.callId === other.callId &&
  one.version === other.version &&
  titleKey(one.title) === titleKey(other.title);
