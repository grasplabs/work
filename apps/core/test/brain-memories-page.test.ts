import {
  brainOf,
  memoriesPerAddMax,
  personalBrainOf,
  recallLimit,
  valueMaxLength,
} from "@grasp-os/brain/contract";
import type { NewEntity, NewMemory, Reader } from "@grasp-os/brain/contract";
import type {
  BrainEntityListed,
  BrainMemoryPageNext,
  BrainMemoryShown,
  BrainShelfEntity,
  BrainStoreCursor,
} from "@grasp-os/shared/brain-memories";
import { brainMemoryErrors } from "@grasp-os/shared/brain-memories";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { organizationId } from "../src/auth/membership-sql.ts";
import {
  addSource,
  correctAs,
  recallOwnedAs,
  recalledTokens,
  rememberAs,
} from "../src/brain/index.ts";
import { correctFor } from "../src/brain/memory-actions.ts";
import { teamMembers, teams } from "../src/db/core/schema.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { eventsOf } from "./model-rules.ts";
import {
  openRpc,
  outcome as outcomeOf,
  signedIn,
  signedInApi,
  staffPerson,
} from "./sign-in.ts";

type Api = Awaited<ReturnType<typeof signedInApi>>["api"];

// The Brain's Memories page, through core's RPC (`session.brainMemories`)
// into the Brain's stores (GRA-1746): a person sees only the entities and
// memories they may read, each memory with its source, as a team-mate, an
// outsider and an admin, and an entity or memory they may not read
// answers as one there isn't, in lists, pages and whether more follow; a
// contested fact shows its sides to someone who can read them, who can
// confirm one; marking a memory wrong saves their own word, theirs alone,
// confirmed, and audited. The permission harness
// (brain-surfaces.ts) probes every method with markers.

const idp = mockIdp();

const shared = () => brainOf(inJurisdiction(env, env.BRAIN_STORE));

/** `personId` as their own store reads them. */
const readerOf = (personId: string): Reader => ({
  person: personId,
  groups: [],
});

/** What a store's call that fails says. */
const failedCall = "The store failed the call";

/** `holder`'s `member`, a method bound to it. */
const boundOf = (holder: object, member: string | symbol): unknown => {
  const value: unknown = Reflect.get(holder, member);
  // Called through `Reflect.apply`: an RPC stub's methods take no `bind`.
  return typeof value === "function"
    ? (...args: unknown[]): unknown => Reflect.apply(value, holder, args)
    : value;
};

/**
 * Core's environment, with the Brain's stores failing the next call of
 * `failed` once, after which they answer as ever: a store that fails
 * part-way through a correction.
 */
const withFailingOnce = (failed: "confirmMemory" | "retireMemory"): Env => {
  let failing = true;
  const stores = inJurisdiction(env, env.BRAIN_STORE);
  const namespace = new Proxy(stores, {
    get: (target, field: string | symbol): unknown => {
      if (field !== "getByName") {
        return boundOf(target, field);
      }
      return (name: string) => {
        const stub = target.getByName(name);
        return new Proxy(stub, {
          get: (held, member: string | symbol): unknown => {
            if (member === failed && failing) {
              failing = false;
              return async () => {
                await Promise.resolve();
                throw new Error(failedCall);
              };
            }
            return boundOf(held, member);
          },
        });
      };
    },
  });
  return {
    ...env,
    DURABLE_OBJECT_JURISDICTION: "none",
    BRAIN_STORE: namespace,
  };
};

/** A new team with `members`; its id. */
const teamOf = async (...members: string[]): Promise<string> => {
  const teamId = crypto.randomUUID();
  const db = drizzle(env.DB);
  await db.insert(teams).values({
    id: teamId,
    name: `Team ${teamId}`,
    organizationId,
    createdAt: new Date(),
  });
  for (const userId of members) {
    // oxlint-disable-next-line no-await-in-loop -- one member at a time
    await db.insert(teamMembers).values({
      id: crypto.randomUUID(),
      teamId,
      userId,
      createdAt: new Date(),
    });
  }
  return teamId;
};

/** A new upload readable by team `teamId`; its key and version as the store cites them. */
const sourceOf = async (teamId: string, text: string) => {
  const id = crypto.randomUUID();
  const { version } = await addSource(env, {
    source: { producer: "upload", id },
    change: crypto.randomUUID(),
    text,
    readers: { kind: "team", teamId },
  });
  return { id, cited: { source: `upload:${id}`, version } };
};

/** A customer's status, drawn from `cited` with `quote`, about entity key `about`. */
const statusFrom = (
  cited: { source: string; version: number },
  value: string
): NewMemory => ({
  about: "c",
  attribute: "status",
  value,
  type: "fact",
  statement: `The customer is ${value}`,
  speaker: { kind: "system" },
  basis: { kind: "source", ...cited, quote: value },
});

/** Adds `memories` about the customer `customer` (an entity), readable by team `teamId`; the ids. */
const remember = async (
  teamId: string,
  customer: Omit<NewEntity, "key">,
  memories: NewMemory[],
  reader?: Reader
) =>
  await shared().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: `team:${teamId}` },
    entities: [{ key: "c", ...customer }],
    memories,
    ...(reader === undefined ? {} : { reader }),
  });

/** Every entity on `api`'s person's shelf, every page followed, matching `search` when given; and how many pages. */
const allEntities = async (api: Api, search: string | null = null) => {
  const entities: BrainShelfEntity[] = [];
  let next: BrainMemoryPageNext | null = null;
  let pages = 0;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    const page = await api.brainMemories.shelf(search, next);
    entities.push(...page.entities);
    ({ next } = page);
    pages += 1;
  } while (next !== null);
  return { entities, pages };
};

/** The whole shelf `api`'s person sees, searched for `search` when given. */
const shelfOf = async (
  api: Api,
  search: string | null = null
): Promise<BrainShelfEntity[]> => {
  const { entities } = await allEntities(api, search);
  return entities;
};

/** The entities found on the shelf of `api`'s person for `search`. */
const searched = async (api: Api, search: string) => {
  const found = await shelfOf(api, search);
  return found.map(({ entity }) => entity);
};

/** Every memory about `entity` `api`'s person may read, every page followed; and how many pages. */
const allMemories = async (
  api: Api,
  entity: { store: "own" | "shared"; id: string }
) => {
  const memories: BrainMemoryShown[] = [];
  let next: BrainStoreCursor | null = null;
  let pages = 0;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    const page = await api.brainMemories.memories(entity, next);
    memories.push(...page.memories);
    ({ next } = page);
    pages += 1;
  } while (next !== null);
  return { memories, pages };
};

/** `count` customers, each named `prefix` and its number. */
const customers = (count: number, prefix: string): NewEntity[] =>
  Array.from({ length: count }, (_, index) => ({
    key: `c${index}`,
    kind: "customer",
    names: [`${prefix} ${index}`],
  }));

/** The names of `listed`. */
const names = (listed: readonly BrainEntityListed[]) =>
  listed.map(({ name }) => name);

/** Code unit order, as SQLite compares text. */
const byCodeUnits = (one: string | null, two: string | null): number => {
  if (one === two) {
    return 0;
  }
  return (one ?? "") < (two ?? "") ? -1 : 1;
};

/** Cards as a test compares them: their preview in a fixed order. */
const cardsOf = (listed: readonly BrainShelfEntity[]) =>
  listed.map(({ entity, name, you, count, preview, contested }) => ({
    entity,
    name,
    you,
    count,
    preview: preview.toSorted(byCodeUnits),
    contested,
  }));

/**
 * What the audit log holds of `userId`'s `action`s: each memory, outcome
 * and result, in no order (an outcome reaches the log through core's
 * outbox, after the attempt).
 */
const auditedOf = async (userId: string, action: string) => {
  const events = await eventsOf({ type: "person", userId });
  return events
    .filter((event) => event.action === action)
    .map(({ detail }) => ({
      memory: detail?.memory,
      outcome: detail?.outcome,
      result: detail?.result,
      saved: detail?.saved,
    }))
    .toSorted((one, two) =>
      byCodeUnits(JSON.stringify(one), JSON.stringify(two))
    );
};

/** `steps` in the order `auditedOf` gives them. */
const unordered = <T>(steps: readonly T[]): T[] =>
  steps.toSorted((one, two) =>
    byCodeUnits(JSON.stringify(one), JSON.stringify(two))
  );

