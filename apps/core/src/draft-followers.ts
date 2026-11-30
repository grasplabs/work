import { z } from "zod";

import {
  acceptWatcher,
  closeWatcher,
  makeRoom,
  personWatcherSchema,
  sendFrame,
  watchEnds,
  watchersOf,
} from "./socket-watchers.ts";

// The pages that follow one App's or workflow's draft, held by the object
// that holds the draft (an App's: app-preview.ts; a workflow's:
// draft-watch.ts). Each is a socket core's Worker opened to it
// (upstream.ts, drafts-rpc.ts), which hibernates with the object
// (socket-watchers.ts): a draft nobody writes costs nothing, however many
// pages follow it. Every change the draft lands is told to each
// (`tell`), so every open page of the subject takes it at once, whoever
// made it. Core checks the caller builds the subject before it follows,
// and again before each push reaches the page (drafts-rpc.ts).
//
// Each telling is numbered, and the latest kept: a socket opened after a
// reset, or one opened late, names the last telling its page took and is
// told the latest at once if it missed one, and never told one twice
// (`told` is kept and read with nothing awaited between, so a telling
// lands either before a socket is accepted, and is sent as it opens, or
// after, and is sent to it live). Telling never waits: sending to a
// socket doesn't.
//
// Nobody fills it for the others: past `watchersPerPerson` of one
// person's pages, their oldest stops following.

/**
 * Most pages of one person's that follow one draft at once: a page past
 * it takes the place of their oldest.
 */
const watchersPerPerson = 20;

/**
 * A telling: its number, and the revision it told. What a follower's
 * socket is sent, and the latest one kept.
 */
export const draftToldSchema = z.object({ seq: z.int(), revision: z.int() });

type DraftTold = z.infer<typeof draftToldSchema>;

/** Where the latest telling is kept, in the object's storage. */
const toldKey = "told";

/** The followers of the draft object `ctx` holds. */
export class DraftFollowers {
  readonly #ctx: DurableObjectState;

  constructor(ctx: DurableObjectState) {
    this.#ctx = ctx;
  }

  /** The latest telling, if there was one. */
  #told(): DraftTold | undefined {
    const told = draftToldSchema.safeParse(this.#ctx.storage.kv.get(toldKey));
    return told.success ? told.data : undefined;
  }

  /** The draft is at `revision` now: every page that follows it hears so. */
  tell(revision: number): void {
    const told = { seq: (this.#told()?.seq ?? 0) + 1, revision };
    this.#ctx.storage.kv.put(toldKey, told);
    for (const { socket } of watchersOf(this.#ctx, personWatcherSchema)) {
      sendFrame(socket, told);
    }
  }

  /**
   * A page of the person `request` names follows the draft: core's
   * Worker's socket, which names the last telling the page took (`after`,
   * none for a page that just read the draft), and is told the latest at
   * once if it is newer (unless `told` is false: held, told nothing).
   * Past `watchersPerPerson` of theirs, their oldest page stops following.
   */
  follow(request: Request, { told: telling = true } = {}): Response {
    const url = new URL(request.url);
    const personId = url.searchParams.get("person");
    const after = Number(url.searchParams.get("after") ?? "0");
    if (
      request.headers.get("Upgrade")?.toLowerCase() !== "websocket" ||
      personId === null ||
      personId === "" ||
      !Number.isSafeInteger(after)
    ) {
      return new Response(null, { status: 400 });
    }
    makeRoom(
      watchersOf(this.#ctx, personWatcherSchema),
      personId,
      watchersPerPerson
    );
    const { socket, response } = acceptWatcher(this.#ctx, { personId });
    const told = telling ? this.#told() : undefined;
    if (told !== undefined && told.seq > after) {
      sendFrame(socket, told);
    }
    return response;
  }

  /** The subject is gone (`reason`): its pages stop following, nothing kept. */
  end(reason: string): void {
    this.#ctx.storage.kv.delete(toldKey);
    for (const { socket } of watchersOf(this.#ctx, personWatcherSchema)) {
      closeWatcher(socket, watchEnds.gone, reason);
    }
  }
}
