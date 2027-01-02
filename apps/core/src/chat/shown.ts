import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
  AssistantMessage,
  ToolResultMessage,
} from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  createRegistry,
  Harness,
  ROOT_CONVERSATION_ID,
  UserEntry,
} from "@earendil-works/pi-durable";
import type {
  Conversation,
  Cursor,
  EntryId,
  EntryRecord,
  Storage,
} from "@earendil-works/pi-durable";
import { shownMentionSchema } from "@grasp-os/shared/chat-mentions";
import type { ShownMention } from "@grasp-os/shared/chat-mentions";
import { z } from "zod";

import { noUsage } from "../models/models.ts";
import { routineDecidedText } from "./assistant/agent.ts";
import { noticeKind, questionText, runTextOf } from "./assistant/chat-agent.ts";
import { turnRecallTool } from "./assistant/turn-recall.ts";
import { questionKind, ShownDoc } from "./entries.ts";
import { coreMessageProvider, shownBuiltSchema } from "./messages.ts";
import type { ShownBuilt } from "./messages.ts";
import { toldReactionsSchema } from "./reactions.ts";
import type { ToldReactions } from "./reactions.ts";
import type { ShownMessage } from "./transcript.ts";

// What a chat shows of its pi's log (harness.ts runs the turns that
// write it): how each entry reads to the person, and reading the log a page
// at a time, also while nothing runs the chat.

const context = BACKGROUND_CONTEXT;

/** An entry's ID, from the number a bound of the chat's own makes of one. */
const entryIdSchema = z.custom<EntryId>(
  (value) => typeof value === "number" && Number.isSafeInteger(value)
);
const idOf = (id: number): EntryId => entryIdSchema.parse(id);

/**
 * A question's recall's call (chat/assistant/turn-recall.ts), as its entry
 * keeps it.
 */
const questionRecallSchema = z.object({
  runId: z.string(),
  callId: z.string(),
  query: z.string(),
  status: z.string(),
});
type QuestionRecall = z.infer<typeof questionRecallSchema>;

const shownMentionsSchema = z.array(shownMentionSchema);
const questionFilesSchema = z.array(z.string());

const questionTextSchema = z.string();
const questionEntrySchema = z.int().positive();

/**
 * What a question's entry keeps besides its message: the files it carries,
 * what its Build it built, its recall's call, so the chat shows the recall
 * as a step of its own, the key its page sent it with (`key`), what of it
 * its person typed (`typed`), the run its words rest on where another chat
 * of theirs asked it (`handed`), the entry of the message it asks again, the
 * first where that did too (`again`), whether it was asked in Plan mode (`plan`),
 * and the reactions it told the model of (`reactions`). Each read on its
 * own: one that doesn't parse is left out alone, never the others with it,
 * and a `typed` that doesn't says they typed nothing. Only the shape this
 * code writes: nothing is released, so no older one is read.
 */
export const questionDataOf = (
  data: unknown
): {
  files: string[];
  mentions?: ShownMention[];
  built?: ShownBuilt;
  recall?: QuestionRecall;
  queued?: true;
  key?: string;
  typed?: string;
  handed?: string;
  again?: number;
  plan?: true;
  reactions?: ToldReactions;
} => {
  const field = (key: string): unknown =>
    typeof data === "object" && data !== null
      ? Reflect.get(data, key)
      : undefined;
  const mentions = shownMentionsSchema.safeParse(field("mentions"));
  const files = questionFilesSchema.safeParse(field("files"));
  const built = shownBuiltSchema.safeParse(field("built"));
  const recall = questionRecallSchema.safeParse(field("recall"));
  const key = questionTextSchema.safeParse(field("key"));
  const typed = field("typed");
  const handed = questionTextSchema.safeParse(field("handed"));
  const again = questionEntrySchema.safeParse(field("again"));
  const reactions = toldReactionsSchema.safeParse(field("reactions"));
  return {
    files: files.success ? files.data : [],
    ...(mentions.success ? { mentions: mentions.data } : {}),
    ...(built.success ? { built: built.data } : {}),
    ...(recall.success ? { recall: recall.data } : {}),
    ...(field("queued") === true ? { queued: true as const } : {}),
    ...(key.success ? { key: key.data } : {}),
    ...(typed === undefined
      ? {}
      : { typed: typeof typed === "string" ? typed : "" }),
    ...(handed.success ? { handed: handed.data } : {}),
    ...(again.success ? { again: again.data } : {}),
    ...(field("plan") === true ? { plan: true as const } : {}),
    ...(reactions.success ? { reactions: reactions.data } : {}),
  };
};

