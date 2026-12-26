import type {
  Finding,
  FindRequest,
  RecallOverview,
  RecallRequest,
  Vocabulary,
} from "./contract.ts";
import { countingInto } from "./recall-counts.ts";
import { find } from "./recall.ts";
import type { WorkContext } from "./work.ts";

// Live access to what a store holds: some sources' readers are the host's
// to withdraw at any moment, before an erasure finishes. A search asks the
// host about every such source that could shape its answer, and ranks
// without those it withholds.

/** Shared passages whose producer can withdraw them before erasure finishes. */
export interface SourceAccess {
  /** Grouped sources share one upstream decision per <prefix><id>/ range. */
  prefixes: readonly { prefix: string; grouped?: boolean }[];
  withheld: NonNullable<WorkContext["withheldSources"]>;
}

/** The same for one person's own store: which of `person`'s captures they may no longer use. */
export interface PersonalAccess {
  prefixes: SourceAccess["prefixes"];
  withheld: (
    person: string,
    sources: Iterable<string>,
    failure?: "deny" | "retry" | "proposal"
  ) => Promise<Set<string>>;
}

/** What reading ranges of sources works with of its store. */
export interface LiveStore {
  readonly sql: SqlStorage;
  /** The host's live rule; undefined when it withdraws nothing here. */
  readonly access: SourceAccess | undefined;
  /** Whether the store was erased whole, as it is now. */
  readonly erased: () => boolean;
}

/** What a search works with of its store. */
export interface SearchedStore extends LiveStore {
  readonly vocabulary: Vocabulary;
  readonly counts: RecallOverview;
  /** Whether it holds anything to read now (store.ts `#readable`). */
  readonly readable: () => Promise<boolean>;
  /** Runs `read`, refused while a restore is under way. */
  readonly linked: <T>(read: () => T) => T;
  readonly epoch: () => string;
}

/** What a store that holds nothing finds: nothing, by every way. */
export const nothingFound = ({ mode }: RecallRequest): Finding => ({
  ...(mode === "automatic" && { automatic: { counts: [] } }),
  words: [],
  stopWords: [],
  terms: [],
  exact: [],
  capped: [],
  meaning: [],
  subjects: [],
  memories: { words: [], entities: [], meaning: [], rivals: [] },
});

const collectEvidence = (found: Finding, add: (source: string) => void) => {
  for (const { source } of found.stopWords) {
    add(source);
  }
  // Core's revocable producers are passage-only. Fail closed if
  // one ever supplies memory evidence, including a traversed edge.
  for (const list of Object.values(found.memories)) {
    for (const { source, via } of list) {
      if (source) {
        add(source.source);
      }
      for (const edge of via ?? []) {
        if (edge.source !== null) {
          add(edge.source);
        }
      }
    }
  }
  for (const { evidence } of found.subjects) {
    if (evidence.source !== null) {
      add(evidence.source);
    }
  }
};

const changesOf = (sql: SqlStorage): number =>
  sql.exec<{ changes: number }>("SELECT total_changes() AS changes").one()
    .changes;

/** Exclude inaccessible sources before ranking, limits and term counts.
 * Check only indexed ranges for the host's revocable producers. Any
 * new keys or groups that arrived during the check must wait for the next read. */
export const searchRanges = async <T>(
  { access, erased, sql }: LiveStore,
  read: (withheld?: ReadonlySet<string>) => T
): Promise<T> => {
  if (access === undefined) {
    return read();
  }
  const { prefixes } = access;
  const current = function* current() {
    for (const { prefix, grouped } of prefixes) {
      // Keep individual captures out of both the RPC and the SQL binding.
      // A malformed key without a slash is checked in full and refused.
      for (const { source } of sql.exec<{ source: string }>(
        grouped === true
          ? `SELECT DISTINCT CASE WHEN instr(source, '/') = 0 THEN source
               ELSE substr(source, 1, instr(source, '/')) END AS source
             FROM current_versions WHERE source GLOB ?`
          : "SELECT source FROM current_versions WHERE source GLOB ?",
        `${prefix}*`
      )) {
        yield source;
      }
    }
  };
  const keys = new Set(current());
  if (keys.size === 0) {
    return read();
  }
  const withheld = await access.withheld(keys);
  if (erased()) {
    return read();
  }
  for (const source of current()) {
    if (!keys.has(source)) {
      withheld.add(source);
    }
  }
  return read(withheld.size === 0 ? undefined : withheld);
};

/** Only listings that overlap a revocable source range need a live check. */
export const readPrefixes = async <T>(
  store: LiveStore,
  requested: readonly string[],
  read: (withheld?: ReadonlySet<string>) => T
): Promise<T> => {
  const prefixes = store.access?.prefixes ?? [];
  return prefixes.some(({ prefix }) =>
    requested.some((key) => key.startsWith(prefix) || prefix.startsWith(key))
  )
    ? await searchRanges(store, read)
    : read();
};

// Check potential contributors to this snapshot, including
// pre-limit counts, prose samples and vector shortlists. A denial may
// uncover more candidates. Never keep any ranking from a denied pass.
export const findLive = async (
  store: SearchedStore,
  asked: FindRequest
): Promise<Finding> => {
  const { access, counts, erased, linked, sql, vocabulary } = store;
  const way = countingInto(counts);
  const keys = new Set<string>();
  const candidates = access && {
    prefixes: access.prefixes.map(({ prefix }) => prefix),
    add: (source: string) => {
      const rule = access.prefixes.find(({ prefix }) =>
        source.startsWith(prefix)
      );
      if (rule) {
        const slash = source.indexOf("/");
        keys.add(
          rule.grouped === true && slash !== -1
            ? source.slice(0, slash + 1)
            : source
        );
      }
    },
  };
  // Stamp the same synchronous snapshot as the ranking, even when an
  // upstream denial forces a second read.
  const rank = (excluded?: ReadonlySet<string>) =>
    linked(() => {
      const result = find(
        sql,
        asked,
        way,
        excluded,
        !excluded || asked.withSnapshot ? candidates : undefined,
        vocabulary
      );
      if (candidates && (!excluded || asked.withSnapshot)) {
        collectEvidence(result, candidates.add);
      }
      if (asked.withSnapshot) {
        // A denied shortlist can expose a different set of candidates.
        // Only allowed keys can contribute to the returned ranking.
        const revocableKeys = [...keys].filter(
          (key) => excluded?.has(key) !== true
        );
        result.snapshot = {
          epoch: store.epoch(),
          revocable: keys.size > 0,
          revocableKeys,
        };
      }
      return result;
    });
  const found = rank();
  if (!access || keys.size === 0) {
    return found;
  }
  const snapshot = changesOf(sql);
  const denied = await access.withheld(keys);
  if (!erased() && denied.size === 0 && snapshot === changesOf(sql)) {
    return found;
  }
  // A denial can expose another denied shortlist. A concurrent write
  // can invalidate even an allow. Check the full ranges once in either
  // case, then rank the current snapshot without another yield.
  if (!(await store.readable())) {
    return nothingFound(asked);
  }
  return await searchRanges(store, (withheld) => {
    if (erased()) {
      return nothingFound(asked);
    }
    const excluded = new Set([...denied, ...(withheld ?? [])]);
    keys.clear();
    const ranked = rank(excluded);
    // Check the final evidence too, including traversed edges.
    collectEvidence(ranked, (source) => {
      if (
        excluded.has(source) ||
        excluded.has(source.slice(0, source.indexOf("/") + 1))
      ) {
        throw new Error("A withheld source remained in recall");
      }
    });
    return ranked;
  });
};
