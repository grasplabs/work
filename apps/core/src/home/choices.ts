import type { ConnectionSummary } from "@grasp-os/shared/connections";
import { homePreferencesLimits } from "@grasp-os/shared/home-preferences";
import type {
  ChoosableConnection,
  HomeBriefEntry,
  HomePreferences,
  HomePreferencesView,
  HomePrepared,
  ReplyBriefEntry,
} from "@grasp-os/shared/home-preferences";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import type { ConnectionId } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";

import { offeredConnections } from "../connections/offered.ts";
import { personOf } from "../connections/person.ts";
import { ownedBy } from "../permissions/ungranted-reads.ts";
import { workspace } from "../platform/durable-objects.ts";
import { personalWorkspaceId } from "../platform/personal-workspace.ts";
import type { KeptPrepared } from "./brief-cache.ts";

// Which connections a person's Home may use: their own, still active and
// offered, that they left on in Home preferences. One rule for all of Home:
// what the brief reads, what preparing a card looks up, what a reply or a
// follow-up goes through (calls.ts `readHomeReach`) and what the feed
// shows. One switched off is never read, not even for a card already made.

/** A connection of a person's own, with what its catalog calls it. */
export interface BriefUsableConnection extends ChoosableConnection {
  source?: string;
  provider?: string;
}

/** Of `offered` (`offeredConnections`), those of `userId`'s own: all their Home could use, by ID. */
export const ownAmong = <C extends ConnectionSummary>(
  offered: readonly C[],
  userId: string
): Map<ConnectionId, C> =>
  new Map(
    offered.flatMap((connection) => {
      const { data: id } = connectionIdSchema.safeParse(connection.id);
      return id !== undefined && ownedBy(connection, userId)
        ? [[id, connection] as const]
        : [];
    })
  );

/** The connections `person` may have Home read now, by ID. */
export const usableBy = async (
  env: Env,
  person: Omit<Identity, "expiresAt">
): Promise<Map<ConnectionId, BriefUsableConnection>> => {
  const offered = await offeredConnections(env, await personOf(env, person));
  return new Map(
    [...ownAmong(offered, person.userId)].map(
      ([id, { name, accountName, source, provider }]) => [
        id,
        { id, name, account: accountName, source, provider },
      ]
    )
  );
};

/**
 * What Home reads for a person, of the connections they may use now
 * (`usable`): before their first save (version 0), all of them; after it,
 * what they kept, and an empty list is none.
 */
export const homeChoicesOf = (
  { preferences, version }: HomePreferencesView,
  usable: ReadonlyMap<ConnectionId, unknown>
): HomePreferences => ({
  ...preferences,
  enabledConnectionIds:
    version === 0
      ? [...usable.keys()].slice(0, homePreferencesLimits.maxConnections)
      : preferences.enabledConnectionIds.filter((id) => usable.has(id)),
});

/** The connections of a person's own, and which of them Home may use. */
export interface HomeConnections {
  /** Every one they could switch on. */
  usable: ReadonlyMap<string, BriefUsableConnection>;
  /** Those that are on. */
  enabled: ReadonlySet<ConnectionId>;
}

/** What a person's Home may use, with their choices and the version kept. */
export interface HomeChoices extends HomeConnections {
  choices: HomePreferences;
  version: number;
}

/**
 * What `person`'s Home may use now. Throws when their choices can't be
 * read: never taken for every connection.
 */
export const homeConnectionsOf = async (
  env: Env,
  person: Omit<Identity, "expiresAt">
): Promise<HomeChoices> => {
  const [kept, usable] = await Promise.all([
    workspace(env, personalWorkspaceId(person.userId)).homePreferences(
      person.userId
    ),
    usableBy(env, person),
  ]);
  const choices = homeChoicesOf(kept, usable);
  return {
    usable,
    enabled: new Set(choices.enabledConnectionIds),
    choices,
    version: kept.version,
  };
};

/** The product `entry` came from at a mail and calendar suite, null at any other connection. */
export const suiteProductOf = (
  { kind }: HomeBriefEntry,
  { source, provider }: { source?: string; provider?: string }
): { id: string; name: string } | null => {
  if (source === "native" && provider === "google") {
    return kind === "meeting"
      ? { id: "google-calendar", name: "Google Calendar" }
      : { id: "gmail", name: "Gmail" };
  }
  if (source === "native" && provider === "microsoft") {
    return kind === "meeting"
      ? { id: "microsoft", name: "Outlook Calendar" }
      : { id: "outlook", name: "Outlook" };
  }
  return null;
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
  { pins: _pins, looked: _looked, noted: _noted, ...prepared }: KeptPrepared,
  enabled: ReadonlySet<string>
): HomePrepared =>
  prepared.followUps.every(({ connectionId }) => enabled.has(connectionId))
    ? prepared
    : { ...prepared, followUps: [] };
