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
  ChatWaits,
  ChatWork,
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
  /** How often what waits changed, over the chat's life: what `waits` is read again on, never sent. */
  held: number;
  /** What the chat's agent worked on, the most recently first. */
  worked: ChatWork[];
  /** What the chat's answers may hold. */
  provenance: ChatProvenance;
  /** What waits for its person; none before it is read. */
  waits: ChatWaits | undefined;
  /** Whether its turn checks the drafts it wrote now. */
  checking: boolean;
  /** What its turn's model request waits on now, if anything. */
  waiting: ModelWait | null;
}

/**
 * Each value's JSON, by the value: a flush hands every follower the same
 * state (chat-session.ts `#watchState`), so each list is written once.
 */
const jsonOf = new WeakMap<object, string>();

/** `value`'s JSON, written once for the same value. */
const json = (value: object): string => {
  let written = jsonOf.get(value);
  if (written === undefined) {
    written = JSON.stringify(value);
    jsonOf.set(value, written);
  }
  return written;
};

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

/**
 * What a follower is sent once, with a window of the chat (chat-transcript.ts
 * `window`), which it takes in place of the messages it had.
 */
export interface FirstUpdate {
  /** Where its person had read to as they began to follow it, from the start. */
  seenUpTo?: number | null;
  /** Whether they hadn't read messages before the window either. */
  unreadBefore?: boolean;
  /** Whether the chat has messages before the window. */
  older?: boolean;
  /** What the chat's answered Builds it made, read from the whole chat. */
  answeredBuilds?: ChatMade[];
}

/**
 * What one follower of a chat is sent next, as it has the chat so far:
 * the messages it is handed (new ones after the last it had, or a window
 * in place of them, chat-session.ts `#flush`), those it has that read
 * otherwise now, what the response being written gained since (not all
 * of it again), the calls of the chat's code since, and the chat's
 * provenance only when it changed. So a response streaming in token by
 * token costs a slow connection a few small updates. A new one (a
 * follower the object lost track of in memory, as it hibernated) sends
 * the response, output and provenance whole.
 */
export class ChatUpdates {
  /** Calls of the chat's code this follower hasn't had yet, oldest first. */
  readonly #unsentTools: ChatToolEvent[] = [];
  /** The response being written, as this follower has it. */
  #shown: ChatPartial | null = null;
  /** The running step's output, as this follower has it; `undefined` before its first update. */
  #shownOutput: ChatOutput | null | undefined = undefined;
  /** What the chat worked on, as this follower has it, as JSON; none at first. */
  #workedSent: string | undefined;
  /** The chat's provenance, as this follower has it, as JSON; none at first. */
  #provenanceSent: string | undefined;
  /** What waits for the chat's person, as this follower has it, as JSON; none at first. */
  #waitsSent: string | undefined;
  /** Sent once, in the next update. */
  #first: FirstUpdate;

  /**
   * The count of the chat's messages that read otherwise this follower
   * was sent through (chat-session.ts `#replaced`); none for one it has
   * nothing of yet, or the object lost track of, which is sent what reads
   * otherwise now whole.
   */
  replacedThrough: number | undefined;

  constructor(first: FirstUpdate = {}, replacedThrough?: number) {
    this.#first = first;
    this.replacedThrough = replacedThrough;
  }

  /** Adds the calls of the chat's code `tools` to what goes next. */
  addTools(tools: readonly ChatToolEvent[]): void {
    this.#unsentTools.push(...tools);
  }

  /**
   * The next update, with the chat as it is now (`state`), as it goes out:
   * `messages` new to the follower (or its window), and `replaced`, those
   * it has, as they read now.
   */
  next(
    state: ChatState,
    messages: ChatMessage[],
    replaced: ChatMessage[]
  ): ChatUpdate {
    const {
      partial,
      output,
      running,
      queued,
      stopped,
      cutOff,
      worked,
      provenance,
      waits,
      checking,
      waiting,
    } = state;
    // Each whole, and only when it isn't what the follower has.
    const workedNow = json(worked);
    const provenanceNow = json(provenance);
    const waitsNow = waits === undefined ? this.#waitsSent : json(waits);
    const tools = this.#unsentTools.splice(0);
    const { seenUpTo, unreadBefore, older, answeredBuilds } = this.#first;
    this.#first = {};
    const update: ChatUpdate = {
      messages,
      ...(replaced.length === 0 ? {} : { replaced }),
      ...(seenUpTo === undefined ? {} : { seenUpTo }),
      ...(unreadBefore === true ? { unreadBefore: true as const } : {}),
      ...(older === undefined ? {} : { older }),
      ...(answeredBuilds === undefined ? {} : { answeredBuilds }),
      partial: partialUpdate(this.#shown, partial),
      ...outputChange(this.#shownOutput, output),
      ...(tools.length === 0 ? {} : { tools }),
      running,
      ...(queued.length === 0 ? {} : { queued }),
      stopped,
      cutOff,
      ...(workedNow === this.#workedSent ? {} : { worked }),
      checking,
      waiting,
      ...(provenanceNow === this.#provenanceSent ? {} : { provenance }),
      ...(waitsNow === this.#waitsSent ? {} : { waits }),
    };
    this.#shown = partial;
    this.#shownOutput = output;
    this.#workedSent = workedNow;
    this.#provenanceSent = provenanceNow;
    this.#waitsSent = waitsNow;
    return update;
  }
}
