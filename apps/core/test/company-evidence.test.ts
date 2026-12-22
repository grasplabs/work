// A member can see more than a draft may use. A search result can also
// disappear because of ranking, replacement, revocation or a failed read.
// "withdrawn" says what a reader may read now. The erasure ledger alone says
// what was erased for good. No failure may replay text.
import { recallLimit } from "@grasp-os/brain/contract";
import type { NewMemory } from "@grasp-os/brain/contract";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { addSource, eraseSource, sourceKeyOf } from "../src/brain/index.ts";
import type { SourceReaders, SourceRef } from "../src/brain/index.ts";
import {
  checkCompanyEvidence,
  readCompanyEvidence,
} from "../src/company-evidence.ts";
import type { Evidence } from "../src/company-evidence.ts";
import { namespaceFailing, storeCallHeld } from "./brain-erasures-failing.ts";
import { newSource, newTeam, sharedStore } from "./brain-leaks-harness.ts";
import { killStore } from "./brain-store-copy.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { mockIdp } from "./idp.ts";
import { signedInWithRole } from "./sign-in.ts";

const idp = mockIdp();
const everyone = { kind: "everyone" } as const;

const add = async (
  text: string,
  readers: SourceReaders = everyone,
  source: SourceRef = newSource()
) =>
  await addSource(env, { source, readers, text, change: crypto.randomUUID() });

const read = async (id: string, question: string) =>
  await readCompanyEvidence(env, id, question);

const check = async (id: string, evidence: Evidence[], host = env) =>
  await checkCompanyEvidence(
    host,
    id,
    evidence.map(({ pin }) => pin)
  );

const reader = { person: null, groups: ["company"] };
const saveStatus = async (
  name: string,
  value: string,
  basis: NewMemory["basis"],
  id?: string
) =>
  await sharedStore().addMemories({
    reader,
    change: crypto.randomUUID(),
    access: { kind: "audience", group: "company" },
    entities: [
      {
        key: "customer",
        kind: "customer",
        names: [name],
        ...(id === undefined ? {} : { id }),
      },
    ],
    memories: [
      {
        about: "customer",
        type: "fact",
        attribute: "status",
        value,
        statement: `${name} is ${value}`,
        speaker: { kind: "system" },
        basis,
      },
    ],
  });

const statusFromSource = async (value: string, id?: string) => {
  const { source, version } = await add(`Borealis is ${value}`);
  return await saveStatus(
    "Borealis",
    value,
    { kind: "source", source: sourceKeyOf(source), version, quote: value },
    id
  );
};

