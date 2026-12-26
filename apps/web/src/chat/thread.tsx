import { definitionToolNames } from "@grasp-os/shared/chat";
import type {
  ChatAsked,
  ChatBuilt,
  ChatCode,
  ChatMessage,
  ChatPartial,
  ChatQueued,
  ChatReading,
  ShownMention,
  ChatToolCall,
  ChatToolEvent,
} from "@grasp-os/shared/chat";
import type { ModelWait } from "@grasp-os/shared/models";
import { Bubble, BubbleContent } from "@grasp-os/ui/components/bubble";
import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import {
  Message,
  MessageAction,
  MessageActions,
  MessageAfter,
  MessageContent,
  MessageFooter,
  MessageResponse,
  MessageSkeleton,
} from "@grasp-os/ui/components/message";
import type { MessageStatus } from "@grasp-os/ui/components/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@grasp-os/ui/components/message-scroller";
import { messageScrollerVars } from "@grasp-os/ui/components/message-scroller.stylex";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import {
  CircleAlertIcon,
  Icon,
  InfoIcon,
  RefreshCwIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRingText, tapTarget } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  lazy,
  Suspense,
  use,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import type { ComponentProps, ReactNode } from "react";

import type { ThinkingOf } from "../brain/thinking/play.ts";
import { formatDateTime, formatDuration, formatList } from "../format.ts";
import { useAdmin } from "../use-admin.ts";
import { useToday } from "../use-minute.ts";
import {
  actionName,
  answerParts,
  groupActivity,
  visibleTool,
} from "./answer-parts.ts";
import type {
  AnswerParts,
  AnswerStep,
  AnswerWork,
  StepKind,
} from "./answer-parts.ts";
import { AnswerSteps, stepAtWork, workWaits } from "./answer-steps.tsx";
import { useAnswerThinking, useThinkingStep } from "./answer-thinking.tsx";
import { AnswerLinks } from "./answer-words.tsx";
import { answeredOf } from "./answered.ts";
import { AppPlanCard } from "./app-plan-card.tsx";
import type { ThreadAppPlan } from "./app-plan-card.tsx";
import { plannedOf } from "./app-plan.ts";
import { askedOf } from "./asked-questions-data.ts";
import { ThreadPlan } from "./build-progress.tsx";
import type { ThreadBuild } from "./build-progress.tsx";
import { bubbleText, FileCards } from "./chat-files.tsx";
import type { CardFile } from "./chat-files.tsx";
import { messageTime } from "./chat-history.ts";
import { answerStatusOf, stepFinished, stepStatusOf } from "./chat-states.ts";
import type { HeldStatus, StepStatus } from "./chat-states.ts";
import { modelName } from "./composer.tsx";
import { ConnectAiProvider, ToAiProviders } from "./connect-ai-provider.tsx";
import { ConnectorProposalCard } from "./connector-proposal-card.tsx";
import { CutOff } from "./cut-off.tsx";
import { DocumentCard, documentsIn } from "./document-card.tsx";
import { answerFailureMessage, endsCutOff, retryMends } from "./failure.ts";
import { LongWords } from "./long-words.tsx";
import { pendingCard } from "./make-card.tsx";
import { useMarkdownCame } from "./markdown-came.ts";
import { MentionText } from "./mention-pills.tsx";
import { shownMentionsOf } from "./mentions.tsx";
import { NoteCard } from "./note-card.tsx";
import { ChatNote } from "./note.tsx";
import type { PendingQuestion, UnsentQuestion } from "./pending-question.ts";
import { QuestionRail } from "./question-rail.tsx";
import type { RailQuestion } from "./question-rail.tsx";
import { QuoteSelection } from "./quote-selection.tsx";
import { quoteOf } from "./quote.ts";
import { QuotedOver } from "./quoted.tsx";
import { OwnReaction, ReactionPicker, useReaction } from "./reactions.tsx";
import { KeepReadingPlace, openingPosition } from "./reading-place.ts";
import { readingStyles, speaking } from "./reading.stylex.ts";
import { recoveredSteps } from "./recovered.ts";
import { ReplyCard } from "./reply-card.tsx";
import { RoutineLine } from "./routine-request.tsx";
import { SavedMemoryLine } from "./saved-memory.tsx";
import { SecretRequestCard } from "./secret-request-card.tsx";
import { useSendFlight } from "./send-flight.ts";
import { readingFileOf, signOf } from "./sign.ts";
import type { WorkState } from "./sign.ts";
import { SoulSays } from "./soul-asks.tsx";
import type { SoulAsking } from "./soul-asks.tsx";
import { pendingSoul, SoulCard, soulOf } from "./soul-card.tsx";
import { lookOf, SoulLine } from "./soul-line.tsx";
import type { ThreadSoul } from "./soul-line.tsx";
import type { SourceName } from "./sources.tsx";
import { Speaker } from "./speaker.tsx";
import { StarterTip } from "./starter-tip.tsx";
import { soulAskedOf } from "./step-result.ts";
import { TalkBubble, TalkContext, TalkTime, useTalk } from "./talk-bubble.tsx";
import type { TalkActions } from "./talk-bubble.tsx";
import { TaskSteps } from "./task-steps.tsx";
import { thinkingCueOf } from "./thinking-cue.ts";
import { latestThoughtTitle } from "./thoughts.ts";
import { turnsOf, workedFor } from "./turns.ts";
import type { Turn } from "./turns.ts";
import {
  citedAnswer,
  siteOf,
  webPagesOf,
  withAddresses,
} from "./web-citations.ts";
import type { CitedAnswer, FoundPages } from "./web-citations.ts";
import { Citations, WebSources } from "./web-sources.tsx";
import { Working } from "./working-words.tsx";
import type { WorkingNow } from "./working-words.tsx";

/**
 * An answer's thinking as a card (thinking-card.tsx), loaded once an
 * answer shows one: it draws the brain's shapes, which the thread, in the
 * dock on every page, never loads before.
 */
const ThinkingCard = lazy(async () => {
  const { ThinkingCard: card } = await import("./thinking-card.tsx");
  return { default: card };
});

// A question's replies share one Message. The live narrative becomes the
// work log when the answer ends, with the final words and cards outside it.

type Result = Extract<ChatMessage, { role: "result" }>;
type Answer = Extract<ChatMessage, { role: "assistant" }>;
type Asked = Extract<ChatMessage, { role: "user" }>;

/** A question a stop withdrew before it was asked. */
type Unanswered = Extract<ChatMessage, { role: "unanswered" }>;

const styles = stylex.create({
  // Where the thread is narrow, at its end: in the middle it stood on the
  // buttons of a card, which begin at the start.
  toEnd: {
    justifySelf: {
      default: "stretch",
      "@container (width < 36rem)": "end",
    },
    marginInlineEnd: {
      default: 0,
      "@container (width < 36rem)": space["4"],
    },
  },
  // The thread takes the room the chat gives it; the scroller is as tall as its box.
  room: {
    // Its rows run up to the message box, whose edge alone ends them.
    [messageScrollerVars.fadeBottom]: "black, black",
    containerType: "size",
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  // What stands with an answer: its steps, notes and words, the Markdown's own gap apart.
  stack: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["3"],
  },
  // A person's answers to Grasp's questions, each question over its answer.
  answered: {
    display: "grid",
    gap: space["2"],
    margin: 0,
  },
  answeredPair: {
    display: "grid",
    gap: space["1"],
  },
  flat: { margin: 0 },
  // Keep longer relative times inside the message column in a narrow dock.
  question: {
    maxWidth: `min(${size.messageBubbleWidth}, 100% - ${space["24"]} - ${space["3"]})`,
  },
  // When a question was sent: beside its bubble, level with its middle.
  sentAt: {
    position: "absolute",
    insetInlineEnd: `calc(100% + ${space["3"]})`,
    insetBlockEnd: `calc((${size.messageTextLine} + ${space["5"]} - ${font.textXsLine}) / 2)`,
    width: "max-content",
    maxWidth: space["24"],
  },
  // Leave one space unit on each side of a join inside the queue. Each
  // scroller item gives its message four, and keeps its own scroll target.
  queuedAfter: { marginBlockStart: `calc(-1 * ${space["3"]})` },
  queuedBefore: { marginBlockEnd: `calc(-1 * ${space["3"]})` },
  // Give longer translations room beside the bubble even in the dock.
  queuedLine: {
    display: "flex",
    flexDirection: "row-reverse",
    width: "100%",
    gap: space["3"],
  },
  queuedLabel: { alignSelf: "center", flexShrink: 0, maxWidth: "40%" },
  // A question not asked yet: how it stands, and the way to ask it now.
  standing: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["1"],
    minHeight: size.controlXs,
    paddingInlineEnd: space["4"],
  },
  notSent: { maxWidth: size.messageBubbleWidth, textAlign: "end" },
  notSentMark: { color: colors.destructive },
  // What to do about it, on one line whatever the words before it take;
  // on touch far enough apart for a finger each.
  together: {
    whiteSpace: "nowrap",
    "--tap-room-inline": `calc(${space["5"]} / 2)`,
  },
  between: { paddingInline: { default: 0, [media.pointerCoarse]: space["2"] } },
  // An action that is words in a line, not a button's shape beside it.
  inLine: {
    position: "relative",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: colors.foreground,
    font: "inherit",
    cursor: "pointer",
    textDecorationLine: {
      default: "none",
      ":hover": { default: null, [media.hover]: "underline" },
    },
    ":is([aria-disabled=true])": {
      color: colors.mutedForeground,
      cursor: "default",
      textDecorationLine: "none",
    },
  },
  // The files a question came with, over its words, at its end.
  files: {
    alignSelf: "flex-end",
    width: "100%",
    maxWidth: size.messageBubbleWidth,
  },
  // A loading pair: the person's question over Grasp's answer.
  pair: { display: "grid", gap: space["6"] },
  // The questions a stop withdrew, as far apart as rows of their own are
  // (MessageScrollerItem's room above and below each).
  unanswered: { display: "grid", gap: space["4"] },
  // In a chat with a Soul, a reaction stands half over its bubble, and a row
  // clips what sticks out of it: some of its room below goes above, and with
  // larger letters more, as the reaction grows with them.
  // Beside the head of whoever says it.
  said: {
    marginInlineStart: speaking.room,
    width: `calc(100% - ${speaking.room})`,
  },
  talk: {
    marginBlockStart: `calc(1.5rem - ${space["4"]})`,
    marginBlockEnd: `calc(-1 * ${space["2"]})`,
  },
  // Its press, over the first message, in the middle. Over its row's room
  // (MessageScrollerItem's padding), not in it: the press stands where it
  // did when the row had no box of its own.
  older: {
    display: "flex",
    justifyContent: "center",
    marginBlock: `calc(-1 * ${space["2"]})`,
  },
  // An answer's foot, as #2503's: its actions, then when it was given, on one line.
  // Small throughout, as the line over the answer is.
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    // Where a finger presses, no button's target reaches into the next.
    columnGap: { default: space["1"], [media.pointerCoarse]: space["3"] },
    rowGap: space["2"],
    minHeight: size.controlSm,
  },
  // How large what can be pressed at an answer's end is.
  small: {
    "--damsko-control-sm": size.controlXs,
    "--damsko-icon-sm": "0.875rem",
  },
  // As wide as its words; no room where the answer found no pages.
  pages: { display: { default: "flex", ":empty": "none" } },
  // When an answer was given, beside its actions.
  beside: { alignSelf: "center", marginInlineStart: space["2"] },
});

/** A text a tool call was given, by its field; an ellipsis while none has arrived. */
const fieldOf = (input: Record<string, unknown>, field: string): string => {
  const value = input[field];
  return typeof value === "string" ? value : "…";
};

/** What a web search looks for: one question, or the few it was split into. */
const queriesOf = (
  input: Record<string, unknown>
): readonly [string, ...string[]] => {
  const { queries } = input;
  const [first, ...others] = Array.isArray(queries)
    ? queries.filter(
        (query): query is string => typeof query === "string" && query !== ""
      )
    : [];
  return first === undefined ? [fieldOf(input, "query")] : [first, ...others];
};

/** The tools that change an App's definition. */
const definitionTools: ReadonlySet<string> = new Set(definitionToolNames);

/** The tools that read Grasp's docs. */
const docsTools: ReadonlySet<string> = new Set(["searchDocs", "readDocs"]);

/** The paths of the files a call writes (`files`, by path), as far as they came. */
const pathsOf = (input: Record<string, unknown>): string[] => {
  const { files } = input;
  return typeof files === "object" && files !== null ? Object.keys(files) : [];
};

/**
 * What a call of one of Grasp's tools did, in a line: in the past once it
 * is done, as it goes while it is written or runs.
 */
