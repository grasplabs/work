import { brainOf } from "@grasp-os/brain/contract";
import type { BrainRecordInput } from "@grasp-os/shared/brain-records";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { forModel } from "../src/brain-search.ts";
import {
  coversBrainReads,
  recallAs,
  readSourceVersionAs,
} from "../src/brain.ts";
import { teamMembers } from "../src/db/core/schema.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { answering } from "./chat-env-faults.ts";
import { mockIdp } from "./idp.ts";
import { runClockTask } from "./maintenance.ts";
import { teamsMade } from "./members-teams.ts";
import { openRpc, signedInApi, unique } from "./sign-in.ts";

// A source and its statements can name different audiences. No title,
// private interview details or gap should get around the narrower one.
// A lost add or failed erase must neither duplicate nor revive a fact.
const idp = mockIdp();
const document = (title: string, teamIds: string[] = []) =>
  ({
    type: "source",
    kind: "document",
    id: unique(),
    title,
    teamIds,
    date: "2026-10-10",
  }) as const;
const fact = (sourceId: string, text: string, teamIds: string[] = []) =>
  ({
    type: "statement",
    kind: "rule",
    id: unique(),
    sourceId,
    text,
    teamIds,
  }) as const;

const search = async (person: string, question: string) =>
  await recallAs(env, person, {
    question,
    budget: { tokens: 4000 },
    personal: true,
  });

const failingBrain = async (
  session: string,
  method: "addSource" | "eraseSource"
) => {
  const { core } = await openRpc(session, {
    coreEnv: {
      ...env,
      BRAIN_STORE: answering(
        env.BRAIN_STORE,
        method,
        async () => await Promise.reject(new Error("Store unavailable"))
      ),
    },
  });
  return await core.authenticate().brain;
};

