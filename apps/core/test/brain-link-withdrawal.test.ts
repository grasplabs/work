import { brainOf } from "@grasp-os/brain-next/contract";
import type { NewEntity, NewMemory } from "@grasp-os/brain-next/contract";
import type {
  BrainEntityListed,
  BrainShelfEntity,
} from "@grasp-os/shared/brain-memories";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { organizationId } from "../src/auth/auth.ts";
import { addSource, eraseSource } from "../src/brain-next.ts";
import { teamMembers, teams } from "../src/db/core/schema.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi } from "./sign-in.ts";

// A link the Brain withdraws once the evidence it rested on is erased
// (brain-next forget.ts `withdrawLinks`), as core's surfaces show it: one
// document wrongly gives Anna the address of Jan, a known person, so her
// facts land on his card; once that document is erased, she has her own
// card again, for search, for a person's private correction made while
// the two were one, and for a read as of before the erasure, each as
// every reader may see it.

const idp = mockIdp();

const shared = () => brainOf(inJurisdiction(env, env.BRAIN_STORE));

type Api = Awaited<ReturnType<typeof signedInApi>>["api"];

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

/** A new upload team `teamId` may read, holding `text`: its id and version as the store cites it. */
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

/** Adds `memory` about the person `about`, readable by team `teamId`: the entity's id and the memory's. */
const remember = async (
  teamId: string,
  about: Omit<NewEntity, "key" | "kind">,
  memory: Omit<NewMemory, "about" | "type" | "speaker">
) => {
  const added = await shared().addMemories({
    change: crypto.randomUUID(),
    access: { kind: "audience", group: `team:${teamId}` },
    entities: [{ key: "p", kind: "person", ...about }],
    memories: [
      { ...memory, about: "p", type: "fact", speaker: { kind: "system" } },
    ],
  });
  return { entity: added.entities.p ?? "", memory: added.memories[0] ?? "" };
};

/** Every entity on `api`'s person's shelf matching `search`, every page followed. */
const searched = async (api: Api, search: string) => {
  const entities: BrainShelfEntity[] = [];
  let next: Parameters<Api["brainMemories"]["shelf"]>[1] = null;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    const page = await api.brainMemories.shelf(search, next);
    entities.push(...page.entities);
    ({ next } = page);
  } while (next !== null);
  return entities.map(({ entity, name }) => ({ ...entity, name }));
};

/** Entity `ref` as `api`'s person's shelf names it, or null. */
const listedAs = async (
  api: Api,
  ref: { store: "own" | "shared"; id: string }
): Promise<Pick<BrainEntityListed, "name" | "standsFor"> | null> => {
  const page = await api.brainMemories.shelf(null, null);
  const found = page.entities.find(
    ({ entity }) => entity.store === ref.store && entity.id === ref.id
  );
  return found === undefined
    ? null
    : { name: found.name, standsFor: found.standsFor };
};

describe("a link withdrawn once its evidence is erased", () => {
  it("gives Anna her own card again in search, keeps a private correction on the card it named, and reads the past under the card each memory is on now, as each reader may", async () => {
    const member = await signedInApi(idp, "user");
    const outsider = await signedInApi(idp, "user");
    const sales = await teamOf(member.userId);
    const others = await teamOf(outsider.userId);
    const tag = crypto.randomUUID().slice(0, 8);
    const jan = `Jan de Vries ${tag}`;
    const anna = `Anna Smit ${tag}`;
    const email = `jan-${tag}@example.test`;
    const janDoc = await sourceOf(sales, `${jan} is at ${email}`);
    const mistaken = await sourceOf(sales, `${anna} is at ${email}`);
    const known = await remember(
      sales,
      { names: [jan], identifiers: [{ type: "email", value: email }] },
      {
        statement: `${jan} is at ${email}`,
        basis: { kind: "source", ...janDoc.cited, quote: jan },
      }
    );
    await remember(
      sales,
      { names: [anna], identifiers: [{ type: "email", value: email }] },
      {
        statement: `${anna} is at ${email}`,
        basis: { kind: "source", ...mistaken.cited, quote: anna },
      }
    );
    const procurement = await remember(
      sales,
      { names: [anna] },
      {
        statement: `${anna} leads procurement`,
        basis: { kind: "writer", writer: "app:crm" },
      }
    );
    // As reported (GRA-1858): her fact is on Jan's card, where the member
    // corrects it, privately.
    expect(procurement.entity).toBe(known.entity);
    const saved = await member.api.brainMemories.correct({
      wrong: {
        store: "shared",
        entity: known.entity,
        memory: procurement.memory,
      },
      right: `${anna} leads purchasing`,
      change: crypto.randomUUID(),
    });
    const before = new Date();

    await eraseSource(env, {
      source: { producer: "upload", id: mistaken.id },
      readers: { kind: "team", teamId: sales },
      reason: "deleted",
    });
    await brainWorkedNow();
    const found = await searched(member.api, anna);
    const own = found.find(({ store }) => store === "shared")?.id ?? "";
    // Each as core reads them: their teams' groups, and the company's.
    const readers = {
      member: { person: member.userId, groups: [`team:${sales}`, "company"] },
      outsider: {
        person: outsider.userId,
        groups: [`team:${others}`, "company"],
      },
    };
    /** What `reader` reads of `entity` as of before the erasure. */
    const past = async (
      entity: string,
      reader: (typeof readers)[keyof typeof readers]
    ) => {
      const { memories } = await shared().readMemories({
        entity,
        reader,
        asOf: before,
      });
      return memories.map(({ statement }) => statement);
    };

    expect({
      searched: found.filter(({ store }) => store === "shared"),
      outsider: await searched(outsider.api, anna),
      corrected: await listedAs(member.api, {
        store: "own",
        id: saved?.entity ?? "",
      }),
      past: {
        anna: await past(own, readers.member),
        jan: await past(known.entity, readers.member),
        outsiderAnna: await past(own, readers.outsider),
        outsiderJan: await past(known.entity, readers.outsider),
      },
    }).toStrictEqual({
      // Her card alone, with her name; never Jan's.
      searched: [{ store: "shared", id: own, name: anna }],
      outsider: [],
      // The correction named Jan's card by its id (a shared entity's
      // reference), which stays his: it is named live as his card is now,
      // and found by its own words.
      corrected: { name: jan, standsFor: known.entity },
      past: {
        anna: [`${anna} leads procurement`],
        jan: [`${jan} is at ${email}`],
        outsiderAnna: [],
        outsiderJan: [],
      },
    });
    expect(own).not.toBe(known.entity);
  });
});