/** An entity of the shelf as any listing names it, without its card. */
const namedOnly = ({
  you: _you,
  count: _count,
  more: _more,
  preview: _preview,
  contested: _contested,
  ...listed
}: BrainShelfEntity): BrainEntityListed => listed;

/** Entity `ref` as `api`'s person's shelf names it (`allEntities`), or null. */
const listedAs = async (
  api: Api,
  ref: { store: "own" | "shared"; id: string }
): Promise<BrainEntityListed | null> => {
  const { entities } = await allEntities(api);
  const found = entities.find(
    ({ entity }) => entity.store === ref.store && entity.id === ref.id
  );
  return found === undefined ? null : namedOnly(found);
};

/** Every memory about `entity` `api`'s person may read (`allMemories`). */
const memoriesAbout = async (
  api: Api,
  entity: { store: "own" | "shared"; id: string }
) => {
  const { memories } = await allMemories(api, entity);
  return memories;
};

/** An audit step of a memory, as `auditedOf` gives it. */
const step = (memory: string, outcome: string, result?: string) => ({
  memory,
  outcome,
  result,
  saved: undefined,
});

/** Of memories, what the page shows of where each came from and what it says. */
const shown = (memories: readonly BrainMemoryShown[]) =>
  memories.map(({ store, value, source, yours, endedAt, contested }) => ({
    store,
    value,
    source,
    yours,
    ended: endedAt !== null,
    contested,
  }));

