import type {
  ChatMade,
  ChatMessage,
  ChatOutput,
  ChatOutputUpdate,
  ChatPartial,
  ChatPartialUpdate,
  ChatProvenance,
  ChatQueued,
  ChatStop,
  ChatToolEvent,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import type { ModelWait } from "@grasp-os/shared/models";

// What a follower of a chat is sent, by the chat's own object
// (chat-sockets.ts).

/** A chat as its followers see it now, besides its messages. */
export interface ChatState {
  /** The response being written, whole; `null` between responses. */
  partial: ChatPartial | null;
  /** The running code step's output so far; `null` while none runs. */
  output: ChatOutput | null;
  running: boolean;
  /** The questions sent meanwhile that its turn hasn't taken yet. */
  queued: ChatQueued[];
  stopped: ChatStop | null;
  /** Whether its last turn ended cut off, for Continue to pick up. */
  cutOff: boolean;
  held: number;
  /** Changes whenever the chat's agent writes an App's draft. */
  worked: number;
  /** Changes whenever the chat's provenance does. */
  provenanceVersion: number;
  /** Whether its turn checks the drafts it wrote now. */
  checking: boolean;
  /** What its turn's model request waits on now, if anything. */
  waiting: ModelWait | null;
}

/** A text the watcher has, and the one there is now: what it gains. */
const gained = (shown: string, now: string): { from: number; added: string } =>
  now.startsWith(shown)
    ? { from: shown.length, added: now.slice(shown.length) }
    : { from: 0, added: now };

/** What `now` adds to the response the watcher has (`shown`). */
export const partialUpdate = (
  shown: ChatPartial | null,
  now: ChatPartial | null
): ChatPartialUpdate | null => {
  if (now === null) {
    return null;
  }
  const text = gained(shown?.text ?? "", now.text);
  const reasoning = gained(shown?.reasoning ?? "", now.reasoning);
  return {
    from: text.from,
    text: text.added,
    reasoning: { from: reasoning.from, text: reasoning.added },
    code: now.code.map(({ callId, code }) => {
      const step = gained(
        shown?.code.find((before) => before.callId === callId)?.code ?? "",
        code
      );
      return { callId, from: step.from, code: step.added };
    }),
    tools: now.tools,
  };
};

/**
 * What `now` adds to the running step's output the watcher has (`shown`):
 * `undefined` when nothing changed.
 */
export const outputUpdate = (
  shown: ChatOutput | null,
  now: ChatOutput | null
): ChatOutputUpdate | null | undefined => {
  if (shown?.callId === now?.callId && shown?.text === now?.text) {
    return undefined;
  }
  if (now === null) {
    return null;
  }
  const { from, added } = gained(
    shown?.callId === now.callId ? shown.text : "",
    now.text
  );
  return { callId: now.callId, from, text: added };
};

/**
 * The update's `output` field: the whole output (`null` too) in a watch's
 * first update, which the page may apply over what an earlier watch left
 * it (after a reconnect, say); after that, there only when it changed.
 */
const outputChange = (
  shown: ChatOutput | null | undefined,
  now: ChatOutput | null
): Pick<ChatUpdate, "output"> => {
  if (shown === undefined) {
    return {
      output:
        now === null ? null : { callId: now.callId, from: 0, text: now.text },
    };
  }
  const change = outputUpdate(shown, now);
  return change === undefined ? {} : { output: change };
};

/** What a follower is sent once, in its first update. */
export interface FirstUpdate {
  /** Where its person had read to as they began to follow it. */
  seenUpTo?: number | null;
  /** Whether the chat has messages before the first it is sent, from the start. */
  older?: boolean;
  /** What the chat's answered Builds it made, from the start. */
  answeredBuilds?: ChatMade[];
}

/**
 * What one follower of a chat is sent next, as it has the chat so far.
 * Each update carries every stored message it hasn't had, in order, what
 * the response being written gained since (not all of it again), and the
 * chat's provenance only when it changed. So a response streaming in
 * token by token costs a slow connection a few small updates. A new one
 * (a follower the object lost track of in memory, as it hibernated)
 * sends the response, output and provenance whole.
 */
/**
 * Most characters of JSON of the messages one update sends again
 * (`sendAgain`), as a catch-up's frame carries (chat-transcript.ts
 * `frameBytes`): sent only in an update that carries no new frame, so one
 * update holds one frame's worth, with room for the rest of what it
 * carries within what a page's follow holds (chats-rpc.ts `maxQueuedChat`).
 * What doesn't fit goes in the updates after.
 */
const againChars = 4 * 1024 * 1024;

/**
 * Messages to send again as the chat reads them now (`ChatUpdates.next`),
 * of `ids`: those it shows, and the IDs it looked up.
 */
export type AgainReader = (ids: readonly number[]) => {
  messages: ChatMessage[];
  looked: readonly number[];
};

export class ChatUpdates {
  /** Stored messages this follower hasn't had yet, oldest first. */
  readonly #unsent: ChatMessage[] = [];
  /**
   * The IDs of messages it had that read otherwise now, to send again as
   * they read when they go (`sendAgain`): never a copy of what they say.
   */
  #again: number[] = [];
  /** Calls of the chat's code this follower hasn't had yet, oldest first. */
  readonly #unsentTools: ChatToolEvent[] = [];
  /** The response being written, as this follower has it. */
  #shown: ChatPartial | null = null;
  /** The running step's output, as this follower has it; `undefined` before its first update. */
  #shownOutput: ChatOutput | null | undefined = undefined;
  /** The provenance version this follower has; none at first. */
  #provenanceSent: number | undefined;
  /** Sent once, in the next update. */
  #first: FirstUpdate;

  constructor(first: FirstUpdate = {}) {
    this.#first = first;
  }

  /** Adds `messages` and the calls of its code `tools` to what goes next. */
  add(
    messages: readonly ChatMessage[] = [],
    tools: readonly ChatToolEvent[] = []
  ): void {
    this.#unsent.push(...messages);
    this.#unsentTools.push(...tools);
  }

  /**
   * Adds the messages `ids`, which this follower had and which read
   * otherwise now, to send again, a frame's worth in an update that sends
   * nothing new (`next`, `againLeft`), each read as it goes.
   */
  sendAgain(ids: readonly number[]): void {
    this.#again = [...new Set([...this.#again, ...ids])].toSorted(
      (a, b) => a - b
    );
  }

  /** Whether messages to send again are left for an update after the next. */
  get againLeft(): boolean {
    return this.#again.length > 0;
  }

  /** The IDs of the messages to send again, for the chat to read before `next`. */
  get againIds(): readonly number[] {
    return this.#again;
  }

  /**
   * As many of the messages to send again as fit one update, the first
   * always, as `read` reads them now: of the IDs it looked up, one gone
   * since is dropped; one it didn't look up (added since it read) waits
   * for the next update.
   */
  #againNow(read: AgainReader): ChatMessage[] {
    const { messages, looked } = read(this.#again);
    let chars = 0;
    let count = 0;
    for (const message of messages) {
      chars += JSON.stringify(message).length;
      if (chars > againChars && count > 0) {
        break;
      }
      count += 1;
    }
    const sent = messages.slice(0, count);
    const done = new Set([
      ...sent.map(({ id }) => id),
      ...[...looked].filter(
        (id) => !messages.some((message) => message.id === id)
      ),
    ]);
    this.#again = this.#again.filter((id) => !done.has(id));
    return sent;
  }

  /**
   * The next update, with the chat as it is now (`state`), as it goes out:
   * messages to send again read by `read`, the chat's own frame builder.
   */
  next(
    state: ChatState,
    provenance: () => ChatProvenance,
    read: AgainReader
  ): ChatUpdate {
    const {
      partial,
      output,
      running,
      queued,
      stopped,
      cutOff,
      held,
      worked,
      provenanceVersion,
      checking,
      waiting,
    } = state;
    const tools = this.#unsentTools.splice(0);
    const { seenUpTo, older, answeredBuilds } = this.#first;
    this.#first = {};
    const fresh = this.#unsent.splice(0);
    const update: ChatUpdate = {
      messages: fresh.length === 0 ? this.#againNow(read) : fresh,
      ...(seenUpTo === undefined ? {} : { seenUpTo }),
      ...(older === undefined ? {} : { older }),
      ...(answeredBuilds === undefined ? {} : { answeredBuilds }),
      partial: partialUpdate(this.#shown, partial),
      ...outputChange(this.#shownOutput, output),
      ...(tools.length === 0 ? {} : { tools }),
      running,
      ...(queued.length === 0 ? {} : { queued }),
      stopped,
      cutOff,
      held,
      worked,
      checking,
      waiting,
      ...(provenanceVersion === this.#provenanceSent
        ? {}
        : { provenance: provenance() }),
    };
    this.#shown = partial;
    this.#shownOutput = output;
    this.#provenanceSent = provenanceVersion;
    return update;
  }

  /** Forgets what it hadn't sent. */
  clear(): void {
    this.#unsent.length = 0;
    this.#again = [];
    this.#unsentTools.length = 0;
  }
}
