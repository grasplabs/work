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

// The pages that follow one App's or workflow's draft, held by the object
// that holds the draft (an App's: app-preview.ts; a workflow's:
// draft-watch.ts). Each is a socket core's Worker opened to it
// (upstream.ts, drafts-rpc.ts), which hibernates with the object
// (socket-watchers.ts): a draft nobody writes costs nothing, however many
// pages follow it. Every change the draft lands is told to each
// (`tell`), so every open page of the subject takes it at once, whoever
// made it; so is each build an App's preview settled of it (app-preview.ts
// `#tellBuilt`), so an open preview takes it without asking, and each
// change of where a chat's agent building it stands (draft-store.ts
// `build`), which every telling carries as it is then. Core checks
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
      appVersion: z.int().optional(),
    }),
  }),
  z.strictObject({ failed: z.string() }),
]);

/** What a telling says of an App's preview (`previewToldSchema`). */
export type PreviewTold = z.infer<typeof previewToldSchema>;

/**
 * A telling: its number, the revision it told, of an App's draft what its
 * preview settled of it, and where a chat's agent building it stands
 * (null before the first build). What a follower's socket is sent, and
 * the latest one kept: one kept in an earlier shape reads as none.
 */
export const draftToldSchema = z.object({
  seq: z.int(),
  revision: z.int(),
  preview: previewToldSchema.optional(),
  build: z.strictObject({ ended: z.boolean(), ready: z.boolean() }).nullable(),
});

type DraftTold = z.infer<typeof draftToldSchema>;

/** Where a chat's agent building the subject stands, as a telling carries it. */
type ToldBuild = NonNullable<DraftTold["build"]>;

/** Where the latest telling is kept, in the object's storage. */
const toldKey = "told";

/** The followers of the draft object `ctx` holds. */
export class DraftFollowers {
  readonly #ctx: DurableObjectState;
  /**
   * Where a chat's agent building the subject stands now (draft-store.ts
   * `draftBuild`), for pages that show it; none told without.
   */
  readonly #build: (() => ToldBuild | undefined) | undefined;

  constructor(ctx: DurableObjectState, build?: () => ToldBuild | undefined) {
    this.#ctx = ctx;
    this.#build = build;
  }

  /** The latest telling, if there was one. */
  #told(): DraftTold | undefined {
    const told = draftToldSchema.safeParse(this.#ctx.storage.kv.get(toldKey));
    return told.success ? told.data : undefined;
  }

  /**
   * The draft is at `revision` now, its preview's build of it `preview`
   * when one settled: every page that follows it hears so. The same as the
   * latest telling is told nobody again: every page had that one, as it
   * followed or since, an object started again too.
   */
  tell(revision: number, preview?: PreviewTold): void {
    const latest = this.#told();
    const said = {
      revision,
      ...(preview === undefined ? {} : { preview }),
      build: this.#build?.() ?? null,
    };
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
   * Where a chat's agent building the subject stands changed, the draft
   * at `revision`: told as the latest telling was, with the build as it
   * stands now (the preview it told kept while it is of that revision).
   */
  tellBuild(revision: number): void {
    const latest = this.#told();
    this.tell(
      revision,
      latest?.revision === revision ? latest.preview : undefined
    );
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
      sendFrame(socket, told);
    }
    return response;
  }

  /** Whether any page follows the draft now. */
  followed(): boolean {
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
