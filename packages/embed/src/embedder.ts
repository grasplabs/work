/**
 * The embedder: a Durable Object that runs an embedding model, text in,
 * vector out. It knows nothing of what the text is or who may read it.
 *
 * On first use it copies the model's files from the model files bucket
 * into its own storage, checking each against its SHA-256: the tokenizer
 * and encoder in parts, the token table a row per token, exactly as many
 * rows as its header names, and records the model's files and the table's
 * rows and width (`loaded_model`). Then, and after every eviction, it
 * streams the tokenizer and encoder into a fresh instance of the module,
 * one stored part at a time, so a load never holds a whole file; checks
 * the token table against that record through its primary key alone (its last ID, and the
 * width of its first and last rows: well under a millisecond, where
 * reading all 256,000 rows of the real model took 68 to 85 ms on
 * Cloudflare), and embeds one short text, so the module's hot functions
 * are compiled before the first real text. A file that is missing, the
 * wrong size or the wrong hash fails the load: nothing is recorded, no
 * vector comes back, and the next call tries again.
 *
 * A stored tokenizer or encoder that the module refuses, or that doesn't
 * fit the token table, is hashed again from its parts. A copy that isn't
 * the file the model names (a part missing, extra, out of order or of the
 * wrong length, or bytes changed) is damaged storage: the object forgets
 * its copy and refuses, and the next call copies the model from the bucket
 * again, checked by hash as any copy is. A copy that is the file the model
 * names stays, and every call refuses as the first did without reading the
 * bucket: the module can't run that model, and copying it again would
 * change nothing. A read of storage that fails, or a module that runs out
 * of memory or traps, says nothing of the bytes stored: the next call
 * loads the same copy again. A byte changed in place that the module still
 * accepts is not seen: the files are hashed as they are copied, and again
 * only when a load is refused.
 *
 * Each text reads only its own tokens' rows, and every row it reads must
 * be there at the recorded width. A table that fails either check (a row
 * missing or of the wrong width anywhere, or a table that disagrees with
 * its record) is damaged storage: the object forgets its copy and refuses,
 * and the next call copies the model from the bucket again. So no vector
 * is ever made from a row that is missing or of the wrong width, though a
 * row in the middle is only checked once a text needs it. A row's content
 * is checked once, by the file's hash as it is copied.
 *
 * A call embeds up to `maxTextsPerCall` texts (`embedMany`), one after
 * another, and answers each on its own: a text that fails costs its
 * neighbours nothing. Each object loads and embeds alone, so callers pick
 * an object by name: questions go to their own (`questionEmbedder`), so a
 * question never waits behind bulk work or another object's first load.
 */
import { toHex } from "@grasp-os/shared/encoding";
import { DurableObject } from "cloudflare:workers";

import wasm from "./embed.wasm";
import { Engine, TextTooLongError, rowBytes } from "./engine.ts";
import type { FileBytes, Kernel, RowFormat } from "./engine.ts";
import { HashingReader } from "./hashing-reader.ts";
import {
  ModelFilesError,
  modelFileKey,
  modelIdentity,
  readTokensHeader,
  shippedModel,
  tokensHeaderBytes,
} from "./model-files.ts";
import type { EmbedModel, ModelFile, ModelIdentity } from "./model-files.ts";

/** What the embedder needs from its Worker: the bucket that holds model files. */
export interface EmbedderEnv {
  MODEL_FILES: R2Bucket;
}

/** A text's embedding, and the model and build that made it. */
export interface Embedding {
  /** L2-normalised. */
  vector: Float32Array;
  model: ModelIdentity;
}

/**
 * Why a text of a call has no vector, and nothing of the text itself:
 * - `too-long`: past the module's 256 KiB text buffer, where cutting it
 *   could change its tokens; the caller cuts it first;
 * - `not-text`: not a string;
 * - `kernel`: the module trapped on it twice, on the instance that ran it
 *   and on a fresh one; the object loads a fresh instance for the next
 *   text.
 */
export type EmbedFailure = "too-long" | "not-text" | "kernel";

/**
 * What a call answers for each of its texts: its embedding; why it has
 * none, with the model and build that tried it, so a verdict is never
 * taken for another build's; or `deferred`, when the call's tokens
 * (`maxTokensPerCall`) ran out before it, so the caller sends it again in
 * another call (it was not tried).
 */
