import { awaitWithContext } from "@earendil-works/chord/context";
import type { Context } from "@earendil-works/chord/context";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  ImageContent,
  Message,
  Model,
  SimpleStreamOptions,
  TranscriptContext,
  UserMessage,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import {
  CompactionEntry,
  CompactionTask,
  defineDoc,
  defineExtension,
  GenerationTask,
  hook,
  InboxDoc,
  LiveDoc,
  ResetEntry,
  section,
  ToolResultEntry,
  UserEntry,
} from "@earendil-works/pi-durable";
import type {
  ContextEdit,
  ContextView,
  Conversation,
  ConversationId,
  Cursor,
  DocumentReader,
  EntryRecord,
  Extension,
  Harness,
  HookApi,
  HookRegistration,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { agentErrors } from "@grasp-os/shared/agent";
import {
  chatPictureTypes,
  isChatPictureType,
} from "@grasp-os/shared/chat-files";
import type { ChatPictureType } from "@grasp-os/shared/chat-files";
import { toBase64 } from "@grasp-os/shared/encoding";
import { jsonOf } from "@grasp-os/shared/request-body";
import { unseenShown } from "@grasp-os/shared/unseen-shown";
import { z } from "zod";

import { ChatSandbox } from "../../codemode/chat-sandbox.ts";
import { codemodeRemote, scriptCall } from "../../codemode/sandbox-host.ts";
import { noUsage } from "../../models/models.ts";
import { questionKind } from "../entries.ts";
import { answerBeforeApi, routinesApi } from "../routine-proposals.ts";
import { teammateApi, teammateWriteApi } from "../teammate-tools.ts";
import type { TypedBy } from "../teammate-tools.ts";
import { workNotRemembered } from "../teammate-work.ts";
import type { OwnSoul } from "../teammate-work.ts";
import {
  askQuestions,
  aboutNotes,
  askedLeadText,
  codeParts,
  filesNoteText,
  offersPlans,
  pictureLine,
  proposePlanTool,
  questionsLeft,
  resultRunId,
  sectionsOf,
  viewingNoteText,
  withheldAssistant,
  withheldResult,
  writeAppPlan,
} from "./agent.ts";
import type {
  CodeRuns,
  QuestionAbout,
  QuestionSubject,
  TurnContext,
} from "./agent.ts";
import { callableBy } from "./capabilities.ts";
import { requestSecret, connectChatSecret } from "./chat-secret.ts";
import { codeRunHooks } from "./code-runs.ts";
import { proposeConnectAppTool } from "./connecting.ts";
import { readDocs, searchDocs } from "./docs.ts";
import { documentTools } from "./documents.ts";
import type { ReadLog } from "./documents.ts";
import { showStepsName, withheldKind } from "./messages.ts";
import { proposeAddMcpTool } from "./propose-connector.ts";
import { proposeSoulTool } from "./propose-soul.ts";
import { reactTool } from "./react.ts";
import type { AgentApi, AgentScope } from "./scope.ts";
import { openSteps, showSteps, stepsOpenText } from "./task.ts";
import { capabilityTools, filesKnownIn } from "./tools.ts";

// The chat agent as a pi-durable extension (GRA-1529): its tools, the
// sections of its system prompt and the hooks that keep what a chat can no
// longer read from the model. pi-durable runs the loop: the model answers
// or calls tools until it answers, the transcript is stored entry by entry,
// compacted when it grows, and a turn cut short resumes. The chat's own
// object (chat/harness.ts) opens the Harness, installs a chat's
// extension for each turn, with what that turn runs with, and selects
// it for the chat's conversation only (`configure({ extensions:
// [chatAgent(...)] })`).
//
// Left out on purpose, as Claude Code and Codex do: no limit on the
// requests a turn makes, the code it runs, the dedicated tools it calls or
// the thinking it shows. A person stops a turn by cancelling it, and spend
// is recorded per request by the model gateway, capped only where nobody
// is there to stop it (chat/harness.ts `unattendedMostUsd`). Nor a request
// for an answer in words after a turn that only showed its thinking: a run
// on pi-durable never ends on such a call, as only a round whose every call
// asks to (`askQuestions`, `react`) ends a run without another request. Whether
// the person may still take a turn is the host's to check, as the gateway
// admits each request.
//
// What the chat can no longer read never reaches the model, and the chat
// keeps its context: once a code run whose result the chat holds read
// what its agent may no longer read for its person (a revoked grant, a
// team left, a document erased), the host writes one pi entry whose edits
// replace that run's result in the model's context, and what the model
// wrote after it in its turn, by a note (`withhold`). pi applies an
// entry's edits to every context it reads after it, after a restart and a
// compaction too, and keeps the entries as they were. A summary pi made
// earlier that may hold the result is replaced by a note in the same
// write. Until the host has written it, no request carries what the chat
// read and no compaction summarizes it: pi's hooks can't append to a
// transcript, only the host can.

/** What a chat's turn runs with: the tools' APIs, whom they act for, and its guards. */
export interface ChatAgent {
  /** The chat's object's env, which runs the turn's capabilities. */
  env: Env;
  apis: readonly AgentApi[];
  /** What the model reads besides the instructions: memory, skills, channel, App. */
  context: TurnContext;
  /** Whom and where the code acts for; each run adds its own ID. */
  scope: Omit<AgentScope, "runId">;
  runs: CodeRuns;
  /** Core's static assets, where the release's docs are (docs.ts). */
  assets: Fetcher;
  /** Each script's wall-clock limit (`codeTimeoutMs`). */
  codeTimeoutMs: number;
  /**
   * The chat's transcript as the turn starts: the files it read or wrote,
   * which `editFile` may change.
   */
  history: readonly Message[];
  /** Whether its teammate's desk has work in the chat (teammate-tools.ts `hasDeskWork`). */
  deskWork?: boolean;
  /** What the person typed in the chat, as a call of that desk reads it. */
  typedBy: TypedBy;
  /** Reads the chat's own log, for what the agent wrote in it (documents.ts). */
  readLog: ReadLog;
  canRequestSecret: (callId: string) => boolean;
  /** Keeps the plan call `callId` wrote (agent.ts `writeAppPlan`), or throws why there is none to write. */
  planWritten: (callId: string) => void;
  /**
   * What the person had open as they asked the turn's question, in its
   * words: told with it in each request, kept in none of what pi keeps
   * (`viewingShown`).
   */
  viewing?: { question: string; subject: QuestionSubject };
  /**
   * The note of the teammate the chat is with (agent.ts
   * `teammateNoteText`), as its person may have it told now: read for each
   * request, kept in none of what pi keeps (`teammateShown`). None in any
   * other chat. Never throws: what it couldn't give refuses the request
   * (`withheld`).
   */
  teammate?: (signal?: AbortSignal) => Promise<string | undefined>;
  /** That teammate as it is now, where it is the person's own (`workNotRemembered`). Throws where it can't be read. */
  ownSoul?: () => Promise<OwnSoul | undefined>;
  /**
   * The tool that reads several of the chat's files, each by itself
   * (read-alone.ts), where it may carry some.
   */
  readAlone?: ToolRegistration;
  /** What the tools above do as a call of theirs settles, after what every call's run does (`codeRunHooks`). */
  toolHooks: readonly HookRegistration[];
  /**
   * The tool that shows the turn's thinking in a card in its answer
   * (thinking.ts), if it may.
   */
  thinking?: ToolRegistration;
  web?: { prompt: string; tools: ToolRegistration[] } | undefined;
  /**
   * The tool that keeps what the person said worth keeping
   * (remember.ts): only in their own chat, in a turn they started.
   */
  remember?: ToolRegistration;
  /**
   * The tool that makes, changes or proposes a routine with the teammate the
   * chat is with (chat/routine-proposals.ts), if it may.
   */
  routine?: ToolRegistration;
  /** The tool that ends a routine's own turn without an answer (chat/routine-proposals.ts), in such a turn. */
  nothingNew?: ToolRegistration;
  /**
   * The tool that asks another Soul of the person's for a part of the work
   * (chat/ask-soul.ts), if it may.
   */
  askSoul?: ToolRegistration;
  /**
   * The tool that proposes what the teammate the chat is with keeps for its
   * replies (chat/teammate-notes.ts), if it may.
   */
  note?: ToolRegistration;
  /**
   * The tool that proposes another name for the teammate the chat is with
   * (chat/teammate-name.ts), if it may.
   */
  rename?: ToolRegistration;
  /**
   * The code runs whose results the chat may no longer send
   * (chat/workspace.ts), asked before every model request and every compaction.
   */
  withheld: () => Promise<ReadonlySet<string>>;
  /**
   * Whether a change this turn's code held still waits on its person
   * (chat/held/pending-write.ts): its run waits on it in pi's own round
   * (chat/held/steps.ts `heldWaits`), so no request of the turn goes meanwhile
   * (`requestRefusal`), nor a compaction starts (`beforeCompact`).
   */
  holds: () => boolean;
  /** Called as each of the turn's requests starts, before its guard. */
  asking: () => void;
  /**
   * One of the chat's pictures, for the model to see after its line
   * (`pictureLine`), unless larger than `maxBytes`: only where the turn's
   * model takes pictures; none where it doesn't, and its questions' words
   * stand alone.
   */
  picture?: (
    fileId: string,
    maxBytes: number
  ) => Promise<{ type: ChatPictureType; bytes: Uint8Array } | undefined>;
  /**
   * Stops the turn, for `reason`: a hook can't end a run itself, so the
   * host aborts the chat's conversation (`Conversation.abort`), and for
   * `agent.history_revoked` withholds what it must (`withhold`). The
   * request that found it is never sent (`guardedStream`).
   */
  stop: (reason: Error) => void;
}

/** The extension's name: one per chat, so each conversation selects only its own. */
export const chatAgentName = (chatId: string): string => `grasp.chat.${chatId}`;

/**
 * The runs whose results a conversation's context withholds (`withhold`),
 * in the same commit as the edits that keep them out: for good, as those
 * edits are, even once the chat may read them again.
 */
const WithheldDoc = defineDoc<{ runs: string[] }>({
  kind: "grasp.withheld",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  initial: () => ({ runs: [] }),
  checkpointWhen: () => true,
});

/** What a summary pi made reads as once it may hold what is withheld. */
export const withheldSummary =
  "(summary withheld: it may hold what this chat can no longer read)";

/**
 * What the host tells the turn under way that it answers (what the turn's
 * check found, chat/harness.ts): pi's steer while its tools run, else pi's
 * follow-up, which starts a run of its own once the run answers. Part of
 * the turn, as the person asked nothing.
 */
export const noticeKind = "grasp.notice";

/**
 * What the host tells the chat's agent that asks no answer (a held write
 * decided): written into its context at the next boundary, starting no run.
 */
export const noteKind = "grasp.note";

/**
 * Whether `entry` starts a turn: a question. pi's plain input doesn't: it
 * is only ever what the run is told as it goes on from a response the
 * model's limit cut off (`goOnText`), in the same turn.
 */
const startsTurn = (entry: EntryRecord): boolean => entry.kind === questionKind;

/**
 * What the model is told when its output limit cut a response off before
 * it came to anything (`leftUnfinished`): it is sent none of the call or
 * thinking cut off (`withoutCutParts`), and not told why, it would make the
 * same long call again.
 */
export const goOnText =
  "Your last response reached the model's output limit, so no tool call in it ran and nothing in it was saved. The person no longer sees any of it, so your answer must stand without it. Every step that finished before it still stands: don't repeat those. Grasp tells you this, not the person. Go on in smaller steps: think briefly, then make one short call at a time. Write one file per call, a long one first as a short version that works and then extended with edits, and split a long script into short ones.";

/**
 * How often a run goes on by itself after such a response: twice with no
 * step done in between, as a model that can't get further won't on a third
 * try, and six times for one question however far it gets, as each may
 * have cost a whole answer's tokens. Then the response stands, and the chat
 * says it reached its limit.
 */
const goesOn = { stuck: 2, question: 6 } as const;

/** Whether `part` of a response says anything: text, and not only blank. */
const hasWords = (part: AssistantMessage["content"][number]): boolean =>
  part.type === "text" && part.text.trim() !== "";

/**
 * Whether the model's output limit ended `message` before it came to
 * anything: in a tool call, which pi then never runs, or before a word of
 * its answer, as it still thought. An answer cut off in its words is no
 * such response: the person reads it as far as it came.
 */
const leftUnfinished = ({ stopReason, content }: AssistantMessage): boolean =>
  stopReason === "length" &&
  (content.some(({ type }) => type === "toolCall") ||
    content.findLast((part) => part.type === "thinking" || hasWords(part))
      ?.type !== "text");

/**
 * Whether the run may go on by itself once more (`goesOn`), counted from
 * pi's history back to the question, so a restart counts on.
 */
const mayGoOn = async (api: HookApi, context: Context): Promise<boolean> => {
  let went = 0;
  let stuck = 0;
  let stepped = false;
  let cursor: Cursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- newest first, back to the question
    const page = await api.entries(
      { order: "descending" },
      50,
      cursor,
      context
    );
    for (const entry of page.items) {
      if (startsTurn(entry)) {
        return true;
      }
      const [message] = entry.model ?? [];
      if (UserEntry.is(entry)) {
        went += 1;
        stuck += stepped ? 0 : 1;
        if (went >= goesOn.question || stuck >= goesOn.stuck) {
          return false;
        }
      } else if (ToolResultEntry.is(entry) && message?.role === "toolResult") {
        // Showing the steps list again isn't work done toward them.
        stepped ||= !message.isError && message.toolName !== showStepsName;
      }
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return true;
};

/**
 * `messages` without what the model's limit cut off in a response: its tool
 * calls, which never ran, with the results pi stands in for them; the
 * thinking and blank text it then ends in; and the whole response when it
 * was nothing else. A call cut off has half its arguments or none, which some
 * providers' requests can't be built from (a script's call to an OpenAI
 * model needs its `code`), so the chat could ask such a model nothing more;
 * and a provider may refuse thinking that nothing follows.
 */
const withoutCutParts = (messages: readonly Message[]): Message[] => {
  const kept: Message[] = [];
  let cut = false;
  for (const message of messages) {
    // pi puts a call's result right after its response. By place, not by
    // ID, as some providers give the calls of every response the same.
    if (cut && message.role === "toolResult") {
      continue;
    }
    cut = message.role === "assistant" && message.stopReason === "length";
    if (message.role !== "assistant" || !cut) {
      kept.push(message);
      continue;
    }
    const said = message.content.filter(({ type }) => type !== "toolCall");
    const content = said.slice(0, said.findLastIndex(hasWords) + 1);
    if (content.length > 0) {
      kept.push({ ...message, content });
    }
  }
  return kept;
};

// What a run read reaches the model outside its step's result in a part
// of a user message, in a tag that names the run: the recall before a
// question (`recallForTurn` in turn-recall.ts, `<recall>`), as pi takes
// nothing between an input and the run's first request; and the answer
// of a write a code step held, once decided (chat/harness.ts `#react`,
// `<decided>`), a run of its own that rests on its step's reads too; and
// the task another chat of the person's hands over (chat/ask-soul.ts,
// `<handed>`), in a run that rests on all that chat read. Each
// run has one entry in the context at most. The run is what a
// revocation or an erasure withholds it by, as a code step's result
// (`editsFor`). A tag, as Anthropic and OpenAI advise for context handed
// to a model, so it reads as structure, never as a label to write into
// the answer.

/** The tags of a part that carries what a run read (`runPart`). */
type RunTag = "recall" | "decided" | "handed";

const runPartPattern =
  /^<(?<tag>recall|decided|handed) run="(?<run>[^"\s]+)">\n(?<text>[\s\S]*)\n<\/\k<tag>>$/u;

