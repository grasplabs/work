import {
  readerProofMaxAgeMs,
  sourceReaderSchema,
} from "@grasp-os/shared/source-readers";
import type { SourceReader } from "@grasp-os/shared/source-readers";
import type { SyncItem, SyncReader } from "@grasp-os/shared/sync";
import { and, eq, gt, sql } from "drizzle-orm";

import { providerIds, signInConfig } from "../../auth/config.ts";
import { erasureBegan, memberMayAct } from "../../auth/membership-sql.ts";
import { nativeBrainSyncs } from "../../connections/native-tool-classes.gen.ts";
import { accounts, users } from "../../db/core/schema.ts";
import { principalMaxLength } from "../index.ts";
import type { SourceReaders } from "../index.ts";
import { inDomains, plainPrincipalOf } from "../source-readers.ts";
import { spend } from "./budget.ts";
import type { Budget } from "./budget.ts";
import type { BrainPage } from "./page.ts";
import type { Kind, Reads, Source } from "./rows.ts";

// Who may read a synced item, and so which store keeps it.

/**
 * Who reads a synced item, by the Brain's groups: its owner, in their own
 * store, or in the shared store, its `readers`, with them as compared
 * (`readersKey`: as core compares them, sorted, as JSON; hashed into its
 * change keys, never kept).
 */
export type Plan =
  | { store: "own"; readersKey: null }
  | { store: "shared"; readers: SourceReaders; readersKey: string };

/**
 * The person whose own store `source` adds to. Only a person's own
 * connection has one: a shared connection's places never go to anyone's
 * own store (`planOf`), so asking for its owner is a bug.
 */
export const ownerOf = (source: Pick<Source, "personId">): string => {
  if (source.personId === null) {
    throw new Error("A shared connection's source has no own store");
  }
  return source.personId;
};

/** `reader` in the shape core's readers take, under the source's provider and tenant. */
const namedReader = (
  provider: string,
  tenant: string,
  reader: SyncReader
): unknown => {
  switch (reader.kind) {
    case "account": {
      return { kind: "account", provider, tenant, account: reader.id };
    }
    case "group": {
      return { kind: "group", provider, tenant, group: reader.id };
    }
    case "tenant": {
      return { kind: "tenant", provider, tenant: reader.id };
    }
    case "link": {
      // Whoever has a link: nobody.
      return { kind: "link" };
    }
    default: {
      return undefined;
    }
  }
};

/**
 * An item's readers as core's readers (GRA-1761), for the source `source`
 * reads, by its connection's provider and tenant: an account as the
 * provider names it (Google's verified address, Microsoft's object ID),
 * which core turns into a token and counts for the person who proved it
 * is theirs; a group, which counts for nobody until core knows its
 * members; a tenant, which counts for everyone holding an account there;
 * a link, which counts for nobody; and anything else the Brain can't
 * name left out. Never a reader the source didn't list: leaving one out
 * only narrows.
 */
export const readersOf = (
  source: Pick<Source, "provider" | "tenant">,
  readers: readonly SyncReader[]
): SourceReader[] => {
  const { provider, tenant } = source;
  if (tenant === null) {
    return [];
  }
  return readers.flatMap((reader) => {
    const parsed = sourceReaderSchema.safeParse(
      namedReader(provider, tenant, reader)
    );
    if (!parsed.success) {
      return [];
    }
    // An account is named by its token; any other by a name that must fit.
    const name = plainPrincipalOf(parsed.data);
    return name !== undefined && name.length > principalMaxLength
      ? []
      : [parsed.data];
  });
};

/** A reader's parts as core compares them: Unicode NFC, lowercase. */
export const comparable = (part: string): string =>
  part.normalize("NFC").toLowerCase();

/**
 * `reader` as one entry of a readers' key, compared as core compares
 * them; none for a link, which reaches nobody.
 */
export const readerKeyOf = (reader: SourceReader): string | undefined => {
  switch (reader.kind) {
    case "account": {
      return `account:${comparable(reader.account)}`;
    }
    case "group": {
      return `group:${comparable(reader.group)}`;
    }
    case "tenant": {
      return `tenant:${comparable(reader.tenant)}`;
    }
    case "link": {
      return undefined;
    }
    default: {
      return undefined;
    }
  }
};