/**
 * A question's recall as the chat shows it: a search of the brain the
 * platform made before the first request, its call and its result, as the
 * model's own searches show. Only as the chat shows it: the model reads what
 * it found with the question.
 */
const recallStepOf = (
  recall: QuestionRecall,
  text: string,
  timestamp: number
): Omit<ShownMessage, "entryId">[] => [
  {
    message: {
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: recall.callId,
          name: turnRecallTool,
          arguments: { query: recall.query },
        },
      ],
      api: coreMessageProvider,
      provider: coreMessageProvider,
      model: coreMessageProvider,
      usage: noUsage,
      stopReason: "toolUse",
      timestamp,
    },
  },
  {
    message: {
      role: "toolResult",
      toolCallId: recall.callId,
      toolName: turnRecallTool,
      content: [{ type: "text", text }],
      details: { status: recall.status, runId: recall.runId },
      isError: recall.status !== "completed",
      timestamp,
    },
  },
];

/**
 * The entry that ends a turn stopped before the model said anything: no
 * message for the model, only the chat's own end (`cancelledMessage`), and
 * when it ended (`at`, ms). Written once a turn, under a request ID of its
 * own, so a turn asked again keeps one, and shown as every other entry is.
 */
export const stoppedKind = "grasp.stopped";

/**
 * The entry of the person's Build it whose turn couldn't start
 * (`keepBuilt`): no message for the model, only what the chat shows, a
 * question with what it built, and when (`at`, ms).
 */
export const builtKind = "grasp.built";

/**
 * The entry of a question queued into a turn that was stopped, by its
 * person or by the chat, which the stop withdrew before it was asked
 * (`#keepUnanswered`): no
 * message for the model, only what the chat shows, the person's question
 * as not answered, with its files, and when (`at`, ms).
 */
export const unansweredKind = "grasp.unanswered";

/** A question a stop withdrew, as its entry keeps it (`unansweredKind`). */
const unansweredDataSchema = z.object({
  mentions: shownMentionsSchema.optional(),
  text: z.string(),
  files: z.array(z.string()),
  key: z.string().optional(),
  at: z.number(),
});

/** When a stopped turn ended, as its entry keeps it (`stoppedKind`). */
const stoppedDataSchema = z.object({ at: z.number() });

/** A Build it whose turn couldn't start, as its entry keeps it (`builtKind`). */
const builtDataSchema = z.object({
  text: z.string(),
  built: shownBuiltSchema,
  at: z.number(),
});

/**
 * The kinds of entry that follow a response in a turn: another response
 * (pi asking again for one a restart cut short), a call's result, a
 * stopped turn's end, or an input.
 */
export const turnKinds: ReadonlySet<string> = new Set([
  "pi.assistant",
  "pi.tool-result",
  stoppedKind,
  questionKind,
  noticeKind,
]);

/**
 * How the chat ends a turn stopped before the model said anything, at
 * `timestamp`: core's own.
 */
const cancelledMessage = (timestamp: number): AssistantMessage => ({
  role: "assistant",
  content: [],
  api: coreMessageProvider,
  provider: coreMessageProvider,
  model: coreMessageProvider,
  usage: noUsage,
  stopReason: "aborted",
  timestamp,
});

