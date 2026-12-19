import { vi } from "vite-plus/test";
import { z } from "zod";

// For tests: ElevenLabs's side of a typed interview's conversation, the
// WebSocket its own SDK opens to the signed address core hands the page,
// answered as ElevenLabs's conversation protocol opens (its metadata, which
// the SDK waits for), then saying what a test has the agent say. Undone by
// `vi.unstubAllGlobals()`.

/** A message the page sent the agent: its type, and the rest of it. */
const sentSchema = z.looseObject({ type: z.string() });
export type AgentHeard = z.output<typeof sentSchema>;

/** One conversation's socket, as the agent holds it. */
export interface AgentSide {
  /** What the page sent, in order. */
  readonly heard: AgentHeard[];
  /** How often the page closed it. */
  closed: number;
  /** The agent says `text`, whole, as it does in a conversation without sound. */
  says: (text: string) => void;
  /** The agent calls the page's client tool `tool`. */
  calls: (tool: string, parameters: object) => void;
  /** The connection drops, as a network does: closed by neither side. */
  drops: () => void;
  /** The agent hangs up normally after saying goodbye. */
  finishes: () => void;
}

/** Answers every WebSocket the page opens as the agent: the conversations, in order. */
export const agentSockets = (onOpening?: () => void): AgentSide[] => {
  const opened: AgentSide[] = [];
  class AgentSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = AgentSocket.CONNECTING;
    binaryType = "blob";
    readonly #side: AgentSide;
    #events = 0;

    constructor() {
      super();
      this.#side = {
        heard: [],
        closed: 0,
        says: (text) => {
          this.#events += 1;
          this.#receive({
            type: "agent_response",
            agent_response_event: {
              agent_response: text,
              event_id: this.#events,
            },
          });
        },
        calls: (tool, parameters) => {
          this.#events += 1;
          this.#receive({
            type: "client_tool_call",
            client_tool_call: {
              tool_name: tool,
              tool_call_id: `call_${this.#events}`,
              parameters,
              expects_response: true,
            },
          });
        },
        finishes: () => {
          this.close();
        },
        drops: () => {
          this.readyState = AgentSocket.CLOSED;
          this.dispatchEvent(new CloseEvent("close", { code: 1006 }));
        },
      };
      opened.push(this.#side);
      onOpening?.();
      queueMicrotask(() => {
        this.readyState = AgentSocket.OPEN;
        this.dispatchEvent(new Event("open"));
      });
    }

    #receive(message: object): void {
      this.dispatchEvent(
        new MessageEvent("message", { data: JSON.stringify(message) })
      );
    }

    send(data: string): void {
      const sent = sentSchema.parse(JSON.parse(data));
      this.#side.heard.push(sent);
      if (sent.type === "conversation_initiation_client_data") {
        queueMicrotask(() => {
          this.#receive({
            type: "conversation_initiation_metadata",
            conversation_initiation_metadata_event: {
              conversation_id: "conv_1",
              agent_output_audio_format: "pcm_16000",
              user_input_audio_format: "pcm_16000",
            },
          });
        });
      }
    }

    close(code = 1000): void {
      this.#side.closed += 1;
      if (this.readyState === AgentSocket.CLOSED) {
        return;
      }
      this.readyState = AgentSocket.CLOSED;
      this.dispatchEvent(new CloseEvent("close", { code }));
    }
  }
  vi.stubGlobal("WebSocket", AgentSocket);
  return opened;
};
