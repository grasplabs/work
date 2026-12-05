import type { QueryReference } from "./client-core.ts";
import { queryKey } from "./client-query-entry.ts";
import type { QueryEntry, QuerySnapshot } from "./client-query-entry.ts";
import { inputOf, readReference } from "./client-request.ts";
import type { FunctionArgs, FunctionReturn } from "./function-references.ts";

// A mutation's place over the page's results, and optimistic updates, as
// Convex's client has them. Every mutation or action call holds a layer
// over core's results while it is in flight, and its caller hears its
// outcome when the layer goes: so once `await mutate()` returns, every
// query the page shows already includes the commit, and a form that
// closes on success, or a cell that stops saving, never shows the old
// value between core's answer and the push that includes it. Convex's
// client holds a mutation's answer the same way, until the query results
// at or past its commit's timestamp are applied (convex-js
// `RequestManager.onResponse`, `removeCompleted`).
//
// A mutation call may also carry an update of the queries the page shows,
// applied at once, so the person sees their click's result before core
// answers it: its layer guesses that, and one without guesses nothing.
// A layer is never a write into core's results: what a page shows of a
// query is core's latest result with every layer still held run on top,
// in the order their mutations were sent, again whenever any result or
// layer changes. Nothing of a layer leaves the page's memory: it is never
// sent to core or to another tab, and core checks the mutation as it
// checks any.
//
// A layer goes once it is no longer needed:
//
// - Its call failed or was refused: at once, so the page shows core's
//   results again; the caller gets the refusal as without one.
// - Its call answered, and core's result of each query the page shows
//   includes the commit: the commit's answer names the generation each
//   table it changed moved to, of the tables the person may read, and
//   every push names the generation of each table its read saw; a result
//   read at or past the commit's generations of the tables it read
//   includes it, and one that read none of them can't change by it. Never
//   by time or arrival: an answer and the push that includes its commit
//   come apart, in either order. A call whose answer names no table (an
//   action, a mutation that changed nothing the person may read) goes at
//   its answer, as one when the page shows no query of what it changed.
// - No query it waits for is shown any more: one the page stops showing,
//   or one that fails, keeps no layer waiting.
// - Access lost (a fence): every layer goes, with everything cached.
//
// Nothing else ends the wait: no timer. A push the page misses is a lost
// subscription, which follows again with a fresh read, at the current
// generations (client-query-following.ts); core reads a query again after
// every write of the person's to what it read, and pushes its generations
// even when it reads the same (`confirm`).
//
// Failure modes, and how each is closed:
//
// - A flicker back to what was before, between the answer and the push
//   that includes it: the layer stays until that push, and goes in the
//   same step that shows it; its caller hears the answer then.
// - The push comes before the answer: until its mutation answers, a
//   layer is run over the result each query it changed had when it
//   started (`#frozen`), so a result that already includes the commit
//   never has the guess added a second time; core's newer result shows
//   once the answer says which it is.
// - A guess core doesn't agree with, which leaves the query's result as
//   it was: core tells the page a query its person's own write made it
//   read again was read at the commit's generations even when it reads the
//   same (query-subscriptions.ts `Evaluation.mine`, `confirm`), so the
//   layer still goes, and the guess with it. A write the person's row
//   rules hide from them is told the same way.
// - Several mutations in flight, answered in any order: each layer waits
//   for its own commit; the later ones run over the earlier ones' result.
// - A query the page doesn't show: an update leaves it alone, and no
//   layer waits for it (a later read is core's afresh, which includes the
//   commit).
// - An update that throws, or changes what it read: its layer shows
//   nothing for that run (the error is logged for the builder), and it
//   only ever reads copies.

/**
 * What an optimistic update reads and changes: the results of the
 * queries the page shows now, as the page shows them, earlier optimistic
 * updates included.
 */
export interface OptimisticLocalStore {
  /**
   * The result of the query `query` names with `args` as the page shows
   * it now, a copy: `undefined` when the page doesn't show it, while it
   * loads, or when it failed.
   */
  readonly getQuery: <Reference extends QueryReference>(
    query: Reference,
    ...args: Record<never, never> extends FunctionArgs<Reference>
      ? [args?: FunctionArgs<Reference>]
      : [args: FunctionArgs<Reference>]
  ) => FunctionReturn<Reference> | undefined;
  /**
   * Every result of `query` the page shows now, whatever its arguments,
   * each a copy: the pages of a `usePaginatedQuery` list among them.
   */
  readonly getAllQueries: <Reference extends QueryReference>(
    query: Reference
  ) => {
    args: FunctionArgs<Reference>;
    value: FunctionReturn<Reference> | undefined;
  }[];
  /**
   * Shows `value` as the result of the query `query` names with `args`,
   * until the mutation's commit is in core's result of it, or the
   * mutation fails. Nothing happens for a query the page doesn't show.
   */
  readonly setQuery: <Reference extends QueryReference>(
    query: Reference,
    args: FunctionArgs<Reference>,
    value: FunctionReturn<Reference>
  ) => void;
}

