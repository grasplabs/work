import type { Message } from "@earendil-works/pi-ai";
import { dedicatedToolNames } from "@grasp-os/shared/chat-tools";
import type { DedicatedToolName } from "@grasp-os/shared/chat-tools";

// Kept out of agent.ts so reading stored messages doesn't load the agent
// loop (Pi and TypeBox), which a chat loads at its first turn.

/**
 * The tool by which a turn shows its thinking in a card in its answer
 * (thinking.ts), as its stored calls and results name it.
 */
export const showThinkingName = "show_thinking";

/**
 * The tool by which the agent keeps what a person says in their own chat
 * (remember.ts), as its stored calls and results name it: the chat
 * shows each call as a line, with a notice of what was saved.
 */
export const rememberName = "remember" satisfies DedicatedToolName;

/**
 * The tool that proposes what to make (agent.ts), whose result holds the
 * apps the plan needs connected (plan-needs.ts).
 */
export const proposePlanName = "proposePlan";

/**
 * The admin-only tool that proposes adding a custom MCP server by URL
 * (propose-connector.ts), showing an inline confirmation card.
 */
export const proposeAddMcpName = "proposeAddMcp" satisfies DedicatedToolName;

/**
 * The web-chat tool that resolves a catalog app to connect
 * (propose-connector.ts), showing an inline card linking to its page.
 */
export const proposeConnectAppName =
  "proposeConnectApp" satisfies DedicatedToolName;

/**
 * The tool that reads several of the chat's files, each by itself
 * (read-alone.ts).
 */
export const readAloneName = "readAlone" satisfies DedicatedToolName;

/**
 * The tools of a Soul's chat for its person's routines with it
 * (chat/routine-proposals.ts).
 */
export const listRoutinesName = "listRoutines" satisfies DedicatedToolName;
export const proposeRoutineName = "proposeRoutine" satisfies DedicatedToolName;
/** And the tools of a routine's own turn: for what it answered the time before, and to end without an answer. */
export const answerBeforeName = "answerBefore" satisfies DedicatedToolName;
export const nothingNewName = "nothingNew" satisfies DedicatedToolName;

/**
 * The tool that asks another Soul of the person's for a part of the work
 * (chat/ask-soul.ts).
 */
export const askSoulName = "askSoul" satisfies DedicatedToolName;
/**
 * The tool by which a Soul proposes what to keep for its replies
 * (chat/teammate-notes.ts).
 */
export const proposeNoteName = "proposeNote" satisfies DedicatedToolName;
/** The tool by which a Soul proposes another name for itself (chat/teammate-name.ts). */
export const proposeNameName = "proposeName" satisfies DedicatedToolName;

/**
 * The tool by which a turn in Plan mode writes its plan of a change to an
 * App (agent.ts `writeAppPlan`): the chat shows its call as a card with
 * Review and Approve, never as a line.
 */
export const writeAppPlanName = "writeAppPlan";

/** The tool of work that takes a while (task.ts): the steps it shows as it does them. */
export const showStepsName = "showSteps";

/**
 * The tools of what the agent writes for its person to keep or pass on
 * (documents.ts): a document or slides, a spreadsheet, a change to one, and
 * reading one again.
 */
export const writeDocumentName = "writeDocument";
export const writeSheetName = "writeSheet";
export const changeDocumentName = "changeDocument";
export const readDocumentName = "readDocument";

/** The entry that withholds results from the model (chat-agent.ts `withhold`): pi's edits alone, nothing shown. */
export const withheldKind = "grasp.withheld";

/** The tools whose call is work for the person to see: words beside one are a progress note. */
export const taskToolNames: ReadonlySet<string> = new Set([
  showStepsName,
  writeDocumentName,
  writeSheetName,
  changeDocumentName,
]);

/**
 * The tool that proposes a Soul (propose-soul.ts): the chat shows its
 * call as a card with a yes, never as a line.
 */
export const proposeSoulName = "proposeSoul";

/**
 * The tool by which a Soul puts an emoji on what its person wrote
 * (react.ts): the chat shows it there, never as a line.
 */
export const reactName = "react";

/** Has a Soul answer a mail pasted in its chat (chat/teammate-tools.ts). */
export const teammateWriteName = "teammateWrite" satisfies DedicatedToolName;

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
