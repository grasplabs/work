import type { Message } from "@earendil-works/pi-ai";
import { definitionToolNames } from "@grasp-os/shared/chat";

// Kept out of agent.ts so reading stored messages doesn't load the agent
// loop (Pi and TypeBox), which a chat loads at its first turn.

/**
 * The tool by which a turn shows its thinking in a card in its answer
 * (agent-thinking.ts), as its stored calls and results name it.
 */
export const showThinkingName = "show_thinking";

/**
 * The tool by which the agent keeps what a person says in their own chat
 * (agent-remember.ts), as its stored calls and results name it: the chat
 * shows each call as a line, with a notice of what was saved.
 */
export const rememberName = "remember";

/**
 * The admin-only tool that proposes adding a custom MCP server by URL
 * (agent-propose-connector.ts), showing an inline confirmation card.
 */
export const proposeAddMcpName = "proposeAddMcp";

/**
 * The web-chat tool that resolves a catalog app to connect
 * (agent-propose-connector.ts), showing an inline card linking to its page.
 */
export const proposeConnectAppName = "proposeConnectApp";

/** The tool that reads several of the chat's files, each by itself (agent-read-alone.ts). */
export const readAloneName = "readAlone";

/** The tools of a Soul's chat for its person's routines with it (chat-routines.ts). */
export const listRoutinesName = "listRoutines";
export const proposeRoutineName = "proposeRoutine";
/** And the tool of a routine's own turn, for what it answered the time before. */
export const answerBeforeName = "answerBefore";

/** The tool that asks another Soul of the person's for a part of the work (chat-ask-soul.ts). */
export const askSoulName = "askSoul";
/** The tool by which a Soul proposes what to keep for its replies (chat-teammate-notes.ts). */
export const proposeNoteName = "proposeNote";

/**
 * The tool by which a turn in Plan mode writes its plan of a change to an
 * App (agent.ts `writeAppPlan`): the chat shows its call as a card with
 * Review and Approve, never as a line.
 */
export const writeAppPlanName = "writeAppPlan";

/**
 * The tools of work that takes a while (agent-task.ts): the steps it
 * shows as it does them, and the document it ends in.
 */
export const showStepsName = "showSteps";
export const writeDocumentName = "writeDocument";

/**
 * The tool that proposes a Soul (agent-propose-soul.ts): the chat shows its
 * call as a card with a yes, never as a line.
 */
export const proposeSoulName = "proposeSoul";

/** Has a Soul answer a mail pasted in its chat (chat-teammate-tools.ts). */
export const teammateWriteName = "teammateWrite";

/**
 * The agent's tools for what it does most (agent-tools.ts) and its docs
 * tools (agent-docs.ts), as their stored calls name them: the chat shows
 * each call as one line.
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
  readAloneName,
  "teammateDesk",
  "teammateDraft",
  teammateWriteName,
  listRoutinesName,
  proposeRoutineName,
  answerBeforeName,
  askSoulName,
  proposeNoteName,
  rememberName,
  proposeAddMcpName,
  proposeConnectAppName,
] as const;

export type DedicatedToolName = (typeof dedicatedToolNames)[number];

const dedicatedNames: ReadonlySet<string> = new Set(dedicatedToolNames);

/** Whether `name` is one of the agent's dedicated tools. */
export const isDedicatedTool = (name: string): boolean =>
  dedicatedNames.has(name);

const messageRoles = new Set<unknown>([
  "system",
  "user",
  "assistant",
  "toolResult",
]);

/** One of pi's own messages, the only kind the loop makes and keeps. */
export const isMessage = (message: { role?: unknown }): message is Message =>
  messageRoles.has(message.role);
