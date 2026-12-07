/**
 * Grasp's ElevenLabs agent, as a journey plays it in the browser: the
 * other side of a typed interview's conversation. Core opens the
 * conversation as on any deployment, on Grasp's key, which the stack's
 * fake ElevenLabs answers with a signed address on ElevenLabs's usual host
 * (e2e/model-fake.ts); the page joins it there with ElevenLabs's own SDK,
 * over a WebSocket, and this answers that socket as ElevenLabs's
 * conversation protocol does: the conversation's metadata as it opens,
 * then what a test's script has the agent say and do, its client tools
 * (`note`, `part`, `stop_for_now`) called and their results read, and it
 * hangs up as ElevenLabs does, closing the socket normally. Everything
 * else is the page's and core's own.
 *
 * A spoken conversation is joined over WebRTC (LiveKit), which no route
 * can stand in for: the journeys hold the interview typed, and what is
 * the same either way (the notes, the summary, agreeing, stopping for
 * now) is checked on that path.
 */
import type { Page, WebSocketRoute } from "@playwright/test";
import { z } from "zod";

/** Where the page joins a typed conversation: the signed address core hands it. */
const conversationSocket = "wss://api.elevenlabs.io/v1/convai/conversation?**";

/** A message the page sent the agent: its type, and the rest of it. */
const sentSchema = z.looseObject({ type: z.string() });
type Sent = z.output<typeof sentSchema>;

/** What the page answers a client tool call with. */
const toolResultSchema = z.object({
  type: z.literal("client_tool_result"),
  tool_call_id: z.string(),
  result: z.string(),
  is_error: z.boolean(),
});

/** One conversation, as the agent's script plays it. */
export interface Agent {
  /** The page's next message of `type` in this conversation, waited for. */
  waitFor: (type: string) => Promise<Sent>;
  /** What the page told the agent as it began (its first `contextual_update`), waited for. */
  context: () => Promise<string>;
  /** What they typed next, waited for. */
  heard: () => Promise<string>;
  /** The agent says `text`, whole, as it does in a conversation without sound. */
  says: (text: string) => void;
  /** The agent calls the page's client tool `tool`, and reads what the page answered. */
  calls: (
    tool: string,
    parameters: object
  ) => Promise<{ result: string; isError: boolean }>;
  /** The agent ends the conversation, as ElevenLabs does: the socket closes normally. */
  hangsUp: () => Promise<void>;
}

/** The conversations the page joined, as the agent played them. */
export interface Played {
  /** How many the page opened. */
  opened: number;
  /**
   * The ID core opened each under at ElevenLabs, as its address names it:
   * what core reads back once the page left it.
   */
  conversations: string[];
  /** What went wrong in a script, or in what the page sent; empty when nothing did. */
  failed: string[];
}

/** A message, as its JSON, or nothing. */
const sentOf = (message: string | Buffer): Sent | undefined => {
  if (typeof message !== "string") {
    return undefined;
  }
  try {
    return sentSchema.parse(JSON.parse(message));
  } catch {
    return undefined;
  }
};

