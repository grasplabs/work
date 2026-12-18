import { brainOf } from "@grasp-os/brain-next/contract";
import type {
  Memory,
  NewEntity,
  NewMemory,
} from "@grasp-os/brain-next/contract";
import type {
  BrainEntityListed,
  BrainShelfEntity,
} from "@grasp-os/shared/brain-memories";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";

import { withheldResult } from "../src/agent.ts";
import { organizationId } from "../src/auth/auth.ts";
import { addSource, eraseSource, recallOwnedAs } from "../src/brain-next.ts";
import { teamMembers, teams } from "../src/db/core/schema.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import {
  brainMemoryRead,
  brainRestingMemoryRead,
} from "../src/history-access.ts";
import type { MemoryPin } from "../src/history-access.ts";
import { chatObjectOf, chatOf, codeStep, says } from "./agent-chat.ts";
import type { WorkspaceStub } from "./agent-chat.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi } from "./sign-in.ts";

// A link the Brain withdraws once the evidence it rested on is erased
// (brain-next links.ts), as core's surfaces show it: one document wrongly
// gives Anna the address of Jan, a known person, so her facts land on his
// card; once that document is erased, she has her own card again, for
// search and for a read as of before the erasure, each as every reader
// may see it. A person's private correction of her fact, made while the
// two were one, named the card it was on: by the memory it corrects, it
// is named by that card no more, nor by hers (its card's other memories
// may be his), yet stays theirs alone, and their Undo works.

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

/** Entity `ref` as `api`'s person's shelf names it, with its first statements, or null. */
const listedAs = async (
  api: Api,
  ref: { store: "own" | "shared"; id: string }
): Promise<
  | (Pick<BrainEntityListed, "name" | "standsFor" | "unreadable"> & {
      preview: string[];
    })
  | null
> => {
  const page = await api.brainMemories.shelf(null, null);
  const found = page.entities.find(
    ({ entity }) => entity.store === ref.store && entity.id === ref.id
  );
  return found === undefined
    ? null
    : {
        name: found.name,
        unreadable: found.unreadable,
        ...(found.standsFor === undefined
          ? {}
          : { standsFor: found.standsFor }),
        preview: found.preview.toSorted(),
      };
};

/**
 * Jan is known by his address; a document the member's team may read
 * wrongly gives Anna that address, so a fact of hers lands on his card,
 * where the member may correct it (`correct`, privately); `recalled`
 * packs what of `note` a search of theirs finds in their own store, which
 * only its card's link to a shared one finds; `split` erases the document.
 */
const joinedByMistake = async (note = "Prefers calls") => {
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
  const pat = `Pat Jansen ${tag}`;
  const elsewhere = await remember(
    sales,
    { names: [pat] },
    {
      statement: `${pat} leads sales`,
      basis: { kind: "writer", writer: "app:crm" },
    }
  );
  // As reported (GRA-1858): her fact is on Jan's card, where the member
  // corrects it, privately, and notes more of the card; and corrects a
  // fact of another card.
  expect(procurement.entity).toBe(known.entity);
  const correct = async (
    entity: string,
    memory: string,
    right: string
  ): Promise<{ memory: string; entity: string }> => {
    const saved = await member.api.brainMemories.correct({
      wrong: { store: "shared", entity, memory },
      right,
      change: crypto.randomUUID(),
    });
    return { memory: saved?.memory ?? "", entity: saved?.entity ?? "" };
  };
  /** What of `note` a search of the member's by `question` packs. */
  const recalled = async (question: string): Promise<string[]> => {
    const { pack } = await recallOwnedAs(env, member.userId, {
      question,
      personal: true,
      only: "memories",
      budget: { tokens: 1800 },
    });
    return pack.memories
      .filter(({ store }) => store === "own")
      .map(({ statement }) => statement)
      .filter((statement) => statement === note);
  };
  /** Erases the mistaken document: her card's id once she has one again. */
  const split = async (): Promise<string> => {
    await eraseSource(env, {
      source: { producer: "upload", id: mistaken.id },
      readers: { kind: "team", teamId: sales },
      reason: "deleted",
    });
    await brainWorkedNow();
    const found = await searched(member.api, anna);
    return found.find(({ store }) => store === "shared")?.id ?? "";
  };
  return {
    member,
    outsider,
    sales,
    others,
    jan,
    anna,
    email,
    known,
    procurement,
    pat,
    elsewhere,
    correct,
    recalled,
    split,
  };
};

