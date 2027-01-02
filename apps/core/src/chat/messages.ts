import type {
  AssistantMessage,
  Message,
  ToolResultMessage,
  Usage,
} from "@earendil-works/pi-ai";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import { chatSavedMemorySchema } from "@grasp-os/shared/brain-memories";
import type { ChatSavedMemory } from "@grasp-os/shared/brain-memories";
import { chatReplySchema } from "@grasp-os/shared/chat";
import type {
  ChatMessage,
  ChatPartial,
  ChatReasoning,
  ChatReply,
  ChatReplyEnd,
  ChatReplyUsage,
  ChatWriting,
} from "@grasp-os/shared/chat";
import {
  chatAskSchema,
  chatSecretRequestSchema,
} from "@grasp-os/shared/chat-asks";
import type { ChatSecretRequest } from "@grasp-os/shared/chat-asks";
import type { ChatFile } from "@grasp-os/shared/chat-files";
import {
  chatAppPlanSchema,
  chatPlanNeedsSchema,
  chatPlanSchema,
} from "@grasp-os/shared/chat-plans";
import type {
  ChatPlan,
  ChatPlanNeed,
  ChatPlanned,
  ChatSoul,
} from "@grasp-os/shared/chat-plans";
import {
  chatDocumentLimits,
  chatChangeSchema,
  chatDocumentSchema,
  chatSheetSchema,
  chatStepsSchema,
  chatWorkWrittenSchema,
} from "@grasp-os/shared/chat-task";
import type { ChatSteps, ChatWorkWritten } from "@grasp-os/shared/chat-task";
import {
  chatToolPreviewChars,
  scriptDescription,
} from "@grasp-os/shared/chat-tools";
import type { ChatCode, ChatToolCall } from "@grasp-os/shared/chat-tools";
import { chatConnectionProposalSchema } from "@grasp-os/shared/connector-catalog";
import type { ChatConnectionProposal } from "@grasp-os/shared/connector-catalog";
import { routineAnswerSchema } from "@grasp-os/shared/routines";
import type { RoutineAnswer } from "@grasp-os/shared/routines";
import { sheetComing } from "@grasp-os/shared/sheet-coming";
import {
  nameProposalSchema,
  noteProposalSchema,
  soulProposalSchema,
} from "@grasp-os/shared/teammates";
import type {
  NameProposal,
  NoteProposal,
  SoulMade,
} from "@grasp-os/shared/teammates";
import { thinkingStepSchema } from "@grasp-os/shared/thinking";
import type { ThinkingStep } from "@grasp-os/shared/thinking";
import { reactionSchema, shownVisibly } from "@grasp-os/shared/visible-text";
import { webSourceSchema } from "@grasp-os/shared/web-sources";
import { z } from "zod";

import { contextWindowOf, modelFailureOf } from "../models/models.ts";
import {
  changeDocumentName,
  isDedicatedTool,
  proposeAddMcpName,
  proposeConnectAppName,
  proposeNameName,
  proposeNoteName,
  proposePlanName,
  proposeRoutineName,
  proposeSoulName,
  reactName,
  rememberName,
  showStepsName,
  showThinkingName,
  taskToolNames,
  teammateWriteName,
  writeAppPlanName,
  writeDocumentName,
  writeSheetName,
} from "./assistant/messages.ts";

// A chat's transcript as pi keeps it (transcript.ts), shown as the person
// reads it: their questions, the agent's answers with the code it ran and
// what the model thought before them, and each code step's result. The
// agent's instructions, and the APIs and the memory it was shown, stay out.

/** What a Build it shows: the plan it built, by its call, and what that made. */
export const shownBuiltSchema = z.object({
  plan: z.string(),
  app: z.object({ id: z.string(), name: z.string() }).optional(),
  workflow: z.object({ id: z.string(), name: z.string() }).optional(),
});
export type ShownBuilt = z.infer<typeof shownBuiltSchema>;

/**
 * The step of thinking a `show_thinking` call showed, as core accepted it
 * (chat/assistant/thinking.ts); none for another call's result, or one refused.
 */
