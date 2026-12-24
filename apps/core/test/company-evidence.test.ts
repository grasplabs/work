// A member can see more than a draft may use. A search result can also
// disappear because of ranking, replacement, revocation or a failed read.
// A draft may be deleted on "erased" alone, which only the erasure ledger
// says: never because a reader or the store lacks a source for now. No
// failure may replay text.
import { recallLimit } from "@grasp-os/brain/contract";
import type { NewMemory } from "@grasp-os/brain/contract";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  addSource,
  changeSourceReaders,
  erasePersonShared,
  eraseSource,
  eraseWriter,
  sourceKeyOf,
} from "../src/brain/index.ts";
import type { SourceReaders, SourceRef } from "../src/brain/index.ts";
import {
  checkCompanyEvidence,
  readCompanyEvidence,
  verifyCompanyEvidence,
} from "../src/company-evidence.ts";
import type { Evidence } from "../src/company-evidence.ts";
import { namespaceFailing, storeCallHeld } from "./brain-erasures-failing.ts";
import {
  newSource,
  newTeam,
  ownStoreOf,
  sharedStore,
} from "./brain-leaks-harness.ts";
import { killStore } from "./brain-store-copy.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { mockIdp } from "./idp.ts";
import { withCountedEmbedder } from "./question-embedder.ts";
import { signedInWithRole } from "./sign-in.ts";

const idp = mockIdp();
const everyone = { kind: "everyone" } as const;

const add = async (
  text: string,
  readers: SourceReaders = everyone,
  source: SourceRef = newSource()
) =>
  await addSource(env, { source, readers, text, change: crypto.randomUUID() });

const read = async (id: string, text: string, subject?: string) =>
  await readCompanyEvidence(env, id, text, { subject });

const pinsOf = (evidence: Evidence[]) => evidence.map(({ pin }) => pin);

/** `host`, but no source's text can be read. */
const withoutFiles = (host = env): Env => ({
  ...host,
  BRAIN_STORE: namespaceFailing(host.BRAIN_STORE, "readCurrent", () => true),
});

/** The state told without the text, asked where reading any would fail. */
const verified = async (id: string, evidence: Evidence[], host = env) =>
  await verifyCompanyEvidence(withoutFiles(host), id, pinsOf(evidence));

/** What the whole check says, which the one that reads no text must agree with. */
const check = async (id: string, evidence: Evidence[], host = env) => {
  const checked = await checkCompanyEvidence(host, id, pinsOf(evidence));
  await expect(verified(id, evidence, host)).resolves.toBe(checked.state);
  return checked;
};