const useToolSummary = (): ((call: ChatToolCall, done: boolean) => string) => {
  const { t } = useLingui();
  /** What a `writeFile` call wrote: its file, or how many. */
  const wrote = (input: Record<string, unknown>, done: boolean): string => {
    const [file, ...others] = pathsOf(input);
    if (file !== undefined && others.length === 0) {
      return done ? t`Wrote ${file}` : t`Writing ${file}`;
    }
    const count = others.length + (file === undefined ? 0 : 1);
    return done
      ? t`${plural(count, { one: "Wrote # file", other: "Wrote # files" })}`
      : t`${plural(count, { one: "Writing # file", other: "Writing # files" })}`;
  };
  /** What a call of the docs' tools read: the docs Grasp's release ships. */
  const docsLineOf = ({ tool, input }: ChatToolCall, done: boolean): string => {
    if (tool === "searchDocs") {
      const query = fieldOf(input, "query");
      return done
        ? t`Searched the docs for ${query}`
        : t`Searching the docs for ${query}`;
    }
    const path = fieldOf(input, "path");
    return done ? t`Read ${path} in the docs` : t`Reading ${path} in the docs`;
  };
  /** What a search of the brain looked for. */
  const brainLineOf = (input: Record<string, unknown>, done: boolean) => {
    // The search Grasp makes before it answers names a `query`, the
    // question as asked (core's `recallStepOf`): said as such, not in the
    // person's words again.
    if (typeof input.query === "string" && !("question" in input)) {
      return done
        ? t`Searched the brain for your question`
        : t`Searching the brain for your question`;
    }
    // The model's own search; no words yet, the line goes without.
    const query =
      typeof input.question === "string" && input.question !== ""
        ? input.question
        : undefined;
    if (query === undefined) {
      return done ? t`Searched the brain` : t`Searching the brain`;
    }
    return done
      ? t`Searched the brain for ${query}`
      : t`Searching the brain for ${query}`;
  };
  /** What a call of a tool for Souls or for many files did, or one of a tool with no line. */
  const deskLineOf = ({ tool, input }: ChatToolCall, done: boolean): string => {
    switch (tool) {
      case "readAlone": {
        const { files } = input;
        const count = Array.isArray(files) ? files.length : 0;
        // Which files hasn't come yet, as the call is still written.
        if (count === 0) {
          return done
            ? t`Read files, each by itself`
            : t`Reading files, each by itself`;
        }
        return done
          ? plural(count, {
              one: "Read # file by itself",
              other: "Read # files, each by itself",
            })
          : plural(count, {
              one: "Reading # file by itself",
              other: "Reading # files, each by itself",
            });
      }
      case "askSoul": {
        const soul = fieldOf(input, "soul");
        return done ? t`Asked ${soul}` : t`Asking ${soul}`;
      }
      case "teammateDesk": {
        return done ? t`Checked drafts` : t`Checking drafts`;
      }
      case "teammateDraft": {
        return done ? t`Read a draft` : t`Reading a draft`;
      }
      case "listRoutines": {
        return done ? t`Checked routines` : t`Checking routines`;
      }
      case "answerBefore": {
        return done ? t`Read the last answer` : t`Reading the last answer`;
      }
      case "proposeRoutine": {
        return done ? t`Proposed a routine` : t`Proposing a routine`;
      }
      // A tool's own name is code: a person reads that a step was taken.
      default: {
        return done ? t`Took a step` : t`Taking a step`;
      }
    }
  };
  /** What a call of a tool that names nothing of its own did. */
  const plainLineOf = (call: ChatToolCall, done: boolean): string => {
    switch (call.tool) {
      case "teammateWrite": {
        return done ? t`Wrote the reply` : t`Writing the reply`;
      }
      case "editWorkflow": {
        return done ? t`Edited a workflow` : t`Editing a workflow`;
      }
      case "remember": {
        return done ? t`Saved to memory` : t`Saving to memory`;
      }
      case "proposeNote": {
        return done ? t`Asked what to keep` : t`Asking what to keep`;
      }
      case "connectionsList": {
        return done ? t`Checked connected apps` : t`Checking connected apps`;
      }
      case "connectionsSearch": {
        return done ? t`Searched connected apps` : t`Searching connected apps`;
      }
      case "connectionsDescribe": {
        return done ? t`Checked a connected app` : t`Checking a connected app`;
      }
      case "skillsRead": {
        return done ? t`Read a skill` : t`Reading a skill`;
      }
      case "openPage": {
        return done ? t`Read a web page` : t`Reading a web page`;
      }
      default: {
        return deskLineOf(call, done);
      }
    }
  };
  const lineOf = (call: ChatToolCall, done: boolean): string => {
    const { tool, input } = call;
    const name = fieldOf(input, "name");
    const path = fieldOf(input, "path");
    const text = fieldOf(input, "text");
    const binding = fieldOf(input, "binding");
    switch (tool) {
      case "createApp": {
        return done ? t`Created the app ${name}` : t`Creating the app ${name}`;
      }
      case "readFile": {
        return done ? t`Read ${path}` : t`Reading ${path}`;
      }
      case "writeFile": {
        return wrote(input, done);
      }
      case "editFile": {
        return done ? t`Edited ${path}` : t`Editing ${path}`;
      }
      case "searchFiles": {
        return done
          ? t`Searched the app's files for ${text}`
          : t`Searching the app's files for ${text}`;
      }
      case "webSearch": {
        const query = formatList(queriesOf(input));
        return done
          ? t`Searched the web for ${query}`
          : t`Searching the web for ${query}`;
      }
      case "searchBrain": {
        return brainLineOf(input, done);
      }
      case "requestConnection": {
        return done
          ? t`Asked to connect ${binding}`
          : t`Asking to connect ${binding}`;
      }
      case "proposeAddMcp": {
        return done
          ? t`Prepared custom MCP ${name}`
          : t`Preparing custom MCP ${name}`;
      }
      case "proposeConnectApp": {
        const app = fieldOf(input, "app");
        return done
          ? t`Checked ${app} in the catalog`
          : t`Checking ${app} in the catalog`;
      }
      default: {
        return plainLineOf(call, done);
      }
    }
  };

  return (call, done) => {
    if (docsTools.has(call.tool)) {
      return docsLineOf(call, done);
    }
    if (!definitionTools.has(call.tool)) {
      return lineOf(call, done);
    }
    return done
      ? t`Changed the app's definition`
      : t`Changing the app's definition`;
  };
};

/** What a reply took steps with: its tool calls and its code, as stored or being written. */
type Stepped = Pick<ChatPartial, "code" | "tools">;

/** One step of an answer, in the order the response made it. */
type StepOf =
  | { kind: "tool"; call: ChatToolCall }
  | { kind: "code"; code: ChatCode };

/** A response's steps in the order it made them: the calls of its tools before each code step, then those after its last. */
const stepsOf = (reply: Stepped): StepOf[] =>
  [...reply.code, undefined].flatMap((code, before) => [
    ...reply.tools
      .filter(({ codeBefore }) =>
        code === undefined ? codeBefore >= before : codeBefore === before
      )
      .map((call): StepOf => ({ kind: "tool", call })),
    ...(code === undefined ? [] : [{ kind: "code" as const, code }]),
  ]);

/** `call` as it went out: of a web search, not what Grasp kept back of it. */
const sentOf = (call: ChatToolCall, result: Result | undefined): ChatToolCall =>
  result?.webQueries === undefined
    ? call
    : { ...call, input: { ...call.input, queries: result.webQueries } };

/** What the steps of a turn need to know of where the turn is. */
interface StepContext {
  results: ReadonlyMap<string, Result>;
  /** The connections' names, by ID, which name where a step read from. */
  sourceNames: ReadonlyMap<string, SourceName>;
  recovered: ReadonlySet<string>;
  /**
   * The steps that hold a change for the person, by their call's ID, each
   * as that stands in connect's record (`HeldStatus`).
   */
  held: ReadonlyMap<string, HeldStatus>;
  /** The calls of the chat's code, oldest first, each under the code step that made it. */
  tools: readonly ChatToolEvent[];
  /** How far the call that reads many files now is (`ChatUpdate.reading`). */
  reading: ChatReading | undefined;
  /** Whether the agent is working on the chat now. */
  running: boolean;
}

/** What kind of step each of Grasp's tools is, for its mark; any other is a tool. */
const toolKinds: Readonly<Record<string, StepKind>> = {
  readFile: "read",
  readDocs: "read",
  writeFile: "write",
  editFile: "write",
  createApp: "write",
  editWorkflow: "write",
  remember: "remember",
  requestConnection: "connect",
  connectionsList: "connect",
  connectionsSearch: "connect",
  connectionsDescribe: "connect",
  skillsRead: "read",
  teammateDesk: "read",
  teammateDraft: "read",
  teammateWrite: "write",
  listRoutines: "read",
  answerBefore: "read",
  proposeRoutine: "write",
  proposeNote: "write",
  proposeAddMcp: "connect",
  proposeConnectApp: "connect",
  searchFiles: "search",
  searchBrain: "search",
  webSearch: "search",
  openPage: "read",
  searchDocs: "search",
};

/**
 * How each call of the chat's code ended, as its line says it. A held call
 * (`pending`) is recorded once, as it was held, and never again as it is
 * decided: while its step holds it, it stands as connect's record says
 * (`held`: waiting for the person, being sent, decided), and is done with
 * once the step no longer does.
 */
const callStatusOf = (
  outcome: ChatToolEvent["outcome"],
  held: HeldStatus | undefined
): StepStatus => {
  if (outcome === "pending") {
    return held ?? "done";
  }
  return outcome === "ok" ? "done" : outcome;
};

/** What kind of step each of the code's APIs is, for its mark; any other is a tool. */
const apiKinds: Readonly<Record<string, StepKind>> = {
  connections: "connect",
  brain: "search",
  chat: "read",
};

/**
 * A call of the chat's code, as a step under the code step that made it:
 * what it used, by its API, in plain words; what core recorded of it
 * (identifiers and counts, never content) as its data.
 */
const useCallStep = (): ((
  call: ChatToolEvent,
  held: HeldStatus | undefined,
  sourceNames: ReadonlyMap<string, SourceName>
) => AnswerStep) => {
  const { t } = useLingui();
  const wordsOf = (api: string): string => {
    switch (api) {
      case "connections": {
        return t`Used a connection`;
      }
      case "brain": {
        return t`Looked in the brain`;
      }
      case "chat": {
        return t`Looked at this chat`;
      }
      case "apps": {
        return t`Used an app`;
      }
      case "workflows": {
        return t`Used a workflow`;
      }
      default: {
        return t`Took a step`;
      }
    }
  };
  /**
   * A connection's call, by the name the person knows the connection by:
   * "Used Outlook" (`summary.connectionId`, whatever the code named it by).
   */
  const usedOf = (
    summary: ChatToolEvent["summary"],
    sourceNames: ReadonlyMap<string, SourceName>
  ): string | undefined => {
    const connectionId = summary.connectionId ?? summary.connection;
    const name =
      typeof connectionId === "string"
        ? sourceNames.get(connectionId)?.name
        : undefined;
    return name === undefined
      ? undefined
      : t({
          message: `Used ${name}`,
          comment:
            "A step of Grasp's code that used one of the person's connections, by its name: Used Outlook.",
        });
  };
  return ({ id, method, summary, outcome }, held, sourceNames) => {
    const [api] = method.split(".");
    const words =
      (api === "connections" ? usedOf(summary, sourceNames) : undefined) ??
      wordsOf(api ?? "");
    const connection = summary.connectionId ?? summary.connection;
    return {
      ...(api === "connections"
        ? {
            connection: typeof connection === "string" ? connection : "",
            action: actionName(summary.action),
          }
        : {}),
      id: `call-${id}`,
      kind: (api === undefined ? undefined : apiKinds[api]) ?? "tool",
      label: words,
      active: words,
      status: callStatusOf(outcome, held),
      from: "tool",
      result: undefined,
      calls: [],
    };
  };
};

/** An answer's steps, from what it called and ran: each reply's own, in order. */
const useAnswerSteps = (): ((
  replies: readonly Stepped[],
  writing: readonly boolean[],
  context: StepContext
) => AnswerStep[][]) => {
  const { t } = useLingui();
  const summary = useToolSummary();
  const callStep = useCallStep();
  /** What a call says as it runs: how far it is, where it tells. */
  const goingOf = (
    call: ChatToolCall,
    reading: ChatReading | undefined
  ): string => {
    if (reading?.callId !== call.callId) {
      return summary(call, false);
    }
    const { read, of: count } = reading;
    return t`${read} of ${count} files read`;
  };
  /** The line over the answer names a search by its first question; its step, by all of them. */
  const searching = (input: Record<string, unknown>): string => {
    const [query] = queriesOf(input);
    return t`Searching the web for ${query}`;
  };
  return (replies, writing, context) =>
    replies.map((reply, at) =>
      stepsOf(reply)
        .filter((step) => step.kind === "code" || visibleTool(step.call))
        .map((step): AnswerStep => {
          const callId =
            step.kind === "tool" ? step.call.callId : step.code.callId;
          const result = context.results.get(callId);
          const status = stepStatusOf({
            result,
            writing: writing[at] ?? false,
            running: context.running,
            recovered: context.recovered.has(callId),
            held: context.held.get(callId),
          });
          // A step that never finished reads as it went: "Searching the brain",
          // stopped; one that failed or waits for the person, as what it did.
          const finished =
            stepFinished(status) || status === "failed" || status === "waiting";
          if (step.kind === "tool") {
            const call = sentOf(step.call, result);
            const going = goingOf(call, context.reading);
            return {
              id: callId,
              ...((step.call.tool === "connectionsSearch" ||
                step.call.tool === "connectionsDescribe") &&
              typeof step.call.input.connection === "string"
                ? { connection: step.call.input.connection }
                : {}),
              kind: toolKinds[step.call.tool] ?? "tool",
              label: finished ? summary(call, true) : going,
              active: going,
              ...(step.call.tool === "webSearch"
                ? { now: searching(step.call.input) }
                : {}),
              status,
              from: "tool",
              result: step.call.tool.startsWith("connections")
                ? undefined
                : result?.text,
              asked: soulAskedOf(step.call.tool, result),
              calls: [],
            };
          }
          // What the script does, in the model's words for the person; a
          // step without them says what it is.
          const said = step.code.description.trim();
          const running = said === "" ? t`Running a code step` : said;
          const ran = said === "" ? t`Ran a code step` : said;
          return {
            id: callId,
            kind: "code",
            label: finished ? ran : running,
            active: status === "writing" ? t`Writing a code step` : running,
            status,
            from: "code",
            result: result?.text,
            calls: context.tools
              .filter((call) => call.callId === callId)
              .map((call) =>
                callStep(call, context.held.get(callId), context.sourceNames)
              ),
          };
        })
    );
};

