import type { AgentConversation } from "../chat/assistant/conversation.ts";
import { CoreObject, withOwnObject } from "./durable-objects.ts";

/**
 * What a chat's object and a chat app conversation's (chat/session.ts,
 * channels/conversation.ts) share over RPC, and nothing else: the methods
 * the agent's tool stubs and core call on whichever holds the conversation
 * (durable-objects.ts `conversation`). Each is the conversation's own,
 * which checks its person first (`ownedBy`) where it takes one.
 */
export abstract class ConversationObject extends CoreObject {
  /**
   * The object's env for everything it does for its conversation, its
   * turns above all: the conversation answered by the object itself,
   * never through a stub back into it (durable-objects.ts `withOwnObject`).
   */
  protected readonly ownEnv = withOwnObject(this.env, this.ctx, this);

  /** The object's conversation, which its agent runs in. */
  protected abstract readonly conversation: AgentConversation;

  async holdAppCall(...args: Parameters<AgentConversation["holdAppCall"]>) {
    return await this.conversation.holdAppCall(...args);
  }

  async heldAppCalls(...args: Parameters<AgentConversation["heldAppCalls"]>) {
    return await this.conversation.heldAppCalls(...args);
  }

  async heldAppCallEnded(
    ...args: Parameters<AgentConversation["heldAppCallEnded"]>
  ) {
    return await this.conversation.heldAppCallEnded(...args);
  }

  async decideHeldAppCall(
    ...args: Parameters<AgentConversation["decideHeldAppCall"]>
  ) {
    return await this.conversation.decideHeldAppCall(...args);
  }

  async heldAppCallDecided(
    ...args: Parameters<AgentConversation["heldAppCallDecided"]>
  ) {
    await this.conversation.heldAppCallDecided(...args);
  }

  async keepHeld(...args: Parameters<AgentConversation["keepHeld"]>) {
    return await this.conversation.keepHeld(...args);
  }

  async revokeCodeRun(...args: Parameters<AgentConversation["revokeCodeRun"]>) {
    return await this.conversation.revokeCodeRun(...args);
  }

  async recordToolCall(
    ...args: Parameters<AgentConversation["recordToolCall"]>
  ) {
    await this.conversation.recordToolCall(...args);
  }

  async admitFromCodeRun(
    ...args: Parameters<AgentConversation["admitFromCodeRun"]>
  ) {
    return await this.conversation.admitFromCodeRun(...args);
  }

  async callFromCodeRun(
    ...args: Parameters<AgentConversation["callFromCodeRun"]>
  ) {
    return await this.conversation.callFromCodeRun(...args);
  }

  async recordSources(...args: Parameters<AgentConversation["recordSources"]>) {
    return await this.conversation.recordSources(...args);
  }

  async recordRunReads(
    ...args: Parameters<AgentConversation["recordRunReads"]>
  ) {
    return await this.conversation.recordRunReads(...args);
  }

  async restsOn(...args: Parameters<AgentConversation["restsOn"]>) {
    return await this.conversation.restsOn(...args);
  }

  async takeOver(...args: Parameters<AgentConversation["takeOver"]>) {
    return await this.conversation.takeOver(...args);
  }

  async answerTo(...args: Parameters<AgentConversation["answerTo"]>) {
    return await this.conversation.answerTo(...args);
  }

  async soulAnswered(...args: Parameters<AgentConversation["soulAnswered"]>) {
    await this.conversation.soulAnswered(...args);
  }

  async noteOutsideText(
    ...args: Parameters<AgentConversation["noteOutsideText"]>
  ) {
    return await this.conversation.noteOutsideText(...args);
  }

  async codeRunOf(...args: Parameters<AgentConversation["codeRunOf"]>) {
    return await this.conversation.codeRunOf(...args);
  }

  async agentMade(...args: Parameters<AgentConversation["agentMade"]>) {
    await this.conversation.agentMade(...args);
  }

  async madeByAgent(...args: Parameters<AgentConversation["madeByAgent"]>) {
    return await this.conversation.madeByAgent(...args);
  }

  async approvalStands(
    ...args: Parameters<AgentConversation["approvalStands"]>
  ) {
    return await this.conversation.approvalStands(...args);
  }

  async approvedNext(...args: Parameters<AgentConversation["approvedNext"]>) {
    return await this.conversation.approvedNext(...args);
  }

  async approvedWrote(...args: Parameters<AgentConversation["approvedWrote"]>) {
    await this.conversation.approvedWrote(...args);
  }

  async pauseApproved(...args: Parameters<AgentConversation["pauseApproved"]>) {
    await this.conversation.pauseApproved(...args);
  }

  async turnWorked(...args: Parameters<AgentConversation["turnWorked"]>) {
    return await this.conversation.turnWorked(...args);
  }

  async holdReadable(...args: Parameters<AgentConversation["holdReadable"]>) {
    return await this.conversation.holdReadable(...args);
  }

  async heldSourcesOf(...args: Parameters<AgentConversation["heldSourcesOf"]>) {
    return await this.conversation.heldSourcesOf(...args);
  }

  async typedAddresses(
    ...args: Parameters<AgentConversation["typedAddresses"]>
  ) {
    return await this.conversation.typedAddresses(...args);
  }

  async holdsChat(...args: Parameters<AgentConversation["holdsChat"]>) {
    return await this.conversation.holdsChat(...args);
  }

  async isPrivateRead(...args: Parameters<AgentConversation["isPrivateRead"]>) {
    return await this.conversation.isPrivateRead(...args);
  }

  async mustConfirmForOthers(
    ...args: Parameters<AgentConversation["mustConfirmForOthers"]>
  ) {
    return await this.conversation.mustConfirmForOthers(...args);
  }

  async markPrivateRead(
    ...args: Parameters<AgentConversation["markPrivateRead"]>
  ) {
    return await this.conversation.markPrivateRead(...args);
  }

  async turnForBrain(...args: Parameters<AgentConversation["turnForBrain"]>) {
    return await this.conversation.turnForBrain(...args);
  }

  async heldDecided(...args: Parameters<AgentConversation["heldDecided"]>) {
    await this.conversation.heldDecided(...args);
  }

  async askAfterHeld(...args: Parameters<AgentConversation["askAfterHeld"]>) {
    await this.conversation.askAfterHeld(...args);
  }

  async heldChecked(...args: Parameters<AgentConversation["heldChecked"]>) {
    await this.conversation.heldChecked(...args);
  }

  async draftWritten(...args: Parameters<AgentConversation["draftWritten"]>) {
    await this.conversation.draftWritten(...args);
  }

  async turnChecking(...args: Parameters<AgentConversation["turnChecking"]>) {
    await this.conversation.turnChecking(...args);
  }
}
