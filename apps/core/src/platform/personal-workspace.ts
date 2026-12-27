import { workspaceIdSchema } from "@grasp-os/shared/ids";
import type { WorkspaceId } from "@grasp-os/shared/ids";

/** What every person's own Workspace object's ID starts with. */
export const personalWorkspacePrefix = "person:";

/**
 * The Workspace object that holds `userId`'s chats: each person's own, so
 * one person's chats, watches and turns never load, cap or restart
 * another's. A chat's context names it (`workspaceId`), and its agent is
 * always `chatAgentId` (chat/assistant/scope.ts).
 */
export const personalWorkspaceId = (userId: string): WorkspaceId =>
  workspaceIdSchema.parse(`${personalWorkspacePrefix}${userId}`);

/** Whose personal Workspace object `name` is (`personalWorkspaceId`), if anyone's. */
export const personOfWorkspace = (
  name: string | undefined
): string | undefined =>
  name?.startsWith(personalWorkspacePrefix) === true
    ? name.slice(personalWorkspacePrefix.length)
    : undefined;

/**
 * What the workspace of every chat app conversation's ref starts with
 * (channels/conversation.ts): `channel:<person>`, never a Workspace
 * object's name. Code that reaches a person's Workspace refuses it
 * (durable-objects.ts `workspace`), so a channel conversation's ref can
 * never make one.
 */
export const channelWorkspacePrefix = "channel:";

/** The workspace of `userId`'s chat app conversations' refs. */
export const channelWorkspaceId = (userId: string): WorkspaceId =>
  workspaceIdSchema.parse(`${channelWorkspacePrefix}${userId}`);

/** Whether `workspaceId` is a chat app conversation's (`channelWorkspaceId`). */
export const isChannelWorkspace = (workspaceId: string): boolean =>
  workspaceId.startsWith(channelWorkspacePrefix);

/** Whose chat app conversations `workspaceId` names, if anyone's. */
export const personOfChannel = (workspaceId: string): string | undefined =>
  isChannelWorkspace(workspaceId)
    ? workspaceId.slice(channelWorkspacePrefix.length)
    : undefined;
