import type { UploadState } from "@grasp-os/shared/app-files";
import type { AuditActor } from "@grasp-os/shared/audit";
import { appIdSchema, storeIdSchema } from "@grasp-os/shared/ids";
import type { StoreId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { ReadScope } from "@grasp-os/shared/store-queries";
import type { ReadRequest } from "@grasp-os/shared/store-reads";
import type {
  ClaimInput,
  Commit,
  StagedWrites,
  StoredRecord,
} from "@grasp-os/shared/stores";
import { dataErrors } from "@grasp-os/shared/stores";

import { eraseResetMemories } from "./app-memory-erasure.ts";
import migrations from "./db/data-store/migrations/migrations.js";
import { migrateOnWake } from "./db/migrate.ts";
import { CoreObject } from "./durable-objects.ts";
import type {
  ChunkRecord,
  FileContent,
  FileReader,
  Publishable,
} from "./file-host.ts";
import { watcherHandlers } from "./socket-watchers.ts";
import type { StoreDeletionMark } from "./store-deletion.ts";
import { StoreHost } from "./store-host.ts";
import type {
  AppliedSchema,
  ImportApply,
  ImportBatch,
  MigrationBatch,
  MigrationStart,
  SchemaApply,
  SchemaClear,
  SchemaState,
  StoreReset,
  TableFacts,
} from "./store-host.ts";
import { storeOutboxConsumers } from "./store-outbox-consumers.ts";
import {
  acceptStoreWatch,
  endStoreWatches,
  tellStoreWatches,
} from "./store-watches.ts";

// A business store: one Durable Object per store, named by the store's ID
// (data-stores.ts), with a SQLite database of its own. What it does, and
// its threat model, is in its host (store-host.ts); this is its RPC
// surface, which only core reaches. It also takes the sockets of the live
// queries core follows of the store (store-watches.ts), each told of every
// write that moves a table its query read, as soon as its transaction is
// over.

/**
 * A business store's Durable Object: the store's host (`StoreHost`) with
 * the deployment's outbox consumers and the real clock. Its methods are
 * the store's RPC surface, and take nothing a caller could choose to bend
 * time or delivery with.
 */
/** The key a discarded fixture store keeps, alone (`discardFixture`). */
const discardedKey = "grasp_fixture_discarded";

export class DataStore extends CoreObject {
  readonly #host: StoreHost;
  /** The fixture store this object was found to be (`#admitScope`). */
  #fixtureOf: string | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#host = new StoreHost(ctx, this.env);
    this.#host.onTablesMoved = (moved) => {
      tellStoreWatches(ctx, moved);
    };
    // A discarded fixture store wakes to nothing: no tables made again, no
    // alarm armed (`discardFixture`).
    if (this.#discarded()) {
      return;
    }
    migrateOnWake(ctx, migrations);
    // A commit whose object died before it set the alarm left its outbox
    // without one: set it again on every wake-up.
    void ctx.blockConcurrencyWhile(async () => {
      await this.#live().schedule();
    });
  }

  /** Whether this object is a fixture store that was discarded. */
  #discarded(): boolean {
    return this.ctx.storage.kv.get<true>(discardedKey) === true;
  }

  /**
   * The store's host, unless this object was discarded: then every call
   * is refused, a call that was already running when it was too, at its
   * next step.
   */
  #live(): StoreHost {
    if (this.#discarded()) {
      // Coded, so whoever ran on it (a preview) can tell it apart.
      throw dataErrors.create("data.fixture_discarded");
    }
    return this.#host;
  }

  /** `StoreHost.applySchema`; its fills' events handed to core. */
  async applySchema(
    storeId: StoreId,
    change: SchemaApply
  ): Promise<AppliedSchema> {
    const applied = await this.#live().applySchema(storeId, change);
    await this.#afterFiles();
    return applied;
  }

  /** `StoreHost.resetData`; its events handed to core. */
  async resetData(
    storeId: StoreId,
    reset: StoreReset
  ): Promise<AppliedSchema | null> {
    // A call that sees the new writer epoch must wait to read the store
    // until the old records are gone. Keep this gate local to this store.
    const result = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        const host = this.#live();
        await eraseResetMemories(
          this.env,
          appIdSchema.parse(reset.app),
          reset.actor
        );
        return { applied: await host.resetData(storeId, reset) };
      } catch (error) {
        // A refused reset must not restart the object or drop its watches.
        return { error };
      }
    });
    if ("error" in result) {
      throw result.error;
    }
    await this.#afterFiles();
    return result.applied;
  }

  /** `StoreHost.clearSchema`; its event handed to core. */
  async clearSchema(storeId: StoreId, clear: SchemaClear): Promise<void> {
    this.#live().clearSchema(storeId, clear);
    await this.#afterFiles();
  }

  /** `StoreHost.schemaState`. */
  schemaState(storeId: StoreId, version?: SchemaApply["version"]): SchemaState {
    return this.#live().schemaState(storeId, version);
  }

  /**
   * `StoreHost.heldSchema`, as JSON text: RPC types can't carry its
   * descriptors' defaults, which are JSON anyway.
   */
  heldSchema(storeId: StoreId): string {
    return JSON.stringify(this.#live().heldSchema(storeId));
  }

  /** `StoreHost.beginMigration`. */
  beginMigration(
    storeId: StoreId,
    version?: SchemaApply["version"]
  ): MigrationStart {
    return this.#live().beginMigration(storeId, version);
  }

  /**
   * `StoreHost.migrationRows`, as JSON text: RPC types can't carry
   * documents, which are JSON anyway.
   */
  migrationRows(storeId: StoreId, table: string, after: string | null): string {
    return JSON.stringify(this.#live().migrationRows(storeId, table, after));
  }

  /** `StoreHost.stageMigration`, its batch as JSON text (`MigrationBatch`). */
  stageMigration(storeId: StoreId, batch: string): void {
    const parsed: unknown = JSON.parse(batch);
    // SAFETY: the host parses it with its schema before anything reads it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    this.#live().stageMigration(storeId, parsed as MigrationBatch);
  }

  /** `StoreHost.get`. */
  get(storeId: StoreId, table: string, id: string): StoredRecord | null {
    return this.#live().get(storeId, table, id);
  }

  /**
   * `StoreHost.read`, as the JSON text of its `ReadResult`: RPC types
   * can't carry documents, which are JSON anyway (`openStore` parses it).
   */
  async read(
    storeId: StoreId,
    scope: ReadScope,
    request: ReadRequest,
    staged?: StagedWrites
  ): Promise<string> {
    await this.#admitScope(storeId, scope);
    return JSON.stringify(
      await this.#live().read(storeId, scope, request, staged)
    );
  }

  /**
   * `StoreHost.history`, as the JSON text of its page: a change's values
   * are JSON, which RPC types can't carry deeply (`openStore` parses it).
   */
  async history(
    storeId: StoreId,
    scope: ReadScope,
    table: string,
    id: string,
    before: number | null
  ): Promise<string> {
    await this.#admitScope(storeId, scope);
    return JSON.stringify(
      await this.#live().history(storeId, scope, table, id, before)
    );
  }

  /** `StoreHost.stageImport`. */
  async stageImport(storeId: StoreId, batch: ImportBatch): Promise<void> {
    await this.#live().stageImport(storeId, batch);
  }

  /** `StoreHost.tableFacts`. */
  tableFacts(storeId: StoreId): Record<string, TableFacts> {
    return this.#live().tableFacts(storeId);
  }

  /** `StoreHost.applyImport`. */
  async applyImport(
    storeId: StoreId,
    landing: ImportApply
  ): Promise<{ inserted: number }> {
    await this.#admitScope(storeId, landing.roles);
    return await this.#live().applyImport(storeId, landing);
  }

  /** `StoreHost.generations`. */
  generations(storeId: StoreId, names: string[]): Record<string, number> {
    return this.#live().generations(storeId, names);
  }

  /** `StoreHost.forgetPerson`. */
  forgetPerson(storeId: StoreId, personId: string): void {
    this.#live().forgetPerson(storeId, personId);
  }

  /**
   * `StoreHost.claim`, as the JSON text of its `Claimed`: an outcome
   * carries what its mutation returned, JSON, which RPC types can't carry
   * deeply (`openStore` parses it).
   */
  async claim(input: ClaimInput): Promise<string> {
    return JSON.stringify(await this.#live().claim(input));
  }

  /**
   * After a change that may have recorded audit events: the alarm
   * set for what is due, and the events handed to core now, as far as
   * they go (the alarm hands over whatever this doesn't).
   */
  async #afterFiles(): Promise<void> {
    const host = this.#live();
    await host.schedule();
    try {
      await host.files.flushEvents();
    } catch (error) {
      log.warn("app_file.events_deferred", errorFields(error));
    }
  }

  /** `FileHost.begin`; the upload's expiry gets the alarm. */
  async beginUpload(
    storeId: StoreId,
    principal: string,
    resource: string,
    input: unknown
  ): Promise<UploadState> {
    const host = this.#live();
    const state = host.files.begin(storeId, principal, resource, input);
    await host.schedule();
    return state;
  }

  /** `FileHost.status`. */
  uploadStatus(
    storeId: StoreId,
    principal: string,
    resource: string,
    fileId: string
  ): UploadState {
    return this.#live().files.status(storeId, principal, resource, fileId);
  }

  /** `FileHost.admitChunk`; its write's cleanup gets the alarm. */
  async admitChunk(
    storeId: StoreId,
    principal: string,
    resource: string,
    fileId: string,
    index: number,
    size: number,
    sha256?: string
  ): Promise<string | null> {
    const host = this.#live();
    const key = host.files.admitChunk(
      storeId,
      principal,
      resource,
      fileId,
      index,
      size,
      sha256
    );
    await host.schedule();
    return key;
  }

  /**
   * `FileHost.chunkStored`: `ended` for a discarded fixture store too,
   * so its writer removes what it wrote.
   */
  chunkStored(
    storeId: StoreId,
    principal: string,
    fileId: string,
    index: number,
    size: number,
    sha256: string,
    key: string
  ): ChunkRecord {
    if (this.#discarded()) {
      return "ended";
    }
    return this.#host.files.chunkStored(
      storeId,
      principal,
      fileId,
      index,
      size,
      sha256,
      key
    );
  }

  /** `FileHost.chunkKey`: none for a discarded fixture store. */
  chunkKey(
    storeId: StoreId,
    principal: string,
    fileId: string,
    index: number
  ): string | null {
    if (this.#discarded()) {
      return null;
    }
    return this.#host.files.chunkKey(storeId, principal, fileId, index);
  }

  /** `FileHost.publishable`. */
  async publishable(
    storeId: StoreId,
    principal: string,
    resource: string,
    fileId: string
  ): Promise<Publishable | UploadState> {
    return await this.#live().files.publishable(
      storeId,
      principal,
      resource,
      fileId
    );
  }

  /** `FileHost.abandonFinish`. */
  abandonFinish(fileId: string, claim: string): void {
    this.#live().files.abandonFinish(fileId, claim);
  }

  /** `FileHost.publish`; its audit event, and orphan expiry, after. */
  async publish(
    storeId: StoreId,
    principal: { userId: string; staff: boolean },
    resource: string,
    fileId: string,
    verified: boolean,
    claim: string
  ): Promise<UploadState> {
    const host = this.#live();
    try {
      return host.files.publish(
        storeId,
        principal,
        resource,
        fileId,
        verified,
        claim
      );
    } finally {
      await this.#afterFiles();
    }
  }

  /** `FileHost.cancel`; the cancelled upload's purge gets the alarm. */
  async cancelUpload(
    storeId: StoreId,
    principal: string,
    resource: string,
    fileId: string
  ): Promise<UploadState> {
    const host = this.#live();
    const state = host.files.cancel(storeId, principal, resource, fileId);
    await host.schedule();
    return state;
  }

  /** `FileHost.content`. */
  async fileContent(
    storeId: StoreId,
    reader: FileReader,
    resource: string,
    fileId: string
  ): Promise<FileContent> {
    await this.#admitScope(storeId, reader.roles);
    return await this.#live().files.content(storeId, reader, resource, fileId);
  }

  /** `FileHost.readableThrough`. */
  async fileReadableThrough(
    storeId: StoreId,
    reader: FileReader,
    fileId: string,
    resources: string[]
  ): Promise<FileContent> {
    await this.#admitScope(storeId, reader.roles);
    return await this.#live().files.readableThrough(
      storeId,
      reader,
      fileId,
      resources
    );
  }

  /** `FileHost.usable`. */
  async filesUsable(
    storeId: StoreId,
    reader: FileReader,
    fileIds: string[],
    resources: string[]
  ): Promise<void> {
    await this.#admitScope(storeId, reader.roles);
    await this.#live().files.usable(storeId, reader, fileIds, resources);
  }

  /** `FileHost.delete`; its audit event, and the purge, after. */
  async deleteFile(
    storeId: StoreId,
    principal: { userId: string; staff: boolean },
    resource: string,
    fileId: string,
    key?: string
  ): Promise<void> {
    const host = this.#live();
    host.files.delete(storeId, principal, resource, fileId, key);
    await this.#afterFiles();
  }

  /** `StoreHost.close`. */
  async close(storeId: StoreId, actor: AuditActor): Promise<StoreDeletionMark> {
    return await this.#live().close(storeId, actor);
  }

  /**
   * `StoreHost.commit`, with the deployment's outbox consumers, as the
   * JSON text of its `Committed`, as for `claim`.
   */
  async commit(input: Commit): Promise<string> {
    await this.#admitScope(input.storeId, input.roles);
    return JSON.stringify(
      await this.#live().commit(input, storeOutboxConsumers(this.env))
    );
  }

  /**
   * Takes core's socket for a live query of the store (store-watches.ts),
   * told of every write that moves a table it read. A discarded store
   * takes none (404), nor one for another store (400): core lets go of the
   * query.
   */
  override fetch(request: Request): Response {
    if (this.#discarded()) {
      return new Response(null, { status: 404 });
    }
    const host = this.#host;
    return acceptStoreWatch(this.ctx, request, (storeId, tables) =>
      host.generations(storeIdSchema.parse(storeId), [...tables])
    );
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

  /**
   * Discards a fixture store an App's tests ran on (app-tests.ts):
   * everything the object holds, and its alarm, and marks it discarded,
   * so it refuses every call after (`#live`) and wakes to nothing. Only
   * for a store core recorded as a fixture (`app_test_fixtures`) and its
   * inventory doesn't list, whatever asks: a business store is only ever
   * deleted through its deletion (store-deletion.ts), audited and kept
   * until nothing refers to it. Its live queries' watches go with it. Both are read in one query, and nothing
   * is awaited between it and emptying the object.
   */
  async discardFixture(storeId: StoreId): Promise<void> {
    if (this.ctx.id.name !== undefined && this.ctx.id.name !== storeId) {
      throw new Error("That isn't this object's store.");
    }
    const found = await this.env.DB.prepare(
      "SELECT EXISTS (SELECT 1 FROM business_stores WHERE id = ?1) AS listed, EXISTS (SELECT 1 FROM app_test_fixtures WHERE store_id = ?1) AS fixture"
    )
      .bind(storeId)
      .first<{ listed: number; fixture: number }>();
    if (found?.listed !== 0) {
      throw new Error("A listed store is deleted, never discarded.");
    }
    if (found.fixture !== 1) {
      throw new Error("Only a fixture store core recorded is discarded.");
    }
    await this.#discard();
  }

  /**
   * Empties everything the object holds, and its alarm, and marks it
   * discarded, so it refuses every call after (`#live`) and wakes to
   * nothing. Its live queries' sockets end too: nothing is written to it
   * again.
   */
  async #discard(): Promise<void> {
    await this.ctx.storage.deleteAll();
    this.ctx.storage.kv.put(discardedKey, true);
    await this.ctx.storage.deleteAlarm();
    endStoreWatches(this.ctx);
  }

  /**
   * Refuses a read or commit `unrestricted` (a test's own transaction,
   * `t.run`) unless `storeId` is this object's, a fixture store core
   * recorded for an App's tests, and no store the inventory lists: no
   * business store ever reads or writes past the App's access rules,
   * whoever asks. A fixture store stays one for its life, so it is asked
   * once per object.
   */
  async #admitScope(storeId: string, scope: unknown): Promise<void> {
    if (
      typeof scope !== "object" ||
      scope === null ||
      !("unrestricted" in scope) ||
      scope.unrestricted === undefined ||
      this.#fixtureOf === storeId
    ) {
      return;
    }
    if (this.ctx.id.name !== undefined && this.ctx.id.name !== storeId) {
      throw dataErrors.create("data.access_denied");
    }
    const found = await this.env.DB.prepare(
      "SELECT EXISTS (SELECT 1 FROM business_stores WHERE id = ?1) AS listed, EXISTS (SELECT 1 FROM app_test_fixtures WHERE store_id = ?1) AS fixture"
    )
      .bind(storeId)
      .first<{ listed: number; fixture: number }>();
    if (found?.listed !== 0 || found.fixture !== 1) {
      throw dataErrors.create("data.access_denied");
    }
    this.#fixtureOf = storeId;
  }

  /** Refuses unless `storeId` is this object's and no listed store. */
  async #requireThrowaway(storeId: StoreId): Promise<void> {
    if (this.ctx.id.name !== undefined && this.ctx.id.name !== storeId) {
      throw new Error("That isn't this object's store.");
    }
    const listed = await this.env.DB.prepare(
      "SELECT 1 AS listed FROM business_stores WHERE id = ?1"
    )
      .bind(storeId)
      .first<{ listed: number }>();
    if (listed !== null) {
      throw new Error("A listed store is never a throwaway one.");
    }
  }

  /**
   * Admits this object as an App's preview's throwaway store
   * (draft-runs.ts), before its preview first touches it: only a store the
   * inventory doesn't list, whatever asks, so a business store is never
   * one; never one emptied for good (`emptyThrowaway`), so a call that
   * read its name before then, still under way, can't bring it back. It
   * keeps what it holds until it is emptied so.
   */
  async keepThrowaway(storeId: StoreId): Promise<void> {
    await this.#requireThrowaway(storeId);
    this.#live();
  }

  /**
   * Empties this throwaway store for good, at once: a builder reset its
   * App's preview's test data or discarded its draft, or the App was
   * removed. It refuses every call after, one under way included, and is
   * never kept again; a preview that runs on afterwards gets a store of a
   * new name.
   */
  async emptyThrowaway(storeId: StoreId): Promise<void> {
    await this.#requireThrowaway(storeId);
    await this.#discard();
  }

  /**
   * `StoreHost.runAlarm`, with the deployment's outbox consumers; nothing
   * for a discarded fixture store, which arms no alarm again.
   */
  override async alarm(): Promise<void> {
    if (this.#discarded()) {
      return;
    }
    await this.#live().runAlarm(storeOutboxConsumers(this.env));
  }
}
