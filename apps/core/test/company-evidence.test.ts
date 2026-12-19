// A member can see more than a draft may use. A search result can also
// disappear because of ranking, replacement, revocation or a failed read.
// Only withdrawal permits destructive cleanup. No failure may replay text.
import { recallLimit } from "@grasp-os/brain/contract";
import type { NewMemory } from "@grasp-os/brain/contract";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { addSource, eraseSource, sourceKeyOf } from "../src/brain.ts";
import type { SourceReaders, SourceRef } from "../src/brain.ts";
import {
  checkCompanyEvidence,
  readCompanyEvidence,
} from "../src/company-evidence.ts";
import type { Evidence } from "../src/company-evidence.ts";
import { namespaceFailing, storeCallHeld } from "./brain-erasures-failing.ts";
import { newSource, newTeam, sharedStore } from "./brain-leaks-harness.ts";
import { mockIdp } from "./idp.ts";
import { signedInWithRole } from "./sign-in.ts";

const idp = mockIdp();
const nowMs = Date.UTC(2026, 11, 19);
const everyone = { kind: "everyone" } as const;

const add = async (
  text: string,
  readers: SourceReaders = everyone,
  source: SourceRef = newSource()
) =>
  await addSource(env, { source, readers, text, change: crypto.randomUUID() });

const read = async (id: string, question: string) =>
  await readCompanyEvidence(env, id, { question, nowMs });

const check = async (id: string, evidence: Evidence[], host = env) =>
  await checkCompanyEvidence(host, id, {
    pins: evidence.map(({ pin }) => pin),
    nowMs,
  });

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
});