/** The pin of `memory` of the shared store (drawn from an upload, if from any), as a recall handed it over with what it rests on. */
const pinOf = (memory: Memory): MemoryPin => ({
  store: "shared",
  memory: memory.id,
  basis: {
    source:
      memory.source === null
        ? null
        : {
            producer: "upload",
            id: memory.source.source.slice("upload:".length),
          },
    writer: memory.writer,
    learnedAt: memory.learnedAt.getTime(),
    speaker: memory.speaker,
    about: memory.about,
    object: memory.object,
  },
});

/** The code run `index` of the chat (never the recall before a question) now rests on `source` too. */
const pinRun = async (
  stub: WorkspaceStub,
  chatId: string,
  index: number,
  source: string
): Promise<void> => {
  await runInDurableObject(chatObjectOf(stub, chatId), (_instance, state) => {
    const [run] = state.storage.sql
      .exec<{ run: string }>(
        "SELECT id AS run FROM code_runs WHERE tool_call_id NOT LIKE 'recall\\_%' ESCAPE '\\' ORDER BY rowid LIMIT 1 OFFSET ?",
        index
      )
      .toArray();
    state.storage.sql.exec(
      "INSERT INTO run_sources (run_id, source_id, withheld_at) VALUES (?, ?, NULL)",
      run?.run ?? "",
      source
    );
  });
};