/** What pi keeps of a tool result's diagnostics, beside the rendered block. */
const diagnosticsDataSchema = z.object({
  diagnostics: z.array(z.object({ message: z.string() })),
});

/**
 * A tool result as the person reads it: pi ends the model's copy with its
 * diagnostics rendered as a `<harness>` block, which the chat shows as
 * their plain words instead.
 */
const withPlainDiagnostics = (
  message: ToolResultMessage,
  data: unknown
): ToolResultMessage => {
  const parsed = diagnosticsDataSchema.safeParse(data);
  if (!parsed.success || parsed.data.diagnostics.length === 0) {
    return message;
  }
  return {
    ...message,
    content: [
      ...message.content.slice(0, -1),
      {
        type: "text",
        text: parsed.data.diagnostics.map((each) => each.message).join("\n"),
      },
    ],
  };
};

/** The question a stop withdrew that `entry` keeps (`unansweredKind`), as the chat shows it. */
const unansweredShown = (entry: EntryRecord): ShownMessage[] => {
  const entryId = entry.id;
  const unanswered = unansweredDataSchema.safeParse(entry.data);
  return unanswered.success
    ? [
        {
          entryId,
          message: {
            role: "unanswered",
            content: unanswered.data.text,
            timestamp: unanswered.data.at,
          },
          files: unanswered.data.files,
          ...(unanswered.data.mentions === undefined
            ? {}
            : { mentions: unanswered.data.mentions }),
          ...(unanswered.data.key === undefined
            ? {}
            : { key: unanswered.data.key }),
        },
      ]
    : [];
};

/**
 * Whether a run went on by itself from a response the model's limit cut
 * off, or that left steps of its list open, `later` the entries after it:
 * what it was told then (chat/assistant/chat-agent.ts `onYield`), pi's plain
 * input, comes before anything else of the turn or the next. pi keeps it in the
 * response's own commit, after the writes that waited in its queue (a note,
 * a summary). Unknown (`undefined`) while `later` holds neither.
 */
export const wentOnIn = (
  later: readonly EntryRecord[]
): boolean | undefined => {
  const next = later.find(
    (entry) => UserEntry.is(entry) || turnKinds.has(entry.kind)
  );
  if (next === undefined) {
    return undefined;
  }
  // A routine's answer stands though its run went on once a change beside it
  // was decided (held-steps.ts `answersFirst`).
  const [told] = next.model ?? [];
  return (
    UserEntry.is(next) &&
    !(told?.role === "user" && told.content === routineDecidedText)
  );
};

/**
 * Response `message` as the chat shows it. The model's limit cut one off
 * (`length`): without its tool calls, which never ran, so none shows as a
 * step at work or a card to answer. One its run went on from (`wentOn`) is
 * no end of the answer, nor any of its words: only its thinking, and what
 * it took. The answer after it stands without them (`goOnText`).
 */
const shownResponse = (
  message: AssistantMessage,
  wentOn: boolean
): AssistantMessage =>
  wentOn || message.stopReason === "length"
    ? {
        ...message,
        content: message.content.filter(
          ({ type }) => type === "thinking" || (type === "text" && !wentOn)
        ),
        stopReason: wentOn ? "stop" : "length",
      }
    : message;

/**
 * The messages a committed entry shows the person: a question, then its
 * recall's step if it recalled; a response (`shownResponse`, `wentOn`
 * whether its run went on from it) or a tool's result; a stopped
 * turn's end; a Build it whose turn couldn't start; a question a stop
 * withdrew unanswered; or none. Only the shapes this code writes: one of
 * another shape shows nothing.
 */
