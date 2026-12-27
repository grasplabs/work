import { brainOf, personalBrainOf } from "@grasp-os/brain/contract";
import type {
  BrainEntityListed,
  BrainMemoryPageNext,
  BrainMemoryShown,
  BrainShare,
  BrainStoreCursor,
} from "@grasp-os/shared/brain-memories";
import { brainMemoryErrors } from "@grasp-os/shared/brain-memories";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";

import { organizationId } from "../src/auth/membership-sql.ts";
import { recallAs, rememberAs, unpublishAs } from "../src/brain/index.ts";
import type { Remembered } from "../src/brain/index.ts";
import { teamMembers, teams } from "../src/db/core/schema.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import { mockIdp } from "./idp.ts";
import { eventsOf } from "./model-rules.ts";
import { signedInApi, signedInWithRole } from "./sign-in.ts";

type Api = Awaited<ReturnType<typeof signedInApi>>["api"];

// Sharing a memory (GRA-1815), through core's RPC (`session.brainMemories`)
// into the Brain's stores: a person shares a fact of their own store with
// a team they are in or the company, as a new memory in their own word in
// the shared store. Its group reads it, nobody else does, and their own
// memory stays theirs alone. What isn't theirs to share, or no longer says
// what they were shown, answers alike; nothing about a person, or about
// what has no name, is shared; a time-bound fact ends for its readers when
// it ends for them; a share is audited with ids alone, and its writer can
// list it and take it back, also once out of its team, which keeps it as
// history for those who may read it. The permission harness
// (brain-surfaces/, brain-leaks.test.ts) probes every method
// with markers.

const idp = mockIdp();

let fillerOnce: Promise<string> | undefined;

/** A member who only fills teams, the same for the file. */
const filler = async (): Promise<string> => {
  fillerOnce ??= (async () => {
    const { userId } = await signedInWithRole(idp, "user");
    return userId;
  })();
  return await fillerOnce;
};

/** A new team with exactly `members`; its id. */
const exactTeamOf = async (...members: string[]): Promise<string> => {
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

/**
 * A new team with `members` and one more (`filler`), large enough to
 * share with when two are given; its id.
 */
const teamOf = async (...members: string[]): Promise<string> =>
  await exactTeamOf(...members, await filler());

/** Every entity of `kind` on `api`'s person's shelf, every page followed. */
const allEntities = async (
  api: Api,
  kind: "customer" | "person" = "customer"
) => {
  const entities: BrainEntityListed[] = [];
  let next: BrainMemoryPageNext | null = null;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    const page = await api.brainMemories.shelf(null, next);
    entities.push(...page.entities.filter((each) => each.kind === kind));
    ({ next } = page);
  } while (next !== null);
  return entities;
};

/** Every memory about `entity` `api`'s person may read, history included. */
const memoriesAbout = async (
  api: Api,
  entity: { store: "own" | "shared"; id: string }
) => {
  const memories: BrainMemoryShown[] = [];
  let next: BrainStoreCursor | null = null;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    const page = await api.brainMemories.memories(entity, next);
    memories.push(...page.memories);
    ({ next } = page);
  } while (next !== null);
  return memories;
};

/** The entities named `name` of those `api`'s person may see, by store. */
const named = async (api: Api, name: string) => {
  const entities = await allEntities(api);
  return entities.filter((entity) => entity.name === name);
};

/** Of the memories about `entity` `api`'s person may read, each id and whether it ended. */
const endedOf = async (
  api: Api,
  entity: { store: "own" | "shared"; id: string }
) => {
  const memories = await memoriesAbout(api, entity);
  return memories.map(({ id, endedAt }) => ({ id, ended: endedAt !== null }));
};

/** A name nothing else holds: two words, as a link by name takes. */
const nameOf = (prefix: string): string =>
  `${prefix} ${crypto.randomUUID().slice(0, 8)}`;

/**
 * Saves `remembered` as `personId`'s own word, in their own store, and
 * what the page shows of it there: the memory, the entity and its name.
 */
const ownMemory = async (
  api: Api,
  personId: string,
  remembered: Omit<Remembered, "change">
) => {
  const saved = await rememberAs(env, personId, {
    change: crypto.randomUUID(),
    ...remembered,
  });
  const entity = { store: "own" as const, id: saved.entity };
  const memories = await memoriesAbout(api, entity);
  const shown = memories.find(({ id }) => id === saved.memory);
  if (shown === undefined) {
    throw new Error("The page shows no memory saved");
  }
  return { saved, entity, shown };
};

/** A share of `shown`, about `about`, with `audience`, as the page sends it. */
const shareOf = (
  shown: BrainMemoryShown,
  about: string,
  audience: BrainShare["audience"]
): BrainShare => ({
  memory: { entity: shown.about, memory: shown.id },
  shown: {
    about,
    attribute: shown.attribute,
    type: shown.type,
    value: shown.value,
    statement: shown.statement,
    validFrom: shown.validFrom,
    validUntil: shown.validUntil,
  },
  audience,
  change: crypto.randomUUID(),
});

