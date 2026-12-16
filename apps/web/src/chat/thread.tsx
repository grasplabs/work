import { definitionToolNames } from "@grasp-os/shared/chat";
import type {
  ChatAsked,
  ChatCode,
  ChatMessage,
  ChatPartial,
  ChatQueued,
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
import { Text } from "@grasp-os/ui/components/text";
import {
  CircleAlertIcon,
  Icon,
  InfoIcon,
  RefreshCwIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useLocation } from "@tanstack/react-router";
import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
} from "react";
import type { ComponentProps, ReactElement, ReactNode } from "react";

import type { ThinkingOf } from "../brain/thinking/play.ts";
import { formatDuration, formatList, formatTime } from "../format.ts";
import { useAdmin } from "../use-admin.ts";
import { AnswerSteps, stepAtWork, workWaits } from "./answer-steps.tsx";
import type { AnswerStep, AnswerWork, StepKind } from "./answer-steps.tsx";
import {
  SeeInBrain,
  useAnswerThinking,
  useThinkingStep,
} from "./answer-thinking.tsx";
import { AnswerLinks } from "./answer-words.tsx";
import { answeredOf } from "./answered.ts";
import { AppPlanCard } from "./app-plan-card.tsx";
import type { ThreadAppPlan } from "./app-plan-card.tsx";
import { planStatesOf } from "./app-plan.ts";
import type { PlanStates } from "./app-plan.ts";
import { askedOf } from "./asked-questions.tsx";
import { ThreadPlan } from "./build-progress.tsx";
import type { ThreadBuild } from "./build-progress.tsx";
import { bubbleText, FileCards } from "./chat-files.tsx";
import type { CardFile } from "./chat-files.tsx";
import { answerStatusOf, stepFinished, stepStatusOf } from "./chat-states.ts";
import type { HeldStatus, StepStatus } from "./chat-states.ts";
import { modelName } from "./composer.tsx";
import { ConnectAiProvider, ToAiProviders } from "./connect-ai-provider.tsx";
import { ConnectorProposalCard } from "./connector-proposal-card.tsx";
import { CutOff } from "./cut-off.tsx";
import { answerFailureMessage, endsCutOff, retryMends } from "./failure.ts";
import { pendingCard } from "./make-card.tsx";
import { MentionText } from "./mention-pills.tsx";
import { shownMentionsOf } from "./mentions.tsx";
import { ChatNote } from "./note.tsx";
import type { PendingQuestion } from "./pending-question.ts";
import { QuestionRail } from "./question-rail.tsx";
import type { RailQuestion } from "./question-rail.tsx";
import { QuoteSelection } from "./quote-selection.tsx";
import { quoteOf } from "./quote.ts";
import { QuotedOver } from "./quoted.tsx";
import { KeepReadingPlace } from "./reading-place.ts";
import { recoveredSteps } from "./recovered.ts";
import { SavedMemoryLine } from "./saved-memory.tsx";
import { useSendFlight } from "./send-flight.ts";
import { readingFileOf, signOf } from "./sign.ts";
import type { WorkState } from "./sign.ts";
import type { SourceName } from "./sources.tsx";
import { turnsOf, workedFor } from "./turns.ts";
import { newLineRow, OpenAtNewLine } from "./unread.ts";
import { Working } from "./working-words.tsx";

/**
 * An answer's thinking as a card (thinking-card.tsx), loaded once an
 * answer shows one: it draws the brain's shapes, which the thread, in the
 * dock on every page, never loads before.
 */
const ThinkingCard = lazy(async () => {
  const { ThinkingCard: card } = await import("./thinking-card.tsx");
  return { default: card };
});

// A chat as the person reads it, on Damsko's chat parts: a Message
// scroller holds the conversation (it follows the newest words, keeps the
// reader's place when they scroll up, offers Jump to latest, and gives a
// question just sent the room under it for its answer). Each turn is a
// Message: the person's question in their bubble; Grasp's answer as plain
// words, with all its work as one line that opens over them ("Thought for
// 6 seconds", answer-steps.tsx: what the model thought, each step it took
// and what it asked, in plain words), and the answer's Markdown
// (MessageResponse, which paces it while it is written). While Grasp works
// and has shown nothing yet, one working line says what it does; once
// steps arrive, the chain's line does, so there is only ever one working
// mark. What the stream reports is read as the parts' states in one place
// (chat-states.ts).

type Result = Extract<ChatMessage, { role: "result" }>;
type Answer = Extract<ChatMessage, { role: "assistant" }>;
type Asked = Extract<ChatMessage, { role: "user" }>;

/** A question a stop withdrew before it was asked. */
type Unanswered = Extract<ChatMessage, { role: "unanswered" }>;