/** What Grasp does while it works on a question, said as the line over its answer. */
const useWorkingLabel = (): ((
  doing: WorkState,
  file: string | undefined,
  checking: boolean,
  modelWait: ModelWait | null
) => string) => {
  const { t } = useLingui();
  return (doing, file, checking, modelWait) => {
    if (checking) {
      return t({
        message: "Checking the app…",
        comment:
          "Grasp checks the App it changed (its types, lint and preview) before its turn ends.",
      });
    }
    if (modelWait?.kind === "rate_limited") {
      const time = formatDuration(modelWait.seconds * 1000, "narrow");
      return t({
        message: `Your AI provider is busy. Trying again in ${time}.`,
        comment:
          "The AI provider asked Grasp to wait before asking again (its rate limit); Grasp waits, then asks again by itself. {time} is how long, written short (12s, 2m).",
      });
    }
    if (modelWait?.kind === "fallback") {
      const model = modelName(modelWait.model);
      return t({
        message: `Answering with ${model} instead.`,
        comment:
          "The chosen model couldn't take the question (its provider refused or was busy), so another of the organization's models answers it; {model} is that model's name.",
      });
    }
    if (file !== undefined) {
      return t({
        message: `Reading ${file}`,
        comment: "Grasp reads a file the person attached; {file} is its name.",
      });
    }
    return {
      reading: t`Reading the workspace`,
      thinking: t`Thinking`,
      writing: t`Writing`,
      working: t`Working on it`,
    }[doing];
  };
};

/**
 * The codes that mean no model can be reached until an AI provider is
 * connected: models not set up at all, or none connected yet.
 */
const needsProvider: ReadonlySet<unknown> = new Set([
  "model.no_provider",
  "model.unconfigured",
]);

/** The failures an admin mends under AI providers: a new key, or a provider of the company's own. */
const mendedByAdmins: ReadonlySet<unknown> = new Set([
  "model.provider_key_failed",
  "model.grasp_limit_reached",
]);

/** What the questions a reply asked were about, in a line, among the answer's steps. */
const useAskedWords = (): ((asked: ChatAsked) => string) => {
  const { t } = useLingui();
  return (asked) => {
    const topics = asked.questions.flatMap((item) =>
      item.kind === "choice" ? (item.header ?? []) : item.label
    );
    const count = asked.questions.length;
    const list = formatList(topics);
    return topics.length === count
      ? t`Asked you about ${list}`
      : t`${plural(count, { one: "Asked you a question", other: "Asked you # questions" })}`;
  };
};

/** One answer of Grasp's in the thread: what it stood on while it worked. */
interface AnswerTurn {
  kind: "answer";
  id: string;
  /** Its stored replies, oldest first. */
  replies: Answer[];
  /** What their steps gave back, and no other answer's: a later one may use a call's ID again. */
  results: Result[];
  /** The reply being written, once it shows something. */
  partial: ChatPartial | null;
  /** Grasp works on this answer now. */
  live: boolean;
  /** What it answers, in the person's own words, while Grasp works on it. */
  question?: string | undefined;
  /**
   * It answers a question asked again (`asksAgain`), which has no row of
   * its own: it is where the thread goes, as a question's row is.
   */
  again?: true;
  /** It has a reply further up written again: that one's card stands here now, and nowhere else. */
  rewrites?: true;
  /**
   * What waits for the person (`ChatThread`'s `forYou`), when this answer
   * is the thread's last: in the answer, a block of it like its words, at
   * the answer's own rhythm, not a row's room and its unseen actions away.
   */
  forYou?: ReactNode;
}

/** One row of the thread. */
type Row =
  | {
      kind: "question";
      id: string;
      message: Asked;
      asked: Answer["asked"];
      /** Asked after the step whose change waits: answered once it is decided. */
      waits?: boolean;
    }
  | {
      kind: "pending";
      id: string;
      question: PendingQuestion;
      /** The questions it answers, so it reads as core's copy of it will. */
      asked: Answer["asked"];
      /** Core didn't take it: why, and what the person can do. */
      unsent?: Unsent;
    }
  | AnswerTurn
  | {
      /**
       * The questions a stop withdrew before they were asked,
       * oldest first: part of that stop, so one block under it, never
       * taken for a question of a turn.
       */
      kind: "unanswered";
      id: string;
      messages: Unanswered[];
    }
  | { kind: "after"; id: string; children: ReactNode }
  | {
      kind: "queued";
      id: string;
      message: {
        text: string;
        mentions?: readonly ShownMention[];
        files?: readonly CardFile[];
      };
      /** Only on the newest: has Grasp take them all now. */
      onSendNow: (() => void) | undefined;
      /** A change waits for the person: it is answered once they decide. */
      waits: boolean;
    };

/**
 * A question's row ID: the key the page sent it with, where it has one,
 * so the question drawn as it was sent (`pendingRowId`) and core's copy
 * are one row, never drawn twice nor moved. A key a question before it
 * took already (`used`: core forgets a key after a day, and the page may
 * send it again) gives way to its ID, so no two rows share one.
 */
const questionRowId = (
  key: string | undefined,
  id: number,
  used: Set<string>
): string => {
  if (key === undefined || used.has(key)) {
    return `q${id}`;
  }
  used.add(key);
  return `q:${key}`;
};

/** The row ID of the question on its way: the one core's copy takes. */
const pendingRowId = (question: PendingQuestion): string => `q:${question.key}`;

/**
 * The row ID of a question queued behind the answer: its key's, as
 * `pendingRowId`, so core's copy takes the place of the one on its way.
 */
const queuedRowId = (key: string): string => `queued:${key}`;

/**
 * The row ID of a question core has no copy of yet: its own, or the queue's
 * where it was sent while Grasp answered. The same whether it is on its way
 * or not sent, so its row stays put as it fails.
 */
const ownRowId = (question: PendingQuestion): string =>
  question.queues ? queuedRowId(question.key) : pendingRowId(question);

/** The row ID of the question on its way as it goes into the thread; none for one that stands there already. */
const flyingRowId = (
  question: PendingQuestion | undefined
): string | undefined =>
  question === undefined || question.again === true
    ? undefined
    : ownRowId(question);

/**
 * An answer's row ID: after the question it answers, and how many answers
 * came before it there; never its first reply's, so the row Grasp works in
 * stays the same row once that reply is kept.
 */
const answerRowId = (question: string, answers: number): string =>
  `${question}a${answers + 1}`;

/**
 * How many answer rows follow the last question in `rows`, and that
 * question's row ID ("" before any question).
 */
const lastAsked = (rows: readonly Row[]): { id: string; answers: number } => {
  const at = rows.findLastIndex(({ kind }) => kind === "question");
  return {
    id: rows[at]?.id ?? "",
    answers: rows.slice(at + 1).filter(({ kind }) => kind === "answer").length,
  };
};

/**
 * Whether `message` asks again what was asked last, after it was stopped
 * or failed (Try again, Ask again, or the same words sent again): the
 * question it repeats is the last one, nothing after it was answered to
 * the end, and it carries nothing of its own to show (files, a Build it).
 * Until core marks a retry itself, the words say it. The one rule for a
 * question core has and one on its way (`withLast`), so a retry never
 * shows a second bubble, not even for a moment.
 */
const asksAgain = (
  rows: readonly Row[],
  message: Pick<Asked, "text" | "built"> & { files?: readonly unknown[] }
): boolean => {
  const at = rows.findLastIndex(({ kind }) => kind === "question");
  const asked = rows[at];
  return (
    asked?.kind === "question" &&
    asked.message.text === message.text &&
    (message.files ?? []).length === 0 &&
    message.built === undefined &&
    rows
      .slice(at + 1)
      .every(
        (row) =>
          row.kind === "answer" &&
          ["cancelled", "failed"].includes(row.replies.at(-1)?.end ?? "")
      )
  );
};

/**
 * An answer's row: live for the one Grasp works on now, and marked when
 * it answers a question asked again.
 */
const answerRow = (
  id: string,
  replies: Answer[],
  partial: ChatPartial | null,
  again: boolean,
  live = false
): AnswerTurn => ({
  kind: "answer",
  id,
  replies,
  results: [],
  partial,
  live,
  ...(again ? { again: true as const } : {}),
});

/**
 * `message` as the thread draws it: without the questions (`askedOf`), the
 * plan (`plannedOf`) or the Soul (`soulOf`) the tool didn't take, which asked
 * and proposed nothing. Any other is the message itself, which the rows
 * find again by it.
 */
const withoutRefused = (
  message: Answer,
  messages: readonly ChatMessage[]
): Answer => {
  const asked = askedOf(message, messages);
  const planned = plannedOf(message, messages);
  const soul = soulOf(message, messages);
  if (
    asked === message.asked &&
    planned === message.planned &&
    soul === message.soul
  ) {
    return message;
  }
  const { asked: _asked, planned: _planned, soul: _soul, ...reply } = message;
  return {
    ...reply,
    ...(asked === undefined ? {} : { asked }),
    ...(planned === undefined ? {} : { planned }),
    ...(soul === undefined ? {} : { soul }),
  };
};

/**
 * Takes the questions a stop withdrew off the end of `rows`, where they
 * end it, to put back once a reply is in: they stay under the stop's
 * answer, whichever entry pi kept first.
 */
const withdrawnOff = (rows: Row[]): Row[] =>
  rows.at(-1)?.kind === "unanswered" ? rows.splice(-1) : [];

/** `rows` with `message`, a question a stop withdrew: in the block that ends them, else a block of its own. */
const addWithdrawn = (rows: Row[], message: Unanswered): void => {
  const last = rows.at(-1);
  if (last?.kind === "unanswered") {
    last.messages.push(message);
  } else {
    rows.push({
      kind: "unanswered",
      id: `u${message.id}`,
      messages: [message],
    });
  }
};

/**
 * `rows` with `reply`: joined to the answer that ends them, else an answer
 * of its own (`again`: to a question asked again); over the questions a
 * stop withdrew that end them (`withdrawnOff`). Returns that answer.
 */
const addReply = (rows: Row[], reply: Answer, again: boolean): AnswerTurn => {
  const withdrawn = withdrawnOff(rows);
  let answer = rows.at(-1);
  if (!again && answer?.kind === "answer") {
    answer.replies.push(reply);
  } else {
    const question = lastAsked(rows);
    answer = answerRow(
      answerRowId(question.id, question.answers),
      [reply],
      null,
      again
    );
    rows.push(answer);
  }
  rows.push(...withdrawn);
  return answer;
};

/** The person's own words in a question: without what they quote, and its files. */
const wordsAsked = ({
  text,
  files,
}: {
  text: string;
  files?: readonly CardFile[] | undefined;
}): string => bubbleText(quoteOf(text).words, files);

/**
 * The thread's rows: each question, then its replies as one answer. A
 * question asked again after it was stopped or failed is drawn once, as the
 * references draw a retry: its new answer follows the one that stopped,
 * under it. The questions a stop withdrew, one block under the stop's
 * answer. With whether the last question was asked again (`again`) and has
 * no reply yet.
 */
const rowsOf = (
  messages: readonly ChatMessage[]
): { rows: readonly Row[]; again: boolean } => {
  const rows: Row[] = [];
  // Asked again: its answer starts a row of its own, never joined to the
  // answer that stopped.
  let again = false;
  // The answer whose steps' results come now: none from a question on until
  // its first reply, so no result joins the answer before it.
  let answering: AnswerTurn | undefined;
  const keys = new Set<string>();
  // A reply changed since stands under the answer that changed it, once.
  const replied = new Map(
    messages.flatMap((message) =>
      message.role === "result" && typeof message.reply?.draftId === "string"
        ? [[message.reply.draftId, message.id] as const]
        : []
    )
  );
  const moved = new Set<number>();
  for (const message of messages) {
    if (message.role === "user") {
      answering = undefined;
    }
    if (message.role === "result") {
      const { reply, ...result } = message;
      const at = replied.get(reply?.draftId ?? "") ?? message.id;
      answering?.results.push(at === message.id ? message : result);
      if (at !== message.id) {
        moved.add(at);
      } else if (answering !== undefined && moved.has(at)) {
        answering.rewrites = true;
      }
    } else if (message.role === "unanswered") {
      addWithdrawn(rows, message);
    } else if (message.role === "user" && asksAgain(rows, message)) {
      again = true;
    } else if (message.role === "user") {
      again = false;
      const before = rows.at(-1);
      rows.push({
        kind: "question",
        id: questionRowId(message.key, message.id, keys),
        message,
        asked:
          before?.kind === "answer" ? before.replies.at(-1)?.asked : undefined,
      });
    } else if (message.role === "assistant") {
      answering = addReply(rows, withoutRefused(message, messages), again);
      again = false;
    }
  }
  return { rows, again };
};

/**
 * The draft of the last reply a Soul wrote here, while something the person
 * asked isn't answered yet: only that one can be changed from the chat, and
 * until then nobody knows whether it will be.
 */
