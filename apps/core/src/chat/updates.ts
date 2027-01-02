import type {
  ChatBinding,
  ChatMessage,
  ChatPartial,
  ChatPartialUpdate,
  ChatProvenance,
  ChatQueued,
  ChatReading,
  ChatStop,
  ChatWaits,
  ChatWork,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import type { ChatToolEvent } from "@grasp-os/shared/chat-tools";
import type { ModelWait } from "@grasp-os/shared/models";

// What a follower of a chat is sent, by the chat's own object
// (sockets.ts).

/** A chat as its followers see it now, besides its messages. */
export interface ChatState {
  /** The response being written, whole; `null` between responses. */
  partial: ChatPartial | null;
  running: boolean;
  /** The questions sent meanwhile that its turn hasn't taken yet. */
  queued: ChatQueued[];
  stopped: ChatStop | null;
  /** Whether its last turn ended cut off, for Continue to pick up. */
  cutOff: boolean;
  /** Whether what cut it off passes by itself (`TurnShown.passes`), never sent. */
  passes: boolean;
  /** How often what waits changed, over the chat's life: what `waits` is read again on, never sent. */
  held: number;
  /** What the chat's agent worked on, the most recently first. */
  worked: ChatWork[];
  /** What the chat is about, its mode and its latest plan. */
  binding: ChatBinding;
  /** What the chat's answers may hold. */
  provenance: ChatProvenance;
  /** What waits for its person; none before it is read. */
  waits: ChatWaits | undefined;
  /** Whether its turn checks the drafts it wrote now. */
  checking: boolean;
  /** What its turn's model request waits on now, if anything. */
  waiting: ModelWait | null;
  /** How far its call that reads many files is, if one does. */
  reading: ChatReading | null;
}

/**
 * Each value's JSON, by the value: a flush hands every follower the same
 * state (session.ts `#watchState`), so each list is written once.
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
    code: now.code.map(({ callId, code, description }) => {
      const step = gained(
        shown?.code.find((before) => before.callId === callId)?.code ?? "",
        code
      );
      return { callId, from: step.from, code: step.added, description };
    }),
    tools: now.tools,
    ...(now.thinkingMs === undefined ? {} : { thinkingMs: now.thinkingMs }),
    ...(now.taskCall === true ? { taskCall: true } : {}),
    ...(now.documents === undefined
      ? {}
      : {
          documents: now.documents.map((document) => {
            const { from, added } = gained(
              shown?.documents?.find(({ callId }) => callId === document.callId)
                ?.markdown ?? "",
              document.markdown
            );
            return { ...document, from, markdown: added };
          }),
        }),
  };
};

/** Whether `now` is `shown` with no more than further words of the documents it writes. */
export const onlyWritesOn = (
  shown: ChatPartial | null,
  now: ChatPartial | null
): boolean =>
  shown?.documents !== undefined &&
  shown.documents.length === now?.documents?.length &&
  JSON.stringify({ ...shown, documents: [] }) ===
    JSON.stringify({ ...now, documents: [] });

/**
 * What a follower is sent once, with a window of the chat (transcript.ts
 * `window`), which it takes in place of the messages it had.
 */
export interface FirstUpdate {
  /** Where the person had read to, so opening the chat lands on an unread answer. */
  seenUpTo?: number | null;
  /** Whether the chat has messages before the window. */
  older?: boolean;
}

/**
 * What one follower of a chat is sent next, as it has the chat so far:
 * the messages it is handed (new ones after the last it had, or a window
 * in place of them, session.ts `#flush`), those it has that read
 * otherwise now, what the response being written gained since (not all
 * of it again), the calls of the chat's code since, and the chat's
 * provenance only when it changed. So a response streaming in token by
 * token costs a slow connection a few small updates. A new one (a
 * follower the object lost track of in memory, as it hibernated) sends
 * the response and provenance whole.
 */
export class ChatUpdates {
  /** Calls of the chat's code this follower hasn't had yet, oldest first. */
  readonly #unsentTools: ChatToolEvent[] = [];
  /** The response being written, as this follower has it. */
  #shown: ChatPartial | null = null;
  /** What the chat worked on, as this follower has it, as JSON; none at first. */
  #workedSent: string | undefined;
  /** What the chat is about, as this follower has it, as JSON; none at first. */
  #bindingSent: string | undefined;
  /** The chat's provenance, as this follower has it, as JSON; none at first. */
  #provenanceSent: string | undefined;
  /** What waits for the chat's person, as this follower has it, as JSON; none at first. */
  #waitsSent: string | undefined;
  /** Sent once, in the next update. */
  #first: FirstUpdate;

  /**
   * The count of the chat's messages that read otherwise this follower
   * was sent through (session.ts `#replaced`); none for one it has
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
    replaced: ChatMessage[],
    more: boolean
  ): ChatUpdate {
    const {
      partial,
      running,
      queued,
      stopped,
      cutOff,
      worked,
      binding,
      provenance,
      waits,
      checking,
      waiting,
      reading,
    } = state;
    // Each whole, and only when it isn't what the follower has.
    const workedNow = json(worked);
    const bindingNow = json(binding);
    const provenanceNow = json(provenance);
    const waitsNow = waits === undefined ? this.#waitsSent : json(waits);
    const tools = this.#unsentTools.splice(0);
    const first = this.#first;
    this.#first = {};
    const update: ChatUpdate = {
      messages,
      ...(more ? { more } : {}),
      ...(replaced.length === 0 ? {} : { replaced }),
      ...first,
      partial: partialUpdate(this.#shown, partial),
      ...(tools.length === 0 ? {} : { tools }),
      ...(reading === null ? {} : { reading }),
      running,
      ...(queued.length === 0 ? {} : { queued }),
      stopped,
      cutOff,
      ...(workedNow === this.#workedSent ? {} : { worked }),
      ...(bindingNow === this.#bindingSent ? {} : { binding }),
      checking,
      waiting,
      ...(provenanceNow === this.#provenanceSent ? {} : { provenance }),
      ...(waitsNow === this.#waitsSent ? {} : { waits }),
    };
    this.#shown = partial;
    this.#workedSent = workedNow;
    this.#bindingSent = bindingNow;
    this.#provenanceSent = provenanceNow;
    this.#waitsSent = waitsNow;
    return update;
  }
}
