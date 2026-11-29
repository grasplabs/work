import { agentErrors } from "@grasp-os/shared/agent";
import {
  agentChangeDraftSchema,
  agentDraftSchema,
} from "@grasp-os/shared/agents";
import { chatPlanSchema } from "@grasp-os/shared/chat";
import { z } from "zod";

import type { ChatTranscript } from "./chat-transcript.ts";

// The calls of a chat's agent a person's press takes, each once
// (chats-rpc.ts): Build it the plan it proposed (`proposePlan`), Make it
// the agent it drafted (`draftAgent`), Change it the change to an agent
// it drafted (`draftAgentChange`). Kept in the chat's own object beside
// its transcript, which holds the call: what a press takes is the call's
// arguments as the tool took them, never one the tool refused.

/** How each call a press takes is read again. */
export const takenSchemas = {
  proposePlan: chatPlanSchema,
  draftAgent: agentDraftSchema,
  draftAgentChange: agentChangeDraftSchema,
};

export type TakenTool = keyof typeof takenSchemas;

/** A call a press took: its arguments as the tool took them, and when the model made it. */
export interface Taken {
  args: unknown;
  at: Date;
}

/** Where the calls of a tool a press took are kept, by call ID. */
const takenKey = (tool: TakenTool): string => `taken:${tool}`;

/**
 * The agent Make it made of a draft whose instructions it couldn't save,
 * by the draft's call: its next Make it saves them to that agent, never
 * making a second.
 */
const draftMadeKey = "draftMade";

const takenSchema = z.array(z.string());
const draftMadeSchema = z.record(z.string(), z.string());

/** The calls a press took in the chat whose object holds `kv`. */
export class ChatTakenCalls {
  readonly #kv: DurableObjectStorage["kv"];
  readonly #transcript: ChatTranscript;

  constructor(kv: DurableObjectStorage["kv"], transcript: ChatTranscript) {
    this.#kv = kv;
    this.#transcript = transcript;
  }

  /**
   * The arguments of the call `callId` to `tool`, as the tool took them,
   * and when the model made it, marked taken so none is taken twice:
   * `notFound` for a call the chat doesn't hold, one the tool refused,
   * or one taken already. Synchronous: no other call takes it between the
   * check and the mark.
   */
  take(
    tool: TakenTool,
    callId: unknown,
    notFound: "agent.plan_not_found" | "agent.draft_not_found"
  ): Taken {
    const taken = this.#taken(tool);
    const call =
      typeof callId === "string" && !taken.includes(callId)
        ? this.#transcript.call(tool, callId)
        : undefined;
    const args = takenSchemas[tool].safeParse(call?.args);
    if (typeof callId !== "string" || call === undefined || !args.success) {
      throw agentErrors.create(notFound);
    }
    this.#kv.put(takenKey(tool), [...taken, callId]);
    return { args: args.data, at: new Date(call.at) };
  }

  /** Gives back the call `callId` to `tool` a press took. */
  release(tool: TakenTool, callId: string): void {
    this.#kv.put(
      takenKey(tool),
      this.#taken(tool).filter((each) => each !== callId)
    );
  }

  /** The agent Make it made of draft `callId` without its instructions; `null` for none. */
  draftMade(callId: string): string | null {
    return this.#draftMade()[callId] ?? null;
  }

  /**
   * Gives back draft `callId`, of which Make it made the agent `agentId`
   * but couldn't save its instructions: taken again, it names that agent.
   * Synchronous, so the caller keeps both in one transaction.
   */
  keepDraftMade(callId: string, agentId: string): void {
    this.#kv.put(draftMadeKey, { ...this.#draftMade(), [callId]: agentId });
    this.release("draftAgent", callId);
  }

  #taken(tool: TakenTool): string[] {
    return takenSchema.safeParse(this.#kv.get(takenKey(tool))).data ?? [];
  }

  #draftMade(): Record<string, string> {
    return draftMadeSchema.safeParse(this.#kv.get(draftMadeKey)).data ?? {};
  }
}
