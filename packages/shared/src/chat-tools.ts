import { lazy } from "./lazy.ts";

/** Most characters of a code step's description (`scriptDescription`). */
export const chatCodeDescriptionMax = 100;

// On first use: making the first segmenter of a kind loads its break rules.
const characters = lazy(
  () => new Intl.Segmenter(undefined, { granularity: "grapheme" })
);

/** pi's line of options a script may start with (pi-codemode's source.ts). */
const scriptOptionsLine = /^\s*\/\/ @options:/u;

/**
 * What a script says it does: its first comment line (`// Counting this
 * month's invoices`, as core's chat/assistant/agent.ts `codeSection` asks),
 * after pi's line of options if it starts with one, without control and format
 * characters; cut to
 * {@link chatCodeDescriptionMax} characters. Empty for a script that
 * starts with none, or as far as it has streamed in.
 */
export const scriptDescription = (code: string): string => {
  const [first = "", second = ""] = code.trimStart().split("\n");
  const line = scriptOptionsLine.test(first) ? second : first;
  // Without characters nobody sees, which could hide or turn its words.
  const said = (/^\s*\/\/(?<said>.*)$/u.exec(line)?.groups?.said ?? "")
    .replaceAll(/[\p{Cc}\p{Cf}]/gu, "")
    .trim();
  // Cut between characters, never inside one.
  const kept = [...characters().segment(said)].slice(0, chatCodeDescriptionMax);
  return kept.map(({ segment }) => segment).join("");
};

/** Code the agent ran, or is writing, in a code step. */

export interface ChatCode {
  /** Pairs the code with its result. */
  callId: string;
  code: string;
  /**
   * What the step does, in the model's words for the person: the step's
   * label (`scriptDescription`). Empty while it hasn't arrived yet, or for
   * a step without one.
   */
  description: string;
}

/**
 * The agent's tools that change an App's definition (core's
 * chat/assistant/tools.ts), as their calls name them: the thread says of each
 * that it changed the App's definition.
 */
export const definitionToolNames = [
  "addTable",
  "addField",
  "changeField",
  "renameField",
  "renameTable",
  "setAccess",
  "addIndex",
  "addSearchIndex",
  "addBinding",
  "removeTable",
  "removeField",
  "removeIndex",
  "removeSearchIndex",
  "removeBinding",
  "bindWorkflow",
  "moveField",
  "renameFunction",
  "changeDefinition",
] as const;

/**
 * The agent's tools for what it does most and its docs tools (core's
 * chat/assistant/tools.ts and chat/assistant/docs.ts), as their stored calls
 * name them: the chat shows each call as one line.
 */
export const dedicatedToolNames = [
  "readFile",
  "writeFile",
  "editFile",
  ...definitionToolNames,
  "searchFiles",
  "searchBrain",
  "webSearch",
  "openPage",
  "connectionsList",
  "connectionsSearch",
  "connectionsDescribe",
  "skillsSelect",
  "skillsRead",
  "requestConnection",
  "editWorkflow",
  "searchDocs",
  "readDocs",
  "readAlone",
  "teammateDesk",
  "teammateDraft",
  "teammateWrite",
  "listRoutines",
  "proposeRoutine",
  "answerBefore",
  "nothingNew",
  "askSoul",
  "proposeNote",
  "proposeName",
  "remember",
  "proposeAddMcp",
  "proposeConnectApp",
] as const;

export type DedicatedToolName = (typeof dedicatedToolNames)[number];

/**
 * A call of one of the agent's tools made for what it does most (core's
 * chat/assistant/tools.ts: `writeFile`, `searchBrain`, …), which the thread
 * shows as one line saying what it did, where a code step shows its code. Its
 * result is a `result` message by the same `callId`, as a code step's is.
 */
export interface ChatToolCall {
  callId: string;
  /** The tool, by its name. */
  tool: string;
  /**
   * How many of the response's code steps (`code`) came before it: the
   * thread shows its steps in the order the response made them.
   */
  codeBefore: number;
  /**
   * What it was given, as far as it has streamed in. While the response is
   * written, each text in it is cut short (`chatToolPreviewChars`).
   */
  input: Record<string, unknown>;
}

/** Most characters of each text a tool call's input shows while it is written. */
export const chatToolPreviewChars = 200;

/**
 * How one call of the chat's code ended: done, held for the person to
 * confirm (a connection's side effect), refused (an expected error: no
 * permission, an unknown ID, a run that had ended), or failed.
 */
export type ChatToolOutcome = "ok" | "pending" | "refused" | "failed";

/**
 * One call the chat's code made to one of its agent's APIs (Code Mode),
 * as a line a page can show under the code step that made it: the call
 * the audit log records, by the same words. Its summary holds identifiers
 * and counts of what it was given and what it found, never what it read:
 * the run's ID, how many hits a search had, which connection it called.
 */
export interface ChatToolEvent {
  /** Its order in the chat: a later call has a higher ID. */
  id: number;
  /** The code step that made it (`ChatCode.callId`). */
  callId: string;
  /** The API and method, as the code called it, such as `workflows.runs`. */
  method: string;
  /** What it acted on, when the audit log names one. */
  target: { type: string; id: string } | null;
  /** Identifiers and counts of its input and result, never their content. */
  summary: Record<string, string | number | boolean | null>;
  outcome: ChatToolOutcome;
  /** Why it was refused or failed: an error code. */
  reason: string | null;
  at: string;
}

/** Most calls a chat keeps the events of: its latest. */
export const chatToolEventsKept = 200;
