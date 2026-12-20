import { principalMaxLength, readerGroupsMax } from "@grasp-os/brain/contract";
import type { Access, PersonReader, Reader } from "@grasp-os/brain/contract";
import { brainConnectionIdSchema } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { sourceReaderSchema } from "@grasp-os/shared/source-readers";
import { syncFeedSchema, syncPlaceSchema } from "@grasp-os/shared/sync";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { memberFrom, memberOf, memberReads } from "../auth/identity.ts";
import type { Member } from "../auth/identity.ts";
import {
  activeAudiences,
  audiencesRead,
  sharedPlacesRead,
} from "../connection-audiences.ts";
import type { AudienceRow } from "../connection-audiences.ts";
import {
  directoryGroupsRead,
  heldPrincipalsOf,
  personalAccountsRead,
  plainPrincipalOf,
  readerPrincipalsOf,
  signInAccountsRead,
} from "../source-readers.ts";
import { checked, idSchema, teamPrefix } from "./validation.ts";

/**
 * Every current member is in this group (`readerOf`), and in no other
 * way: what everyone in the organization may read.
 */
export const companyGroup = "company";

/**
 * Every current member reading as themselves is in this group
 * (`personReaderOf`), never code, an App or a workflow acting for them
 * (`readerOf` at `teams` or `company`): what every member may read and
 * nothing may copy elsewhere, as a team's claim from the onboarding's
 * interviews (GRA-1946). Being a reader set of its own, it is left out
 * by every statement that reads for code, before anything is ranked,
 * counted or packed, so code's recall answers as if it weren't there.
 */
const membersGroup = "members";

/**
 * A shared connection's group's name starts with this; the rest is the
 * connection's ID (`connectionGroup`), as `brainConnectionIdSchema` takes
 * one, so the group's name fits a principal.
 */
export const connectionPrefix = "connection:";

/** A shared connection's ID, as its group names it (`connectionGroup`). */
export const connectionIdSchema = brainConnectionIdSchema;

/**
 * What reading as a member needs: core's records, and, for the accounts
 * they proved are theirs, the sign-in config, connect and the secret their
 * tokens are keyed by.
 */
export type ReaderEnv = Pick<
  Env,
  "DB" | "SIGN_IN" | "CONNECT" | "BETTER_AUTH_SECRET"
>;

export const sourceReadersSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("owner"), personId: idSchema }),
  z.strictObject({ kind: z.literal("team"), teamId: idSchema }),
  z.strictObject({
    kind: z.literal("teams"),
    teamIds: z
      .array(idSchema)
      .min(1)
      .refine((ids) => new Set(ids).size === ids.length, {
        message: "Names a team twice",
      }),
  }),
  z.strictObject({ kind: z.literal("everyone") }),
  z.strictObject({ kind: z.literal("members") }),
  z.strictObject({ kind: z.literal("none") }),
  // Whoever the shared connection's audience holds now (GRA-1831):
  // only for what agents read through it (`connected`).
  z.strictObject({
    kind: z.literal("connection"),
    connectionId: connectionIdSchema,
  }),
  // Whoever the shared connection's audience holds now, while the
  // place an admin picked on it is still picked (GRA-1719): only for what
  // Brain sync copies from that place (`sync`).
  z.strictObject({
    kind: z.literal("place"),
    connectionId: connectionIdSchema,
    feed: syncFeedSchema,
    place: syncPlaceSchema,
  }),
  // Those the system an item lives in lists as its readers (GRA-1761),
  // each named as a group no other reader's name can be, an account by
  // its token (source-readers.ts), short enough for one.
  z.strictObject({
    kind: z.literal("readers"),
    readers: z.array(
      sourceReaderSchema.refine(
        (reader) =>
          (plainPrincipalOf(reader)?.length ?? 0) <= principalMaxLength,
        { message: "Too long a reader's ID" }
      )
    ),
  }),
]);

/** Who may read a source, as core names them. */
export type SourceReaders = z.infer<typeof sourceReadersSchema>;

/**
 * A team, as the Brain's group: named by kind, so no other kind of group
 * core names later can take its name. Its ID is checked first, whether a
 * caller passed it or core's own records hold it.
 */
export const teamGroup = (teamId: string): string =>
  `${teamPrefix}${checked(idSchema, teamId)}`;