export const shownOf = (
  entry: EntryRecord,
  wentOn: boolean
): ShownMessage[] => {
  const entryId = entry.id;
  if (entry.kind === stoppedKind) {
    const stopped = stoppedDataSchema.safeParse(entry.data);
    return stopped.success
      ? [{ entryId, message: cancelledMessage(stopped.data.at) }]
      : [];
  }
  if (entry.kind === builtKind) {
    const built = builtDataSchema.safeParse(entry.data);
    return built.success
      ? [
          {
            entryId,
            message: {
              role: "user",
              content: built.data.text,
              timestamp: built.data.at,
            },
            built: built.data.built,
          },
        ]
      : [];
  }
  if (entry.kind === unansweredKind) {
    return unansweredShown(entry);
  }
  const [message] = entry.model ?? [];
  if (message === undefined) {
    return [];
  }
  if (entry.kind === questionKind && message.role === "user") {
    const { recall, ...details } = questionDataOf(entry.data);
    const recalled =
      recall === undefined ? undefined : runTextOf(message, "recall");
    return [
      {
        message: {
          ...message,
          content: runTextOf(message, "handed") ?? questionText(message),
        },
        ...details,
      },
      ...(recall === undefined || recalled === undefined
        ? []
        : recallStepOf(recall, recalled, message.timestamp)),
    ].map((shown) => ({ ...shown, entryId }));
  }
  if (entry.kind === "pi.tool-result" && message.role === "toolResult") {
    return [{ entryId, message: withPlainDiagnostics(message, entry.data) }];
  }
  return entry.kind === "pi.assistant" && message.role === "assistant"
    ? [{ entryId, message: shownResponse(message, wentOn) }]
    : [];
};

/**
 * Whether `entry` is a response a restart cut short that pi then asked
 * for again: kept by pi as aborted, outside the model's context, and
 * never shown, as the person gets the whole answer from the attempt
 * after it. One a stop cut short ends its run, and is shown. Unknown
 * (`undefined`) while it is the newest response and pi still runs
 * (`running`, as of before the entries were read). `later` are the
 * entries committed after it.
 */
export const cutAttempt = (
  entry: EntryRecord,
  later: readonly EntryRecord[],
  running: boolean
): boolean | undefined => {
  const [message] = entry.model ?? [];
  if (
    entry.kind !== "pi.assistant" ||
    message?.role !== "assistant" ||
    message.stopReason !== "aborted"
  ) {
    return false;
  }
  const next = later.find(({ kind }) => turnKinds.has(kind));
  if (next === undefined) {
    return running ? undefined : false;
  }
  return next.kind === "pi.assistant";
};

/** Which of a chat's entries a read of its transcript takes (`shownIn`). */
export interface ShownRange {
  after?: number;
  before?: number;
  order: "ascending" | "descending";
}

/**
 * Whether `entry`, one the chat shows up to `through`, is a response a
 * restart cut short that pi asked for again (`cutAttempt`), judged by the
 * entries after it up to there, as the sync judged it.
 */
