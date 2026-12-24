import type {
  HomeBrief,
  HomeBriefEntry,
} from "@grasp-os/shared/home-preferences";

import type { homeSources } from "./db/workspace/schema.ts";
import type {
  HomeBriefThreadDecision,
  HomeSourceRead,
} from "./home-brief-cache.ts";

type Use = typeof homeSources.$inferSelect;

export const homeThreadKeys = (entry: HomeBriefEntry) =>
  entry.kind === "reply"
    ? [entry.key, ...entry.related.map(({ key }) => key)]
    : [];

/** A stable card key identifies the person's actions, never the source
 * generation. Keep the full set of messages separately from the shorter
 * list of citations, including for decisions that have no visible card. */
export const homeSourceUses = (
  brief: HomeBrief,
  decisions: HomeBriefThreadDecision[],
  reads: HomeSourceRead[],
  prior: Pick<Use, "item" | "source">[]
): Use[] => {
  const uses: Use[] = [];
  const listed = new Map(reads.map((read) => [read.item, read]));
  const cached = Map.groupBy(prior, ({ item }) => item);
  const add = (item: string, kind: Use["kind"], sources: Iterable<string>) => {
    for (const source of sources) {
      uses.push({ item, kind, source });
    }
  };
  const entrySources = (entry: HomeBriefEntry) => {
    const keys = new Set(entry.cites.map(({ key }) => key));
    if (entry.kind === "reply") {
      for (const { cite } of entry.related) {
        keys.add(cite.key);
      }
      // A joined thread may have depended on older messages under
      // either its own key or the card it was already part of.
      const cited = new Set(keys);
      for (const item of homeThreadKeys(entry)) {
        const current = listed.get(item);
        if (current?.sources.some((source) => cited.has(source)) === true) {
          for (const source of current.sources) {
            keys.add(source);
          }
        }
        const previous = cached.get(item) ?? [];
        if (
          current?.carried === true ||
          previous.some(({ source }) => cited.has(source))
        ) {
          for (const { source } of previous) {
            keys.add(source);
          }
        }
      }
    }
    return keys;
  };
  for (const entry of brief.entries) {
    add(entry.key, "entry", entrySources(entry));
  }
  for (const { connectionId } of brief.sources) {
    add(connectionId, "connection", [`sync:${connectionId}`]);
  }
  for (const { threadKey, entry } of decisions) {
    const keys = entry
      ? entrySources(entry)
      : new Set(
          listed.get(threadKey)?.sources ??
            cached.get(threadKey)?.map(({ source }) => source)
        );
    add(threadKey, "decision", keys);
  }
  return uses;
};

/** `brief` without the entries and connections that `removed` rested on. */
export const withoutHomeSources = (
  brief: HomeBrief,
  removed: Use[]
): HomeBrief => {
  const gone = (kind: Use["kind"]) =>
    new Set(removed.flatMap((use) => (use.kind === kind ? [use.item] : [])));
  const entries = gone("entry");
  const connections = gone("connection");
  return {
    ...brief,
    entries: brief.entries.filter(({ key }) => !entries.has(key)),
    sources: brief.sources.filter(
      ({ connectionId }) => !connections.has(connectionId)
    ),
  };
};
