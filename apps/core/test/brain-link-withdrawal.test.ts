import { brainOf, personalBrainOf } from "@grasp-os/brain/contract";
import type { Memory, NewEntity, NewMemory } from "@grasp-os/brain/contract";
import type {
  BrainEntityListed,
  BrainShelfEntity,
} from "@grasp-os/shared/brain-memories";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { withheldResult } from "../src/agent.ts";
import { organizationId } from "../src/auth/auth.ts";
import {
  addSource,
  erasePersonShared,
  eraseSource,
  recalledMemoryPin,
  recallOwnedAs,
  rememberAs,
  startTurnRecallAs,
} from "../src/brain/index.ts";
import type { PinnedMemory } from "../src/brain/index.ts";
import { teamMembers, teams } from "../src/db/core/schema.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import {
  brainReadsFit,
  erasedSources,
  readableSources,
  encodeBrainPin,
} from "../src/history-access.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import {
  chatObjectOf,
  chatOf,
  codeStep,
  says,
  toolStep,
} from "./agent-chat.ts";
import type { WorkspaceStub } from "./agent-chat.ts";
import { copyOfStore, restoreStore } from "./brain-store-copy.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { openedChat } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { embedStatements } from "./meaning-vectors.ts";
import { answeringProvider, recallDecision } from "./model-provider.ts";
import { signedInApi } from "./sign-in.ts";

// A link the Brain withdraws once the evidence it rested on is erased
// (brain identity.ts), as core's surfaces show it: one document wrongly
// gives Anna the address of Jan, a known person, so her facts land on his
// card; once that document is erased, she has her own card again, for
// search and for a read as of before the erasure, each as every reader
// may see it. A person's private correction of her fact, made while the
// two were one, named the card it was on: by the memory it corrects, it
// loses that attribution without moving to her card. A separate note
// about Jan stays with him, and Undo preserves both decisions.
//
// Ways a private card fails, first: one that stands for Jan no more takes
// a later note on him, so it is never found on Jan, or is named his again
// with what it held; a note on Jan reaches a card a correction of Anna's
// made; the memory that made Anna's card with Jan's address, retired,
// leaves her correction of it named Jan, or recalled when asked of him,
// whichever document came first; a retry or an Undo by its card's id
// lands on another card; another reader sees any of it. And a name its
// writer took back (retired, its source removed) joins Anna and Beth
// once the document that joined both to Jan is erased.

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
const joinedByMistake = async (
  note = "Prefers calls",
  department = "procurement"
) => {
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
      statement: `${anna} leads ${department}`,
      basis: { kind: "writer", writer: "app:crm" },
    }
  );
  // A shared tag makes Pat a word hit for Jan. Depending on the UUID's
  // token cost, that unrelated hit can fill the single-result budget.
  const pat = `Pat Jansen separate${tag}`;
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
const pinOf = (memory: Memory): PinnedMemory => ({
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

/** The code run `index` of the chat (never the recall before a question) now rests on `sources` too. */
const pinRun = async (
  stub: WorkspaceStub,
  chatId: string,
  index: number,
  ...sources: string[]
): Promise<void> => {
  await runInDurableObject(chatObjectOf(stub, chatId), (_instance, state) => {
    const [run] = state.storage.sql
      .exec<{ run: string }>(
        "SELECT id AS run FROM code_runs WHERE tool_call_id NOT LIKE 'recall\\_%' ESCAPE '\\' ORDER BY rowid LIMIT 1 OFFSET ?",
        index
      )
      .toArray();
    for (const source of sources) {
      state.storage.sql.exec(
        "INSERT INTO run_sources (run_id, source_id, withheld_at) VALUES (?, ?, NULL)",
        run?.run ?? "",
        source
      );
    }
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
          preview: [`${anna} leads purchasing`],
        },
        other: {
          name: pat,
          unreadable: false,
          standsFor: elsewhere.entity,
          preview: [`${pat} leads marketing`],
        },
      },
      // Their explicit note on Jan is independent of the correction.
      recalled: { before: ["Prefers calls"], after: ["Prefers calls"] },
      noted: false,
      corrected: {
        name: null,
        unreadable: true,
        preview: [`${anna} leads purchasing`],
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
        left: [`${anna} leads purchasing`],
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
      byJan: ["Prefers calls"],
    });
  });

  it("rechecks the same history pins when a link is withdrawn or a writer retires a fact", async () => {
    const { member, sales, procurement, elsewhere, split } =
      await joinedByMistake();
    const personId = member.userId;
    const reader = { person: personId, groups: [`team:${sales}`] };
    const pin = async ({
      entity,
      memory,
    }: {
      entity: string;
      memory: string;
    }) => {
      const { memories } = await shared().readMemories({ reader, entity });
      const found = memories.find(({ id }) => id === memory);
      if (!found) {
        throw new Error("Missing memory");
      }
      return encodeBrainPin({
        kind: "memory",
        reach: "person",
        role: "cited",
        ref: pinOf(found),
      });
    };
    const [linked, stable] = await Promise.all([
      pin(procurement),
      pin(elsewhere),
    ]);
    const cache = {};
    const scope = {
      personId,
      agentId: organizationId,
      workspaceId: personalWorkspaceId(personId),
      chatId: chatIdSchema.parse(crypto.randomUUID()),
    };
    const read = async () => {
      const { readable } = await readableSources(
        env,
        scope,
        [linked, stable],
        cache
      );
      return [readable.has(linked), readable.has(stable)];
    };
    const first = await read();
    const repeated = await read();
    await split();
    const separated = await read();
    await shared().retireMemory({
      memory: elsewhere.memory,
      reader,
      writer: "app:crm",
      change: crypto.randomUUID(),
    });
    expect({ first, repeated, separated, retired: await read() }).toStrictEqual(
      {
        first: [true, true],
        repeated: [true, true],
        separated: [false, true],
        retired: [false, false],
      }
    );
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

  it("withholds from the model a chat's result that named a memory on the card it was on, once its subject or its object resolves differently, and keeps one whose card stands", async () => {
    const { member, sales, anna, known, procurement, split, email } =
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
    await pinRun(
      stub,
      chat.id,
      0,
      encodeBrainPin({
        kind: "memory",
        reach: "person",
        role: "cited",
        ref: before.subject,
      })
    );
    await pinRun(
      stub,
      chat.id,
      1,
      encodeBrainPin({
        kind: "memory",
        reach: "person",
        role: "resting",
        ref: before.object,
      })
    );
    await pinRun(
      stub,
      chat.id,
      2,
      encodeBrainPin({
        kind: "memory",
        reach: "person",
        role: "cited",
        ref: before.kept,
      })
    );
    await ask("And before?");
    const sentBefore = JSON.stringify(provider.requests.at(-1)?.body);

    const own = await split();
    // Another pin of the same memory, made after the move: on her card.
    const now = await pinned(reports.entities.s ?? "", relation);
    await pinRun(
      stub,
      chat.id,
      3,
      encodeBrainPin({
        kind: "memory",
        reach: "person",
        role: "cited",
        ref: now,
      })
    );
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
    // Erasure is permanent. The earlier run used both placements,
    // the last used only Anna's. Reopening must keep that last result.
    await pinRun(
      stub,
      chat.id,
      1,
      encodeBrainPin({
        kind: "memory",
        reach: "person",
        role: "cited",
        ref: now,
      })
    );
    await erasePersonShared(env, { personId: crypto.randomUUID(), email });
    const { messages } = await openedChat(
      chatObjectOf(stub, chat.id),
      member.userId
    );
    const results = messages.flatMap((message) =>
      message.role === "result" ? [message.text] : []
    );
    expect(shownIn(results.join(" "))).toStrictEqual({
      subject: false,
      object: false,
      kept: false,
      now: true,
    });
  });
});

