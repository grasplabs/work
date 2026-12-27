import { writtenFiles } from "../apps/core/test/app-definitions.ts";
import { executeInObject } from "./connections-seed.ts";
import type { apiOf } from "./people.ts";

// An App's draft written as a chat's agent's `tools.buildWrite` leaves it:
// through core's own write of the draft, which keeps it in the App's
// object (core's apps/drafts/store.ts), its checkpoint then named for the chat
// as the agent's is, through the object API (`executeInObject`), and the
// App as the chat's work in the chat's own object (core's chat/work.ts):
// the local stack reaches no model.

/**
 * Writes `files` into the draft of `app` for `userId` (whose session is
 * `api`), as their agent in chat `chatId` writes them, the checkpoint
 * naming the chat; and the App as the latest the chat worked on. With
 * `definition` (its text, as `definitionText` writes it), the draft's own
 * App definition too, as the agent's definition tools leave it.
 */
export const writeDraft = async (
  api: ReturnType<typeof apiOf>["api"],
  userId: string,
  chatId: string,
  app: string,
  files: Record<string, string>,
  definition: string | null = null
): Promise<void> => {
  const subject = { kind: "app", id: app } as const;
  if (definition !== null) {
    const { revision } = await api.drafts.get(subject);
    const whole: unknown = JSON.parse(definition);
    await api.apps.define(app, revision, {
      op: "setDefinition",
      definition: whole,
    });
  }
  // Never what Grasp generates (its config, schema and
  // `server/_generated/`), which a write refuses: the agent writes its own
  // files only.
  const written = writtenFiles(files);
  if (Object.keys(written).length > 0) {
    const { revision } = await api.drafts.get(subject);
    await api.drafts.write(subject, revision, written);
  }
  const now = Date.now();
  // Named for the chat, as the agent's checkpoints are.
  await executeInObject("AppPreview", app, [
    {
      sql: "UPDATE checkpoints SET workspace_id = ?, chat_id = ? WHERE person_id = ? AND chat_id IS NULL",
      params: [`person:${userId}`, chatId, userId],
    },
  ]);
  // As the chat's object keeps it when the write asks for its turn and
  // step (`ChatSession.codeRunOf`): a write from no code run names none.
  await executeInObject("ChatSession", `person:${userId}/${chatId}`, [
    {
      sql: "DELETE FROM work WHERE subject_kind = 'app' AND subject_id = ?",
      params: [app],
    },
    {
      sql: "INSERT INTO work (subject_kind, subject_id, turn_id, call_id, at) VALUES ('app', ?, NULL, NULL, ?)",
      params: [app, now],
    },
  ]);
};