const askedOver = (
  messages: readonly ChatMessage[],
  running: boolean,
  pending: PendingQuestion | undefined,
  queued: readonly ChatQueued[]
): string | undefined =>
  running || pending !== undefined || queued.length > 0
    ? messages
        .flatMap((message) =>
          message.role === "result" ? [message.reply?.draftId] : []
        )
        .findLast((draftId) => typeof draftId === "string")
    : undefined;

/**
 * `said`, the thread's rows, while Grasp works on the last question: its
 * answer goes on, or begins, the reply being written (`partial`) joined to
 * it. Every other row is the very one it was.
 */
const withLive = (
  { rows: said, again }: ReturnType<typeof rowsOf>,
  messages: readonly ChatMessage[],
  partial: ChatPartial | null
): Row[] => {
  const rows = [...said];
  const withdrawn = withdrawnOff(rows);
  const last = rows.at(-1);
  const message = messages.findLast((each) => each.role === "user");
  const question = message === undefined ? undefined : wordsAsked(message);
  if (!again && last?.kind === "answer") {
    rows.splice(-1, 1, { ...last, partial, live: true, question });
  } else {
    const asked = lastAsked(rows);
    rows.push({
      ...answerRow(
        answerRowId(asked.id, asked.answers),
        [],
        partial,
        again,
        true
      ),
      question,
    });
  }
  rows.push(...withdrawn);
  return rows;
};

/**
 * Where Grasp stands on the last question: the answer being written,
 * once it shows its first thoughts, words or code; and what it does on it
 * while it works.
 */
const progressOf = (
  turns: readonly Turn[],
  partial: ChatPartial | null,
  running: boolean
): {
  shown: ChatPartial | null;
  doing: WorkState | undefined;
  /** The code step being written or run: the newest answer's last. */
  step: ChatCode | undefined;
} => {
  const shown =
    partial !== null &&
    (partial.text.trim() !== "" ||
      partial.code.length > 0 ||
      partial.tools.length > 0 ||
      partial.reasoning.trim() !== "")
      ? partial
      : null;
  const current = running ? turns.at(-1) : undefined;
  const replies = current?.replies ?? [];
  const ran = new Set(current?.results.map(({ callId }) => callId));
  return {
    shown,
    doing: running
      ? signOf({ partial: shown, replies, ran: (id) => ran.has(id) })
      : undefined,
    step: (shown ?? replies.at(-1))?.code.at(-1),
  };
};

/**
 * The last answer, whether it answers the last question, and whether it
 * failed doing so: "Ask again" asks that question, only under the answer
 * to it, never under an earlier one when a later question stopped
 * unanswered; Continue goes under it once it failed.
 */
const lastAnswerOf = (
  messages: readonly ChatMessage[]
): {
  lastAnswer: Answer | undefined;
  answersLast: boolean;
  lastFailed: boolean;
} => {
  const lastAnswer = messages.findLast(
    (message): message is Answer => message.role === "assistant"
  );
  const answersLast =
    lastAnswer !== undefined &&
    messages.findLastIndex(({ role }) => role === "user") <
      messages.indexOf(lastAnswer);
  return {
    lastAnswer,
    answersLast,
    lastFailed: answersLast && lastAnswer.end === "failed",
  };
};

/**
 * What the thread shows after its messages (`children`), with Continue
 * first for a turn cut off (`onContinue`), and why, where core said (`why`).
 */
const withCutOff = (
  children: ReactNode,
  onContinue: (() => void) | undefined,
  why: string | undefined
): ReactNode =>
  onContinue === undefined ? (
    children
  ) : (
    <>
      <CutOff onContinue={onContinue} why={why} />
      {children}
    </>
  );

/** The exact local date and time are available on hover, focus and press. */
const SentAt = ({ at, style }: { at: string; style?: LayoutStyle }) => {
  const { i18n } = useLingui();
  const today = useToday();
  const label = messageTime(at, i18n.locale, today);
  // In a chat with a Soul, the time stands over a group of messages.
  const talks = use(TalkContext) !== undefined;
  if (label === "" || talks) {
    return null;
  }
  return (
    <MessageFooter style={style}>
      <Tooltip toggleable>
        <TooltipTrigger asChild tabIndex={0}>
          <time dateTime={at} {...stylex.props(focusRingText)}>
            {label}
          </time>
        </TooltipTrigger>
        <TooltipContent>{formatDateTime(at)}</TooltipContent>
      </Tooltip>
    </MessageFooter>
  );
};

/**
 * What a question asked or queued while a change waits for the person
 * says under it: Grasp answers it once they decide on the change.
 */
const AnsweredOnceDecided = () => (
  <Text color="muted" size="xs">
    <Trans>This is answered once you decide on the change.</Trans>
  </Text>
);

const QuestionFiles = ({
  chatId,
  files,
}: {
  chatId: string;
  files: readonly CardFile[] | undefined;
}) =>
  files === undefined || files.length === 0 ? null : (
    <div {...stylex.props(styles.files)}>
      <FileCards chatId={chatId} files={files} />
    </div>
  );

/**
 * Under a question core didn't take, where its state always stands: one
 * quiet line of words, that it wasn't sent and why, then the two things to
 * do about it, as words in that line.
 */
const NotSent = ({ why, busy, onRetry, onEdit }: Unsent) => (
  <div {...stylex.props(styles.standing, styles.notSent)}>
    <Text color="muted" size="xs">
      <Trans>
        <span {...stylex.props(styles.notSentMark)}>Not sent.</span> {why}
      </Trans>{" "}
      <span {...stylex.props(styles.together)}>
        {onRetry === undefined ? null : (
          <>
            <StarterTip reason={busy}>
              <button
                type="button"
                onClick={busy === undefined ? onRetry : undefined}
                {...stylex.props(styles.inLine, focusRingText)}
              >
                <span aria-hidden="true" {...stylex.props(tapTarget)} />
                <Trans>Try again</Trans>
              </button>
            </StarterTip>
            <span aria-hidden="true" {...stylex.props(styles.between)}>
              {" · "}
            </span>
          </>
        )}
        <button
          type="button"
          onClick={onEdit}
          {...stylex.props(styles.inLine, focusRingText)}
        >
          <span aria-hidden="true" {...stylex.props(tapTarget)} />
          <Trans>Edit</Trans>
        </button>
      </span>
    </Text>
  </div>
);

/**
 * What the person asked, in their bubble: their answers to the agent's
 * questions (`asked`, the reply before it) as each question and its
 * answer; anything else as they wrote it. One asked after the step whose
 * change waits (`waits`) says it is answered once they decide. One sent
 * while Grasp worked that a stop withdrew before it was asked (`unanswered`) says it wasn't answered.
 * One another chat of theirs asked (`fromChat`) says so over it.
 */
const Question = ({
  chatId,
  message,
  asked,
  waits = false,
  unanswered = false,
  unsent,
}: {
  chatId: string;
  message: {
    text: string;
    mentions?: readonly ShownMention[];
    files?: readonly CardFile[];
    fromChat?: true;
    at: string;
  };
  asked: Answer["asked"];
  waits?: boolean;
  unanswered?: boolean;
  /** Core didn't take it. */
  unsent?: Unsent | undefined;
}) => {
  const answered =
    asked === undefined ? undefined : answeredOf(asked, message.text);
  const { quote, words } = quoteOf(message.text);
  const visible = bubbleText(words, message.files);
  const talks = use(TalkContext) !== undefined;
  const said =
    answered === undefined ? (
      <MentionText text={visible} mentions={message.mentions} />
    ) : (
      <dl {...stylex.props(styles.answered)}>
        {answered.map(({ question, answer }) => (
          <div key={question} {...stylex.props(styles.answeredPair)}>
            <dt>
              <Text color="muted" size="sm">
                {question}
              </Text>
            </dt>
            <dd {...stylex.props(styles.flat)}>{answer}</dd>
          </div>
        ))}
      </dl>
    );
  return (
    <Message align="end" style={talks && styles.talk}>
      <MessageContent>
        <QuestionFiles chatId={chatId} files={message.files} />
        {quote === undefined ? null : <QuotedOver quote={quote} />}
        {message.fromChat === true ? (
          <div {...stylex.props(styles.standing)}>
            <Text color="muted" size="xs">
              <Trans>Asked from another chat</Trans>
            </Text>
          </div>
        ) : null}
        {visible === "" ? <SentAt at={message.at} /> : null}
        {visible !== "" && talks ? (
          <TalkBubble actions={{ copyText: visible }} own>
            <LongWords text={visible}>{said}</LongWords>
          </TalkBubble>
        ) : null}
        {visible === "" || talks ? null : (
          <Bubble align="end" variant="tinted" style={styles.question}>
            <BubbleContent>{said}</BubbleContent>
            <SentAt at={message.at} style={styles.sentAt} />
          </Bubble>
        )}
        {waits || unanswered ? (
          <div {...stylex.props(styles.standing)}>
            {waits ? <AnsweredOnceDecided /> : null}
            {unanswered ? (
              <Text color="muted" size="xs">
                <Trans>Not answered</Trans>
              </Text>
            ) : null}
          </div>
        ) : null}
        {unsent === undefined ? null : <NotSent {...unsent} />}
      </MessageContent>
    </Message>
  );
};

/** Like a timestamp, Queued shows beside the bubble. The action or decision stays in view. */
const QueuedQuestion = ({
  chatId,
  row: {
    message: { text, mentions, files },
    onSendNow,
    waits,
  },
  style,
}: {
  chatId: string;
  row: Extract<Row, { kind: "queued" }>;
  style: LayoutStyle;
}) => {
  const words = bubbleText(quoteOf(text).words, files);
  return (
    <Message align="end" style={style}>
      <MessageContent>
        <QuestionFiles chatId={chatId} files={files} />
        <div {...stylex.props(styles.queuedLine)}>
          {words !== "" && (
            <Bubble align="end" variant="outline">
              <BubbleContent>
                <MentionText text={words} mentions={mentions} />
              </BubbleContent>
            </Bubble>
          )}
          <MessageFooter style={styles.queuedLabel}>
            <Trans>Queued</Trans>
          </MessageFooter>
        </div>
        {waits ? (
          <div {...stylex.props(styles.standing)}>
            <AnsweredOnceDecided />
          </div>
        ) : null}
        {onSendNow === undefined ? null : (
          <Button onClick={onSendNow} size="xs" variant="ghost">
            <Trans>Send now</Trans>
          </Button>
        )}
      </MessageContent>
    </Message>
  );
};

/** Everything an answer is drawn from, beyond its own replies. */
interface AnswerContext extends StepContext {
  chatId: string;
  /** The Soul that answers; none where Grasp does. */
  soul: ThreadSoul | undefined;
  /** Whether the chat is with a Soul, known from its ID before the Soul is read. */
  withSoul: boolean;
  /** Hears what the Soul does now, for its own line (soul-line.tsx). */
  onWorks: (words?: string | null) => void;
  /** Nothing was asked since: its Soul's line is free for the reply it has written. */
  isNewest: boolean;
  /** Only pure thought rotates through placeholder words. */
  thinkingOnly: boolean;
  /** Nothing of the answer has come yet: what was asked is all there is to say. */
  opening: boolean;
  /** What the line over it says while Grasp works on it. */
  workingLabel: string;
  /** Grasp checks the drafts it wrote, past its answer. */
  checking: boolean;
  /** The last message before the turn that runs (`ChatView.ranAfter`). */
  ranAfter: number | undefined;
  /**
   * The model's request waits (its provider's rate limit, another model
   * answering instead): the line says so, not what Grasp does.
   */
  modelWaits: boolean;
  /** How long Grasp worked on each question, in milliseconds, by the ID of its first reply. */
  worked: ReadonlyMap<number, number>;
  /** Asks the last question again: offered under its answer only. */
  onRetry: (() => void) | undefined;
  /**
   * Picks the last turn up where it was cut off: offered under the answer
   * to the last question only, when it failed.
   */
  onContinue: (() => void) | undefined;
  /** The box shows how hard the model thinks, to choose a lower level. */
  thinkingControl: boolean;
  /** The chat has ended: a reaction to its answers only shows. */
  readOnly: boolean | undefined;
  /** Its thinking as a small picture, where it showed one. */
  card: ReactNode;
  build: ThreadBuild | undefined;
  /** The plan waiting for the person, by its call. */
  waiting: string | undefined;
  /** The Soul waiting for the person's yes, by the message that proposed it. */
  soulWaiting: number | undefined;
  /** The draft that what the person just asked may change (`askedOver`). */
  replyAsked: string | undefined;
  /** What Build it made of each plan, by the call that proposed it. */
  built: ReadonlyMap<string, ChatBuilt>;
  /** What an App's plan cards do, in its chat; none elsewhere. */
  appPlan: ThreadAppPlan | undefined;
  /** What the chat read, under its words: the last answer's alone, once it is done. */
  sources: ReactNode;
  /** What the Soul's last answer asks the person, while it waits for them. */
  asking: SoulAsking | undefined;
}

/** What the thread gives an answer's row, which adds what is the row's own. */
type RowContext = Omit<AnswerContext, "card" | "results" | "running">;