/**
 * How a sync's items are placed on a person's own connection: all of them
 * in its owner's own store (`owner`: a declared sync of mail or of a
 * calendar, whatever an item names), or each file by who may open it at
 * the source (`readers`: the person's own drive). A constant of the sync,
 * never read from a page.
 */
export type Routes = "owner" | "readers";

/**
 * Where `item` goes and who reads it. Of a place picked on a shared
 * connection, the shared store, for the place's group. Of a person's own
 * connection, its owner's own store for a sync of `owner` routes, and for
 * mail, events and attachments, a file whose readers couldn't be read
 * whole, and a file whose readers name nobody but the connection's own
 * account as connect confirmed it (`source.account`: none known, none
 * other can be told from it, so the owner's alone); else the shared
 * store, read by its readers.
 */
export const planOf = (
  source: Source,
  routes: Routes,
  item: Extract<SyncItem, { gone: false }>
): Plan => {
  // A place picked on a shared connection: its group, never an owner's,
  // whatever the item's own readers say.
  if (source.personId === null) {
    return {
      store: "shared",
      readers: {
        kind: "place",
        connectionId: source.connectionId,
        feed: source.feed,
        place: source.place,
      },
      readersKey: JSON.stringify(["place", source.place]),
    };
  }
  const own: Plan = { store: "own", readersKey: null };
  // A sync of the owner's alone (mail, calendars): decided by the
  // connection (`addBrainSource`), never by an address its items name,
  // which a renamed account no longer matches.
  if (routes === "owner") {
    return own;
  }
  // Mail is its mailbox's own person's alone, an attachment its message's.
  if (item.kind !== "file" || item.partOf !== null || item.readers === null) {
    return own;
  }
  // The owner's own account unknown (connect confirmed no address for it):
  // no reader can be told from the owner, so nobody but the owner reads.
  if (source.account === null) {
    return own;
  }
  const readers = readersOf(source, item.readers);
  const owner = `account:${comparable(source.account)}`;
  const keys = [
    ...new Set(readers.flatMap((reader) => readerKeyOf(reader) ?? [])),
  ].toSorted();
  if (keys.every((key) => key === owner)) {
    return own;
  }
  // Only ever hashed into a change key: no row keeps a reader.
  return {
    store: "shared",
    readers: { kind: "readers", readers },
    readersKey: JSON.stringify(keys),
  };
};

export interface VerifiedOwner {
  personId: string;
  account: string;
  domains: readonly string[];
}

// A last editor may only have uploaded someone else's document. Outlook
// allows moved mail and delegated organizers. Only personal Google mail
// and events carry evidence of the owner's own words.
export const verifiedOwnerOf = async (
  env: Env,
  db: Reads,
  budget: Budget,
  page: BrainPage,
  { provider, tenant, account, personId }: Source,
  kind: Kind
): Promise<VerifiedOwner | undefined> => {
  if (
    kind === "file" ||
    provider !== providerIds.google ||
    page.records.length === 0 ||
    personId === null ||
    page.owner !== personId ||
    account === null ||
    tenant === null ||
    nativeBrainSyncs[provider]?.includes(page.type) !== true
  ) {
    return undefined;
  }
  const config = signInConfig(env);
  if (
    config?.google === undefined ||
    comparable(tenant) !== comparable(config.google.hostedDomain) ||
    !inDomains(account, config.domains)
  ) {
    return undefined;
  }

  // Check all matching members, since a reassigned address can still
  // have a recent proof for its previous owner.
  spend(budget, 1);
  const matches = await db
    .select({ person: accounts.userId })
    .from(accounts)
    .innerJoin(users, eq(users.id, accounts.userId))
    .where(
      and(
        eq(accounts.providerId, provider),
        sql`lower(${accounts.verifiedTenant}) = ${comparable(tenant)}`,
        sql`lower(${accounts.verifiedEmail}) = ${comparable(account)}`,
        gt(
          accounts.verifiedEmailAt,
          new Date(Date.now() - readerProofMaxAgeMs)
        ),
        memberMayAct(users.id),
        sql`NOT ${erasureBegan(users.id)}`
      )
    )
    .groupBy(accounts.userId)
    .limit(2);
  return matches.length === 1 && matches[0]?.person === personId
    ? { personId, account: comparable(account), domains: config.domains }
    : undefined;
};