/** A part of a user message that carries `text`, which run `runId` read. */
export const runPart = (
  tag: RunTag,
  runId: string,
  text: string
): { type: "text"; text: string } => ({
  type: "text",
  text: `<${tag} run="${runId}">\n${text}\n</${tag}>`,
});

/**
 * The reading `part`, the `index`th of its user message, carries
 * (`runPart`): its tag, its run and what it says, if it carries one.
 * Never the first part, which is a question's own words
 * (`questionContent`), however they look, or a note's lead: core puts a
 * run's part after it, so words written as such a tag never pass for one.
 */
const runPartOf = (
  part: { type: string; text?: string },
  index: number
): { tag: RunTag; run: string; text: string } | undefined => {
  if (index === 0 || part.type !== "text") {
    return undefined;
  }
  const { tag, run, text } = runPartPattern.exec(part.text ?? "")?.groups ?? {};
  return (tag === "recall" || tag === "decided" || tag === "handed") &&
    run !== undefined &&
    text !== undefined
    ? { tag, run, text }
    : undefined;
};

/** The run whose reading `part`, the `index`th of its message, carries (`runPartOf`). */
const partRunOf = (
  part: { type: string; text?: string },
  index: number
): string | undefined => runPartOf(part, index)?.run;

/**
 * A question as the model reads it: the person's words, what it is about
 * (`aboutNotes`: its subject and mentions), the note of the files it
 * carries, each picture's line, the reactions it tells of
 * (chat/reactions.ts), and what the recall before it found, each a part.
 * Kept with the question, so a summary of the chat keeps what each
 * question was about too. A picture itself is never kept here:
 * each request shows it after its line (`withPictures`).
 */
