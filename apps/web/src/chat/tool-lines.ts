import { definitionToolNames } from "@grasp-os/shared/chat";
import type {
  ChatAsked,
  ChatReading,
  ChatToolCall,
  ChatToolEvent,
} from "@grasp-os/shared/chat";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { formatList } from "../format.ts";
import { actionName, visibleTool } from "./answer-parts.ts";
import type { AnswerStep, StepKind } from "./answer-parts.ts";
import { stepFinished, stepStatusOf } from "./chat-states.ts";
import type { HeldStatus, StepStatus } from "./chat-states.ts";
import type { SourceName } from "./sources.tsx";
import { soulAskedOf } from "./step-result.ts";
import type { Result } from "./thread-rows.ts";
import { stepsOf } from "./turns.ts";
import type { Stepped } from "./turns.ts";

// What each step of an answer says: the tool it called, in the person's words.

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

/** `call` as it went out: of a web search, not what Grasp kept back of it. */
const sentOf = (call: ChatToolCall, result: Result | undefined): ChatToolCall =>
  result?.webQueries === undefined
    ? call
    : { ...call, input: { ...call.input, queries: result.webQueries } };

/** What the steps of a turn need to know of where the turn is. */
export interface StepContext {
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
export const useAnswerSteps = (): ((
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

/** What the questions a reply asked were about, in a line, among the answer's steps. */
export const useAskedWords = (): ((asked: ChatAsked) => string) => {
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