describe("a later note on Jan", () => {
  it("keeps Jan’s explicit note attached when an earlier correction of Anna detaches", async () => {
    const { member, known, procurement, correct, jan, anna, split, recalled } =
      await joinedByMistake();
    const correction = await correct(
      known.entity,
      procurement.memory,
      "Leads purchasing"
    );
    const note = await member.api.brainMemories.remember({
      about: { store: "shared", id: known.entity },
      statement: "Prefers calls",
      change: crypto.randomUUID(),
    });
    await split();
    await expect(
      listedAs(member.api, { store: "own", id: note?.entity ?? "" })
    ).resolves.toStrictEqual({
      name: jan,
      standsFor: known.entity,
      unreadable: false,
      preview: ["Prefers calls"],
    });
    await expect(
      listedAs(member.api, { store: "own", id: correction.entity })
    ).resolves.toMatchObject({ name: null, unreadable: true });
    await expect(recalled(jan)).resolves.toStrictEqual(["Prefers calls"]);
    await expect(recalled(anna)).resolves.toStrictEqual([]);
  });

  it.each(["kept", "erased", "removed", "split"] as const)(
    "is on a card that stands for him, found on him, once what a correction on his card corrected is %s, the card it made left theirs as it was",
    async (mode) => {
      const note = "Prefers afternoon calls";
      const {
        member,
        outsider,
        sales,
        jan,
        anna,
        known,
        procurement,
        correct,
        recalled,
        split,
      } = await joinedByMistake(note);
      const doc = await sourceOf(sales, `${jan} prefers calls`);
      const fact = await remember(
        sales,
        { id: known.entity },
        {
          statement: `${jan} prefers calls`,
          basis: { kind: "source", ...doc.cited, quote: jan },
        }
      );
      const right =
        mode === "split" ? `${anna} leads purchasing` : "Prefers email";
      const corrected = await correct(
        known.entity,
        mode === "split" ? procurement.memory : fact.memory,
        right
      );
      if (mode === "erased") {
        await eraseSource(env, {
          source: { producer: "upload", id: doc.id },
          readers: { kind: "team", teamId: sales },
          reason: "deleted",
        });
      }
      if (mode === "removed") {
        await shared().removeSources({ sources: [doc.cited.source] });
      }
      if (mode === "split") {
        await split();
      }
      await brainWorkedNow();
      const adding = {
        about: { store: "shared" as const, id: known.entity },
        statement: note,
        change: crypto.randomUUID(),
      };
      const saved = await member.api.brainMemories.remember(adding);
      const again = await member.api.brainMemories.remember(adding);
      const card = { store: "own" as const, id: saved?.entity ?? "" };
      const made = { store: "own" as const, id: corrected.entity };
      // Forgotten, and saved again by the page's Undo, by its card's id.
      const forgot = await member.api.brainMemories.forget(saved?.memory ?? "");
      const undone = await member.api.brainMemories.remember({
        about: card,
        statement: note,
        change: crypto.randomUUID(),
      });
      const kept = mode === "kept";
      expect({
        apart: card.id !== made.id,
        retried: again?.memory === saved?.memory,
        undo: { forgot, kept: undone?.entity === card.id },
        card: await listedAs(member.api, card),
        made: await listedAs(member.api, made),
        byJan: await recalled(jan),
        byAnna: mode === "split" ? await recalled(anna) : [],
        outsider: {
          card: await listedAs(outsider.api, card),
          made: await listedAs(outsider.api, made),
        },
      }).toStrictEqual({
        apart: true,
        retried: true,
        undo: { forgot: "done", kept: true },
        card: {
          name: jan,
          unreadable: false,
          standsFor: known.entity,
          preview: [note],
        },
        made: kept
          ? {
              name: jan,
              unreadable: false,
              standsFor: known.entity,
              preview: [right],
            }
          : { name: null, unreadable: true, preview: [right] },
        byJan: [note],
        byAnna: [],
        outsider: { card: null, made: null },
      });
    }
  );
});

describe("a correction of the memory that made Anna's card", () => {
  it.each(["kept", "Jan first", "Anna first"] as const)(
    "is never named or recalled as Jan's once that memory, which gave her Jan's address, is retired: %s",
    async (mode) => {
      const member = await signedInApi(idp, "user");
      const sales = await teamOf(member.userId);
      const tag = crypto.randomUUID().slice(0, 8);
      const anna = `Anna Bos ${tag}`;
      const jan = `Jan Smit ${tag}`;
      const identifiers = [
        { type: "email" as const, value: `jan-${tag}@example.test` },
      ];
      const founder = await remember(
        sales,
        { names: [anna], identifiers },
        {
          statement: `${anna} works in Sales`,
          basis: { kind: "writer", writer: "app:crm" },
        }
      );
      for (const who of mode === "Anna first" ? [anna, jan] : [jan, anna]) {
        const line = `${who} handles tasks`;
        // oxlint-disable-next-line no-await-in-loop -- in the order named
        const doc = await sourceOf(sales, line);
        // oxlint-disable-next-line no-await-in-loop -- in the order named
        const added = await remember(
          sales,
          { names: [who], identifiers: who === jan ? identifiers : [] },
          {
            statement: line,
            basis: { kind: "source", ...doc.cited, quote: who },
          }
        );
        expect(added.entity).toBe(founder.entity);
      }
      const right = "Works in Marketing";
      const saved = await member.api.brainMemories.correct({
        wrong: { store: "shared", ...founder },
        right,
        change: crypto.randomUUID(),
      });
      const card = { store: "own" as const, id: saved?.entity ?? "" };
      const before = await listedAs(member.api, card);
      if (mode !== "kept") {
        await shared().retireMemory({
          memory: founder.memory,
          reader: { person: member.userId, groups: [`team:${sales}`] },
          writer: "app:crm",
          change: crypto.randomUUID(),
        });
      }
      await brainWorkedNow();
      const { pack } = await recallOwnedAs(env, member.userId, {
        question: jan,
        personal: true,
        only: "memories",
        budget: { tokens: 1800 },
      });
      const kept = mode === "kept";
      expect({
        before: before?.name,
        after: await listedAs(member.api, card),
        byJan: pack.memories.some(
          ({ store, statement }) => store === "own" && statement === right
        ),
      }).toStrictEqual({
        before: anna,
        // Unnamed once retired: the card it is on may be his now.
        after: kept
          ? {
              name: anna,
              unreadable: false,
              standsFor: founder.entity,
              preview: [right],
            }
          : { name: null, unreadable: true, preview: [right] },
        // Kept, her address is still the card's, which his document is on.
        byJan: kept,
      });
    }
  );
});