export const questionContent = (
  text: string,
  files: readonly { id: string; type: string }[],
  recall?: { runId: string; text: string },
  about: QuestionAbout = {},
  connected?: string,
  reactions?: string,
  /** The run `text` rests on, where another chat of the person's wrote it. */
  handed?: string
): UserMessage["content"] => [
  { type: "text", text: handed === undefined ? text : askedLeadText },
  ...(handed === undefined ? [] : [runPart("handed", handed, text)]),
  ...aboutNotes(about).map((note) => ({ type: "text" as const, text: note })),
  ...(files.length === 0
    ? []
    : [{ type: "text" as const, text: filesNoteText(files) }]),
  ...files
    .filter(({ type }) => isChatPictureType(type))
    .map(({ id }) => ({ type: "text" as const, text: pictureLine(id) })),
  ...(connected === undefined
    ? []
    : [{ type: "text" as const, text: connected }]),
  ...(reactions === undefined
    ? []
    : [{ type: "text" as const, text: reactions }]),
  ...(recall === undefined
    ? []
    : [runPart("recall", recall.runId, recall.text)]),
];

/** Only a separate, host-supplied part counts. Neither the person's
 * first part nor a summary quoting a note can suppress a fresh one. */
export const changedConnections = (
  messages: readonly Message[],
  connected?: string
): string | undefined => {
  if (connected === undefined) {
    return undefined;
  }
  for (const message of messages.toReversed()) {
    if (message.role !== "user" || typeof message.content === "string") {
      continue;
    }
    const note = message.content.find(
      (part, index) =>
        index > 0 &&
        part.type === "text" &&
        part.text.startsWith('<connected today="') &&
        part.text.endsWith("</connected>")
    );
    if (note?.type === "text") {
      return note.text === connected ? undefined : connected;
    }
  }
  return connected;
};

/**
 * What `questionContent` put in `message` under `tag`, if anything: what its
 * recall found, or what another chat of the person's asked in it (`handed`).
 */
export const runTextOf = (
  message: UserMessage,
  tag: "recall" | "handed"
): string | undefined =>
  typeof message.content === "string"
    ? undefined
    : message.content
        .map((part, index) => runPartOf(part, index))
        .find((found) => found?.tag === tag)?.text;

/** The person's own words of a question, as `questionContent` put them first. */
export const questionText = (message: UserMessage): string => {
  if (typeof message.content === "string") {
    return message.content;
  }
  const [first] = message.content;
  return first?.type === "text" ? first.text : "";
};

/** What a recall found, as far as `recalledOnce` reads it (brain/search.ts `forModel`). */
const recalledSchema = z.looseObject({
  returned: z.looseObject({
    evidence: z.array(z.looseObject({ text: z.string() })),
    memories: z.array(z.looseObject({ memory: z.string() })),
  }),
});

/**
 * `messages` with each passage and memory of a recall that an earlier one
 * of them holds, word for word, only named (`above`): a passage without its
 * text, a memory by its ID. It was sent, and paid for, once. A memory that
 * reads otherwise than when it was last told, as one since contested or
 * replaced does, is told whole; one that only leaves out its quote or
 * passage doesn't. Only as each request sends them, so one whose earlier
 * place is gone, summarized or withheld, is told whole again, and what
 * stays reads the same from one request to the next, as a provider's cache
 * needs. The chat keeps, shows and pins each recall whole.
 */
const recalledOnce = (messages: readonly Message[]): readonly Message[] => {
  const passages = new Set<string>();
  /** Each memory as it was last told, by its ID. */
  const last = new Map<string, Record<string, unknown>>();
  const namedIn = (text: string): string => {
    const { data: recalled } = recalledSchema.safeParse(jsonOf(text));
    if (recalled === undefined) {
      return text;
    }
    const { returned } = recalled;
    const evidence = returned.evidence.map((passage) => {
      const { text: words, ...at } = passage;
      const key = JSON.stringify([at.source, at.version, at.place, words]);
      if (passages.has(key)) {
        return { ...at, above: true };
      }
      passages.add(key);
      return passage;
    });
    const memories = returned.memories.map((found) => {
      // How this question found it is no part of what it says.
      const { match, ...says } = found;
      const { memory, quote, passage } = found;
      const told = last.get(memory);
      // A pack leaves out a quote or passage for room, or where its own
      // evidence holds the words: that takes back nothing that was told.
      const again = {
        ...says,
        quote: quote ?? told?.quote,
        passage: passage ?? told?.passage,
      };
      if (JSON.stringify(again) === JSON.stringify(told)) {
        return { memory, match, above: true };
      }
      last.set(memory, says);
      return found;
    });
    return [...evidence, ...memories].some((item) => "above" in item)
      ? JSON.stringify({
          ...recalled,
          returned: { ...returned, evidence, memories },
        })
      : text;
  };
  return messages.map((message) =>
    message.role !== "user" || typeof message.content === "string"
      ? message
      : {
          ...message,
          content: message.content.map((part, index) => {
            const found = runPartOf(part, index);
            return found?.tag === "recall"
              ? runPart("recall", found.run, namedIn(found.text))
              : part;
          }),
        }
  );
};

/** A user message with each part of a run in `withheld` (`runPart`), or all run parts when `all` is true, read as a note. */
const withRunPartsNoted = (
  message: UserMessage,
  withheld: ReadonlySet<string>,
  all = false
): { message: UserMessage; read: boolean } => {
  if (typeof message.content === "string") {
    return { message, read: false };
  }
  let read = false;
  const content = message.content.map((part, index) => {
    const run = partRunOf(part, index);
    if (run === undefined || (!all && !withheld.has(run))) {
      return part;
    }
    read = true;
    return { type: "text" as const, text: withheldResult };
  });
  return { message: read ? { ...message, content } : message, read };
};

