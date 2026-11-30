import { DurableObject } from "cloudflare:workers";

import type { AgentConversation } from "./agent-conversation.ts";

/**
 * Each object's conversation (`holding`), for `ConversationObject`'s
 * methods: a base class can't read its subclass's private field.
 */
const conversations = new WeakMap<ConversationObject, AgentConversation>();

/** Holds `conversation` as `object`'s, for the methods they share; answers it. */
export const holding = (
  object: ConversationObject,
  conversation: AgentConversation
): AgentConversation => {
  conversations.set(object, conversation);
  return conversation;
};

const held = (object: ConversationObject): AgentConversation => {
  const conversation = conversations.get(object);
  if (conversation === undefined) {
    throw new Error("Expected the object to hold its conversation");
  }
  return conversation;
};

/**
 * What a chat's object and a chat app conversation's (chat-session.ts,
 * channel-conversation.ts) share over RPC, and nothing else: the methods
 * the agent's tool stubs and core call on whichever holds the conversation
 * (durable-objects.ts `conversation`). Each is the conversation's own,
 * which checks its person first (`ownedBy`) where it takes one.
 */
export abstract class ConversationObject extends DurableObject<Env> {
  async holdAppCall(...args: Parameters<AgentConversation["holdAppCall"]>) {
    return await held(this).holdAppCall(...args);
  }

  async heldAppCalls(...args: Parameters<AgentConversation["heldAppCalls"]>) {
    return await held(this).heldAppCalls(...args);
  }

  async decideHeldAppCall(
    ...args: Parameters<AgentConversation["decideHeldAppCall"]>
  ) {
    return await held(this).decideHeldAppCall(...args);
  }

  async heldAppCallDecided(
    ...args: Parameters<AgentConversation["heldAppCallDecided"]>
  ) {
    await held(this).heldAppCallDecided(...args);
  }

  async keepHeld(...args: Parameters<AgentConversation["keepHeld"]>) {
    return await held(this).keepHeld(...args);
  }

  async revokeCodeRun(...args: Parameters<AgentConversation["revokeCodeRun"]>) {
    return await held(this).revokeCodeRun(...args);
  }

  async recordToolCall(
    ...args: Parameters<AgentConversation["recordToolCall"]>
  ) {
    await held(this).recordToolCall(...args);
  }

  async admitFromCodeRun(
    ...args: Parameters<AgentConversation["admitFromCodeRun"]>
  ) {
    return await held(this).admitFromCodeRun(...args);
  }

  async callFromCodeRun(
    ...args: Parameters<AgentConversation["callFromCodeRun"]>
  ) {
    return await held(this).callFromCodeRun(...args);
  }

  async recordSources(...args: Parameters<AgentConversation["recordSources"]>) {
    return await held(this).recordSources(...args);
  }

  async recordRunReads(
    ...args: Parameters<AgentConversation["recordRunReads"]>
  ) {
    return await held(this).recordRunReads(...args);
  }

  async noteOutsideText(
    ...args: Parameters<AgentConversation["noteOutsideText"]>
  ) {
    return await held(this).noteOutsideText(...args);
  }

  async codeRunOf(...args: Parameters<AgentConversation["codeRunOf"]>) {
    return await held(this).codeRunOf(...args);
  }

  async worked(...args: Parameters<AgentConversation["worked"]>) {
    return await held(this).worked(...args);
  }

  async turnWorked(...args: Parameters<AgentConversation["turnWorked"]>) {
    return await held(this).turnWorked(...args);
  }

  async heldSourcesOf(...args: Parameters<AgentConversation["heldSourcesOf"]>) {
    return await held(this).heldSourcesOf(...args);
  }

  async typedAddresses(
    ...args: Parameters<AgentConversation["typedAddresses"]>
  ) {
    return await held(this).typedAddresses(...args);
  }

  async holdsChat(...args: Parameters<AgentConversation["holdsChat"]>) {
    return await held(this).holdsChat(...args);
  }

  async isPrivateRead(...args: Parameters<AgentConversation["isPrivateRead"]>) {
    return await held(this).isPrivateRead(...args);
  }

  async markPrivateRead(
    ...args: Parameters<AgentConversation["markPrivateRead"]>
  ) {
    return await held(this).markPrivateRead(...args);
  }

  async turnForBrain(...args: Parameters<AgentConversation["turnForBrain"]>) {
    return await held(this).turnForBrain(...args);
  }

  async heldDecided(...args: Parameters<AgentConversation["heldDecided"]>) {
    await held(this).heldDecided(...args);
  }

  async draftWritten(...args: Parameters<AgentConversation["draftWritten"]>) {
    await held(this).draftWritten(...args);
  }

  async turnChecking(...args: Parameters<AgentConversation["turnChecking"]>) {
    await held(this).turnChecking(...args);
  }
}