/** What follows a stored reply: the plan, App plan, Soul or connector cards it proposed. */
const AnswerAfter = ({
  reply,
  context,
}: {
  reply: Answer;
  context: AnswerContext;
}) => {
  const proposals = reply.tools.flatMap(({ callId }) => {
    const proposal = context.results.get(callId)?.connectorProposal;
    return proposal === undefined ? [] : [{ callId, proposal }];
  });
  const notes = reply.tools.flatMap(({ callId }) => {
    const note = context.results.get(callId)?.note;
    return note === undefined ? [] : [{ callId, note }];
  });
  const { appPlan } = reply;
  if (
    reply.secretRequest === undefined &&
    reply.planned === undefined &&
    reply.soul === undefined &&
    appPlan === undefined &&
    proposals.length === 0 &&
    notes.length === 0
  ) {
    return null;
  }
  return (
    <MessageAfter>
      {reply.secretRequest === undefined ? null : (
        <SecretRequestCard
          key={reply.secretRequest.callId}
          chatId={context.chatId}
          request={reply.secretRequest}
        />
      )}
      {appPlan === undefined ? null : (
        <AppPlanCard actions={context.appPlan} plan={appPlan} />
      )}
      {proposals.map(({ callId, proposal }) => (
        <ConnectorProposalCard key={callId} proposal={proposal} />
      ))}
      {notes.map(({ callId, note }) => (
        <NoteCard key={callId} note={note} />
      ))}
      {reply.planned === undefined ? null : (
        <ThreadPlan
          build={context.build}
          built={context.built.get(reply.planned.callId)}
          chatId={context.chatId}
          plan={reply.planned}
          waiting={context.waiting === reply.planned.callId}
        />
      )}
      {reply.soul === undefined ? null : (
        <SoulCard
          chatId={context.chatId}
          messageId={reply.id}
          soul={reply.soul}
          waiting={context.soulWaiting === reply.id}
        />
      )}
    </MessageAfter>
  );
};

/**
 * How long the model thought for an answer, all its replies' together and
 * the one being written so far; none for one that didn't think.
 */
const thoughtMsOf = (
  replies: readonly Answer[],
  partial: ChatPartial | null
): number | undefined => {
  const times = [
    ...replies.map(({ reasoning }) => reasoning?.ms),
    partial?.thinkingMs,
  ].filter((ms) => typeof ms === "number");
  return times.length === 0
    ? undefined
    : times.reduce((total, ms) => total + ms, 0);
};

/** How an answer ended, when it did not simply finish: cut off, or with no provider to call. */
interface Ending {
  cutOff: boolean;
  /** The reply cut off thought first: a lower level of thinking leaves it more room. */
  thought: boolean;
  /** No AI provider to call: the way to connect one, never an error. */
  providerMissing: boolean;
  /** One of the organization's admins can mend it under AI providers: the way there. */
  toProviders: boolean;
}

/** Under an answer that did not simply finish: why, and the way on. */
const AnswerEnding = ({
  ending,
  thinkingControl,
  retry,
}: {
  ending: Ending;
  /** The box shows how hard the model thinks (`AnswerContext.thinkingControl`). */
  thinkingControl: boolean;
  /** Asks the question again, once a provider is connected. */
  retry: (() => void) | undefined;
}) => (
  <>
    {ending.cutOff ? (
      <ChatNote icon={InfoIcon}>
        {ending.thought && thinkingControl ? (
          <Trans>
            The answer reached its length limit. A lower thinking level leaves
            more room.
          </Trans>
        ) : (
          <Trans>The answer reached its length limit.</Trans>
        )}
      </ChatNote>
    ) : null}
    {ending.providerMissing ? <ConnectAiProvider retry={retry} /> : null}
  </>
);

/** What an answer holds under its one line: its words, how it ended, and what its steps saved. */
const AnswerBody = ({
  turn,
  context,
  ending,
  status,
  cited,
  found,
  documents,
  actions,
}: {
  /** What can be done with it beside its bubble, in a chat with a Soul; none elsewhere. */
  actions: TalkActions | undefined;
  cited: CitedAnswer;
  /** The pages its web searches found, which a document it wrote may cite too. */
  found: FoundPages;
  /** The documents the answer wrote, already matched to their own calls. */
  documents: ReturnType<typeof documentsIn>;
  turn: AnswerTurn;
  context: AnswerContext;
  ending: Ending;
  status: MessageStatus;
}) => {
  const { replies, partial } = turn;
  const stepped: Stepped[] = partial === null ? replies : [...replies, partial];
  // Until Markdown can draw the numbers, the words without them: their source never shows.
  const text = useMarkdownCame(cited.citations.size > 0)
    ? cited.text
    : cited.words;
  const words = (
    <MessageResponse streaming={partial !== null}>{text}</MessageResponse>
  );
  const { asking } = context;
  // oxlint-disable-next-line react/hook-use-state -- as it was when it came: whether the person saw it begin
  const [sawIt] = useState(turn.live);
  const asked = turn.live ? undefined : replies.at(-1)?.asked;
  let says = text === "" ? null : words;
  if (actions !== undefined && (says !== null || asked !== undefined)) {
    says = (
      <SoulSays asked={asked} asking={asking} text={cited.words} words={says} />
    );
  }
  return (
    <div {...stylex.props(styles.stack)}>
      {context.card}
      {/* One response carries the stopped announcement, even before any words. */}
      {text === "" && status === "stopped" ? words : null}
      {says === null || actions === undefined ? null : (
        <TalkBubble
          actions={actions}
          speaker={
            context.soul === undefined ? null : (
              <Speaker
                look={lookOf(context.soul)}
                name={context.soul.name}
                outside
                speaking={turn.live}
              />
            )
          }
        >
          {says}
        </TalkBubble>
      )}
      {actions === undefined ? says : null}
      {/* What comes with it, each once the last word is out. */}
      {ending.cutOff || ending.providerMissing ? (
        <MessageAfter>
          <AnswerEnding
            ending={ending}
            retry={context.onRetry}
            thinkingControl={context.thinkingControl}
          />
        </MessageAfter>
      ) : null}
      {/* What it saved to memory on the way, under its words: they come first. */}
      {stepped.flatMap((reply) =>
        reply.tools.flatMap(({ callId }) => {
          const saved = context.results.get(callId)?.saved;
          return saved === undefined
            ? []
            : [
                <MessageAfter key={callId}>
                  <SavedMemoryLine saved={saved} />
                </MessageAfter>,
              ];
        })
      )}
      {/* What the person said to a routine it proposed. */}
      {stepped.flatMap((reply) =>
        reply.tools.flatMap(({ callId }) => {
          const answer = context.results.get(callId)?.routine;
          return answer === undefined
            ? []
            : [
                <MessageAfter key={callId}>
                  <RoutineLine answer={answer} />
                </MessageAfter>,
              ];
        })
      )}
      {/* The reply it wrote to a mail pasted here, under its words: not before the last, or they push it down.
          One written again left its place further up, so it is here at once: gone meanwhile, the page
          jumped, and the draft and Send in sight were another mail's. */}
      {stepped.flatMap((step) =>
        step.tools.flatMap(({ callId }) => {
          const reply = context.results.get(callId)?.reply;
          return reply === undefined || (turn.live && turn.rewrites !== true)
            ? []
            : [
                <MessageAfter key={callId}>
                  <ReplyCard
                    asked={reply.draftId === context.replyAsked}
                    onWorks={
                      sawIt && context.isNewest && turn.rewrites !== true
                        ? context.onWorks
                        : undefined
                    }
                    reply={reply}
                    soul={context.soul}
                  />
                </MessageAfter>,
              ];
        })
      )}
      {replies.map((reply) => (
        <AnswerAfter context={context} key={reply.id} reply={reply} />
      ))}
      {documents.map((document) => (
        <MessageAfter key={document.title}>
          <DocumentCard document={document} found={found} />
        </MessageAfter>
      ))}
    </div>
  );
};

/**
 * The reply is the turn's last word: it said something and called for nothing
 * that would bring another (an empty `done` reply without calls was sent back
 * to go on). It is saved a moment before the turn is
 * said to be over, and a working line kept until then stood over the answer it
 * had waited for. Never one from before the turn (`ranAfter`): once its person
 * allowed what it asked for, Grasp goes on under its own last answer.
 */
const isLastWord = (reply: Answer | undefined, ranAfter = 0): boolean =>
  reply !== undefined &&
  reply.id > ranAfter &&
  (reply.end !== "done" || (reply.calls !== true && reply.text.trim() !== ""));

/** The reply being written still thinks: its thoughts come, nothing else yet. */
const stillThinks = (partial: ChatPartial | null): boolean =>
  partial !== null &&
  partial.reasoning.trim() !== "" &&
  partial.text.trim() === "" &&
  partial.code.length === 0 &&
  partial.tools.length === 0;

/** A thought shorter than this leaves no line of its own over the words. */
const briefThoughtMs = 5000;

/**
 * Steps and notes always have their line. Thoughts alone have one only where
 * they took long, so an answer that begins with no line over it gets none as
 * it ends, nor after a reload.
 */
const hasWorkSummary = (
  work: readonly AnswerWork[],
  thoughtMs: number | undefined
): boolean =>
  work.some((each) => each.kind !== "thought") ||
  (thoughtMs ?? 0) >= briefThoughtMs;

/** Round the display only. Keep the seconds on multi-minute turns. */
const workTime = (durationMs: number) => {
  const seconds = Math.max(1, Math.round(durationMs / 1000));
  return [
    Math.floor(seconds / 86_400) * 86_400,
    (Math.floor(seconds / 3600) % 24) * 3600,
    (Math.floor(seconds / 60) % 60) * 60,
    seconds % 60,
  ]
    .filter((amount) => amount > 0)
    .map((amount) => formatDuration(amount * 1000, "narrow"))
    .join(" ");
};

const useWorkSummary = () => {
  const { t } = useLingui();
  return (
    work: readonly AnswerWork[],
    workedMs: number | undefined,
    thoughtMs: number | undefined
  ) => {
    const worked = work.some((each) => each.kind !== "thought");
    // A thought's time is its own, so its line stays as it is once the words
    // under it are written.
    const durationMs = worked ? (workedMs ?? thoughtMs) : thoughtMs;
    if (durationMs === undefined) {
      return worked
        ? t`Worked`
        : t({ message: "Thought", context: "the model thought first" });
    }
    const time = worked
      ? workTime(durationMs)
      : formatDuration(
          Math.max(1, Math.round(durationMs / 1000)) * 1000,
          "narrow"
        );
    return worked ? t`Worked for ${time}` : t`Thought for ${time}`;
  };
};

/** An answer's work, and what Grasp does on it now, while it does anything its words don't say. */
interface WorkingOn {
  work: readonly AnswerWork[];
  line: string;
  working: WorkingNow | undefined;
  showSummary: boolean;
}

/** Whether Grasp only thinks, or hasn't begun; neither while it shows its thinking in its card. */
const pureThought = (
  doing: WorkState | undefined,
  inBrain: boolean
): Pick<AnswerContext, "thinkingOnly" | "opening"> => ({
  thinkingOnly: doing === "thinking" && !inBrain,
  opening: (doing === undefined || doing === "reading") && !inBrain,
});

/** The sites of the pages its last reply's web searches found, each once. */
const sitesFound = ({ replies, results }: AnswerTurn): string[] => [
  ...new Set(
    [...webPagesOf(replies.slice(-1), results).pages.values()].map(siteOf)
  ),
];

/** That Grasp reads the pages it just found, by the first of their sites. */
const useReadingLine = (): ((sites: readonly string[]) => string) => {
  const { t } = useLingui();
  return (sites) => {
    const [first = "", second = "", ...others] = sites;
    const count = others.length;
    if (count === 0) {
      const sources = formatList(sites);
      return t({
        message: `Reading ${sources}`,
        comment:
          "Grasp reads the web pages it just found, before it answers; {sources} is one website, or two as a list: nato.int and nos.nl.",
      });
    }
    return t({
      message: plural(count, {
        one: `Reading ${first}, ${second} and # more`,
        other: `Reading ${first}, ${second} and # more`,
      }),
      comment:
        "Grasp reads the web pages it just found, before it answers; {first} and {second} are websites, such as nato.int, and # is how many more websites there are.",
    });
  };
};

/**
 * What the line says while Grasp works: the step, check or wait it is at;
 * else the web pages it just found (`reading`); else the model's title for
 * its thought; else what was asked, from the first moment; else that it
 * thinks.
 */
const workingNow = (
  work: readonly AnswerWork[],
  question: string | undefined,
  context: AnswerContext,
  reading: string | undefined
): WorkingNow => {
  const step = stepAtWork(work);
  if (step !== undefined) {
    const { active, now } = step;
    return { words: now ?? active, says: true, oneLine: now !== undefined };
  }
  if (context.checking || context.modelWaits) {
    return { words: context.workingLabel, says: true };
  }
  if (reading !== undefined) {
    return { words: reading, says: true, oneLine: true };
  }
  const cue =
    context.thinkingOnly || context.opening
      ? thinkingCueOf(question)
      : undefined;
  return {
    words: context.workingLabel,
    says: !context.thinkingOnly && cue === undefined,
    title: context.thinkingOnly ? latestThoughtTitle(work) : undefined,
    cue,
  };
};

/**
 * What an answer's one line says: how long Grasp worked on the question, or
 * "Thought for 6s" where it only thought, with what it thought, did and
 * asked inside. While Grasp works, what it does now: the
 * step at work, or that it thinks, checks or waits on its model. While its
 * words arrive, they say it themselves.
 */