/**
 * `messages` with every character nobody sees in a question shown, as
 * the model reads a code run's result (`unseenShown`): the person's
 * words, what someone else wrote that they carry (a mail pasted in, a
 * quoted reply in a chat app), and the notes beside them (names, files).
 * pi's summary of earlier questions is a user message of parts too, and
 * reads so as well: its summarizer read them as written. Only as each
 * request sends them: the chat keeps and shows each question as written.
 * Never a part of a run (`runPart`: a recall, a decided write's answer),
 * which its run showed so already, but for a task another chat's model wrote
 * (`<handed>`); the first part is the person's words
 * (`questionContent`), however they look, so words written as such a tag
 * are shown too. The host's own notes and notices are its own words, or
 * text alone, and stay as they are.
 */
const questionsShown = (messages: readonly Message[]): Message[] =>
  messages.map((message) =>
    message.role !== "user" || typeof message.content === "string"
      ? message
      : {
          ...message,
          content: message.content.map((part, index) => {
            const tag = runPartOf(part, index)?.tag;
            return part.type !== "text" || tag === "recall" || tag === "decided"
              ? part
              : { ...part, text: unseenShown(part.text) };
          }),
        }
  );

/** `messages` with `note` after the parts of the user message at `at`, if one is there. */
const withNote = (
  messages: readonly Message[],
  at: number,
  note: string
): readonly Message[] =>
  messages.map((message, index) =>
    index !== at || message.role !== "user"
      ? message
      : {
          ...message,
          content: [
            ...(typeof message.content === "string"
              ? [{ type: "text" as const, text: message.content }]
              : message.content),
            { type: "text", text: note },
          ],
        }
  );

/**
 * `messages` with what the person has open as they asked the turn's
 * question (`viewing`) told with it, in what is sent alone: after its own
 * parts, so nothing sent before it changes. Nowhere when the question is
 * in them no more (a summary took its place).
 */
const viewingShown = (
  messages: readonly Message[],
  viewing: ChatAgent["viewing"]
): readonly Message[] =>
  viewing === undefined
    ? messages
    : withNote(
        messages,
        messages.findLastIndex(
          (message) =>
            message.role === "user" &&
            questionText(message) === viewing.question
        ),
        viewingNoteText(viewing.subject)
      );

/**
 * `messages` with `note`, whom the chat's agent is in it
 * (`ChatAgent.teammate`), told in what is sent alone: once, after the parts
 * of its first question, or of the summary that took its place. So every
 * request has it whole, at a place that stays the same from one to the
 * next, as a provider's cache needs, and pi's log and its summaries have
 * none of it.
 */
const teammateShown = (
  messages: readonly Message[],
  note: string | undefined
): readonly Message[] =>
  note === undefined
    ? messages
    : withNote(
        messages,
        messages.findIndex(({ role }) => role === "user"),
        note
      );

/** Whether the context withholds every run in `withheld` already. */
const leftOut = (
  withheld: ReadonlySet<string>,
  runs: readonly string[]
): boolean => [...withheld].every((run) => runs.includes(run));

/** A chat's conversation, as read where its withheld runs are kept. */
export interface ChatReader {
  reader: DocumentReader;
  conversationId: ConversationId;
}

/** Whether the model may read the context as it is: nothing withheld in it. */
const mayRead = async (
  agent: Pick<ChatAgent, "withheld">,
  { reader, conversationId }: ChatReader,
  context: Context
): Promise<boolean> => {
  const withheld = await agent.withheld();
  if (withheld.size === 0) {
    return true;
  }
  const doc = await reader.snapshot(WithheldDoc, conversationId, context);
  return leftOut(withheld, doc?.runs ?? []);
};

/**
 * Whether `conversation`'s context must withhold more before its next
 * request (`withhold`): a run in `withheld` it doesn't withhold yet.
 */
export const mustWithhold = async (
  conversation: Conversation,
  withheld: ReadonlySet<string>,
  context: Context
): Promise<boolean> => {
  if (withheld.size === 0) {
    return false;
  }
  const runs = await conversation.commit(async (tx) => {
    const doc = await tx.doc(WithheldDoc, conversation.id);
    return [...doc.runs];
  }, context);
  return !leftOut(withheld, runs);
};

/** The runs whose results `message` holds: a code step's, or a part of one's (`runPart`). */
const runsIn = (message: Message): string[] => {
  if (message.role === "toolResult") {
    const run = resultRunId(message);
    return run === undefined ? [] : [run];
  }
  if (message.role !== "user" || typeof message.content === "string") {
    return [];
  }
  return message.content.flatMap((part, index) => partRunOf(part, index) ?? []);
};

/**
 * Whether `message` is an answer of the model's: not one that failed, was
 * put off or was cut off before it came to anything (`leftUnfinished`), nor
 * one that only calls tools, whose results it reads before it answers.
 */
const answers = (message: Message): boolean =>
  message.role === "assistant" &&
  (message.stopReason === "stop" || message.stopReason === "length") &&
  !leftUnfinished(message);

/**
 * A direct skill call can repeat a card selected on an earlier turn.
 * Its arguments precede the result, so find the matching calls before
 * editing the context. Keep the IDs that pair calls with their results.
 */
const withheldSkillCalls = (view: ContextView, withheld: ReadonlySet<string>) =>
  new Set(
    view.messages.flatMap((message) => {
      if (
        message.role !== "toolResult" ||
        (message.toolName !== "skillsRead" &&
          message.toolName !== "skillsSelect")
      ) {
        return [];
      }
      const run = resultRunId(message);
      return run !== undefined && withheld.has(run) ? [message.toolCallId] : [];
    })
  );

const maskSkillArguments = (
  message: Message,
  calls: ReadonlySet<string>
): Message => {
  if (message.role !== "assistant" || calls.size === 0) {
    return message;
  }
  return {
    ...message,
    content: message.content.map((block) =>
      block.type === "toolCall" && calls.has(block.id)
        ? { type: block.type, id: block.id, name: block.name, arguments: {} }
        : block
    ),
  };
};

/** Where `editsFor` is in the context, as it goes through its messages. */
interface EditState {
  after: boolean;
  unanswered: boolean;
  newlyWithheld: boolean;
}

const editMessage = (
  message: Message,
  isNote: boolean,
  withheld: ReadonlySet<string>,
  added: ReadonlySet<string>,
  skillCalls: ReadonlySet<string>,
  state: EditState
): Message => {
  if (message.role === "user") {
    const noted = withRunPartsNoted(message, withheld, isNote && state.after);
    const runs = runsIn(message);
    if (runs.some((id) => withheld.has(id))) {
      state.after = true;
      state.unanswered = true;
      state.newlyWithheld ||= runs.some((id) => added.has(id));
    }
    return noted.message;
  }
  const run = resultRunId(message);
  if (
    message.role === "toolResult" &&
    (state.after || (run !== undefined && withheld.has(run)))
  ) {
    state.after = true;
    state.unanswered = true;
    state.newlyWithheld ||= run !== undefined && added.has(run);
    return {
      ...message,
      content: [{ type: "text", text: withheldResult }],
    };
  }
  if (message.role === "assistant" && state.after) {
    state.unanswered &&= !answers(message);
    return withheldAssistant(message);
  }
  return maskSkillArguments(message, skillCalls);
};