const thinkingOf = (message: ToolResultMessage): ThinkingStep | undefined => {
  if (message.toolName !== showThinkingName || message.isError) {
    return undefined;
  }
  const step = thinkingStepSchema.safeParse(message.details);
  return step.success ? step.data : undefined;
};

/**
 * The steps a call of `showSteps` showed (chat/assistant/task.ts); none for any
 * other result.
 */
const stepsOf = (message: ToolResultMessage): { steps?: ChatSteps } => {
  if (message.toolName !== showStepsName || message.isError) {
    return {};
  }
  const shown = chatStepsSchema.safeParse(message.details);
  return shown.success ? { steps: shown.data.steps } : {};
};

const documentTools: ReadonlySet<string> = new Set([
  writeDocumentName,
  writeSheetName,
  changeDocumentName,
]);

/**
 * Which version a call wrote and, for a change, what it left
 * (chat/assistant/documents.ts); none for any other result.
 */
const wroteOf = (message: ToolResultMessage): { wrote?: ChatWorkWritten } => {
  if (!documentTools.has(message.toolName) || message.isError) {
    return {};
  }
  const wrote = chatWorkWrittenSchema.safeParse(message.details);
  return wrote.success ? { wrote: wrote.data } : {};
};

/**
 * The memory a call of `remember` saved (chat/assistant/remember.ts), for the
 * chat's notice; none for any other result, or one that failed.
 */
export const savedOf = (
  message: ToolResultMessage
): ChatSavedMemory | undefined => {
  if (message.toolName !== rememberName || message.isError) {
    return undefined;
  }
  const saved = chatSavedMemorySchema.safeParse(message.details);
  return saved.success ? saved.data : undefined;
};

/** The tools whose result may hold one (`connectorProposalOf`). */
const proposesConnector: ReadonlySet<string> = new Set([
  proposeAddMcpName,
  proposeConnectAppName,
]);

/**
 * The connection or custom MCP proposal verified by core
 * (chat/assistant/propose-connector.ts), for the chat's inline card; none for
 * any other result, or one that failed.
 */
export const connectorProposalOf = (
  message: ToolResultMessage
): ChatConnectionProposal | undefined => {
  if (!proposesConnector.has(message.toolName) || message.isError) {
    return undefined;
  }
  const proposal = chatConnectionProposalSchema.safeParse(message.details);
  return proposal.success ? proposal.data : undefined;
};

/**
 * The apps a plan needs connected, as core found them when its call was
 * taken (chat/assistant/plan-needs.ts), for the plan's card,
 * which only Grasp's own app has (`asking`); none for any other result, or a
 * plan that needs none.
 */
const planNeedsOf = (
  message: ToolResultMessage,
  asking: boolean
): { planNeeds?: ChatPlanNeed[] } => {
  if (!asking || message.toolName !== proposePlanName || message.isError) {
    return {};
  }
  const needs = chatPlanNeedsSchema.safeParse(message.details);
  return needs.success && needs.data.length > 0
    ? { planNeeds: needs.data }
    : {};
};

/**
 * What a Soul proposed to keep for its replies (teammate-notes.ts), for the
 * chat's card, which only Grasp's own app has (`asking`).
 */
const noteOf = (
  message: ToolResultMessage,
  asking: boolean
): { note?: NoteProposal } => {
  if (!asking || message.toolName !== proposeNoteName || message.isError) {
    return {};
  }
  const proposal = noteProposalSchema.safeParse(message.details);
  return proposal.success ? { note: proposal.data } : {};
};

/** Another name a Soul proposed for itself (teammate-name.ts), for the same chat's card. */
const renameOf = (
  message: ToolResultMessage,
  asking: boolean
): { rename?: NameProposal } => {
  if (!asking || message.toolName !== proposeNameName || message.isError) {
    return {};
  }
  const proposal = nameProposalSchema.safeParse(message.details);
  return proposal.success ? { rename: proposal.data } : {};
};

