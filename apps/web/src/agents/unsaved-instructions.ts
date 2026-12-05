import type {
  InstructionFileText,
  InstructionsApi,
} from "@grasp-os/shared/instruction-files";

import { changeFailureText } from "../core-dropped-error.ts";
import type { Session } from "../core.ts";

// Instructions typed for a new agent that couldn't be saved once the
// agent was made (manual-agent.tsx, new-agent.tsx), handed to the agent's page, which opens
// on Instructions with them as the editor's unsaved draft and why they
// weren't saved, so nothing typed is dropped. In this tab's memory alone,
// until its Instructions tab shows them (`forgetUnsaved`). The page's route
// reads them only along with the file it read for the editor
// (`agentInstructionsFor`), and reading leaves them: a read whose page
// isn't opened (a link pointed at, navigation.ts) drops nothing, and while
// the file can't be read, the editor isn't shown, and they wait for a
// read that shows them.

/** What was typed, the change its save was tried under, and why it failed. */
export interface UnsavedInstructions {
  text: string;
  change: string;
  failure: string;
}

const kept = new Map<string, UnsavedInstructions>();

/** Keeps `unsaved` for the agent `agentId`'s page. */
const keepUnsaved = (agentId: string, unsaved: UnsavedInstructions): void => {
  kept.set(agentId, unsaved);
};

/** Forgets what was kept for the agent `agentId`'s page: its editor showed it. */
export const forgetUnsaved = (agentId: string): void => {
  kept.delete(agentId);
};

/**
 * Saves `instructions` as the new agent `agentId`'s instruction file:
 * whether they were saved. Not saved, they are kept for its page with why
 * (`keepUnsaved`).
 */
export const saveFirstInstructions = async (
  session: Session,
  agentId: string,
  instructions: string
): Promise<boolean> => {
  const change = crypto.randomUUID();
  try {
    await session.instructions.save({
      file: { scope: "agent", agentId },
      change,
      text: instructions,
      after: 0,
    });
  } catch (error) {
    keepUnsaved(agentId, {
      text: instructions,
      change,
      failure: changeFailureText(error),
    });
    return false;
  }
  return true;
};

/**
 * The agent `agentId`'s instruction file for its page's editor, and what
 * its New agent page couldn't save, read only along with the file: the
 * file undefined where it isn't the person's to read (`readable` false)
 * or can't be read now, and what was typed then left waiting for the
 * next read, never dropped behind an editor that isn't shown.
 */
export const agentInstructionsFor = async (
  session: { instructions: Pick<InstructionsApi, "read"> },
  agentId: string,
  readable: boolean
): Promise<{
  instructions: InstructionFileText | null | undefined;
  unsaved: UnsavedInstructions | undefined;
}> => {
  if (!readable) {
    return { instructions: undefined, unsaved: undefined };
  }
  let instructions: InstructionFileText | null;
  try {
    instructions = await session.instructions.read({
      scope: "agent",
      agentId,
    });
  } catch {
    return { instructions: undefined, unsaved: undefined };
  }
  return { instructions, unsaved: kept.get(agentId) };
};
