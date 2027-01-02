import { appIdSchema, chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatId } from "@grasp-os/shared/ids";
import { authoritySchema } from "@grasp-os/shared/permissions";
import type {
  Authority,
  PermissionSubjectInput,
  WorkContext,
} from "@grasp-os/shared/permissions";
import type { ChatAbout } from "@grasp-os/shared/subject";
import { env } from "cloudflare:workers";

import { bindingsFor } from "../src/bindings/bindings.ts";
import type { ConnectionBinding } from "../src/connections/binding.ts";
import { workspace } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";

/** A new chat `title` of `personId`'s in their workspace `stub`. */
export const chatIn = async (
  stub: ReturnType<typeof workspace>,
  title: string,
  personId: string,
  about?: Extract<ChatAbout, { kind: "teammate" }>
): Promise<{ id: ChatId; personId: string }> => {
  const id = chatIdSchema.parse(crypto.randomUUID());
  await stub.startChat(id, personId, {
    key: crypto.randomUUID(),
    title,
    about,
    by: { type: "person", userId: personId },
  });
  return { id, personId };
};

/**
 * A new chat of `personId`'s, where the platform's assistant
 * (`chatAgentId`) works: no other agent works in a chat.
 */
export const newChat = async (
  /** Whose chat it is. */
  personId = "person-1"
): Promise<Extract<WorkContext, { type: "chat" }>> => {
  const workspaceId = personalWorkspaceId(personId);
  const { id } = await chatIn(workspace(env, workspaceId), "Chat", personId);
  return { type: "chat", workspaceId, chatId: id };
};

/** `subject` acting for `userId`, as a person using it interactively. */
export const actingFor = (
  subject: PermissionSubjectInput,
  userId: string
): Authority =>
  authoritySchema.parse({
    subject,
    onBehalfOf: userId,
    mode: "interactive",
    // An App code runs a version: its first, in these tests.
    ...(subject.type === "app" ? { appVersion: 1 } : {}),
  });

type Bindings = Awaited<ReturnType<typeof bindingsFor>>;

/**
 * The env an agent or App gets for `authority` in `context`, or where it
 * works without one: an agent in a chat of its workspace, an App as itself.
 */
export const envOf = async (
  authority: Authority,
  context?: WorkContext
): Promise<Bindings> =>
  await bindingsFor(
    env,
    authority,
    context ??
      (authority.subject.type === "app"
        ? { type: "app", appId: appIdSchema.parse(authority.subject.appId) }
        : await newChat())
  );

/**
 * Tests register no connection in connect, so a call that ends in this
 * code passed every check on its way: core's and connect's.
 */
export const reached = "connect.connection_not_found";

/** A connection's stub in an env, as App or agent code calls it. */
export const connectionIn = (
  bindings: Bindings,
  name: string
): Fetcher<ConnectionBinding> | undefined => bindings[name];