/**
 * pi's edits that keep `withheld`'s runs out of `view`, the context as the
 * model reads it now, each replacing what one entry gives the model: the
 * result of each run in it, a code step's or a part of a run's (`runPart`:
 * a recall, a decided write's answer), read as a note, and so is
 * everything the model wrote after it in its turn, which may repeat what
 * it read, up to the next question. A notice steered in
 * mid-turn ends no turn. Nor does a question that comes before the model
 * wrote anything after what was read (a stop, then "Did it go?"; a note
 * of a decided write before the person's next message): the first answer
 * it writes then read it too. Each call keeps its ID and its result; the
 * person's words stay as they are. The note never says what was read,
 * from where or how long it was. An entry already read so gets none.
 * A response that only calls tools answers nothing: the model answers
 * once it read their results. `cut` are the runs read before pi's
 * summary's cut (`cutRuns`): one withheld read earlier in the turn the
 * context starts in notes the turn's rest, and one the model wrote no
 * answer after yet notes its first answer, whatever question came first.
 *
 * And the summary pi made at the context's head, once a run in `added`
 * has no entry in the context: that run's result came before the
 * summary's head, so the summary may say what it read. Each run has one
 * entry at most: a decided write's answer is a run of its own, which
 * rests on all its step's run read (`ChatCodeRuns.keepHeldAnswer`). It reads as
 * {@link withheldSummary} instead, and the context goes on from what pi
 * kept after it. A summary made after a run was withheld read it as a
 * note (pi summarizes the context as edited), so only `added`, the runs
 * withheld now, count. One that left no result in the chat counts too.
 *
 * When a run is newly withheld (`added`), any later turn's assistant reply
 * (and tool result) written while that run was still visible to the model
 * may have copied or paraphrased it, so those replies are withheld too once
 * as part of the same commit. Replies written in turns after the commit
 * never saw the run and stay intact. Nothing is withheld for a run that
 * recorded no source.
 */
const editsFor = (
  view: ContextView,
  withheld: ReadonlySet<string>,
  added: ReadonlySet<string>,
  cut: CutRuns
): ContextEdit[] => {
  const edits: ContextEdit[] = [];
  const skillCalls = withheldSkillCalls(view, withheld);
  const kept = new Set(
    view.entries.flatMap((entry) => (entry.model ?? []).flatMap(runsIn))
  );
  const missingAdded = [...added].some((run) => !kept.has(run));
  const summarizedAdded =
    CompactionEntry.is(view.head) &&
    cut.summarized.some((run) => added.has(run));
  // Only runs after the latest ResetEntry can have fed into a CompactionEntry
  // at `view.head`; runs that left no entry still replace the summary when no
  // reset separates them, without blanking unrelated kept turns.
  const replaceSummary =
    CompactionEntry.is(view.head) &&
    missingAdded &&
    (!cut.reset || summarizedAdded);
  // Read as a note with no answer of the model's after it yet: the next
  // it writes read it, whatever question comes first.
  const unanswered = cut.unanswered.some((run) => withheld.has(run));
  const newlyWithheld =
    summarizedAdded ||
    cut.unanswered.some((run) => added.has(run)) ||
    cut.turn.some((run) => added.has(run));
  const state: EditState = {
    unanswered,
    newlyWithheld,
    after:
      newlyWithheld || unanswered || cut.turn.some((run) => withheld.has(run)),
  };
  for (const [index, entry] of view.entries.entries()) {
    if (startsTurn(entry)) {
      state.after = state.unanswered || state.newlyWithheld;
    }
    const isNote = entry.kind === noteKind;
    const given = view.contributions[index] ?? [];
    const messages = given.map((message) =>
      editMessage(message, isNote, withheld, added, skillCalls, state)
    );
    if (JSON.stringify(messages) !== JSON.stringify(given)) {
      edits.push({ target: entry.id, action: "replace", messages });
    }
  }
  const { head } = view;
  if (replaceSummary && head !== undefined) {
    edits.push({
      target: head.id,
      action: "replace",
      messages: [
        { role: "user", content: withheldSummary, timestamp: Date.now() },
      ],
    });
  }
  return edits;
};

/** The runs read before pi's summary's cut that still count after it (`cutRuns`). */
interface CutRuns {
  /** Read earlier in the turn the context starts in. */
  turn: string[];
  /** Read after the model's last answer (`answers`), in that turn or before. */
  unanswered: string[];
  /** Every run before the summary's cut back to the latest reset (if any). */
  summarized: string[];
  /** Whether a ResetEntry separates the summary from earlier history. */
  reset: boolean;
}

/**
 * The runs read before the cut of pi's summary at `view`'s head that
 * still count after it (`CutRuns`): from the summary's first kept entry
 * back past the turn's question until an answer of the model's, read from
 * pi's history, which compaction never changes, and no further than a
 * reset, where pi's context starts. None at no summary.
 */
