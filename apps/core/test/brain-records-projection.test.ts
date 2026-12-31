import { brainOf } from "@grasp-os/brain/contract";
import { brainRecordsMaxPerCall } from "@grasp-os/shared/brain-records";
import type { BrainRecordInput } from "@grasp-os/shared/brain-records";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import {
  addSource,
  coversBrainReads,
  erasedForGoodAs,
  eraseSource,
  recallAs,
  readSourceVersionAs,
  sourceKeyOf,
} from "../src/brain/index.ts";
import type { SourceRef } from "../src/brain/index.ts";
import { recordSource, uploadSource } from "../src/brain/origins.ts";
import { recordAccess } from "../src/brain/record-access.ts";
import { forModel } from "../src/brain/search.ts";
import {
  erasedSources,
  readableSources,
  brainVersionRead,
} from "../src/chat/assistant/history-access.ts";
import { chatAgentId } from "../src/chat/assistant/scope.ts";
import { personalWorkspaceId } from "../src/chat/rpc.ts";
import { brainRecords, teamMembers } from "../src/db/core/schema.ts";
import {
  checkCompanyEvidence,
  readCompanyEvidence,
} from "../src/home/company-evidence.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import { answering, withEnv } from "./chat-env-faults.ts";
import { conversationSearch } from "./conversation-search.ts";
import { steppedDb } from "./d1-faults.ts";
import { mockIdp } from "./idp.ts";
import { runClockTask } from "./maintenance.ts";
import { teamsMade } from "./members-teams.ts";
import { openRpc, signedInApi, unique } from "./sign-in.ts";

// A source and its statements can name different audiences. No title,
// private interview details or gap should get around the narrower one.
// A lost add or failed erase must neither duplicate nor revive a fact.
// A chat pin must not keep a withdrawn passage readable while the store
// is unavailable. An unknown key alone is not a permanent erasure.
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

const visibleRosterFacts = async (person: string) => {
  const pack = await search(person, "garnet amethyst zircon opal");
  return pack.items.map(({ text }) => text).toSorted();
};

const recordState = async ({ id }: { id: string }) =>
  await brainOf(inJurisdiction(env, env.BRAIN_STORE)).keyState(
    sourceKeyOf(await recordSource(id))
  );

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

// Even with an all-digit upload ID, each dispatch fits in 21 tokens.
// A record citation alone costs at least 27, even with an all-letter hash.
const uploadOnlyTokens = 24;

const upload = async (source: SourceRef, text: string) => {
  await addSource(env, {
    source,
    change: unique(),
    text,
    readers: { kind: "everyone" },
  });
};