/**
 * The routine a Soul proposed and what the person said to it
 * (routine-proposals.ts), for the chat's line.
 */
const routineOf = (message: ToolResultMessage): { routine?: RoutineAnswer } => {
  if (message.toolName !== proposeRoutineName || message.isError) {
    return {};
  }
  const answer = routineAnswerSchema.safeParse(message.details);
  return answer.success ? { routine: answer.data } : {};
};

const webPagesOf = (message: ToolResultMessage) => {
  if (
    (message.toolName !== "webSearch" && message.toolName !== "openPage") ||
    message.isError
  ) {
    return {};
  }
  const pages = z
    .object({
      webSources: z.array(webSourceSchema),
      webQueries: z.array(z.string()).exactOptional(),
    })
    .safeParse(message.details);
  return pages.success ? pages.data : {};
};

/** Adjacent text streams together. After a tool call a new paragraph may start. */
const textOf = (
  content: string | readonly { type: string; text?: string }[]
): string => {
  if (typeof content === "string") {
    return content;
  }
  let text = "";
  let afterCall = false;
  for (const part of content) {
    if (part.type === "toolCall") {
      afterCall = true;
    } else if (
      part.type === "text" &&
      typeof part.text === "string" &&
      part.text !== ""
    ) {
      if (afterCall && /\S$/u.test(text) && /^\S/u.test(part.text)) {
        text += "\n\n";
      }
      text += part.text;
      afterCall = false;
    }
  }
  return text;
};

const returnedReplySchema = z
  .string()
  .transform((text, context): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      context.addIssue({ code: "custom", message: "Not JSON" });
      return z.NEVER;
    }
  })
  .pipe(z.object({ returned: chatReplySchema }));

/**
 * The reply a Soul wrote to a mail pasted in its chat (teammate-tools.ts), for
 * the draft's own card there.
 */
export const replyOf = (
  message: ToolResultMessage,
  asking: boolean
): { reply?: ChatReply } => {
  if (!asking || message.toolName !== teammateWriteName || message.isError) {
    return {};
  }
  const written = returnedReplySchema.safeParse(textOf(message.content));
  return written.success ? { reply: written.data.returned } : {};
};

/** The emoji a Soul put on its person's message (chat/assistant/react.ts); none for any other result, or one refused. */
const reactedOf = (message: ToolResultMessage): { reacted?: string } => {
  if (message.toolName !== reactName || message.isError) {
    return {};
  }
  const given = z.object({ emoji: reactionSchema }).safeParse(message.details);
  return given.success ? { reacted: given.data.emoji } : {};
};

/**
 * The scripts a response asked to run: each code tool call's code and
 * what it says it does, as far as they have streamed in (pi parses the
 * call's arguments as they come).
 */
const codeOf = (message: AssistantMessage): ChatCode[] =>
  message.content.flatMap((part) => {
    if (part.type !== "toolCall" || part.name !== CODEMODE_TOOL_NAME) {
      return [];
    }
    const { code } = part.arguments;
    const script = typeof code === "string" ? code : "";
    return [
      {
        callId: part.id,
        code: script,
        description: scriptDescription(script),
      },
    ];
  });

/** `value` with each text in it cut to `chars`, at any depth. */
const cutTexts = (value: unknown, chars: number): unknown => {
  if (typeof value === "string") {
    return value.length > chars ? `${value.slice(0, chars)}…` : value;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => cutTexts(item, chars));
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, cutTexts(item, chars)])
    );
  }
  return value;
};

/**
 * The calls a response made of the agent's dedicated tools
 * (chat/assistant/tools.ts), as far as they have streamed in, each text of
 * their input cut to `chars` when given (while the response is written).
 */
const toolsOf = (message: AssistantMessage, chars?: number): ChatToolCall[] =>
  message.content.flatMap((part, at) => {
    if (part.type !== "toolCall" || !isDedicatedTool(part.name)) {
      return [];
    }
    const codeBefore = message.content
      .slice(0, at)
      .filter(
        (before) =>
          before.type === "toolCall" && before.name === CODEMODE_TOOL_NAME
      ).length;
    const input: Record<string, unknown> =
      chars === undefined
        ? part.arguments
        : Object.fromEntries(
            Object.entries(part.arguments).map(([key, value]) => [
              key,
              cutTexts(value, chars),
            ])
          );
    return [{ callId: part.id, tool: part.name, codeBefore, input }];
  });