describe("a name its writer took back", () => {
  it.each([
    ["kept", "Anna first"],
    ["kept", "Beth first"],
    ["retired", "Anna first"],
    ["retired", "Beth first"],
    ["removed", "Anna first"],
    ["removed", "Beth first"],
  ] as const)(
    "joins Anna and Beth only while it stands, once what joined both to Jan is erased: %s, %s",
    async (mode, order) => {
      const member = await signedInApi(idp, "user");
      const sales = await teamOf(member.userId);
      const tag = crypto.randomUUID().slice(0, 8);
      const anna = `Anna Bos ${tag}`;
      const beth = `Beth Vos ${tag}`;
      const jan = `Jan Smit ${tag}`;
      const identifiers = [
        { type: "email" as const, value: `jan-${tag}@example.test` },
      ];
      const writer = { kind: "writer" as const, writer: "app:crm" };
      const base = await remember(
        sales,
        { names: [jan], identifiers },
        { statement: `${jan} handles reports`, basis: writer }
      );
      const bridge = await sourceOf(sales, `${anna} and ${beth}`);
      await remember(
        sales,
        { names: [anna, beth], identifiers },
        {
          statement: "Bridging two names",
          basis: { kind: "source", ...bridge.cited, quote: anna },
        }
      );
      const aka = await sourceOf(sales, `${anna} aka ${beth}`);
      const alias = await remember(
        sales,
        { names: [anna, beth] },
        {
          statement: "Also known as Beth",
          basis:
            mode === "removed"
              ? { kind: "source", ...aka.cited, quote: anna }
              : writer,
        }
      );
      expect(alias.entity).toBe(base.entity);
      for (const who of order === "Anna first" ? [anna, beth] : [beth, anna]) {
        // oxlint-disable-next-line no-await-in-loop -- in the order named
        const one = await remember(
          sales,
          { names: [who] },
          { statement: `${who} handles tasks`, basis: writer }
        );
        expect(one.entity).toBe(base.entity);
      }
      if (mode === "retired") {
        await shared().retireMemory({
          memory: alias.memory,
          reader: { person: member.userId, groups: [`team:${sales}`] },
          writer: "app:crm",
          change: crypto.randomUUID(),
        });
      }
      if (mode === "removed") {
        await shared().removeSources({ sources: [aka.cited.source] });
      }
      await eraseSource(env, {
        source: { producer: "upload", id: bridge.id },
        readers: { kind: "team", teamId: sales },
        reason: "deleted",
      });
      await brainWorkedNow();
      const ids = async (name: string) => {
        const found = await searched(member.api, name);
        return found
          .filter(({ store }) => store === "shared")
          .map(({ id }) => id);
      };
      const [byAnna, byBeth] = [await ids(anna), await ids(beth)];
      expect({
        joined: byAnna.some((id) => byBeth.includes(id)),
        found: [byAnna.length, byBeth.length],
        onJan: [...byAnna, ...byBeth].includes(base.entity),
      }).toStrictEqual({
        joined: mode === "kept",
        found: [1, 1],
        onJan: false,
      });
    }
  );
});

describe("a card of theirs saved again, or retried", () => {
  it("saves a forgotten correction on its own card among many independent corrections", async () => {
    const { member, sales, jan, known, correct } = await joinedByMistake();
    // Each correction depends on a different fact on Jan’s card.
    const facts = await Promise.all(
      Array.from(
        { length: 20 },
        async (_, at) =>
          await remember(
            sales,
            { id: known.entity },
            {
              statement: `${jan} fact ${String(at)}`,
              basis: { kind: "writer", writer: "app:crm" },
            }
          )
      )
    );

    const corrections: { memory: string; entity: string }[] = [];
    for (const [at, fact] of facts.entries()) {
      const right = `Corrected ${String(at)}`;
      // oxlint-disable-next-line no-await-in-loop -- save the corrections in order
      const saved = await correct(known.entity, fact.memory, right);
      corrections.push(saved);
    }
    const [first] = corrections;
    const forgot = await member.api.brainMemories.forget(first?.memory ?? "");
    const undone = await member.api.brainMemories.remember({
      about: { store: "own", id: first?.entity ?? "" },
      statement: "Corrected 0",
      change: crypto.randomUUID(),
    });
    const listed = await listedAs(member.api, {
      store: "own",
      id: first?.entity ?? "",
    });
    expect({
      cards: new Set(corrections.map(({ entity }) => entity)).size,
      forgot,
      kept: undone?.entity === first?.entity,
      listed: listed?.name,
    }).toStrictEqual({
      cards: facts.length,
      forgot: "done",
      kept: true,
      listed: jan,
    });
  });

  it("answers what an add on a card of theirs saved when it is retried after another correction of a fact about the same person", async () => {
    const { member, sales, jan, known, procurement, correct } =
      await joinedByMistake();
    const corrected = await correct(
      known.entity,
      procurement.memory,
      "Leads purchasing"
    );
    const adding = {
      about: { store: "own" as const, id: corrected.entity },
      statement: "Prefers calls",
      change: crypto.randomUUID(),
    };
    const saved = await member.api.brainMemories.remember(adding);
    const fact = await remember(
      sales,
      { id: known.entity },
      {
        statement: `${jan} works from Utrecht`,
        basis: { kind: "writer", writer: "app:crm" },
      }
    );
    const later = await correct(known.entity, fact.memory, "Works from Delft");
    const again = await member.api.brainMemories.remember(adding);
    expect({
      card: later.entity === corrected.entity,
      again: again?.memory === saved?.memory,
      entity: again?.entity === corrected.entity,
    }).toStrictEqual({ card: false, again: true, entity: true });
  });

  it.each(["kept", "split"] as const)(
    "saves a forgotten correction again on its card by its id, the card %s since, never on a card that stands for Jan",
    async (mode) => {
      const right = "Leads purchasing";
      const {
        member,
        jan,
        anna,
        known,
        procurement,
        correct,
        recalled,
        split,
      } = await joinedByMistake(right);
      const corrected = await correct(known.entity, procurement.memory, right);
      const mine = { store: "own" as const, id: corrected.entity };
      // Forgotten while the card still stands for Jan; then she parts.
      const forgot = await member.api.brainMemories.forget(corrected.memory);
      if (mode === "split") {
        await split();
      }
      // The page's Undo, by the card's id, as it now always is.
      const undone = await member.api.brainMemories.remember({
        about: mine,
        statement: right,
        change: crypto.randomUUID(),
      });
      const parted = mode === "split";
      expect({
        forgot,
        kept: undone?.entity === corrected.entity,
        listed: await listedAs(member.api, mine),
        byJan: await recalled(jan),
        byAnna: await recalled(anna),
      }).toStrictEqual({
        forgot: "done",
        kept: true,
        listed: parted
          ? { name: null, unreadable: true, preview: [right] }
          : {
              name: jan,
              unreadable: false,
              standsFor: known.entity,
              preview: [right],
            },
        // While they are one card, found by either name; once parted, by
        // neither, as the card stands for no one.
        byJan: parted ? [] : [right],
        byAnna: parted ? [] : [right],
      });
    }
  );

  it.each([false, true])(
    "answers a save of theirs retried after a split, on the card it is on now: parted %s",
    async (parted) => {
      const member = await signedInApi(idp, "user");
      const tag = crypto.randomUUID().slice(0, 8);
      const [jan, anna] = [`Jan de Vries ${tag}`, `Anna Smit ${tag}`];
      const email = [{ type: "email" as const, value: `jan-${tag}@x.test` }];
      const save = async (
        about: { names: string[]; identifiers?: typeof email },
        statement: string,
        change = crypto.randomUUID()
      ) =>
        await rememberAs(env, member.userId, {
          change,
          about: { kind: "person", ...about },
          type: "fact",
          statement,
          quote: statement,
        });
      const known = await save({ names: [jan], identifiers: email }, "Jan's");
      // Their note giving Anna his address, then one by her name alone.
      const mistake = await save(
        { names: [anna], identifiers: email },
        "Anna's address"
      );
      const change = crypto.randomUUID();
      const first = await save({ names: [anna] }, "Leads procurement", change);
      if (parted) {
        await member.api.brainMemories.forget(mistake.memory);
        await brainWorkedNow();
      }
      const again = await save({ names: [anna] }, "Leads procurement", change);
      expect({
        joined: [mistake.entity, first.entity].every(
          (id) => id === known.entity
        ),
        again: again.memory === first.memory,
        moved: again.entity !== known.entity,
      }).toStrictEqual({ joined: true, again: true, moved: parted });
    }
  );
});