/**
 * An optimistic update: changes `localStore` as the mutation called with
 * `args` is expected to. It may run several times, over newer results, so
 * it only reads `localStore` and its arguments, and changes nothing else.
 */
export type OptimisticUpdate<Args> = (
  localStore: OptimisticLocalStore,
  args: Args
) => void;

/** A core result a layer runs over: a snapshot and what its read saw. */
interface Base {
  readonly snapshot: QuerySnapshot;
  readonly generations: Readonly<Record<string, number>> | undefined;
}

/** One call's layer, while it is held: its optimistic update, if any. */
export interface Layer {
  readonly update: ((localStore: OptimisticLocalStore) => void) | undefined;
  /** What its commit moved, once it answered (`Committed.generations`). */
  generations: Readonly<Record<string, number>> | undefined;
  /** Resolves once the layer goes. */
  readonly gone: PromiseWithResolvers<void>;
}

/**
 * Whether `base` was read at or past every generation of `generations`
 * of a table it read: it includes the commit that moved them.
 */
const includes = (
  base: Base,
  generations: Readonly<Record<string, number>>
): boolean => {
  const read = base.generations;
  // A commit that changed nothing is in every result.
  if (Object.keys(generations).length === 0) {
    return true;
  }
  if (read === undefined) {
    return false;
  }
  return Object.entries(generations).every(
    ([table, generation]) =>
      !Object.hasOwn(read, table) || (read[table] ?? 0) >= generation
  );
};

/** What `snapshot` holds, as an update reads it: a copy, if anything. */
const readable = (snapshot: QuerySnapshot): unknown =>
  snapshot.error === undefined && snapshot.value !== undefined
    ? structuredClone(snapshot.value)
    : undefined;

/** Tells `entry`'s readers it may show something new. */
const tell = (entry: QueryEntry): void => {
  for (const listener of entry.listeners) {
    listener();
  }
};

/**
 * The client's optimistic layers over its query cache: what each entry
 * shows (`QueryEntry.view`) is its result with them run on top.
 */
export class OptimisticLayers {
  #layers: Layer[] = [];
  /**
   * The result each query a layer still waiting for its answer changed
   * had then: what those layers run over until they answer.
   */
  readonly #frozen = new Map<QueryEntry, Base>();
  /** The queries the cache holds, by key. */
  readonly #entries: ReadonlyMap<string, QueryEntry>;

  constructor(entries: ReadonlyMap<string, QueryEntry>) {
    this.#entries = entries;
  }

  /**
   * Holds a call's layer, its update (if any) shown at once, until it
   * answers or fails.
   */
  add(update: Layer["update"]): Layer {
    const layer: Layer = {
      update,
      generations: undefined,
      gone: Promise.withResolvers(),
    };
    this.#layers.push(layer);
    this.#repaint();
    return layer;
  }

  /**
   * `layer`'s call answered, its commit moving tables to `generations`:
   * settles once every query the page shows includes it.
   */
  async answered(
    layer: Layer,
    generations: Readonly<Record<string, number>>
  ): Promise<void> {
    layer.generations = generations;
    this.#repaint();
    await layer.gone.promise;
  }

  /** Drops `layer`: its call failed, or its outcome is unknown. */
  failed(layer: Layer): void {
    if (this.#layers.includes(layer)) {
      this.#layers = this.#layers.filter((held) => held !== layer);
      this.#repaint();
    }
    layer.gone.resolve();
  }

  /** Drops every layer: access was lost (a fence). */
  clear(): void {
    const dropped = this.#layers;
    if (dropped.length > 0) {
      this.#layers = [];
      this.#repaint();
    }
    for (const layer of dropped) {
      layer.gone.resolve();
    }
  }

  /**
   * What a layer waits for changed without a new result: a query was read
   * again at newer generations and found the same (`confirm`), or the page
   * stopped showing one.
   */
  recheck(): void {
    if (this.#layers.length > 0 || this.#frozen.size > 0) {
      this.#repaint();
    }
  }

  /** `entry` shows a new result of core's (`show`). */
  shown(entry: QueryEntry): void {
    if (this.#layers.length === 0 && this.#frozen.size === 0) {
      entry.view = entry.snapshot;
      tell(entry);
      return;
    }
    this.#repaint(entry);
  }

