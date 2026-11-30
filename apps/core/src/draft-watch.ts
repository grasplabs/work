import type { DraftCheckpoint } from "@grasp-os/shared/drafts";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";

import { wakeFor } from "./alarms.ts";
import { loneNotesPerDrain } from "./brain-hand-overs.ts";
import { DraftStore } from "./draft-store.ts";
import type {
  DraftChange,
  DraftFiles,
  DraftMeta,
  DraftState,
  Live,
  Restored,
  Who,
  Writer,
} from "./draft-store.ts";
import {
  acceptWatcher,
  closeWatcher,
  makeRoom,
  personWatcherSchema,
  sendFrame,
  watchEnds,
  watcherHandlers,
  watchersOf,
} from "./socket-watchers.ts";
import { workflowKind } from "./workflow-resources.ts";

// A workflow's draft object, and who follows one App's or workflow's
// draft (drafts.ts, drafts-rpc.ts): one object per subject, named
// `kind:id`. A workflow's holds its draft itself (draft-store.ts), which
// core calls having checked the caller (workflow-editor.ts); an App's
// draft is still core's database's, and its object only tells its
// followers. Each page that follows it is a
// socket core's Worker opened to it (upstream.ts), which hibernates with
// the object (socket-watchers.ts): a draft nobody writes costs nothing,
// however many pages follow it. Every write tells it (`revised`), which
// tells each, so every open page of the subject takes the write at once,
// whoever made it. Core checks the caller builds the subject before it
// follows, and again before each push reaches the page (drafts-rpc.ts).
//
// Each telling is numbered, and the latest kept: a socket opened after a
// reset, or one opened late, names the last telling its page took and is
// told the latest at once if it missed one, and never told one twice
// (`told` is kept and read with nothing awaited between, so a telling
// lands either before a socket is accepted, and is sent as it opens, or
// after, and is sent to it live).
//
// A write never waits on its followers: the writer tells this object
// without awaiting it (the draft's object, as a change lands), and sending to a socket
// never waits.
//
// Nobody fills it for the others: past `watchersPerPerson` of one person's
// pages, their oldest stops following.

/**
 * Most pages of one person's that follow one draft at once: a page past
 * it takes the place of their oldest.
 */
const watchersPerPerson = 20;

/** A follower's state, as its socket carries it through hibernation. */
const followerSchema = personWatcherSchema;

/**
 * A telling: its number, and the revision it told. What a follower's
 * socket is sent, and the latest one kept.
 */
export const draftToldSchema = z.object({ seq: z.int(), revision: z.int() });

type DraftTold = z.infer<typeof draftToldSchema>;

/** Where the latest telling is kept. */
const toldKey = "told";

export class DraftWatch extends DurableObject<Env> {
  #draft: DraftStore | undefined;