/**
 * The calls of `tool` in a response that the tool took, as it took them,
 * oldest first: one outside `schema` it refused (the model was told why).
 */
const takenOf = <T extends object>(
  message: AssistantMessage,
  tool: string,
  schema: z.ZodType<T>
): (T & { callId: string })[] =>
  message.content.flatMap((part) => {
    if (part.type !== "toolCall" || part.name !== tool) {
      return [];
    }
    const call = schema.safeParse(part.arguments);
    return call.success ? [{ callId: part.id, ...call.data }] : [];
  });

/**
 * What a plan names its chat after, as a first question names it after
 * its words: the App it makes, else its first part; none for no parts.
 */
export const planNameOf = ({ parts }: ChatPlan): string | undefined =>
  (parts.find(({ kind }) => kind === "app") ?? parts[0])?.name;

/** The plan a response proposed (`proposePlan`): its first call the tool took. */
export const proposedOf = (
  message: AssistantMessage
): ChatPlanned | undefined =>
  takenOf(message, proposePlanName, chatPlanSchema)[0];

/**
 * The Soul a response proposed (`proposeSoul`): its last call the tool took,
 * read as the yes reads it (`soulProposalSchema`), so the card shows exactly
 * what gets made; and what was made of it, once it was.
 */
const soulOf = (
  id: number,
  message: AssistantMessage,
  made: CardStates["soulMade"] | undefined
): ChatSoul | undefined => {
  const last = takenOf(message, proposeSoulName, soulProposalSchema).at(-1);
  const soul = made?.(id);
  return last === undefined || soul === undefined
    ? last
    : { ...last, made: soul };
};

/** What became of the cards a chat's answers show, which their messages don't say. */
export interface CardStates {
  /** The message whose accepted call asks for a credential, by that call. */
  accepted: (callId: string) => number | undefined;
  readOutside: boolean;
  answer: (id: string) => Record<string, string> | null | undefined;
  /** The Soul its person had made of the one message `id` proposed. */
  soulMade: (id: number) => SoulMade | undefined;
}

// A proposed call alone is never permission to show a credential form.
// Wait for the successful tool result with the catalog checks behind it.
const secretCardOf = (
  id: number,
  message: AssistantMessage,
  { accepted, readOutside, answer }: CardStates
): ChatSecretRequest | undefined => {
  for (const part of message.content) {
    if (part.type !== "toolCall" || part.name !== "requestSecret") {
      continue;
    }
    if (accepted(part.id) !== id) {
      continue;
    }
    const masks = answer(part.id);
    const parsed = chatSecretRequestSchema.safeParse({
      ...part.arguments,
      callId: part.id,
      readOutside,
      state: "pending",
    });
    if (!parsed.success) {
      continue;
    }
    const { helpUrl, fields, reason, label, target, ...base } = parsed.data;
    if (masks === null) {
      base.state = "declined";
    }
    return {
      ...base,
      target: shownVisibly(target),
      reason: shownVisibly(reason),
      label: shownVisibly(label),
      ...(readOutside || helpUrl === undefined ? {} : { helpUrl }),
      fields: fields.map((field) => ({
        ...field,
        label: shownVisibly(field.label),
        ...(field.placeholder === undefined
          ? {}
          : { placeholder: shownVisibly(field.placeholder) }),
      })),
      ...(masks ? { state: "saved", masks } : {}),
    };
  }
  return undefined;
};

const cardsOf = (
  id: number,
  message: AssistantMessage,
  cards?: CardStates
): Pick<
  Extract<ChatMessage, { role: "assistant" }>,
  | "asked"
  | "planned"
  | "appPlan"
  | "documents"
  | "changes"
  | "secretRequest"
  | "soul"