describe("the Brain's memories, as a person reads them", () => {
  it("shows each person only what they may read, each memory with its source, and a hidden entity as one there isn't", async () => {
    const [anna, ben, admin] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
      signedInApi(idp, "admin"),
    ]);
    const sales = await teamOf(anna.userId);
    const { id, cited } = await sourceOf(sales, "Acme is renewing");
    const added = await remember(sales, { kind: "customer", names: ["Acme"] }, [
      statusFrom(cited, "Renewing"),
    ]);
    const entity = { store: "shared" as const, id: added.entities.c ?? "" };
    const nobody = { store: "shared" as const, id: crypto.randomUUID() };

    const { entities: listed } = await allEntities(anna.api);
    const { memories } = await allMemories(anna.api, entity);
    expect({
      listed,
      read: await listedAs(anna.api, entity),
      memories: shown(memories),
    }).toStrictEqual({
      listed: [
        {
          entity,
          kind: "customer",
          name: "Acme",
          unreadable: false,
          borrowed: false,
          you: false,
          count: 1,
          more: false,
          preview: ["The customer is Renewing"],
          contested: false,
        },
      ],
      read: {
        entity,
        kind: "customer",
        name: "Acme",
        unreadable: false,
        borrowed: false,
      },
      memories: [
        {
          store: "shared",
          value: "Renewing",
          source: {
            source: { producer: "upload", id },
            version: cited.version,
          },
          yours: false,
          ended: false,
          contested: false,
        },
      ],
    });
    // A member outside the team and an admin get what an entity no one
    // added gets.
    const answersOf = async (api: Api) =>
      await Promise.all([
        allEntities(api),
        listedAs(api, entity),
        api.brainMemories.memories(entity),
        listedAs(api, nobody),
        api.brainMemories.memories(nobody),
      ]);
    const nothing = [
      { entities: [], pages: 1 },
      null,
      { entity: null, memories: [], next: null },
      null,
      { entity: null, memories: [], next: null },
    ];
    expect([
      await answersOf(ben.api),
      await answersOf(admin.api),
    ]).toStrictEqual([nothing, nothing]);
  });

  it("pages at the store with the reader's sets in the statement: what they may not read takes no place, and their own come first", async () => {
    const [anna, ben] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const [sales, finance] = await Promise.all([
      teamOf(anna.userId, ben.userId),
      teamOf(),
    ]);
    // A page of the store's and one more, hidden ones between them.
    const memoriesOf = (count: number): NewMemory[] =>
      Array.from({ length: count }, (_, index) => ({
        about: `c${index}`,
        type: "fact",
        statement: `Customer ${index}`,
        speaker: { kind: "system" },
        basis: { kind: "writer", writer: anna.userId },
      }));
    const addFor = async (teamId: string, count: number, prefix: string) =>
      await shared().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: `team:${teamId}` },
        entities: customers(count, prefix),
        memories: memoriesOf(count),
      });
    await addFor(sales, memoriesPerAddMax, "Seen");
    await addFor(finance, memoriesPerAddMax, "Hidden");
    await addFor(sales, 1, "Last seen");
    await addFor(finance, 1, "Last hidden");
    const own = await rememberAs(env, anna.userId, {
      change: crypto.randomUUID(),
      about: { kind: "customer", names: ["Mine"] },
      type: "fact",
      statement: "Mine",
      quote: "Mine",
    });

    const annaSees = await allEntities(anna.api);
    const benSees = await allEntities(ben.api);
    expect({
      first: annaSees.entities[0],
      count: annaSees.entities.length,
      distinct: new Set(annaSees.entities.map(({ entity }) => entity.id)).size,
      hidden: names(annaSees.entities).filter(
        (name) => name?.includes("idden") === true
      ),
      pages: annaSees.pages,
      // Ben, in the same team, sees the same shared ones, in the same
      // pages, and nothing of Anna's own.
      ben: {
        names: names(benSees.entities),
        pages: benSees.pages,
      },
    }).toStrictEqual({
      first: {
        entity: { store: "own", id: own.entity },
        kind: "customer",
        name: "Mine",
        unreadable: false,
        borrowed: false,
        you: false,
        count: 1,
        more: false,
        preview: ["Mine"],
        contested: false,
      },
      count: memoriesPerAddMax + 2,
      distinct: memoriesPerAddMax + 2,
      hidden: [],
      // A page of the shelf holds 24: the 101 shared ones take five, her
      // own riding on the first.
      pages: 5,
      ben: {
        names: names(annaSees.entities.slice(1)),
        pages: 5,
      },
    });
  });

  it("cards each entity on the shelf, and searches it, from what the reader may read alone, the person themselves first", async () => {
    const [anna, ben] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const [sales, finance] = await Promise.all([
      teamOf(anna.userId, ben.userId),
      teamOf(anna.userId),
    ]);
    const one = await sourceOf(sales, "Globex is active");
    const other = await sourceOf(finance, "Globex is paused");
    const seen = await remember(
      sales,
      { kind: "customer", names: ["Globex"] },
      [statusFrom(one.cited, "Active")]
    );
    const id = seen.entities.c ?? "";
    // A rival only the finance team may read, which Ben's card never counts,
    // shows or is contested by, nor his search finds.
    await remember(
      finance,
      { kind: "customer", names: ["Globex"], id },
      [statusFrom(other.cited, "Paused")],
      { person: anna.userId, groups: [`team:${sales}`, `team:${finance}`] }
    );
    const themselves = await rememberAs(env, anna.userId, {
      change: crypto.randomUUID(),
      about: { kind: "person", own: true },
      type: "preference",
      statement: "Keep answers short",
      quote: "Keep answers short",
    });
    const globex = { store: "shared" as const, id };
    const you = { store: "own" as const, id: themselves.entity };
    const [annaShelf, benShelf] = await Promise.all([
      shelfOf(anna.api),
      shelfOf(ben.api),
    ]);

    expect({
      anna: cardsOf(annaShelf),
      ben: cardsOf(benShelf),
      annaPaused: await searched(anna.api, "paused"),
      benPaused: await searched(ben.api, "paused"),
      benByName: await searched(ben.api, "glob"),
      // Searched, the person themselves is as any other: found by what
      // their memories say.
      annaShort: await searched(anna.api, "short"),
    }).toStrictEqual({
      anna: [
        {
          entity: you,
          name: null,
          you: true,
          count: 1,
          preview: ["Keep answers short"],
          contested: false,
        },
        {
          entity: globex,
          name: "Globex",
          you: false,
          count: 2,
          preview: ["The customer is Active", "The customer is Paused"],
          contested: true,
        },
      ],
      ben: [
        {
          entity: globex,
          name: "Globex",
          you: false,
          count: 1,
          preview: ["The customer is Active"],
          contested: false,
        },
      ],
      annaPaused: [globex],
      benPaused: [],
      benByName: [globex],
      annaShort: [you],
    });

    // Settled by her, the fact no longer waits on her card: its sides stay.
    const sides = await memoriesAbout(anna.api, globex);
    const active = sides.find(
      ({ statement }) => statement === "The customer is Active"
    );
    await expect(
      anna.api.brainMemories.confirm({
        store: "shared",
        memory: active?.id ?? "",
      })
    ).resolves.toBe("done");
    const settled = await shelfOf(anna.api);
    expect(
      settled.map(({ count, contested }) => ({ count, contested }))
    ).toStrictEqual([
      { count: 1, contested: false },
      { count: 2, contested: false },
    ]);
  });

  it("adds a memory in the person's own word about an entity they may see, theirs alone and audited once, and saves a forgotten one again as it was", async () => {
    const [anna, ben] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const sales = await teamOf(anna.userId, ben.userId);
    const { cited } = await sourceOf(sales, "Initech is active");
    const added = await remember(
      sales,
      { kind: "customer", names: ["Initech"] },
      [statusFrom(cited, "Active")]
    );
    const initech = { store: "shared" as const, id: added.entities.c ?? "" };
    const change = crypto.randomUUID();
    const note = {
      about: initech,
      statement: "Initech wants invoices by post",
      change,
    };
    const saved = await anna.api.brainMemories.remember(note);
    const again = await anna.api.brainMemories.remember(note);
    const own = { store: "own" as const, id: saved?.entity ?? "" };
    const [kept, benShelf, benShared] = await Promise.all([
      memoriesAbout(anna.api, own),
      shelfOf(ben.api),
      memoriesAbout(ben.api, initech),
    ]);
    expect({
      again,
      // Kept on her own entity that stands for the shared one, named by it
      // live, never copying its name.
      listed: await listedAs(anna.api, own),
      kept: kept.map(({ statement, yours, type, attribute }) => ({
        statement,
        yours,
        type,
        attribute,
      })),
      // Nothing of it reaches Ben, nor the shared entity.
      ben: benShelf.map(({ entity }) => entity),
      shared: benShared.length,
      nobody: await anna.api.brainMemories.remember({
        about: { store: "shared", id: crypto.randomUUID() },
        statement: "Nobody",
        change: crypto.randomUUID(),
      }),
    }).toStrictEqual({
      again: saved,
      listed: {
        entity: own,
        kind: "customer",
        name: "Initech",
        unreadable: false,
        borrowed: true,
        standsFor: initech.id,
      },
      kept: [
        {
          statement: "Initech wants invoices by post",
          yours: true,
          type: "fact",
          attribute: null,
        },
      ],
      ben: [initech],
      shared: 1,
      nobody: null,
    });
    await expect(
      anna.api.brainMemories.remember({ ...note, statement: "Other words" })
    ).rejects.toThrow(brainMemoryErrors.create("brain.memory_reused").message);
    const events = await eventsOf({ type: "person", userId: anna.userId });
    const audited = events
      .filter(
        ({ action, detail }) =>
          action === "brain.memory.remembered" && detail?.change === change
      )
      .map(({ detail }) => String(detail?.outcome));
    expect(audited.toSorted(byCodeUnits)).toStrictEqual(
      ["attempted", "attempted", "attempted", "done", "refused"].toSorted(
        byCodeUnits
      )
    );

    // Forgotten, then saved again as it was (the page's Undo): on the same
    // entity while anything else of it is left, and on the person
    // themselves even once nothing is.
    const second = await anna.api.brainMemories.remember({
      about: own,
      statement: "Initech pays in 30 days",
      change: crypto.randomUUID(),
    });
    const themselves = await rememberAs(env, anna.userId, {
      change: crypto.randomUUID(),
      about: { kind: "person", own: true },
      type: "preference",
      statement: "Keep answers short",
      quote: "Keep answers short",
    });
    const you = { store: "own" as const, id: themselves.entity };
    const forgetAll = await Promise.all(
      [saved?.memory, themselves.memory].map(
        async (memory) => await anna.api.brainMemories.forget(memory ?? "")
      )
    );
    const saveAgain = async (
      about: typeof own,
      statement: string,
      type: "fact" | "preference"
    ) =>
      await anna.api.brainMemories.remember({
        about,
        statement,
        type,
        change: crypto.randomUUID(),
      });
    const restored = [
      await saveAgain(own, note.statement, "fact"),
      await saveAgain(you, "Keep answers short", "preference"),
    ];
    const currentOf = async (entity: typeof own) => {
      const memories = await memoriesAbout(anna.api, entity);
      return memories
        .filter(({ endedAt }) => endedAt === null)
        .map(({ statement }) => statement)
        .toSorted(byCodeUnits);
    };
    expect({
      second: second?.entity,
      forgetAll,
      restored: restored.map((each) => each?.entity),
      initech: await currentOf(own),
      you: await currentOf(you),
    }).toStrictEqual({
      second: own.id,
      forgetAll: ["done", "done"],
      restored: [own.id, you.id],
      initech: [note.statement, "Initech pays in 30 days"].toSorted(
        byCodeUnits
      ),
      you: ["Keep answers short"],
    });

    // One of her own whose last memory she forgot is hidden from every
    // read, yet Undo saves it again on it by its id, with the name the
    // page showed it by when it says one, a one-word name too (which
    // would link nothing): a forgotten memory names nothing.
    const ownOf = async (name: string) => {
      const paying = await rememberAs(env, anna.userId, {
        change: crypto.randomUUID(),
        about: { kind: "customer", names: [name] },
        type: "fact",
        statement: `${name} pays by card`,
        quote: `${name} pays by card`,
      });
      await anna.api.brainMemories.forget(paying.memory);
      return { store: "own" as const, id: paying.entity };
    };
    const [acme, hooli] = [await ownOf("Acme Holding"), await ownOf("Hooli")];
    const undo = async (about: typeof own, name: string, byName?: boolean) =>
      await anna.api.brainMemories.remember({
        about,
        statement: `${name} pays by card`,
        change: crypto.randomUUID(),
        ...(byName === true ? { shown: { kind: "customer", name } } : {}),
      });
    const byId = await undo(acme, "Acme Holding");
    const [acmeAgain, hooliAgain] = [
      await undo(acme, "Acme Holding", true),
      await undo(hooli, "Hooli", true),
    ];
    const hooliNow = { store: "own" as const, id: hooliAgain?.entity ?? "" };
    const hooliListed = await listedAs(anna.api, hooliNow);
    expect({
      byId: byId?.entity,
      acme: acmeAgain?.entity,
      acmeNow: await currentOf(acme),
      hooli: hooliAgain?.entity,
      hooliNow: await currentOf(hooliNow),
      hooliListed: hooliListed?.name,
    }).toStrictEqual({
      byId: acme.id,
      acme: acme.id,
      acmeNow: ["Acme Holding pays by card"],
      hooli: hooli.id,
      hooliNow: ["Hooli pays by card"],
      hooliListed: "Hooli",
    });
  });

  it("saves a forgotten memory again once for the same Undo, also once the first revived its entity, and about the shared entity one of theirs stands for", async () => {
    const anna = await signedInApi(idp, "user");
    const sales = await teamOf(anna.userId);
    // One of hers, its only memory forgotten: hidden from every read.
    const paying = await rememberAs(env, anna.userId, {
      change: crypto.randomUUID(),
      about: { kind: "customer", names: ["Acme Holding"] },
      type: "fact",
      statement: "Acme Holding pays by card",
      quote: "Acme Holding pays by card",
    });
    await anna.api.brainMemories.forget(paying.memory);
    const acme = { store: "own" as const, id: paying.entity };
    const undo = {
      about: acme,
      statement: "Acme Holding pays by card",
      change: crypto.randomUUID(),
      shown: { kind: "customer" as const, name: "Acme Holding" },
    };
    // Its answer lost: the first revived the entity, so its id finds it now.
    const first = await anna.api.brainMemories.remember(undo);
    const replayed = await anna.api.brainMemories.remember(undo);
    const reworded = await outcomeOf(
      anna.api.brainMemories.remember({
        ...undo,
        statement: "Acme Holding pays by cheque",
      })
    );

    // The only memory of hers on one that stands for a shared entity,
    // forgotten: Undo saves it again by its own id, or about the shared
    // entity it stands for (`standsFor`), on the same entity of hers
    // either way, which keeps no name of it.
    const { cited } = await sourceOf(sales, "Umbrella is active");
    const added = await remember(
      sales,
      { kind: "customer", names: ["Umbrella"] },
      [statusFrom(cited, "Active")]
    );
    const umbrella = { store: "shared" as const, id: added.entities.c ?? "" };
    const lone = await anna.api.brainMemories.remember({
      about: umbrella,
      statement: "Umbrella pays late",
      change: crypto.randomUUID(),
    });
    const own = { store: "own" as const, id: lone?.entity ?? "" };
    const standing = await listedAs(anna.api, own);
    await anna.api.brainMemories.forget(lone?.memory ?? "");
    const again = { statement: "Umbrella pays late" };
    const byId = await anna.api.brainMemories.remember({
      ...again,
      change: crypto.randomUUID(),
      about: own,
    });
    await anna.api.brainMemories.forget(byId?.memory ?? "");
    const restored = await anna.api.brainMemories.remember({
      ...again,
      change: crypto.randomUUID(),
      about: { store: "shared", id: standing?.standsFor ?? "" },
    });
    const memories = await memoriesAbout(anna.api, own);
    const current = memories.filter(({ endedAt }) => endedAt === null);
    expect({
      first: first?.entity,
      replayed,
      reworded,
      standsFor: standing?.standsFor,
      byId: byId?.entity,
      restored: restored?.entity,
      listed: await listedAs(anna.api, own),
      current: current.map(({ statement }) => statement),
    }).toStrictEqual({
      first: acme.id,
      replayed: first,
      reworded: "brain.memory_reused",
      standsFor: umbrella.id,
      byId: own.id,
      restored: own.id,
      listed: {
        entity: own,
        kind: "customer",
        name: "Umbrella",
        unreadable: false,
        borrowed: true,
        standsFor: umbrella.id,
      },
      current: ["Umbrella pays late"],
    });
  });

  it("checks what the page says it showed whole, and uses it for nothing but a hidden one of the person's own", async () => {
    const [anna, ben] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const hooli = await rememberAs(env, anna.userId, {
      change: crypto.randomUUID(),
      about: { kind: "customer", names: ["Hooli"] },
      type: "fact",
      statement: "Hooli pays by card",
      quote: "Hooli pays by card",
    });
    const visible = { store: "own" as const, id: hooli.entity };
    // A shared entity she may not read.
    const other = await teamOf();
    const { cited } = await sourceOf(other, "Soylent Corp is active");
    const hidden = await remember(
      other,
      { kind: "customer", names: ["Soylent Corp"] },
      [statusFrom(cited, "Active")]
    );
    // One of Ben's own, whose id is no entity of hers.
    const bens = await rememberAs(env, ben.userId, {
      change: crypto.randomUUID(),
      about: { kind: "customer", names: ["Ben Holding"] },
      type: "fact",
      statement: "Ben Holding pays by card",
      quote: "Ben Holding pays by card",
    });
    const asShown = async (
      given: unknown,
      about: { store: "own" | "shared"; id: string } = visible
    ) =>
      await anna.api.brainMemories.remember({
        about,
        statement: "Shown",
        change: crypto.randomUUID(),
        // SAFETY: what a page could send, whatever its type.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        shown: given as never,
      });
    const refusals = {
      malformed: await outcomeOf(asShown({ kind: "customer" })),
      invalidKind: await outcomeOf(asShown({ kind: "Planet!", name: "Mars" })),
      unknownKey: await outcomeOf(
        asShown({ kind: "customer", name: "Hooli", id: hooli.entity })
      ),
      oversized: await outcomeOf(
        asShown({ kind: "customer", name: "a".repeat(valueMaxLength + 1) })
      ),
      blank: await outcomeOf(asShown({ kind: "customer", name: "   " })),
      control: await outcomeOf(
        asShown({ kind: "customer", name: "Hoo\u0000li" })
      ),
      bidi: await outcomeOf(
        asShown({ kind: "customer", name: "\u202EilooH Holding" })
      ),
    };
    // A visible one is saved by its id whatever name is said for it.
    const substituted = await asShown({
      kind: "customer",
      name: "Initech Group",
    });
    const onShared = await asShown(
      { kind: "customer", name: "Soylent Corp" },
      { store: "shared", id: hidden.entities.c ?? "" }
    );
    // Ben's id finds nothing of hers: saved by the name, in her own store alone.
    const onBens = await asShown(
      { kind: "customer", name: "Ben Holding" },
      { store: "own", id: bens.entity }
    );
    const bensOwn = await memoriesAbout(ben.api, {
      store: "own",
      id: bens.entity,
    });
    expect({
      refusals,
      substituted: substituted?.entity,
      onShared,
      onBens: onBens === null ? null : onBens.entity === bens.entity,
      bensOwn: bensOwn.map(({ statement }) => statement),
    }).toStrictEqual({
      refusals: {
        malformed: "brain.request_invalid",
        invalidKind: "brain.request_invalid",
        unknownKey: "brain.request_invalid",
        oversized: "brain.request_invalid",
        blank: "brain.request_invalid",
        control: "brain.request_invalid",
        bidi: "brain.request_invalid",
      },
      substituted: hooli.entity,
      onShared: null,
      onBens: false,
      bensOwn: ["Ben Holding pays by card"],
    });
  });

  it("lists Grasp staff let in only what they may read themselves, never a team's they are not in, and audits what they add as staff", async () => {
    const [admin, anna] = await Promise.all([
      signedInApi(idp, "admin"),
      signedInApi(idp, "user"),
    ]);
    onTestFinished(async () => {
      await env.DB.prepare(
        "DELETE FROM org_settings WHERE kind = 'staff_access'"
      ).run();
    });
    await admin.api.orgSettings.updateStaffAccess({ on: true });
    const sales = await teamOf(anna.userId);
    const name = `Wayne ${crypto.randomUUID()}`;
    const { cited } = await sourceOf(sales, `${name} is active`);
    const added = await remember(sales, { kind: "customer", names: [name] }, [
      statusFrom(cited, "Active"),
    ]);
    const { core } = await openRpc(
      await signedIn(idp, "grasp-staff", staffPerson())
    );
    const staff = core.authenticate();
    const change = crypto.randomUUID();
    const [staffShelf, annasShelf] = [
      await shelfOf(staff, name),
      await shelfOf(anna.api, name),
    ];
    const saved = await staff.brainMemories.remember({
      about: { store: "shared", id: added.entities.c ?? "" },
      statement: "Wayne pays late",
      change,
    });
    const events = await allEvents();
    expect({
      staff: staffShelf.length,
      anna: annasShelf.length,
      saved,
      audited: events
        .filter(
          ({ action, detail }) =>
            action === "brain.memory.remembered" && detail?.change === change
        )
        .map(({ actor, detail }) => `${actor.type} ${String(detail?.outcome)}`)
        .toSorted(byCodeUnits),
    }).toStrictEqual({
      staff: 0,
      anna: 1,
      saved: null,
      audited: ["staff attempted", "staff done"],
    });
  });

  it("pages through an entity's memories, history included", async () => {
    const anna = await signedInApi(idp, "user");
    const sales = await teamOf(anna.userId);
    const many = Array.from(
      { length: memoriesPerAddMax },
      (_, index): NewMemory => ({
        about: "c",
        type: "fact",
        statement: `Fact ${index}`,
        speaker: { kind: "system" },
        basis: { kind: "writer", writer: crypto.randomUUID() },
      })
    );
    const first = await remember(
      sales,
      { kind: "customer", names: ["Many"] },
      many
    );
    const id = first.entities.c ?? "";
    await shared().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group: `team:${sales}` },
      entities: [{ key: "c", id, kind: "customer", names: ["Many"] }],
      memories: [many[0] ?? many[1]].flatMap((each) =>
        each === undefined ? [] : [{ ...each, statement: "One more" }]
      ),
    });
    const { memories, pages } = await allMemories(anna.api, {
      store: "shared",
      id,
    });
    expect({
      count: memories.length,
      distinct: new Set(memories.map(({ id: memory }) => memory)).size,
      pages,
    }).toStrictEqual({
      count: memoriesPerAddMax + 1,
      distinct: memoriesPerAddMax + 1,
      pages: 2,
    });
  });

  it("shows a contested fact to someone who can read both sides, who can confirm one; to someone who reads one side it isn't contested", async () => {
    const [anna, ben] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const [sales, finance] = await Promise.all([
      teamOf(anna.userId, ben.userId),
      teamOf(anna.userId),
    ]);
    const one = await sourceOf(sales, "Acme renews");
    const other = await sourceOf(finance, "Acme churned");
    const first = await remember(sales, { kind: "customer", names: ["Acme"] }, [
      statusFrom(one.cited, "Renewing"),
    ]);
    const id = first.entities.c ?? "";
    const second = await remember(
      finance,
      { kind: "customer", names: ["Acme"], id },
      [statusFrom(other.cited, "Churned")],
      // Made for someone who sees the entity, so its id is taken.
      { person: anna.userId, groups: [`team:${sales}`, `team:${finance}`] }
    );
    const entity = { store: "shared" as const, id };
    const [annaContested, benContested] = await Promise.all([
      anna.api.brainMemories.contested(),
      ben.api.brainMemories.contested(),
    ]);
    expect({
      anna: annaContested.facts.map(({ about, attribute, sides, more }) => ({
        about: about.entity,
        attribute,
        sides: sides.map(({ value }) => value).toSorted(byCodeUnits),
        more,
      })),
      ben: benContested,
      bensMemory: shown(await memoriesAbout(ben.api, entity)),
    }).toStrictEqual({
      anna: [
        {
          about: entity,
          attribute: "status",
          sides: ["Churned", "Renewing"],
          more: false,
        },
      ],
      ben: { facts: [], next: null },
      bensMemory: [
        {
          store: "shared",
          value: "Renewing",
          source: {
            source: { producer: "upload", id: one.id },
            version: one.cited.version,
          },
          yours: false,
          ended: false,
          contested: false,
        },
      ],
    });

    const churned = {
      store: "shared" as const,
      memory: second.memories[0] ?? "",
    };
    const nobody = { ...churned, memory: crypto.randomUUID() };
    // Ben may not read that side: confirming it answers as one there isn't.
    expect([
      await ben.api.brainMemories.confirm(churned),
      await ben.api.brainMemories.confirm(nobody),
    ]).toStrictEqual(["nothing", "nothing"]);
    await expect(anna.api.brainMemories.confirm(churned)).resolves.toBe("done");
    const {
      facts: [fact],
    } = await anna.api.brainMemories.contested();
    expect(
      fact?.sides.map(({ value, confirmed }) => ({
        value,
        confirmed: confirmed?.byYou ?? null,
      }))
    ).toStrictEqual([
      { value: "Churned", confirmed: true },
      { value: "Renewing", confirmed: null },
    ]);
    expect({
      ben: await auditedOf(ben.userId, "brain.memory.confirmed"),
      anna: await auditedOf(anna.userId, "brain.memory.confirmed"),
    }).toStrictEqual({
      ben: unordered([
        step(churned.memory, "attempted"),
        step(churned.memory, "done", "nothing"),
        step(nobody.memory, "attempted"),
        step(nobody.memory, "done", "nothing"),
      ]),
      anna: unordered([
        step(churned.memory, "attempted"),
        step(churned.memory, "done", "done"),
      ]),
    });
  });

  it("saves a correction as the person's own word, theirs alone and confirmed, and answers a memory they may not read as one there isn't", async () => {
    const [anna, ben] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const sales = await teamOf(anna.userId);
    const { cited } = await sourceOf(sales, "Acme renews");
    const added = await remember(
      sales,
      // No email or reference: the entity of hers that stands for it is
      // found by core's own link alone.
      { kind: "customer", names: ["Acme"] },
      [statusFrom(cited, "Renewing")]
    );
    const wrong = {
      store: "shared" as const,
      entity: added.entities.c ?? "",
      memory: added.memories[0] ?? "",
    };
    const change = crypto.randomUUID();
    // Ben may not read it: the same as a memory there isn't.
    expect([
      await ben.api.brainMemories.correct({ wrong, right: "Churned", change }),
      await ben.api.brainMemories.correct({
        wrong: { ...wrong, memory: crypto.randomUUID() },
        right: "Churned",
        change,
      }),
    ]).toStrictEqual([null, null]);

    const saved = await anna.api.brainMemories.correct({
      wrong,
      right: "Churned",
      change: crypto.randomUUID(),
    });
    if (saved === null) {
      throw new Error("Saved no correction");
    }
    const own = { store: "own" as const, id: saved.entity };
    const kept = await memoriesAbout(anna.api, own);
    expect({
      kept: kept.map(({ id, value, yours, confirmed, endedAt }) => ({
        id,
        value,
        yours,
        confirmed: confirmed?.byYou ?? null,
        ended: endedAt !== null,
      })),
      entity: await listedAs(anna.api, own),
      // The shared memory stays as it was.
      sharedStill: shown(
        await memoriesAbout(anna.api, { store: "shared", id: wrong.entity })
      ).map(({ value, ended }) => ({ value, ended })),
      // Nobody else sees her correction.
      bens: await listedAs(ben.api, own),
    }).toStrictEqual({
      kept: [
        {
          id: saved.memory,
          value: "Churned",
          yours: true,
          confirmed: true,
          ended: false,
        },
      ],
      // Named live by the shared entity it stands for: no name is kept.
      entity: {
        entity: own,
        kind: "customer",
        name: "Acme",
        unreadable: false,
        borrowed: true,
        standsFor: added.entities.c,
      },
      sharedStill: [{ value: "Renewing", ended: false }],
      bens: null,
    });

    // Correcting her own word again replaces it, kept as history.
    const again = await anna.api.brainMemories.correct({
      wrong: { store: "own", entity: saved.entity, memory: saved.memory },
      right: "Paused",
      change: crypto.randomUUID(),
    });
    const history = await memoriesAbout(anna.api, own);
    expect(
      history.map(({ id, value, endedAt }) => ({
        id,
        value,
        ended: endedAt !== null,
      }))
    ).toStrictEqual([
      { id: again?.memory, value: "Paused", ended: false },
      { id: saved.memory, value: "Churned", ended: true },
    ]);
    await expect(
      auditedOf(anna.userId, "brain.memory.corrected")
    ).resolves.toStrictEqual(
      unordered([
        step(wrong.memory, "attempted"),
        { ...step(wrong.memory, "done", "done"), saved: saved.memory },
        step(saved.memory, "attempted"),
        { ...step(saved.memory, "done", "done"), saved: again?.memory },
      ])
    );
  });

  // A private correction must neither change a teammate's pack nor reveal
  // a former name after the source that supplied it becomes unreadable.
  it.each(["search", "automatic"] as const)(
    "recalls a private correction with its shared subject in %s, for its writer alone",
    async (mode) => {
      const [anna, ben] = await Promise.all([
        signedInApi(idp, "user"),
        signedInApi(idp, "user"),
      ]);
      const sales = await teamOf(anna.userId, ben.userId);
      const { cited } = await sourceOf(sales, "Renewing");
      const added = await remember(
        sales,
        { kind: "customer", names: ["Acme", "Café del Sol"] },
        [statusFrom(cited, "Renewing")]
      );
      const wrong = {
        store: "shared" as const,
        entity: added.entities.c ?? "",
        memory: added.memories[0] ?? "",
      };
      const recall = async (
        person: string,
        question: string,
        tokens = 1800,
        personal = true
      ) =>
        await recallOwnedAs(
          env,
          person,
          { question, personal, budget: { tokens } },
          mode
        );
      const before = await recall(ben.userId, "Acme");
      const saved = await anna.api.brainMemories.correct({
        wrong,
        right: "Churned",
        change: crypto.randomUUID(),
      });
      if (saved === null) {
        throw new Error("Saved no correction");
      }
      const result = await recall(anna.userId, "Acme");
      expect(result).toMatchObject({
        fromOwn: true,
        pack: {
          memories: [
            {
              store: "own",
              memory: saved.memory,
              about: saved.entity,
              statement: "Churned",
              confirmed: true,
              said: "you",
              contested: true,
            },
            {
              store: "shared",
              memory: wrong.memory,
              about: wrong.entity,
              contested: true,
            },
          ],
          contested: [
            {
              about: wrong.entity,
              attribute: "status",
              memories: [saved.memory, wrong.memory],
            },
          ],
        },
      });
      const questions = [
        "What is Acme’s status?",
        "Acme's status",
        "¿Cómo está Cafe del Sol?",
        "Acme Churned",
      ];
      const answers = await Promise.all(
        questions.map(async (question) => await recall(anna.userId, question))
      );
      for (const answer of answers) {
        expect(answer.pack.contested).toStrictEqual(result.pack.contested);
      }
      await expect(recall(ben.userId, "Acme")).resolves.toStrictEqual(before);
      await expect(
        recall(anna.userId, "Acme", 1800, false)
      ).resolves.toStrictEqual(before);
      // Enough for the shared statement alone. Leaving out the whole
      // disagreement still changed the answer for this person.
      const tokens = recalledTokens({
        ...before.pack,
        memories: before.pack.memories.map((memory) => ({
          ...memory,
          quote: null,
          context: null,
        })),
      });
      const tight = await recall(anna.userId, "Acme", tokens);
      expect(tight).toMatchObject({
        fromOwn: true,
        pack: { memories: [], contested: [], truncated: true },
      });
      expect(recalledTokens(tight.pack)).toBeLessThanOrEqual(tokens);
    }
  );

  it("keeps a company passage without giving a private correction the space of its missing team rival", async () => {
    const anna = await signedInApi(idp, "user");
    const sales = await teamOf(anna.userId);
    const { cited } = await sourceOf(sales, "Renewing");
    const added = await remember(sales, { kind: "customer", names: ["Acme"] }, [
      statusFrom(cited, "Renewing"),
    ]);
    const saved = await anna.api.brainMemories.correct({
      wrong: {
        store: "shared",
        entity: added.entities.c ?? "",
        memory: added.memories[0] ?? "",
      },
      right: "Churned",
      change: crypto.randomUUID(),
    });
    const source = { producer: "upload", id: crypto.randomUUID() } as const;
    await addSource(env, {
      source,
      change: crypto.randomUUID(),
      text: "Acme opens on Monday.",
      readers: { kind: "everyone" },
    });
    const recall = async (tokens: number) =>
      await recallOwnedAs(
        env,
        anna.userId,
        { question: "Acme", personal: true, budget: { tokens } },
        "automatic"
      );
    const { pack } = await recall(1800);
    expect(pack.contested).toStrictEqual([
      {
        about: added.entities.c,
        attribute: "status",
        memories: [saved?.memory, added.memories[0]],
      },
    ]);
    // The passage and just the private statement would fit.
    const tokens = recalledTokens({
      ...pack,
      memories: pack.memories.filter(({ store }) => store === "own"),
    });
    await expect(recall(tokens)).resolves.toMatchObject({
      fromOwn: false,
      resting: [],
      standing: [],
      pack: { items: [{ source }], memories: [], contested: [] },
    });
  });

  it.each(["search", "automatic"] as const)(
    "keeps both sides of a corrected status behind newer relations and facts in %s",
    async (mode) => {
      const anna = await signedInApi(idp, "user");
      const sales = await teamOf(anna.userId);
      const { cited } = await sourceOf(sales, "Renewing");
      const added = await remember(
        sales,
        { kind: "customer", names: ["Acme"] },
        [statusFrom(cited, "Renewing")]
      );
      const entity = added.entities.c ?? "";
      const memory = added.memories[0] ?? "";
      const saved = await anna.api.brainMemories.correct({
        wrong: { store: "shared", entity, memory },
        right: "Churned",
        change: crypto.randomUUID(),
      });
      const customer = {
        kind: "customer" as const,
        id: entity,
        names: ["Acme"],
      };
      const contacts = Array.from({ length: recallLimit }, (_, index) => ({
        key: `p${index}`,
        kind: "person" as const,
        names: [`Contact ${index}`],
      }));
      const fact = {
        about: "c",
        type: "fact",
        speaker: { kind: "system" },
        basis: { kind: "writer", writer: "crm" },
      } as const;
      await shared().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: `team:${sales}` },
        entities: [{ key: "c", ...customer }, ...contacts],
        memories: contacts.map(({ key }) => ({
          ...fact,
          attribute: "contact",
          object: key,
          statement: `Contact ${key}`,
        })),
      });
      const checkStatus = async () => {
        const { pack, fromOwn } = await recallOwnedAs(
          env,
          anna.userId,
          {
            question: "Acme’s status",
            personal: true,
            budget: { tokens: 4000 },
          },
          mode
        );
        expect(fromOwn).toBeTruthy();
        expect(pack.contested).toStrictEqual([
          {
            about: entity,
            attribute: "status",
            memories: [saved?.memory, memory],
          },
        ]);
      };
      await checkStatus();
      await remember(
        sales,
        customer,
        contacts.map(({ key }) => ({
          ...fact,
          attribute: "requirement",
          value: key,
          statement: `Requires ${key}`,
        }))
      );
      await checkStatus();
    }
  );

  it("links corrections for names shared by more customers than fit in the entity ranking", async () => {
    const anna = await signedInApi(idp, "user");
    const sales = await teamOf(anna.userId);
    const namesakes = customers(recallLimit + 1, "Acme").map(
      ({ key, kind }) => ({ key, kind, names: ["Acme"] })
    );
    const fact = {
      type: "fact",
      speaker: { kind: "system" },
      basis: { kind: "writer", writer: "crm" },
    } as const;
    const access = { kind: "audience", group: `team:${sales}` } as const;
    const { entities } = await shared().addMemories({
      change: crypto.randomUUID(),
      access,
      entities: namesakes,
      memories: namesakes.map(({ key }) => ({
        ...fact,
        about: key,
        statement: "Customer record",
      })),
    });
    // The last id is outside a cut by id, regardless of the UUIDs assigned.
    const ids = Object.values(entities).toSorted(byCodeUnits);
    const entity = ids.pop() ?? "";
    const { memories } = await remember(
      sales,
      { kind: "customer", id: entity, names: [] },
      [
        {
          ...fact,
          about: "c",
          attribute: "status",
          value: "Renewing",
          statement: "Renewing",
        },
      ]
    );
    const memory = memories[0] ?? "";
    const first = await anna.api.brainMemories.correct({
      wrong: { store: "shared", entity, memory },
      right: "Paused",
      change: crypto.randomUUID(),
    });
    if (!first) {
      throw new Error("Saved no correction");
    }
    const saved = await anna.api.brainMemories.correct({
      wrong: { store: "own", entity: first.entity, memory: first.memory },
      right: "Churned",
      change: crypto.randomUUID(),
    });
    const check = async (question: string) => {
      const { pack, resting } = await recallOwnedAs(env, anna.userId, {
        question,
        personal: true,
        only: "memories",
        budget: { tokens: 4000 },
      });
      expect(pack.contested).toMatchObject([
        { about: entity, attribute: "status" },
      ]);
      expect(
        unordered(pack.contested.flatMap((item) => item.memories))
      ).toStrictEqual(unordered([saved?.memory, memory]));
      // Neither side is ever handed over as if undisputed.
      expect(
        unordered(
          pack.memories
            .filter(({ attribute }) => attribute === "status")
            .map(({ memory: id, contested }) => ({ id, contested }))
        )
      ).toStrictEqual(
        unordered([
          { id: saved?.memory, contested: true },
          { id: memory, contested: true },
        ])
      );
      return resting;
    };
    await check("Acme");
    // The shared status falls outside the entity ranking. Either store's
    // words or the personal entity hit can still surface the dispute.
    const others = ids.map((id, index) => ({
      id,
      key: `c${index}`,
      kind: "customer" as const,
      names: ["Acme"],
    }));
    await shared().addMemories({
      change: crypto.randomUUID(),
      access,
      entities: others,
      memories: others.map(({ key }) => ({
        ...fact,
        about: key,
        statement: "New order",
      })),
    });
    await check("Acme Renewing");
    await check("Acme Churned");
    // Neither current status carries the name or the reference. Replaying
    // this pack still depends on both older memories.
    await expect(check("Acme")).resolves.toMatchObject([
      { store: "own", memory: first.memory },
      { store: "shared", basis: { about: entity } },
    ]);
  });

  it("keeps matching values and independent requirements out of disputes", async () => {
    const anna = await signedInApi(idp, "user");
    const sales = await teamOf(anna.userId);
    const { cited } = await sourceOf(sales, "Renewing. Needs ISO.");
    const added = await remember(
      sales,
      { kind: "customer", names: ["Initech"] },
      [
        statusFrom(cited, "Renewing"),
        {
          ...statusFrom(cited, "ISO"),
          attribute: "requirement",
          statement: "Needs ISO",
        },
      ]
    );
    const entity = added.entities.c ?? "";
    const correct = async (memory: string, right: string) =>
      await anna.api.brainMemories.correct({
        wrong: { store: "shared", entity, memory },
        right,
        change: crypto.randomUUID(),
      });
    await correct(added.memories[0] ?? "", "renewing");
    await correct(added.memories[1] ?? "", "SOC 2");
    const { pack } = await recallOwnedAs(env, anna.userId, {
      question: "Initech",
      personal: true,
      only: "memories",
      budget: { tokens: 1800 },
    });
    expect(pack.contested).toStrictEqual([]);
    expect(
      unordered(pack.memories.map(({ statement }) => statement))
    ).toStrictEqual(
      unordered(["The customer is Renewing", "renewing", "Needs ISO", "SOC 2"])
    );
  });

  it("keeps every correction of one shared entity on one entity of the person's own, the last one current", async () => {
    const anna = await signedInApi(idp, "user");
    const sales = await teamOf(anna.userId);
    const { cited } = await sourceOf(sales, "Umbrella renews");
    const added = await remember(
      sales,
      { kind: "customer", names: ["Umbrella"] },
      [statusFrom(cited, "Renewing")]
    );
    const wrong = {
      store: "shared" as const,
      entity: added.entities.c ?? "",
      memory: added.memories[0] ?? "",
    };
    const saved = [];
    for (const right of ["Churned", "Paused", "Renewing again"]) {
      // oxlint-disable-next-line no-await-in-loop -- one correction after another
      const answer = await anna.api.brainMemories.correct({
        wrong,
        right,
        change: crypto.randomUUID(),
      });
      saved.push(answer);
    }
    const { entities } = await allEntities(anna.api);
    const own = { store: "own" as const, id: saved[0]?.entity ?? "" };
    const kept = await memoriesAbout(anna.api, own);
    expect({
      entities: saved.map((each) => each?.entity),
      listed: entities.filter(({ name }) => name === "Umbrella").length,
      current: kept
        .filter(({ endedAt }) => endedAt === null)
        .map(({ value }) => value),
      ended: kept
        .filter(({ endedAt }) => endedAt !== null)
        .map(({ value }) => value)
        .toSorted(byCodeUnits),
    }).toStrictEqual({
      entities: [own.id, own.id, own.id],
      // The shared one, and hers.
      listed: 2,
      current: ["Renewing again"],
      ended: ["Churned", "Paused"],
    });
  });

  it("retires the person's own word they correct, beside which a many-value correction would otherwise stand", async () => {
    const anna = await signedInApi(idp, "user");
    const said = await rememberAs(env, anna.userId, {
      change: crypto.randomUUID(),
      about: { kind: "customer", names: ["Initech"] },
      attribute: "requirement",
      value: "Needs ISO 27001",
      type: "fact",
      statement: "Initech needs ISO 27001",
      quote: "Initech needs ISO 27001",
    });
    const saved = await anna.api.brainMemories.correct({
      wrong: { store: "own", entity: said.entity, memory: said.memory },
      right: "Needs SOC 2",
      change: crypto.randomUUID(),
    });
    const kept = await memoriesAbout(anna.api, {
      store: "own",
      id: said.entity,
    });
    expect(
      kept.map(({ id, value, endedAt }) => ({
        id,
        value,
        ended: endedAt !== null,
      }))
    ).toStrictEqual([
      { id: saved?.memory, value: "Needs SOC 2", ended: false },
      { id: said.memory, value: "Needs ISO 27001", ended: true },
    ]);
  });

  it("answers a retry of a correction with what it saved, confirms it then if it failed before, and refuses its id with other words", async () => {
    const anna = await signedInApi(idp, "user");
    const sales = await teamOf(anna.userId);
    const { cited } = await sourceOf(sales, "Hooli renews");
    const added = await remember(
      sales,
      { kind: "customer", names: ["Hooli"] },
      [statusFrom(cited, "Renewing")]
    );
    const wrong = {
      store: "shared" as const,
      entity: added.entities.c ?? "",
      memory: added.memories[0] ?? "",
    };
    // The first time, the confirmation fails after the correction is saved.
    const failing = withFailingOnce("confirmMemory");
    const change = crypto.randomUUID();
    await expect(
      correctAs(failing, anna.userId, { wrong, right: "Churned", change })
    ).rejects.toThrow(failedCall);
    const retried = await anna.api.brainMemories.correct({
      wrong,
      right: "Churned",
      change,
    });
    const again = await anna.api.brainMemories.correct({
      wrong,
      right: "Churned",
      change,
    });
    const kept = await memoriesAbout(anna.api, {
      store: "own",
      id: retried?.entity ?? "",
    });
    expect({
      again: again?.memory,
      kept: kept.map(({ id, confirmed, endedAt }) => ({
        id,
        confirmed: confirmed?.byYou ?? null,
        ended: endedAt !== null,
      })),
    }).toStrictEqual({
      again: retried?.memory,
      kept: [{ id: retried?.memory, confirmed: true, ended: false }],
    });
    await expect(
      anna.api.brainMemories.correct({ wrong, right: "Paused", change })
    ).rejects.toThrow(
      brainMemoryErrors.create("brain.correction_reused").message
    );
  });

  it("names a corrected shared entity live, as the person may read it now, and keeps no name of it", async () => {
    const anna = await signedInApi(idp, "user");
    const [sales, other] = await Promise.all([teamOf(anna.userId), teamOf()]);
    const old = await sourceOf(sales, "Old");
    const fresh = await sourceOf(sales, "New");
    const first = await remember(
      sales,
      { kind: "customer", names: ["Old Name"] },
      [statusFrom(old.cited, "Renewing")]
    );
    const entity = first.entities.c ?? "";
    const second = await remember(
      sales,
      { kind: "customer", id: entity, names: ["New Name"] },
      [
        {
          ...statusFrom(fresh.cited, "Delft"),
          attribute: "location",
          statement: "In Delft",
        },
      ]
    );
    const wrong = {
      store: "shared" as const,
      entity,
      memory: second.memories[0] ?? "",
    };
    const change = crypto.randomUUID();
    const saved = await anna.api.brainMemories.correct({
      wrong,
      right: "Rotterdam",
      change,
    });
    const own = { store: "own" as const, id: saved?.entity ?? "" };
    const nameOf = async () => {
      const read = await listedAs(anna.api, own);
      return {
        name: read?.name,
        unreadable: read?.unreadable,
        standsFor: read?.standsFor,
      };
    };
    const recalled = async (question: string) => {
      const { pack } = await recallOwnedAs(env, anna.userId, {
        question,
        personal: true,
        only: "memories",
        budget: { tokens: 1800 },
      });
      return pack.memories.map(({ statement }) => statement);
    };
    await expect(recalled("Old Name")).resolves.toContain("Rotterdam");
    const before = await nameOf();
    // The source that gave the earliest name is narrowed away from her.
    const narrow = async (id: string, text: string) =>
      await addSource(env, {
        source: { producer: "upload", id },
        change: crypto.randomUUID(),
        text,
        readers: { kind: "team", teamId: other },
      });
    await narrow(old.id, "Old, for others");
    const narrowed = await nameOf();
    await expect(recalled("Old Name")).resolves.toStrictEqual([]);
    await expect(recalled("New Name")).resolves.toContain("Rotterdam");
    const retried = await anna.api.brainMemories.correct({
      wrong,
      right: "Rotterdam",
      change,
    });
    // And the last one: she may no longer read the shared entity at all.
    await narrow(fresh.id, "New, for others");
    const gone = await nameOf();
    const byName = await recalled("New Name");
    const byValue = await recalled("Rotterdam");
    const held = await personalBrainOf(
      inJurisdiction(env, env.BRAIN_STORE),
      anna.userId
    ).readEntityNames({ entity: own.id, reader: readerOf(anna.userId) });
    expect({
      before,
      narrowed,
      retried,
      gone,
      byName,
      byValue,
      held: held.names,
    }).toStrictEqual({
      before: { name: "Old Name", unreadable: false, standsFor: entity },
      narrowed: { name: "New Name", unreadable: false, standsFor: entity },
      retried: saved,
      gone: { name: null, unreadable: true, standsFor: undefined },
      byName: [],
      byValue: ["Rotterdam"],
      // The shared entity and the memory it corrected, by their ids alone.
      held: [
        { type: "ref", value: `grasp:shared-entity:${entity}` },
        {
          type: "ref",
          value: `grasp:shared-memory:${entity}:${wrong.memory}`,
        },
      ],
    });
  });

  it("names an own entity whose shared one they may not read exactly as one whose shared one there isn't", async () => {
    const anna = await signedInApi(idp, "user");
    const hidden = await teamOf();
    const secret = await sourceOf(hidden, "Secret");
    const kept = await remember(
      hidden,
      { kind: "customer", names: ["Secret"] },
      [statusFrom(secret.cited, "Renewing")]
    );
    // What a correction of each would have left in her own store.
    const standingFor = async (id: string) => {
      const added = await personalBrainOf(
        inJurisdiction(env, env.BRAIN_STORE),
        anna.userId
      ).addMemories({
        change: crypto.randomUUID(),
        access: { kind: "owner", person: anna.userId },
        entities: [
          {
            key: "c",
            kind: "customer",
            identifiers: [{ type: "ref", value: `grasp:shared-entity:${id}` }],
          },
        ],
        memories: [
          {
            about: "c",
            attribute: "status",
            value: "Paused",
            type: "fact",
            statement: "Paused",
            speaker: { kind: "internal", person: anna.userId },
            basis: { kind: "writer", writer: anna.userId },
          },
        ],
      });
      const read = await listedAs(anna.api, {
        store: "own",
        id: added.entities.c ?? "",
      });
      return {
        kind: read?.kind,
        name: read?.name,
        unreadable: read?.unreadable,
        standsFor: read?.standsFor,
      };
    };
    const hiddenOne = await standingFor(kept.entities.c ?? "");
    expect({
      hiddenOne,
      standsFor: hiddenOne.standsFor,
    }).toStrictEqual({
      hiddenOne: await standingFor(crypto.randomUUID()),
      standsFor: undefined,
    });
  });

  it("lists an own entity whose ref only starts as a shared entity's does as one that stands for none", async () => {
    const anna = await signedInApi(idp, "user");
    const added = await personalBrainOf(
      inJurisdiction(env, env.BRAIN_STORE),
      anna.userId
    ).addMemories({
      change: crypto.randomUUID(),
      access: { kind: "owner", person: anna.userId },
      entities: [
        {
          key: "c",
          kind: "customer",
          identifiers: [{ type: "ref", value: "grasp:shared-entity:initech" }],
        },
      ],
      memories: [
        {
          about: "c",
          type: "fact",
          statement: "Initech is paused",
          speaker: { kind: "internal", person: anna.userId },
          basis: { kind: "writer", writer: anna.userId },
        },
      ],
    });
    const read = await listedAs(anna.api, {
      store: "own",
      id: added.entities.c ?? "",
    });
    expect({
      name: read?.name,
      unreadable: read?.unreadable,
      standsFor: read?.standsFor,
    }).toStrictEqual({
      name: null,
      unreadable: false,
      standsFor: undefined,
    });
  });

  it("takes no correction of a relation, as of a memory there isn't", async () => {
    const anna = await signedInApi(idp, "user");
    const sales = await teamOf(anna.userId);
    const { cited } = await sourceOf(sales, "Pat owns Soylent");
    const added = await shared().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group: `team:${sales}` },
      entities: [
        { key: "c", kind: "customer", names: ["Soylent"] },
        { key: "p", kind: "person", names: ["Pat"] },
      ],
      memories: [
        {
          about: "c",
          attribute: "account_owner",
          object: "p",
          type: "fact",
          statement: "Pat owns Soylent",
          speaker: { kind: "system" },
          basis: { kind: "source", ...cited, quote: "Pat owns Soylent" },
        },
      ],
    });
    const correct = async (memory: string) =>
      await anna.api.brainMemories.correct({
        wrong: { store: "shared", entity: added.entities.c ?? "", memory },
        right: "Sam owns it",
        change: crypto.randomUUID(),
      });
    expect([
      await correct(added.memories[0] ?? ""),
      await correct(crypto.randomUUID()),
    ]).toStrictEqual([null, null]);
  });

  it("ends the person's own wrong word in the correction's own save, before a step that fails, and confirms it on a retry, one audit outcome per attempt", async () => {
    const anna = await signedInApi(idp, "user");
    const said = await rememberAs(env, anna.userId, {
      change: crypto.randomUUID(),
      about: { kind: "customer", names: ["Wonka"] },
      attribute: "requirement",
      value: "Needs ISO",
      type: "fact",
      statement: "Wonka needs ISO",
      quote: "Wonka needs ISO",
    });
    const wrong = {
      store: "own" as const,
      entity: said.entity,
      memory: said.memory,
    };
    const change = crypto.randomUUID();
    await expect(
      correctFor(
        withFailingOnce("confirmMemory"),
        {
          person: anna.userId,
          actor: { type: "person", userId: anna.userId },
        },
        { wrong, right: "Needs SOC 2", change }
      )
    ).rejects.toThrow(failedCall);
    // Ended with the save, though the confirmation after it failed.
    const failed = await memoriesAbout(anna.api, {
      store: "own",
      id: said.entity,
    });
    const saved = await anna.api.brainMemories.correct({
      wrong,
      right: "Needs SOC 2",
      change,
    });
    const kept = await memoriesAbout(anna.api, {
      store: "own",
      id: said.entity,
    });
    expect({
      failed: failed.find(({ id }) => id === said.memory)?.endedAt !== null,
      kept: kept.map(({ id, endedAt }) => ({ id, ended: endedAt !== null })),
      audited: await auditedOf(anna.userId, "brain.memory.corrected"),
    }).toStrictEqual({
      failed: true,
      kept: [
        { id: saved?.memory, ended: false },
        { id: said.memory, ended: true },
      ],
      audited: unordered([
        step(said.memory, "attempted"),
        // The save landed before the confirmation failed. Core cannot
        // claim the store refused the change.
        step(said.memory, "unknown"),
        step(said.memory, "attempted"),
        { ...step(said.memory, "done", "done"), saved: saved?.memory },
      ]),
    });
  });

  it("audits a confirmation or correction sent without its argument, refused once the attempt is in the log", async () => {
    const anna = await signedInApi(idp, "user");
    const memories = anna.api.brainMemories;
    // As a client outside TypeScript could call them: with null, or nothing.
    const asks: [
      typeof memories.confirm | typeof memories.correct,
      unknown[],
    ][] = [
      [memories.confirm, [null]],
      [memories.confirm, []],
      [memories.correct, [null]],
      [memories.correct, []],
    ];
    const refusals = await Promise.all(
      asks.map(async ([method, args]) => {
        try {
          const answered: unknown = await Reflect.apply(method, memories, args);
          return answered === null ? "answered null" : "answered";
        } catch (error) {
          return error instanceof Error ? "refused" : "thrown";
        }
      })
    );
    const steps = async (action: string) => {
      const kept = await auditedOf(anna.userId, action);
      return kept.map(({ outcome }) => String(outcome)).toSorted(byCodeUnits);
    };
    expect({
      refusals,
      confirmed: await steps("brain.memory.confirmed"),
      corrected: await steps("brain.memory.corrected"),
    }).toStrictEqual({
      refusals: ["refused", "refused", "refused", "refused"],
      confirmed: ["attempted", "attempted", "refused", "refused"],
      corrected: ["attempted", "attempted", "refused", "refused"],
    });
  });

  it("names the entity with its memories as the person may read it now, and one they may no longer read as one there isn't", async () => {
    const anna = await signedInApi(idp, "user");
    const [sales, other] = await Promise.all([teamOf(anna.userId), teamOf()]);
    const { id, cited } = await sourceOf(sales, "Vandelay renews");
    const added = await remember(
      sales,
      { kind: "customer", names: ["Vandelay"] },
      [statusFrom(cited, "Renewing")]
    );
    const entity = { store: "shared" as const, id: added.entities.c ?? "" };
    const nobody = { store: "shared" as const, id: crypto.randomUUID() };
    const before = await anna.api.brainMemories.memories(entity);
    await addSource(env, {
      source: { producer: "upload", id },
      change: crypto.randomUUID(),
      text: "Vandelay renews, for others",
      readers: { kind: "team", teamId: other },
    });
    expect({
      named: before.entity,
      gone: await anna.api.brainMemories.memories(entity),
      none: await anna.api.brainMemories.memories(nobody),
    }).toStrictEqual({
      named: {
        entity,
        kind: "customer",
        name: "Vandelay",
        unreadable: false,
        borrowed: false,
      },
      gone: { entity: null, memories: [], next: null },
      none: { entity: null, memories: [], next: null },
    });
  });
});