/**
 * A shared connection, as the Brain's group (GRA-1831): what agents read
 * through it is kept for this group, and core puts a member in it while
 * the connection's audience is theirs (`withConnections`).
 */
const connectionGroup = (connectionId: string): string =>
  `${connectionPrefix}${checked(connectionIdSchema, connectionId)}`;

/**
 * A place picked on a shared connection, as the Brain's group (GRA-1719):
 * what Brain sync copies from it is kept for this group, and core puts a
 * reader in it beside the connection's own group while the place is
 * still picked (`withConnections`). Its connection's group, a "/", then a
 * hash of the sync and the place: a connection's ID holds neither "/" nor
 * ":", so no other group can be named this, and it fits a principal.
 */
const placeGroupOf = async (
  connectionId: string,
  feed: string,
  place: string
): Promise<string> =>
  `${connectionGroup(connectionId)}/${await sha256Hex(JSON.stringify([feed, place]))}`;

/**
 * The Brain's access for `readers`: for a list copied from where a source
 * lives (`readers`), its groups as `principals` names them
 * (source-readers.ts `readerPrincipalsOf`, `accessFor`).
 */
export const accessOf = (
  readers: SourceReaders,
  principals: readonly string[] = []
): Access => {
  switch (readers.kind) {
    case "owner": {
      return { kind: "owner", person: readers.personId };
    }
    case "team": {
      return { kind: "audience", group: teamGroup(readers.teamId) };
    }
    case "teams": {
      return { kind: "readers", groups: readers.teamIds.map(teamGroup) };
    }
    case "everyone": {
      return { kind: "audience", group: companyGroup };
    }
    case "members": {
      return { kind: "audience", group: membersGroup };
    }
    case "none": {
      return { kind: "none" };
    }
    case "connection": {
      return { kind: "audience", group: connectionGroup(readers.connectionId) };
    }
    case "place": {
      throw new Error("A place's group is named by `accessFor`");
    }
    case "readers": {
      // A link, or nothing at all, is nobody.
      return principals.length === 0
        ? { kind: "none" }
        : { kind: "readers", groups: [...principals] };
    }
    default: {
      throw new Error("Unknown readers");
    }
  }
};

/**
 * The Brain's access for `readers`, a copied list's accounts by their
 * tokens, minted where a list names one first (source-readers.ts).
 */
export const accessFor = async (
  env: Pick<Env, "DB" | "BETTER_AUTH_SECRET">,
  readers: SourceReaders
): Promise<Access> => {
  if (readers.kind === "readers") {
    return accessOf(readers, await readerPrincipalsOf(env, readers.readers));
  }
  if (readers.kind === "place") {
    return {
      kind: "audience",
      group: await placeGroupOf(
        readers.connectionId,
        readers.feed,
        readers.place
      ),
    };
  }
  return accessOf(readers);
};

/**
 * Whom a reader reads as: the person, the teams core counts them in and
 * the company (`person`); those teams and the company, as no person
 * (`teams`); or the company alone, as no person and no team (`company`),
 * which reads only what every member may. Every reach of a current member
 * holds the company: what everyone may read, each of them may. A guest is
 * never a member, so never a reader here.
 */
export type Reach = "person" | "teams" | "company";

/** A shared connection's audience, with the groups of the places picked on it now. */
type HeldAudience = AudienceRow & { places: readonly string[] };

/**
 * Each of `audiences` with the groups of the places picked on its
 * connection now (`placeGroupOf`), as `places` lists them; a row that
 * can't be read names no place.
 */
const withPlaces = async (
  audiences: readonly AudienceRow[],
  places: readonly { connectionId: string; feed: string; place: string }[]
): Promise<HeldAudience[]> => {
  const groups = new Map<string, string[]>();
  for (const { connectionId, feed, place } of places) {
    if (connectionIdSchema.safeParse(connectionId).success) {
      // oxlint-disable-next-line no-await-in-loop -- a hash, no call
      const group = await placeGroupOf(connectionId, feed, place);
      const ofConnection = groups.get(connectionId);
      if (ofConnection === undefined) {
        groups.set(connectionId, [group]);
      } else {
        ofConnection.push(group);
      }
    }
  }
  return audiences.map((audience) => ({
    ...audience,
    places: groups.get(audience.connectionId) ?? [],
  }));
};