> => {
  const secretRequest =
    cards === undefined ? undefined : secretCardOf(id, message, cards);
  const [asked] = takenOf(message, "askQuestions", chatAskSchema);
  const planned = proposedOf(message);
  // Written again, the last is the plan.
  const appPlan = takenOf(message, writeAppPlanName, chatAppPlanSchema).at(-1);
  // One of a call that never ran, or was refused, has a failed result.
  const documents = [
    ...takenOf(message, writeDocumentName, chatDocumentSchema),
    ...takenOf(message, writeSheetName, chatSheetSchema),
  ];
  const changes = takenOf(message, changeDocumentName, chatChangeSchema).map(
    ({ callId, title }) => ({ callId, title })
  );
  const soul = soulOf(id, message, cards?.soulMade);
  return {
    ...(secretRequest === undefined ? {} : { secretRequest }),
    ...(asked === undefined ? {} : { asked }),
    ...(planned === undefined ? {} : { planned }),
    ...(appPlan === undefined ? {} : { appPlan }),
    ...(documents.length === 0 ? {} : { documents }),
    ...(changes.length === 0 ? {} : { changes }),
    ...(soul === undefined ? {} : { soul }),
  };
};

/**
 * What a response thought, as far as it has streamed in: each thinking
 * part the provider showed, joined. A redacted part holds only pi's own
 * placeholder, never the model's words, so it shows nothing.
 */
const thoughtOf = (message: AssistantMessage): string =>
  message.content
    .flatMap((part) =>
      part.type === "thinking" && part.redacted !== true && part.thinking !== ""
        ? [part.thinking]
        : []
    )
    .join("\n\n");

/** Whether a response thought at all, shown or redacted. */
const thought = (message: AssistantMessage): boolean =>
  message.content.some(({ type }) => type === "thinking");

/**
 * What a stored response thought, and for how long (`thinkingMs`, as core
 * timed it); none for one that didn't think.
 */
const reasoningOf = (
  message: AssistantMessage,
  thinkingMs: number | null
): ChatReasoning | undefined =>
  thought(message) ? { text: thoughtOf(message), ms: thinkingMs } : undefined;

const ends: Record<AssistantMessage["stopReason"], ChatReplyEnd> = {
  stop: "done",
  toolUse: "done",
  // Neither ends a response this loop keeps; shown as done if one did.
  pending: "done",
  deferred: "done",
  length: "cut_off",
  aborted: "cancelled",
  error: "failed",
};

/** How a stored response ended: whether it called for more, or why it failed. */
const endOf = ({
  stopReason,
  errorMessage,
}: AssistantMessage): Pick<
  Extract<ChatMessage, { role: "assistant" }>,
  "end" | "calls" | "failure"
> => ({
  end: ends[stopReason],
  ...(stopReason === "toolUse" ? { calls: true } : {}),
  ...(stopReason === "error" ? { failure: modelFailureOf(errorMessage) } : {}),
});

/**
 * What core names the messages it writes itself by, as their provider,
 * API and model: no model wrote them, so they used nothing.
 */
export const coreMessageProvider = "grasp";

/** Whether `usage` counts nothing at all: a request that used nothing. */
const usedNothing = ({ input, output, cacheRead, cacheWrite, cost }: Usage) =>
  input + output + cacheRead + cacheWrite === 0 && cost.total === 0;

/**
 * What a reply used, as the gateway counted it (models/models.ts prices its
 * cost as the budgets are charged); none for core's own words, nor for a reply
 * that used nothing (refused or failed before the provider took it).
 */
const usageOf = ({
  provider,
  model,
  usage,
}: AssistantMessage): ChatReplyUsage | undefined =>
  provider === coreMessageProvider || usedNothing(usage)
    ? undefined
    : {
        input: usage.input,
        output: usage.output,
        cacheRead: usage.cacheRead,
        cacheWrite: usage.cacheWrite,
        cost: usage.cost.total,
        contextWindow: contextWindowOf(model) ?? null,
      };