export type EmbedResult =
  | ({ kind: "embedded" } & Embedding)
  | { kind: "failed"; reason: EmbedFailure; model: ModelIdentity }
  | { kind: "deferred" };

/**
 * The most texts one call takes; a call with more is refused whole. A call
 * costs a round trip of 10 to 36 ms on Cloudflare (0.04 ms locally),
 * against 1 to 3 ms of tokenising and reading rows per text: 16 texts a
 * call took the 4-layer model from 106 to 67 ms a 300-token passage, with
 * at most 2 ms of round trip left in each, so more would buy nothing.
 */
export const maxTextsPerCall = 16;

/**
 * The most tokens one call embeds, counted as the encoder runs them (a
 * trimmed table's removed piece as the rows it is written as): once a
 * text would go past it, it and every text after it are `deferred`, so a
 * call ends within about 1.7 s of CPU for the 4-layer model and 5 s for
 * a 10-layer one of width 384 (0.21 and 0.61 ms a token on Cloudflare,
 * against the 30 s a Durable Object request may use). It is 16 texts of 512 tokens: with a model that reads
 * at most 512, a call of 16 always fits; with one that reads 1,024, 8 full
 * texts do. A text whose module trapped counts the tokens it was given,
 * and a text tried again counts twice. A caller that wants shorter calls
 * sends fewer texts.
 */
export const maxTokensPerCall = 8192;

// An idle object can hibernate after ten seconds. An alarm arriving after
// hibernation sees no model and stops, without paying for a reload.
const warmPingMs = 8000;

/** The short text embedded once after each load. */
const warmUpText =
  "Warm-up: a short sentence so every kernel runs once before the first text.";
/** How many token rows are written in one transaction: about 1.5 MiB of the real model's. */
const rowsPerBatch = 4096;

/** The two files the module reads whole, by the name the storage keeps them under. */
const wholeFiles = ["tokenizer", "encoder"] as const;
type WholeFile = (typeof wholeFiles)[number];
type Which = WholeFile | "tokens";

/** The token table as copied: its rows' format, how many rows, and each row's bytes. */
interface TableRecord {
  format: RowFormat;
  rows: number;
  rowBytes: number;
}

/** A model in memory, ready to embed. */
export interface Loaded {
  engine: Engine;
  table: TableRecord;
  identity: ModelIdentity;
}

const deferred: EmbedResult = { kind: "deferred" };

/** The model's files as the storage records them, to tell whether it holds this model. */
const filesOf = (model: EmbedModel): string =>
  [model.tokenizer.sha256, model.encoder.sha256, model.tokens.sha256].join(" ");

const isRowFormat = (value: string): value is RowFormat =>
  value === "float" || value === "int8";

const isText = (value: unknown): value is string => typeof value === "string";

/** Why `error` fails one text and not its call; undefined when it fails the call. */
const failureOf = (error: unknown): EmbedFailure | undefined => {
  if (error instanceof TextTooLongError) {
    return "too-long";
  }
  if (error instanceof WebAssembly.RuntimeError) {
    return "kernel";
  }
  return undefined;
};

export class Embedder extends DurableObject<EmbedderEnv> {
  /** The model this object runs: the one core ships, unless a test names another. */
  protected readonly model: EmbedModel = shippedModel;
  /** Which integer kernels run: the fastest for this CPU, unless a test picks one. */
  protected readonly kernel: Kernel = "auto";
  /**
   * How the tokenizer and encoder are stored: parts of 1 MiB (a SQLite
   * value holds 2 MB at most), unless a test stores smaller ones.
   */
  protected readonly partBytes: number = 2 ** 20;
  private loading: Promise<Loaded> | undefined;
  private warmUntil = 0;
  private activeBatches = 0;
  /** The last call that gives way (`embedMany`) this object took. */
  private lastGivingWay: Promise<null> = Promise.resolve(null);