describe("company evidence", () => {
  it("pins only company passages, independently of a later search's winners", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const teamId = await newTeam(userId);
    await add("Pyrope personal", { kind: "owner", personId: userId });
    await add("Pyrope team", { kind: "team", teamId });
    await add(
      "Pyrope members",
      { kind: "members" },
      { producer: "claim", id: "members" }
    );
    await add(
      "Pyrope drawing",
      { kind: "members" },
      { producer: "drawing", id: "drawing" }
    );
    const source = await add("Pyrope\u2003\n   costs €20.");
    const text = "Pyrope costs €20.";
    const evidence = await read(userId, "pyrope");
    expect(evidence).toMatchObject([
      {
        text,
        pin: {
          kind: "passage",
          source,
          offset: 0,
          length: text.length,
          digest: await sha256Hex(text),
        },
      },
    ]);
    await Promise.all(
      Array.from(
        { length: recallLimit },
        async (_, i) => await add(`Pyrope pyrope ${i}`)
      )
    );
    const reranked = await read(userId, "pyrope");
    expect(reranked).toHaveLength(recallLimit);
    expect(reranked.map((item) => item.text)).not.toContain(text);
    await expect(check(userId, evidence)).resolves.toStrictEqual({
      state: "current",
      evidence,
    });
  });

  it("distinguishes a read failure from a newer version and permanent erasure", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const source = await add("Tanzanite costs €20.");
    const evidence = await read(userId, "Tanzanite");
    await expect(
      check(userId, evidence, {
        ...env,
        BRAIN_STORE: namespaceFailing(
          env.BRAIN_STORE,
          "readCurrent",
          () => true
        ),
      })
    ).resolves.toStrictEqual({ state: "unavailable", evidence: [] });
    await add("Tanzanite costs €25.", everyone, source.source);
    await expect(check(userId, evidence)).resolves.toStrictEqual({
      state: "changed",
      evidence: [],
    });
    await eraseSource(env, {
      source: source.source,
      readers: everyone,
      reason: "deleted",
    });
    await expect(check(userId, evidence)).resolves.toStrictEqual({
      state: "withdrawn",
      evidence: [],
    });
  });

  it("recognizes an erasure between checking the version and reading its text", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const { source } = await add("Tourmaline costs €40.");
    const evidence = await read(userId, "Tourmaline");
    const held = storeCallHeld("readCurrent");
    const checking = check(userId, evidence, held.env);
    await held.reached;
    try {
      await eraseSource(env, { source, readers: everyone, reason: "deleted" });
    } finally {
      held.release();
    }
    await expect(checking).resolves.toStrictEqual({
      state: "withdrawn",
      evidence: [],
    });
  });

  it("settles a passage's outcome after the memories beside it are read", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const { source } = await add("Rubellite costs €50.");
    await saveStatus("Rubellite", "Renewing", {
      kind: "writer",
      writer: "crm",
    });
    const evidence = await read(userId, "Rubellite");
    const memory = evidence.filter(({ pin }) => pin.kind === "memory");
    expect([evidence.length, memory.length]).toStrictEqual([2, 1]);
    // Passages are read before memories.
    const checkHeld = storeCallHeld("readMemories");
    const readHeld = storeCallHeld("readMemories");
    const checking = check(userId, evidence, checkHeld.env);
    const reading = readCompanyEvidence(readHeld.env, userId, "Rubellite");
    await Promise.all([checkHeld.reached, readHeld.reached]);
    try {
      await eraseSource(env, { source, readers: everyone, reason: "deleted" });
    } finally {
      checkHeld.release();
      readHeld.release();
    }
    await expect(checking).resolves.toStrictEqual({
      state: "withdrawn",
      evidence: [],
    });
    await expect(reading).resolves.toStrictEqual(memory);
  });

  it("distinguishes a writer's superseded memory from a retired one", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const basis = { kind: "writer", writer: "crm" } as const;
    const first = await saveStatus("Cygnus", "Renewing", basis);
    const original = await read(userId, "Cygnus");
    expect(original).toMatchObject([
      { pin: { kind: "memory", source: null, memoryId: first.memories[0] } },
    ]);
    const second = await saveStatus(
      "Cygnus",
      "Churned",
      basis,
      first.entities.customer
    );
    await expect(check(userId, original)).resolves.toStrictEqual({
      state: "changed",
      evidence: [],
    });
    const revised = await read(userId, "Cygnus");
    await sharedStore().retireMemory({
      reader,
      writer: basis.writer,
      change: crypto.randomUUID(),
      memory: second.memories[0] ?? "",
    });
    await expect(
      check(userId, [...original, ...revised])
    ).resolves.toStrictEqual({ state: "withdrawn", evidence: [] });
  });

  it("checks each memory's current statement and company-visible dispute", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const first = await statusFromSource("Renewing");
    const before = await read(userId, "Borealis");
    expect(before.map(({ pin }) => [pin.kind, pin.contested])).toStrictEqual([
      ["passage", false],
      ["memory", false],
    ]);
    await statusFromSource("Churned", first.entities.customer);
    await expect(check(userId, before)).resolves.toStrictEqual({
      state: "changed",
      evidence: [],
    });
    const evidence = await read(userId, "Borealis");
    expect(evidence.filter(({ pin }) => pin.contested)).toHaveLength(2);
    await expect(check(userId, evidence)).resolves.toStrictEqual({
      state: "current",
      evidence,
    });
  });

  it("keeps a memory through an edit that still says its quote, and not one that drops it", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const { source, version } = await add("Halite is Renewing");
    await saveStatus("Halite", "Renewing", {
      kind: "source",
      source: sourceKeyOf(source),
      version,
      quote: "Halite is Renewing",
    });
    const evidence = await read(userId, "Halite");
    const memory = evidence.filter(({ pin }) => pin.kind === "memory");
    const passage = evidence.filter(({ pin }) => pin.kind === "passage");
    expect([memory.length, passage.length]).toStrictEqual([1, 1]);
    await add("Halite is Renewing. Call them in May.", everyone, source);
    await expect(check(userId, passage)).resolves.toMatchObject({
      state: "changed",
    });
    await expect(check(userId, memory)).resolves.toStrictEqual({
      state: "current",
      evidence: memory,
    });
    // A fresh question can still rest on it, though its source moved on.
    await expect(read(userId, "Halite")).resolves.toContainEqual(memory[0]);
    await add("Halite left us.", everyone, source);
    await expect(check(userId, memory)).resolves.toMatchObject({
      state: "changed",
    });
  });

  it("asks for a new draft once a memory is on another card than the one it was read on", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const email = "jan@example.test";
    const about = async (
      name: string,
      statement: string,
      basis: NewMemory["basis"],
      identified: boolean
    ) =>
      await sharedStore().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: "company" },
        entities: [
          {
            key: "p",
            kind: "person",
            names: [name],
            ...(identified && {
              identifiers: [{ type: "email" as const, value: email }],
            }),
          },
        ],
        memories: [
          {
            about: "p",
            type: "fact",
            statement,
            speaker: { kind: "system" },
            basis,
          },
        ],
      });
    const quoted = async (name: string) => {
      const { source, version } = await add(`${name} is at ${email}`);
      await about(
        name,
        `${name} is at ${email}`,
        { kind: "source", source: sourceKeyOf(source), version, quote: name },
        true
      );
      return source;
    };
    await quoted("Jan Kyanite");
    const mistaken = await quoted("Anna Spinel");
    await about(
      "Anna Spinel",
      "Anna Spinel leads purchasing",
      { kind: "writer", writer: "crm" },
      false
    );
    const evidence = await read(userId, "Who leads purchasing?");
    const fact = evidence.filter(
      ({ text }) => text === "Anna Spinel leads purchasing"
    );
    expect(fact).toHaveLength(1);
    await expect(check(userId, fact)).resolves.toMatchObject({
      state: "current",
    });
    await eraseSource(env, {
      source: mistaken,
      readers: everyone,
      reason: "deleted",
    });
    await expect(check(userId, fact)).resolves.toStrictEqual({
      state: "changed",
      evidence: [],
    });
  });

  // Last: the work it runs embeds every passage, and recall then finds more
  // than the words asked for.
  it("answers unavailable during a restore from an export, and current after it", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    await add("Benitoite costs €60.");
    const evidence = await read(userId, "Benitoite");
    expect(evidence).toHaveLength(1);
    const { id } = await sharedStore().startExport("test");
    await brainWorkedNow();
    await runInDurableObject(sharedStore(), async (_instance, state) => {
      await state.storage.deleteAll();
    });
    await killStore();
    await expect(sharedStore().startRestore(id, "test")).resolves.toMatchObject(
      { state: "running" }
    );
    await expect(check(userId, evidence)).resolves.toStrictEqual({
      state: "unavailable",
      evidence: [],
    });
    await brainWorkedNow();
    await expect(check(userId, evidence)).resolves.toStrictEqual({
      state: "current",
      evidence,
    });
  });
});