const cutRuns = async (
  conversation: Conversation,
  view: ContextView,
  context: Context
): Promise<CutRuns> => {
  const cut: CutRuns = {
    turn: [],
    unanswered: [],
    summarized: [],
    reset: false,
  };
  const [head, first] = view.entries;
  if (!CompactionEntry.is(head)) {
    return cut;
  }
  const anchorId = first?.id ?? head.id;
  let started = first === undefined || startsTurn(first);
  let answered = first === undefined;
  let cursor: Cursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- back to the turn's start and reset
    const page = await conversation.entries(
      { maxEntryId: anchorId },
      50,
      cursor,
      context
    );
    for (const entry of page.items) {
      if (ResetEntry.is(entry)) {
        cut.reset = true;
        return cut;
      }
      if (entry.id !== anchorId && entry.head === undefined) {
        for (const message of (entry.model ?? []).toReversed()) {
          answered ||= answers(message);
          const runs = runsIn(message);
          cut.summarized.push(...runs);
          if (!started) {
            cut.turn.push(...runs);
          }
          if (!answered) {
            cut.unanswered.push(...runs);
          }
        }
        started ||= startsTurn(entry);
      }
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return cut;
};

/**
 * Withholds from `conversation`'s context, for good, the results of the
 * runs in `withheld` it doesn't withhold yet: one pi write of the edits
 * that keep them out (`editsFor`), placed at once as the conversation is
 * idle, and the runs it now withholds (`WithheldDoc`), in one commit.
 *
 * Each compaction under way stops first, as its summary may hold what it
 * read before the write; the next reads the context as edited. A summary
 * that came while a run went waits in pi's queue (`pi.inbox`, kept through
 * a stop) for the next write with edits, and would land with this one,
 * over the context the edits were made for: a write with no edits places
 * it first. The commit is refused (`agent.busy`) should a run go,
 * anything wait in the queue, another summary head the context than the
 * one read, or any entry have come after those read (a decided write's
 * note, written in clear while its run wasn't withheld yet): the guard
 * then still holds every request, and the next turn withholds again.
 */
export const withhold = async (
  harness: Harness,
  conversation: Conversation,
  withheld: ReadonlySet<string>,
  context: Context
): Promise<void> => {
  const live = await harness.snapshot(LiveDoc, conversation.id, context);
  for (const { taskId } of live?.compactions ?? []) {
    // oxlint-disable-next-line no-await-in-loop -- one after another
    await harness.abortTask(taskId, context);
  }
  const queued = await harness.snapshot(InboxDoc, conversation.id, context);
  if ((queued?.items.length ?? 0) > 0) {
    await conversation.submit(
      { type: "write", entry: { kind: withheldKind, edits: [] } },
      context
    );
  }
  const view = await conversation.context(context);
  const cut = await cutRuns(conversation, view, context);
  const read = new Set(view.entries.map(({ id }) => id));
  await conversation.commit(async (tx) => {
    const running = await tx.doc(LiveDoc, conversation.id);
    const inbox = await tx.doc(InboxDoc, conversation.id);
    const head = await tx.latestHeadMarker(conversation.id);
    const latest = await tx.latestEntryId(conversation.id);
    if (
      running.run !== undefined ||
      inbox.items.length > 0 ||
      head?.id !== view.head?.id ||
      (latest !== undefined && !read.has(latest))
    ) {
      throw agentErrors.create("agent.busy");
    }
    const doc = await tx.doc(WithheldDoc, conversation.id);
    const added = new Set(
      [...withheld].filter((run) => !doc.runs.includes(run))
    );
    const edits = editsFor(view, withheld, added, cut);
    if (edits.length > 0) {
      await conversation.admit(tx, {
        type: "write",
        entry: { kind: withheldKind, edits },
      });
    }
    doc.runs.push(...added);
  }, context);
};

/**
 * `history` with each section of the system prompt (the APIs, memory,
 * skills) given only where it was given last: an earlier value,
 * which may hold what the chat can no longer read (memory a person lost,
 * a skill unlisted), never reaches the model, on a provider that replays
 * every system message as on one that keeps the latest. But for the person's
 * own Souls (`souls`): a list stays where it was told as long as all in it
 * still stands, so a new Soul leaves all before it as a provider has it
 * cached, and one that is gone is in none.
 * A system message left with nothing to say is dropped; one that declares
 * tools is kept.
 */
const latestSections = (history: readonly Message[]): Message[] => {
  const given = new Set<string>();
  /** The Souls as they were told last, a line for each. */
  const souls = new Set(
    history
      .flatMap((message) =>
        message.role === "system" && message.sections?.souls !== undefined
          ? [message.sections.souls]
          : []
      )
      .at(-1)
      ?.split("\n")
  );
  const kept: Message[] = [];
  for (const message of history.toReversed()) {
    if (message.role !== "system" || message.sections === undefined) {
      kept.push(message);
      continue;
    }
    const sections = Object.fromEntries(
      Object.entries(message.sections).filter(
        ([name, text]) =>
          !given.has(name) ||
          (name === "souls" &&
            text?.split("\n").every((line) => souls.has(line)) === true)
      )
    );
    for (const name of Object.keys(message.sections)) {
      given.add(name);
    }
    const { sections: _all, ...rest } = message;
    const empty =
      Object.keys(sections).length === 0 &&
      message.content.length === 0 &&
      message.toolsAdded === undefined &&
      message.toolsRemoved === undefined;
    if (!empty) {
      kept.push(
        Object.keys(sections).length === 0 ? rest : { ...rest, sections }
      );
    }
  }
  return kept.toReversed();
};

/** Why a turn stops when what it may read can't be told. */
const unreadable = (error: unknown): Error =>
  error instanceof Error
    ? error
    : new Error("What this chat may read could not be told.");

/**
 * Why no request of `chat` may go now, or none: while a change its turn
 * held still waits, as only a run that went on without the decision asks
 * then (pi ends a waiting task cut off too often, and its round with it);
 * once its context holds what is withheld, until the host withheld it
 * (`withhold`), or when that can't be told. Never throws.
 */
export const requestRefusal = async (
  agent: Pick<ChatAgent, "withheld" | "holds">,
  chat: ChatReader,
  context: Context
): Promise<Error | undefined> => {
  if (agent.holds()) {
    return agentErrors.create("agent.held_unheard");
  }
  try {
    return (await mayRead(agent, chat, context))
      ? undefined
      : agentErrors.create("agent.history_revoked");
  } catch (error) {
    return unreadable(error);
  }
};

/** A model provider's stream, as pi asks it for each request. */
export type ModelStream = (
  model: Model<Api>,
  sent: TranscriptContext,
  options?: SimpleStreamOptions
) => AssistantMessageEventStream;

/**
 * What pi reads of a request that came to no answer: failed with
 * `errorMessage`, or `aborted`, with nothing of it used.
 */
const failedResponse = (
  model: Model<Api>,
  errorMessage: string,
  stopReason: "error" | "aborted" = "error"
): AssistantMessage => ({
  role: "assistant",
  content: [],
  api: model.api,
  provider: model.provider,
  model: model.id,
  usage: noUsage,
  stopReason,
  errorMessage,
  timestamp: Date.now(),
});

/** What pi reads of a request the turn's guard stopped: never sent. */
const unsent = (model: Model<Api>): AssistantMessage =>
  failedResponse(model, "Not sent: the turn stopped.");

/**
 * A stream of one response to a request to `model`, whose events `relay`
 * pushes: it always ends with its last event (`done` or `error`), so the
 * response pi waits on (`result`) always comes. Should `relay` throw, or
 * end before it pushed one, the response failed, with why. Every stream
 * that passes a provider's events on is made here (`guardedStream`,
 * chat/harness.ts `tapped`).
 */
export const relayedStream = (
  model: Model<Api>,
  relay: (push: (event: AssistantMessageEvent) => void) => Promise<void>
): AssistantMessageEventStream => {
  const out = createAssistantMessageEventStream();
  let ended = false;
  const push = (event: AssistantMessageEvent): void => {
    if (event.type === "done" || event.type === "error") {
      ended = true;
    }
    out.push(event);
  };
  void (async () => {
    let failure: unknown;
    try {
      await relay(push);
    } catch (error) {
      failure = error;
    }
    if (!ended) {
      out.push({
        type: "error",
        reason: "error",
        error: failedResponse(
          model,
          failure instanceof Error
            ? failure.message
            : "The model's answer broke off."
        ),
      });
    }
    out.end();
  })();
  return out;
};

/**
 * `stream`, the turn's model provider, with the turn's guard read before
 * each request it sends, whatever built it: the turn's own, pi's
 * summarizer, any other. Each request a model gets passes here. One the
 * guard stops is never sent, and nothing of the chat goes: the turn stops
 * (`stop`), and pi reads the request as failed, so no summary is made of
 * it either.
 */
export const guardedStream =
  (
    agent: Pick<ChatAgent, "withheld" | "holds" | "stop">,
    chat: () => ChatReader,
    context: Context,
    stream: ModelStream
  ): ModelStream =>
  (model, sent, options) =>
    relayedStream(model, async (push) => {
      const stop = await requestRefusal(agent, chat(), context);
      // Stopped while the guard was read: nothing is sent.
      if (stop === undefined && options?.signal?.aborted === true) {
        push({
          type: "error",
          reason: "aborted",
          error: failedResponse(model, "Not sent: stopped.", "aborted"),
        });
        return;
      }
      if (stop === undefined) {
        for await (const event of stream(model, sent, options)) {
          push(event);
        }
        return;
      }
      try {
        agent.stop(stop);
      } catch {
        // Not sent all the same.
      }
      push({ type: "error", reason: "error", error: unsent(model) });
    });

/**
 * Most bytes of pictures one request shows the model: the newest that fit
 * (`withPictures`). The providers take a request of 32 MB at most, and a
 * picture goes as base64, a third larger; the rest is room for the
 * transcript, and for the turn's memory, which holds each one shown.
 */
export const picturesPerRequestMaxBytes = 10 * 1024 * 1024;

const pictureLinePattern = /^\[Picture (?<id>[^\]\s]+)\]$/u;

/** A picture as the model is shown it, with its size in bytes. */
type ShownPicture = { content: ImageContent; bytes: number } | undefined;

/** A picture of the chat, unless larger than `maxBytes`, as shown. */
type ShowPicture = (fileId: string, maxBytes: number) => Promise<ShownPicture>;

/**
 * `read`, kept for the turn: each picture shown is read from the chat's
 * files and made base64 once, though every request of the turn shows it.
 * One that didn't fit isn't read, or kept.
 */
const shown = (read: NonNullable<ChatAgent["picture"]>): ShowPicture => {
  const kept = new Map<string, NonNullable<ShownPicture>>();
  return async (fileId, maxBytes) => {
    const known = kept.get(fileId);
    if (known !== undefined) {
      return known.bytes <= maxBytes ? known : undefined;
    }
    const picture = await read(fileId, maxBytes);
    if (picture !== undefined) {
      kept.set(fileId, {
        content: {
          type: "image",
          data: toBase64(picture.bytes),
          mimeType: chatPictureTypes[picture.type],
        },
        bytes: picture.bytes.byteLength,
      });
    }
    return kept.get(fileId);
  };
};