describe("a chat's recall that linked a private note to a shared card", () => {
  // A company role embedded during a split can match the next person's
  // question by meaning, even when their names have no words in common.
  beforeEach(async () => {
    const before = await copyOfStore();
    return async () => {
      await restoreStore(before);
    };
  });

  it.each([
    ["note", "Kris Mulder"],
    ["correction", "Kim Visser"],
    ["relation", "Robin Bos"],
  ] as const)(
    "rechecks the team placement behind a %s when recall hands over the company placement",
    async (mode, name) => {
      const member = await signedInApi(idp, "user");
      const sales = await teamOf(member.userId);
      const identifiers = [
        { type: "email" as const, value: `contact-${mode}@example.test` },
      ];
      const reference = { type: "ref" as const, value: `crm:contact-${mode}` };
      const basis = { kind: "writer" as const, writer: "app:crm" };
      const company = { kind: "audience" as const, group: "company" };
      const fact = {
        type: "fact",
        speaker: { kind: "system" },
        basis,
      } as const;
      const contact = await shared().addMemories({
        change: crypto.randomUUID(),
        access: company,
        entities: [{ key: "p", kind: "person", identifiers }],
        memories: [{ ...fact, about: "p", statement: "Directory entry" }],
      });
      const relation = mode === "relation";
      const statement = relation
        ? `Procurement reports to ${name}`
        : `${name} handles procurement`;
      const report = await shared().addMemories({
        change: crypto.randomUUID(),
        access: company,
        entities: [
          { key: "p", kind: "person", names: [name], identifiers: [reference] },
          ...(relation ? [{ key: "sender", kind: "person" as const }] : []),
        ],
        memories: [
          {
            ...fact,
            statement,
            ...(relation ? { about: "sender", object: "p" } : { about: "p" }),
            ...(mode === "correction" && {
              attribute: "role" as const,
              value: "Procurement",
            }),
          },
        ],
      });
      const note =
        mode === "correction"
          ? "Leads operations"
          : "Prefers morning appointments";
      // Only the report names the person. The team connects the two ids
      // without providing a competing witness for the name. A weak
      // team hit leaves automatic recall ranking the company results.
      const bridge = await remember(
        sales,
        { identifiers: [...identifiers, reference] },
        {
          statement: "Temporary contact",
          basis,
          validUntil: new Date("2020-01-01"),
        }
      );
      await remember(
        sales,
        { names: ["Other Contact"] },
        { statement: "Procurement budget", basis }
      );
      await (mode === "correction"
        ? member.api.brainMemories.correct({
            wrong: {
              store: "shared",
              entity: contact.entities.p ?? "",
              memory: report.memories[0] ?? "",
            },
            right: note,
            change: crypto.randomUUID(),
          })
        : member.api.brainMemories.remember({
            change: crypto.randomUUID(),
            about: { store: "shared", id: contact.entities.p ?? "" },
            statement: note,
          }));
      const question = `${name} procurement`;
      const search = startTurnRecallAs(env, member.userId, {
        question,
        personal: true,
        budget: { tokens: 1800 },
      });
      const first = await search.first;
      const { provider, ask } = await chatOf(
        member.userId,
        says("Noted."),
        says("Understood."),
        says("Done.")
      );
      provider.analysisReplies.push(
        recallDecision("search", relation ? `${question} overview` : null),
        recallDecision("skip"),
        recallDecision("skip")
      );
      await ask(question);
      const sent = () => JSON.stringify(provider.requests.at(-1)?.body);
      const handed = sent();
      await ask("Thanks!");
      const before = sent();
      const withdrawn = await shared().retireMemory({
        undo: true,
        memory: bridge.memory,
        reader: { person: member.userId, groups: ["company", `team:${sales}`] },
        writer: basis.writer,
        change: crypto.randomUUID(),
      });
      expect(withdrawn).not.toBeNull();
      await brainWorkedNow();
      await ask("Thanks again!");
      expect({
        handed: first.pack.memories
          .filter(({ memory }) => memory === report.memories[0])
          .map(({ about, object }) => [about, object]),
        rested: first.resting
          .filter(({ memory }) => memory === report.memories[0])
          .map(({ basis: place }) => [place.about, place.object]),
        standing: first.standing
          .filter(({ memory }) => memory === report.memories[0])
          .map(({ basis: place }) => place.about),
        disputed: first.pack.memories
          .filter(({ contested }) => contested)
          .map(({ statement: line }) => line)
          .toSorted(),
        seen: [
          handed.includes(note),
          handed.includes(statement),
          before.includes(note),
          sent().includes(note),
        ],
      }).toStrictEqual({
        handed: [
          relation
            ? [report.entities.sender, report.entities.p]
            : [report.entities.p, null],
        ],
        rested: [
          relation
            ? [report.entities.sender, contact.entities.p]
            : [contact.entities.p, null],
        ],
        standing: mode === "correction" ? [contact.entities.p] : [],
        disputed: mode === "correction" ? [statement, note].toSorted() : [],
        seen: [true, true, true, false],
      });
      const handedReport = first.pack.memories.find(
        (m) => m.memory === report.memories[0]
      );
      const linked = first.resting.find((m) => m.memory === report.memories[0]);
      if (!handedReport || !linked) {
        throw new Error("Missing report placement");
      }
      const kept = encodeBrainPin({
        kind: "memory",
        reach: "person",
        role: "cited",
        ref: recalledMemoryPin(handedReport),
      });
      const closed = encodeBrainPin({
        kind: "memory",
        reach: "person",
        role: "resting",
        ref: linked,
      });
      const erased = async (...sources: string[]) => [
        ...(await erasedSources(env, member.userId, sources)),
      ];
      const beforeErasure = await erased(kept, closed);
      await erasePersonShared(env, {
        personId: crypto.randomUUID(),
        email: identifiers[0]?.value ?? null,
      });
      expect([
        beforeErasure,
        await erased(kept, closed),
        await erased(closed, kept),
        await erased(kept),
      ]).toStrictEqual([[], [closed], [closed], []]);
    }
  );

  it.each([
    "direct",
    "unranked",
    "name first",
    "words first",
    "shared",
    "shared name first",
    "shared words first",
    "team name first",
    "team words first",
  ] as const)(
    "rechecks the placement of a disputed report beyond the name witness (%s)",
    async (mode) => {
      const member = await signedInApi(idp, "user");
      const sales = await teamOf(member.userId);
      const tag = mode.replaceAll(" ", "");
      const name = `Blair Nissen ${tag}`;
      const email = {
        type: "email" as const,
        value: `blair-${tag}@example.test`,
      };
      const reference = { type: "ref" as const, value: `crm:${tag}` };
      const company = async (
        about: Omit<NewEntity, "key" | "kind">,
        statement: string,
        basis: NewMemory["basis"],
        role?: string
      ) =>
        await shared().addMemories({
          change: crypto.randomUUID(),
          access: { kind: "audience", group: "company" },
          entities: [{ key: "p", kind: "person", ...about }],
          memories: [
            {
              about: "p",
              type: "fact",
              speaker: { kind: "system" },
              statement,
              basis,
              ...(role !== undefined && {
                attribute: "role" as const,
                value: role,
              }),
            },
          ],
        });
      const upload = async (text: string) => {
        const source = `upload:${crypto.randomUUID()}`;
        const { version } = await shared().addSource({
          source,
          change: crypto.randomUUID(),
          text,
          access: { kind: "audience", group: "company" },
        });
        return { kind: "source" as const, source, version, quote: text };
      };
      const teamRival = mode.startsWith("team");
      const sharedOnly = mode.startsWith("shared") || teamRival;
      const directoryEntry = async () => {
        const about = { names: [name], identifiers: [email] };
        if (mode.startsWith("shared")) {
          const basis = await upload("Sales");
          return await company(about, "Sales", basis, "Sales");
        }
        return await company(
          about,
          "Directory contact",
          { kind: "writer", writer: "directory" },
          mode === "direct" ? "Purchasing" : undefined
        );
      };
      const contact = await directoryEntry();
      const topic = `ceramics${tag}`;
      const statement = `Purchasing ${topic}`;
      const basis = await upload(statement);
      const report = await company(
        { identifiers: [reference] },
        statement,
        basis,
        "Purchasing"
      );
      const otherReports = async () => {
        const operations = [];
        if (mode === "words first" || (sharedOnly && mode !== "shared")) {
          const added = await company(
            { identifiers: [reference] },
            "Operations",
            await upload("Operations"),
            "Operations"
          );
          operations.push(...added.memories);
        }
        if (!teamRival) {
          return { operations, rival: contact.memories };
        }
        const teamReport = await remember(
          sales,
          { identifiers: [email] },
          {
            statement: "Sales",
            attribute: "role",
            value: "Sales",
            basis: { kind: "writer", writer: "team" },
          }
        );
        return { operations, rival: [teamReport.memory] };
      };
      const { operations, rival } = await otherReports();
      const bridge = await remember(
        sales,
        { identifiers: [email, reference] },
        {
          statement: "Temporary address",
          basis: { kind: "writer", writer: "sales" },
          validUntil: new Date("2020-01-01"),
        }
      );
      await remember(
        sales,
        { names: ["Finance"] },
        {
          statement: `Forecast ${topic}`,
          basis: { kind: "writer", writer: "sales" },
        }
      );
      const unranked = mode === "unranked";
      const correction = unranked
        ? `Leads manufacturing ${topic}`
        : "Leads manufacturing";
      const right = sharedOnly ? "Sales" : correction;
      if (unranked) {
        const reports = Array.from({ length: 10 }, (_, i) => ({
          key: String(i),
          kind: "person" as const,
          names: [`Finance ${i}`],
        }));
        await shared().addMemories({
          change: crypto.randomUUID(),
          access: { kind: "audience", group: `team:${sales}` },
          entities: reports,
          memories: reports.map(({ key }) => ({
            about: key,
            type: "fact",
            speaker: { kind: "system" },
            statement: `Forecast ${topic}`,
            basis: { kind: "writer", writer: "sales" },
          })),
        });
        // Newer directory entries take all the ranked places for this name.
        const namesakes = Array.from({ length: 20 }, (_, i) => ({
          key: String(i),
          kind: "person" as const,
          names: [name],
          identifiers: [
            { type: "email" as const, value: `other-${tag}-${i}@example.test` },
          ],
        }));
        await shared().addMemories({
          change: crypto.randomUUID(),
          access: { kind: "audience", group: "company" },
          entities: namesakes,
          memories: namesakes.map(({ key }) => ({
            about: key,
            type: "fact",
            speaker: { kind: "system" },
            statement: "Directory",
            basis: { kind: "writer", writer: "directory" },
          })),
        });
      }
      if (!sharedOnly) {
        await member.api.brainMemories.correct({
          wrong: {
            store: "shared",
            entity: contact.entities.p ?? "",
            memory: (mode === "direct" ? contact : report).memories[0] ?? "",
          },
          right,
          change: crypto.randomUUID(),
        });
      }
      const byWords = `${topic} overview`;
      const [question, follow] = (
        {
          direct: [`${name} ${topic}`, null],
          unranked: [`${name} ${topic}`, null],
          "name first": [name, byWords],
          shared: [name, byWords],
          "shared name first": [name, byWords],
          "shared words first": [byWords, name],
          "team name first": [name, byWords],
          "team words first": [byWords, name],
          "words first": [byWords, name],
        } as const
      )[mode];
      const found = await shared().find({
        reader: {
          person: member.userId,
          groups: ["company", `team:${sales}`],
        },
        question,
        links: "shared",
        budget: { tokens: 1800 },
      });
      expect(
        found.otherSubjects?.witnesses.has(contact.entities.p ?? "") ?? false
      ).toBe(unranked);
      const search = startTurnRecallAs(env, member.userId, {
        question,
        personal: true,
        budget: { tokens: 1800 },
      });
      const first = await search.first;
      const next = follow === null ? null : await search.prepareNext(follow);
      const turn = next ? await next.read() : first;
      const { provider, ask, stub, chat } = await chatOf(
        member.userId,
        says("Hello."),
        says("Noted."),
        says("Understood.")
      );
      provider.analysisReplies.push(
        recallDecision("skip"),
        recallDecision("search", follow),
        recallDecision("skip")
      );
      await ask("Hello!");
      await ask(question);
      const sent = () => JSON.stringify(provider.requests.at(-1)?.body);
      const before = sent();
      // Every public side keeps its company placement in either search
      // order. The extra pin protects the team's dispute grouping. A
      // team-only side already carries that placement on its citation.
      const needsPin = mode.startsWith("shared");
      const pins = turn.resting.map((ref) =>
        encodeBrainPin({
          kind: "memory",
          reach: "person",
          role: "resting",
          ref,
        })
      );
      const access = sharedOnly
        ? {
            disputed: turn.pack.contested
              .flatMap((group) => group.memories)
              .toSorted(),
            company: await brainReadsFit(env, member.userId, pins),
            sales: await brainReadsFit(env, member.userId, pins, [sales]),
          }
        : null;
      await expect(
        chatObjectOf(stub, chat.id).isPrivateRead()
      ).resolves.toBeTruthy();
      await shared().retireMemory({
        memory: bridge.memory,
        reader: { person: member.userId, groups: ["company", `team:${sales}`] },
        writer: "sales",
        change: crypto.randomUUID(),
        undo: true,
      });
      await brainWorkedNow();
      await ask("Thank you!");
      expect({
        access,
        groups: turn.pack.contested.map(({ about }) => about),
        sides: turn.pack.memories
          .filter(({ contested }) => contested)
          .map((m) => m.statement)
          .toSorted(),
        before: [before.includes(right), before.includes(statement)],
        replay: sent().includes(statement),
        team: (sharedOnly
          ? turn.resting
          : [...turn.resting, ...turn.standing]
        ).some(
          (pin) =>
            pin.memory === report.memories[0] &&
            pin.basis.about === contact.entities.p
        ),
      }).toStrictEqual({
        access: sharedOnly
          ? {
              disputed: [
                ...report.memories,
                ...operations,
                ...rival,
              ].toSorted(),
              company: !needsPin,
              sales: true,
            }
          : null,
        groups: [contact.entities.p],
        sides: [
          right,
          statement,
          ...(mode === "direct" ? ["Directory contact"] : []),
          ...operations.map(() => "Operations"),
        ].toSorted(),
        before: [true, true],
        replay: false,
        team: !sharedOnly || needsPin,
      });
    }
  );

  it.each([false, true])(
    "keeps a note in fresh recall but checks the correction in a mixed chat turn: parted %s",
    async (parted) => {
      const note = "Prefers afternoon calls";
      const member = await signedInApi(idp, "user");
      const sales = await teamOf(member.userId);
      const tag = crypto.randomUUID().slice(0, 8);
      const [jan, anna] = [`Jan de Vries ${tag}`, `Anna Smit ${tag}`];
      const email = [{ type: "email" as const, value: `jan-${tag}@x.test` }];
      const writer = { kind: "writer" as const, writer: "app:crm" };
      const known = await remember(
        sales,
        { names: [jan], identifiers: email },
        { statement: `${jan} is at his desk`, basis: writer }
      );
      // A writer wrongly gives Anna his address, in words no question of
      // his finds; then her fact, by her name, lands on his card.
      const bridge = await remember(
        sales,
        { names: [anna], identifiers: email },
        { statement: "Uses the shared mailbox", basis: writer }
      );
      const procurement = await remember(
        sales,
        { names: [anna] },
        { statement: `${anna} leads procurement`, basis: writer }
      );
      // Newer facts of his, so a recall naming him hands over no older one.
      for (let at = 0; at < 10; at += 1) {
        // oxlint-disable-next-line no-await-in-loop -- newest last
        await remember(
          sales,
          { id: known.entity },
          { statement: `${jan} fact ${String(at)}`, basis: writer }
        );
      }
      const corrected = await member.api.brainMemories.correct({
        wrong: {
          store: "shared",
          entity: known.entity,
          memory: procurement.memory,
        },
        right: `${anna} buys`,
        change: crypto.randomUUID(),
      });
      await member.api.brainMemories.remember({
        about: { store: "shared", id: known.entity },
        statement: note,
        change: crypto.randomUUID(),
      });
      const reader = { person: member.userId, groups: [`team:${sales}`] };
      const retire = async (memory: string) => {
        await shared().retireMemory({
          memory,
          reader,
          writer: "app:crm",
          change: crypto.randomUUID(),
        });
        await brainWorkedNow();
      };
      // Retired by its writer, it is never handed over again, yet the card
      // stands for Jan while it is about him.
      await retire(procurement.memory);
      const recalled = async (): Promise<string[]> => {
        const { pack } = await recallOwnedAs(env, member.userId, {
          question: jan,
          personal: true,
          only: "memories",
          budget: { tokens: 1800 },
        });
        return pack.memories
          .filter(
            ({ store, statement }) => store === "own" && statement === note
          )
          .map(({ statement }) => statement);
      };
      const { provider, ask } = await chatOf(
        member.userId,
        says("Noted."),
        says("Sent after.")
      );
      // The follow-up tests replay. A fresh semantic search can
      // independently rediscover the still-readable note.
      provider.analysisReplies.push(
        recallDecision("search"),
        recallDecision("skip")
      );
      await ask(`What do I know about ${jan}?`);
      const first = JSON.stringify(provider.requests.at(-1)?.body);
      if (parted) {
        // The bridge taken back: her fact parts from his card with her.
        await retire(bridge.memory);
      }
      await ask("Thanks, and the rest?");
      const sent = JSON.stringify(provider.requests.at(-1)?.body);
      expect({
        card: corrected?.entity !== undefined,
        handed: first.includes(note),
        unhanded: [
          first.includes(`${anna} leads procurement`),
          first.includes("Uses the shared mailbox"),
        ],
        again: sent.includes(note),
        recalled: await recalled(),
      }).toStrictEqual({
        card: true,
        handed: true,
        unhanded: [false, false],
        // The old turn contains the correction too. A fresh recall of
        // the note alone does not depend on that correction.
        again: !parted,
        recalled: [note],
      });
    }
  );

  it.each(["recalled", "searched"] as const)(
    "sends the model it again only while the fact a correction on the note's card corrected, handed over beside it, still holds on Jan: its source narrowed to another team of theirs, %s",
    async (how) => {
      const note = "Prefers afternoon calls";
      const member = await signedInApi(idp, "user");
      const sales = await teamOf(member.userId);
      const elsewhere = await teamOf(member.userId);
      const tag = crypto.randomUUID().slice(0, 8);
      const jan = `Jan de Vries ${tag}`;
      const writer = { kind: "writer" as const, writer: "app:crm" };
      const known = await remember(
        sales,
        {
          names: [jan],
          identifiers: [{ type: "email", value: `jan-${tag}@x.test` }],
        },
        { statement: `${jan} is at his desk`, basis: writer }
      );
      // A fact of his card's by its id, from a document of the team's.
      const doc = await sourceOf(sales, `${jan} prefers morning calls`);
      const fact = await remember(
        sales,
        { id: known.entity },
        {
          statement: `${jan} prefers morning calls`,
          basis: { kind: "source", ...doc.cited, quote: jan },
        }
      );
      const corrected = await member.api.brainMemories.correct({
        wrong: { store: "shared", entity: known.entity, memory: fact.memory },
        right: "Prefers evening calls",
        change: crypto.randomUUID(),
      });
      await member.api.brainMemories.remember({
        about: { store: "shared", id: known.entity },
        statement: note,
        change: crypto.randomUUID(),
      });
      const { provider, ask } = await chatOf(
        member.userId,
        ...(how === "searched"
          ? [toolStep("searchBrain", { question: jan }), says("Noted.")]
          : [says("Noted.")]),
        says("Sent after.")
      );
      // The follow-up tests replay. A fresh semantic search can
      // independently rediscover the still-readable note.
      provider.analysisReplies.push(
        recallDecision("search"),
        recallDecision("skip")
      );
      await ask(how === "searched" ? "Look him up" : `Who is ${jan}?`);
      const first = JSON.stringify(provider.requests.at(-1)?.body);
      // Still theirs to read, by their other team, yet no longer what the
      // fact's add named his card by: it holds on him no more.
      await addSource(env, {
        source: { producer: "upload", id: doc.id },
        change: crypto.randomUUID(),
        text: `${jan} prefers morning calls`,
        readers: { kind: "team", teamId: elsewhere },
      });
      await brainWorkedNow();
      await ask("Thanks, and the rest?");
      const sent = JSON.stringify(provider.requests.at(-1)?.body);
      expect({
        card: corrected?.entity !== undefined,
        handed: [
          first.includes(note),
          first.includes(`${jan} prefers morning calls`),
        ],
        again: sent.includes(note),
      }).toStrictEqual({
        card: true,
        handed: [true, true],
        again: false,
      });
    }
  );
});