describe("organizational records in Brain search", { timeout: 60_000 }, () => {
  it("uses the intersection of the source and fact audiences for search and pinned reads", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const team = unique();
    await teamsMade({
      teams: [{ id: team, name: "Finance", lead: null }],
      people: [],
    });
    await drizzle(env.DB).insert(teamMembers).values({
      id: crypto.randomUUID(),
      teamId: team,
      userId: member.userId,
      createdAt: new Date(),
    });
    const company = document("Dispatch handbook");
    const otherTeam = unique();
    const scoped = document("Cinnabar manual", [team]);
    const both = document("Sodalite manual", [team, otherTeam]);
    const records: BrainRecordInput[] = [
      company,
      { type: "team", id: team, name: "Finance", sourceId: company.id },
      { type: "team", id: otherTeam, name: "Operations", sourceId: company.id },
      scoped,
      both,
      fact(both.id, "Count heliotrope daily.", [otherTeam]),
      fact(scoped.id, "Check corundum.", [otherTeam]),
      fact(company.id, "Dispatch quartzite daily."),
      fact(scoped.id, "Check amethyst monthly."),
      fact(company.id, "Count garnet weekly.", [team]),
      { type: "tool", id: unique(), sourceId: scoped.id, name: "Zircon" },
    ];
    await admin.api.brain.addRecords(records);
    const pack = await search(member.userId, "amethyst");
    const [item] = pack.items;
    if (!item) {
      throw new Error("Missing team fact");
    }
    const citation: unknown = expect.stringMatching(/^record:/u);
    expect(forModel(pack, new Set()).evidence).toMatchObject([
      {
        source: citation,
        text: "Cinnabar manual\nCheck amethyst monthly.",
      },
    ]);
    const pins = [
      { source: item.source, version: item.version, personal: true },
    ];
    expect({
      team: await coversBrainReads(env, member.userId, [team], pins, []),
      company: await coversBrainReads(env, member.userId, [], pins, []),
    }).toStrictEqual({ team: true, company: false });
    const publicFact = await search(admin.userId, "quartzite");
    const denied = await search(
      admin.userId,
      "amethyst cinnabar garnet zircon sodalite"
    );
    const allowed = await search(
      member.userId,
      "garnet zircon sodalite heliotrope corundum"
    );
    expect(publicFact.items[0]?.text).toContain("Dispatch handbook");
    expect(denied.items).toHaveLength(0);
    expect(allowed.items.map(({ text }) => text).toSorted()).toStrictEqual([
      "Cinnabar manual\nTool: Zircon",
      "Dispatch handbook\nCount garnet weekly.",
      "Sodalite manual",
    ]);
  });

  it("keeps conversations, roles, collection details and gaps out of search", async () => {
    const admin = await signedInApi(idp, "admin");
    const source = document("Ordering guide");
    const interview = { ...document("Malachite"), kind: "interview" } as const;
    await admin.api.brain.addRecords([
      { ...source, who: "Sapphire", how: "Emerald" },
      interview,
      fact(interview.id, "Topaz"),
      {
        type: "gap",
        id: unique(),
        sourceId: source.id,
        question: "Azurite?",
        owner: "Director",
        about: [],
      },
    ]);
    const privateFacts = await search(
      admin.userId,
      "malachite sapphire emerald topaz azurite"
    );
    expect(privateFacts.items).toHaveLength(0);
  });

  it("retries a failed addition and appends facts without duplicating a replay", async () => {
    const admin = await signedInApi(idp, "admin");
    const source = document("Dispatch guide");
    const first = fact(source.id, "Wrap peridot separately.");
    const second = fact(source.id, "Declare opal exports.");
    const failing = await failingBrain(admin.session, "addSource");
    await failing.addRecords([source, first]);
    const before = await search(admin.userId, "peridot");
    expect(before.items).toHaveLength(0);
    await runClockTask("brain.record_forgets");
    const after = await search(admin.userId, "peridot");
    expect(after.items).toHaveLength(1);
    await admin.api.brain.addRecords([second]);
    await admin.api.brain.addRecords([source, first, second]);
    const replayed = await search(admin.userId, "peridot opal");
    expect(
      replayed.items.map(({ text, version }) => ({ text, version }))
    ).toMatchObject(
      expect.arrayContaining([
        { text: "Dispatch guide\nWrap peridot separately.", version: 1 },
        { text: "Dispatch guide\nDeclare opal exports.", version: 1 },
      ])
    );
    expect(replayed.items).toHaveLength(2);
  });

  it("keeps a late add invisible when its source closes before acknowledgement", async () => {
    const admin = await signedInApi(idp, "admin");
    const source = document("Shipping guide");
    const statement = fact(source.id, "Track beryl parcels.");
    await admin.api.brain.addRecords([source]);
    const unavailable = await failingBrain(admin.session, "eraseSource");
    const { core } = await openRpc(admin.session, {
      coreEnv: {
        ...env,
        BRAIN_STORE: answering(
          env.BRAIN_STORE,
          "addSource",
          async (add, ...args) => {
            const result = await add(...args);
            await unavailable.forget({ source: source.id });
            return result;
          }
        ),
      },
    });
    await core.authenticate().brain.addRecords([statement]);
    const during = await search(admin.userId, "beryl");
    expect(during.items).toHaveLength(0);
    await runClockTask("brain.record_forgets");
    const replay = await admin.api.brain.addRecords([source, statement]);
    const after = await search(admin.userId, "beryl");
    expect({ replay, items: after.items }).toStrictEqual({
      replay: { added: 0, unchanged: 2 },
      items: [],
    });
  });

  it.each(["statement", "source"] as const)(
    "hides a forgotten %s until the store can close its key for good",
    async (kind) => {
      const admin = await signedInApi(idp, "admin");
      const source = document("Customs handbook");
      const first = fact(source.id, "Pack chalcedony separately.");
      const mineral = kind === "source" ? "obsidian" : "tourmaline";
      const second = fact(source.id, `Log ${mineral} exports.`);
      const records = [source, first, second];
      await admin.api.brain.addRecords(records);
      const found = await search(admin.userId, "chalcedony");
      const [item] = found.items;
      if (!item) {
        throw new Error("Missing company fact");
      }
      const store = brainOf(inJurisdiction(env, env.BRAIN_STORE));
      const key = forModel(found, new Set()).evidence[0]?.source ?? "";
      const unavailable = await failingBrain(admin.session, "eraseSource");
      await unavailable.forget(
        kind === "source" ? { source: source.id } : { statements: [first.id] }
      );
      const during = await search(admin.userId, "chalcedony");
      expect({
        state: await store.keyState(key),
        search: during.items,
        version: await readSourceVersionAs(env, admin.userId, {
          source: item.source,
          version: item.version,
        }),
      }).toStrictEqual({ state: "held", search: [], version: null });
      await runClockTask("brain.record_forgets");
      await expect(store.keyState(key)).resolves.toBe("erased");
      await expect(admin.api.brain.addRecords(records)).resolves.toStrictEqual({
        added: 0,
        unchanged: 3,
      });
      const replayed = await search(admin.userId, "chalcedony");
      const sibling = await search(admin.userId, mineral);
      expect(replayed.items).toHaveLength(0);
      expect(sibling.items).toHaveLength(kind === "source" ? 0 : 1);
    }
  );
});
