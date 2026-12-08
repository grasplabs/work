import type { DraftCheckpoint } from "@grasp-os/shared/drafts";
import type { ChatRef } from "@grasp-os/shared/ids";
import type { SubjectKind } from "@grasp-os/shared/subject";

import { wakeFor } from "./alarms.ts";
import { loneNotesPerDrain } from "./brain-hand-overs.ts";
import { DraftFollowers } from "./draft-followers.ts";
import { DraftStore, draftBuild } from "./draft-store.ts";
import type {
  DraftChange,
  DraftFile,
  DraftFiles,
  DraftMeta,
  DraftState,
  Live,
  Restored,
  Versions,
  Who,
  Writer,
} from "./draft-store.ts";
import { CoreObject } from "./durable-objects.ts";
import { watcherHandlers } from "./socket-watchers.ts";

// A subject's draft object, named `<kind>:<id>`: it holds the subject's
// draft (draft-store.ts), which core calls having checked the caller
// (a workflow's: workflow-editor.ts; a client connector's:
// client-connectors.ts), and the pages that follow it
// (draft-followers.ts), each told of every change the draft lands. A
// workflow's is `DraftWatch` (draft-watch.ts), a client connector's
// `ConnectorDraft` (connector-draft.ts): one class each, so an object of
// one kind never holds another's draft. An App's draft and its followers
// are the App's own object's (app-preview.ts).

/** What differs between the kinds of draft object. */
export interface DraftObjectKind {
  kind: SubjectKind;
  /** How the files and definition of subject `id`'s versions are read. */
  versions: (env: Env, id: string) => Versions;
  /** What the pages that follow the draft hear once the subject is gone. */
  gone: string;
}

export abstract class SubjectDraftObject extends CoreObject {
  readonly #kind: DraftObjectKind;
  #draft: DraftStore | undefined;
  readonly #followers = new DraftFollowers(this.ctx, () =>
    draftBuild(this.ctx.storage)
  );

  constructor(ctx: DurableObjectState, env: Env, kind: DraftObjectKind) {
    super(ctx, env);
    this.#kind = kind;
  }

  /** Sets the object's one alarm for the soonest of its duties: its draft's audit, its build's check. */
  #wake(): void {
    wakeFor(this.ctx, [() => this.#draft?.nextWake() ?? null]);
  }

  /** The subject's draft, opened at the first call that needs it. */
  #store(): DraftStore {
    const name = this.ctx.id.name ?? "";
    const colon = name.indexOf(":");
    const kind = colon === -1 ? "" : name.slice(0, colon);
    const id = colon === -1 ? "" : name.slice(colon + 1);
    if (kind !== this.#kind.kind || id === "") {
      throw new Error(
        `A draft object of this class is a ${this.#kind.kind}'s.`
      );
    }
    if (this.#draft === undefined) {
      this.#draft = new DraftStore(
        this.ctx,
        this.env,
        { kind: this.#kind.kind, id },
        this.#kind.versions(this.env, id),
        (revision) => {
          this.#followers.tell(revision);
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

  async file(live: Live, path: string): Promise<DraftFile> {
    return await this.#store().file(live, path);
  }

  async state(live: Live): Promise<DraftState> {
    return await this.#store().state(live);
  }

  async checkpointState(live: Live, number: number): Promise<DraftState> {
    return await this.#store().checkpointState(live, number);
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

  /** Chat `chat`'s turn `turn` builds the subject (draft-store.ts `startBuild`): its pages hear so. */
  startBuild(chat: ChatRef, turn: string, again = false): void {
    const store = this.#store();
    if (store.startBuild(chat, turn, again)) {
      this.#followers.tellBuild(store.stored().revision);
    }
  }

  /** Chat `chat`'s turn `turn` is over, or the chat is gone (draft-store.ts `endBuild`): its pages hear so. */
  endBuild(chat: ChatRef, turn: string | null): void {
    const store = this.#store();
    if (store.endBuild(chat, turn)) {
      this.#followers.tellBuild(store.stored().revision);
    }
  }

  /** A draft of the subject passed its check (draft-store.ts `markReady`): its pages hear so. */
  markReady(): void {
    const store = this.#store();
    if (store.markReady()) {
      this.#followers.tellBuild(store.stored().revision);
    }
  }

  /**
   * Erases the subject's draft for good (draft-store.ts): it was
   * deleted. Its pages stop following it.
   */
  async erase(): Promise<void> {
    await this.#store().erase();
    this.#followers.end(this.#kind.gone);
  }

  /**
   * Hands what the draft audited to the log, while any is left, and asks
   * whether the turn of its open build still runs (draft-store.ts
   * `checkBuild`): one that doesn't ends, and its pages hear so.
   */
  override async alarm(): Promise<void> {
    const store = this.#store();
    await store.drainAudit(loneNotesPerDrain);
    if (await store.checkBuild()) {
      this.#followers.tellBuild(store.stored().revision);
    }
  }

  /**
   * A page of the person the request names follows the subject's draft
   * (draft-followers.ts): core's Worker's socket, once core checked they
   * build it (drafts-rpc.ts).
   */
  override fetch(request: Request): Response {
    return this.#followers.follow(request);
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