/** `picture(fileId, maxBytes)`, or none when it can't be read. */
const shownOrNone = async (
  picture: ShowPicture,
  fileId: string,
  maxBytes: number
): Promise<ShownPicture> => {
  try {
    return await picture(fileId, maxBytes);
  } catch {
    return undefined;
  }
};

/**
 * `messages` with each picture a question carries shown after its line
 * (`pictureLine`), newest first, as many as fit in
 * {@link picturesPerRequestMaxBytes}: an older one past it keeps its line
 * alone, as does one the chat no longer has. Only a line core put after
 * the person's own words counts. Never throws, as pi sends the request
 * unchanged past a hook that throws: a picture that can't be read is left
 * out.
 */
const withPictures = async (
  messages: readonly Message[],
  picture: ShowPicture
): Promise<Message[]> => {
  let room = picturesPerRequestMaxBytes;
  const sent: Message[] = [];
  for (const message of messages.toReversed()) {
    if (message.role !== "user" || typeof message.content === "string") {
      sent.push(message);
      continue;
    }
    const content: Exclude<UserMessage["content"], string> = [];
    const parts = message.content.toReversed();
    for (const [index, part] of parts.entries()) {
      const id =
        part.type === "text" && index < parts.length - 1
          ? pictureLinePattern.exec(part.text)?.groups?.id
          : undefined;
      let image: ShownPicture;
      if (id !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- newest first, within the room left
        image = await shownOrNone(picture, id, room);
      }
      if (image !== undefined) {
        room -= image.bytes;
        content.push(image.content);
      }
      content.push(part);
    }
    sent.push({ ...message, content: content.toReversed() });
  }
  return sent.toReversed();
};

/**
 * Most calls of one round that run at once: the rest wait for a slot, in
 * the order the model made them. pi starts every call of a parallel round
 * at once, with no bound of its own. Each read here holds a run open in
 * the chat's object and calls on other objects and services (the draft, the
 * brain's stores), and a Worker invocation keeps at most six connections
 * waiting for an answer, queueing the rest: four leaves the turn's own
 * calls room. A round of more reads than this is rare; Claude Code bounds
 * its read-only calls the same way, at ten.
 */
const readsAtOnce = 4;

/** Slots for at most `most` holders at once, handed out in the order asked. */
class Slots {
  #free: number;
  readonly #waiting: PromiseWithResolvers<true>[] = [];

  constructor(most: number) {
    this.#free = most;
  }

  /**
   * Resolves once the caller holds a slot, which it gives back with
   * `release`; rejects, holding none, once `context` is cancelled first.
   */
  async take(context: Context): Promise<void> {
    if (this.#free > 0) {
      this.#free -= 1;
      return;
    }
    const turn = Promise.withResolvers<true>();
    this.#waiting.push(turn);
    try {
      await awaitWithContext(turn.promise, context);
    } catch (error) {
      const at = this.#waiting.indexOf(turn);
      if (at === -1) {
        // Handed a slot as it was stopped: the next caller takes it.
        this.release();
      } else {
        this.#waiting.splice(at, 1);
      }
      throw error;
    }
  }

  release(): void {
    const first = this.#waiting.shift();
    if (first === undefined) {
      this.#free += 1;
    } else {
      first.resolve(true);
    }
  }
}

/**
 * The turn's tools as pi runs them. A tool that declares
 * `executionMode: "parallel"` only reads, and is independent of every
 * other call: it writes nothing, never waits for the person, never ends
 * the turn and changes nothing of it. A round of such calls alone runs
 * them together, at most {@link readsAtOnce} at once. Every other tool is
 * sequential, whatever it declares, and makes its whole round one call at
 * a time, as pi has it ("One sequential call makes its whole round
 * sequential"): a write never runs beside a read that should see it, nor
 * two code runs, each an isolate of its own, beside each other. pi places
 * every round's results after its call in call order, however the calls
 * finished.
 */
const roundTools = (tools: readonly ToolRegistration[]): ToolRegistration[] => {
  const slots = new Slots(readsAtOnce);
  return tools.map((tool) =>
    tool.executionMode === "parallel"
      ? {
          ...tool,
          execute: async (args, api, context) => {
            await slots.take(context);
            try {
              // A call still under way when the turn stops ends with it, its
              // slot given back: a dedicated tool's run is closed by then
              // (tools.ts `callAs`), so nothing it still does is
              // admitted or handed on.
              return await awaitWithContext(
                tool.execute(args, api, context),
                context
              );
            } finally {
              slots.release();
            }
          },
        }
      : { ...tool, executionMode: "sequential" as const }
  );
};

/** The teammate that may answer a mail pasted in this turn's chat; none elsewhere. */
export const mailAnswererOf = ({
  asked,
  routines,
}: Pick<TurnContext, "asked" | "routines">) =>
  routines === "theirs" || asked === true ? undefined : routines;

/**
 * The APIs of the teammate the chat is with: its threads and drafts, for who
 * checks them, and the person's routines.
 */
const soulApis = ({ reviews, routines, routine }: TurnContext): AgentApi[] => [
  ...(reviews === undefined ? [] : [teammateApi(reviews)]),
  ...(routines === undefined ? [] : [routinesApi(routines)]),
  ...(routine === true ? [answerBeforeApi] : []),
];

/**
 * The tool that has the teammate the chat is with answer a mail, for
 * everyone, where they are there and alone with it, as for a routine: in an
 * extension of its own, empty until its desk has `work`, so a question queued
 * into a turn brings it into that turn (harness.ts `#admitQueued`).
 */
export const deskExtension = (
  {
    context,
    env,
    scope,
    runs,
    typedBy,
  }: Pick<ChatAgent, "context" | "env" | "runs" | "scope" | "typedBy">,
  work: boolean
): Extension => {
  const answerer = work ? mailAnswererOf(context) : undefined;
  return defineExtension({
    name: `${chatAgentName(scope.chatId)}:desk`,
    tools:
      answerer === undefined
        ? []
        : roundTools(
            capabilityTools(
              {
                env,
                apis: [teammateWriteApi(answerer, typedBy)],
                scope,
                runs,
                known: new Map(),
              },
              () => true
            )
          ),
  });
};

/** Whether `agent` offers `showSteps` and holds a turn to open steps. */
const offersSteps = (agent: ChatAgent, planning: boolean): boolean =>
  agent.context.channel === undefined &&
  !planning &&
  agent.scope.unattended !== true;

/**
 * Whether a person is there, in Grasp's own chat, to answer what the turn
 * asks. Nobody is where another chat or a routine asked it: a question
 * would end that turn with its work undone. Nor in a chat with a Soul, which
 * asks in its own words (`AgentScope.teammate`).
 */
const hasWhoToAsk = ({
  context: { asked, channel, routine },
  scope,
}: Pick<ChatAgent, "context" | "scope">): boolean =>
  channel === undefined &&
  asked !== true &&
  routine !== true &&
  scope.teammate === undefined;

/**
 * Whether an admin is there, in Grasp's own chat, to add an MCP server by the
 * card that proposes it: nobody sees that where another chat asks.
 */
const addsMcp = ({
  context: { admin, asked, channel },
}: Pick<ChatAgent, "context">): boolean =>
  channel === undefined && admin === true && asked !== true;

