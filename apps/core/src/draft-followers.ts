import { canonicalJson } from "@grasp-os/shared/json";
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

// The pages that follow one App's or workflow's draft, or a Soul's work,
// held by the object that holds it (an App's: app-preview.ts; a workflow's:
// draft-watch.ts; a Soul's: teammate.ts). Each is a socket core's Worker
// opened to it (upstream.ts, drafts-rpc.ts, teammates-rpc.ts), which
// hibernates with the object (socket-watchers.ts): a draft nobody writes costs nothing, however many
// pages follow it. Every change the draft lands is told to each
// (`tell`), so every open page of the subject takes it at once, whoever
// made it; so is each build an App's preview settled of it (app-preview.ts
// `#tellBuilt`), so an open preview takes it without asking. Core checks
// the caller builds the subject before it follows, and again before each
// push reaches the page (drafts-rpc.ts).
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
 * What an App's preview settled of the draft's revision (app-preview.ts
 * `#tellBuilt`): the build of its pages for a frame to take, by their
 * modules' addresses and sizes, never their code; or why it didn't build,
 * as its error's code.
 */
const previewToldSchema = z.union([
  z.strictObject({
    refresh: z.strictObject({
      revision: z.int(),
      entry: z.string(),
      modules: z.record(z.string(), z.int()),
      css: z.string(),
      kit: z.array(z.string()),
      kitOpened: z.int(),
      packages: z.record(z.string(), z.string()),
      // Defaulted so persisted toldKey records and rolling-deploy frames
      // without `pages` preserve `seq` and never end an active watch.
      pages: z.array(z.string()).default([]),
      appVersion: z.int().optional(),
    }),
  }),
  z.strictObject({ failed: z.string() }),
]);

/** What a telling says of an App's preview (`previewToldSchema`). */
export type PreviewTold = z.infer<typeof previewToldSchema>;

/**
 * A telling: its number, the revision it told, and, of an App's draft,
 * what its preview settled of it; of a Soul's work, which draft changed, for
 * core to know whose page may hear of it. What a follower's socket is sent, and
 * the latest one kept.
 */
export const draftToldSchema = z.object({
  seq: z.int(),
  revision: z.int(),
  preview: previewToldSchema.optional(),
  draft: z.string().optional(),
  // Sent as the socket opened: what changed before isn't said, only that it may have.
  opened: z.literal(true).optional(),
});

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

  /**
   * The draft is at `revision` now, its preview's build of it `preview`
   * when one settled, or `draft` the one of a Soul's that changed: every
   * page that follows it hears so. The same as the latest telling is told
   * nobody again: every page had that one, as it followed or since, an
   * object started again too.
   */
  tell(revision: number, of: Pick<DraftTold, "draft" | "preview"> = {}): void {
    const latest = this.#told();
    const said = { revision, ...of };
    if (latest !== undefined) {
      const { seq: _seq, ...before } = latest;
      if (canonicalJson(before) === canonicalJson(said)) {
        return;
      }
    }
    const told = { seq: (latest?.seq ?? 0) + 1, ...said };
    this.#ctx.storage.kv.put(toldKey, told);
    for (const { socket } of watchersOf(this.#ctx, personWatcherSchema)) {
      sendFrame(socket, told);
    }
  }

  /**
   * A page of the person `request` names follows the draft: core's
   * Worker's socket, which names the last telling the page took (`after`,
   * none for a page that just read the draft), and is told the latest at
   * once if it is newer.
   * Past `watchersPerPerson` of theirs, their oldest page stops following.
   */
  follow(request: Request): Response {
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
    const told = this.#told();
    if (told !== undefined && told.seq > after) {
      sendFrame(socket, { ...told, opened: true });
    }
    return response;
  }

  /** Whether any page follows the draft now. */
  hasFollowers(): boolean {
    return watchersOf(this.#ctx, personWatcherSchema).length > 0;
  }

  /** The subject is gone (`reason`): its pages stop following, nothing kept. */
  end(reason: string): void {
    this.#ctx.storage.kv.delete(toldKey);
    for (const { socket } of watchersOf(this.#ctx, personWatcherSchema)) {
      closeWatcher(socket, watchEnds.gone, reason);
    }
  }
}
