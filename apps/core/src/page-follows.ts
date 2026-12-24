import { agentErrors } from "@grasp-os/shared/agent";
import { authErrors } from "@grasp-os/shared/errors";

import { callbackFor, isStub } from "./page-callbacks.ts";
import type { Refusals, StillOpen } from "./page-callbacks.ts";
import { watchEnds } from "./socket-watchers.ts";
import { Subscription } from "./subscription.ts";
import { followObject } from "./upstream.ts";
import type { UpstreamWatch } from "./upstream.ts";

// What one connection follows for its page of what objects push: its
// chats (chats-rpc.ts), drafts (drafts-rpc.ts) and runs
// (workflow-resources-rpc.ts), each a socket to the object that pushes it
// (upstream.ts), which hibernates with it. One way for all of them: the
// page's callback checked before each push (page-callbacks.ts), at most
// so many follows at once per connection, and every follow let go of as
// the connection closes.

/** One follow of an object for a page (`PageFollows.follow`). */
interface PageFollow<T> extends Pick<
  UpstreamWatch<T>,
  "open" | "parse" | "maxQueued" | "logged"
> {
  /** Whether the person may still have what it pushes, read before each push. */
  stillOpen: StillOpen;
  /** How a push, or a callback that isn't one, is refused. */
  refusals: Refusals;
  /** Whether a frame is for this page: one that isn't is passed over. All are, unless given. */
  wanted?: (value: T) => Promise<boolean>;
  /** What the page is handed of a frame: the frame itself, unless given. */
  toPage?: (value: T) => Promise<unknown>;
  /** The page took `value`: where a socket opened again starts. */
  delivered?: (value: T) => void;
}

/** A connection's follows of objects, for its page. */
export class PageFollows {
  /** Each follow, until it's let go of. */
  readonly #watches = new Set<Disposable>();
  /** Aborted once the connection closes. */
  readonly #closed: AbortSignal;
  /** The most follows the connection holds at once. */
  readonly #maxFollows: number;

  /**
   * `closed`: aborted once the connection closes, which lets go of every
   * follow of it. `maxFollows`: how many it holds at once.
   */
  constructor(closed: AbortSignal, maxFollows: number) {
    this.#closed = closed;
    this.#maxFollows = maxFollows;
    closed.addEventListener("abort", () => {
      for (const watch of this.#watches) {
        watch[Symbol.dispose]();
      }
    });
  }

  /**
   * Follows what `follow` opens a socket to for the page's `onUpdate`
   * (upstream.ts), one of this connection's few follows: each frame
   * checked by `follow.parse`, then against `follow.stillOpen`, before it
   * reaches the page. One core lets go of by itself ends the page's
   * callback, which the page hears, and follows again (follow-chat.ts
   * `follow`): only on its next look when it was displaced. One whose
   * object has no such watch fails, and the page follows again; one whose
   * object can't be reached as it first opens is made all the same, and
   * opened once it can (upstream.ts).
   */
  async follow<T>(
    onUpdate: unknown,
    { stillOpen, refusals, wanted, toPage, delivered, ...watch }: PageFollow<T>
  ): Promise<Subscription> {
    if (!isStub(onUpdate)) {
      throw refusals.invalid();
    }
    if (this.#watches.size >= this.#maxFollows) {
      throw agentErrors.create("agent.too_many_watches");
    }
    let following: Disposable | undefined;
    const page = callbackFor(onUpdate, stillOpen, refusals, () => {
      this.#watches.delete(page);
      following?.[Symbol.dispose]();
    });
    // A follow that passed its check and waited meanwhile: the connection
    // closed, and let go of every follow it had.
    if (this.#closed.aborted) {
      page[Symbol.dispose]();
      throw authErrors.create("auth.unauthenticated");
    }
    this.#watches.add(page);
    /** Why core let go of it by itself, once it did. */
    const ended: { by: "displaced" | null } = { by: null };
    try {
      following = await followObject({
        ...watch,
        deliver: async (value) => {
          if (wanted === undefined || (await wanted(value))) {
            await page(toPage === undefined ? value : await toPage(value));
          }
          delivered?.(value);
        },
        ended: (code) => {
          ended.by = code === watchEnds.displaced ? "displaced" : null;
          page[Symbol.dispose]();
        },
      });
    } catch (error) {
      page[Symbol.dispose]();
      throw error;
    }
    // Let go of while it opened: its socket goes with it.
    if (!this.#watches.has(page)) {
      following[Symbol.dispose]();
    }
    return new Subscription(
      async () => {
        page[Symbol.dispose]();
        await Promise.resolve();
      },
      () => ended.by
    );
  }
}