/** The agent's side of one conversation on `socket`; what goes wrong is kept in `failed`. */
const agentOn = (socket: WebSocketRoute, failed: string[]): Agent => {
  const got: Sent[] = [];
  const waiting: { type: string; take: (sent: Sent) => void }[] = [];
  let eventId = 0;
  socket.onMessage((message) => {
    const sent = sentOf(message);
    if (sent === undefined) {
      failed.push(`the page sent what isn't a message: ${String(message)}`);
      return;
    }
    if (sent.type === "conversation_initiation_client_data") {
      // As it opens: the conversation's metadata, which the SDK waits for first.
      socket.send(
        JSON.stringify({
          type: "conversation_initiation_metadata",
          conversation_initiation_metadata_event: {
            conversation_id: `conv_${crypto.randomUUID().replaceAll("-", "")}`,
            agent_output_audio_format: "pcm_16000",
            user_input_audio_format: "pcm_16000",
          },
        })
      );
      return;
    }
    const at = waiting.findIndex(({ type }) => type === sent.type);
    if (at === -1) {
      got.push(sent);
      return;
    }
    const [waiter] = waiting.splice(at, 1);
    waiter?.take(sent);
  });
  const waitFor = async (type: string): Promise<Sent> => {
    const at = got.findIndex((sent) => sent.type === type);
    if (at !== -1) {
      const [sent] = got.splice(at, 1);
      if (sent !== undefined) {
        return sent;
      }
    }
    const coming = Promise.withResolvers<Sent>();
    waiting.push({ type, take: coming.resolve });
    return await coming.promise;
  };
  const textOf = async (type: string): Promise<string> =>
    z.object({ text: z.string() }).parse(await waitFor(type)).text;
  return {
    waitFor,
    context: async () => await textOf("contextual_update"),
    heard: async () => await textOf("user_message"),
    says: (text) => {
      eventId += 1;
      socket.send(
        JSON.stringify({
          type: "agent_response",
          agent_response_event: { agent_response: text, event_id: eventId },
        })
      );
    },
    calls: async (tool, parameters) => {
      const id = `toolu_${crypto.randomUUID().replaceAll("-", "")}`;
      socket.send(
        JSON.stringify({
          type: "client_tool_call",
          client_tool_call: {
            tool_name: tool,
            tool_call_id: id,
            parameters,
            expects_response: true,
          },
        })
      );
      // A script calls one tool at a time: the next result is this call's.
      const sent = await waitFor("client_tool_result");
      const answered = toolResultSchema.parse(sent);
      if (answered.tool_call_id !== id) {
        throw new Error(`The page answered another call than ${tool}`);
      }
      return { result: answered.result, isError: answered.is_error };
    },
    hangsUp: async () => {
      try {
        await socket.close({ code: 1000, reason: "Agent ended the call" });
      } catch {
        // The page left first.
      }
    },
  };
};

/**
 * Plays Grasp's agent on `page`: each conversation the page joins is
 * answered by `script`, with how many it joined before. What went wrong
 * in a script is kept in `failed`, for the test to show.
 */
export const playAgent = async (
  page: Page,
  script: (agent: Agent, before: number) => Promise<void>
): Promise<Played> => {
  const played: Played = { opened: 0, conversations: [], failed: [] };
  await page.routeWebSocket(conversationSocket, (socket) => {
    const before = played.opened;
    played.opened += 1;
    const address = new URL(socket.url()).searchParams;
    const id =
      address.get("conversation_id") ??
      address.get("conversation_token")?.replace(/^e2e-/u, "");
    if (id !== undefined && id !== null) {
      played.conversations.push(id);
    }
    void (async () => {
      try {
        await script(agentOn(socket, played.failed), before);
      } catch (error) {
        played.failed.push(String(error));
      }
    })();
  });
  return played;
};

/** A fact the agent writes down with `note`, in the tool's shape. */
export interface Noted {
  tag: string;
  text: string;
  record: string;
  quote: string;
}

/** The agent writes `facts` down, and puts `changes` right, with the page's `note` tool. */
export const notes = async (
  agent: Agent,
  facts: Noted[],
  changes: { id: string; text: string; record: string }[] = []
): Promise<string> => {
  const { result, isError } = await agent.calls("note", { facts, changes });
  if (isError) {
    throw new Error(`The page refused the note: ${result}`);
  }
  return result;
};

/**
 * The agent sums the interview up, as it does at its end: it goes to the
 * read-back (`part`), then says `summary`, which asks whether it is right.
 */
export const sumsUp = async (agent: Agent, summary: string): Promise<void> => {
  await agent.calls("part", { part: "readback" });
  agent.says(summary);
};

/** What a short interview's agent was told, as `shortInterview` plays it. */
export interface ShortInterview {
  /** What the page told it as it began. */
  context: string;
  /** Their answer. */
  answer: string;
  /** What the page answered its note. */
  noted: string;
  /** What they said to the summary. */
  yes: string;
}

/**
 * A short interview, as the agent holds it: it asks `first`, writes down
 * `facts` from the answer, sums it up in `summary`, hears their answer to
 * it, says goodbye and hangs up. Resolves with what it was told.
 */
export const shortInterview = async (
  agent: Agent,
  { first, facts, summary }: { first: string; facts: Noted[]; summary: string }
): Promise<ShortInterview> => {
  const context = await agent.context();
  agent.says(first);
  const answer = await agent.heard();
  const noted = await notes(agent, facts);
  await sumsUp(agent, summary);
  const yes = await agent.heard();
  agent.says("Thank you. Goodbye.");
  await agent.hangsUp();
  return { context, answer, noted, yes };
};