describe("a destination of a chat that recalled a linked correction", () => {
  it("keeps Jan’s independent note when the evidence for a correction is erased during planning", async () => {
    const { member, jan, procurement, correct, split, known } =
      await joinedByMistake();
    const right = "Leads operations";
    await correct(procurement.entity, procurement.memory, right);
    const note = "Prefers calls";
    await member.api.brainMemories.remember({
      change: crypto.randomUUID(),
      about: { store: "shared", id: known.entity },
      statement: note,
    });
    const search = () =>
      startTurnRecallAs(env, member.userId, {
        question: jan,
        personal: true,
        budget: { tokens: 1800 },
      });
    // The rewrite can match the correction without naming Jan.
    await embedStatements(
      personalBrainOf(inJurisdiction(env, env.BRAIN_STORE), member.userId),
      "procurement",
      new Map([[right, 1]])
    );
    const initial = search();
    const before = await initial.first;
    expect(before.pack.memories.map(({ statement }) => statement)).toContain(
      right
    );
    const chat = await chatOf(member.userId, says("Hello."));
    chat.provider.analysisReplies.push(recallDecision("skip"));
    await chat.ask("Hi!");
    let anna = "";
    const provider = await answeringProvider(() => says("Noted."), {
      answerAnalysis: async () => {
        anna = await split();
        return recallDecision("search", `${jan} procurement`);
      },
    });
    await chat.ask(jan);
    const handed = JSON.stringify(provider.requests[0]?.body);
    expect({
      independent: handed.includes(note),
      original: handed.includes(procurement.memory),
      correction: handed.includes(right),
    }).toStrictEqual({ independent: true, original: true, correction: false });

    // The model sees only the memory id. Check the attribution in the pack too.
    const current = search();
    await current.first;
    const next = await current.prepareNext("procurement");
    const after = await next.read();
    expect(
      after.pack.memories
        .filter(({ store }) => store === "own")
        .map(({ statement }) => statement)
    ).toStrictEqual([note]);
    expect(
      after.pack.memories
        .filter(({ memory }) => memory === procurement.memory)
        .map(({ about }) => about)
    ).toStrictEqual([anna]);
  });

  it.each(["incoming", "neighbor", "hub", "two paths", "contested"] as const)(
    "withholds a lone %s result after its private link loses its standing",
    async (hit) => {
      // Even with the shortest tokenization of a UUID, only the chosen
      // result fits. Neither direct fact can supply a pin by being packed.
      const { member, jan, procurement, correct, split, sales } =
        await joinedByMistake(
          undefined,
          "international procurement and operations for the European and North American offices"
        );
      const correction = await correct(
        procurement.entity,
        procurement.memory,
        `Leads ${"東京".repeat(160)}`
      );
      const own = personalBrainOf(
        inJurisdiction(env, env.BRAIN_STORE),
        member.userId
      );
      const fact = {
        about: "contact",
        type: "fact",
        speaker: { kind: "system" },
        basis: { kind: "writer", writer: "crm" },
      } as const;
      const incoming =
        hit === "incoming" ? "Reports" : `Reports ${"東京".repeat(160)}`;
      const neighbor = "Runs";
      const entities: NewEntity[] = [
        {
          key: "manager",
          kind: "person",
          id: correction.entity,
          names: ["Manager"],
        },
        { key: "contact", kind: "person", names: ["Contact"] },
      ];
      const lines: NewMemory[] = [
        {
          ...fact,
          attribute: "manager",
          object: "manager",
          statement: incoming,
        },
        ...(hit === "neighbor" ? [{ ...fact, statement: neighbor }] : []),
      ];
      const short = {
        incoming,
        neighbor,
        hub: "Meets",
        "two paths": "Meets",
        contested: "Manages",
      }[hit];
      if (hit !== "incoming" && hit !== "neighbor") {
        const independent = await member.api.brainMemories.remember({
          change: crypto.randomUUID(),
          about: { store: "shared", id: procurement.entity },
          statement: `Calls ${"東京".repeat(160)}`,
        });
        entities.push({
          key: "direct",
          kind: "person",
          id: independent?.entity ?? "",
        });
        if (hit === "two paths") {
          for (const key of ["left", "middle", "right"]) {
            entities.push({ key, kind: "person", names: [key] });
          }
          lines.push(
            { ...fact, about: "direct", object: "middle", statement: incoming },
            { ...fact, about: "middle", object: "left", statement: incoming },
            { ...fact, about: "contact", object: "right", statement: incoming },
            { ...fact, about: "left", object: "right", statement: short }
          );
        } else {
          for (let index = 0; index < 26; index += 1) {
            const key = `other${index}`;
            entities.push({ key, kind: "person", names: [key] });
            lines.push({
              ...fact,
              about: "direct",
              object: key,
              statement: incoming,
            });
          }
          lines.push({
            ...fact,
            about: "direct",
            object: "contact",
            statement: short,
            ...(hit === "contested" && { attribute: "manager" }),
          });
          if (hit === "contested") {
            // The other side is outside the walk. Only the dispute
            // brings it into the pack.
            lines.push({
              ...fact,
              about: "direct",
              attribute: "manager",
              object: "other0",
              basis: { kind: "writer", writer: "other" },
              statement: "Supervises",
            });
          }
        }
      }
      const { memories } = await own.addMemories({
        change: crypto.randomUUID(),
        access: { kind: "owner", person: member.userId },
        reader: { person: member.userId, groups: [] },
        entities,
        memories: lines,
      });
      // Check the rival independently, before the packed hit can
      // contribute the same link to the combined replay pins.
      const disputePath = async () => {
        const local = await own.find({
          reader: { person: member.userId, groups: [] },
          question: jan,
          budget: { tokens: 750 },
          links: {
            prefix: "grasp:shared-entity:",
            ranked: [procurement.entity],
            others: [],
          },
        });
        return local.memories.rivals
          .find(({ statement }) => statement === "Supervises")
          ?.via?.map(({ memory }) => memory);
      };
      const rivalPath = hit === "contested" ? await disputePath() : undefined;
      const search = async () =>
        await recallOwnedAs(env, member.userId, {
          question: jan,
          personal: true,
          only: "memories",
          budget: { tokens: hit === "contested" ? 750 : 42 },
        });
      // Check the original graph search before a semantic match can
      // raise the result's rank in the single-result budget.
      const graph = await search();
      // A second route must not revive the path once its link loses standing.
      const scores = new Map([[short, 1]]);
      if (hit === "contested") {
        // The test model accepts even -1. Rank the long reports above
        // "Supervises" so a UUID tie cannot make the rival an independent
        // semantic hit. Only the dispute should bring it into the pack.
        scores.set(incoming, 0);
      }
      await embedStatements(own, jan, scores);
      const { pack, resting, standing } = await search();
      const handed = [graph.pack, pack].map(({ memories: hits }) =>
        hits
          .filter(({ store }) => store === "own")
          .map(({ statement }) => statement)
          .toSorted()
      );
      const expected = hit === "contested" ? [short, "Supervises"] : [short];
      expect({ handed, rivalPath }).toStrictEqual({
        handed: [expected, expected],
        rivalPath: hit === "contested" ? [memories[0]] : undefined,
      });
      const pins = [
        ...resting.map((ref) =>
          encodeBrainPin({
            kind: "memory",
            reach: "person",
            role: "resting",
            ref,
          })
        ),
        ...standing.map((ref) =>
          encodeBrainPin({
            kind: "memory",
            reach: "person",
            role: "standing",
            ref,
          })
        ),
      ];
      const fitsBefore = await brainReadsFit(env, member.userId, pins, [sales]);
      const canary = `CONTACT-${crypto.randomUUID()}`;
      const { stub, chat, ask, provider } = await chatOf(
        member.userId,
        codeStep(`return ${JSON.stringify(canary.split("-"))}.join("-");`),
        says("Noted."),
        says("Before."),
        says("After.")
      );
      await ask("What does the plan say?");
      await pinRun(stub, chat.id, 0, ...pins);
      await ask("Thanks!");
      const before = JSON.stringify(provider.requests.at(-1)?.body);
      await split();
      await ask("Thanks!");
      const replay = JSON.stringify(provider.requests.at(-1)?.body);
      expect({
        fitsBefore,
        fitsAfter: await brainReadsFit(env, member.userId, pins, [sales]),
        before: before.includes(canary),
        after: replay.includes(canary),
        withheld: replay.includes(withheldResult),
      }).toStrictEqual({
        fitsBefore: true,
        fitsAfter: false,
        before: true,
        after: false,
        withheld: true,
      });
      expect(resting.map(({ memory }) => memory)).toStrictEqual(
        expect.arrayContaining([
          correction.memory,
          ...(hit === "incoming" ? [] : [memories[0]]),
          ...(hit === "two paths" ? memories.slice(1, 4) : []),
        ])
      );
      const fresh = await search();
      expect(
        fresh.pack.memories.filter(({ store }) => store === "own")
      ).toStrictEqual([]);
      expect(standing.map(({ memory }) => memory)).toContain(
        procurement.memory
      );
    }
  );

  it("accepts either pin of a merged relation until the bridge is erased", async () => {
    const member = await signedInApi(idp, "user");
    const reader = { person: member.userId, groups: ["company"] };
    const access = { kind: "audience" as const, group: "company" };
    const name = `Anna Smit ${crypto.randomUUID()}`;
    const email = {
      type: "email" as const,
      value: `${crypto.randomUUID()}@example.test`,
    };
    const fact = {
      type: "fact" as const,
      speaker: { kind: "system" as const },
      basis: { kind: "writer" as const, writer: "directory" },
    };
    const directory = await shared().addMemories({
      change: crypto.randomUUID(),
      access,
      entities: [{ key: "known", kind: "person", identifiers: [email] }],
      memories: [{ ...fact, about: "known", statement: "Directory contact" }],
    });
    const relation = await shared().addMemories({
      change: crypto.randomUUID(),
      access,
      entities: [
        { key: "sender", kind: "person" },
        { key: "recipient", kind: "person", names: [name] },
      ],
      memories: [
        {
          ...fact,
          about: "sender",
          object: "recipient",
          statement: `Wrote to ${name}`,
        },
      ],
    });
    const read = async () => {
      const page = await shared().readMemories({
        reader,
        entity: relation.entities.sender ?? "",
      });
      const [memory] = page.memories;
      if (!memory) {
        throw new Error("Missing relation");
      }
      return memory;
    };
    const before = await read();
    const source = await shared().addSource({
      access,
      change: crypto.randomUUID(),
      source: `upload:${crypto.randomUUID()}`,
      text: name,
    });
    await shared().addMemories({
      change: crypto.randomUUID(),
      access,
      entities: [
        { key: "bridge", kind: "person", names: [name], identifiers: [email] },
      ],
      memories: [
        {
          ...fact,
          about: "bridge",
          statement: name,
          basis: {
            kind: "source",
            source: source.source,
            version: source.version,
            quote: name,
          },
        },
      ],
    });
    const merged = await read();
    const pins = [before, merged].map((memory) =>
      encodeBrainPin({
        kind: "memory",
        reach: "person",
        role: "cited",
        ref: pinOf(memory),
      })
    );
    expect([before.object, merged.object]).toStrictEqual([
      relation.entities.recipient,
      directory.entities.known,
    ]);
    await expect(brainReadsFit(env, member.userId, pins)).resolves.toBeTruthy();
    await shared().eraseSource({ source: source.source, reason: "deleted" });
    await expect(brainReadsFit(env, member.userId, pins)).resolves.toBeFalsy();
    await expect(
      brainReadsFit(env, member.userId, pins.slice(0, 1))
    ).resolves.toBeTruthy();
  });

  it("takes the company's fact it corrected, retired, while it is still on Jan's card, and refuses it once it parts from him", async () => {
    const member = await signedInApi(idp, "user");
    const tag = crypto.randomUUID().slice(0, 8);
    const [jan, anna] = [`Jan de Vries ${tag}`, `Anna Smit ${tag}`];
    const email = [{ type: "email" as const, value: `jan-${tag}@x.test` }];
    const writer = { kind: "writer" as const, writer: "app:crm" };
    const company = async (
      about: Omit<NewEntity, "key" | "kind">,
      statement: string
    ) => {
      const added = await shared().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: "company" },
        entities: [{ key: "p", kind: "person", ...about }],
        memories: [
          {
            about: "p",
            type: "fact",
            statement,
            basis: writer,
            speaker: { kind: "system" },
          },
        ],
      });
      return {
        entity: added.entities.p ?? "",
        memory: added.memories[0] ?? "",
      };
    };
    const known = await company(
      { names: [jan], identifiers: email },
      `${jan} is at his desk`
    );
    const procurement = await company(
      { names: [anna] },
      `${anna} leads procurement`
    );
    const reader = { person: member.userId, groups: ["company"] };
    const {
      memories: [before],
    } = await shared().readMemories({ reader, entity: procurement.entity });
    if (!before) {
      throw new Error("Missing procurement fact");
    }
    const original = encodeBrainPin({
      kind: "memory",
      reach: "person",
      role: "cited",
      ref: pinOf(before),
    });
    // A later report joins Anna to Jan's older card. Her old pin is
    // still valid even though the representative is now Jan's id.
    const bridge = await company(
      { names: [anna], identifiers: email },
      "Uses the shared mailbox"
    );
    expect(procurement.entity).not.toBe(known.entity);
    await expect(
      brainReadsFit(env, member.userId, [original])
    ).resolves.toBeTruthy();
    const { memories } = await shared().readMemories({
      entity: known.entity,
      reader,
    });
    const found = memories.find(({ id }) => id === procurement.memory);
    if (found === undefined) {
      throw new Error("Not on the card");
    }
    // As a recall that linked a correction of it pins it.
    const standing = [
      encodeBrainPin({
        kind: "memory",
        reach: "person",
        role: "standing",
        ref: pinOf(found),
      }),
    ];
    const retire = async (memory: string) => {
      await shared().retireMemory({
        memory,
        reader,
        writer: "app:crm",
        change: crypto.randomUUID(),
      });
      await brainWorkedNow();
    };
    await retire(procurement.memory);
    const retired = {
      standing: await brainReadsFit(env, member.userId, standing),
      handed: await brainReadsFit(env, member.userId, [
        encodeBrainPin({
          kind: "memory",
          reach: "person",
          role: "cited",
          ref: pinOf(found),
        }),
      ]),
    };
    // The bridge taken back: her fact parts from his card with her.
    await retire(bridge.memory);
    expect({
      joined: found.about === known.entity,
      retired,
      parted: await brainReadsFit(env, member.userId, standing),
    }).toStrictEqual({
      joined: true,
      retired: { standing: true, handed: false },
      parted: false,
    });
  });
});
