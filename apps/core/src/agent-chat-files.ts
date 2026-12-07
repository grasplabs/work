import { agentErrors } from "@grasp-os/shared/agent";
import { z } from "zod";

import { auditRefusal, auditToolCall, requireOpenRun } from "./agent-scope.ts";
import type { AgentScope } from "./agent-scope.ts";
import { chatSession } from "./durable-objects.ts";
import { isChannelWorkspace } from "./personal-workspace.ts";

/** A file ID, as core makes them. */
const fileIdSchema = z.uuid();

/**
 * One of the files attached to the chat `scope`'s code runs in, with the
 * text core read from it, as data (`env.chatReadFile`, and what reads a
 * spec from one): only while the run is open, and only one of this chat's
 * own, which its person attached; an ID the chat has no file by, or one in
 * a chat app's conversation, which carries none, is refused. The person
 * attached it for this chat's agent, so reading it records no source.
 */
export const chatFileText = async (
  env: Env,
  scope: AgentScope,
  fileId: unknown
): Promise<{ name: string; type: string; text: string }> => {
  await requireOpenRun(env, scope, "chat.readFile");
  const id = fileIdSchema.safeParse(fileId);
  const file =
    id.success && !isChannelWorkspace(scope.workspaceId)
      ? await chatSession(env, scope).file(scope.personId, id.data)
      : undefined;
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
