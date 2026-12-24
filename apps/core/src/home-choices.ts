import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { homePreferencesLimits } from "@grasp-os/shared/home-preferences";
import type {
  ChoosableConnection,
  HomePreferences,
  HomePreferencesView,
  HomePrepared,
  ReplyBriefEntry,
} from "@grasp-os/shared/home-preferences";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import type { ConnectionId } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";

import { offeredConnections, personOf } from "./connections.ts";
import { workspace } from "./durable-objects.ts";
import type { KeptPrepared } from "./home-brief-cache.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { ownedBy } from "./ungranted-reads.ts";

// Which connections a person's Home may use: their own, still active and
// offered, that they left on in Home preferences. One rule for all of Home:
// what the brief reads, what preparing a card looks up, what a reply or a
// follow-up goes through (home-calls.ts `homeReachOf`) and what the feed
// shows. One switched off is never read, not even for a card already made.

/** A connection of a person's own, with what its catalog calls it. */
export interface BriefUsableConnection extends ChoosableConnection {
  source?: string;
  provider?: string;
}

/** The connections `person` may have Home read now, by ID. */
export const usableConnectionsFor = async (
  env: Env,
  connectionPerson: ConnectionPerson,
  userId: string
): Promise<Map<string, BriefUsableConnection>> => {
  const offered = await offeredConnections(env, connectionPerson);
  return new Map(
    offered.flatMap((connection) => {
      const id = connectionIdSchema.safeParse(connection.id);
      return id.success && ownedBy(connection, userId)
        ? [
            [
              id.data,
              {
                id: id.data,
                name: connection.name,
                account: connection.accountName,
                source: connection.source,
                provider: connection.provider,
              },
            ] as const,
          ]
        : [];
    })
  );
};

/** The connections `person` may have Home read now, by ID. */
export const usableBy = async (
  env: Env,
  person: Identity
): Promise<Map<string, BriefUsableConnection>> =>
  await usableConnectionsFor(env, await personOf(env, person), person.userId);

/**
 * What Home reads for a person: before their first save (version 0),
 * every connection of their own they may use now; after it, what they kept,
 * and an empty list is none.
 */
export const homeChoicesOf = (
  kept: HomePreferencesView,
  usable: ReadonlyMap<string, ChoosableConnection>
): HomePreferences =>
  kept.version === 0
    ? {
        ...kept.preferences,
        enabledConnectionIds: [...usable.values()]
          .map(({ id }) => id)
          .slice(0, homePreferencesLimits.maxConnections),
      }
    : kept.preferences;

/** The connections of a person's own, and which of them Home may use. */
export interface HomeConnections {
  /** Every one they could switch on. */
  usable: ReadonlyMap<string, BriefUsableConnection>;
  /** Those that are on. */
  enabled: ReadonlySet<ConnectionId>;
}

/**
 * Which connections `person`'s Home may use now. Throws when their choices
 * can't be read: never taken for every connection.
 */
export const homeConnectionsOf = async (
  env: Env,
  person: Identity
): Promise<HomeConnections> => {
  const [kept, usable] = await Promise.all([
    workspace(env, personalWorkspaceId(person.userId)).homePreferences(
      person.userId
    ),
    usableBy(env, person),
  ]);
  return {
    usable,
    enabled: new Set(
      homeChoicesOf(kept, usable).enabledConnectionIds.filter((id) =>
        usable.has(id)
      )
    ),
  };
};

/**
 * `entry` as the page has it while only `enabled` are on: without the other
 * mails it answers that came to a mailbox that is off, and without the
 * mails only its draft reads.
 */
export const shownEntry = (
  entry: ReplyBriefEntry,
  enabled: ReadonlySet<string>
): ReplyBriefEntry => ({
  ...entry,
  earlier: [],
  written: [],
  related: entry.related.filter(({ cite }) => enabled.has(cite.connectionId)),
});

/**
 * What is kept as prepared, as a card may show it while only `enabled` are
 * on: without what it rests on, and without its follow-ups once one goes
 * through another connection. All of them, as a press names one by its
 * place.
 */
export const shownPrepared = (
  { pins: _pins, ...prepared }: KeptPrepared,
  enabled: ReadonlySet<string>
): HomePrepared =>
  prepared.followUps.every(({ connectionId }) => enabled.has(connectionId))
    ? prepared
    : { ...prepared, followUps: [] };
