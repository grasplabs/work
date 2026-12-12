import type {
  CatalogEntry,
  ListedConnection,
  OfferedCatalog,
} from "@grasp-os/shared/connect";
import type { HomeBriefView } from "@grasp-os/shared/home-brief";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { HomeItemSource } from "@grasp-os/shared/waiting";

import { integrationKey } from "../connections/integrations.ts";

// The connections a person's Home brief may read: the active ones they use
// (their own, and the shared ones listed to them), each named and marked
// as the catalog names it, whatever the vendor. Which of them it reads
// (`enabledConnectionIds`, empty for all) is the person's to choose in
// Home's preferences; to one who uses none, the preferences suggest a few
// the catalog offers them. Pure.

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

/** A connector Home suggests to a person who uses none yet. */
export interface HomeRecommendedSource {
  /** Its integration's key in the address (`/connectors/$integration`). */
  key: string;
  /** What its description is read from, in the page's language when rendered. */
  entry: { source: string; id: string; description: string | null };
  source: HomeItemSource;
}

/** How many connectors Home suggests at most. */
const RECOMMENDED = 4;

/** Where an entry stands among the suggestions: suites, then built-ins, then the rest. */
const rank = (entry: Pick<CatalogEntry, "suite" | "source">): number => {
  if (entry.suite === true) {
    return 0;
  }
  return entry.source === "connector" ? 1 : 2;
};

/**
 * The connectors `identity` could connect now, for a person who uses
 * none: the offered entries they don't use yet, that need no admin to
 * connect (shared only, a company client still to enter, the company's
 * network), by the catalog's own order, the suites first, then the
 * release's built-ins, then the rest. Whatever the vendor.
 */
export const homeRecommendedOf = (
  listed: readonly ListedConnection[],
  catalog: Pick<OfferedCatalog, "entries">,
  identity: Pick<Identity, "userId" | "role">
): HomeRecommendedSource[] => {
  const admin = isAdmin(identity.role);
  const used = new Set(
    listed
      .filter(
        (connection) =>
          connection.status === "active" &&
          (connection.ownerUserId === null ||
            connection.ownerUserId === identity.userId)
      )
      .map((connection) =>
        integrationKey(connection.source, connection.provider)
      )
  );
  return catalog.entries
    .filter(
      (entry) =>
        entry.offered &&
        !used.has(integrationKey(entry.source, entry.id)) &&
        (admin ||
          (entry.sharedOnly !== true &&
            entry.companyClient !== "needed" &&
            entry.companyNetwork === undefined))
    )
    .toSorted((one, other) => rank(one) - rank(other))
    .slice(0, RECOMMENDED)
    .map((entry) => ({
      key: integrationKey(entry.source, entry.id),
      entry: {
        source: entry.source,
        id: entry.id,
        description: entry.description,
      },
      source: {
        id: entry.id,
        name: entry.name,
        logo: entry.logo,
        account: null,
      },
    }));
};
