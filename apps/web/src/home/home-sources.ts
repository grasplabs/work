import type {
  ListedConnection,
  OfferedCatalog,
} from "@grasp-os/shared/connect";
import type { HomeBriefView } from "@grasp-os/shared/home-brief";
import type { HomeItemSource } from "@grasp-os/shared/waiting";

// The connections a person's Home brief may read: the active ones they use
// (their own, and the shared ones listed to them), each named and marked
// as the catalog names it, whatever the vendor. Which of them it reads
// (`enabledConnectionIds`, empty for all) is the person's to choose in
// Home's preferences. Pure.

/** A connection the brief may read. */
export interface HomeSourceConnection {
  id: string;
  source: HomeItemSource;
}

/** The active connections `userId` uses, as the catalog names them. */
export const homeSourcesOf = (
  listed: readonly ListedConnection[],
  catalog: Pick<OfferedCatalog, "entries">,
  userId: string
): HomeSourceConnection[] => {
  const entries = new Map(
    catalog.entries.map((entry) => [`${entry.source}:${entry.id}`, entry])
  );
  return listed.flatMap((connection) => {
    const theirs =
      connection.ownerUserId === null || connection.ownerUserId === userId;
    if (!theirs || connection.status !== "active") {
      return [];
    }
    const entry = entries.get(`${connection.source}:${connection.provider}`);
    return [
      {
        id: connection.id,
        source: {
          id: connection.provider,
          name: entry?.name ?? connection.name,
          logo: entry?.logo ?? null,
          account: connection.accountName,
        },
      },
    ];
  });
};

/** The sources the brief reads now: the ones chosen, else all of them. */
export const readSources = (
  sources: readonly HomeSourceConnection[],
  brief: Pick<HomeBriefView, "preferences"> | undefined
): HomeSourceConnection[] => {
  const chosen: readonly string[] =
    brief?.preferences.enabledConnectionIds ?? [];
  return chosen.length === 0
    ? [...sources]
    : sources.filter(({ id }) => chosen.includes(id));
};