const useWorkOf = (): ((
  turn: AnswerTurn,
  context: AnswerContext,
  /** Each reply's steps, the one being written last (`useAnswerSteps`). */
  steps: readonly AnswerStep[][],
  thinking: boolean,
  notes: AnswerParts["notes"]
) => WorkingOn) => {
  const askedWords = useAskedWords();
  const summary = useWorkSummary();
  const readingLine = useReadingLine();
  return (turn, context, steps, thinking, notes) => {
    const { replies, partial, live, question } = turn;
    // Each reply's work as it happened: what it thought, its steps, what it asked.
    const rounds = [
      ...replies.map((reply) => ({
        text: reply.text,
        thought: reply.reasoning?.text ?? "",
        // A Soul's stand in its bubble.
        asked: context.withSoul ? undefined : reply.asked,
      })),
      ...(partial === null
        ? []
        : [
            {
              text: partial.text,
              thought: partial.reasoning,
              asked: undefined,
            },
          ]),
    ];
    const work: AnswerWork[] = rounds.flatMap(
      ({ text, thought, asked }, at) => [
        ...(thought.trim() === ""
          ? []
          : [
              {
                kind: "thought" as const,
                text: thought,
                streaming: partial !== null && at === rounds.length - 1,
              },
            ]),
        ...(text.trim() === ""
          ? []
          : [{ kind: "note" as const, text, inBody: !notes.has(at) }]),
        ...(steps[at] ?? []).map((step) => ({ kind: "step" as const, step })),
        ...(asked === undefined
          ? []
          : [{ kind: "asked" as const, words: askedWords(asked) }]),
      ]
    );
    const firstId = replies[0]?.id;
    const thoughtMs = thoughtMsOf(replies, partial);
    const workedMs =
      firstId === undefined ? undefined : context.worked.get(firstId);
    const saidLast =
      partial === null && isLastWord(replies.at(-1), context.ranAfter);
    // Grasp works with nothing else to show for it: it thinks, checks,
    // waits on its model, or is between two replies.
    const busy =
      stepAtWork(work) !== undefined ||
      (live &&
        (stillThinks(partial) ||
          context.checking ||
          context.modelWaits ||
          (!saidLast && (thinking || partial === null))));
    const activity = groupActivity(work);
    const sites = sitesFound(turn);
    return {
      work: activity,
      showSummary: hasWorkSummary(activity, thoughtMs),
      line: summary(activity, workedMs, thoughtMs),
      working:
        busy && !workWaits(work)
          ? workingNow(
              work,
              question,
              context,
              sites.length === 0 ? undefined : readingLine(sites)
            )
          : undefined,
    };
  };
};

/** Where an answer stands: its words so far, its last reply, and how it ended. */
const answerStateOf = (
  { replies, live }: AnswerTurn,
  shows: boolean,
  admin: boolean
) => {
  const last = replies.at(-1);
  const end = live ? undefined : last?.end;
  const failed = end === "failed";
  const providerMissing = failed && needsProvider.has(last?.failure);
  const ending: Ending = {
    cutOff: end === "cut_off",
    thought: last?.reasoning !== undefined,
    providerMissing,
    // The organization's admins get the way to check or replace the key; anyone else, who to ask.
    toProviders: failed && admin && mendedByAdmins.has(last?.failure),
  };
  return {
    last,
    ending,
    status: answerStatusOf({
      live,
      // Before anything shows, the working line says what Grasp does.
      shows: shows || replies.some(({ soul }) => soul !== undefined),
      end,
      providerMissing,
    }),
  };
};

/**
 * An answer's foot: its actions, then when it was given, on one line; with no words to act on (its turn asked the
 * person instead, or it failed), nothing. The actions always show, quiet, as ChatGPT's do; the
 * time beside them comes while the message is hovered or holds the focus
 * (MessageFooter). They are there from the start, while it is written too:
 * the Message keeps them unseen and out of reach until the answer is done,
 * so the end moves nothing.
 */