  /** Sets the object's one alarm for the soonest of its duties: its draft's audit. */
  #wake(): void {
    wakeFor(this.ctx, [() => this.#draft?.nextWake() ?? null]);
  }

  /**
   * The workflow's draft, opened at the first call that needs it: an
   * App's object holds none.
   */
  #store(): DraftStore {
    const name = this.ctx.id.name ?? "";
    const kind = name.slice(0, name.indexOf(":"));
    const id = name.slice(name.indexOf(":") + 1);
    if (kind !== "workflow" || id === "") {
      throw new Error("Only a workflow's draft object holds its draft.");
    }
    if (this.#draft === undefined) {
      this.#draft = new DraftStore(
        this.ctx,
        this.env,
        { kind, id },
        {
          files: async (version) =>
            await workflowKind.versionFiles(this.env, id, version),
          definition: async (version) =>
            await workflowKind.versionDefinition(this.env, id, version),
        },
        (revision) => {
          this.revised(revision);
        },
        () => {
          this.#wake();
        }
      );
      // A store that opens with events held is due at once: its alarm is
      // set now that its duties can be read.
      this.#wake();
    }
    return this.#draft;
  }

  async draft(live: Live): Promise<DraftMeta> {
    return await this.#store().draft(live);
  }

  async files(live: Live): Promise<DraftFiles> {
    return await this.#store().files(live);
  }

  async state(live: Live): Promise<DraftState> {
    return await this.#store().state(live);
  }

  async checkpointState(live: Live, number: number): Promise<DraftState> {
    return await this.#store().checkpointState(live, number);
  }

  async begin(live: Live, version: number): Promise<void> {
    await this.#store().begin(live, version);
  }

  async claim(
    live: Live,
    by: Who,
    claimed: { over: number; key: string }
  ): Promise<boolean> {
    return await this.#store().claim(live, by, claimed);
  }

  async write(
    live: Live,
    writer: Writer,
    change: DraftChange
  ): Promise<DraftMeta> {
    return await this.#store().write(live, writer, change);
  }

  async restore(
    live: Live,
    by: Who,
    restored: { from: Restored; over: number; key: string }
  ): Promise<DraftCheckpoint> {
    return await this.#store().restore(live, by, restored);
  }

  async discard(
    live: Live,
    by: Who,
    discarded: { over: number; key: string }
  ): Promise<number> {
    return await this.#store().discard(live, by, discarded);
  }

  async checkpoints(live: Live, before?: number): Promise<DraftCheckpoint[]> {
    return await this.#store().checkpoints(live, before);
  }

  async keepMade(live: Live, writer: Writer, key: string): Promise<void> {
    await this.#store().keepMade(live, writer, key);
  }

  async chats(live: Live, workspaceId: string): Promise<string[]> {
    return await this.#store().chats(live, workspaceId);
  }

  async activated(live: Live): Promise<void> {
    await this.#store().activated(live);
  }

  /**
   * Erases the workflow's draft for good (draft-store.ts): it was
   * deleted. Its pages stop following it.
   */
  async erase(): Promise<void> {
    await this.#store().erase();
    this.ctx.storage.kv.delete(toldKey);
    for (const { socket } of watchersOf(this.ctx, followerSchema)) {
      closeWatcher(socket, watchEnds.gone, "The workflow is gone.");
    }
  }

  /** Hands what the draft audited to the log, while any is left. */
  override async alarm(): Promise<void> {
    await this.#store().drainAudit(loneNotesPerDrain);
  }

  /** The latest telling, if there was one. */
  #told(): DraftTold | undefined {
    const told = draftToldSchema.safeParse(this.ctx.storage.kv.get(toldKey));
    return told.success ? told.data : undefined;
  }

  /**
   * The draft was written (a chat's agent, a person's edit, a restore, a
   * discard or a publish): every page that follows it hears
   * of `revision`, the one it is at now. A workflow's own draft tells it
   * after each change; core's Worker tells it of an App's, and a Worker
   * of the release before of a workflow's too, whose pages then read the
   * draft again and find it as it is here.
   */
  revised(revision: number): void {
    const told = { seq: (this.#told()?.seq ?? 0) + 1, revision };
    this.ctx.storage.kv.put(toldKey, told);
    for (const { socket } of watchersOf(this.ctx, followerSchema)) {
      sendFrame(socket, told);
    }
  }

  /**
   * A page of `person`'s follows the draft: core's Worker's socket, which
   * names the last telling the page took (`after`, none for a page that
   * just read the draft), and is told the latest at once if it is newer.
   * Past `watchersPerPerson` of theirs, their oldest page stops following.
   */
  override fetch(request: Request): Response {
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
    makeRoom(watchersOf(this.ctx, followerSchema), personId, watchersPerPerson);
    const { socket, response } = acceptWatcher(this.ctx, { personId });
    const told = this.#told();
    if (told !== undefined && told.seq > after) {
      sendFrame(socket, told);
    }
    return response;
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketMessage(socket: WebSocket): void {
    watcherHandlers.message(socket);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketClose(socket: WebSocket, code: number): void {
    watcherHandlers.close(socket, code);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketError(socket: WebSocket): void {
    watcherHandlers.error(socket);
  }
}