const cutShort = async (
  conversation: Conversation,
  through: EntryId,
  entry: EntryRecord
): Promise<boolean> => {
  const [message] = entry.model ?? [];
  if (
    entry.kind !== "pi.assistant" ||
    message?.role !== "assistant" ||
    message.stopReason !== "aborted"
  ) {
    return false;
  }
  let cursor: Cursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- page after page, rare
    const page = await conversation.entries(
      {
        order: "ascending",
        minEntryId: idOf(entry.id + 1),
        maxEntryId: through,
      },
      20,
      cursor,
      context
    );
    const cut = cutAttempt(entry, page.items, false);
    if (page.items.some(({ kind }) => turnKinds.has(kind))) {
      return cut === true;
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return false;
};

/** Whether `entry` is a response whose run may have gone on from it (`wentOnIn`). */
const mayHaveGoneOn = (entry: EntryRecord): boolean => {
  const [message] = entry.model ?? [];
  return (
    entry.kind === "pi.assistant" &&
    message?.role === "assistant" &&
    (message.stopReason === "length" || message.stopReason === "stop")
  );
};

/** Whether the run of response `entry` went on from it (`wentOnIn`), as pi's log says after it. */
const wentOnFrom = async (
  conversation: Conversation,
  entry: EntryRecord
): Promise<boolean> => {
  let cursor: Cursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- page after page, rare
    const page = await conversation.entries(
      { order: "ascending", minEntryId: idOf(entry.id + 1) },
      20,
      cursor,
      context
    );
    const wentOn = wentOnIn(page.items);
    if (wentOn !== undefined) {
      return wentOn;
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return false;
};

/**
 * What the chat of `conversation` shows of its entries after entry `after`
 * and before entry `before` (each bound left out, none for no bound), up
 * to the last it shows (`through`, `ShownDoc`), in `order`: each entry's
 * messages, in order (`shownOf`), at most `limit` entries that show any.
 * Read from pi's own history (`Conversation.entries`), never a copy of it.
 */
export const shownIn = async (
  conversation: Conversation,
  through: EntryId | null,
  range: ShownRange,
  limit: number
): Promise<ShownMessage[][]> => {
  const newest =
    through === null
      ? undefined
      : Math.min(through, (range.before ?? Number.POSITIVE_INFINITY) - 1);
  if (
    through === null ||
    newest === undefined ||
    (range.after ?? 0) >= newest
  ) {
    return [];
  }
  const shown: ShownMessage[][] = [];
  // Newest first, the entries read so far are the ones after `entry`: what
  // the last of them that says anything says of it (`wentOnIn`).
  let readBefore: boolean | undefined;
  let cursor: Cursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- page after page
    const page = await conversation.entries(
      {
        order: range.order,
        ...(range.after === undefined
          ? {}
          : { minEntryId: idOf(range.after + 1) }),
        maxEntryId: idOf(newest),
      },
      Math.min(Math.max(limit, 4), 100),
      cursor,
      context
    );
    for (const [index, entry] of page.items.entries()) {
      const wentOn =
        range.order === "ascending"
          ? wentOnIn(page.items.slice(index + 1))
          : readBefore;
      readBefore = wentOnIn([entry]) ?? readBefore;
      const messages =
        // oxlint-disable-next-line no-await-in-loop -- rare: a response cut short
        (await cutShort(conversation, through, entry))
          ? []
          : shownOf(
              entry,
              mayHaveGoneOn(entry) &&
                // oxlint-disable-next-line no-await-in-loop -- rare: an answer at a page's edge
                (wentOn ?? (await wentOnFrom(conversation, entry)))
            );
      if (messages.length > 0) {
        shown.push(messages);
        if (shown.length >= limit) {
          return shown;
        }
      }
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return shown;
};

/**
 * The chat's transcript as its pi's log holds it, read by a Harness open
 * for reading only (pi's `readOnly`): it recovers, resumes and writes
 * nothing, so a read of a chat whose pi isn't open never starts its turn
 * again, and reads only the rows it shows. What it shows is what the
 * chat's own pi last showed (`ShownDoc`), which nothing moves until that
 * pi opens again.
 */
export const openViewer = async (
  storage: Storage
): Promise<{
  shown: (range: ShownRange, limit: number) => Promise<ShownMessage[][]>;
  close: () => Promise<void>;
}> => {
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry(), readOnly: true },
    context
  );
  try {
    // None yet for a chat pi never ran: it shows nothing.
    const conversation = await harness.conversation(
      ROOT_CONVERSATION_ID,
      context
    );
    const shown = await harness.snapshot(ShownDoc, context);
    const through = conversation === undefined ? null : (shown?.after ?? null);
    return {
      shown: async (range, limit) =>
        conversation === undefined
          ? []
          : await shownIn(conversation, through, range, limit),
      close: async () => {
        await harness.close(context);
      },
    };
  } catch (error) {
    await harness.close(context);
    throw error;
  }
};