/** Takes `userId` out of team `teamId`. */
const leave = async (teamId: string, userId: string): Promise<void> => {
  await drizzle(env.DB)
    .delete(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)));
};

/** Whether `userId`'s recall as their teams hands over memory `memory` for `question`. */
const recalls = async (
  userId: string,
  question: string,
  memory: string
): Promise<boolean> => {
  const { memories } = await recallAs(env, userId, {
    personal: false,
    question,
    budget: { tokens: 4000 },
  });
  return memories.some((each) => each.memory === memory);
};

/** A customer's renewal the person says, with the words they said it in. */
const renewal = (name: string, quote: string) => ({
  about: { kind: "customer" as const, names: [name] },
  attribute: "status" as const,
  value: "Renewing",
  type: "fact" as const,
  statement: `${name} renews in March`,
  quote,
});

/** What the audit log holds of `userId`'s `action`s, each event's detail, in no order. */
const auditedOf = async (userId: string, action: string) => {
  const events = await eventsOf({ type: "person", userId });
  return events
    .filter((event) => event.action === action)
    .map(({ detail }) => detail)
    .toSorted((one, two) =>
      String(one?.outcome).localeCompare(String(two?.outcome))
    );
};

describe("sharing a memory of a person's own", () => {
  it("shares it with a team of theirs as a new memory in their word: the team reads it, nobody else does, and theirs stays theirs alone", async () => {
    const [anna, ben, carl] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
      signedInApi(idp, "admin"),
    ]);
    const sales = await teamOf(anna.userId, ben.userId);
    const name = nameOf("Acme");
    const quote = `what Anna said in her chat ${crypto.randomUUID()}`;
    const { entity, shown } = await ownMemory(
      anna.api,
      anna.userId,
      renewal(name, quote)
    );
    const carlBefore = await allEntities(carl.api);
    const share = shareOf(shown, name, { team: sales });

    const shared = await anna.api.brainMemories.publish(share);
    if (shared === null) {
      throw new Error("Shared nothing");
    }
    const copy = { store: "shared" as const, id: shared.entity };
    const bens = await memoriesAbout(ben.api, copy);
    const [annaSees, annasCopy, annasOwn] = await Promise.all([
      named(anna.api, name),
      memoriesAbout(anna.api, copy),
      memoriesAbout(anna.api, entity),
    ]);
    expect({
      // Ben, in the team, sees the shared entity and its one memory.
      benSees: await named(ben.api, name),
      bens: bens.map(
        ({ id, statement, value, quote: said, source, yours, endedAt }) => ({
          id,
          statement,
          value,
          said,
          source,
          yours,
          ended: endedAt !== null,
        })
      ),
      // Anna sees hers as her own word; her own memory is unchanged.
      annaSees: annaSees.map((each) => each.entity),
      annasCopy: annasCopy.map(({ id, yours }) => ({ id, yours })),
      annasOwn: annasOwn.map(({ id, quote: said, endedAt }) => ({
        id,
        said,
        ended: endedAt !== null,
      })),
      // Nobody else reads her own memory, and Carl, outside the team,
      // reads what he read before.
      benOwn: await ben.api.brainMemories.memories(entity),
      carlAfter: await allEntities(carl.api),
      carlCopy: await carl.api.brainMemories.memories(copy),
    }).toStrictEqual({
      benSees: [
        {
          entity: copy,
          kind: "customer",
          name,
          unreadable: false,
          borrowed: false,
          you: false,
          count: 1,
          more: false,
          preview: [shown.statement],
          contested: false,
        },
      ],
      bens: [
        {
          id: shared.memory,
          statement: shown.statement,
          value: "Renewing",
          // Her quote, her chat's words, is never copied.
          said: null,
          source: null,
          yours: false,
          ended: false,
        },
      ],
      annaSees: [entity, copy],
      annasCopy: [{ id: shared.memory, yours: true }],
      annasOwn: [{ id: shown.id, said: quote, ended: false }],
      benOwn: { entity: null, memories: [], next: null },
      carlAfter: carlBefore,
      carlCopy: { entity: null, memories: [], next: null },
    });
    await expect(
      auditedOf(anna.userId, "brain.memory.published")
    ).resolves.toStrictEqual([
      {
        onBehalfOf: anna.userId,
        memory: shown.id,
        change: share.change,
        audience: "team",
        outcome: "attempted",
      },
      {
        onBehalfOf: anna.userId,
        memory: shown.id,
        change: share.change,
        audience: "team",
        team: sales,
        outcome: "done",
        result: "done",
        published: shared.memory,
        entity: shared.entity,
      },
    ]);
  });

  it("shares it with everyone in the company, and answers a retry with what it shared", async () => {
    const [anna, dora] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const name = nameOf("Globex");
    const { shown } = await ownMemory(
      anna.api,
      anna.userId,
      renewal(name, "Globex is renewing, I heard")
    );
    const share = shareOf(shown, name, "company");
    const shared = await anna.api.brainMemories.publish(share);
    const again = await anna.api.brainMemories.publish(share);
    const doras = await named(dora.api, name);
    expect({
      again,
      doras: doras.map(({ entity }) => entity),
    }).toStrictEqual({
      again: shared,
      doras: [{ store: "shared", id: shared?.entity }],
    });
    // The same share's id with another audience is another share's.
    const sales = await teamOf(anna.userId, dora.userId);
    await expect(
      anna.api.brainMemories.publish({ ...share, audience: { team: sales } })
    ).rejects.toThrow(brainMemoryErrors.create("brain.share_reused").message);
    // Repeated, it is one share: one outcome in the audit log.
    const published = await auditedOf(anna.userId, "brain.memory.published");
    const outcomes = published.filter(
      ({ change, outcome }) => change === share.change && outcome === "done"
    );
    expect(outcomes).toHaveLength(1);
  });

  it.each(["customer", "team"] as const)(
    "shares a %s with a shared mailbox",
    async (kind) => {
      const anna = await signedInApi(idp, "user");
      const sales = await teamOf(anna.userId, await filler());
      const name = nameOf("Sales");
      const { entity, shown } = await ownMemory(anna.api, anna.userId, {
        about: {
          kind,
          names: [name],
          identifiers: [{ type: "email", value: "sales@acme.test" }],
        },
        type: "fact",
        statement: "Sales handles renewals",
        quote: "Sales handles renewals",
      });
      const details = await anna.api.brainMemories.memories(entity, null);
      expect(details.entity?.personalIdentifier).toBeUndefined();
      const copy = await anna.api.brainMemories.publish(
        shareOf(shown, name, { team: sales })
      );
      expect(copy?.entity).toBeTypeOf("string");
    }
  );

  it("shares only what the person was shown, of their own, a fact or a decision, alike for what isn't theirs", async () => {
    const [anna, ben] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const sales = await teamOf(anna.userId, ben.userId);
    const name = nameOf("Initech");
    const { shown } = await ownMemory(
      anna.api,
      anna.userId,
      renewal(name, "Initech renews")
    );
    const preference = await ownMemory(anna.api, anna.userId, {
      about: { kind: "customer", names: [name] },
      type: "preference",
      statement: "I like to call Initech on Mondays",
      quote: "I like to call Initech on Mondays",
    });
    const instruction = await ownMemory(anna.api, anna.userId, {
      about: { kind: "customer", names: [name] },
      type: "instruction",
      statement: "Always copy me on Initech mail",
      quote: "Always copy me on Initech mail",
    });
    const forgotten = await ownMemory(anna.api, anna.userId, {
      about: { kind: "customer", names: [name] },
      type: "decision",
      statement: "We drop the Initech discount",
      quote: "We drop the Initech discount",
    });
    await anna.api.brainMemories.forget(forgotten.shown.id);
    // About a person (a colleague), and about something with no name.
    const colleague = await ownMemory(anna.api, anna.userId, {
      about: { kind: "person", names: ["Ben Jansen"] },
      type: "fact",
      statement: "Ben Jansen is leaving in May",
      quote: "Ben Jansen is leaving in May",
    });
    const employee = await ownMemory(anna.api, anna.userId, {
      about: {
        kind: "employee",
        names: ["Sam Lee"],
        identifiers: [{ type: "email", value: "sam@example.test" }],
      },
      type: "fact",
      statement: "Sam Lee leads sales",
      quote: "Sam Lee leads sales",
    });
    const details = await anna.api.brainMemories.memories(
      employee.entity,
      null
    );
    expect(details.entity?.personalIdentifier).toBeTruthy();
    const contact = await ownMemory(anna.api, anna.userId, {
      about: {
        kind: "customer",
        names: ["Sam Jones"],
        identifiers: [{ type: "ref", value: "grasp:person:sam" }],
      },
      type: "fact",
      statement: "Sam Jones manages billing",
      quote: "Sam Jones manages billing",
    });
    const contactDetails = await anna.api.brainMemories.memories(
      contact.entity,
      null
    );
    expect(contactDetails.entity?.personalIdentifier).toBeTruthy();
    const nameless = await ownMemory(anna.api, anna.userId, {
      about: { kind: "customer" },
      type: "fact",
      statement: "The new customer pays late",
      quote: "The new customer pays late",
    });
    const team = { team: sales };
    const share = shareOf(shown, name, team);
    const answers = await Promise.all([
      // What she was shown differs from what it says now.
      anna.api.brainMemories.publish({
        ...share,
        shown: { ...share.shown, statement: `${name} renews in April` },
      }),
      anna.api.brainMemories.publish({
        ...share,
        shown: { ...share.shown, value: "Churned" },
      }),
      anna.api.brainMemories.publish({
        ...share,
        shown: { ...share.shown, about: "Someone else" },
      }),
      anna.api.brainMemories.publish({
        ...share,
        shown: { ...share.shown, attribute: "location" },
      }),
      anna.api.brainMemories.publish({
        ...share,
        shown: { ...share.shown, type: "decision" },
      }),
      // Of a kind never shared, or no longer current.
      anna.api.brainMemories.publish(shareOf(preference.shown, name, team)),
      anna.api.brainMemories.publish(shareOf(instruction.shown, name, team)),
      anna.api.brainMemories.publish(shareOf(forgotten.shown, name, team)),
      anna.api.brainMemories.publish(
        shareOf(colleague.shown, "Ben Jansen", team)
      ),
      anna.api.brainMemories.publish(shareOf(employee.shown, "Sam Lee", team)),
      anna.api.brainMemories.publish(shareOf(contact.shown, "Sam Jones", team)),
      anna.api.brainMemories.publish(shareOf(nameless.shown, "", team)),
      // Hers, asked by Ben, and one nobody saved.
      ben.api.brainMemories.publish(share),
      anna.api.brainMemories.publish({
        ...share,
        memory: { ...share.memory, memory: crypto.randomUUID() },
      }),
    ]);
    expect({
      answers,
      // Nothing reached the team.
      bens: await named(ben.api, name),
    }).toStrictEqual({ answers: answers.map(() => null), bens: [] });
  });

  it("ends the copy when the original ends, and shares a time-bound fact only as shown with its dates", async () => {
    const [anna, ben] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const sales = await teamOf(anna.userId, ben.userId);
    const name = nameOf("Stark");
    const until = new Date(Date.now() + 86_400_000);
    // Drawn as a chat's extraction draws it: true until a day from now.
    const own = await personalBrainOf(
      inJurisdiction(env, env.BRAIN_STORE),
      anna.userId
    ).addMemories({
      change: crypto.randomUUID(),
      access: { kind: "owner", person: anna.userId },
      entities: [{ key: "c", kind: "customer", names: [name] }],
      memories: [
        {
          about: "c",
          attribute: "status",
          value: "Paused",
          type: "fact",
          statement: `${name} is paused until tomorrow`,
          validUntil: until,
          speaker: { kind: "internal", person: anna.userId },
          basis: { kind: "writer", writer: anna.userId },
        },
      ],
    });
    const entity = { store: "own" as const, id: own.entities.c ?? "" };
    const [shown] = await memoriesAbout(anna.api, entity);
    if (shown === undefined) {
      throw new Error("The page shows no memory");
    }
    const share = shareOf(shown, name, { team: sales });
    const withoutEnd = await anna.api.brainMemories.publish({
      ...share,
      shown: { ...share.shown, validUntil: null },
    });
    // A start date shown that it doesn't have is not what it says.
    const withStart = await anna.api.brainMemories.publish({
      ...share,
      shown: { ...share.shown, validFrom: new Date(0).toISOString() },
    });
    const shared = await anna.api.brainMemories.publish(share);
    if (shared === null) {
      throw new Error("Shared nothing");
    }
    const bensReader = {
      person: ben.userId,
      groups: [`team:${sales}`, "company"],
    };
    const store = brainOf(inJurisdiction(env, env.BRAIN_STORE));
    const currentAt = async (asOf?: Date) => {
      const { memories } = await store.readMemories({
        entity: shared.entity,
        reader: bensReader,
        ...(asOf === undefined ? {} : { asOf }),
      });
      return memories.map(({ id }) => id);
    };
    expect({
      shownUntil: shown.validUntil,
      withoutEnd,
      withStart,
      now: await currentAt(),
      afterTheEnd: await currentAt(new Date(until.getTime() + 1)),
    }).toStrictEqual({
      shownUntil: until.toISOString(),
      withoutEnd: null,
      withStart: null,
      now: [shared.memory],
      afterTheEnd: [],
    });
  });

  it("lets the person list and take back what they shared once out of its team, showing them nothing of what it says; nobody else can take it back", async () => {
    const [anna, ben, carl] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const sales = await teamOf(anna.userId, ben.userId);
    const name = nameOf("Wayne");
    const { shown } = await ownMemory(
      anna.api,
      anna.userId,
      renewal(name, "Wayne renews")
    );
    const shared = await anna.api.brainMemories.publish(
      shareOf(shown, name, { team: sales })
    );
    if (shared === null) {
      throw new Error("Shared nothing");
    }
    const listedIn = await anna.api.brainMemories.shared();
    const [bensList, carlsList] = await Promise.all([
      ben.api.brainMemories.shared(),
      carl.api.brainMemories.shared(),
    ]);
    const benRecalledIn = await recalls(ben.userId, name, shared.memory);
    await leave(sales, anna.userId);
    const listedOut = await anna.api.brainMemories.shared();
    const others = await Promise.all([
      ben.api.brainMemories.unpublish(shared.memory),
      carl.api.brainMemories.unpublish(shared.memory),
    ]);
    const taken = await anna.api.brainMemories.unpublish(shared.memory);
    const listedAfter = await anna.api.brainMemories.shared();
    const theirs = (page: typeof listedIn) =>
      page.memories.filter(({ id }) => id === shared.memory);
    expect({
      listedIn: theirs(listedIn).map(({ audience, memory }) => ({
        audience,
        statement: memory?.statement,
      })),
      // Nobody else's list holds what she shared.
      othersList: [...theirs(bensList), ...theirs(carlsList)],
      benRecalledIn,
      // Out of the team: its id, audience and time, nothing it says.
      listedOut: theirs(listedOut).map(({ audience, memory }) => ({
        audience,
        memory,
      })),
      saysNothing: JSON.stringify(listedOut).includes(name),
      others,
      taken,
      listedAfter: theirs(listedAfter),
      benRecalledAfter: await recalls(ben.userId, name, shared.memory),
    }).toStrictEqual({
      listedIn: [{ audience: { team: sales }, statement: shown.statement }],
      othersList: [],
      benRecalledIn: true,
      listedOut: [{ audience: { team: sales }, memory: null }],
      saysNothing: false,
      others: ["nothing", "nothing"],
      taken: "done",
      listedAfter: [],
      benRecalledAfter: false,
    });
  });

  it("answers a replay of a share taken back since as taken back, never as shared", async () => {
    const anna = await signedInApi(idp, "user");
    const name = nameOf("Tyrell");
    const { shown } = await ownMemory(
      anna.api,
      anna.userId,
      renewal(name, "Tyrell renews")
    );
    const share = shareOf(shown, name, "company");
    const shared = await anna.api.brainMemories.publish(share);
    await anna.api.brainMemories.unpublish(shared?.memory ?? "");
    await expect(anna.api.brainMemories.publish(share)).rejects.toThrow(
      brainMemoryErrors.create("brain.share_taken_back").message
    );
  });

  it("refuses a team the person isn't in, alike whether it exists", async () => {
    const anna = await signedInApi(idp, "user");
    const theirs = await teamOf();
    const name = nameOf("Hooli");
    const { shown } = await ownMemory(
      anna.api,
      anna.userId,
      renewal(name, "Hooli renews")
    );
    const refused = brainMemoryErrors.create("brain.audience_not_yours");
    await expect(
      anna.api.brainMemories.publish(shareOf(shown, name, { team: theirs }))
    ).rejects.toThrow(refused.message);
    await expect(
      anna.api.brainMemories.publish(
        shareOf(shown, name, { team: crypto.randomUUID() })
      )
    ).rejects.toThrow(refused.message);
    // The log names no team she isn't in.
    const kept = await auditedOf(anna.userId, "brain.memory.published");
    expect(kept.map((detail) => detail?.team)).toStrictEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("takes a shared memory back: current for nobody, kept as history for its team, and only by the one who shared it", async () => {
    const [anna, ben, carl] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const sales = await teamOf(anna.userId, ben.userId);
    const name = nameOf("Umbrella");
    const { entity, shown } = await ownMemory(
      anna.api,
      anna.userId,
      renewal(name, "Umbrella renews")
    );
    const shared = await anna.api.brainMemories.publish(
      shareOf(shown, name, { team: sales })
    );
    if (shared === null) {
      throw new Error("Shared nothing");
    }
    const copy = { store: "shared" as const, id: shared.entity };
    const others = await Promise.all([
      ben.api.brainMemories.unpublish(shared.memory),
      carl.api.brainMemories.unpublish(shared.memory),
      anna.api.brainMemories.unpublish(crypto.randomUUID()),
      // Her own memory is never one she shared.
      anna.api.brainMemories.unpublish(shown.id),
    ]);
    const taken = await anna.api.brainMemories.unpublish(shared.memory);
    const again = await anna.api.brainMemories.unpublish(shared.memory);
    const unpublished = await auditedOf(
      anna.userId,
      "brain.memory.unpublished"
    );
    expect({
      others,
      taken,
      again,
      bens: await endedOf(ben.api, copy),
      annasOwn: await endedOf(anna.api, entity),
      unpublished: unpublished
        .filter((detail) => detail?.memory === shared.memory)
        .map((detail) => [detail?.outcome, detail?.result]),
    }).toStrictEqual({
      others: ["nothing", "nothing", "nothing", "nothing"],
      taken: "done",
      again: "done",
      bens: [{ id: shared.memory, ended: true }],
      annasOwn: [{ id: shown.id, ended: false }],
      // Her take-back and its retry: each an attempt, and one outcome.
      unpublished: [
        ["attempted", undefined],
        ["attempted", undefined],
        ["done", "done"],
      ],
    });
  });

  it("takes a shared memory back while connect can't be reached, for a person with an account of their own connected", async () => {
    const [anna, ben] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const sales = await teamOf(anna.userId, ben.userId);
    const name = nameOf("Umbrella");
    const { shown } = await ownMemory(
      anna.api,
      anna.userId,
      renewal(name, "Umbrella renews")
    );
    const shared = await anna.api.brainMemories.publish(
      shareOf(shown, name, { team: sales })
    );
    if (shared === null) {
      throw new Error("Shared nothing");
    }
    await env.DB.prepare(
      "INSERT INTO personal_accounts (connection_id, user_id) VALUES (?, ?)"
    )
      .bind(crypto.randomUUID(), anna.userId)
      .run();
    const unreachable = new Proxy(env.CONNECT, {
      get: () => () => {
        throw new Error("connect unreachable");
      },
    });

    const taken = await unpublishAs(
      { ...env, CONNECT: unreachable },
      anna.userId,
      shared.memory
    );

    expect(taken).not.toBeNull();
  });

  it("refuses a take-back by someone who is no longer a member", async () => {
    await expect(
      unpublishAs(env, `gone-${crypto.randomUUID()}`, crypto.randomUUID())
    ).rejects.toMatchObject({ code: "permission.person_inactive" });
  });

  it("keeps both company shares when a team's directory distinguishes customers", async () => {
    const [anna, ben] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const sales = await teamOf(ben.userId);
    const name = nameOf("Acme");
    const store = brainOf(inJurisdiction(env, env.BRAIN_STORE));
    const directory = async (group: string) =>
      await store.addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group },
        entities: [
          {
            key: "c",
            kind: "customer",
            names: [name],
            identifiers: [
              { type: "ref", value: `directory:${crypto.randomUUID()}` },
            ],
          },
        ],
        memories: [
          {
            about: "c",
            type: "fact",
            statement: group,
            speaker: { kind: "system" },
            basis: { kind: "writer", writer: crypto.randomUUID() },
          },
        ],
      });
    await directory("company");
    await directory(`team:${sales}`);
    const renewing = await ownMemory(
      anna.api,
      anna.userId,
      renewal(name, "Acme renews")
    );
    const first = await anna.api.brainMemories.publish(
      shareOf(renewing.shown, name, "company")
    );
    const churned = await ownMemory(anna.api, anna.userId, {
      ...renewal(name, "Acme churned"),
      value: "Churned",
      statement: `${name} churned`,
    });
    const latest = await anna.api.brainMemories.publish(
      shareOf(churned.shown, name, "company")
    );
    const ids = [first?.memory ?? "", latest?.memory ?? ""];
    const list = async () => {
      const { memories } = await anna.api.brainMemories.shared();
      return memories.filter(({ id }) => ids.includes(id));
    };
    const current = async () => {
      const cards = await named(ben.api, name);
      const reports = await Promise.all(
        cards
          .filter(({ entity }) => entity.store === "shared")
          .map(async ({ entity }) => await endedOf(ben.api, entity))
      );
      return reports
        .flat()
        .filter(({ id, ended }) => ids.includes(id) && !ended)
        .map(({ id }) => id)
        .toSorted();
    };
    await expect(current()).resolves.toStrictEqual(ids.toSorted());
    const page = await list();
    expect(page.map(({ id }) => id)).toStrictEqual(ids);
    expect(JSON.stringify(page)).not.toContain(sales);
    await expect(
      anna.api.brainMemories.unpublish(latest?.memory ?? "")
    ).resolves.toBe("done");
    const after = await list();
    expect([await current(), after.map(({ id }) => id)]).toStrictEqual([
      [first?.memory],
      [first?.memory],
    ]);
  });

  it("takes back the older copies a newer share of the same fact ended, so taking back the newer brings none back", async () => {
    const [anna, dora] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const name = nameOf("Soylent");
    const renewing = await ownMemory(
      anna.api,
      anna.userId,
      renewal(name, "Soylent renews")
    );
    // The same memory shared twice (two tabs), then a changed one.
    const first = await anna.api.brainMemories.publish(
      shareOf(renewing.shown, name, "company")
    );
    const twice = await anna.api.brainMemories.publish(
      shareOf(renewing.shown, name, "company")
    );
    const churned = await ownMemory(anna.api, anna.userId, {
      ...renewal(name, "Soylent churned"),
      value: "Churned",
      statement: `${name} churned`,
    });
    const newest = await anna.api.brainMemories.publish(
      shareOf(churned.shown, name, "company")
    );
    // A team outside the writer's audience repeats just that name.
    // Its members still see a single customer and the newest status.
    const sales = await teamOf(dora.userId);
    await brainOf(inJurisdiction(env, env.BRAIN_STORE)).addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group: `team:${sales}` },
      entities: [{ key: "c", kind: "customer", names: [name] }],
      memories: [
        {
          about: "c",
          type: "fact",
          statement: "Sales directory",
          speaker: { kind: "system" },
          basis: { kind: "writer", writer: crypto.randomUUID() },
        },
      ],
    });
    const listed = await anna.api.brainMemories.shared();
    const ids = new Set([first?.memory, twice?.memory, newest?.memory]);
    const taken = await anna.api.brainMemories.unpublish(newest?.memory ?? "");
    const after = await anna.api.brainMemories.shared();
    const found = await Promise.all(
      [`${name} renews`, `${name} churned`].map(async (question) => {
        const { memories } = await recallAs(env, dora.userId, {
          personal: false,
          question,
          budget: { tokens: 4000 },
        });
        return memories.filter(({ memory }) => ids.has(memory));
      })
    );
    expect({
      // Only the current copy is listed: the ones it ended are history.
      listed: listed.memories
        .filter(({ id }) => ids.has(id))
        .map(({ id }) => id),
      taken,
      found,
      listedAfter: after.memories.filter(({ id }) => ids.has(id)),
    }).toStrictEqual({
      listed: [newest?.memory],
      taken: "done",
      found: [[], []],
      listedAfter: [],
    });
  });

  it("answers both of two shares of one memory made at once as shared, and audits each as done", async () => {
    const anna = await signedInApi(idp, "user");
    const name = nameOf("Cyberdyne");
    const { shown } = await ownMemory(
      anna.api,
      anna.userId,
      renewal(name, "Cyberdyne renews")
    );
    const shares = [
      shareOf(shown, name, "company"),
      shareOf(shown, name, "company"),
    ];
    const answers = await Promise.all(
      shares.map(async (share) => await anna.api.brainMemories.publish(share))
    );
    const events = await auditedOf(anna.userId, "brain.memory.published");
    const outcomes = events
      .filter(({ outcome }) => outcome !== "attempted")
      .map(({ outcome, result }) => [outcome, result]);
    expect({
      shared: answers.map((answer) => answer !== null),
      outcomes,
    }).toStrictEqual({
      shared: [true, true],
      outcomes: [
        ["done", "done"],
        ["done", "done"],
      ],
    });
  });

  it("shares with no team of two, where the other would know who shared it, and offers only larger teams", async () => {
    const [anna, ben] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const pair = await exactTeamOf(anna.userId, ben.userId);
    const larger = await teamOf(anna.userId, ben.userId);
    const name = nameOf("Gringotts");
    const { shown } = await ownMemory(
      anna.api,
      anna.userId,
      renewal(name, "Gringotts renews")
    );
    const { teams: offered } = await anna.api.brainMemories.shareAudiences();
    await expect(
      anna.api.brainMemories.publish(shareOf(shown, name, { team: pair }))
    ).rejects.toThrow(
      brainMemoryErrors.create("brain.audience_not_yours").message
    );
    expect({
      offered: offered
        .map(({ id }) => id)
        .filter((id) => id === pair || id === larger),
      larger:
        (await anna.api.brainMemories.publish(
          shareOf(shown, name, { team: larger })
        )) !== null,
    }).toStrictEqual({ offered: [larger], larger: true });
  });

  it("shares nothing about an entity named by the shared entity it stands for, to any audience, and still shares one named by the person", async () => {
    const [anna, ben, lena] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const sales = await teamOf(anna.userId, ben.userId);
    const legal = await teamOf(anna.userId, ben.userId, lena.userId);
    const salesName = nameOf("Falconsecret");
    const legalName = nameOf("Acmeplain");
    const store = brainOf(inJurisdiction(env, env.BRAIN_STORE));
    // One shared entity, named one way in a Sales memory and another way
    // in a Legal one: Lena, in Legal alone, reads only the second name.
    const first = await store.addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group: `team:${sales}` },
      entities: [{ key: "c", kind: "customer", names: [salesName] }],
      memories: [
        {
          about: "c",
          attribute: "status",
          value: "Renewing",
          type: "fact",
          statement: `${salesName} is renewing`,
          speaker: { kind: "system" },
          basis: { kind: "writer", writer: `crm-${crypto.randomUUID()}` },
        },
      ],
    });
    await store.addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group: `team:${legal}` },
      reader: { person: null, groups: [`team:${sales}`, `team:${legal}`] },
      entities: [
        {
          key: "c",
          id: first.entities.c,
          kind: "customer",
          names: [legalName],
        },
      ],
      memories: [
        {
          about: "c",
          attribute: "industry",
          value: "Retail",
          type: "fact",
          statement: `${legalName} is in retail`,
          speaker: { kind: "system" },
          basis: { kind: "writer", writer: `crm-${crypto.randomUUID()}` },
        },
      ],
    });
    // Her correction of the Sales memory: her own entity stands for the
    // shared one, and the page names it by the name she reads first.
    const corrected = await anna.api.brainMemories.correct({
      wrong: {
        store: "shared",
        entity: first.entities.c ?? "",
        memory: first.memories[0] ?? "",
      },
      right: "Churned",
      change: crypto.randomUUID(),
    });
    const own = { store: "own" as const, id: corrected?.entity ?? "" };
    const [shown] = await memoriesAbout(anna.api, own);
    if (shown === undefined) {
      throw new Error("The page shows no correction");
    }
    const listed = await named(anna.api, salesName);
    const answers = await Promise.all(
      [{ team: legal }, { team: sales }, "company" as const].map(
        async (audience) =>
          await anna.api.brainMemories.publish(
            shareOf(shown, salesName, audience)
          )
      )
    );
    // A memory on an entity she named herself still shares.
    const plainName = nameOf("Plainco");
    const plain = await ownMemory(
      anna.api,
      anna.userId,
      renewal(plainName, "Plainco renews")
    );
    const plainShared = await anna.api.brainMemories.publish(
      shareOf(plain.shown, plainName, { team: legal })
    );
    expect({
      borrowed: listed
        .filter(({ entity }) => entity.store === "own")
        .map(({ borrowed }) => borrowed),
      answers,
      lenaFindsTheSalesName: await named(lena.api, salesName),
      plainShared: plainShared !== null,
    }).toStrictEqual({
      borrowed: [true],
      answers: [null, null, null],
      lenaFindsTheSalesName: [],
      plainShared: true,
    });
  });

  it("lists no copy whose time is over: it is history", async () => {
    const anna = await signedInApi(idp, "user");
    const name = nameOf("Brief");
    const until = new Date(Date.now() + 60_000);
    const own = await personalBrainOf(
      inJurisdiction(env, env.BRAIN_STORE),
      anna.userId
    ).addMemories({
      change: crypto.randomUUID(),
      access: { kind: "owner", person: anna.userId },
      entities: [{ key: "c", kind: "customer", names: [name] }],
      memories: [
        {
          about: "c",
          attribute: "status",
          value: "Paused",
          type: "fact",
          statement: `${name} is paused for a minute`,
          validUntil: until,
          speaker: { kind: "internal", person: anna.userId },
          basis: { kind: "writer", writer: anna.userId },
        },
      ],
    });
    const [shown] = await memoriesAbout(anna.api, {
      store: "own",
      id: own.entities.c ?? "",
    });
    if (shown === undefined) {
      throw new Error("The page shows no memory");
    }
    const shared = await anna.api.brainMemories.publish(
      shareOf(shown, name, "company")
    );
    const listedOf = async () => {
      const page = await anna.api.brainMemories.shared();
      return page.memories
        .filter(({ id }) => id === shared?.memory)
        .map(({ id }) => id);
    };
    const before = await listedOf();
    // Past its end, by a clock faked in this isolate, which the store
    // shares.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(until.getTime() + 60_000);
    let after: string[];
    try {
      after = await listedOf();
    } finally {
      vi.useRealTimers();
    }
    expect({ before, after }).toStrictEqual({
      before: [shared?.memory],
      after: [],
    });
  });

  it("copies a value with no attribute as the person was shown it", async () => {
    const [anna, dora] = await Promise.all([
      signedInApi(idp, "user"),
      signedInApi(idp, "user"),
    ]);
    const name = nameOf("Valueco");
    const { shown } = await ownMemory(anna.api, anna.userId, {
      about: { kind: "customer", names: [name] },
      value: "Pending",
      type: "fact",
      statement: `${name} is pending a decision`,
      quote: `${name} is pending a decision`,
    });
    const shared = await anna.api.brainMemories.publish(
      shareOf(shown, name, "company")
    );
    const doras = await memoriesAbout(dora.api, {
      store: "shared",
      id: shared?.entity ?? "",
    });
    expect({
      own: { attribute: shown.attribute, value: shown.value },
      copy: doras.map(({ attribute, value, statement }) => ({
        attribute,
        value,
        statement,
      })),
    }).toStrictEqual({
      own: { attribute: null, value: "Pending" },
      copy: [
        {
          attribute: null,
          value: "Pending",
          statement: `${name} is pending a decision`,
        },
      ],
    });
  });
});
