import { agentErrors } from "@grasp-os/shared/agent";
import { z } from "zod";

import { auditRefusal, auditToolCall, requireOpenRun } from "./agent-scope.ts";
import type { AgentScope } from "./agent-scope.ts";
import { chatSession } from "./platform/durable-objects.ts";
import { isChannelWorkspace } from "./platform/personal-workspace.ts";

/** A file ID, as core makes them. */
const fileIdSchema = z.uuid();

/**
 * One of the files attached to the chat `scope`'s code runs in, with the
 * text core read from it; `undefined` for an ID the chat has no file by,
 * and in a chat app's conversation, which carries none. Only this chat's
 * own, which its person attached. Unaudited: its callers audit the call
 * they make of it.
 */
export const chatFileOf = async (
  env: Env,
  scope: AgentScope,
  fileId: unknown
): Promise<
  | { id: string; name: string; type: string; bytes: number; text: string }
  | undefined
> => {
  const id = fileIdSchema.safeParse(fileId);
  return id.success && !isChannelWorkspace(scope.workspaceId)
    ? await chatSession(env, scope).file(scope.personId, id.data)
    : undefined;
};

/**
 * One of the chat's files with its text, as data (`tools.chatReadFile`):
 * only while the run is open (`chatFileOf`), audited as `chat.readFile`,
 * a refusal too. The person attached it for this chat's agent, so reading
 * it records no source.
 */
export const chatFileText = async (
  env: Env,
  scope: AgentScope,
  fileId: unknown
): Promise<{ name: string; type: string; text: string }> => {
  await requireOpenRun(env, scope, "chat.readFile");
  const file = await chatFileOf(env, scope, fileId);
  if (file === undefined) {
    return await auditRefusal(
      env,
      scope,
      { method: "chat.readFile" },
      agentErrors.create("agent.file_not_found")
    );
  }
  await auditToolCall(env, scope, {
    method: "chat.readFile",
    target: { type: "chat_file", id: file.id },
    detail: { bytes: file.bytes, chars: file.text.length },
  });
  return { name: file.name, type: file.type, text: file.text };
};