/**
 * A chat's agent for one turn, as a pi-durable extension: the instructions
 * and the chat's sections (each tagged by itself, as the model has always
 * read them), pi's code mode with scripts run in the person's sandbox
 * (codemode/sandbox-host.ts) and their runs (code-runs.ts), the chat's
 * capabilities as tools for scripts and the model as each says, the docs'
 * tools in a chat that builds, those that read a teammate's drafts for who
 * checks them in their chat with it, those for its person's routines
 * (`TurnContext.routines`), the one that asks another Soul of theirs, the one that puts an emoji on
 * their message in a chat with a Soul (`TurnContext.reacts`), the thinking tool where it may,
 * `askQuestions` in Grasp's own chat only, none with a Soul (bounded in a chat "Make
 * something" started), `proposePlan` there for who builds, `proposeSoul`
 * where a new Soul may be proposed (`TurnContext.souls`), and the guards
 * before every request and compaction. A turn in Plan mode
 * (`AgentScope.plan`) gets only what reads, `askQuestions` and `writeAppPlan`: its APIs hold only
 * their capabilities that read (apis.ts `apisFor`), and nothing
 * that proposes, keeps or changes anything is offered. Its system prompt
 * is the same as any turn's, so the cached prefix holds: what it is told
 * of planning comes with its question (`planNoteText`).
 */
export const chatAgent = (agent: ChatAgent): Extension[] => {
  const { env, apis, scope, runs, assets } = agent;
  const picture =
    agent.picture === undefined ? undefined : shown(agent.picture);
  const plans = offersPlans(agent.context);
  const { web } = agent;
  const told = sectionsOf({
    context: agent.context,
    plans,
    web,
  });
  const given = ({ name, text }: (typeof told.before)[number]) =>
    section(name, () => text ?? undefined, { tag: false });
  // Plan mode: only reads, asks and writes the plan (`AgentScope.plan`).
  const planning = scope.plan === true;
  const steps = offersSteps(agent, planning);
  // The files its runs and tools may write over, as this chat knows them.
  const known = filesKnownIn(agent.history);
  const sandbox = new ChatSandbox({
    remote: () => {
      // The script's run, by its call: its App calls nest under it on-prem.
      const callId = scriptCall.getStore();
      return codemodeRemote(env, scope.personId, async () =>
        callId === undefined ? undefined : await runs.of(callId)
      );
    },
    timeoutMs: agent.codeTimeoutMs,
  });
  const code = codeParts(sandbox);
  const tools: ToolRegistration[] = [
    ...(code.tools ?? []),
    ...(web ? web.tools : []),
    ...(agent.context.builds === true
      ? [searchDocs(assets), readDocs(assets)]
      : []),
    // The capabilities the model calls itself; a script's are each API's
    // own, in its namespace.
    ...capabilityTools(
      { env, apis: [...apis, ...soulApis(agent.context)], scope, runs, known },
      (each) => !callableBy(each, "code")
    ),
    ...[
      agent.routine,
      agent.nothingNew,
      agent.note,
      agent.rename,
      agent.readAlone,
      agent.thinking,
    ].filter((tool) => tool !== undefined),
    ...(agent.remember === undefined || planning ? [] : [agent.remember]),
    ...(agent.context.reacts === true ? [reactTool] : []),
    // A chat app's chat asks in words: the questions take the composer's
    // place, which only Grasp's own chat has. A chat "Make something"
    // started asks a few in all, then proposes what to make: its questions
    // are counted from the transcript, and one past them refused as asked.
    ...(hasWhoToAsk(agent)
      ? [askQuestions(questionsLeft(agent.history, agent.context.make))]
      : []),
    ...(planning ? [writeAppPlan(agent.planWritten)] : []),
    ...(plans && !planning ? [proposePlanTool(env, scope)] : []),
    ...(agent.context.souls === true ? [proposeSoulTool(env, scope)] : []),
    ...(agent.context.channel === undefined && !planning
      ? [
          ...(steps ? [showSteps] : []),
          // Not for another chat's part: only its words go back there, and a
          // file or a card would stay behind, where nobody looks.
          ...(agent.context.asked === true
            ? []
            : [
                ...documentTools(agent.readLog),
                proposeConnectAppTool(
                  env,
                  scope,
                  agent.context.routine === true
                ),
              ]),
          requestSecret(env, scope, agent.canRequestSecret),
          connectChatSecret(env, scope),
        ]
      : []),
    ...(addsMcp(agent) && !planning ? [proposeAddMcpTool(env, scope)] : []),
  ];
  return [
    defineExtension({
      name: chatAgentName(scope.chatId),
      tools: roundTools(tools),
      sections: [
        ...told.before.map(given),
        ...(code.sections ?? []),
        ...told.after.map(given),
      ],
      hooks: [
        codeRunHooks({
          env,
          scope,
          runs,
          apis,
          ended: (callId) => sandbox.ended(callId),
        }),
        ...agent.toolHooks,
        workNotRemembered(agent.ownSoul, agent.note !== undefined),
        hook(GenerationTask, {
          // Each section of the system prompt given only where it was
          // given last, so a stale one (memory a person lost) never
          // reaches the model. Whether the request may go at all, the
          // turn's provider asks (`guardedStream`). Never throws, as pi
          // sends the request unchanged past a hook that throws.
          beforeRequest: async ({ messages }, _api, { abortSignal }) => {
            agent.asking();
            const teammate = await agent.teammate?.(abortSignal);
            const sent = latestSections(
              questionsShown(
                // The teammate first: what is open goes with one question
                // alone, and would change what a cache has before it.
                viewingShown(
                  teammateShown(
                    recalledOnce(withoutCutParts(messages)),
                    teammate
                  ),
                  agent.viewing
                )
              )
            );
            return {
              messages:
                picture === undefined
                  ? sent
                  : await withPictures(sent, picture),
            };
          },
          // pi takes a response its limit cut off for the run's answer.
          // One that came to nothing goes on in the same run instead: pi
          // keeps it and what the model is told in one commit, so a
          // restart neither loses nor repeats it, a question queued
          // meanwhile goes first, a stop ends it, and its next request
          // passes every check any request does.
          // So does one that ended by itself with steps of its own list
          // still open; one cut off in its words is read as far as it came.
          onYield: async (answer, api, context) => {
            const open =
              answer.stopReason === "stop" && steps
                ? await openSteps(api, startsTurn, context)
                : [];
            return (leftUnfinished(answer) || open.length > 0) &&
              (await mayGoOn(api, context))
              ? {
                  kind: "continue" as const,
                  continue:
                    open.length > 0
                      ? stepsOpenText(open, hasWhoToAsk(agent))
                      : goOnText,
                }
              : undefined;
          },
        }),
        // pi's summarizer reads the context as stored: declined while it
        // holds what is withheld, until the host withheld it; and while a
        // change the turn held waits, as its request would stop the turn
        // (`requestRefusal`).
        hook(CompactionTask, {
          beforeCompact: async (_part, api, context) => {
            if (agent.holds()) {
              return { kind: "decline" as const };
            }
            try {
              return (await mayRead(
                agent,
                { reader: api, conversationId: api.conversationId },
                context
              ))
                ? undefined
                : { kind: "decline" as const };
            } catch {
              return { kind: "decline" as const };
            }
          },
        }),
      ],
    }),
    // Each API's capabilities a script may call, in a namespace of its
    // own: its summary in pi's code mode section, its instructions for
    // `describeNamespace`.
    ...apis
      .filter(({ capabilities }) =>
        capabilities.some((each) => callableBy(each, "code"))
      )
      .map((api) =>
        defineExtension({
          name: `${chatAgentName(scope.chatId)}:${api.name}`,
          namespace: {
            name: api.name,
            description: api.summary,
            ...(api.instructions === undefined
              ? {}
              : { instructions: api.instructions }),
          },
          tools: roundTools(
            capabilityTools({ env, apis: [api], scope, runs, known }, (each) =>
              callableBy(each, "code")
            )
          ),
        })
      ),
    // The last tools, as each comes to a chat under way, with the person's
    // first Soul or a mail: before another, pi would give the model every
    // tool once more.
    defineExtension({
      name: `${chatAgentName(scope.chatId)}:askSoul`,
      tools: roundTools([agent.askSoul].filter((tool) => tool !== undefined)),
    }),
    deskExtension(agent, agent.deskWork === true),
  ];
};