  /**
   * The result `entry`'s layers run over (see `#frozen`): core's latest
   * once that is a failure, which shows as it is, at once.
   */
  #baseOf(entry: QueryEntry): Base {
    const latest = { snapshot: entry.snapshot, generations: entry.generations };
    return entry.snapshot.error === undefined
      ? (this.#frozen.get(entry) ?? latest)
      : latest;
  }

  /**
   * Whether a query the page shows has a result that misses the commit
   * that moved tables to `generations`: one still loading waits for its
   * first; a failure shows as it is.
   */
  #behind(generations: Readonly<Record<string, number>>): boolean {
    for (const entry of this.#entries.values()) {
      const base = this.#baseOf(entry);
      if (
        entry.listeners.size > 0 &&
        base.snapshot.error === undefined &&
        !includes(base, generations)
      ) {
        return true;
      }
    }
    return false;
  }

  /** The entry of `query` with `args` the page shows, if it shows it. */
  #shownEntry(query: unknown, args: unknown): QueryEntry | undefined {
    const entry = this.#entries.get(
      queryKey(readReference(query, "query").name, inputOf(args))
    );
    return entry !== undefined && entry.listeners.size > 0 ? entry : undefined;
  }

  /**
   * Runs every layer over core's results again and shows what changed,
   * telling `entry` (a new result of core's) in any case.
   */
  #repaint(entry?: QueryEntry): void {
    let views = this.#run();
    // A query no waiting layer changes any more runs over core's latest
    // result: once more, if one was frozen.
    if (views.thawed) {
      views = this.#run();
    }
    // `entry` too, though the cache let go of it (`#accessChanged`): what
    // it shows is its own new result.
    const entries = new Set(this.#entries.values());
    if (entry !== undefined) {
      entries.add(entry);
    }
    for (const each of entries) {
      const view = views.values.get(each) ?? this.#baseOf(each).snapshot;
      if (view !== each.view) {
        each.view = view;
        tell(each);
      } else if (each === entry) {
        tell(each);
      }
    }
  }

  /** One run of every layer, in order, and what it shows. */
  #run(): { values: Map<QueryEntry, QuerySnapshot>; thawed: boolean } {
    const values = new Map<QueryEntry, QuerySnapshot>();
    const waiting = new Set<QueryEntry>();
    const current = (entry: QueryEntry): QuerySnapshot =>
      values.get(entry) ?? this.#baseOf(entry).snapshot;
    this.#layers = this.#layers.filter((layer) => {
      const sets = new Map<QueryEntry, QuerySnapshot>();
      const read = (entry: QueryEntry): unknown =>
        readable(sets.get(entry) ?? current(entry));
      const localStore: OptimisticLocalStore = {
        getQuery: (query, ...[args]) => {
          const entry = this.#shownEntry(query, args);
          // SAFETY: a copy of the result core validated against the
          // reference's declared return, or of what an update set as one.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          return (entry === undefined ? undefined : read(entry)) as never;
        },
        getAllQueries: (query) => {
          const { name } = readReference(query, "query");
          const shown = [...this.#entries.values()].filter(
            (entry) => entry.reference.name === name && entry.listeners.size > 0
          );
          // SAFETY: as in `getQuery`; each one's input is what was asked
          // of the query, which core checked against its arguments.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          return shown.map((entry) => ({
            args: structuredClone(entry.input),
            value: read(entry),
          })) as never;
        },
        setQuery: (query, args, value) => {
          const entry = this.#shownEntry(query, args);
          if (entry === undefined) {
            return;
          }
          const base = this.#baseOf(entry);
          // A failure shows as it is; a result that includes the commit
          // needs no guess.
          if (
            base.snapshot.error !== undefined ||
            (layer.generations !== undefined &&
              includes(base, layer.generations))
          ) {
            return;
          }
          sets.set(entry, { value: structuredClone(value), error: undefined });
        },
      };
      try {
        layer.update?.(localStore);
      } catch (error) {
        // The builder's bug: their page shows core's results meanwhile.
        console.error(error);
        sets.clear();
      }
      for (const [entry, value] of sets) {
        values.set(entry, value);
        if (layer.generations === undefined) {
          waiting.add(entry);
          if (!this.#frozen.has(entry)) {
            this.#frozen.set(entry, {
              snapshot: entry.snapshot,
              generations: entry.generations,
            });
          }
        }
      }
      // Answered, and every result the page shows includes its commit: no
      // longer needed (what it guessed, if anything, it set only over a
      // result that doesn't).
      const held =
        layer.generations === undefined || this.#behind(layer.generations);
      if (!held) {
        layer.gone.resolve();
      }
      return held;
    });
    let thawed = false;
    for (const entry of this.#frozen.keys()) {
      if (!waiting.has(entry)) {
        this.#frozen.delete(entry);
        thawed = true;
      }
    }
    return { values, thawed };
  }
}
