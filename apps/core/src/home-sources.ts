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
  for (const { item, sources, count } of reads) {
    if (count) {
      add(item, count, sources);
    }
  }
  for (const entry of brief.entries) {
    add(entry.key, "entry", entrySources(entry));
  }
  for (const { connectionId, mailAfter } of brief.sources) {
    add(connectionId, "connection", [`sync:${connectionId}`]);
    if (mailAfter) {
      add(connectionId, "cursor", [`sync:${mailAfter.id}`]);
    }
  }
  for (const decision of decisions) {
    const { threadKey, entry } = decision;
    const keys = entry
      ? entrySources(entry)
      : new Set(
          listed.get(threadKey)?.sources ??
            cached.get(threadKey)?.map(({ source }) => source)
        );
    if (decision.verdict === "filtered") {
      keys.add(`sync:${decision.filter.sourceId}`);
    }
    add(threadKey, "decision", keys);
  }
  return uses;
};

/** Remove each affected thread from its count once, even when several
 * messages were erased. Never subtract for a cached but uncounted card. */
export const withoutHomeSources = (
  brief: HomeBrief,
  removed: Use[]
): HomeBrief => {
  const entries = new Set<string>();
  const connections = new Set<string>();
  const cursors = new Set<string>();
  const counts = new Map<
    string,
    { items: Set<string>; meetingsLeft: Set<string> }
  >();
  for (const { source, kind, item } of removed) {
    if (kind === "entry") {
      entries.add(item);
    } else if (kind === "connection") {
      connections.add(item);
    } else if (kind === "cursor") {
      cursors.add(item);
    } else if (kind !== "decision") {
      const [id = ""] = source.slice("sync:".length).split("/");
      const counted = counts.get(id) ?? {
        items: new Set<string>(),
        meetingsLeft: new Set<string>(),
      };
      counted[kind].add(item);
      counts.set(id, counted);
    }
  }
  return {
    ...brief,
    entries: brief.entries.filter(({ key }) => !entries.has(key)),
    sources: brief.sources
      .filter(({ connectionId }) => !connections.has(connectionId))
      .map(({ mailAfter, ...source }) => {
        const lost = counts.get(source.connectionId);
        return {
          ...source,
          ...(mailAfter && !cursors.has(source.connectionId)
            ? { mailAfter }
            : {}),
          items: Math.max(0, source.items - (lost?.items.size ?? 0)),
          meetingsLeft: Math.max(
            0,
            source.meetingsLeft - (lost?.meetingsLeft.size ?? 0)
          ),
        };
      }),
  };
};