/** Whether a response called one of `taskToolNames`, whose text is a progress note. */
const hasTaskCall = (message: AssistantMessage): boolean =>
  message.content.some(
    (part) => part.type === "toolCall" && taskToolNames.has(part.name)
  );

const appPart = z.object({ kind: z.literal("app"), name: z.string() });

/** What the App of a plan's `parts` is called, as far as they came. */
const appNamed = (parts: unknown): string | undefined =>
  (z.array(z.unknown()).safeParse(parts).data ?? [])
    .map((part) => appPart.safeParse(part).data?.name)
    .find((name) => name !== undefined);

const changeParts = z.array(z.object({ replace: z.string() }).partial());

/** The words a change's `edits` put in, as far as they came: never the ones they replace. */
const changeComing = (edits: unknown): string =>
  (changeParts.safeParse(edits).data ?? [])
    .flatMap(({ replace = "" }) => (replace === "" ? [] : [replace]))
    .join("\n\n");

/**
 * What a call writes for its person to read, as far as its arguments came:
 * a document, a change of one (of a spreadsheet only which it is), a
 * spreadsheet, a plan (`writeAppPlan`, `proposePlan`, whose App names it), or
 * a Soul, never by a name it would be refused for.
 * Nothing for any other, and before its first words, or a change's first edit.
 */
const writtenBy = (
  name: string,
  args: Record<string, unknown>
): (Omit<ChatWriting, "callId" | "title"> & { title: unknown }) | undefined => {
  const { title, markdown } = args;
  if (name === writeSheetName) {
    const { data: format } = chatSheetSchema.shape.format.safeParse(
      args.format
    );
    const rows = sheetComing(args.tabs, false);
    return rows === ""
      ? undefined
      : {
          kind: "sheet",
          title,
          ...(format === undefined ? {} : { format }),
          markdown: rows,
        };
  }
  if (name === changeDocumentName) {
    return typeof title !== "string" ||
      (args.edits === undefined && args.cells === undefined)
      ? undefined
      : { kind: "change", title, markdown: changeComing(args.edits) };
  }
  if (name === proposeSoulName) {
    return typeof args.playbook === "string"
      ? {
          kind: "soul",
          title: soulProposalSchema.shape.name.safeParse(args.name).data,
          markdown: args.playbook,
        }
      : undefined;
  }
  if (typeof markdown !== "string") {
    return undefined;
  }
  if (name === writeDocumentName) {
    const { data: format } = chatDocumentSchema.shape.format.safeParse(
      args.format
    );
    return { title, ...(format === undefined ? {} : { format }), markdown };
  }
  if (name === writeAppPlanName) {
    return { kind: "plan", title, markdown };
  }
  return name === proposePlanName
    ? { kind: "plan", title: appNamed(args.parts), markdown }
    : undefined;
};

/** What a response writes for its person, as far as it came. What streamed in was held to no bound yet. */
const writingOf = (message: AssistantMessage): ChatWriting[] =>
  message.content.flatMap((part) => {
    const written =
      part.type === "toolCall"
        ? writtenBy(part.name, part.arguments)
        : undefined;
    if (part.type !== "toolCall" || written === undefined) {
      return [];
    }
    const { title, ...rest } = written;
    // Nothing to see of it yet.
    if (rest.markdown === "" && (typeof title !== "string" || title === "")) {
      return [];
    }
    return [
      {
        callId: part.id,
        ...(typeof title === "string" && title !== ""
          ? { title: title.slice(0, chatDocumentLimits.titleLength) }
          : {}),
        ...rest,
      },
    ];
  });

/** A response being written, as the person sees it so far, thought for `thinkingMs` so far. */
export const partialOf = (
  message: AssistantMessage,
  thinkingMs?: number
): ChatPartial => {
  const documents = writingOf(message);
  return {
    text: textOf(message.content),
    code: codeOf(message),
    tools: toolsOf(message, chatToolPreviewChars),
    reasoning: thoughtOf(message),
    ...(thinkingMs === undefined ? {} : { thinkingMs }),
    ...(hasTaskCall(message) ? { taskCall: true } : {}),
    ...(documents.length === 0 ? {} : { documents }),
  };
};