describe("a link withdrawn once its evidence is erased", () => {
  it("gives Anna her own card again in search, names a private correction of her fact by no card, and reads the past under the card each memory is on now, as each reader may", async () => {
    const {
      member,
      outsider,
      sales,
      others,
      jan,
      anna,
      email,
      known,
      procurement,
      pat,
      elsewhere,
      correct,
      recalled,
      split,
    } = await joinedByMistake();
    const corrected = await correct(
      known.entity,
      procurement.memory,
      `${anna} leads purchasing`
    );
    const noted = await member.api.brainMemories.remember({
      about: { store: "shared", id: known.entity },
      statement: "Prefers calls",
      change: crypto.randomUUID(),
    });
    const other = await correct(
      elsewhere.entity,
      elsewhere.memory,
      `${pat} leads marketing`
    );
    const mine = { store: "own" as const, id: corrected.entity };
    const recalledBefore = await recalled(jan);
    const before = new Date();
    const named = {
      corrected: await listedAs(member.api, mine),
      other: await listedAs(member.api, { store: "own", id: other.entity }),
    };

    const own = await split();
    const found = await searched(member.api, anna);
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

    // Forgotten, and saved again by the page's Undo, by its card's id.
    const forgot = await member.api.brainMemories.forget(corrected.memory);
    const undone = await member.api.brainMemories.remember({
      about: mine,
      statement: `${anna} leads purchasing`,
      change: crypto.randomUUID(),
    });
    const undoneOn = await listedAs(member.api, mine);

    expect({
      named,
      recalled: { before: recalledBefore, after: await recalled(jan) },
      noted: noted?.entity === corrected.entity,
      corrected: await listedAs(member.api, mine),
      other: await listedAs(member.api, { store: "own", id: other.entity }),
      outsiderSees: await listedAs(outsider.api, mine),
      undo: {
        forgot,
        kept: undone?.entity === corrected.entity,
        // Their note stays on the card whatever they forget of it.
        left: undoneOn?.preview,
      },
      searched: found.filter(({ store }) => store === "shared"),
      outsider: await searched(outsider.api, anna),
      past: {
        anna: await past(own, readers.member),
        jan: await past(known.entity, readers.member),
        outsiderAnna: await past(own, readers.outsider),
        outsiderJan: await past(known.entity, readers.outsider),
      },
    }).toStrictEqual({
      named: {
        corrected: {
          name: jan,
          unreadable: false,
          standsFor: known.entity,
          preview: [`${anna} leads purchasing`, "Prefers calls"],
        },
        other: {
          name: pat,
          unreadable: false,
          standsFor: elsewhere.entity,
          preview: [`${pat} leads marketing`],
        },
      },
      // Asked of Jan, their note on the card is with his before; once the
      // card stands for him no more, it is found only by its own words.
      recalled: { before: ["Prefers calls"], after: [] },
      noted: true,
      // What it corrected is on her card now, what it noted may be his:
      // named by neither, its memories still the member's own.
      corrected: {
        name: null,
        unreadable: true,
        preview: [`${anna} leads purchasing`, "Prefers calls"],
      },
      // A correction of another card's fact is named as before.
      other: {
        name: pat,
        unreadable: false,
        standsFor: elsewhere.entity,
        preview: [`${pat} leads marketing`],
      },
      outsiderSees: null,
      undo: {
        forgot: "done",
        kept: true,
        left: [`${anna} leads purchasing`, "Prefers calls"],
      },
      // Her card alone, with her name; never Jan's.
      searched: [{ store: "shared", id: own, name: anna }],
      outsider: [],
      past: {
        anna: [`${anna} leads procurement`],
        jan: [`${jan} is at ${email}`],
        outsiderAnna: [],
        outsiderJan: [],
      },
    });
    expect(own).not.toBe(known.entity);
  });

  it("saves the only correction on a parted card again by the card's id, as the page asks it", async () => {
    const { member, anna, known, procurement, correct, split } =
      await joinedByMistake();
    const corrected = await correct(
      known.entity,
      procurement.memory,
      `${anna} leads purchasing`
    );
    const mine = { store: "own" as const, id: corrected.entity };
    await split();
    const forgot = await member.api.brainMemories.forget(corrected.memory);
    // Unnamed, the page sends no name it showed nor a shared entity.
    const undone = await member.api.brainMemories.remember({
      about: mine,
      statement: `${anna} leads purchasing`,
      change: crypto.randomUUID(),
    });
    expect({
      forgot,
      kept: undone?.entity,
      listed: await listedAs(member.api, mine),
    }).toStrictEqual({
      forgot: "done",
      kept: corrected.entity,
      listed: {
        name: null,
        unreadable: true,
        preview: [`${anna} leads purchasing`],
      },
    });
  });

  it("gives a correction of her fact once parted a card of its own, which no note on Jan's reaches", async () => {
    const { member, jan, anna, known, procurement, correct, recalled, split } =
      await joinedByMistake();
    const corrected = await correct(
      known.entity,
      procurement.memory,
      `${anna} leads purchasing`
    );
    await member.api.brainMemories.remember({
      about: { store: "shared", id: known.entity },
      statement: "Prefers calls",
      change: crypto.randomUUID(),
    });
    const own = await split();
    const again = await correct(
      own,
      procurement.memory,
      `${anna} runs purchasing`
    );
    expect({
      apart: again.entity !== corrected.entity,
      listed: await listedAs(member.api, {
        store: "own",
        id: again.entity,
      }),
      byAnna: await recalled(anna),
      byJan: await recalled(jan),
    }).toStrictEqual({
      apart: true,
      listed: {
        name: anna,
        unreadable: false,
        standsFor: own,
        preview: [`${anna} runs purchasing`],
      },
      byAnna: [],
      // The card that holds it stands for no one now.
      byJan: [],
    });
  });

  it("keeps a private correction named by its card once the writer of the fact it corrected retires it", async () => {
    const { member, sales, jan, anna, known, procurement, correct } =
      await joinedByMistake();
    const corrected = await correct(
      known.entity,
      procurement.memory,
      `${anna} leads purchasing`
    );
    await shared().retireMemory({
      memory: procurement.memory,
      reader: { person: member.userId, groups: [`team:${sales}`] },
      writer: "app:crm",
      change: crypto.randomUUID(),
    });
    await brainWorkedNow();
    await expect(
      listedAs(member.api, { store: "own", id: corrected.entity })
    ).resolves.toStrictEqual({
      name: jan,
      unreadable: false,
      standsFor: known.entity,
      preview: [`${anna} leads purchasing`],
    });
  });

  it("withholds from the model a chat's result that named a memory on the card it was on, once a recount moves its subject or its object, and keeps one whose card stands", async () => {
    const { member, sales, anna, known, procurement, split } =
      await joinedByMistake();
    const sam = `Sam Bakker ${crypto.randomUUID().slice(0, 8)}`;
    const reports = await shared().addMemories({
      change: crypto.randomUUID(),
      access: { kind: "audience", group: `team:${sales}` },
      entities: [
        { key: "s", kind: "person", names: [sam] },
        { key: "m", kind: "person", names: [anna] },
      ],
      memories: [
        {
          about: "s",
          object: "m",
          type: "fact",
          statement: `${sam} reports to ${anna}`,
          speaker: { kind: "system" },
          basis: { kind: "writer", writer: "app:crm" },
        },
      ],
    });
    const reader = { person: member.userId, groups: [`team:${sales}`] };
    /** The pin of `memory` on `entity`'s card, as a recall reads it now. */
    const pinned = async (entity: string, memory: string) => {
      const { memories } = await shared().readMemories({ entity, reader });
      const found = memories.find(({ id }) => id === memory);
      if (found === undefined) {
        throw new Error("Not on the card");
      }
      return pinOf(found);
    };
    const relation = reports.memories[0] ?? "";
    const before = {
      // Her fact on Jan's card, and who Sam reports to: Jan's card.
      subject: await pinned(known.entity, procurement.memory),
      object: await pinned(reports.entities.s ?? "", relation),
      kept: await pinned(known.entity, known.memory),
    };
    const canaries = ["subject", "object", "kept", "now"].map(
      (run) => `CANARY-${run}-${crypto.randomUUID()}`
    );
    const { stub, chat, provider, ask } = await chatOf(
      member.userId,
      ...canaries.flatMap((word) => [
        // Joined as it runs: only its result holds the word, never its code.
        codeStep(`return ${JSON.stringify(word.split("-"))}.join("-");`),
        says("Noted."),
      ]),
      says("Sent before."),
      says("Sent after.")
    );
    for (const _ of canaries) {
      // oxlint-disable-next-line no-await-in-loop -- a question at a time
      await ask("What does the plan say?");
    }
    await pinRun(stub, chat.id, 0, brainMemoryRead(before.subject));
    await pinRun(stub, chat.id, 1, brainRestingMemoryRead(before.object));
    await pinRun(stub, chat.id, 2, brainMemoryRead(before.kept));
    await ask("And before?");
    const sentBefore = JSON.stringify(provider.requests.at(-1)?.body);

    const own = await split();
    // Another pin of the same memory, made after the move: on her card.
    const now = await pinned(reports.entities.s ?? "", relation);
    await pinRun(stub, chat.id, 3, brainMemoryRead(now));
    await ask("And now?");
    const sent = JSON.stringify(provider.requests.at(-1)?.body);

    const shownIn = (body: string) =>
      Object.fromEntries(
        ["subject", "object", "kept", "now"].map((run, at) => [
          run,
          body.includes(canaries[at] ?? ""),
        ])
      );
    expect({
      moved: { object: before.object.basis?.object, now: now.basis?.object },
      before: shownIn(sentBefore),
      after: shownIn(sent),
      withheld: sent.split(withheldResult).length - 1,
    }).toStrictEqual({
      moved: { object: known.entity, now: own },
      before: { subject: true, object: true, kept: true, now: true },
      after: { subject: false, object: false, kept: true, now: true },
      withheld: 2,
    });
  });
});