describe("organizational records in Brain search", { timeout: 60_000 }, () => {
  it.each([
    {
      change: "epoch",
      mineral: "cinnabar",
      literalText: "Northbound dispatch",
      resolvedText: "Southbound courier",
      tokens: uploadOnlyTokens,
    },
    {
      change: "withdrawal",
      mineral: "chalcopyrite",
      literalText: "Westbound freight",
      resolvedText: "Eastbound train",
      tokens: uploadOnlyTokens,
    },
    {
      change: "withdrawal",
      mineral: "dolomite",
      literalText: "Overnight delivery",
      resolvedText: "Express shipment",
      tokens: 4000,
    },
  ])(
    "keeps the resolved subject across a shared $change between searches ($tokens tokens)",
    async ({ change, mineral, literalText, resolvedText, tokens }) => {
      const admin = await signedInApi(idp, "admin");
      const documentSource = document("Shipping");
      const rule = fact(documentSource.id, `Ship ${mineral} separately.`);
      const unavailable = await failingBrain(admin.session, "eraseSource");
      const literal = uploadSource(unique());
      const resolved = uploadSource(unique());
      const store = brainOf(inJurisdiction(env, env.BRAIN_STORE));
      let reads = 0;
      const searchEnv = {
        ...env,
        BRAIN_STORE: answering(
          env.BRAIN_STORE,
          "find",
          async (find, request) => {
            const result = await find(request);
            reads += 1;
            if (reads === 2) {
              await (change === "epoch"
                ? store.removeSources({ sources: [sourceKeyOf(literal)] })
                : unavailable.forget({ statements: [rule.id] }));
            }
            return result;
          }
        ),
      };
      const question = `${resolvedText} ${mineral}`;
      const scope = { personal: false, budget: { tokens } };
      try {
        await admin.api.brain.addRecords([documentSource, rule]);
        await upload(literal, literalText);
        await upload(resolved, resolvedText);
        const input = { question: `${literalText} ${mineral}`, ...scope };
        const first = await conversationSearch(env, admin.userId, input);
        // The small pack reports the term as found only through the index.
        expect(first.pack.items.map(({ source }) => source)).toStrictEqual(
          tokens === uploadOnlyTokens
            ? [literal]
            : [literal, await recordSource(rule.id)]
        );
        expect(first.pack.notFound).toStrictEqual([]);
        const { pack } = await conversationSearch(searchEnv, admin.userId, {
          ...input,
          resolved: question,
        });
        expect(pack.items[0]?.source).toStrictEqual(resolved);
        expect(pack.notFound).toStrictEqual(
          change === "withdrawal" ? [mineral] : []
        );
        const fresh = await conversationSearch(env, admin.userId, {
          question,
          ...scope,
        });
        expect(pack).toStrictEqual(fresh.pack);
      } finally {
        await Promise.all([
          admin.api.brain.forget({ source: documentSource.id }),
          store.removeSources({
            sources: [sourceKeyOf(literal), sourceKeyOf(resolved)],
          }),
        ]);
      }
    }
  );

  it("limits staff list facts and tools to their audiences and erases withdrawn keys", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const team = unique();
    await admin.api.onboarding.saveRoster(
      await teamsMade({
        teams: [{ id: team, name: "Finance", lead: null }],
        people: [{ id: "ann", name: "Ann", team, title: "Accountant" }],
      })
    );
    const db = drizzle(env.DB);
    await db.insert(teamMembers).values({
      id: crypto.randomUUID(),
      teamId: team,
      userId: member.userId,
      createdAt: new Date(),
    });
    const roster = "src-roster";
    const statements = [
      fact(roster, "Count garnet weekly."),
      fact(roster, "Check amethyst monthly.", [team]),
    ];
    const tools = [
      { type: "tool", id: unique(), sourceId: roster, name: "Zircon" },
      {
        type: "tool",
        id: unique(),
        sourceId: roster,
        name: "Opal",
        teamIds: [team],
      },
    ] satisfies BrainRecordInput[];
    await admin.api.brain.addRecords([...statements, ...tools]);
    const company = [
      "Staff list\nCount garnet weekly.",
      "Staff list\nTool: Zircon",
    ];
    const restricted = [
      "Staff list\nCheck amethyst monthly.",
      "Staff list\nTool: Opal",
    ];
    await expect(visibleRosterFacts(admin.userId)).resolves.toStrictEqual(
      company
    );
    await expect(visibleRosterFacts(member.userId)).resolves.toStrictEqual(
      [...company, ...restricted].toSorted()
    );

    const unavailable = await failingBrain(admin.session, "eraseSource");
    await unavailable.forget({ statements: statements.map(({ id }) => id) });
    await expect(visibleRosterFacts(member.userId)).resolves.toStrictEqual([
      "Staff list\nTool: Opal",
      "Staff list\nTool: Zircon",
    ]);
    // Only stored sources and statements are forget targets. Exercise
    // the clock directly for roster tools with an erasure already owed.
    await db
      .update(brainRecords)
      .set({ projection: "erase" })
      .where(
        inArray(
          brainRecords.id,
          tools.map(({ id }) => id)
        )
      );
    await runClockTask("brain.record_forgets");
    await expect(visibleRosterFacts(member.userId)).resolves.toStrictEqual([]);
    await expect(
      Promise.all([...statements, ...tools].map(recordState))
    ).resolves.toStrictEqual(["erased", "erased", "erased", "erased"]);
  });

  it("distinguishes a failed standing check from an erasure before record erasure finishes", async () => {
    const admin = await signedInApi(idp, "admin");
    const source = document("Pricing");
    const statement = fact(source.id, "Sapphire costs 25.");
    await admin.api.brain.addRecords([source, statement]);
    const query = "Sapphire";
    const evidence = await readCompanyEvidence(env, admin.userId, query);
    expect(evidence).toHaveLength(1);
    const input = evidence.map(({ pin }) => pin);
    const offline = {
      ...env,
      DB: steppedDb([
        [
          /brain_records/u,
          async () => await Promise.reject(new Error("D1 unavailable")),
        ],
      ]),
    };
    await expect(
      checkCompanyEvidence(offline, admin.userId, input)
    ).resolves.toStrictEqual({ state: "unavailable", evidence: [] });
    // Keep Core's D1 binding live while the shared store fails closed.
    const core = { ...env };
    const stub = inJurisdiction(env, env.BRAIN_STORE).getByName("brain");
    await withEnv({ stub }, { DB: offline.DB }, async () => {
      await expect(
        checkCompanyEvidence(core, admin.userId, input)
      ).resolves.toStrictEqual({ state: "unavailable", evidence: [] });
      await expect(
        checkCompanyEvidence(offline, admin.userId, input)
      ).resolves.toStrictEqual({ state: "unavailable", evidence: [] });
    });
    await expect(
      checkCompanyEvidence(env, admin.userId, input)
    ).resolves.toStrictEqual({
      state: "current",
      evidence,
    });
    const unavailable = await failingBrain(admin.session, "eraseSource");
    await unavailable.forget({ statements: [statement.id] });
    await expect(
      readCompanyEvidence(env, admin.userId, query)
    ).resolves.toStrictEqual([]);
    await expect(
      checkCompanyEvidence(env, admin.userId, input)
    ).resolves.toStrictEqual({ state: "erased", evidence: [] });
  });

  it("settles a record's outcome after its file is read", async () => {
    const admin = await signedInApi(idp, "admin");
    const source = document("Pricing");
    const statement = fact(source.id, "Morganite costs 25.");
    await admin.api.brain.addRecords([source, statement]);
    const evidence = await readCompanyEvidence(env, admin.userId, "Morganite");
    expect(evidence).toHaveLength(1);
    // Holds the file's answer until the record is forgotten.
    const read = Promise.withResolvers<true>();
    const forgotten = Promise.withResolvers<true>();
    const checking = checkCompanyEvidence(
      {
        ...env,
        BRAIN_STORE: answering(
          env.BRAIN_STORE,
          "readCurrent",
          async (own, ...args) => {
            const files = await own(...args);
            read.resolve(true);
            await forgotten.promise;
            return files;
          }
        ),
      },
      admin.userId,
      evidence.map(({ pin }) => pin)
    );
    await read.promise;
    try {
      const failing = await failingBrain(admin.session, "eraseSource");
      await failing.forget({ statements: [statement.id] });
    } finally {
      forgotten.resolve(true);
    }
    await expect(checking).resolves.toStrictEqual({
      state: "erased",
      evidence: [],
    });
  });

  it("never takes a record that waits for the store again as erased evidence", async () => {
    const admin = await signedInApi(idp, "admin");
    const source = document("Pricing");
    const statement = fact(source.id, "Kunzite costs 25.");
    await admin.api.brain.addRecords([source, statement]);
    const evidence = await readCompanyEvidence(env, admin.userId, "Kunzite");
    expect(evidence).toHaveLength(1);
    await drizzle(env.DB)
      .update(brainRecords)
      .set({ projection: "add" })
      .where(eq(brainRecords.id, statement.id));
    await expect(
      checkCompanyEvidence(
        env,
        admin.userId,
        evidence.map(({ pin }) => pin)
      )
    ).resolves.toStrictEqual({ state: "unavailable", evidence: [] });
    // Once the store has it again, the same evidence stands.
    await runClockTask("brain.record_forgets");
    await expect(
      readCompanyEvidence(env, admin.userId, "Kunzite")
    ).resolves.toStrictEqual(evidence);
  });

  it("withholds only records on a failed access check and lets exports retry", async () => {
    const failure = new Error("D1 unavailable");
    const access = recordAccess({
      DB: steppedDb([
        [/brain_records/u, async () => await Promise.reject(failure)],
      ]),
    });
    const keys = ["record:first", "upload:guide", "record:second"];
    await expect(access.withheld(keys)).resolves.toStrictEqual(
      new Set(["record:first", "record:second"])
    );
    await expect(access.withheld(keys, "retry")).rejects.toMatchObject({
      cause: failure,
    });
  });

  it("uses the intersection of the source and fact audiences for search and pinned reads", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const team = unique();
    const otherTeam = unique();
    await teamsMade({
      teams: [
        { id: team, name: "Finance", lead: null },
        { id: otherTeam, name: "Operations", lead: null },
      ],
      people: [],
    });
    await drizzle(env.DB).insert(teamMembers).values({
      id: crypto.randomUUID(),
      teamId: team,
      userId: member.userId,
      createdAt: new Date(),
    });
    const company = document("Dispatch handbook");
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
    expect(forModel(pack).evidence).toMatchObject([
      {
        source: citation,
        text: "Cinnabar manual\nCheck amethyst monthly.",
      },
    ]);
    const ref = { source: item.source, version: item.version };
    const pins = [{ ...ref, personal: true }];
    const scope = {
      personId: member.userId,
      agentId: chatAgentId,
      workspaceId: personalWorkspaceId(member.userId),
      chatId: chatIdSchema.parse(crypto.randomUUID()),
    };
    const pin = brainVersionRead(ref, "person");
    const publicFact = await search(admin.userId, "quartzite");
    const denied = await search(
      admin.userId,
      "amethyst cinnabar garnet zircon sodalite finance operations"
    );
    const allowed = await search(
      member.userId,
      "garnet zircon sodalite heliotrope corundum finance operations"
    );
    expect({
      company: publicFact.items[0]?.text,
      denied: denied.items,
      allowed: allowed.items.map(({ text }) => text).toSorted(),
    }).toStrictEqual({
      company: "Dispatch handbook\nDispatch quartzite daily.",
      denied: [],
      allowed: [
        "Cinnabar manual\nTool: Zircon",
        "Dispatch handbook\nCount garnet weekly.",
        "Dispatch handbook\nTeam: Finance",
        "Sodalite manual",
      ],
    });
    const manual = allowed.items.find(({ text }) => text === both.title);
    if (!manual) {
      throw new Error("Missing multi-team source");
    }
    const multi = [
      { source: manual.source, version: manual.version, personal: true },
    ];
    const pinAccess = async () => {
      const { readable } = await readableSources(env, scope, [pin]);
      const version = await readSourceVersionAs(env, member.userId, ref);
      return {
        version: version?.text ?? null,
        history: readable,
        team: await coversBrainReads(env, member.userId, [team], pins, []),
        company: await coversBrainReads(env, member.userId, [], pins, []),
        multiTeam: await coversBrainReads(
          env,
          member.userId,
          [team],
          multi,
          []
        ),
        multiCompany: await coversBrainReads(env, member.userId, [], multi, []),
      };
    };
    await expect(pinAccess()).resolves.toStrictEqual({
      version: item.text,
      history: new Set([pin]),
      team: true,
      company: false,
      multiTeam: true,
      multiCompany: false,
    });
    await drizzle(env.DB)
      .delete(teamMembers)
      .where(eq(teamMembers.teamId, team));
    await expect(pinAccess()).resolves.toStrictEqual({
      version: null,
      history: new Set(),
      team: false,
      company: false,
      multiTeam: false,
      multiCompany: false,
    });
    const revoked = await search(member.userId, "amethyst finance sodalite");
    await drizzle(env.DB).insert(teamMembers).values({
      id: crypto.randomUUID(),
      teamId: otherTeam,
      userId: member.userId,
      createdAt: new Date(),
    });
    const switched = await search(member.userId, "finance operations sodalite");
    expect({
      revoked: revoked.items,
      switched: switched.items.map(({ text }) => text).toSorted(),
    }).toStrictEqual({
      revoked: [],
      switched: [
        "Dispatch handbook\nTeam: Operations",
        "Sodalite manual",
        "Sodalite manual\nCount heliotrope daily.",
      ],
    });
  });

  it("keeps conversations, roles, collection details and gaps out of search", async () => {
    const admin = await signedInApi(idp, "admin");
    const store = onboardingStore(env);
    await store.saveKickoff(
      {
        transcript: "We run a shipping company.",
        fileName: null,
        reading: { fields: {}, ask: {}, teams: [] },
      },
      { type: "system" },
      await store.purgeMark()
    );
    const kickoff = fact("src-kickoff", "Beryl");
    const source = document("Ordering guide");
    const chat = { ...document("Jasper"), kind: "chat" } as const;
    const interview = { ...document("Malachite"), kind: "interview" } as const;
    await admin.api.brain.addRecords([
      { ...source, who: "Sapphire", how: "Emerald" },
      chat,
      fact(chat.id, "Spinel"),
      interview,
      fact(interview.id, "Topaz"),
      kickoff,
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
      "malachite sapphire emerald topaz azurite jasper spinel beryl"
    );
    expect(privateFacts.items).toHaveLength(0);
    await expect(recordState(kickoff)).resolves.toBe("free");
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

  it("settles unreadable and refused additions so the clock reaches the next page", async () => {
    const admin = await signedInApi(idp, "admin");
    const refused = document("Closed handbook");
    await eraseSource(env, {
      source: await recordSource(refused.id),
      readers: { kind: "none" },
      reason: "deleted",
    });
    const outdated = Array.from(
      { length: brainRecordsMaxPerCall - 1 },
      (_, index) => ({
        type: "vision" as const,
        id: unique(),
        body: index === 0 ? "{" : JSON.stringify({ type: "vision" }),
        addedAt: new Date(),
      })
    );
    const db = drizzle(env.DB);
    const [first, ...rest] = outdated.map((row) =>
      db.insert(brainRecords).values(row)
    );
    if (!first) {
      throw new Error("Expected a page of records");
    }
    await db.batch([first, ...rest]);
    const valid = document("Labradorite guide");
    const failing = await failingBrain(admin.session, "addSource");
    await failing.addRecords([refused, valid]);
    await runClockTask("brain.record_forgets");
    const firstPage = await db
      .select({
        projection: brainRecords.projection,
        key: brainRecords.projectedSource,
      })
      .from(brainRecords)
      .where(
        inArray(brainRecords.id, [...outdated.map(({ id }) => id), refused.id])
      );
    expect(firstPage).toStrictEqual(
      Array.from({ length: brainRecordsMaxPerCall }, () => ({
        projection: null,
        key: null,
      }))
    );
    await runClockTask("brain.record_forgets");
    const found = await search(admin.userId, "labradorite");
    expect(found.items[0]?.text).toBe(valid.title);
  });

  it("settles only erasures during a forget and leaves unrelated additions for the clock", async () => {
    const admin = await signedInApi(idp, "admin");
    const source = document("Aventurine guide");
    const tool = {
      type: "tool",
      id: unique(),
      sourceId: source.id,
      name: "Zircon",
    } as const;
    await admin.api.brain.addRecords([source, tool]);
    await expect(recordState(tool)).resolves.toBe("held");
    const failing = await failingBrain(admin.session, "addSource");
    await failing.addRecords([document("Kyanite manual")]);
    await admin.api.brain.forget({ source: source.id });
    await expect(recordState(tool)).resolves.toBe("erased");
    const before = await search(admin.userId, "aventurine kyanite");
    expect(before.items).toHaveLength(0);
    await runClockTask("brain.record_forgets");
    const after = await search(admin.userId, "kyanite");
    expect(after.items[0]?.text).toBe("Kyanite manual");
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
      const key = forModel(found).evidence[0]?.source ?? "";
      const unavailable = await failingBrain(admin.session, "eraseSource");
      await unavailable.forget(
        kind === "source" ? { source: source.id } : { statements: [first.id] }
      );
      const unknown = await recordSource(unique());
      const erased = async () =>
        await erasedForGoodAs(env, admin.userId, {
          sources: [item.source, unknown],
          memories: [],
        });
      const pin = brainVersionRead(item, "person");
      const gone = { sources: [item.source], memories: [] };
      const during = await search(admin.userId, "chalcedony");
      expect({
        state: await store.keyState(key),
        erased: await erased(),
        history: await erasedSources(env, admin.userId, [pin]),
        search: during.items,
        version: await readSourceVersionAs(env, admin.userId, {
          source: item.source,
          version: item.version,
        }),
      }).toStrictEqual({
        state: "held",
        erased: gone,
        history: new Set([pin]),
        search: [],
        version: null,
      });
      await runClockTask("brain.record_forgets");
      expect({
        state: await store.keyState(key),
        erased: await erased(),
      }).toStrictEqual({ state: "erased", erased: gone });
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