/**
 * A question of the person's a stop withdrew before it was asked, whoever
 * stopped the turn (harness.ts `#keepUnanswered`): no message of pi's, as the
 * model never read it, only its words and when the stop kept it (ms).
 * Part of the stop it came in under, never a question of a turn.
 */
export interface UnansweredMessage {
  role: "unanswered";
  content: string;
  timestamp: number;
}

/** What one message the chat shows holds: pi's, or a question a stop withdrew. */
export type ShownBody = Message | UnansweredMessage;

/**
 * A stored message as the person reads it; `undefined` for a system one.
 * An answer thought for `thinkingMs`, as core kept it. It asks the person questions only in a chat whose agent is
 * offered `askQuestions` (`asking`, Grasp's own app), and proposes a
 * plan (`proposePlan`) only there too: one a chat app's
 * model calls anyway was never offered, so it shows as the failed call it
 * is, never as questions. The person's Build it shows what it built
 * (`built`). A question carries the key the page sent it with (`key`),
 * and says it was asked in Plan mode (`plan`).
 * One a stop withdrew before it was asked shows as not answered.
 */
export const chatMessageOf = (
  id: number,
  message: ShownBody,
  createdAt: Date,
  thinkingMs: number | null = null,
  asking = false,
  built?: ShownBuilt,
  key?: string,
  plan?: true,
  cards?: CardStates
): ChatMessage | undefined => {
  const at = createdAt.toISOString();
  if (message.role === "unanswered") {
    return {
      id,
      role: "unanswered",
      text: message.content,
      ...(key === undefined ? {} : { key }),
      at,
    };
  }
  if (message.role === "user") {
    return {
      id,
      role: "user",
      text: textOf(message.content),
      ...(built === undefined ? {} : { built }),
      ...(plan === undefined ? {} : { planMode: plan }),
      ...(key === undefined ? {} : { key }),
      at,
    };
  }
  if (message.role === "assistant") {
    const usage = usageOf(message);
    const text = textOf(message.content);
    const reasoning = reasoningOf(message, thinkingMs);
    return {
      id,
      role: "assistant",
      text,
      code: codeOf(message),
      tools: toolsOf(message),
      ...(reasoning === undefined ? {} : { reasoning }),
      ...(asking ? cardsOf(id, message, cards) : {}),
      ...endOf(message),
      ...(hasTaskCall(message) ? { taskCall: true } : {}),
      ...(usage === undefined ? {} : { usage }),
      ...(message.durationMs === undefined
        ? {}
        : { durationMs: Math.round(message.durationMs) }),
      at,
    };
  }
  if (message.role === "toolResult") {
    const thinking = thinkingOf(message);
    const saved = savedOf(message);
    const connectorProposal = asking ? connectorProposalOf(message) : undefined;
    return {
      id,
      role: "result",
      callId: message.toolCallId,
      text: textOf(message.content),
      failed: message.isError,
      at,
      ...(thinking === undefined ? {} : { thinking }),
      ...(saved === undefined ? {} : { saved }),
      ...(connectorProposal === undefined ? {} : { connectorProposal }),
      ...planNeedsOf(message, asking),
      ...routineOf(message),
      ...noteOf(message, asking),
      ...renameOf(message, asking),
      ...replyOf(message, asking),
      ...reactedOf(message),
      ...stepsOf(message),
      ...wroteOf(message),
      ...webPagesOf(message),
    };
  }
  return undefined;
};

/**
 * `shown` with the files its question carried, by its ID in `carried`;
 * as it is for any other message, or a question that carried none.
 */
export const withFiles = (
  shown: ChatMessage | undefined,
  carried: ReadonlyMap<number, ChatFile[]> | undefined
): ChatMessage | undefined => {
  if (shown?.role !== "user" && shown?.role !== "unanswered") {
    return shown;
  }
  const files = carried?.get(shown.id);
  return files === undefined ? shown : { ...shown, files };
};