/**
 * The member `personId`'s own groups: their teams as core counts them
 * now, the company, and the members reading as themselves
 * (`membersGroup`), with the shared connections' audiences as core
 * keeps them now. Refused once they have no current membership.
 *
 * With `asThemselves`, also the groups of the accounts they proved are
 * theirs (`accountGroups`, source-readers.ts): those they sign in with,
 * read in the same batch, and the suite accounts they connected as their
 * own, as connect has them now. Only for a person reading as themselves:
 * an account is the person, and code acting for them reads no more of
 * what an item's own list gives them than their own store.
 */
export const memberGroupsOf = async (
  env: ReaderEnv,
  personId: string,
  reader: Reach | "sdk"
): Promise<{
  person: string;
  groups: string[];
  audiences: readonly HeldAudience[];
  accountGroups: string[];
  sourceGroups: string[];
}> => {
  const id = checked(idSchema, personId);
  // One snapshot of the reader's current membership and audiences. SDK
  // packs cannot cite sync items, so their reader never asks for the
  // places or accounts that would let those items compete for its budget.
  const db = drizzle(env.DB);
  const shared = [...memberReads(env, db, id), audiencesRead(db)] as const;
  const readGroups = async () => {
    if (reader === "sdk") {
      return await db.batch([...shared]);
    }
    const withPlacesRead = [...shared, sharedPlacesRead(db)] as const;
    if (reader !== "person") {
      return await db.batch([...withPlacesRead]);
    }
    return await db.batch([
      ...withPlacesRead,
      signInAccountsRead(db, id),
      directoryGroupsRead(db, id),
      personalAccountsRead(db, id),
    ]);
  };
  const [
    membership,
    memberTeams,
    audiences,
    places = [],
    signIns = [],
    directory = [],
    personal = [],
  ] = await readGroups();
  const member = memberFrom(id, membership, memberTeams);
  if (member === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  // Token renewal and group sync can revoke proofs inside Connect
  // independently of Core. Never grant from an old proof in the mirror.
  const ids = new Set(personal.map(({ connectionId }) => connectionId));
  const proofs = ids.size === 0 ? [] : await env.CONNECT.personalAccounts(id);
  const connected = proofs.filter((account) => ids.has(account.connectionId));
  const held =
    reader === "person"
      ? await heldPrincipalsOf(env, member.userId, {
          signIns,
          connected,
          directory,
        })
      : { accounts: [], groups: [] };
  return {
    person: member.userId,
    groups: [
      ...member.teams.map(({ id: teamId }) => teamGroup(teamId)),
      companyGroup,
      membersGroup,
    ],
    audiences: await withPlaces(await activeAudiences(env, audiences), places),
    accountGroups: held.accounts,
    sourceGroups: held.groups,
  };
};

/**
 * `groups`, with the group of each shared connection whose audience
 * is one of them (GRA-1831): `company` for everyone, a team's for that
 * team. So what agents read through it reaches exactly as far as a
 * document shared with that audience would at the same reach: code's
 * included, and a shared thread's (the company alone) only for everyone.
 * Beside them, apart (`places`), the group of each place picked on such
 * a connection now (GRA-1719): never without the connection's own. An
 * audience whose team is gone is in no one's groups: nobody's. A row that
 * can't be read is nobody's too.
 */
const withConnections = (
  groups: readonly string[],
  audiences: readonly HeldAudience[]
): { groups: string[]; places: string[] } => {
  const held = new Set(groups);
  const audienced = audiences.filter(({ connectionId, teamId }) => {
    const connection = connectionIdSchema.safeParse(connectionId);
    const team = teamId === null ? undefined : idSchema.safeParse(teamId);
    if (!connection.success || team?.success === false) {
      return false;
    }
    return held.has(
      team === undefined ? companyGroup : `${teamPrefix}${team.data}`
    );
  });
  return {
    groups: [
      ...groups,
      ...audienced.map(
        ({ connectionId }) => `${connectionPrefix}${connectionId}`
      ),
    ],
    places: audienced.flatMap(({ places }) => places),
  };
};

/**
 * A person's groups as their reader holds them: their own (`own`: teams,
 * the company, connections, the accounts they proved and their tenants),
 * each once, then the groups of theirs at a provider that sources name
 * (`sourceGroups`, sorted: source-readers.ts `heldPrincipalsOf`), as many
 * as there is room for beside them (`readerGroupsMax`). Past it, only the
 * last of those provider groups are left out: what is shared with them
 * alone isn't read, and everything else is, so a person in more groups
 * that sources name than a reader holds keeps the rest of their search. A
 * person whose own groups pass the bound is refused, as before.
 */
const asHeld = (
  own: readonly string[],
  sourceGroups: readonly string[]
): string[] => {
  const held = [...new Set(own)];
  return [
    ...held,
    ...sourceGroups.slice(0, Math.max(0, readerGroupsMax - held.length)),
  ];
};

/**
 * The reader's groups from `groups` (their own, before the connections')
 * and `audiences` (withConnections), with `accountGroups` and the provider
 * groups sources name (`sourceGroups`), as a reader holds them (`asHeld`):
 * their own first, then the provider groups, then the places picked on
 * shared connections, last. So past the bound, only the last places go
 * unread, for those whose audiences hold more of them than fit: a bulk
 * grant an admin made, which an admin can narrow. Never what a source
 * shares with a group of the person's own, which nothing else gives them.
 */
const readerGroupsOf = (
  groups: readonly string[],
  audiences: readonly HeldAudience[],
  accountGroups: readonly string[] = [],
  sourceGroups: readonly string[] = []
): string[] => {
  const shared = withConnections(groups, audiences);
  return asHeld(
    [...shared.groups, ...accountGroups],
    [...sourceGroups, ...shared.places]
  );
};

/** For reads that need no connection audiences, reuse this turn's verified member. */
export const readerMemberOf = async (
  env: Pick<Env, "DB">,
  personId: string,
  read?: Member
): Promise<Member> => {
  const userId = checked(idSchema, personId);
  const member = read?.userId === userId ? read : await memberOf(env, userId);
  if (member === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  return member;
};

/** The personal reader of an already checked membership. */
export const personReaderFor = ({
  person,
  groups,
  audiences,
  accountGroups,
  sourceGroups,
}: Awaited<ReturnType<typeof memberGroupsOf>>): PersonReader => ({
  person,
  groups: readerGroupsOf(groups, audiences, accountGroups, sourceGroups),
});

/**
 * The member `personId` as the Brain's reader: the person, their teams as
 * core counts them now, the company, the members reading as themselves
 * (`membersGroup`), and the shared connections whose audience holds
 * them (`withConnections`). Refused once they have no current membership.
 */
export const personReaderOf = async (
  env: ReaderEnv,
  personId: string
): Promise<PersonReader> =>
  personReaderFor(await memberGroupsOf(env, personId, "person"));

/**
 * The member `personId` as the Brain's reader, as far as `reach` goes
 * (`Reach`), and with `company`, of `teams` those they are in now.
 * Refused once they have no current membership, whatever the reach.
 */
export const readerFor = (
  member: Awaited<ReturnType<typeof memberGroupsOf>>,
  reach: Reach,
  teams: readonly string[] = []
): Reader => {
  const { groups, audiences } = member;
  switch (reach) {
    case "person": {
      return personReaderFor(member);
    }
    case "teams": {
      // Never what members read as themselves alone (`membersGroup`).
      return {
        person: null,
        groups: readerGroupsOf(
          groups.filter((group) => group !== membersGroup),
          audiences
        ),
      };
    }
    case "company": {
      // Of `teams`, those the person is in now: a group of theirs.
      const named = new Set(teams.map((id) => teamGroup(id)));
      return {
        person: null,
        groups: readerGroupsOf(
          [...groups.filter((group) => named.has(group)), companyGroup],
          audiences
        ),
      };
    }
    default: {
      throw new Error("Unknown reach");
    }
  }
};

export const readerOf = async (
  env: ReaderEnv,
  personId: string,
  reach: Reach,
  teams: readonly string[] = [],
  sources: "all" | "sdk" = "all"
): Promise<Reader> =>
  readerFor(
    await memberGroupsOf(env, personId, sources === "sdk" ? "sdk" : reach),
    reach,
    teams
  );

/**
 * A skill reader's reach is the same as recall's, with one narrower
 * choice for public hints and chats with guests: only Grasp's defaults.
 */
export type SkillsReach = Reach | "grasp";
