import { agentErrors } from "@grasp-os/shared/agent";
import { chatPlanSchema } from "@grasp-os/shared/chat";
import { z } from "zod";

import type { ChatTranscript } from "./chat-transcript.ts";

// The calls of a chat's agent a person's press takes, each once
// (chats-rpc.ts): Build it the plan it proposed (`proposePlan`). Kept in
// the chat's own object beside
// its transcript, which holds the call: what a press takes is the call's
// arguments as the tool took them, never one the tool refused.

/** How each call a press takes is read again. */
export const takenSchemas = {
  proposePlan: chatPlanSchema,
};

export type TakenTool = keyof typeof takenSchemas;

/** A call a press took: its arguments as the tool took them, and when the model made it. */
export interface Taken {
  args: unknown;
  at: Date;
}

/** Where the calls of a tool a press took are kept, by call ID. */
const takenKey = (tool: TakenTool): string => `taken:${tool}`;

const takenSchema = z.array(z.string());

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
   * or one taken already. The call read first, then checked untaken and
   * marked with no await between: no other call takes it meanwhile.
   */
  async take(
    tool: TakenTool,
    callId: unknown,
    notFound: "agent.plan_not_found"
  ): Promise<Taken> {
    const call =
      typeof callId === "string"
        ? await this.#transcript.call(tool, callId)
        : undefined;
    const args = takenSchemas[tool].safeParse(call?.args);
    const taken = this.#taken(tool);
    if (
      typeof callId !== "string" ||
      call === undefined ||
      !args.success ||
      taken.includes(callId)
    ) {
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

  #taken(tool: TakenTool): string[] {
    return takenSchema.safeParse(this.#kv.get(takenKey(tool))).data ?? [];
  }
}
