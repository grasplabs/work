import type {
  FunctionArgs,
  FunctionReturn,
} from "../functions/function-references.ts";
import type { QueryReference } from "./client-core.ts";
import { queryKey } from "./client-query-entry.ts";
import type { QueryEntry, QuerySnapshot } from "./client-query-entry.ts";
import { inputOf, readReference } from "./client-request.ts";

// Optimistic updates, as Convex's client has them: a mutation call may
// carry an update of the queries the page shows, applied at once, so the
// person sees their click's result before core answers it. Each is a
// layer over core's results, never a write into them: what a page shows
// of a query is core's latest result with every layer still held run on
// top, in the order their mutations were sent, again whenever any result
// or layer changes. Nothing of a layer leaves the page's memory: it is
// never sent to core or to another tab, and core checks the mutation as
// it checks any.
//
// A layer goes once its mutation settles, whatever it settles as: core
// answers a commit only once the page shows it in every query it follows
// that the commit changed (apps/pages/query-subscriptions.ts `settled`), so
// core's results then hold what the layer guessed, or what core made of it; a
// failure or refusal shows core's results again, and the caller gets it
// as without an update. As Convex's client drops an update once its
// query results are past the mutation's commit.
//
// Failure modes, and how each is closed:
//
// - A flicker back to what was before, between the answer and the push
//   that includes it: core pushes, and the page takes, that push first.
// - The guess added twice, over a push that already includes the commit:
//   until the mutation in flight settles, the layers are run over the
//   result each query they changed had when it started (`#frozen`);
//   core's newer result shows as its layer goes.
// - What an earlier mutation saved gone from view while later ones
//   wait: as the oldest layer goes, the layers still held run over
//   core's latest results, which include it (`settled`).
// - A guess core doesn't agree with, or one that changed nothing: it
//   goes with the answer all the same.
// - Several mutations in flight, answered in any order: each layer goes
//   with its own answer; the later ones run over the earlier ones' result.
// - Access lost (a fence): every layer goes with everything cached.
// - A query the page doesn't show: an update leaves it alone (a later
//   read is core's afresh, which includes the commit).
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
   * until the mutation settles, its commit in core's result of it then.
   * Nothing happens for a query the page doesn't show.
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

/** One mutation call's optimistic update, while it is held. */
export interface Layer {
  readonly update: (localStore: OptimisticLocalStore) => void;
}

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
   * The result each query a layer changed had then: what the layers run
   * over until they settle.
   */
  readonly #frozen = new Map<QueryEntry, QuerySnapshot>();
  /** The queries the cache holds, by key. */
  readonly #entries: ReadonlyMap<string, QueryEntry>;

  constructor(entries: ReadonlyMap<string, QueryEntry>) {
    this.#entries = entries;
  }

  /** Holds `update`'s layer, shown at once, until its mutation settles. */
  add(update: Layer["update"]): Layer {
    const layer: Layer = { update };
    this.#layers.push(layer);
    this.#repaint();
    return layer;
  }

  /**
   * Drops `layer`: its mutation settled (answered, failed, or left
   * unknown), or was cancelled before it was sent. The oldest layer is
   * the only one whose mutation may be in flight (submissions.ts sends
   * the next once it settled): once it goes, nothing held is in core's
   * results yet, so the layers still held run over core's latest
   * results, which hold what the oldest saved, never over those frozen
   * before it.
   */
  settled(layer: Layer): void {
    if (this.#layers.includes(layer)) {
      if (this.#layers[0] === layer) {
        this.#frozen.clear();
      }
      this.#layers = this.#layers.filter((held) => held !== layer);
      this.#repaint();
    }
  }

  /** Drops every layer: access was lost (a fence). */
  clear(): void {
    if (this.#layers.length > 0) {
      this.#layers = [];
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
  #baseOf(entry: QueryEntry): QuerySnapshot {
    return entry.snapshot.error === undefined
      ? (this.#frozen.get(entry) ?? entry.snapshot)
      : entry.snapshot;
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
    // A query no layer changes any more runs over core's latest result:
    // once more, if one was frozen.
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
      const view = views.values.get(each) ?? this.#baseOf(each);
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
      values.get(entry) ?? this.#baseOf(entry);
    for (const layer of this.#layers) {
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
          // A failure shows as it is.
          if (this.#baseOf(entry).error !== undefined) {
            return;
          }
          sets.set(entry, { value: structuredClone(value), error: undefined });
        },
      };
      try {
        layer.update(localStore);
      } catch (error) {
        // The builder's bug: their page shows core's results meanwhile.
        console.error(error);
        sets.clear();
      }
      for (const [entry, value] of sets) {
        values.set(entry, value);
        waiting.add(entry);
        if (!this.#frozen.has(entry)) {
          this.#frozen.set(entry, entry.snapshot);
        }
      }
    }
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