const styles = stylex.create({
  // The thread takes the room the chat gives it; the scroller is as tall as its box.
  room: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  // Full screen (the panel's column in the middle), each row's words as
  // far in from its sides as #2503's: 32px, the row's own 16 and these.
  column: {
    width: "auto",
    marginInline: space["4"],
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
  // The day stands alone. Hairlines flank the first unread message's label.
  moment: {
    display: "flex",
    justifyContent: "center",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["1"],
  },
  rule: {
    flexGrow: 1,
    height: size.hairline,
    backgroundColor: {
      default: `color-mix(in oklab, ${colors.primary} 24%, ${colors.border})`,
      [media.forcedColors]: "CanvasText",
    },
  },
  new: {
    color: `color-mix(in oklab, ${colors.primary} 25%, ${colors.bodyForeground})`,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
  },
  // When a question was sent: beside its bubble, level with its middle.
  sentAt: {
    position: "absolute",
    insetInlineEnd: `calc(100% + ${space["3"]})`,
    insetBlockEnd: `calc((${size.messageTextLine} + ${space["5"]} - ${font.textXsLine}) / 2)`,
    width: "max-content",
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
  // The files a question came with, over its words, at its end.
  files: { width: "100%", maxWidth: size.messageBubbleWidth },
  // A loading pair: the person's question over Grasp's answer.
  pair: { display: "grid", gap: space["6"] },
  // The questions a stop withdrew, as far apart as rows of their own are
  // (MessageScrollerItem's room above and below each).
  unanswered: { display: "grid", gap: space["4"] },
  // Its press, over the first message, in the middle. Over its row's room
  // (MessageScrollerItem's padding), not in it: the press stands where it
  // did when the row had no box of its own.
  older: {
    display: "flex",
    justifyContent: "center",
    marginBlock: `calc(-1 * ${space["2"]})`,
  },
  // An answer's foot, as #2503's: its actions, then when it was given, on one line.
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["3"],
    rowGap: space["2"],
    minHeight: size.controlSm,
  },
  // When an answer was given, beside its actions.
  beside: { alignSelf: "center" },
});

/** A text a tool call was given, by its field; an ellipsis while none has arrived. */
const fieldOf = (input: Record<string, unknown>, field: string): string => {
  const value = input[field];
  return typeof value === "string" ? value : "…";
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
  /** What a call of a tool that names nothing of its own did. */
  const plainLineOf = (tool: string, done: boolean): string => {
    switch (tool) {
      case "editWorkflow": {
        return done ? t`Edited a workflow` : t`Editing a workflow`;
      }
      case "remember": {
        return done ? t`Saved to memory` : t`Saving to memory`;
      }
      case "listAgentSetupOptions": {
        return done ? t`Checked teams and apps` : t`Checking teams and apps`;
      }
      case "createAgent": {
        return done ? t`Created the agent` : t`Creating the agent`;
      }
      case "updateAgentSetup": {
        return done ? t`Updated the agent` : t`Updating the agent`;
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
      // A tool's own name is code: a person reads that a step was taken.
      default: {
        return done ? t`Took a step` : t`Taking a step`;
      }
    }
  };
  const lineOf = ({ tool, input }: ChatToolCall, done: boolean): string => {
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
        return plainLineOf(tool, done);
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
  /** Whether the agent is working on the chat now. */
  running: boolean;
}

/** What kind of step each of Grasp's tools is, for its mark; any other is a tool. */
const toolKinds: Readonly<Record<string, StepKind>> = {
  readFile: "read",
  listAgentSetupOptions: "read",
  createAgent: "write",
  updateAgentSetup: "write",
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
  proposeAddMcp: "connect",
  proposeConnectApp: "connect",
  searchFiles: "search",
  searchBrain: "search",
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
    const { connectionId } = summary;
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
    return {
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
  return (replies, writing, context) =>
    replies.map((reply, at) =>
      stepsOf(reply).map((step): AnswerStep => {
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
          return {
            id: callId,
            kind: toolKinds[step.call.tool] ?? "tool",
            label: summary(step.call, finished),
            active: summary(step.call, false),
            status,
            from: "tool",
            result: result?.text,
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
    const topics = asked.questions.flatMap(({ header }) => header ?? []);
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
  at: string | undefined;
  /** Its stored replies, oldest first. */
  replies: Answer[];
  /** The reply being written, once it shows something. */
  partial: ChatPartial | null;
  /** Grasp works on this answer now. */
  live: boolean;
  /**
   * It answers a question asked again (`asksAgain`), which has no row of
   * its own: it is where the thread goes, as a question's row is.
   */
  again?: true;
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
      at: string;
      message: Asked;
      asked: Answer["asked"];
      /** Asked after the step whose change waits: answered once it is decided. */
      waits?: boolean;
    }
  | {
      kind: "pending";
      id: string;
      at?: undefined;
      question: PendingQuestion;
      /** The questions it answers, so it reads as core's copy of it will. */
      asked: Answer["asked"];
    }
  | AnswerTurn
  | {
      /**
       * The questions a stop withdrew before they were asked,
       * oldest first: part of that stop, so one block under it, never
       * split by a day line nor taken for a question of a turn.
       */
      kind: "unanswered";
      id: string;
      at?: undefined;
      messages: Unanswered[];
    }
  | { kind: "after"; id: string; at?: undefined; children: ReactNode }
  | {
      kind: "queued";
      id: string;
      at?: undefined;
      message: {
        text: string;
        mentions?: readonly ShownMention[];
        files?: readonly CardFile[];
      };
      /** Only on the newest: has Grasp take them all now. */
      onSendNow: (() => void) | undefined;
      /** A change waits for the person: it is answered once they decide. */
      waits: boolean;
    }
  | { kind: "new"; id: string; at?: undefined }
  | {
      kind: "day";
      id: string;
      at?: undefined;
      /** When the day began, where the reader is. */
      day: number;
      /** How many days before today it is: 0 today, 1 yesterday. */
      ago: number;
      sameYear: boolean;
    };

/** When the day `date` falls on began, where the reader is. */
const dayOf = (date: Date): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());

const msPerDay = 24 * 60 * 60 * 1000;

/**
 * The rows with a day line where the day changes, as #2503's thread draws
 * them: none over a thread that starts today, so its first line stands
 * only for an earlier day.
 */
const withDayLines = (rows: readonly Row[], now = new Date()): Row[] => {
  const today = dayOf(now).getTime();
  const lined: Row[] = [];
  let last: number | undefined;
  for (const row of rows) {
    const time =
      row.at === undefined ? Number.NaN : dayOf(new Date(row.at)).getTime();
    if (!Number.isNaN(time) && time !== last) {
      if (last !== undefined || time !== today) {
        lined.push({
          kind: "day",
          id: `day-${time}`,
          day: time,
          ago: Math.round((today - time) / msPerDay),
          sameYear: new Date(time).getFullYear() === now.getFullYear(),
        });
      }
      last = time;
    }
    lined.push(row);
  }
  return lined;
};

const ThreadSeparator = ({
  words,
  children,
}: {
  words: string;
  children: ReactNode;
}) => (
  // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- an hr holds no words, and this one is named and seen by its own
  <div aria-label={words} role="separator" {...stylex.props(styles.moment)}>
    {children}
  </div>
);

/** The day a part of the conversation is from, in the middle: today, yesterday, or the day as the page's language writes it. */
const DayLine = ({
  day,
  ago,
  sameYear,
}: Pick<Extract<Row, { kind: "day" }>, "day" | "ago" | "sameYear">) => {
  const { t, i18n } = useLingui();
  let words = new Intl.DateTimeFormat(
    i18n.locale,
    sameYear
      ? { weekday: "long", day: "numeric", month: "long" }
      : { day: "numeric", month: "long", year: "numeric" }
  ).format(day);
  if (ago === 0) {
    words = t({ message: "Today", context: "a day line in a chat" });
  } else if (ago === 1) {
    words = t({ message: "Yesterday", context: "a day line in a chat" });
  }
  return (
    <ThreadSeparator words={words}>
      <Text as="span" color="muted" size="xs" weight="medium">
        {words}
      </Text>
    </ThreadSeparator>
  );
};

/**
 * The rows with the New line over the row that holds message `before`
 * (unread.ts): the answer with the first reply the person hadn't seen as
 * the chat opened, or the first row when all it opened with was new; as
 * they are where there is none.
 */
const withNewLine = (rows: readonly Row[], before: number | undefined) => {
  const at = rows.findIndex(
    (row) =>
      (row.kind === "answer" && row.replies.some(({ id }) => id === before)) ||
      (row.kind === "question" && row.message.id === before)
  );
  return at === -1
    ? [...rows]
    : [
        ...rows.slice(0, at),
        { kind: "new" as const, id: newLineRow },
        ...rows.slice(at),
      ];
};

/** The thread opens at this named separator without moving focus. */
const NewLine = () => {
  const { t } = useLingui();
  const words = t({
    message: "New",
    context: "the line in a chat over the answers the person hasn't read",
  });
  return (
    <ThreadSeparator words={words}>
      <span aria-hidden="true" {...stylex.props(styles.rule)} />
      <span {...stylex.props(styles.new)}>{words}</span>
      <span aria-hidden="true" {...stylex.props(styles.rule)} />
    </ThreadSeparator>
  );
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

/** The row ID of the question on its way as it goes into the thread: its own, or the queue's while Grasp answers. */
const flyingRowId = (
  question: PendingQuestion | undefined
): string | undefined => {
  if (question === undefined) {
    return undefined;
  }
  return question.queues ? "pending" : pendingRowId(question);
};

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
          row.kind === "day" ||
          row.kind === "new" ||
          (row.kind === "answer" &&
            ["cancelled", "failed"].includes(row.replies.at(-1)?.end ?? ""))
      )
  );
};

/**
 * An answer's row: live for the one Grasp works on now, and marked when
 * it answers a question asked again.
 */
const answerRow = (
  id: string,
  at: string | undefined,
  replies: Answer[],
  partial: ChatPartial | null,
  again: boolean,
  live = false
): AnswerTurn => ({
  kind: "answer",
  id,
  at,
  replies,
  partial,
  live,
  ...(again ? { again: true as const } : {}),
});

/** `reply` without its questions. */
const withoutAsked = ({ asked: _refused, ...reply }: Answer): Answer => reply;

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
 * stop withdrew that end them (`withdrawnOff`).
 */
const addReply = (rows: Row[], reply: Answer, again: boolean): void => {
  const withdrawn = withdrawnOff(rows);
  const answer = rows.at(-1);
  if (!again && answer?.kind === "answer") {
    answer.replies.push(reply);
  } else {
    const question = lastAsked(rows);
    rows.push(
      answerRow(
        answerRowId(question.id, question.answers),
        reply.at,
        [reply],
        null,
        again
      )
    );
  }
  rows.push(...withdrawn);
};

/**
 * The thread's rows: each question, then its replies as one answer, the
 * reply being written joined to it. A question asked again
 * after it was stopped or failed is drawn once, as the references draw a
 * retry: its new answer follows the one that stopped, under it. The
 * questions a stop withdrew, one block under the stop's answer.
 */
const rowsOf = (
  messages: readonly ChatMessage[],
  partial: ChatPartial | null,
  live: boolean
): Row[] => {
  const rows: Row[] = [];
  // Asked again: its answer starts a row of its own, never joined to the
  // answer that stopped.
  let again = false;
  const keys = new Set<string>();
  for (const message of messages) {
    if (message.role === "unanswered") {
      addWithdrawn(rows, message);
    } else if (message.role === "user" && asksAgain(rows, message)) {
      again = true;
    } else if (message.role === "user") {
      again = false;
      const before = rows.at(-1);
      rows.push({
        kind: "question",
        id: questionRowId(message.key, message.id, keys),
        at: message.at,
        message,
        asked:
          before?.kind === "answer" ? before.replies.at(-1)?.asked : undefined,
      });
    } else if (message.role === "assistant") {
      // Questions the tool refused asked nothing (`askedOf`); any other
      // reply is the message itself, which the rows find again by it.
      const reply =
        message.asked === undefined || askedOf(message, messages) !== undefined
          ? message
          : withoutAsked(message);
      addReply(rows, reply, again);
      again = false;
    }
  }
  if (!live) {
    return rows;
  }
  // Grasp works on the last question: its answer goes on, or begins.
  const withdrawn = withdrawnOff(rows);
  const last = rows.at(-1);
  if (!again && last?.kind === "answer") {
    last.partial = partial;
    last.live = true;
  } else {
    const asked = lastAsked(rows);
    rows.push(
      answerRow(
        answerRowId(asked.id, asked.answers),
        last?.at,
        [],
        partial,
        again,
        true
      )
    );
  }
  rows.push(...withdrawn);
  return rows;
};

/**
 * Where Grasp stands on the chat's questions: the answer being written,
 * once it shows its first thoughts, words or code; what it does on the
 * last question while it works; and how long it worked on every other, by
 * the ID of its first reply.
 */
const progressOf = (
  messages: readonly ChatMessage[],
  partial: ChatPartial | null,
  running: boolean,
  results: ReadonlyMap<string, Result>
): {
  shown: ChatPartial | null;
  doing: WorkState | undefined;
  /** The code step being written or run: the newest answer's last. */
  step: ChatCode | undefined;
  worked: ReadonlyMap<number, number>;
} => {
  const shown =
    partial !== null &&
    (partial.text.trim() !== "" ||
      partial.code.length > 0 ||
      partial.tools.length > 0 ||
      partial.reasoning.trim() !== "")
      ? partial
      : null;
  const turns = turnsOf(messages);
  const current = running ? turns.at(-1) : undefined;
  const replies = current?.replies ?? [];
  return {
    shown,
    doing: running
      ? signOf({ partial: shown, replies, ran: (id) => results.has(id) })
      : undefined,
    step: (shown ?? replies.at(-1))?.code.at(-1),
    worked: workedFor(turns),
  };
};

/** Each step's result in `messages`, by the step's call. */
const resultsOf = (messages: readonly ChatMessage[]): Map<string, Result> => {
  const results = new Map<string, Result>();
  for (const message of messages) {
    if (message.role === "result") {
      results.set(message.callId, message);
    }
  }
  return results;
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

/** When a message was sent: the time of day, beside it while it is pointed at. */
const SentAt = ({ at, style }: { at: string; style?: LayoutStyle }) => (
  <MessageFooter style={style}>
    <time dateTime={at}>{formatTime(at)}</time>
  </MessageFooter>
);

/**
 * What a question asked or queued while a change waits for the person
 * says under it: Grasp answers it once they decide on the change.
 */
const AnsweredOnceDecided = () => (
  <Text color="muted" size="xs">
    <Trans>This is answered once you decide on the change.</Trans>
  </Text>
);

const QuestionFiles = ({ files }: { files: readonly CardFile[] | undefined }) =>
  files === undefined || files.length === 0 ? null : (
    <div {...stylex.props(styles.files)}>
      <FileCards files={files} />
    </div>
  );

/**
 * What the person asked, in their bubble: their answers to the agent's
 * questions (`asked`, the reply before it) as each question and its
 * answer; anything else as they wrote it. One asked after the step whose
 * change waits (`waits`) says it is answered once they decide. One sent
 * while Grasp worked that a stop withdrew before it was asked (`unanswered`) says it wasn't answered.
 */
const Question = ({
  message,
  asked,
  waits = false,
  unanswered = false,
}: {
  message: {
    text: string;
    mentions?: readonly ShownMention[];
    files?: readonly CardFile[];
    at: string;
  };
  asked: Answer["asked"];
  waits?: boolean;
  unanswered?: boolean;
}) => {
  const answered =
    asked === undefined ? undefined : answeredOf(asked, message.text);
  const { quote, words } = quoteOf(message.text);
  const visible = bubbleText(words, message.files);
  return (
    <Message align="end">
      <MessageContent>
        <QuestionFiles files={message.files} />
        {quote === undefined ? null : <QuotedOver quote={quote} />}
        {visible === "" ? (
          <SentAt at={message.at} />
        ) : (
          <Bubble align="end" variant="tinted">
            <BubbleContent>
              {answered === undefined ? (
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
              )}
            </BubbleContent>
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
      </MessageContent>
    </Message>
  );
};

/** Like a timestamp, Queued shows beside the bubble. The action or decision stays in view. */
const QueuedQuestion = ({
  row: {
    message: { text, mentions, files },
    onSendNow,
    waits,
  },
  style,
}: {
  row: Extract<Row, { kind: "queued" }>;
  style: LayoutStyle;
}) => {
  const words = bubbleText(quoteOf(text).words, files);
  return (
    <Message align="end" style={style}>
      <MessageContent>
        <QuestionFiles files={files} />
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
  /** What Grasp does on this answer while it works on it. */
  doing: WorkState | undefined;
  /** What the line over it says while Grasp works on it. */
  workingLabel: string;
  /** Grasp checks the drafts it wrote, past its answer. */
  checking: boolean;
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
  /** Its thinking as a small picture, where it showed one. */
  card: ReactNode;
  /** The way to see its thinking again in the brain, on the brain's own page. */
  again: ThinkingOf | undefined;
  build: ThreadBuild | undefined;
  /** The plan waiting for the person, by its call. */
  waiting: string | undefined;
  /** What an App's plan cards do, in its chat; none elsewhere. */
  appPlan: ThreadAppPlan | undefined;
  /** How the chat's App plans stand: the newest, and those approved. */
  plans: PlanStates;
  /** What the chat read, under its words: the last answer's alone, once it is done. */
  sources: ReactNode;
}

/** What follows a stored reply: the plan, App plan or connector cards it proposed. */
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
  const { appPlan } = reply;
  if (
    reply.planned === undefined &&
    appPlan === undefined &&
    proposals.length === 0
  ) {
    return null;
  }
  return (
    <MessageAfter>
      {appPlan === undefined ? null : (
        <AppPlanCard
          actions={context.appPlan}
          approved={context.plans.approved.has(appPlan.callId)}
          latest={context.plans.latest === appPlan.callId}
          plan={appPlan}
        />
      )}
      {proposals.map(({ callId, proposal }) => (
        <ConnectorProposalCard key={callId} proposal={proposal} />
      ))}
      {reply.planned === undefined ? null : (
        <ThreadPlan
          build={context.build}
          chatId={context.chatId}
          plan={reply.planned}
          waiting={context.waiting === reply.planned.callId}
        />
      )}
    </MessageAfter>
  );
};

/**
 * How long the model thought for an answer, all its replies' together:
 * only once no round being written has thought, as that one isn't timed
 * until it is saved.
 */
const thoughtMsOf = (
  replies: readonly Answer[],
  partial: ChatPartial | null
): number | undefined => {
  let ms: number | undefined;
  for (const { reasoning } of replies) {
    if (reasoning !== undefined && reasoning.ms !== null) {
      ms = (ms ?? 0) + reasoning.ms;
    }
  }
  return partial === null || partial.reasoning === "" ? ms : undefined;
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
}: {
  turn: AnswerTurn;
  context: AnswerContext;
  ending: Ending;
  status: MessageStatus;
}) => {
  const { replies, partial } = turn;
  const stepped: Stepped[] = partial === null ? replies : [...replies, partial];
  const text = [...replies.map((reply) => reply.text), partial?.text ?? ""]
    .filter((words) => words.trim() !== "")
    .join("\n\n");
  return (
    <div {...stylex.props(styles.stack)}>
      {context.card}
      {context.again === undefined ? null : (
        <SeeInBrain chatId={context.chatId} thinking={context.again} />
      )}
      {/* All its replies' words as one response, as Damsko draws a
        Message: so a screen reader is told once that it was stopped,
        and also when it was stopped before any. */}
      {text === "" && status !== "stopped" ? null : (
        <MessageResponse streaming={partial !== null}>{text}</MessageResponse>
      )}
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
      {replies.map((reply) => (
        <AnswerAfter context={context} key={reply.id} reply={reply} />
      ))}
    </div>
  );
};

/** The reply being written still thinks: its thoughts come, nothing else yet. */
const stillThinks = (partial: ChatPartial | null): boolean =>
  partial !== null &&
  partial.reasoning.trim() !== "" &&
  partial.text.trim() === "" &&
  partial.code.length === 0 &&
  partial.tools.length === 0;

/** Keep a live timeline while the answer streams. Once timed, only brief thinking alone disappears. */
const hasWorkSummary = (
  work: readonly AnswerWork[],
  durationMs: number | undefined,
  live: boolean,
  hasReasoning: boolean
): boolean => {
  // Elapsed time alone also includes plain replies with no reasoning.
  if (work.length === 0 && !hasReasoning) {
    return false;
  }
  if (durationMs !== undefined && durationMs >= 5000) {
    return true;
  }
  if (live || durationMs === undefined) {
    return work.length > 0;
  }
  return work.some((each) => each.kind !== "thought");
};

/** An answer's work, and what Grasp does on it now, while it does anything its words don't say. */
interface WorkingOn {
  work: readonly AnswerWork[];
  line: string;
  working: { words: string; says: boolean } | undefined;
  showSummary: boolean;
}

/**
 * What an answer's one line says: "Thought for 6s", how long Grasp worked
 * on the question (or thought, where that alone is known), with what it
 * thought, did and asked inside. While Grasp works, what it does now: the
 * step at work, or that it thinks, checks or waits on its model. While its
 * words arrive, they say it themselves.
 */
const useWorkOf = (): ((
  turn: AnswerTurn,
  context: AnswerContext,
  /** Each reply's steps, the one being written last (`useAnswerSteps`). */
  steps: readonly AnswerStep[][],
  thinking: boolean
) => WorkingOn) => {
  const { t } = useLingui();
  const askedWords = useAskedWords();
  return ({ replies, partial, live }, context, steps, thinking) => {
    // Each reply's work as it happened: what it thought, its steps, what it asked.
    const rounds = [
      ...replies.map((reply) => ({
        thought: reply.reasoning?.text ?? "",
        asked: reply.asked,
      })),
      ...(partial === null
        ? []
        : [{ thought: partial.reasoning, asked: undefined }]),
    ];
    const work: AnswerWork[] = rounds.flatMap(({ thought, asked }, at) => [
      ...(thought.trim() === ""
        ? []
        : [
            {
              kind: "thought" as const,
              text: thought,
              streaming: partial !== null && at === rounds.length - 1,
            },
          ]),
      ...(steps[at] ?? []).map((step) => ({ kind: "step" as const, step })),
      ...(asked === undefined
        ? []
        : [{ kind: "asked" as const, words: askedWords(asked) }]),
    ]);
    const hasReasoning = replies.some((reply) => reply.reasoning !== undefined);
    const firstId = replies[0]?.id;
    const durationMs =
      (firstId === undefined ? undefined : context.worked.get(firstId)) ??
      thoughtMsOf(replies, partial);
    // Round only the label. The timeline's visibility uses the full duration.
    const time =
      durationMs === undefined
        ? undefined
        : formatDuration(
            Math.max(1, Math.round(durationMs / 1000)) * 1000,
            "narrow"
          );
    const step = stepAtWork(work);
    // Grasp works with nothing else to show for it: it thinks, checks,
    // waits on its model, or is between two replies.
    const busy =
      step !== undefined ||
      (live &&
        (thinking ||
          stillThinks(partial) ||
          context.checking ||
          context.modelWaits ||
          partial === null));
    const words = step ?? context.workingLabel;
    return {
      work,
      showSummary: hasWorkSummary(work, durationMs, live, hasReasoning),
      line:
        time === undefined
          ? t({ message: "Thought", context: "the model thought first" })
          : t({
              message: `Thought for ${time}`,
              comment:
                "The one small line over an answer, which opens to what Grasp thought and did: how long it worked on the question, written short (4s, 2m).",
            }),
      working:
        busy && !workWaits(work)
          ? {
              words,
              // What it waits on is said as it is: the person may act on it.
              says: step === undefined && context.modelWaits,
            }
          : undefined,
    };
  };
};

/** Where an answer stands: its words so far, its last reply, and how it ended. */
const answerStateOf = (
  { replies, partial, live }: AnswerTurn,
  steps: readonly AnswerStep[],
  checking: boolean,
  admin: boolean
) => {
  const words = [...replies.map(({ text }) => text), partial?.text ?? ""]
    .map((text) => text.trim())
    .filter((text) => text !== "");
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
    words,
    last,
    ending,
    status: answerStatusOf({
      live,
      // Before anything shows, the working line says what Grasp does.
      shows: steps.length > 0 || words.length > 0 || checking,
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
}: {
  at: string | undefined;
  copyText: string;
  retry: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  return copyText === "" ? null : (
    <div {...stylex.props(styles.foot)}>
      <MessageActions aria-label={t`Answer actions`}>
        <CopyButton aria-label={t`Copy the answer`} value={copyText} />
        {retry === undefined ? null : (
          <MessageAction aria-label={t`Ask again`} onClick={retry}>
            <Icon icon={RefreshCwIcon} />
          </MessageAction>
        )}
      </MessageActions>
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
  const { replies, partial } = turn;
  const stepped: Stepped[] = partial === null ? replies : [...replies, partial];
  const writing = stepped.map(
    (_, at) => partial !== null && at === stepped.length - 1
  );
  const stepsByReply = answerSteps(stepped, writing, context);
  const { words, last, ending, status } = answerStateOf(
    turn,
    stepsByReply.flat(),
    context.checking,
    admin
  );
  const copyText = words.join("\n\n");
  const retry = context.onRetry;
  const { onContinue } = context;
  const thinking = status === "thinking";
  const written = words.length > 0;
  const { work, line, working, showSummary } = workOf(
    turn,
    context,
    stepsByReply,
    thinking
  );
  return (
    <Message aria-label="Grasp" status={status}>
      <MessageContent>
        {/* Before its first words the working line stands where they will;
          after them it goes on under them, where the next ones come. */}
        {showSummary || (working !== undefined && !written) ? (
          <AnswerSteps
            late={written && turn.live}
            line={line}
            sourceNames={context.sourceNames}
            work={work}
            working={written ? undefined : working}
          />
        ) : null}
        {thinking ? null : (
          <AnswerBody
            context={context}
            ending={ending}
            status={status}
            turn={turn}
          />
        )}
        {written && working !== undefined ? (
          <MessageAfter>
            <Working {...working} />
          </MessageAfter>
        ) : null}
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
        <AnswerFoot
          at={last?.at}
          copyText={status === "error" ? "" : copyText}
          retry={retry}
        />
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
        words: quoteOf(text).words.trim() || (files?.[0]?.name ?? text.trim()),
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
  rows: Row[],
  waits: boolean,
  running: boolean
): Row[] => {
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
    id: `queued:${message.id}`,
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

/** The question on its way as the person's bubble shows it. */
const pendingMessage = ({ text, files, at, mentions }: PendingQuestion) => ({
  mentions: shownMentionsOf(mentions),
  text,
  at,
  files: files.map(({ id, file }) => ({
    id,
    name: file.name,
    bytes: file.size,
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
  rows: Row[],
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
      id: "pending",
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
  const answering: Row[] =
    live.running || again
      ? [answerRow(answerId, undefined, [], live.partial, again, true)]
      : [];
  return [...rows, ...asked, ...answering, ...queuedRows, ...ending];
};

/** What a question's row draws, on its way or core's copy of it. */
const questionOf = (
  row: Extract<Row, { kind: "question" | "pending" }>
): ComponentProps<typeof Question> =>
  row.kind === "question"
    ? { asked: row.asked, message: row.message, waits: row.waits }
    : { asked: row.asked, message: pendingMessage(row.question) };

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
  style,
}: {
  older: ThreadOlder | undefined;
  rows: readonly { id: string }[];
  style?: LayoutStyle | undefined;
}) =>
  older === undefined ? null : (
    // Beside what is read (`aside`): an earlier page comes in under it, and
    // the log holds the first message in place, never this row, which stays
    // put. Laid out always, so its page is read as it comes within a screen
    // of the view (`olderAhead`).
    <MessageScrollerItem aside style={style}>
      <EarlierMessages first={rows[0]?.id} older={older} />
    </MessageScrollerItem>
  );

/** What the page said before the first question, over it: only where the thread starts. */
const GreetingRow = ({
  greeting,
  older,
  style,
}: {
  greeting: ReactNode;
  older: ThreadOlder | undefined;
  style?: LayoutStyle | undefined;
}) =>
  greeting === undefined || older !== undefined ? null : (
    <MessageScrollerItem aside style={style}>
      {greeting}
    </MessageScrollerItem>
  );

/** The chat's messages, and the response being written, oldest first. */
export const ChatThread = ({
  chatId,
  loaded,
  messages,
  partial,
  running,
  queued = noQueued,
  onSendNow,
  checking = false,
  modelWait = null,
  tools = noTools,
  onRetry,
  onContinue,
  cutOffWhy,
  thinkingControl = false,
  compact = false,
  build,
  appPlan,
  newLineBefore,
  sources,
  pending,
  sourceNames,
  held,
  changeWaits,
  older,
  greeting,
  forYou,
  onQuote,
  allRead,
  children,
}: {
  /** The chat, whose answers' sources core is asked for. */
  chatId: string;
  /** Whether core has sent the chat yet: until then, it is loading. */
  loaded: boolean;
  messages: readonly ChatMessage[];
  partial: ChatPartial | null;
  /** Whether the agent is working on the chat now. */
  running: boolean;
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
   * The answer the New line goes over, the first the person hadn't seen
   * as the chat opened: the thread opens with it near the top, or at its
   * end when all it has unread fits (MessageScroller's `last-anchor`).
   * None, and it opens at its end.
   */
  newLineBefore?: number;
  /**
   * What the chat read (its provenance, kept for the chat as a whole):
   * under the last answer's words once it is done (sources.tsx).
   */
  sources?: ReactNode;
  /** The question on its way, drawn as the person's own until core's copy comes. */
  pending?: PendingQuestion | undefined;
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
  /**
   * Whether nothing in it is unread: it then opens where the person was
   * reading, if they left it before its end (reading-place.ts).
   */
  allRead?: boolean;
  /** Shown after the messages, in the thread: why it stopped. */
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  const workingLabelOf = useWorkingLabel();
  const results = resultsOf(messages);
  const { lastAnswer, answersLast, lastFailed } = lastAnswerOf(messages);
  const { shown, doing, step, worked } = progressOf(
    messages,
    partial,
    running,
    results
  );
  const file = readingFileOf({ doing, step, tools, messages });
  const answerThinking = useAnswerThinking(messages, running);
  // On the brain's atlas the dive plays an answer's thinking; anywhere else,
  // a note's page in the brain too, the answer carries it as a card.
  const inBrain = useLocation({
    select: ({ pathname }) => pathname === "/brain" || pathname === "/brain/",
  });
  const rows = rowsOf(messages, shown, answersAbove(running, pending));
  const liveRow = rows.findLast(
    (row): row is AnswerTurn => row.kind === "answer" && row.live
  );
  const lastAnswerRow = rows.findLast(
    (row): row is AnswerTurn => row.kind === "answer"
  );
  const liveThinking =
    liveRow?.replies[0] === undefined
      ? undefined
      : answerThinking.byReply.get(liveRow.replies[0].id);
  const fallback = workingLabelOf(
    doing ?? "thinking",
    file,
    checking,
    modelWait
  );
  const thinkingStep = useThinkingStep(
    liveThinking,
    liveThinking === undefined ? [] : answerThinking.arrivals(liveThinking),
    fallback
  );
  // While Grasp shows its thinking in the brain, the line says the step it is at.
  const workingLabel =
    checking || modelWait !== null || liveThinking === undefined
      ? fallback
      : thinkingStep;
  const recovered = recoveredSteps(messages);
  // The plan that waits for the person, if one does.
  const waiting = pendingCard(messages, running)?.callId;
  const plans = planStatesOf(messages);
  const cardOf = (turn: AnswerTurn): ReactNode => {
    const id = turn.replies[0]?.id;
    const thinking =
      id === undefined ? undefined : answerThinking.byReply.get(id);
    if (inBrain || thinking === undefined || id === undefined) {
      return undefined;
    }
    // Until the card is there, and where it can't be drawn: the way to see
    // it in the brain, once the answer is done.
    const instead: ReactElement | null = turn.live ? null : (
      <SeeInBrain chatId={chatId} thinking={thinking} />
    );
    return (
      <Suspense fallback={instead}>
        <ThinkingCard
          chatId={chatId}
          instead={instead}
          live={turn.live}
          thinking={thinking}
        />
      </Suspense>
    );
  };
  const contextOf = (turn: AnswerTurn): AnswerContext => {
    const id = turn.replies[0]?.id;
    const thinking =
      id === undefined ? undefined : answerThinking.byReply.get(id);
    // It holds the answer to the last question, done: what is asked again,
    // or continued, under it alone. A turn cut off after it is continued
    // after the thread, never asked again under it.
    const answersLastHere =
      !running &&
      lastAnswer !== undefined &&
      answersLast &&
      turn.replies.includes(lastAnswer);
    return {
      chatId,
      results,
      sourceNames,
      recovered,
      held,
      tools,
      running,
      doing: turn.live ? doing : undefined,
      workingLabel,
      checking: turn.live && checking,
      modelWaits: turn.live && modelWait !== null,
      worked,
      onRetry:
        answersLastHere && (lastFailed || onContinue === undefined)
          ? onRetry
          : undefined,
      onContinue: answersLastHere && lastFailed ? onContinue : undefined,
      thinkingControl,
      card: cardOf(turn),
      again: inBrain && !turn.live ? thinking : undefined,
      build,
      waiting,
      appPlan,
      plans,
      sources:
        turn.id === lastAnswerRow?.id && !turn.live ? sources : undefined,
    };
  };
  const logId = useId();
  // The question just sent flies from the box to its place in the thread.
  useSendFlight(logId, flyingRowId(pending));
  const waitingRows = queuedRowsOf(queued, {
    running,
    waits: changeWaits === true,
    onSendNow,
  });
  const items = withForYou(
    withLast(
      withNewLine(
        withDayLines(waitsOnDecision(rows, changeWaits === true, running)),
        newLineBefore
      ),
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
  const column: { style?: LayoutStyle } = compact
    ? {}
    : { style: styles.column };
  return (
    <div {...stylex.props(styles.room)}>
      <AnswerLinks>
        <MessageScrollerProvider autoScroll loading={!loaded}>
          {/* It opens at its end, as ever, or at the New line (unread.ts). */}
          <OpenAtNewLine
            line={loaded ? newLineBefore : undefined}
            logId={logId}
          />
          <KeepReadingPlace
            chatId={chatId}
            logId={logId}
            line={newLineBefore}
            loaded={loaded}
            read={allRead}
          />
          <MessageScroller>
            <MessageScrollerViewport aria-label={t`Messages`} id={logId}>
              <MessageScrollerContent aria-busy={running}>
                <OlderRow
                  key="older"
                  older={loaded ? older : undefined}
                  rows={items}
                  {...column}
                />
                <GreetingRow
                  greeting={greeting}
                  key="greeting"
                  older={older}
                  {...column}
                />
                {loaded
                  ? items.map((row, index) => (
                      <MessageScrollerItem
                        key={row.id}
                        messageId={row.id}
                        // A day line stands beside what is read: an earlier
                        // page of its day comes in under it (its key stays,
                        // so React keeps it first and draws the new rows
                        // after it), and held, it held the log where it was
                        // while the message being read dropped by the page.
                        aside={row.kind === "day"}
                        scrollAnchor={
                          row.kind === "question" ||
                          row.kind === "pending" ||
                          (row.kind === "answer" && row.again === true)
                        }
                        {...column}
                      >
                        {/* One element for both, so core's copy takes the
                          place of the question on its way and nothing of it
                          is drawn anew. */}
                        {row.kind === "question" || row.kind === "pending" ? (
                          <Question {...questionOf(row)} />
                        ) : null}
                        {row.kind === "answer" ? (
                          <AnswerRow context={contextOf(row)} turn={row} />
                        ) : null}
                        {row.kind === "unanswered" ? (
                          <div {...stylex.props(styles.unanswered)}>
                            {row.messages.map((message) => (
                              <Question
                                asked={undefined}
                                key={message.id}
                                message={message}
                                unanswered
                              />
                            ))}
                          </div>
                        ) : null}
                        {row.kind === "queued" ? (
                          <QueuedQuestion
                            row={row}
                            style={[
                              items[index - 1]?.kind === "queued" &&
                                styles.queuedAfter,
                              items[index + 1]?.kind === "queued" &&
                                styles.queuedBefore,
                            ]}
                          />
                        ) : null}
                        {row.kind === "after" ? row.children : null}
                        {row.kind === "new" ? <NewLine /> : null}
                        {row.kind === "day" ? (
                          <DayLine
                            ago={row.ago}
                            day={row.day}
                            sameYear={row.sameYear}
                          />
                        ) : null}
                      </MessageScrollerItem>
                    ))
                  : loadingPairs.map((key) => (
                      <MessageScrollerItem key={key} {...column}>
                        <div {...stylex.props(styles.pair)}>
                          <MessageSkeleton align="end" />
                          <MessageSkeleton />
                        </div>
                      </MessageScrollerItem>
                    ))}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton />
          </MessageScroller>
          <QuestionRail questions={questionsOf(rows)} />
        </MessageScrollerProvider>
      </AnswerLinks>
      <QuoteSelection logId={logId} onQuote={onQuote} />
    </div>
  );
};
