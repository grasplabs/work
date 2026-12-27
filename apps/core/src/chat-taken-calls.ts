import { agentErrors } from "@grasp-os/shared/agent";
import { chatSecretInputSchema } from "@grasp-os/shared/chat-asks";
import { chatPlanSchema } from "@grasp-os/shared/chat-plans";
import { z } from "zod";

// The calls of a chat's agent a person's press takes, each once
// (chats-rpc.ts): a build plan or a credential request. Kept in the
// chat's own object beside its transcript. A press takes the call's
// arguments as the tool took them, never one the tool refused.

/** How each call a press takes is read again. */
export const takenSchemas = {
  proposePlan: chatPlanSchema,
  requestSecret: chatSecretInputSchema,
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

  constructor(kv: DurableObjectStorage["kv"]) {
    this.#kv = kv;
  }

  /**
   * The arguments of the call `callId` to `tool`, as the tool took them
   * (`call`, as the transcript read it: `ChatTranscript.call`), and when
   * the model made it, while none was taken: `notFound` for a call the chat
   * doesn't hold, one the tool refused, or one taken already.
   */
  open(
    tool: TakenTool,
    callId: unknown,
    call: { args: unknown; at: number } | undefined,
    notFound: "agent.plan_not_found" | "agent.secret_not_found"
  ): Taken & { callId: string } {
    const args = takenSchemas[tool].safeParse(call?.args);
    if (
      typeof callId !== "string" ||
      call === undefined ||
      !args.success ||
      this.taken(tool, callId)
    ) {
      throw agentErrors.create(notFound);
    }
    return { callId, args: args.data, at: new Date(call.at) };
  }

  /**
   * Takes the call as `open` finds it, marked taken so none is taken twice.
   * Synchronous: no other call takes it between the check and the mark.
   */
  take(...asked: Parameters<ChatTakenCalls["open"]>): Taken {
    const [tool] = asked;
    const { callId, ...found } = this.open(...asked);
    this.mark(tool, callId);
    return found;
  }

  /** Marks the call `callId` to `tool` taken. */
  mark(tool: TakenTool, callId: string): void {
    if (!this.taken(tool, callId)) {
      this.#kv.put(takenKey(tool), [...this.#taken(tool), callId]);
    }
  }

  taken(tool: TakenTool, callId: string): boolean {
    return this.#taken(tool).includes(callId);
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