const AnswerFoot = ({
  at,
  copyText,
  retry,
  live,
  readOnly,
  reaction: { answer, value, react },
  children,
}: Required<Omit<TalkActions, "retry">> & {
  retry: TalkActions["retry"];
  at: string | undefined;
  /** What stands beside its actions: the web pages it stands on. */
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const picker = useRef<HTMLButtonElement>(null);
  return copyText === "" ? null : (
    <div {...stylex.props(styles.small, styles.foot)}>
      <MessageActions aria-label={t`Answer actions`}>
        <CopyButton aria-label={t`Copy the answer`} value={copyText} />
        {readOnly ? null : (
          <ReactionPicker
            onPick={(reaction) => {
              void react(reaction);
            }}
            ref={picker}
            value={value}
          />
        )}
        {retry === undefined ? null : (
          <MessageAction aria-label={t`Ask again`} onClick={retry}>
            <Icon icon={RefreshCwIcon} />
          </MessageAction>
        )}
      </MessageActions>
      {children}
      {/* After what can be pressed, which it never moves as it comes. */}
      {live ? null : (
        <OwnReaction
          key={answer}
          onRemove={
            readOnly
              ? undefined
              : () => {
                  picker.current?.focus();
                  void react(null);
                }
          }
          value={value}
        />
      )}
      {/* Level with the actions, in the middle of their line. */}
      {at === undefined ? null : <SentAt at={at} style={styles.beside} />}
    </div>
  );
};

/**
 * Why an answer failed, under it: cut off, with Continue, where its words
 * would only say to try again; else why, with a Try again that picks the
 * turn up once the person did what the words say, where trying again may
 * mend it (never under a decline, or a chat past the model's window).
 * Neither where the turn can't be picked up (`onContinue`).
 */
const AnswerFailure = ({
  failure,
  toProviders,
  onContinue,
}: {
  failure: unknown;
  toProviders: boolean;
  onContinue: (() => void) | undefined;
}) => {
  const { t, i18n } = useLingui();
  if (onContinue !== undefined && endsCutOff(failure)) {
    return <CutOff onContinue={onContinue} />;
  }
  const again =
    onContinue === undefined || !retryMends(failure) ? null : (
      <Button onClick={onContinue} size="sm" variant="outline">
        <Trans>Try again</Trans>
      </Button>
    );
  return (
    <ChatNote
      action={
        toProviders ? (
          <>
            {again}
            <ToAiProviders />
          </>
        ) : (
          again
        )
      }
      icon={CircleAlertIcon}
      problem
    >
      {toProviders && failure === "model.provider_key_failed"
        ? t`Your company's AI key was refused.`
        : answerFailureMessage(failure, i18n)}
    </ChatNote>
  );
};

/**
 * Tells the Soul's own line what the answer being written does now, for as
 * long as it does. Answers that in plain words, for a screen reader: the
 * model's title for its thought is for the eye alone (working-words.tsx).
 */
const useWorksOn = (
  { soul, onWorks }: AnswerContext,
  working: WorkingNow | undefined
): string | undefined => {
  const words =
    soul === undefined ? undefined : (working?.title ?? working?.words);
  const tell = useEffectEvent(onWorks);
  useEffect(() => {
    if (words === undefined) {
      return nothing;
    }
    tell(words);
    return () => {
      tell();
    };
  }, [words]);
  return soul === undefined ? undefined : working?.words;
};

const hasAnswerContent = (
  written: boolean,
  documents: number,
  checking: boolean,
  stepsByReply: readonly (readonly AnswerStep[])[]
): boolean =>
  written ||
  documents > 0 ||
  checking ||
  stepsByReply.some((steps) => steps.length > 0);

/** Whether `AnswerSteps` shows its summary: always in Grasp's own chat, and in a Soul's when something waits or failed. */
const showsWorkSummary = (
  showSummary: boolean,
  talks: boolean,
  work: readonly AnswerWork[]
): boolean =>
  showSummary &&
  (!talks ||
    workWaits(work) ||
    work.some(
      (each) =>
        each.kind === "step" &&
        (each.step.status === "failed" ||
          each.step.calls.some((call) => call.status === "failed"))
    ));

/** One answer of Grasp's: what it thought, its steps, its words, and what came of them, as one Message. */
const AnswerRow = ({
  turn,
  context,
}: {
  turn: AnswerTurn;
  context: AnswerContext;
}) => {
  const admin = useAdmin();
  const answerSteps = useAnswerSteps();
  const workOf = useWorkOf();
  const { replies, results, partial } = turn;
  const stepped = partial === null ? replies : [...replies, partial];
  const writing = stepped.map(
    (_, at) => partial !== null && at === stepped.length - 1
  );
  const stepsByReply = answerSteps(stepped, writing, context);
  const { notes, body, copyText } = answerParts(
    stepped,
    turn.live,
    context.tools,
    context.results
  );
  const documents = documentsIn(replies, results);
  const found = webPagesOf(replies, results);
  const cited = citedAnswer(body, found, turn.live);
  const written = copyText !== "";
  const { last, ending, status } = answerStateOf(
    turn,
    hasAnswerContent(written, documents.length, context.checking, stepsByReply),
    admin
  );
  const reaction = useReaction(context.chatId, last);
  const { onContinue } = context;
  const thinking = status === "thinking";
  const { work, line, working, showSummary } = workOf(
    turn,
    context,
    stepsByReply,
    thinking,
    notes
  );
  const elsewhere = useWorksOn(context, working);
  const talks = use(TalkContext) !== undefined;
  const actions = {
    copyText: status === "error" ? "" : withAddresses(copyText, found.ids),
    live: turn.live,
    readOnly: context.readOnly === true,
    reaction,
    retry: context.onRetry,
  };
  const pages = turn.live ? null : (
    <WebSources citations={cited.citations} pages={found.pages} />
  );
  return (
    <Message
      aria-label={context.soul?.name ?? "Grasp"}
      status={status}
      style={talks && styles.talk}
    >
      <MessageContent style={talks && styles.said}>
        <TaskSteps live={turn.live} results={turn.results} />
        <AnswerSteps
          elsewhere={elsewhere}
          // A Soul says what it did in its own words, as anyone in a chat;
          // what waits for the person or failed still shows.
          showSummary={showsWorkSummary(showSummary, talks, work)}
          live={turn.live}
          line={line}
          working={working}
          sourceNames={context.sourceNames}
          work={work}
        />
        {thinking ? null : (
          <Citations value={cited.citations}>
            <AnswerBody
              actions={talks ? actions : undefined}
              cited={cited}
              context={context}
              found={found}
              documents={documents}
              ending={ending}
              status={status}
              turn={turn}
            />
          </Citations>
        )}
        {status === "error" ? (
          <AnswerFailure
            failure={last?.failure}
            toProviders={ending.toProviders}
            onContinue={onContinue}
          />
        ) : null}
        {written && status !== "error" ? context.sources : null}
        {turn.forYou === undefined ? null : (
          <MessageAfter>{turn.forYou}</MessageAfter>
        )}
        {talks && actions.copyText !== "" ? (
          <div {...stylex.props(styles.small, styles.pages)}>{pages}</div>
        ) : null}
        {talks ? null : (
          <AnswerFoot at={last?.at} {...actions}>
            {pages}
          </AnswerFoot>
        )}
      </MessageContent>
    </Message>
  );
};

/** The chat's questions, each with its answer, as the rail beside the chat goes between them. */
const questionsOf = (rows: readonly Row[]): RailQuestion[] => {
  const questions: (RailQuestion & { rows: string[] })[] = [];
  for (const row of rows) {
    if (row.kind === "question") {
      const { text, files } = row.message;
      questions.push({
        id: row.id,
        rows: [row.id],
        words: wordsAsked({ text, files }).trim() || text.trim(),
        answer: "",
      });
    } else if (row.kind === "answer") {
      const question = questions.at(-1);
      if (question !== undefined) {
        question.rows.push(row.id);
        question.answer ||= row.replies
          .map(({ text }) => text.trim())
          .filter((text) => text !== "")
          .join("\n\n");
      }
    }
  }
  return questions;
};

/** Where the page passes no calls of the chat's code. */
const noTools: readonly ChatToolEvent[] = [];

/** Where nothing is queued. */
const noQueued: readonly ChatQueued[] = [];

/** The keys of the loading pairs: the same each time. */
const loadingPairs = ["first", "second"] as const;

/**
 * Whether Grasp's live answer goes with the messages above: always, but
 * while the question on its way is the one it answers.
 */
const answersAbove = (
  running: boolean,
  pending: PendingQuestion | undefined
): boolean => running && (pending === undefined || pending.queues);

/**
 * `items` with what waits for the person in the last answer, where the
 * thread's last messages are one; else a row of its own after them.
 */
const withForYou = (items: Row[], forYou: ReactNode): Row[] => {
  if (forYou === undefined || forYou === null) {
    return items;
  }
  const at = items.findLastIndex(({ kind }) => kind !== "after");
  const last = items[at];
  return last?.kind === "answer"
    ? items.with(at, { ...last, forYou })
    : [...items, { kind: "after", id: "for-you", children: forYou }];
};

/**
 * `rows`, the questions after the last answer marked as answered once the
 * person decides on the change that waits (`waits`), once nothing runs:
 * the run waits on that decision, and answers them after it.
 */
const waitsOnDecision = (
  rows: readonly Row[],
  waits: boolean,
  running: boolean
): readonly Row[] => {
  if (!waits || running) {
    return rows;
  }
  const answered = rows.findLastIndex(({ kind }) => kind === "answer");
  return rows.map((row, at) =>
    row.kind === "question" && at > answered ? { ...row, waits: true } : row
  );
};

/**
 * The questions `queued` behind the answer, oldest first, as rows: Send
 * now on the newest while Grasp works (`running`), none while a change
 * waits for the person (`waits`), which each then says it waits on.
 */
const queuedRowsOf = (
  queued: readonly ChatQueued[],
  {
    running,
    waits,
    onSendNow,
  }: { running: boolean; waits: boolean; onSendNow: (() => void) | undefined }
): Row[] =>
  queued.map((message, index) => ({
    kind: "queued",
    id: queuedRowId(message.key ?? message.id),
    message,
    onSendNow:
      running && !waits && index === queued.length - 1 ? onSendNow : undefined,
    waits,
  }));

/** What the thread shows after its messages, as a row, if anything. */
const afterRow = (children: ReactNode): Row | undefined =>
  children === undefined || children === null
    ? undefined
    : { kind: "after", id: "after", children };

/**
 * `rows`, those the thread shows after its messages, as they stand under the
 * log's rows once it is `loaded`, and room for the line of the Soul that answers.
 */
const footOf = (
  rows: readonly Row[],
  loaded: boolean,
  line: ReactNode
): ReactNode => (
  <>
    {rows.map((row) =>
      loaded && row.kind === "after" ? (
        <MessageScrollerItem key={row.id} messageId={row.id}>
          {row.children}
        </MessageScrollerItem>
      ) : null
    )}
    {line}
  </>
);

/** The question on its way as the person's bubble shows it. */
const pendingMessage = ({ text, files, at, mentions }: PendingQuestion) => ({
  mentions: shownMentionsOf(mentions),
  text,
  at,
  files: files.map(({ id, file }) => ({
    id,
    name: file.name,
    bytes: file.size,
    file,
  })),
});

/**
 * The thread's rows after its messages: the question on its way, as the
 * last question, and the answer Grasp works on (`live`, from `partial`)
 * after it, never under the answer before while core's copy of the
 * question is on its way; then what is queued behind the answer, and the
 * question on its way among them when it was sent while Grasp answered;
 * then what the thread shows after (`after`). With nothing on its way
 * nor queued, the questions a stop withdrew as the thread ends come last,
 * under what it shows after: the line that says why the turn stopped.
 * Anything queued since (a turn gone on) comes after them.
 */
const withLast = (
  rows: readonly Row[],
  pending: PendingQuestion | undefined,
  live: { running: boolean; partial: ChatPartial | null },
  queuedRows: Row[],
  after: Row | undefined
): Row[] => {
  const ending = after === undefined ? [] : [after];
  if (pending === undefined) {
    const withdrawn =
      queuedRows.length === 0 && rows.at(-1)?.kind === "unanswered"
        ? rows.slice(-1)
        : [];
    return [
      ...rows.slice(0, rows.length - withdrawn.length),
      ...queuedRows,
      ...ending,
      ...withdrawn,
    ];
  }
  if (pending.queues) {
    // On its way, it may yet be a question of its own, which declines
    // what waits: nothing said of a change.
    const waiting: Row = {
      kind: "queued",
      id: queuedRowId(pending.key),
      message: pendingMessage(pending),
      onSendNow: undefined,
      waits: false,
    };
    return [...rows, ...queuedRows, waiting, ...ending];
  }
  // Asked again after it stopped: no second bubble, its answer under the
  // one that stopped (`asksAgain`). Else under the question core's copy
  // of it takes the place of, as one row.
  const again = asksAgain(rows, pending);
  const before = rows.at(-1);
  const asked: Row[] = again
    ? []
    : [
        {
          kind: "pending",
          id: pendingRowId(pending),
          question: pending,
          asked:
            before?.kind === "answer"
              ? before.replies.at(-1)?.asked
              : undefined,
        },
      ];
  const last = lastAsked(rows);
  const answerId = again
    ? answerRowId(last.id, last.answers)
    : answerRowId(pendingRowId(pending), 0);
  // The first question opens the chat before its watch can say it is running.
  const answering: Row[] =
    live.running || again || rows.length === 0
      ? [
          {
            ...answerRow(answerId, [], live.partial, again, true),
            question: wordsAsked(pendingMessage(pending)),
          },
        ]
      : [];
  return [...rows, ...asked, ...answering, ...queuedRows, ...ending];
};

/** What a question core didn't take says and can do, in its row. */
interface Unsent {
  why: string;
  /** Why it can't be sent again just now: another is on its way. */
  busy: string | undefined;
  /** Only where sending it again may help. */
  onRetry: (() => void) | undefined;
  onEdit: () => void;
}

/** The questions core didn't take, and sending one again or taking it back into the box. */
interface NotTaken {
  questions: readonly UnsentQuestion[];
  /** How many of them stand before the question on its way, one of them sent again. */
  before: number;
  busy: string | undefined;
  onRetry: ((question: UnsentQuestion) => void) | undefined;
  onEdit: (question: UnsentQuestion) => void;
}

/**
 * `rows` with the questions core didn't take, each in the row it was sent
 * in: last of what was asked, the questions a stop withdrew included, before
 * what the thread shows after its messages. One of them sent again
 * (`pending`) goes from its own place, those before it still before it.
 */
const withUnsent = (
  rows: Row[],
  notSent: NotTaken | undefined,
  pending: PendingQuestion | undefined
): Row[] => {
  if (notSent === undefined) {
    return rows;
  }
  const { questions, before, busy, onRetry, onEdit } = notSent;
  const unsent = questions.map((question): Row => ({
    kind: "pending",
    id: ownRowId(question),
    question,
    asked: undefined,
    unsent: {
      why: question.state.why,
      busy,
      onRetry:
        question.state.mayPass && onRetry !== undefined
          ? () => {
              onRetry(question);
            }
          : undefined,
      onEdit: () => {
        onEdit(question);
      },
    },
  }));
  const own = pending === undefined ? undefined : ownRowId(pending);
  const end = rows.findLastIndex(({ kind }) => kind !== "after") + 1;
  const found = rows.findIndex(({ id }) => id === own);
  const at = found === -1 ? end : found;
  return [
    ...rows.slice(0, at),
    ...unsent.slice(0, before),
    ...rows.slice(at, end),
    ...unsent.slice(before),
    ...rows.slice(end),
  ];
};

/** What a question's row draws, on its way or core's copy of it. */
const questionOf = (
  row: Extract<Row, { kind: "question" | "pending" }>
): Omit<ComponentProps<typeof Question>, "chatId"> =>
  row.kind === "question"
    ? { asked: row.asked, message: row.message, waits: row.waits }
    : {
        asked: row.asked,
        message: pendingMessage(row.question),
        unsent: row.unsent,
      };

/** What the thread has of the chat's earlier messages (`ChatView.older`). */
export interface ThreadOlder {
  /** Whether a page of them is being read now. */
  reading: boolean;
  /** Whether the last read failed: pressed, it goes again. */
  failed: boolean;
  /** Reads the page before the first message the thread has. */
  onRead: () => void;
}

/**
 * How far before the view the earlier messages' row starts their read: a
 * screen, so a page is there before the person reaches the top.
 */
const olderAhead = "100% 0px 0px 0px";

/**
 * The row over the thread's first message while the chat has earlier ones
 * (`ChatView.older`), as T3 Code's "Load earlier": their page is read once
 * the row comes within a screen of the view (`olderAhead`), so scrolling
 * up goes on with no wait, and on its press, which a keyboard reaches.
 * The rows read come in over the ones there, which stay where they were
 * on the screen, and aren't said as news (MessageScroller).
 */
const EarlierMessages = ({
  older,
  first,
}: {
  older: ThreadOlder;
  /** The first message the thread has: looked for again once it changes. */
  first: string | undefined;
}) => {
  const { t } = useLingui();
  const row = useRef<HTMLDivElement>(null);
  const read = useEffectEvent(older.onRead);
  useEffect(() => {
    const element = row.current;
    const log = element?.closest('[role="log"]');
    // Nothing to read before while the thread has no row.
    if (
      first === undefined ||
      element === null ||
      log === null ||
      log === undefined
    ) {
      return () => {
        // Nothing watched.
      };
    }
    // Watched afresh with each page: one that stays near the top after a
    // short page is read on as well.
    const near = new IntersectionObserver(
      (entries) => {
        if (entries.some(({ isIntersecting }) => isIntersecting)) {
          read();
        }
      },
      { root: log, rootMargin: olderAhead }
    );
    near.observe(element);
    return () => {
      near.disconnect();
    };
  }, [first]);
  let label = t`Earlier messages`;
  if (older.reading) {
    label = t`Loading earlier messages…`;
  } else if (older.failed) {
    label = t`Earlier messages didn't load. Try again`;
  }
  return (
    <div ref={row} {...stylex.props(styles.older)}>
      {older.reading ? (
        <Working says words={label} />
      ) : (
        <Button
          onClick={() => {
            older.onRead();
          }}
          size="sm"
          variant="ghost"
        >
          <Text as="span" color="muted" size="xs">
            {label}
          </Text>
        </Button>
      )}
    </div>
  );
};

/**
 * The earlier messages' row as the thread's first, while it has any it
 * hasn't (`older`); nothing else.
 */
const OlderRow = ({
  older,
  rows,
}: {
  older: ThreadOlder | undefined;
  rows: readonly { id: string }[];
}) =>
  older === undefined ? null : (
    // Beside what is read (`aside`): an earlier page comes in under it, and
    // the log holds the first message in place, never this row, which stays
    // put. Laid out always, so its page is read as it comes within a screen
    // of the view (`olderAhead`).
    <MessageScrollerItem aside>
      <EarlierMessages first={rows[0]?.id} older={older} />
    </MessageScrollerItem>
  );

/** Whether a greeting stands over the thread: only where that starts. */
const greetsOver = (greeting: ReactNode, older: ThreadOlder | undefined) =>
  greeting !== undefined && older === undefined;

/** What the page said before the first question, over it. */
const GreetingRow = ({
  greeting,
  older,
  at,
}: {
  greeting: ReactNode;
  older: ThreadOlder | undefined;
  /** When what follows it began, over it. */
  at: string | undefined;
}) =>
  greetsOver(greeting, older) ? (
    <MessageScrollerItem aside>
      <TalkTime at={at} />
      {/* Only a Soul greets. */}
      <div {...stylex.props(styles.talk)}>{greeting}</div>
    </MessageScrollerItem>
  ) : null;

/** When what a row says was said; none for one that says nothing of its own. */
const saidAt = (row: Row): string | undefined => {
  if (row.kind === "question") {
    return row.message.at;
  }
  if (row.kind === "pending") {
    return row.question.at;
  }
  return row.kind === "answer" ? row.replies[0]?.at : undefined;
};

/** Whether `turn` proposed the App's plan that stands, the one whose card acts. */
const holdsPlan = (
  { replies }: AnswerTurn,
  plan: ThreadAppPlan | undefined
): boolean => {
  const standing = plan?.standing?.callId;
  return (
    standing !== undefined &&
    replies.some(({ appPlan }) => appPlan?.callId === standing)
  );
};

/**
 * When each row was said, and what came before it, where the thread `talks`:
 * the same words for as long as the messages are, so a row that starts a
 * group (TalkTime) is not drawn again for a word of an answer. A greeting
 * over them has the time of the `first` instead.
 */
const talkTimes = (rows: readonly Row[], talks: boolean, greets: boolean) => {
  const times: { at: string | undefined; before: string | undefined }[] = [];
  const said = talks ? rows.map(saidAt) : [];
  let before = greets ? said[0] : undefined;
  for (const at of said) {
    times.push({ at, before });
    before = at ?? before;
  }
  return { first: said[0], rows: times };
};

/**
 * One row of the log. Everything it is drawn from stays the same while
 * another answer is written, so none before that one is drawn again for
 * each of its words, however long the chat.
 */
const ThreadRow = ({
  chatId,
  row,
  at,
  before,
  context,
  own,
  thinking,
  queuedAfter,
  queuedBefore,
}: {
  chatId: string;
  row: Row;
  /** When it was said, and what came before it (`talkTimes`). */
  at: string | undefined;
  before: string | undefined;
  /** What an answer is drawn from; none for any other row. */
  context: RowContext | undefined;
  /** What stands in place of that where Grasp works on it, and where it can be acted on. */
  own: Partial<RowContext> | undefined;
  /** What an answer showed of Grasp's thinking, if it did. */
  thinking: ThinkingOf | undefined;
  /** Whether the row before it is queued too, and the one after it. */
  queuedAfter: boolean;
  queuedBefore: boolean;
}) => (
  <MessageScrollerItem
    messageId={row.id}
    scrollAnchor={
      row.kind === "question" ||
      (row.kind === "pending" && !row.question.queues) ||
      (row.kind === "answer" && row.again === true)
    }
  >
    <TalkTime at={at} before={before} />
    {/* One element for both, so core's copy takes the place of the question
      on its way and nothing of it is drawn anew. */}
    {row.kind === "question" || row.kind === "pending" ? (
      <Question chatId={chatId} {...questionOf(row)} />
    ) : null}
    {row.kind === "answer" && context !== undefined ? (
      <AnswerRow
        context={{
          ...context,
          ...own,
          results: new Map(
            row.results.map((result) => [result.callId, result])
          ),
          running: row.live,
          card:
            thinking === undefined ? undefined : (
              // Nothing until the card is there, nor where it can't be drawn.
              <Suspense fallback={null}>
                <ThinkingCard
                  chatId={chatId}
                  live={row.live}
                  thinking={thinking}
                />
              </Suspense>
            ),
        }}
        turn={row}
      />
    ) : null}
    {row.kind === "unanswered" ? (
      <div {...stylex.props(styles.unanswered)}>
        {row.messages.map((message) => (
          <Question
            asked={undefined}
            chatId={chatId}
            key={message.id}
            message={message}
            unanswered
          />
        ))}
      </div>
    ) : null}
    {row.kind === "queued" ? (
      <QueuedQuestion
        chatId={chatId}
        row={row}
        style={[
          queuedAfter && styles.queuedAfter,
          queuedBefore && styles.queuedBefore,
        ]}
      />
    ) : null}
    {row.kind === "after" ? row.children : null}
  </MessageScrollerItem>
);

/** What the chat's messages say: worked out again as one comes, never for a word of an answer. */
const useSaid = (messages: readonly ChatMessage[], running: boolean) => {
  const answerThinking = useAnswerThinking(messages, running);
  const turns = turnsOf(messages);
  return {
    ...lastAnswerOf(messages),
    ...rowsOf(messages),
    answerThinking,
    turns,
    /** How long Grasp worked on each question, by the ID of its first reply. */
    worked: workedFor(turns),
    recovered: recoveredSteps(messages),
    built: new Map(
      messages.flatMap((message) =>
        message.role === "user" && message.built !== undefined
          ? [[message.built.plan, message.built] as const]
          : []
      )
    ),
  };
};

const scrollerKeyFor = (
  position: ReturnType<typeof openingPosition>,
  unreadOpen = 0
) => (position === "last-anchor" ? `${position}-${unreadOpen}` : position);

const isWithSoul = (
  soulId: string | undefined,
  soul: ThreadSoul | undefined
): boolean => soulId !== undefined || soul !== undefined;

/** What is said of `doing`. A mail pasted to a Soul is written on at once: nothing is read before. */
const saidOf = (doing: WorkState | undefined, withSoul: boolean): WorkState =>
  doing === undefined || (doing === "reading" && withSoul) ? "thinking" : doing;

/** The chat's messages, and the response being written, oldest first. */
export const ChatThread = ({
  chatId,
  soul,
  soulId,
  loaded,
  messages,
  partial,
  running,
  ranAfter,
  queued = noQueued,
  onSendNow,
  checking = false,
  modelWait = null,
  tools = noTools,
  reading,
  onRetry,
  onContinue,
  cutOffWhy,
  thinkingControl = false,
  readOnly,
  compact = false,
  build,
  appPlan,
  sources,
  asking,
  pending,
  notSent,
  sourceNames,
  held,
  changeWaits,
  older,
  greeting,
  forYou,
  onQuote,
  openedUnread,
  unreadOpen,
  children,
}: {
  /** The chat, whose answers' sources core is asked for. */
  chatId: string;
  /** The Soul the chat is with: it answers, and works on a line of its own. */
  soul?: ThreadSoul | undefined;
  /** The ID of the Soul the chat is with, known before `soul` is read. */
  soulId?: string | undefined;
  /** Whether core has sent the chat yet: until then, it is loading. */
  loaded: boolean;
  messages: readonly ChatMessage[];
  partial: ChatPartial | null;
  /** Whether the agent is working on the chat now. */
  running: boolean;
  /** The last message there was as that work began (`ChatView.ranAfter`). */
  ranAfter?: number | undefined;
  /** The questions sent meanwhile that it hasn't taken yet, oldest first. */
  queued?: readonly ChatQueued[];
  /** Has the agent take the queued questions at once, while it works. */
  onSendNow?: () => void;
  /** Whether its turn checks the drafts it wrote now, past its answer. */
  checking?: boolean;
  /**
   * What its turn's model request waits on now (`ChatUpdate.waiting`):
   * said in the line over the answer while it waits.
   */
  modelWait?: ModelWait | null;
  /**
   * The calls the chat's code made: what it reads, while it reads it.
   */
  tools?: readonly ChatToolEvent[];
  /** How far the call that reads many files now is (`ChatUpdate.reading`). */
  reading?: ChatReading | undefined;
  /** Asks the last question again; none while it can't be asked again. */
  onRetry: (() => void) | undefined;
  /**
   * Picks the last turn up where it was cut off (`ChatView.cutOff`): under
   * the answer it cut off, or after the thread when it cut off before an
   * answer to the last question failed. None while it can't.
   */
  onContinue?: (() => void) | undefined;
  /**
   * Why core stopped the turn Continue picks up after the thread, where it
   * said in words a person can act on (`ChatView.stopped`).
   */
  cutOffWhy?: string | undefined;
  /**
   * Whether the box under it shows how hard the model thinks: a cut-off
   * answer that thought then says to choose a lower level there.
   */
  thinkingControl?: boolean;
  /** Whether the chat has ended, and only shows: core takes no reaction in it. */
  readOnly?: boolean;
  /** In the chat dock: across its width; full screen, a column in the middle. */
  compact?: boolean;
  /**
   * What a plan's Build it asks with, where the thread can build (Grasp's
   * chat): without it, a plan shows with no way to build it.
   */
  build?: ThreadBuild;
  /** What an App's plan cards do, in its chat: without it, they only show. */
  appPlan?: ThreadAppPlan;
  /**
   * What the chat read (its provenance, kept for the chat as a whole):
   * under the last answer's words once it is done (sources.tsx).
   */
  sources?: ReactNode;
  /** The questions that wait for the person in the last answer, in a chat with a Soul. */
  asking?: SoulAsking | undefined;
  /** The question on its way, drawn as the person's own until core's copy comes. */
  pending?: PendingQuestion | undefined;
  /** The questions core didn't take, under it. */
  notSent?: NotTaken | undefined;
  /** The connections' names, by ID, which name where a step read from. */
  sourceNames: ReadonlyMap<string, SourceName>;
  /** The steps that hold a change for the person, by their call's ID, as it stands (`ChatHeldStep`). */
  held: ReadonlyMap<string, HeldStatus>;
  /**
   * Whether a change waits for the person's decision: Grasp answers what
   * was queued or asked after its step once they decide, and Send now
   * waits for it too.
   */
  changeWaits?: boolean;
  /** The chat's earlier messages, while it has some the thread hasn't. */
  older?: ThreadOlder | undefined;
  /** What the page said before the first question, over it: only where the thread starts. */
  greeting?: ReactNode;
  /** What waits for the person: in the last answer, else after the messages. */
  forYou?: ReactNode;
  /**
   * Puts words picked in an answer over the question in the box; without
   * it, nothing offers to.
   */
  onQuote?: ((text: string) => void) | undefined;
  /** Open at the latest unread turn. Undecided while catching up. */
  openedUnread?: boolean | undefined;
  unreadOpen?: number | undefined;
  /** Shown after the messages, in the thread: why it stopped. */
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  /** What the Soul does now. */
  const [works, setWorks] = useState<string | null>();
  const workingLabelOf = useWorkingLabel();
  const said = useSaid(messages, running);
  const { answerThinking, lastAnswer, answersLast, lastFailed } = said;
  const { worked, recovered, built } = said;
  const { shown, doing, step } = progressOf(said.turns, partial, running);
  const file = readingFileOf({ doing, step, tools, messages });
  const rows = answersAbove(running, pending)
    ? withLive(said, messages, shown)
    : said.rows;
  const liveRow = rows.findLast(
    (row): row is AnswerTurn => row.kind === "answer" && row.live
  );
  const lastAnswerRow = rows.findLast(
    (row): row is AnswerTurn => row.kind === "answer"
  );
  const thinkingOf = ({ replies }: AnswerTurn): ThinkingOf | undefined =>
    replies[0] === undefined
      ? undefined
      : answerThinking.byReply.get(replies[0].id);
  const liveThinking = liveRow && thinkingOf(liveRow);
  const fallback = workingLabelOf(
    saidOf(doing, isWithSoul(soulId, soul)),
    file,
    checking,
    modelWait
  );
  const thinkingStep = useThinkingStep(
    liveThinking,
    liveThinking === undefined ? [] : answerThinking.arrivals(liveThinking),
    fallback
  );
  // While Grasp shows its thinking in its card, the line says the step it is at.
  const workingLabel =
    checking || modelWait !== null || liveThinking === undefined
      ? fallback
      : thinkingStep;
  // The plan that waits for the person, if one does.
  const waiting = pendingCard(messages, running)?.callId;
  const withSoul = isWithSoul(soulId, soul);
  const soulWaiting = pendingSoul(messages, running, readOnly);
  const replyAsked = askedOver(messages, running, pending, queued);
  // What every answer is drawn from, and all that one at rest is. It goes to
  // the rows as it is: spread in `ownOf`, the React Compiler would make it
  // anew for each word, and with it every row.
  const rest: RowContext = {
    chatId,
    soul,
    withSoul,
    onWorks: setWorks,
    isNewest: false,
    sourceNames,
    recovered,
    held,
    tools,
    reading,
    worked,
    thinkingControl,
    readOnly,
    built,
    waiting,
    soulWaiting,
    replyAsked,
    thinkingOnly: false,
    opening: false,
    workingLabel: "",
    checking: false,
    ranAfter: undefined,
    modelWaits: false,
    onRetry: undefined,
    onContinue: undefined,
    build: undefined,
    appPlan: undefined,
    sources: undefined,
    asking: undefined,
  };
  const isSettled = !running && pending === undefined;
  const ownOf = (turn: AnswerTurn): Partial<RowContext> | undefined => {
    const isLast = turn.id === lastAnswerRow?.id;
    if (!turn.live && !isLast && !holdsPlan(turn, appPlan)) {
      return undefined;
    }
    // It holds the answer to the last question, done: what is asked again,
    // or continued, under it alone. A turn cut off after it is continued
    // after the thread, never asked again under it.
    const answersLastHere =
      !running &&
      lastAnswer !== undefined &&
      answersLast &&
      turn.replies.includes(lastAnswer);
    return {
      ...pureThought(doing, liveThinking !== undefined),
      workingLabel,
      checking: turn.live && checking,
      ranAfter: turn.live ? ranAfter : undefined,
      modelWaits: turn.live && modelWait !== null,
      onRetry:
        answersLastHere && (lastFailed || onContinue === undefined)
          ? onRetry
          : undefined,
      onContinue: answersLastHere && lastFailed ? onContinue : undefined,
      build,
      appPlan,
      sources: isLast && !turn.live ? sources : undefined,
      asking: isLast ? asking : undefined,
      isNewest: isLast && isSettled,
    };
  };
  const logId = useId();
  const talk = useTalk(withSoul, onQuote);
  // The question just sent flies from the box to its place in the thread.
  useSendFlight(logId, flyingRowId(pending));
  const waitingRows = queuedRowsOf(queued, {
    running,
    waits: changeWaits === true,
    onSendNow,
  });
  const thread = withForYou(
    withLast(
      waitsOnDecision(rows, changeWaits === true, running),
      pending,
      { running, partial: shown },
      waitingRows,
      // Continue under the answer it cut off, else after the thread.
      afterRow(
        withCutOff(children, lastFailed ? undefined : onContinue, cutOffWhy)
      )
    ),
    forYou
  );
  const items = withUnsent(thread, notSent, pending);
  // What it shows after its last message is no row of the log: a question
  // sent after it is still the newest, which the log goes to wherever the
  // reader is.
  const last = items.findLastIndex(({ kind }) => kind !== "after") + 1;
  const times = talkTimes(
    items,
    talk !== undefined,
    greetsOver(greeting, older)
  );
  // The dock can reopen with an unread turn in an already mounted thread.
  const position = openingPosition(openedUnread);
  const scrollerKey = scrollerKeyFor(position, unreadOpen);
  return (
    <div {...stylex.props(styles.room)}>
      <AnswerLinks>
        <TalkContext value={talk}>
          <MessageScrollerProvider
            autoScroll
            defaultScrollPosition={position}
            key={scrollerKey}
            loading={!loaded}
          >
            {loaded && (
              <KeepReadingPlace
                chatId={chatId}
                logId={logId}
                openedUnread={openedUnread}
              />
            )}
            <MessageScroller>
              <MessageScrollerViewport aria-label={t`Messages`} id={logId}>
                <MessageScrollerContent
                  aria-busy={running}
                  foot={footOf(
                    items.slice(last),
                    loaded,
                    <SoulLine soul={soul} words={works} />
                  )}
                  flows={talk !== undefined}
                  style={
                    (!compact && readingStyles.column) satisfies LayoutStyle
                  }
                >
                  <div
                    data-aside=""
                    key="top"
                    {...stylex.props(readingStyles.topRoom)}
                  />
                  <QuestionRail key="questions" questions={questionsOf(rows)} />
                  <OlderRow
                    key="older"
                    older={loaded ? older : undefined}
                    rows={items}
                  />
                  <GreetingRow
                    at={times.first}
                    greeting={greeting}
                    key="greeting"
                    older={older}
                  />
                  {loaded
                    ? items
                        .slice(0, last)
                        .map((row, index) => (
                          <ThreadRow
                            at={times.rows[index]?.at}
                            before={times.rows[index]?.before}
                            chatId={chatId}
                            context={row.kind === "answer" ? rest : undefined}
                            key={row.id}
                            own={row.kind === "answer" ? ownOf(row) : undefined}
                            queuedAfter={items[index - 1]?.kind === "queued"}
                            queuedBefore={items[index + 1]?.kind === "queued"}
                            row={row}
                            thinking={
                              row.kind === "answer"
                                ? thinkingOf(row)
                                : undefined
                            }
                          />
                        ))
                    : loadingPairs.map((key) => (
                        <MessageScrollerItem key={key}>
                          <div {...stylex.props(styles.pair)}>
                            <MessageSkeleton align="end" />
                            <MessageSkeleton />
                          </div>
                        </MessageScrollerItem>
                      ))}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton style={styles.toEnd} />
            </MessageScroller>
            {/* In the provider, so it starts again with the log it reads. */}
            <QuoteSelection logId={logId} onQuote={onQuote} />
          </MessageScrollerProvider>
        </TalkContext>
      </AnswerLinks>
    </div>
  );
};