const stateOf = async (id: string, evidence: Evidence[]) => {
  const { state } = await check(id, evidence);
  return state;
};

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

  it("finds only what was known at a moment and still stands", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const kept = await add("Rhodonite ships on Monday.");
    const replaced = await add("Rhodonite costs €20.");
    const added = Date.now();
    await vi.waitUntil(() => Date.now() > added);
    const asOf = new Date();
    await vi.waitUntil(() => Date.now() > asOf.getTime());
    await add("Rhodonite costs €25.", everyone, replaced.source);
    await add("Rhodonite comes in blue.");
    const then = await readCompanyEvidence(env, userId, "Rhodonite", {
      asOf,
    });
    expect(then.map(({ text }) => text)).toStrictEqual([
      "Rhodonite ships on Monday.",
    ]);
    expect(then[0]?.pin).toMatchObject({ source: kept });
    await expect(stateOf(userId, then)).resolves.toBe("current");
  });

  it("finds the answer to each question of a long mail, and nothing twice", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const answers = [
      "Early repayment of a mortgage is free up to a tenth of the loan.",
      "A valuation report may be six months old at most.",
      "The notary gets the money on the morning of the transfer.",
      "Building insurance starts on the day the keys are handed over.",
      "A holiday cabin needs a policy of its own.",
    ];
    // More about the first questions than one search returns.
    const others = Array.from(
      { length: 2 * recallLimit },
      (_, index) => `Office ${index}: mortgage, valuation, notary.`
    );
    for (const text of [...others, ...answers]) {
      // oxlint-disable-next-line no-await-in-loop -- one source at a time
      await add(text);
    }
    // Past the end of what one search takes of a question.
    const story = "We looked at many lovely houses together. ".repeat(60);
    const evidence = await read(
      userId,
      `Hello,

How much of the mortgage may we repay early each year? How old may the
valuation report be? When does the notary get the money?

${story}

From which day do we need building insurance? And can our holiday
cabin go on the same policy?

Thanks!`,
      "Buying our house"
    );

    const found = evidence.map(({ text }) => text);
    expect(found).toStrictEqual(expect.arrayContaining(answers));
    expect(new Set(found).size).toBe(found.length);
  });

  it("asks the embedder for one question of a mail at a time, and the whole mail last", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const counted = withCountedEmbedder(env);
    const text = "How old may the report be? When does the notary pay?";

    await readCompanyEvidence(counted.env, userId, text, {
      subject: "House",
    });

    expect({
      asked: counted.asked,
      together: counted.count.together,
    }).toStrictEqual({
      asked: [
        "House\n\nWhen does the notary pay?",
        "House\n\nHow old may the report be?",
        `House\n\n${text}`,
      ],
      together: 1,
    });
  });

  it("distinguishes a read failure from a newer version and permanent erasure", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const source = await add("Tanzanite costs €20.");
    const evidence = await read(userId, "Tanzanite");
    await expect(
      checkCompanyEvidence(withoutFiles(), userId, pinsOf(evidence))
    ).resolves.toStrictEqual({ state: "unavailable", evidence: [] });
    // Whoever needs no text isn't held up by it.
    await expect(verified(userId, evidence)).resolves.toBe("current");
    await add("Tanzanite costs €25.", everyone, source.source);
    await expect(check(userId, evidence)).resolves.toStrictEqual({
      state: "changed",
      evidence: [],
    });
    // "changed" is only said to who may read it, never where that is unknown.
    await expect(
      check(userId, evidence, {
        ...env,
        BRAIN_STORE: namespaceFailing(
          env.BRAIN_STORE,
          "readableVersions",
          () => true
        ),
      })
    ).resolves.toStrictEqual({ state: "unavailable", evidence: [] });
    await eraseSource(env, {
      source: source.source,
      readers: everyone,
      reason: "deleted",
    });
    await expect(check(userId, evidence)).resolves.toStrictEqual({
      state: "erased",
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
      state: "erased",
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
      state: "erased",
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

  it("says whom a fact is about, by a name the company may know, and what a reader can see of it alone", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const unseen = "\u{E0070}\u{E0061}\u{E0079}\u200B";
    await add(`Kunzite price${unseen} list\nKunzite costs${unseen} €30.`);
    await saveStatus(`Kunzite${unseen}`, "Renewing", {
      kind: "writer",
      writer: "crm",
    });
    const known = [
      {
        title: "Kunzite price list",
        text: "Kunzite price list Kunzite costs €30.",
      },
      { about: "Kunzite", text: "Kunzite is Renewing" },
    ];
    const evidence = await read(userId, "Kunzite");
    const nameless = await readCompanyEvidence(
      {
        ...env,
        BRAIN_STORE: namespaceFailing(
          env.BRAIN_STORE,
          "readEntity",
          () => true
        ),
      },
      userId,
      "Kunzite"
    );

    expect(evidence).toMatchObject(known);
    // Read again by its pin: the digest is of the text as it was added.
    await expect(check(userId, evidence)).resolves.toStrictEqual({
      state: "current",
      evidence,
    });
    // A name that can't be read now takes no fact along.
    expect(nameless.map(({ about, text }) => ({ about, text }))).toStrictEqual(
      known.map(({ text }) => ({ about: undefined, text }))
    );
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
    // "changed" leaves a draft readable, so it is never said while the
    // ledger can't tell whether the memory was erased.
    await expect(
      check(userId, fact, {
        ...env,
        BRAIN_STORE: namespaceFailing(env.BRAIN_STORE, "erasedOf", () => true),
      })
    ).resolves.toStrictEqual({ state: "unavailable", evidence: [] });
  });

  it("only withdraws what was narrowed to a team, and calls it erased once it is", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const { source, version } = await add("Euclase is Renewing");
    await saveStatus("Euclase", "Renewing", {
      kind: "source",
      source: sourceKeyOf(source),
      version,
      quote: "Euclase is Renewing",
    });
    const evidence = await read(userId, "Euclase");
    expect(evidence.map(({ pin }) => pin.kind)).toStrictEqual([
      "passage",
      "memory",
    ]);
    const states = async () =>
      await Promise.all(
        evidence.map(async (item) => await stateOf(userId, [item]))
      );
    // What this member's own store erased says nothing of the company's.
    await ownStoreOf(userId).eraseSource({
      source: sourceKeyOf(source),
      reason: "deleted",
    });
    await changeSourceReaders(env, {
      source,
      change: crypto.randomUUID(),
      readers: { kind: "team", teamId: await newTeam(userId) },
    });
    const narrowed = await states();
    await eraseSource(env, { source, readers: everyone, reason: "deleted" });
    expect({ narrowed, erased: await states() }).toStrictEqual({
      narrowed: ["withdrawn", "withdrawn"],
      erased: ["erased", "erased"],
    });
  });

  it("calls a memory erased once who said it, or who its card is about, is erased", async () => {
    const [{ userId }, said] = await Promise.all([
      signedInWithRole(idp, "user"),
      signedInWithRole(idp, "user"),
    ]);
    const email = "anna@example.test";
    await sharedStore().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group: "company" },
      entities: [
        { key: "c", kind: "customer", names: ["Axinite"] },
        {
          key: "p",
          kind: "person",
          names: ["Anna Bixbite"],
          identifiers: [{ type: "email", value: email }],
        },
      ],
      memories: [
        {
          about: "c",
          type: "fact",
          statement: "Axinite is Renewing",
          speaker: { kind: "internal", person: said.userId },
          basis: { kind: "writer", writer: "crm" },
        },
        {
          about: "p",
          type: "fact",
          statement: "Anna Bixbite leads marketing",
          speaker: { kind: "system" },
          basis: { kind: "writer", writer: "crm" },
        },
      ],
    });
    const evidence = [
      ...(await read(userId, "Axinite")),
      ...(await read(userId, "Bixbite")),
    ];
    expect(evidence.map(({ text }) => text)).toStrictEqual([
      "Axinite is Renewing",
      "Anna Bixbite leads marketing",
    ]);
    await erasePersonShared(env, { personId: said.userId, email });
    await expect(
      Promise.all(evidence.map(async (item) => await stateOf(userId, [item])))
    ).resolves.toStrictEqual(["erased", "erased"]);
  });

  it("answers erased for evidence of which the rest couldn't be told", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    await add("Vauxite costs €90.");
    const { source } = await add("Sinhalite costs €95.");
    const kept = await read(userId, "Vauxite");
    const gone = await read(userId, "Sinhalite");
    expect([kept.length, gone.length]).toStrictEqual([1, 1]);
    await eraseSource(env, { source, readers: everyone, reason: "deleted" });
    await expect(
      checkCompanyEvidence(withoutFiles(), userId, pinsOf(kept))
    ).resolves.toMatchObject({ state: "unavailable" });
    await expect(
      checkCompanyEvidence(withoutFiles(), userId, pinsOf([...kept, ...gone]))
    ).resolves.toStrictEqual({ state: "erased", evidence: [] });
    await expect(check(userId, [...kept, ...gone])).resolves.toStrictEqual({
      state: "erased",
      evidence: [],
    });
    // Not being told whether the rest was erased says so of all of it.
    await add("Vauxite costs €99.", everyone, kept[0]?.pin.source?.source);
    await expect(
      check(userId, [...kept, ...gone], {
        ...env,
        BRAIN_STORE: namespaceFailing(env.BRAIN_STORE, "erasedOf", () => true),
      })
    ).resolves.toStrictEqual({ state: "unavailable", evidence: [] });
  });

  it("only withdraws evidence from a member who left, though its source is erased", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const { source } = await add("Phenakite costs €70.");
    const evidence = await read(userId, "Phenakite");
    expect(evidence).toHaveLength(1);
    await env.DB.prepare(
      "UPDATE users SET banned = 1, ban_reason = 'removed', banned_at = ? WHERE id = ?"
    )
      .bind(Date.now(), userId)
      .run();
    const withdrawn = { state: "withdrawn", evidence: [] };
    await expect(check(userId, evidence)).resolves.toStrictEqual(withdrawn);
    await eraseSource(env, { source, readers: everyone, reason: "deleted" });
    await expect(check(userId, evidence)).resolves.toStrictEqual(withdrawn);
  });

  // Last: the work it runs embeds every passage, and recall then finds more
  // than the words asked for.
  it("tells what was erased from what the store lacks, before, during and after a restore", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const writer = `app:${crypto.randomUUID()}`;
    await add("Benitoite costs €60.");
    await saveStatus("Hiddenite", "Renewing", {
      kind: "writer",
      writer: "crm",
    });
    const { source } = await add("Taaffeite costs €80.");
    await saveStatus("Painite", "Renewing", { kind: "writer", writer });
    const evidence = await Promise.all(
      ["Benitoite", "Hiddenite", "Taaffeite", "Painite"].map(
        async (question) => await read(userId, question)
      )
    );
    expect(
      evidence.map((found) => found.map(({ pin }) => pin.kind))
    ).toStrictEqual([["passage"], ["memory"], ["passage"], ["memory"]]);
    const states = async () =>
      await Promise.all(
        evidence.map(async (found) => await stateOf(userId, found))
      );
    await eraseSource(env, { source, readers: everyone, reason: "deleted" });
    await eraseWriter(env, {
      writer,
      reason: "deleted",
      change: crypto.randomUUID(),
    });
    await brainWorkedNow();
    // An erasure ends every export made before it.
    const { id } = await sharedStore().startExport("test");
    await brainWorkedNow();
    const before = await states();
    await runInDurableObject(sharedStore(), async (_instance, state) => {
      await state.storage.deleteAll();
    });
    await killStore();
    const lost = await states();
    await sharedStore().startRestore(id, "test");
    const running = await states();
    // Its work gone, the clock settles the restore as failed.
    await runInDurableObject(sharedStore(), (_instance, state) => {
      state.storage.sql.exec(
        "DELETE FROM work_items WHERE kind = 'brain.restore'"
      );
    });
    await brainWorkedNow();
    const failed = await sharedStore().restoreStatus(id);
    const afterFailure = await states();
    await sharedStore().startRestore(id, "test");
    await brainWorkedNow();
    expect({
      before,
      lost,
      running,
      failed: failed?.state,
      afterFailure,
      restored: await states(),
    }).toStrictEqual({
      before: ["current", "current", "erased", "erased"],
      lost: ["withdrawn", "withdrawn", "erased", "erased"],
      running: Array.from({ length: 4 }, () => "unavailable"),
      failed: "failed",
      afterFailure: ["withdrawn", "withdrawn", "erased", "erased"],
      restored: ["current", "current", "erased", "erased"],
    });
  });
});