  constructor(ctx: DurableObjectState, env: EmbedderEnv) {
    super(ctx, env);
    const { sql } = ctx.storage;
    sql.exec(`CREATE TABLE IF NOT EXISTS model_part (
      file TEXT NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (file, part))`);
    sql.exec(
      "CREATE TABLE IF NOT EXISTS token_row (id INTEGER PRIMARY KEY, row BLOB NOT NULL)"
    );
    // One row once every file is in and checked: the model's files, by
    // hash, and the token table's rows and their width as copied.
    sql.exec(`CREATE TABLE IF NOT EXISTS loaded_model (
      id INTEGER PRIMARY KEY CHECK (id = 1), files TEXT NOT NULL, format TEXT NOT NULL)`);
    // The rows and width came later, so they are added where missing and
    // may be null: a row without them was written before them, and is
    // copied again.
    const columns = new Set(
      sql
        .exec<{ name: string }>(
          "SELECT name FROM pragma_table_info('loaded_model')"
        )
        .toArray()
        .map(({ name }) => name)
    );
    for (const column of ["rows", "row_bytes"]) {
      if (!columns.has(column)) {
        sql.exec(`ALTER TABLE loaded_model ADD COLUMN ${column} INTEGER`);
      }
    }
  }

  private async keepWarm(ms: number): Promise<void> {
    const now = Date.now();
    this.warmUntil = ms > 0 ? now + ms : 0;
    const armed = await this.ctx.storage.getAlarm();
    if (this.warmUntil === 0) {
      if (armed !== null) {
        await this.ctx.storage.deleteAlarm();
      }
      return;
    }
    const next = Math.min(this.warmUntil, now + warmPingMs);
    if (armed === null || armed > next) {
      await this.ctx.storage.setAlarm(next);
    }
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    if (this.loading === undefined || now >= this.warmUntil) {
      this.warmUntil = 0;
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.ctx.storage.setAlarm(Math.min(this.warmUntil, now + warmPingMs));
  }

  /** Loading already embeds the warm-up text. Zero releases any previous hold. */
  async warm(keepWarmMs = 0): Promise<void> {
    await this.keepWarm(keepWarmMs);
    await this.loaded();
  }

  /** All callers see this object's load. Yield between texts so other
   * isolates can ask while a warm batch runs synchronous Wasm. */
  async embedBulk(
    texts: readonly string[],
    giveUpAt: number,
    spillIfBusy: boolean
  ): Promise<EmbedResult[] | { kind: "busy" }> {
    if (spillIfBusy && this.activeBatches > 0) {
      return { kind: "busy" };
    }
    this.activeBatches += 1;
    try {
      return await this.embedMany(texts, giveUpAt, { giveWay: true });
    } finally {
      this.activeBatches -= 1;
    }
  }

  /** The embedding of `text`, cut at the most tokens the model reads; throws when it can't be made. */
  async embed(text: string): Promise<Embedding> {
    const loaded = await this.loaded();
    const ids = this.inModule(() => loaded.engine.tokenize(text));
    return { vector: this.vectorOf(loaded, ids), model: loaded.identity };
  }

  /**
   * A result per text, in order (`EmbedResult`), each vector the same bits
   * as `embed` gives the text alone. At most `maxTextsPerCall` texts, and
   * `maxTokensPerCall` tokens: the texts after are `deferred`. Throws, and
   * answers nothing, when the model can't run at all (its files missing or
   * damaged): that is the embedder's failure, not a text's.
   *
   * `giveUpAt` (ms since the epoch, by the caller's clock) is when the
   * caller stops waiting: from then on each text left is `deferred`
   * without being tokenised or run. The object looks at it before it loads
   * its model and as each text starts, but workerd's clock moves only when
   * the object waits on I/O, not while it runs code, reads its own storage
   * or awaits what is already settled. So a call that arrives after its
   * caller gave up (one queued behind another call included) starts no
   * load, and one that waited for a load from the bucket defers what is
   * left; a call that starts in time on a loaded model runs to its tokens'
   * bound (`maxTokensPerCall`) whatever the clock. A load already started
   * goes on for whoever else waits for it.
   *
   * On plain workerd, bulk work shares a thread with every request. A
   * continuous stream of single-text calls kept sockets and timers waiting
   * for over a minute. With `giveWay`, run one bulk call at a time and
   * wait 1 ms before every attempt, including the first and any retry.
   * Waiting 0 ms did not reliably poll the sockets. Check the deadline
   * after the wait, when the clock has advanced. A single long text or
   * a model reload can still delay a request. Questions skip the queue.
   */
  async embedMany(
    texts: readonly string[],
    giveUpAt?: number,
    {
      giveWay = false,
      keepWarmMs = 0,
    }: { giveWay?: boolean; keepWarmMs?: number } = {}
  ): Promise<EmbedResult[]> {
    if (texts.length > maxTextsPerCall) {
      throw new RangeError(
        `An embedder call takes at most ${maxTextsPerCall} texts: send more as several calls.`
      );
    }
    // Start the idle window with the question, even if a cold load
    // outlasts its caller. A failed load releases the alarm in loadOnce.
    if (keepWarmMs > 0 && (giveUpAt === undefined || Date.now() < giveUpAt)) {
      await this.keepWarm(keepWarmMs);
    }
    if (!giveWay) {
      return await this.embedEach(texts, giveUpAt, false);
    }
    // Keep only the signal to start the next call, never a batch's vectors.
    const before = this.lastGivingWay;
    const done = Promise.withResolvers<null>();
    this.lastGivingWay = done.promise;
    try {
      await before;
      return await this.embedEach(texts, giveUpAt, true);
    } finally {
      done.resolve(null);
    }
  }

  /** `embedMany`'s texts, one after the other. */
  private async embedEach(
    texts: readonly string[],
    giveUpAt: number | undefined,
    giveWay: boolean
  ): Promise<EmbedResult[]> {
    const results: EmbedResult[] = [];
    // Every token the encoder was given, a trapped attempt's included, so
    // the bound holds whatever traps.
    let tokens = 0;
    for (const text of texts) {
      if (results.at(-1)?.kind === "deferred") {
        results.push(deferred);
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- one text at a time: after a trap, the next one loads a fresh instance
      let [result, used] = await this.embedOne(
        text,
        maxTokensPerCall - tokens,
        giveUpAt,
        giveWay
      );
      tokens += used;
      if (result.kind === "failed" && result.reason === "kernel") {
        // The trap may be the instance's (one worn by what ran before it),
        // not the text's: once more on the fresh one, then it is final.
        // oxlint-disable-next-line no-await-in-loop -- as above
        [result, used] = await this.embedOne(
          text,
          maxTokensPerCall - tokens,
          giveUpAt,
          giveWay
        );
        tokens += used;
      }
      results.push(result);
    }
    return results;
  }

  /**
   * One text of a call, within `budget` tokens and before `giveUpAt`, and
   * the tokens the encoder was given for it: a trapped attempt's too.
   */
  private async embedOne(
    text: unknown,
    budget: number,
    giveUpAt: number | undefined,
    giveWay: boolean
  ): Promise<[EmbedResult, number]> {
    if (giveWay) {
      await scheduler.wait(1);
    }
    const givenUp = (): boolean =>
      giveUpAt !== undefined && Date.now() >= giveUpAt;
    if (givenUp()) {
      return [deferred, 0];
    }
    const loaded = await this.loaded();
    if (givenUp()) {
      return [deferred, 0];
    }
    if (!isText(text)) {
      return [
        { kind: "failed", reason: "not-text", model: loaded.identity },
        0,
      ];
    }
    let given = 0;
    try {
      const ids = this.inModule(() => loaded.engine.tokenize(text));
      if (ids.length > budget) {
        return [deferred, 0];
      }
      given = ids.length;
      const vector = this.vectorOf(loaded, ids);
      return [{ kind: "embedded", vector, model: loaded.identity }, given];
    } catch (error) {
      const reason = failureOf(error);
      if (reason === undefined) {
        throw error;
      }
      return [{ kind: "failed", reason, model: loaded.identity }, given];
    }
  }

  /** Runs `step` in the module. */
  private inModule<T>(step: () => T): T {
    try {
      return step();
    } catch (error) {
      // A trap leaves the module's state unknown: the next text loads a
      // fresh instance from storage instead of using this one.
      if (error instanceof WebAssembly.RuntimeError) {
        this.loading = undefined;
      }
      throw error;
    }
  }

  /** The embedding of the tokens `ids`. */
  private vectorOf(loaded: Loaded, ids: Int32Array): Float32Array {
    return this.inModule(() =>
      loaded.engine.embed(ids, loaded.table.format, (distinct) =>
        this.rows(distinct, loaded.table.rowBytes)
      )
    );
  }

  /** The model, loaded once per life of the object. */
  protected async loaded(): Promise<Loaded> {
    this.loading ??= this.loadOnce();
    return await this.loading;
  }

  /** Loads the model; a failed load is forgotten, so the next call tries again. */
  private async loadOnce(): Promise<Loaded> {
    try {
      return await this.load();
    } catch (error) {
      this.loading = undefined;
      if (this.warmUntil > 0) {
        await this.keepWarm(0);
      }
      throw error;
    }
  }

  private async load(): Promise<Loaded> {
    const table = this.recorded() ?? (await this.copyFiles());
    this.checkTable(table);
    let engine: Engine;
    try {
      engine = new Engine(
        wasm,
        {
          tokenizer: this.stored("tokenizer"),
          encoder: this.stored("encoder"),
        },
        this.kernel
      );
      const width = rowBytes(table.format, engine.dim);
      if (table.rows !== engine.tableRows || table.rowBytes !== width) {
        throw new ModelFilesError(
          `${this.model.name}'s token table doesn't fit its tokenizer and encoder: ${engine.tableRows} rows of ${width} bytes wanted.`
        );
      }
    } catch (error) {
      // Files the module refuses, or that don't fit the table: hashed
      // again, a copy that isn't what the model names is damaged storage,
      // copied again next time. One that is stays: the module can't run
      // this model, and copying it again would only be refused again.
      if (error instanceof ModelFilesError) {
        for (const file of wholeFiles) {
          // oxlint-disable-next-line no-await-in-loop -- one file at a time, to keep memory low
          if (!(await this.intact(file))) {
            throw this.damaged(`${file} file`);
          }
        }
      }
      throw error;
    }
    const loaded = {
      engine,
      table,
      identity: await modelIdentity(this.model),
    };
    try {
      this.vectorOf(loaded, engine.tokenize(warmUpText));
    } catch (error) {
      // The warm-up text is always the same, so a trap on it is the
      // embedder's, not a caller's text's: no call can run.
      if (error instanceof WebAssembly.RuntimeError) {
        throw new ModelFilesError(
          `${this.model.name} can't run here: the module trapped on the warm-up text.`,
          { cause: error }
        );
      }
      throw error;
    }
    return loaded;
  }

  /**
   * The token table as recorded after its copy, when the storage holds this
   * model's files and this release recorded them in full.
   */
  private recorded(): TableRecord | null {
    const [stored] = this.ctx.storage.sql
      .exec<{
        files: string;
        format: string;
        rows: number | null;
        row_bytes: number | null;
      }>("SELECT files, format, rows, row_bytes FROM loaded_model")
      .toArray();
    if (
      stored?.files !== filesOf(this.model) ||
      !isRowFormat(stored.format) ||
      stored.rows === null ||
      stored.row_bytes === null
    ) {
      return null;
    }
    return {
      format: stored.format,
      rows: stored.rows,
      rowBytes: stored.row_bytes,
    };
  }

  /**
   * Fails unless the token table is what `table` records, as far as its
   * primary key tells without reading every row: rows 0 to rows - 1, the
   * first and last of the recorded width.
   */
  private checkTable(table: TableRecord): void {
    const [found] = this.ctx.storage.sql
      .exec<{
        last: number | null;
        first_bytes: number | null;
        last_bytes: number | null;
      }>(
        `SELECT (SELECT MAX(id) FROM token_row) AS last,
          (SELECT LENGTH(row) FROM token_row WHERE id = 0) AS first_bytes,
          (SELECT LENGTH(row) FROM token_row ORDER BY id DESC LIMIT 1) AS last_bytes`
      )
      .toArray();
    if (
      found?.last !== table.rows - 1 ||
      found.first_bytes !== table.rowBytes ||
      found.last_bytes !== table.rowBytes
    ) {
      throw this.damaged();
    }
  }

  /** Forgets the copy of the model, so the next call copies it again. */
  private forget(): void {
    this.ctx.storage.sql.exec("DELETE FROM loaded_model");
    this.loading = undefined;
  }

  /** Forgets the copy of the model, and returns the error that says `what` of it is damaged. */
  private damaged(what = "token table"): ModelFilesError {
    this.forget();
    return new ModelFilesError(
      `${this.model.name}'s ${what} in storage is damaged: the next call copies it from the model files bucket again.`
    );
  }

  /**
   * Copies the model's files from the bucket into storage, after clearing
   * whatever was there, and records the model once all of them are in and
   * checked. Returns the token table as recorded.
   */
  private async copyFiles(): Promise<TableRecord> {
    const { sql } = this.ctx.storage;
    const clear = (): void => {
      this.ctx.storage.transactionSync(() => {
        sql.exec("DELETE FROM loaded_model");
        sql.exec("DELETE FROM model_part");
        sql.exec("DELETE FROM token_row");
      });
    };
    clear();
    try {
      for (const file of wholeFiles) {
        // oxlint-disable-next-line no-await-in-loop -- one file at a time, to keep memory low
        await this.copyWhole(file);
      }
      const table = await this.copyTokens();
      sql.exec(
        "INSERT INTO loaded_model (id, files, format, rows, row_bytes) VALUES (1, ?, ?, ?, ?)",
        filesOf(this.model),
        table.format,
        table.rows,
        table.rowBytes
      );
      return table;
    } catch (error) {
      clear();
      throw error;
    }
  }

  /** The file's bytes from the bucket, read in order and hashed as they come. */
  private async open(which: Which): Promise<HashingReader> {
    const file = this.model[which];
    const object = await this.env.MODEL_FILES.get(modelFileKey(file));
    if (object === null) {
      throw new ModelFilesError(
        `${this.model.name}'s ${which} file is missing: no ${modelFileKey(file)} in the model files bucket.`
      );
    }
    if (object.size !== file.size) {
      await object.body.cancel();
      throw new ModelFilesError(
        `${this.model.name}'s ${which} file is ${object.size} bytes, not ${file.size}.`
      );
    }
    return new HashingReader(object.body);
  }

  /** Fails unless what `reader` read is `file`, byte for byte. */
  private async check(
    which: Which,
    file: ModelFile,
    reader: HashingReader
  ): Promise<void> {
    const sha256 = await reader.sha256();
    if (reader.total !== file.size || sha256 !== file.sha256) {
      throw new ModelFilesError(
        `${this.model.name}'s ${which} file has SHA-256 ${sha256} (${reader.total} bytes), not ${file.sha256}.`
      );
    }
  }

  /**
   * Opens the file, lets `copy` read it to its end, and checks it. On any
   * failure the bucket's stream is cancelled before the error goes on.
   */
  private async copyFile<T>(
    which: Which,
    copy: (reader: HashingReader) => Promise<T>
  ): Promise<T> {
    const reader = await this.open(which);
    try {
      const result = await copy(reader);
      await this.check(which, this.model[which], reader);
      return result;
    } catch (error) {
      await reader.cancel();
      throw error;
    }
  }

  private async copyWhole(which: WholeFile): Promise<void> {
    await this.copyFile(which, async (reader) => {
      for (let part = 0; ; part += 1) {
        // oxlint-disable-next-line no-await-in-loop -- a stream is read in order
        const bytes = await reader.read(this.partBytes);
        if (bytes === null) {
          break;
        }
        this.ctx.storage.sql.exec(
          "INSERT INTO model_part (file, part, bytes) VALUES (?, ?, ?)",
          which,
          part,
          bytes
        );
      }
    });
  }

  private async copyTokens(): Promise<TableRecord> {
    return await this.copyFile("tokens", this.copyRows);
  }

  /** Reads the token table into storage, a row per token (an arrow, as `copyFile` calls it unbound). */
  private readonly copyRows = async (
    reader: HashingReader
  ): Promise<TableRecord> => {
    const header = readTokensHeader(
      (await reader.read(tokensHeaderBytes)) ?? new Uint8Array()
    );
    if (header === null) {
      throw new ModelFilesError(
        `${this.model.name}'s tokens file isn't a token table of this version.`
      );
    }
    const size = rowBytes(header.format, header.dim);
    const wrongRows = (): ModelFilesError =>
      new ModelFilesError(
        `${this.model.name}'s tokens file doesn't hold the ${header.rows} rows its header names.`
      );
    const { sql } = this.ctx.storage;
    let rows = 0;
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- a stream is read in order
      const block = await reader.read(size * rowsPerBatch);
      if (block === null) {
        break;
      }
      const first = rows;
      const count = block.byteLength / size;
      if (!Number.isInteger(count) || first + count > header.rows) {
        throw wrongRows();
      }
      this.ctx.storage.transactionSync(() => {
        for (let i = 0; i < count; i += 1) {
          sql.exec(
            "INSERT INTO token_row (id, row) VALUES (?, ?)",
            first + i,
            block.subarray(i * size, (i + 1) * size)
          );
        }
      });
      rows += count;
    }
    if (rows !== header.rows) {
      throw wrongRows();
    }
    return { format: header.format, rows, rowBytes: size };
  };

  /**
   * A stored file at the size the model names, its parts read from storage
   * one at a time as the module takes them in. The engine refuses a file
   * whose parts end short of its size.
   */
  private stored(file: WholeFile): FileBytes {
    const { size } = this.model[file];
    return { size, parts: this.partsOf(file, size) };
  }

  /**
   * The parts of `file`, in order: each must be the next and `partBytes`
   * long, the last what is left of `size`, and none missing at the end.
   * A part missing, extra or of another length is damaged storage
   * (`load` forgets the copy).
   * @yields {Uint8Array} Each part's bytes, read from storage as the module asks for it.
   */
  private *partsOf(file: WholeFile, size: number): Generator<Uint8Array> {
    const stored = this.ctx.storage.sql.exec<{
      part: number;
      bytes: ArrayBuffer;
    }>("SELECT part, bytes FROM model_part WHERE file = ? ORDER BY part", file);
    const broken = (): ModelFilesError =>
      new ModelFilesError(
        `${this.model.name}'s ${file} file in storage isn't in parts of ${this.partBytes} bytes.`
      );
    let next = 0;
    for (const { part, bytes } of stored) {
      const left = size - next * this.partBytes;
      if (
        part !== next ||
        left <= 0 ||
        bytes.byteLength !== Math.min(this.partBytes, left)
      ) {
        throw broken();
      }
      yield new Uint8Array(bytes);
      next += 1;
    }
    if (next * this.partBytes < size) {
      throw broken();
    }
  }

  /**
   * Whether the stored `file` is, part by part and by its SHA-256, the
   * file the model names: read again only once a load was refused, to
   * tell damaged storage from a model the module can't run.
   */
  private async intact(file: WholeFile): Promise<boolean> {
    const { sha256, size } = this.model[file];
    const digest = new crypto.DigestStream("SHA-256");
    const hash = digest.getWriter();
    let inParts = true;
    try {
      for (const part of this.partsOf(file, size)) {
        // oxlint-disable-next-line no-await-in-loop -- hashed in order
        await hash.write(part);
      }
    } catch (error) {
      if (!(error instanceof ModelFilesError)) {
        throw error;
      }
      inParts = false;
    } finally {
      // Closed, not aborted, whatever happened: an aborted stream's digest
      // rejects with no one waiting for it.
      await hash.close();
    }
    return inParts && toHex(new Uint8Array(await digest.digest)) === sha256;
  }

  /**
   * The token table's rows for `ids` (distinct), each `width` bytes: a row
   * missing or of another width is damaged storage.
   */
  private rows(ids: number[], width: number): Map<number, Uint8Array> {
    const found = this.ctx.storage.sql.exec<{ id: number; row: ArrayBuffer }>(
      "SELECT id, row FROM token_row WHERE id IN (SELECT value FROM json_each(?))",
      JSON.stringify(ids)
    );
    const rows = new Map(
      Array.from(found, ({ id, row }) => [id, new Uint8Array(row)])
    );
    if (
      rows.size !== ids.length ||
      [...rows.values()].some((row) => row.byteLength !== width)
    ) {
      throw this.damaged();
    }
    return rows;
  }
}

/** The embedder that embeds questions, by itself so that a question never waits behind bulk work. */
export const questionEmbedder = (
  namespace: DurableObjectNamespace<Embedder>
): DurableObjectStub<Embedder> => namespace.getByName("questions");
