import {
  currentReadMax,
  eventsPerAddMax,
  handOversMax,
  listPageMax,
  listPrefixesMax,
  readableCheckMax,
  readerGroupsMax,
  recallBudgetMax,
  removalsMax,
} from "@grasp-os/brain/contract";
import type {
  Access,
  Brain,
  ErasedMemory,
  Embedders,
  Reader,
  SkillProposal,
} from "@grasp-os/brain/contract";
import { instructionsMaxLength } from "@grasp-os/shared/instruction-files";
import { minTeamShown } from "@grasp-os/shared/onboarding";

import type { InstructionFile } from "../../src/brain/index.ts";
import type { BrainStore } from "../../src/brain/store.ts";
import { aTag, eventKeyId, routinesReadAnew } from "../brain-routines.ts";
import { recallFrom } from "../recall-from.ts";
import {
  markedText,
  oversizedText,
  askedOfMarkers,
  momentsOf,
} from "./asked.ts";
import type { PackAsk } from "./asked.ts";
import { proposalKey, draftedFrom, strangersProposal } from "./drafts.ts";
import { companyExport, strangersExport } from "./exports.ts";
import { unwrittenFile, hiddenIdsOf } from "./instructions.ts";
import {
  answer,
  unchecked,
  stranger,
  strangers,
  refusedWith,
} from "./probe.ts";
import type { Answer, Probe } from "./probe.ts";
import { recallFixture } from "./recall-fixture.ts";
import {
  store,
  keyOf,
  missingSource,
  personalStore,
  whollyHidden,
  pastAll,
  takenOnce,
} from "./store-access.ts";
import { cardProbes } from "./store-cards.ts";
import { memoryProbes } from "./store-memories.ts";
import { packedProbes, scanProbes, repackProbes } from "./store-vectors.ts";
import {
  workMarked,
  quietModel,
  noEmbedders,
  noHandOvers,
  sweepTimes,
  nextDay,
  requeueMarked,
  askedOnTick,
} from "./ticks.ts";

// Probes of the Brain's store, one per public method; most of those on
// memories and entities are in store-memories.ts, those on entities' cards
// and profiles in store-cards.ts, and what `find` and `work` probe of
// vectors in store-vectors.ts.

/** A person's erasure in the shared store, as the Brain takes it. */
const sharedErasureOf = (person: string, identifiers: unknown[]) => ({
  person,
  identifiers,
  reason: "person_erased",
});

/** An event of `team` now, as the store's `addEvents` takes it. */
const eventOf = (team: string, step: string) => ({
  key: crypto.randomUUID(),
  team,
  step,
  system: "mail",
  writes: true,
  item: null,
  who: aTag(),
  at: new Date().toISOString(),
});

/** `memory` as a host pins it for the store, resting on `source` or on no one's. */
const storePin = (
  memory: string,
  source: string | null,
  writer: string | null = null
): ErasedMemory => ({
  memory,
  source,
  writer,
  learnedAt: Date.now(),
  speaker: { kind: "system" },
  about: crypto.randomUUID(),
  object: null,
});

/** An instruction file's key in the store, as core names it (core's brain/index.ts). */
const instructionKeyOf = (file: InstructionFile): string => {
  switch (file.scope) {
    case "company": {
      return `instructions:company:${file.name}`;
    }
    case "person": {
      return `instructions:person:${file.personId}`;
    }
    case "app": {
      return `instructions:app:${file.appId}`;
    }
    case "agent": {
      return `instructions:agent:${file.agentId}`;
    }
    default: {
      throw new Error("Unknown instruction file");
    }
  }
};

/**
 * The host's embedders, as a probe hands them: they run a model, and fail
 * every passage with the passages and the markers in their error, so
 * anything of an error that gets out shows.
 */
const leakyEmbedders = (markers: readonly string[]): Embedders => ({
  model: { name: "probe-model", build: "0" },
  embed: async ({ texts }) => {
    await Promise.resolve();
    throw new Error(`Could not embed ${[...texts, ...markers].join(" ")}`);
  },
});

/** What no caller reaches over RPC: the runtime's own handlers, such as the alarm. */
type Handler = keyof Rpc.DurableObjectBranded | "alarm";

/**
 * Each public method of the Brain's store: what it defines, not the
 * handlers its base class declares, which the runtime alone calls. The
 * store implements `Brain`, so the contract's members are among them.
 */
type StoreMember = {
  [Key in Exclude<keyof BrainStore, Handler>]-?: Key extends string
    ? Record<never, never> extends Pick<BrainStore, Key>
      ? never
      : Key
    : never;
}[Exclude<keyof BrainStore, Handler>];

const holds = async (name: string, source: unknown) =>
  await answer(name, async () => await store().keyState(unchecked(source)));

// It answers the caller's own ids back: what it tells is which of
// them, by their places in what was asked.
const erasedOfAs = async (
  name: string,
  request: { sources: string[]; memories: ErasedMemory[]; extra?: string }
) =>
  await answer(name, async () => {
    const erased = await store().erasedOf(unchecked(request));
    return {
      sources: request.sources.map((key) => erased.sources.includes(key)),
      memories: request.memories.map((asked) =>
        erased.memories.some(
          ({ memory, about, object }) =>
            memory === asked.memory &&
            about === asked.about &&
            object === asked.object
        )
      ),
    };
  });

const addEventsAs = async (
  name: string,
  request: unknown,
  about?: Answer["about"],
  into: Brain = store()
) =>
  await answer(
    name,
    async () => {
      await into.addEvents(unchecked(request));
    },
    about
  );

/** `changeReaders`, called as a probe asks it, and what came back. */
const changeReadersAnswer = async (
  name: string,
  access: Access,
  source = keyOf(missingSource()),
  key = crypto.randomUUID()
) =>
  await answer(
    name,
    async () => await store().changeReaders({ source, change: key, access })
  );

/** `eraseSource`, called as a probe asks it, and what came back. */
const eraseSourceAnswer = async (
  name: string,
  request: unknown,
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () => {
      await store().eraseSource(unchecked(request));
    },
    about
  );

/** `removeSources`, called as a probe asks it, and what came back. */
const removeSourcesAnswer = async (
  name: string,
  request: unknown,
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () => {
      await store().removeSources(unchecked(request));
    },
    about
  );

/** `handOver`, called as a probe asks it, and what came back. */
const handOverAnswer = async (
  name: string,
  request: unknown,
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () => {
      await store().handOver(unchecked(request));
    },
    about
  );

/** `erasePersonShared`, called as a probe asks it, and what came back. */
const erasePersonSharedAnswer = async (name: string, request: unknown) =>
  await answer(name, async () => {
    await store().erasePersonShared(unchecked(request));
  });

/** `eraseWriter`, called as a probe asks it, and what came back. */
const eraseWriterAnswer = async (name: string, request: unknown) =>
  await answer(name, async () => await store().eraseWriter(unchecked(request)));

/** `erasePerson`, called as a probe asks it, and what came back. */
const erasePersonAnswer = async (
  name: string,
  request: unknown,
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () => {
      await store().erasePerson(unchecked(request));
    },
    about
  );

/** `erasureStatus`, called as a probe asks it, and what came back. */
const erasureStatusAnswer = async (
  name: string,
  request: unknown,
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () => await store().erasureStatus(unchecked(request)),
    about
  );

/** One probe per public method of the Brain's store. */
export const storeProbes = {
  addSource: async ({ markers }) => {
    const text = markedText(markers);
    const add = async (
      name: string,
      access: Access,
      as = text,
      source = keyOf(missingSource()),
      change = crypto.randomUUID()
    ) =>
      await answer(
        name,
        async () =>
          await store().addSource({ source, change, text: as, access })
      );
    return [
      await add("for someone else alone, which the shared store refuses", {
        kind: "owner",
        person: stranger(),
      }),
      await add("for a group", { kind: "audience", group: stranger() }),
      await add("for nobody", { kind: "none" }),
      await add("an unknown kind", unchecked({ kind: "everyone" })),
      await add("no group", unchecked({ kind: "audience", group: "" })),
      await add(
        "too long a person",
        unchecked({ kind: "owner", person: text.repeat(300) })
      ),
      await add(
        "a field the kind hasn't",
        unchecked({ kind: "none", person: markers.join("") })
      ),
      await add("too much text", strangers(), oversizedText(markers)),
      await answer(
        "an unknown field",
        async () =>
          await store().addSource(
            unchecked({
              source: keyOf(missingSource()),
              change: crypto.randomUUID(),
              text,
              access: { kind: "none" },
              extra: text,
            })
          )
      ),
      await add(
        "a source named by the markers, too long",
        strangers(),
        text,
        text.repeat(300)
      ),
      await add("no change", strangers(), text, keyOf(missingSource()), ""),
    ];
  },
  // Its own marked source alone: a hidden one's readers are the world
  // the passes after this one read.
  changeReaders: async ({ markers }) => {
    const text = markedText(markers);
    const source = keyOf(missingSource());
    const narrowing = crypto.randomUUID();
    const otherStrangers: Access = {
      kind: "readers",
      groups: [stranger(), stranger()],
    };
    return [
      await changeReadersAnswer("a source no one added", strangers()),
      await changeReadersAnswer(
        "for someone else alone, which the shared store refuses",
        {
          kind: "owner",
          person: stranger(),
        }
      ),
      await changeReadersAnswer(
        "an unknown kind",
        unchecked({ kind: "everyone" })
      ),
      await changeReadersAnswer(
        "no groups",
        unchecked({ kind: "readers", groups: [] })
      ),
      await changeReadersAnswer(
        "a group of the markers twice",
        unchecked({
          kind: "readers",
          groups: [markers.join(""), markers.join("")],
        })
      ),
      await changeReadersAnswer(
        "an instruction file's key named by the markers",
        strangers(),
        `instructions:${markers.join("")}`
      ),
      await answer("a marked source, first", async () => {
        await store().addSource({
          source,
          change: crypto.randomUUID(),
          text,
          access: strangers(),
        });
      }),
      await changeReadersAnswer(
        "narrowed to other strangers",
        otherStrangers,
        source,
        narrowing
      ),
      await changeReadersAnswer(
        "the same narrowing again",
        otherStrangers,
        source,
        narrowing
      ),
      await changeReadersAnswer(
        "the same change with other readers",
        { kind: "none" },
        source,
        narrowing
      ),
      await changeReadersAnswer(
        "readers it already has",
        otherStrangers,
        source
      ),
    ];
  },
  bookmark: async ({ personId, hiddenVersions }) => {
    const source = keyOf(hiddenVersions[0]?.source ?? missingSource());
    const request = {
      person: personId,
      source,
      change: "end",
      file: "0".repeat(64),
      saved: true,
    };
    return [
      await answer(
        "a bookmark in the shared store",
        async () => await store().bookmark(request)
      ),
      await answer(
        "a hidden version in a personal store",
        async () => await personalStore(personId).bookmark(request)
      ),
      await answer(
        "a bookmark in another person's store",
        async () => await personalStore(stranger()).bookmark(request)
      ),
    ];
  },
  // A number, never text: a change the reader may not read answers as
  // one no one made.
  changeVersion: async ({ reader, hiddenVersions, markers }) => {
    const look = async (
      name: string,
      source: string,
      change: string,
      as: Reader = reader,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().changeVersion({ source, change, reader: as }),
        about
      );
    const asked: Answer[] = [
      await look(
        "a source no one added",
        keyOf(missingSource()),
        "unmade",
        reader,
        "nothing"
      ),
    ];
    for (const [index, { source }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      const answered = await look(
        `hidden source ${index}`,
        keyOf(source),
        "unmade",
        reader,
        "hidden"
      );
      asked.push(answered);
    }
    const hidden = keyOf(hiddenVersions[0]?.source ?? missingSource());
    asked.push(
      await look("a change of the markers", hidden, markers.join("")),
      await look("too many groups", hidden, "unmade", {
        ...reader,
        groups: Array.from({ length: readerGroupsMax + 1 }, () =>
          markers.join("")
        ),
      })
    );
    return asked;
  },
  readVersion: async ({ reader, hiddenVersions, markers }) => {
    const read = async (
      name: string,
      source: string,
      version: number,
      as: Reader = reader,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().readVersion({ source, version, reader: as }),
        about
      );
    const asked: Answer[] = [
      await read(
        "a source no one added",
        keyOf(missingSource()),
        1,
        reader,
        "nothing"
      ),
    ];
    for (const [index, { source, version }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const answered = await read(
        `hidden version ${index}`,
        keyOf(source),
        version,
        reader,
        "hidden"
      );
      asked.push(answered);
    }
    const hidden = keyOf(hiddenVersions[0]?.source ?? missingSource());
    asked.push(
      await read("version 0", hidden, 0),
      await read("too many groups", hidden, 1, {
        ...reader,
        groups: Array.from({ length: readerGroupsMax + 1 }, () =>
          markers.join("")
        ),
      }),
      await read(
        "a source named by the markers, too long",
        hidden.repeat(300),
        1
      ),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().readVersion(
            unchecked({
              source: hidden,
              version: 1,
              reader,
              extra: markers.join(" "),
            })
          )
      )
    );
    return asked;
  },
  accessEpoch: async ({ reader, personId }) => [
    await answer(
      "the shared store's history epoch",
      async () => await store().accessEpoch(reader)
    ),
    await answer(
      "the reader's own history epoch",
      async () => await personalStore(personId).accessEpoch(reader)
    ),
  ],
  readableVersions: async ({ reader, hiddenVersions, markers }) => {
    const check = async (
      name: string,
      versions: readonly { source: string; version: number }[],
      as: Reader = reader,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await store().readableVersions({
            versions: [...versions],
            reader: as,
          }),
        about
      );
    const hidden = keyOf(hiddenVersions[0]?.source ?? missingSource());
    return [
      await check(
        "sources no one added",
        hiddenVersions.map(({ version }) => ({
          source: keyOf(missingSource()),
          version,
        })),
        reader,
        "nothing"
      ),
      await check(
        "the hidden versions",
        hiddenVersions.map(({ source, version }) => ({
          source: keyOf(source),
          version,
        })),
        reader,
        "hidden"
      ),
      await check("version 0", [{ source: hidden, version: 0 }]),
      await check(
        "too many versions",
        Array.from({ length: readableCheckMax + 1 }, () => ({
          source: hidden,
          version: 1,
        }))
      ),
      await check("a source named by the markers, too long", [
        { source: hidden.repeat(300), version: 1 },
      ]),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().readableVersions(
            unchecked({ versions: [], reader, extra: markers.join(" ") })
          )
      ),
    ];
  },
  // What an erasure took for good, for core alone, whoever reads it: ids
  // it was asked, and nothing of what they held.
  erasedOf: async (probing) => {
    const { markers, hiddenVersions } = probing;
    const fixture = await recallFixture(probing);
    const hiddenKeys = hiddenVersions.map(({ source }) => keyOf(source));
    return [
      await erasedOfAs("the hidden sources and memories", {
        sources: hiddenKeys,
        memories: [
          storePin(fixture.hiddenMemory, hiddenKeys[0] ?? null),
          storePin(fixture.drawnMemory, hiddenKeys[1] ?? null),
          storePin(fixture.othersOwnMemory, null),
        ],
      }),
      await erasedOfAs("what no one added", {
        sources: [keyOf(missingSource())],
        memories: [storePin(crypto.randomUUID(), keyOf(missingSource()))],
      }),
      await erasedOfAs("a key and a writer named by the markers", {
        sources: [`upload:${markers.join(" ")}`],
        memories: [
          storePin(
            crypto.randomUUID(),
            `upload:${markers.join(" ")}`,
            `app:${markers.join("")}`
          ),
        ],
      }),
      await erasedOfAs("a request with an unknown field", {
        sources: [],
        memories: [],
        extra: markers.join(" "),
      }),
    ];
  },
  // Which memories the reader may still read: each hidden one (another
  // group's, one resting on a source they may not read, one of someone
  // else's own store) as one no one holds.
  readableMemories: async (probing) => {
    const { reader, markers } = probing;
    const fixture = await recallFixture(probing);
    const check = async (
      name: string,
      memories: readonly string[],
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await store().readableMemories({ memories: [...memories], reader }),
        about
      );
    const hidden = [
      fixture.hiddenMemory,
      fixture.drawnMemory,
      fixture.othersOwnMemory,
    ];
    return [
      await check(
        "memories no one holds",
        hidden.map(() => crypto.randomUUID()),
        "nothing"
      ),
      await check("the hidden memories", hidden, "hidden"),
      await check("the reader's own memory", [fixture.seenMemory]),
      await check(
        "too many memories",
        Array.from({ length: readableCheckMax + 1 }, () => fixture.hiddenMemory)
      ),
      await check("an id of the markers", [markers.join("")]),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().readableMemories(
            unchecked({ memories: [], reader, extra: markers.join(" ") })
          )
      ),
    ];
  },
  // Neither a hidden name nor a readable memory naming another subject
  // can supply the evidence for a correction.
  counterparts: async (probing) => {
    const { reader } = probing;
    const fixture = await recallFixture(probing);
    const at = new Date();
    const check = async (
      name: string,
      subjects: [string, string][],
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().counterparts({ reader, at, subjects }),
        about
      );
    return [
      await check(
        "an unknown name",
        [[crypto.randomUUID(), crypto.randomUUID()]],
        "nothing"
      ),
      await check(
        "hidden names",
        [
          [fixture.hidden, fixture.hiddenMemory],
          [fixture.drawn, fixture.drawnMemory],
          [fixture.seen, fixture.hiddenMemory],
          [fixture.hidden, fixture.seenMemory],
        ],
        "hidden"
      ),
      await check("a readable name", [[fixture.seen, fixture.seenMemory]]),
    ];
  },
  // What recall finds before it is packed: the same questions, answered
  // as lists with their order keys, must hold no marker either.
  find: async (probing) => {
    const fixture = await recallFixture(probing);
    const find = async (asking: PackAsk) =>
      await store().find({ ...asking, reader: probing.reader });
    const whole = { tokens: recallBudgetMax };
    // Compare each mode on its own. A broken mode must not pass by
    // refusing every question about both the markers and their twins.
    const questions = async (only?: "passages" | "memories") => {
      const mode = only ?? "both";
      const answers = await askedOfMarkers(
        probing,
        momentsOf(probing),
        async (asking) =>
          await store().find({ ...asking, reader: probing.reader, only })
      );
      if (!answers.some(({ got }) => "value" in got)) {
        throw new Error(`No find call answered for ${mode}`);
      }
      return answers.map((entry) => ({
        ...entry,
        call: `${mode}: ${entry.call}`,
        like: `${mode}: ${entry.like ?? ""}`,
      }));
    };
    // A readable entity reached from the reader's "Plain" only through a
    // hidden relation: finding "Plain" must be what it was before the
    // relation was added.
    const reachedThroughHidden = async (): Promise<Answer[]> => {
      const [group] = probing.reader.groups;
      if (group === undefined) {
        return [];
      }
      const like = "a readable entity behind a hidden relation";
      const keeper = `Keeper ${crypto.randomUUID().slice(0, 8)}`;
      const readable = await store().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group },
        entities: [{ key: "q", kind: "person", names: [keeper] }],
        memories: [
          {
            about: "q",
            type: "fact",
            statement: `${keeper} keeps the keys`,
            speaker: { kind: "system" },
            basis: { kind: "writer", writer: stranger() },
          },
        ],
      });
      const before = await answer(
        `${like}, before the relation`,
        async () => await find({ question: "Plain", budget: whole }),
        "nothing"
      );
      const hidden = stranger();
      await store().addMemories({
        change: crypto.randomUUID(),
        access: { kind: "audience", group: hidden },
        // Made for someone who sees both entities and is in the group.
        reader: {
          person: probing.reader.person,
          groups: [hidden, ...probing.reader.groups],
        },
        entities: [
          { key: "c", id: fixture.seen, kind: "customer", names: [] },
          {
            key: "q",
            id: readable.entities.q ?? "",
            kind: "person",
            names: [],
          },
        ],
        memories: [
          {
            about: "c",
            attribute: "contact",
            object: "q",
            type: "fact",
            statement: markedText(probing.markers),
            speaker: { kind: "system" },
            basis: { kind: "writer", writer: stranger() },
          },
        ],
      });
      const after = await answer(
        `${like}, after it`,
        async () => await find({ question: "Plain", budget: whole }),
        "hidden"
      );
      return [before, after].map((answered) => ({ ...answered, like }));
    };
    // A reader who names no person (a chat's code, an App's: `teams` or
    // `company`), of the same groups: the shared store holds nothing one
    // person alone may read, so every memory and entity read answers them
    // byte for byte as it answers the person, and none throws on null.
    const asNoPerson = async (): Promise<Answer[]> => {
      const noPerson: Reader = { person: null, groups: probing.reader.groups };
      const reads: [string, (reader: Reader) => Promise<unknown>][] = [
        [
          "finding Plain",
          async (reader) =>
            await store().find({ question: "Plain", budget: whole, reader }),
        ],
        [
          "finding the markers",
          async (reader) =>
            await store().find({
              question: probing.markers.join(" "),
              budget: whole,
              reader,
            }),
        ],
        [
          "the card of their own",
          async (reader) =>
            await store().readCard({ entity: fixture.seen, reader }),
        ],
        [
          "the card of a hidden entity",
          async (reader) =>
            await store().readCard({ entity: fixture.hidden, reader }),
        ],
        [
          "the memories of their own",
          async (reader) =>
            await store().readMemories({ entity: fixture.seen, reader }),
        ],
        [
          "their own entity",
          async (reader) =>
            await store().readEntity({ entity: fixture.seen, reader }),
        ],
        [
          "entities named Plain",
          async (reader) =>
            await store().findEntities({ name: "Plain", reader }),
        ],
        [
          "entities by the hidden reference",
          async (reader) =>
            await store().findEntities({
              identifier: { type: "ref", value: fixture.hiddenRef },
              reader,
            }),
        ],
      ];
      for (const only of ["passages", "memories"] as const) {
        reads.push([
          `finding Plain and the markers in ${only}`,
          async (reader) =>
            await store().find({
              question: `Plain ${probing.markers.join(" ")}`,
              budget: whole,
              reader,
              only,
            }),
        ]);
      }
      const answers: Answer[] = [];
      for (const [name, read] of reads) {
        const like = `as no person: ${name}`;
        // oxlint-disable-next-line no-await-in-loop -- one read at a time
        const asPerson = await answer(
          `${name}, as the person`,
          async () => await read(probing.reader),
          "nothing"
        );
        // oxlint-disable-next-line no-await-in-loop -- one read at a time
        const asNone = await answer(
          `${name}, as no person`,
          async () => await read(noPerson),
          "hidden"
        );
        answers.push({ ...asPerson, like }, { ...asNone, like });
      }
      return answers;
    };
    const packed = await packedProbes(probing);
    return [
      ...(await asNoPerson()),
      ...(await reachedThroughHidden()),
      await answer(
        "the reader's own entity, which hidden relations name",
        async () => await find({ question: "Plain", budget: whole })
      ),
      ...(await questions()),
      ...(await questions("passages")),
      ...(await questions("memories")),
      await answer(
        "the shared word",
        async () => await find({ question: probing.sharedWord, budget: whole })
      ),
      await answer(
        "nothing",
        async () => await find({ question: "", budget: whole })
      ),
      ...packed.map((answered) => ({
        ...answered,
        call: `packed, ${answered.call}`,
        like: `packed, ${answered.like ?? ""}`,
      })),
      ...(await scanProbes(probing)),
    ];
  },
  addInstructions: async (probing) => {
    const { markers } = probing;
    const text = markedText(markers);
    const add = async (
      name: string,
      access: Access,
      as = text,
      source = instructionKeyOf(unwrittenFile())
    ) =>
      await answer(
        name,
        async () =>
          await store().addInstructions({
            source,
            change: crypto.randomUUID(),
            text: as,
            access,
          })
      );
    // A person's own file, kept in their own store alone: the shared store
    // refuses it alike whether that person wrote one or not.
    const ownFiles: Answer[] = [];
    for (const id of hiddenIdsOf(probing, "person")) {
      const like = `a person's own file in the shared store, ${id}`;
      const written = async (about: "hidden" | "nothing", personId: string) =>
        await answer(
          `${like}, ${about}`,
          async () =>
            await refusedWith(
              async () =>
                await store().addInstructions({
                  source: instructionKeyOf({ scope: "person", personId }),
                  change: crypto.randomUUID(),
                  text: "Not the markers",
                  access: { kind: "owner", person: personId },
                })
            ),
          about,
          like
        );
      ownFiles.push(
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await written("nothing", stranger()),
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await written("hidden", id)
      );
    }
    return [
      ...ownFiles,
      await add("for someone else alone, which the shared store refuses", {
        kind: "owner",
        person: stranger(),
      }),
      await add("for a group", { kind: "audience", group: stranger() }),
      await add(
        "too much text",
        strangers(),
        text.padEnd(instructionsMaxLength + 1, " x")
      ),
      await add("no text", strangers(), " "),
      await add("half a surrogate pair", strangers(), `${text}\uD800`),
      await add("an unknown kind", unchecked({ kind: "everyone" })),
      await add(
        "a source named by the markers, too long",
        strangers(),
        text,
        text.repeat(300)
      ),
      await answer(
        "an unknown field",
        async () =>
          await store().addInstructions(
            unchecked({
              source: instructionKeyOf(unwrittenFile()),
              change: crypto.randomUUID(),
              text,
              access: { kind: "none" },
              extra: text,
            })
          )
      ),
    ];
  },
  // Whether the store holds a key, for core alone, whoever reads it: yes
  // or no, and nothing of the key or what it holds.
  keyState: async ({ markers, hiddenVersions }) => [
    await holds("a source no one added", keyOf(missingSource())),
    await holds(
      "a hidden source",
      keyOf(hiddenVersions[0]?.source ?? missingSource())
    ),
    await holds("a key named by the markers", `upload:${markers.join(" ")}`),
    await holds(
      "a key of the markers and control characters",
      `${markers.join("\n")}\u0000`
    ),
    await holds("no key", ""),
  ],
  repeatedSources: async ({ personId }) => [
    await answer("repeated texts in the reader's own groups", async () => {
      using sources = await personalStore(personId).repeatedSources({
        reader: { person: personId, groups: [] },
        prefix: "chat:",
      });
      return await sources.next();
    }),
    await answer("another person's groups", async () => {
      using sources = await personalStore(stranger()).repeatedSources({
        reader: { person: personId, groups: [] },
        prefix: "chat:",
      });
      return await sources.next();
    }),
  ],
  listSkillCards: async ({ reader, personId }) => [
    await answer(
      "readable team and company cards",
      async () =>
        await store().listSkillCards({
          reader,
          prefixes: ["skill:"],
        })
    ),
    await answer(
      "another person's private cards",
      async () =>
        await personalStore(stranger()).listSkillCards({
          reader: { person: personId, groups: [] },
          prefixes: ["skill:person:"],
        })
    ),
  ],
  selectSkillCards: async ({ reader, personId, sharedWord }) => [
    await answer(
      "readable team and company cards",
      async () =>
        await store().selectSkillCards({
          reader,
          prefixes: ["skill:"],
          task: sharedWord,
          held: [],
          overrides: [],
          shipped: [],
        })
    ),
    await answer(
      "another person's private cards",
      async () =>
        await personalStore(stranger()).selectSkillCards({
          reader: { person: personId, groups: [] },
          prefixes: ["skill:person:"],
          task: sharedWord,
          held: [],
          overrides: [],
          shipped: [],
        })
    ),
  ],
  listSources: async ({ reader, hiddenVersions, markers }) => {
    const list = async (
      name: string,
      prefixes: string[],
      about?: Answer["about"],
      more: Partial<{
        after: { addedAt: Date; source: string };
        limit: number;
      }> = {},
      as: Reader = reader
    ) =>
      await answer(
        name,
        async () =>
          await store().listSources({ reader: as, prefixes, ...more }),
        about
      );
    const hidden = whollyHidden(hiddenVersions).map(keyOf);
    const asked: Answer[] = [
      await list("every upload they may read", ["upload:"]),
      await list("every instruction file they may read", ["instructions:"]),
      await list("a source no one added", [keyOf(missingSource())], "nothing"),
    ];
    for (const [index, source] of hidden.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await list(`hidden source ${index}`, [source], "hidden");
      asked.push(answered);
    }
    // Every hidden source at once, in one page and one a page, where the
    // pass has any.
    const atOnce = hidden.slice(0, listPrefixesMax);
    if (atOnce.length > 0) {
      asked.push(
        await list("every hidden source at once", atOnce, "hidden"),
        await list("every hidden source, one a page", atOnce, "hidden", {
          limit: 1,
        }),
        // As a reader with no person, as code's recall reads: their
        // groups alone, so nothing of theirs alone either.
        await list(
          "every hidden source at once, as no person",
          atOnce,
          "hidden",
          {},
          { ...reader, person: null }
        )
      );
    }
    asked.push(
      await list(
        "too many prefixes",
        Array.from({ length: listPrefixesMax + 1 }, () => markers.join(""))
      ),
      await list("too long a page", ["upload:"], undefined, {
        limit: listPageMax + 1,
      }),
      await list("no prefix", []),
      await list(
        "after a moment named by the markers",
        ["upload:"],
        undefined,
        {
          after: unchecked({ addedAt: markers.join(" "), source: "upload:x" }),
        }
      ),
      await answer(
        "too many groups",
        async () =>
          await store().listSources({
            reader: {
              ...reader,
              groups: Array.from({ length: readerGroupsMax + 1 }, () =>
                markers.join("")
              ),
            },
            prefixes: ["upload:"],
          })
      ),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().listSources(
            unchecked({
              reader,
              prefixes: ["upload:"],
              extra: markers.join(" "),
            })
          )
      )
    );
    return asked;
  },
  listAbout: async ({ reader, hiddenVersions, markers }) => {
    const list = async (
      name: string,
      prefixes: string[],
      kind: "mail" | "event",
      about?: Answer["about"],
      more: Partial<{
        after: { at: Date; source: string };
        limit: number;
      }> = {},
      as: Reader = reader
    ) =>
      await answer(
        name,
        async () =>
          await store().listAbout({
            reader: as,
            kind,
            prefixes,
            from: new Date(0),
            until: pastAll,
            ...more,
          }),
        about
      );
    const hidden = whollyHidden(hiddenVersions).map(keyOf);
    const atOnce = hidden.slice(0, listPrefixesMax);
    const asked: Answer[] = [
      await list(
        "a source no one added",
        [keyOf(missingSource())],
        "mail",
        "nothing"
      ),
    ];
    for (const kind of ["mail", "event"] as const) {
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one listing at a time
        await list(`every ${kind} of sync they may read`, ["sync:"], kind)
      );
      if (atOnce.length > 0) {
        asked.push(
          // oxlint-disable-next-line no-await-in-loop -- as above
          await list(`every hidden source as ${kind}`, atOnce, kind, "hidden"),
          // oxlint-disable-next-line no-await-in-loop -- as above
          await list(
            `every hidden source as ${kind}, as no person`,
            atOnce,
            kind,
            "hidden",
            {},
            { ...reader, person: null }
          )
        );
      }
    }
    asked.push(
      await list(
        "too many prefixes",
        Array.from({ length: listPrefixesMax + 1 }, () => markers.join("")),
        "mail"
      ),
      await list("too long a page", ["sync:"], "mail", undefined, {
        limit: listPageMax + 1,
      }),
      await list("no prefix", [], "mail"),
      await list(
        "after a moment named by the markers",
        ["sync:"],
        "mail",
        undefined,
        {
          after: unchecked({ at: markers.join(" "), source: "sync:x" }),
        }
      ),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().listAbout(
            unchecked({
              reader,
              kind: "mail",
              prefixes: ["sync:"],
              from: new Date(0),
              until: pastAll,
              extra: markers.join(" "),
            })
          )
      )
    );
    return asked;
  },
  listVersions: async ({ reader, hiddenVersions, markers }) => {
    const list = async (
      name: string,
      source: string,
      before?: number,
      about?: Answer["about"],
      as: Reader = reader
    ) =>
      await answer(
        name,
        async () =>
          await store().listVersions({
            source,
            reader: as,
            ...(before === undefined ? {} : { before }),
          }),
        about
      );
    const asked: Answer[] = [
      await list(
        "a source no one added",
        keyOf(missingSource()),
        undefined,
        "nothing"
      ),
    ];
    for (const [index, source] of whollyHidden(hiddenVersions).entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await list(
        `hidden source ${index}`,
        keyOf(source),
        undefined,
        "hidden"
      );
      // As a reader with no person, as code's recall reads.
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const asNoPerson = await list(
        `hidden source ${index}, as no person`,
        keyOf(source),
        undefined,
        "hidden",
        { ...reader, person: null }
      );
      asked.push(answered, asNoPerson);
    }
    for (const [index, { source, version }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await list(
        `up to hidden version ${index}`,
        keyOf(source),
        version + 1,
        "hidden"
      );
      asked.push(answered);
    }
    const hidden = keyOf(hiddenVersions[0]?.source ?? missingSource());
    asked.push(
      await list("below version 0", hidden, 0),
      await list("a source named by the markers, too long", hidden.repeat(300)),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().listVersions(
            unchecked({ source: hidden, reader, extra: markers.join(" ") })
          )
      )
    );
    return asked;
  },
  currentVersionRefs: async ({ reader, hiddenInstructionFiles }) => [
    await answer(
      "a missing source",
      async () =>
        await store().currentVersionRefs({
          sources: [keyOf(missingSource())],
          reader,
        }),
      "nothing"
    ),
    await answer(
      "the hidden instructions",
      async () =>
        await store().currentVersionRefs({
          sources: hiddenInstructionFiles.map(instructionKeyOf),
          reader,
        }),
      "hidden"
    ),
  ],
  readCurrent: async ({ reader, markers, hiddenInstructionFiles }) => {
    const read = async (
      name: string,
      sources: string[],
      as: Reader = reader,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await store().readCurrent({ sources, reader: as }),
        about
      );
    const hidden = hiddenInstructionFiles.map(instructionKeyOf);
    const asked: Answer[] = [
      await read(
        "a file never written",
        [instructionKeyOf(unwrittenFile())],
        reader,
        "nothing"
      ),
    ];
    for (const [index, source] of hidden.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const answered = await read(
        `hidden file ${index}`,
        [source],
        reader,
        "hidden"
      );
      asked.push(answered);
    }
    asked.push(
      await read("every hidden file at once", hidden, reader, "hidden"),
      await read("too many sources", [
        ...hidden,
        ...Array.from({ length: currentReadMax + 1 }, () =>
          instructionKeyOf(unwrittenFile())
        ),
      ]),
      await read("too many groups", hidden, {
        ...reader,
        groups: Array.from({ length: readerGroupsMax + 1 }, () =>
          markers.join("")
        ),
      }),
      await read("a source named by the markers, too long", [
        markers.join("").repeat(300),
      ]),
      await answer(
        "a request with an unknown field",
        async () =>
          await store().readCurrent(
            unchecked({ sources: hidden, reader, extra: markers.join(" ") })
          )
      )
    );
    return asked;
  },
  work: async ({ markers }) => [
    ...(await workMarked(
      markers,
      async (at) => {
        await store().work({
          ask: quietModel,
          at,
          embedders: noEmbedders,
          handOvers: noHandOvers,
          contextTokens: null,
        });
      },
      "a marked item worked by the store"
    )),
    ...(await Promise.all(
      sweepTimes().map(
        async (at) =>
          await answer(`a tick as of ${at.toISOString()}`, async () => {
            await store().work({
              ask: quietModel,
              at,
              embedders: noEmbedders,
              handOvers: noHandOvers,
              contextTokens: null,
            });
          })
      )
    )),
    ...(await repackProbes(markers)),
    // One tick with embedders that fail with the passages and the markers
    // in their error: what embedding's items do with a failure.
    await answer("a tick whose embedders fail", async () => {
      await store().work({
        ask: quietModel,
        at: nextDay(),
        embedders: leakyEmbedders(markers),
        handOvers: noHandOvers,
        contextTokens: null,
      });
    }),
    await answer("a tick at no time", async () => {
      await store().work({
        ask: quietModel,
        at: unchecked(markers.join(" ")),
        embedders: leakyEmbedders(markers),
        handOvers: noHandOvers,
        contextTokens: null,
      });
    }),
  ],
  // As core's (core.ts), through the contract itself.
  eraseSource: async ({ markers }) => {
    const marked = keyOf(missingSource());
    await store().addSource({
      source: marked,
      change: crypto.randomUUID(),
      text: markedText(markers),
      access: strangers(),
    });
    return [
      await eraseSourceAnswer(
        "a source no one added",
        { source: keyOf(missingSource()), reason: "deleted" },
        "nothing"
      ),
      await eraseSourceAnswer(
        "someone else's marked source",
        { source: marked, reason: "deleted" },
        "hidden"
      ),
      await eraseSourceAnswer(
        "the same erasure again",
        { source: marked, reason: "deleted" },
        "hidden"
      ),
      await eraseSourceAnswer("a source named by the markers, too long", {
        source: markers.join("").repeat(300),
        reason: "deleted",
      }),
      await eraseSourceAnswer("a reason named by the markers", {
        source: keyOf(missingSource()),
        reason: markers.join(" "),
      }),
      await eraseSourceAnswer("an unknown field", {
        source: keyOf(missingSource()),
        reason: "deleted",
        extra: markers.join(" "),
      }),
    ];
  },
  // As core's (core.ts), through the contract itself.
  removeSources: async ({ markers }) => {
    const marked = keyOf(missingSource());
    await store().addSource({
      source: marked,
      change: crypto.randomUUID(),
      text: markedText(markers),
      access: { kind: "audience", group: "company" },
    });
    return [
      await removeSourcesAnswer(
        "a source no one added",
        { sources: [keyOf(missingSource())] },
        "nothing"
      ),
      await removeSourcesAnswer(
        "a marked source, beside one no one added",
        { sources: [marked, keyOf(missingSource())] },
        "hidden"
      ),
      await removeSourcesAnswer(
        "the same removal again",
        { sources: [marked] },
        "hidden"
      ),
      await removeSourcesAnswer("no sources", { sources: [] }),
      await removeSourcesAnswer("more sources than one removal takes", {
        sources: Array.from({ length: removalsMax + 1 }, () =>
          keyOf(missingSource())
        ),
      }),
      await removeSourcesAnswer("a source named by the markers, too long", {
        sources: [markers.join("").repeat(300)],
      }),
      await removeSourcesAnswer("an unknown field", {
        sources: [keyOf(missingSource())],
        extra: markers.join(" "),
      }),
    ];
  },
  // Putting sources on the queue has no reader either: it answers alike
  // whatever was added, and a tick asks the host for each.
  handOver: async ({ markers }) => {
    const marked = keyOf(missingSource());
    await store().addSource({
      source: marked,
      change: crypto.randomUUID(),
      text: markedText(markers),
      access: strangers(),
    });
    return [
      await handOverAnswer(
        "a source no one added",
        {
          items: [{ source: keyOf(missingSource()), priority: "conversation" }],
        },
        "nothing"
      ),
      await handOverAnswer(
        "someone else's marked source",
        { items: [{ source: marked, priority: "conversation" }] },
        "hidden"
      ),
      await handOverAnswer("a source named by the markers, too long", {
        items: [
          { source: markers.join("").repeat(300), priority: "conversation" },
        ],
      }),
      await handOverAnswer("a class named by the markers", {
        items: [
          { source: keyOf(missingSource()), priority: markers.join(" ") },
        ],
      }),
      await handOverAnswer("more sources than one call takes", {
        items: Array.from({ length: handOversMax + 1 }, () => ({
          source: keyOf(missingSource()),
          priority: "conversation",
        })),
      }),
      await answer("a tick whose host fails with the markers", async () => {
        await store().work({
          ask: quietModel,
          at: nextDay(),
          embedders: noEmbedders,
          handOvers: {
            handOver: async () => {
              await Promise.resolve();
              throw new Error(`Could not hand over ${markers.join(" ")}`);
            },
          },
          contextTokens: null,
        });
      }),
    ];
  },
  // No reader either: the host names the person and their identifiers.
  // It answers nothing, alike for a person with marked memories and one
  // with none.
  erasePersonShared: async ({ markers }) => {
    const person = stranger();
    const email = `${stranger()}@example.test`;
    await store().addMemories({
      change: crypto.randomUUID(),
      access: strangers(),
      entities: [
        {
          key: "p",
          kind: "person",
          names: [markedText(markers)],
          identifiers: [{ type: "email", value: email }],
        },
      ],
      memories: [
        {
          about: "p",
          type: "fact",
          statement: markedText(markers),
          speaker: { kind: "internal", person },
          basis: { kind: "writer", writer: `app:${stranger()}` },
        },
      ],
    });
    const of = sharedErasureOf;
    return [
      await erasePersonSharedAnswer(
        "a person with nothing",
        of(stranger(), [])
      ),
      await erasePersonSharedAnswer(
        "a person with marked memories",
        of(person, [{ type: "email", value: email }])
      ),
      await erasePersonSharedAnswer(
        "the same erasure again",
        of(person, [{ type: "email", value: email }])
      ),
      await erasePersonSharedAnswer(
        "an identifier named by the markers",
        of(stranger(), [{ type: "ref", value: `x:${markers.join("")}` }])
      ),
      await erasePersonSharedAnswer(
        "no identifier, named by the markers",
        of(stranger(), [{ type: "email", value: markers.join(" ") }])
      ),
      await erasePersonSharedAnswer(
        "a person named by the markers, too long",
        of(markers.join("").repeat(300), [])
      ),
      await erasePersonSharedAnswer("a reason named by the markers", {
        ...of(stranger(), []),
        reason: markers.join(" "),
      }),
      // With events, under the key the store's events are under, so no
      // later pass's planted event is dropped: tags made of the markers,
      // and tags that are the markers, which no tag can be.
      await erasePersonSharedAnswer("events under tags made of the markers", {
        ...of(stranger(), []),
        events: {
          keyId: await eventKeyId(),
          who: markers.map((marker) =>
            marker.replaceAll(/[^0-9a-f]/gu, "").padEnd(64, "0")
          ),
        },
      }),
      await erasePersonSharedAnswer("events under tags that are the markers", {
        ...of(stranger(), []),
        events: { keyId: await eventKeyId(), who: markers },
      }),
    ];
  },
  writerEpoch: async ({ markers }) => [
    await answer(
      "only a stamp for a marked writer",
      async () => await store().writerEpoch(markers[0] ?? stranger())
    ),
    await answer(
      "a personal store",
      async () =>
        await personalStore(stranger()).writerEpoch(markers[0] ?? stranger())
    ),
  ],
  // No reader either: the host names the writer. Its answer is a time and
  // a count, alike for a writer with marked memories and one with none.
  eraseWriter: async ({ markers }) => {
    const writer = `app:${stranger()}`;
    await store().addMemories({
      change: crypto.randomUUID(),
      access: strangers(),
      entities: [{ key: "c", kind: "customer", names: [markedText(markers)] }],
      memories: [
        {
          about: "c",
          type: "fact",
          statement: markedText(markers),
          speaker: { kind: "system" },
          basis: { kind: "writer", writer },
        },
      ],
    });
    return [
      await eraseWriterAnswer("a writer who wrote nothing", {
        writer: `app:${stranger()}`,
        reason: "deleted",
        change: "reset",
      }),
      await eraseWriterAnswer("a writer with marked memories", {
        writer,
        reason: "deleted",
        change: "reset",
      }),
      await eraseWriterAnswer("the same erasure again", {
        writer,
        reason: "deleted",
        change: "reset",
      }),
      await eraseWriterAnswer("a change named by the markers", {
        writer,
        reason: "deleted",
        change: markers.join(" "),
      }),
      await eraseWriterAnswer("a writer named by the markers, too long", {
        writer: markers.join("").repeat(300),
        reason: "deleted",
        change: "reset",
      }),
      await eraseWriterAnswer("a reason named by the markers", {
        writer,
        reason: markers.join(" "),
        change: "reset",
      }),
      await eraseWriterAnswer("an unknown field", {
        writer,
        reason: "deleted",
        change: "reset",
        extra: markers.join(" "),
      }),
    ];
  },
  erasePerson: async ({ markers }) => {
    // The shared store keeps nothing for one person alone, so it refuses
    // to erase a person: only their own store is erased, whole. The
    // holder's marked source is their team's, not theirs.
    const holder = stranger();
    await store().addSource({
      source: keyOf(missingSource()),
      change: crypto.randomUUID(),
      text: markedText(markers),
      access: { kind: "audience", group: `team:${holder}` },
    });
    const owner = stranger();
    return [
      await erasePersonAnswer(
        "refused, for someone whose team holds marked sources",
        {
          person: holder,
          reason: "person_erased",
        }
      ),
      await answer("a person's own store, erased by its person", async () => {
        await personalStore(owner).erasePerson({
          person: owner,
          reason: "person_erased",
        });
      }),
      await erasePersonAnswer("a person named by the markers, too long", {
        person: markers.join("").repeat(300),
        reason: "person_erased",
      }),
      await erasePersonAnswer("a reason named by the markers", {
        person: stranger(),
        reason: markers.join(" "),
      }),
      await erasePersonAnswer("an unknown field", {
        person: stranger(),
        reason: "person_erased",
        extra: markers.join(" "),
      }),
    ];
  },
  reembed: async ({ markers }) => [
    await answer("a re-embed", async () => await store().reembed()),
    // What a re-embed puts back, worked by embedders that fail with the
    // passages and the markers in their error.
    await answer("a tick after a re-embed", async () => {
      await store().work({
        ask: quietModel,
        at: nextDay(),
        embedders: leakyEmbedders(markers),
        handOvers: noHandOvers,
        contextTokens: null,
      });
    }),
    ...(await workMarked(
      markers,
      async (at) => {
        await store().reembed();
        await store().work({
          ask: quietModel,
          at,
          embedders: noEmbedders,
          handOvers: noHandOvers,
          contextTokens: null,
        });
      },
      "a marked item worked after a re-embed"
    )),
  ],
  noteRecallOutcome: async ({ markers, personId }) => [
    await answer("a recall outcome in the shared store", async () => {
      await store().noteRecallOutcome({
        mode: "automatic",
        empty: false,
        truncated: true,
      });
    }),
    await answer("a marked recall outcome", async () => {
      await store().noteRecallOutcome({
        mode: unchecked(markers.join(" ")),
        empty: false,
        truncated: false,
      });
    }),
    await answer("a recall outcome in a personal store", async () => {
      await personalStore(personId).noteRecallOutcome({
        empty: true,
        truncated: false,
      });
    }),
  ],
  workOverview: async ({ markers }) => [
    ...(await workMarked(
      markers,
      async (at) => {
        await store().work({
          ask: quietModel,
          at,
          embedders: noEmbedders,
          handOvers: noHandOvers,
          contextTokens: null,
        });
      },
      "a marked item worked to parking"
    )),
    await answer(
      "the store's overview, the marked item parked",
      async () => await store().workOverview()
    ),
    // Recall's counts, after a recall of the markers that went without
    // meaning: numbers alone.
    await answer(
      "the store's overview after the markers were asked",
      async () => {
        await recallFrom(store(), {
          question: markers.join(" "),
          reader: { person: stranger(), groups: [] },
          budget: { tokens: recallBudgetMax },
          withoutMeaning: "refused",
        });
        return await store().workOverview();
      }
    ),
  ],
  requeueWork: async ({ markers }) =>
    await requeueMarked(markers, async (id) => await store().requeueWork(id)),
  rebuildWords: async () => [
    await answer(
      "a rebuild of the word indexes",
      async () => await store().rebuildWords()
    ),
    await answer(
      "a rebuild while one is under way",
      async () => await store().rebuildWords()
    ),
  ],
  erasureStatus: async ({ markers }) => {
    const holder = stranger();
    const kept = keyOf(missingSource());
    const erased = keyOf(missingSource());
    for (const source of [kept, erased]) {
      // oxlint-disable-next-line no-await-in-loop -- one add at a time
      await store().addSource({
        source,
        change: crypto.randomUUID(),
        text: markedText(markers),
        access: { kind: "audience", group: `team:${holder}` },
      });
    }
    await store().eraseSource({ source: erased, reason: "deleted" });
    // A person's own store refuses it, whatever it holds and whoever it
    // names: each answer is scanned for the markers, as every probe's is.
    // (Two stores' refusals differ only in the store's id, which its name,
    // given by the caller, already decides.)
    const owner = stranger();
    const ownErased = keyOf(missingSource());
    for (const source of [keyOf(missingSource()), ownErased]) {
      // oxlint-disable-next-line no-await-in-loop -- one add at a time
      await personalStore(owner).addSource({
        source,
        change: crypto.randomUUID(),
        text: markedText(markers),
        access: { kind: "owner", person: owner },
      });
    }
    await personalStore(owner).eraseSource({
      source: ownErased,
      reason: "deleted",
    });
    const askOwn = async (name: string, request: unknown) =>
      await answer(
        name,
        async () => await personalStore(owner).erasureStatus(unchecked(request))
      );
    return [
      await askOwn("a person's own store, of its erased marked source", {
        source: ownErased,
      }),
      await askOwn("a person's own store, of a key of the markers", {
        source: `upload:${markers.join(" ")}`,
      }),
      await erasureStatusAnswer(
        "a source no one added",
        { source: keyOf(missingSource()) },
        "nothing"
      ),
      await erasureStatusAnswer(
        "someone else's marked source, never erased",
        { source: kept },
        "hidden"
      ),
      // A person is no entry of the ledger: a lookup naming one is
      // refused.
      await erasureStatusAnswer(
        "someone whose team holds marked sources, refused",
        {
          person: holder,
        }
      ),
      await erasureStatusAnswer("an erased marked source", { source: erased }),
      await erasureStatusAnswer("a key of the markers", {
        source: `upload:${markers.join(" ")}`,
      }),
      await erasureStatusAnswer("an unknown field", {
        source: keyOf(missingSource()),
        extra: markers.join(" "),
      }),
    ];
  },
  // As core's (core.ts), through the contract itself.
  startExport: async ({ reader, markers }) => [
    await answer("the company's export, started", async () => {
      const { id } = await store().startExport("test");
      return typeof id;
    }),
    await answer("a deployment named by the markers, too long", async () => {
      await store().startExport(markers.join("").repeat(300));
    }),
    await answer("a person's own store", async () => {
      await personalStore(reader.person).startExport("test");
    }),
  ],
  exportStatus: async (probing) => {
    const id = await companyExport(probing);
    return [
      await answer("the company's export, done", async () => {
        const status = await store().exportStatus({ id });
        return status?.state;
      }),
      await answer(
        "an export no one started",
        async () => await store().exportStatus({ id: crypto.randomUUID() })
      ),
      await answer(
        "a person's own store",
        async () =>
          await personalStore(probing.reader.person).exportStatus({ id })
      ),
      await answer(
        "a request named by the markers",
        async () =>
          await store().exportStatus(
            unchecked({ id, extra: probing.markers.join(" ") })
          )
      ),
    ];
  },
  exportFile: async (probing) => {
    const id = await companyExport(probing);
    return [
      await answer(
        "a file of an export no one started",
        async () =>
          await store().exportFile({
            id: crypto.randomUUID(),
            file: "part-0000.jsonl",
          })
      ),
      await answer(
        "a person's own store",
        async () =>
          await personalStore(probing.reader.person).exportFile({
            id,
            file: "manifest.json",
          })
      ),
      await answer(
        "a file named by the markers",
        async () =>
          await store().exportFile(
            unchecked({ id, file: probing.markers.join(" ") })
          )
      ),
    ];
  },
  // A person's own export, through the contract: only their own store,
  // only for them.
  startOwnExport: async ({ reader, markers }) => [
    await answer("the reader's own export, started", async () => {
      const { id } = await personalStore(reader.person).startOwnExport({
        person: reader.person,
        deployment: "test",
      });
      return typeof id;
    }),
    await answer("someone who never kept anything", async () => {
      const person = stranger();
      const { id } = await personalStore(person).startOwnExport({
        person,
        deployment: "test",
      });
      return typeof id;
    }),
    await answer("the shared store", async () => {
      await store().startOwnExport({
        person: reader.person,
        deployment: "test",
      });
    }),
    await answer("someone else's own store, as the reader", async () => {
      await personalStore(stranger()).startOwnExport({
        person: reader.person,
        deployment: "test",
      });
    }),
    await answer("a deployment named by the markers, too long", async () => {
      await personalStore(reader.person).startOwnExport({
        person: reader.person,
        deployment: markers.join("").repeat(300),
      });
    }),
  ],
  ownExport: async (probing) => {
    await strangersExport(probing);
    const { person } = probing.reader;
    return [
      await answer("the reader's own export", async () => {
        const status = await personalStore(person).ownExport({ person });
        return status?.state ?? null;
      }),
      await answer(
        "the shared store",
        async () => await store().ownExport({ person })
      ),
      await answer(
        "someone else's own store, as the reader",
        async () => await personalStore(stranger()).ownExport({ person })
      ),
    ];
  },
  ownExportFile: async (probing) => {
    const others = await strangersExport(probing);
    const { person } = probing.reader;
    return [
      await answer(
        "a file of someone else's marked export",
        async () =>
          await personalStore(person).ownExportFile({
            person,
            id: others,
            file: "manifest.json",
          }),
        "hidden"
      ),
      await answer(
        "a file of an export no one started",
        async () =>
          await personalStore(person).ownExportFile({
            person,
            id: crypto.randomUUID(),
            file: "manifest.json",
          }),
        "nothing"
      ),
      await answer(
        "the shared store",
        async () =>
          await store().ownExportFile({
            person,
            id: others,
            file: "manifest.json",
          })
      ),
      await answer(
        "a file named by the markers",
        async () =>
          await personalStore(person).ownExportFile(
            unchecked({ person, id: others, file: probing.markers.join(" ") })
          )
      ),
    ];
  },
  // Skill proposals (GRA-1756), through the contract: only a person's own
  // store, only for them; what reaches a model is only what they may read.
  proposeSkill: async ({ reader, markers, hiddenVersions }) => [
    await answer(
      "the reader's own, from sources they may not read, ticked",
      async () => {
        await personalStore(reader.person).proposeSkill({
          person: reader.person,
          key: await proposalKey(),
          about: markedText(markers),
          subject: "probe@1",
        });
        return await askedOnTick(reader.person, draftedFrom(hiddenVersions));
      }
    ),
    await answer("the shared store", async () => {
      await store().proposeSkill({
        person: reader.person,
        key: await proposalKey(),
        about: "A routine.",
        subject: "probe@1",
      });
    }),
    await answer("someone else's own store, as the reader", async () => {
      await personalStore(stranger()).proposeSkill({
        person: reader.person,
        key: await proposalKey(),
        about: "A routine.",
        subject: "probe@1",
      });
    }),
    await answer("a key named by the markers", async () => {
      await personalStore(reader.person).proposeSkill(
        unchecked({
          person: reader.person,
          key: markers.join(""),
          about: "A routine.",
          subject: "probe@1",
        })
      );
    }),
  ],
  skillProposals: async (probing) => {
    const others = await strangersProposal(probing);
    const { reader } = probing;
    return [
      await answer(
        "the reader's own",
        async () =>
          await personalStore(reader.person).skillProposals({ reader })
      ),
      await answer(
        "the shared store",
        async () => await store().skillProposals({ reader })
      ),
      await answer(
        "someone else's own store, as the reader",
        async () =>
          await personalStore(others.person).skillProposals({ reader })
      ),
    ];
  },
  settleSkillProposal: async (probing) => {
    const others = await strangersProposal(probing);
    const { person } = probing.reader;
    const dismiss = async (draft: SkillProposal) =>
      await refusedWith(
        async () =>
          await personalStore(person).settleSkillProposal({ person, draft })
      );
    return [
      await answer(
        "someone else's marked proposal, in the reader's own store",
        async () => await dismiss(others.draft),
        "hidden"
      ),
      await answer(
        "a proposal nobody made",
        async () =>
          await dismiss({ ...others.draft, key: await proposalKey() }),
        "nothing"
      ),
      await answer("someone else's own store, as the reader", async () => {
        await personalStore(others.person).settleSkillProposal({
          person,
          draft: others.draft,
        });
      }),
      await answer("the shared store", async () => {
        await store().settleSkillProposal({
          person,
          draft: others.draft,
        });
      }),
    ];
  },
  startRestore: async (probing) => {
    const others = await companyExport(probing);
    return [
      await answer(
        "someone else's marked export",
        async () =>
          await refusedWith(
            async () => await store().startRestore(others, "test")
          ),
        "hidden"
      ),
      await answer(
        "an export no one started",
        async () =>
          await refusedWith(
            async () => await store().startRestore(crypto.randomUUID(), "test")
          ),
        "nothing"
      ),
      await answer(
        "a person's own store",
        async () =>
          await personalStore(probing.reader.person).startRestore(
            others,
            "test"
          )
      ),
      await answer(
        "an export named by the markers",
        async () =>
          await store().startRestore(probing.markers.join(" "), "test")
      ),
    ];
  },
  checkRestore: async (probing) => {
    const others = await companyExport(probing);
    return [
      await answer(
        "someone else's marked export",
        async () =>
          await refusedWith(async () => {
            await store().checkRestore(others, "test");
          }),
        "hidden"
      ),
      await answer(
        "an export no one started",
        async () =>
          await refusedWith(async () => {
            await store().checkRestore(crypto.randomUUID(), "test");
          }),
        "nothing"
      ),
      await answer("a person's own store", async () => {
        await personalStore(probing.reader.person).checkRestore(others, "test");
      }),
      await answer("an export named by the markers", async () => {
        await store().checkRestore(probing.markers.join(" "), "test");
      }),
    ];
  },
  restoreStatus: async (probing) => {
    const others = await companyExport(probing);
    return [
      await answer(
        "someone else's marked export",
        async () => await store().restoreStatus(others),
        "hidden"
      ),
      await answer(
        "an export no one started",
        async () => await store().restoreStatus(crypto.randomUUID()),
        "nothing"
      ),
      await answer(
        "an export named by the markers",
        async () => await store().restoreStatus(probing.markers.join(" "))
      ),
    ];
  },
  // As core's (core.ts), through the contract itself: no reader, and no
  // answer but a refusal that names nothing of what it was given.
  addEvents: async ({ personId, markers }) => {
    const keyId = await eventKeyId();
    const marked = {
      keyId,
      events: markers.map((marker) =>
        eventOf(`team:${marker}`, `Sent ${marker}`)
      ),
    };
    return [
      await addEventsAs("marked events", marked, "hidden"),
      await addEventsAs("the same events again", marked, "hidden"),
      await addEventsAs(
        "an event of a team no one is in",
        { keyId, events: [eventOf(`team:${crypto.randomUUID()}`, "Sent")] },
        "nothing"
      ),
      await addEventsAs("an event whose item is readable", {
        keyId,
        events: [{ ...eventOf("team:x", "Sent"), item: markers.join(" ") }],
      }),
      await addEventsAs("no events", { keyId, events: [] }),
      await addEventsAs("an event under a key id that is the markers", {
        keyId: markers.join(" "),
        events: [eventOf("team:x", "Sent")],
      }),
      await addEventsAs("more events than one add takes", {
        keyId,
        events: Array.from({ length: eventsPerAddMax + 1 }, () =>
          eventOf("team:x", markers.join(" "))
        ),
      }),
      await addEventsAs(
        "marked events, into the reader's own store",
        marked,
        undefined,
        personalStore(personId)
      ),
    ];
  },
  // Routines seen in activity, through the contract: four people's
  // marked steps in a team answer just as before they were kept, and a
  // person's own store refuses, naming nothing.
  observedRoutines: async ({ personId, markers }) => {
    const before = await answer(
      "the routines seen, before four people's marked steps",
      async () => await store().observedRoutines(),
      "nothing"
    );
    const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
    // A team of this call's own: the passes run this probe again and again.
    const marks = markers.map(takenOnce);
    await store().addEvents({
      keyId: await eventKeyId(),
      events: Array.from({ length: minTeamShown - 1 }, aTag).flatMap((who) =>
        marks.flatMap((marker) => [
          {
            ...eventOf(`team:${marker}`, `Read ${marker}`),
            system: marker,
            writes: false,
            who,
            at: hourAgo,
          },
          { ...eventOf(`team:${marker}`, `Sent ${marker}`), who },
        ])
      ),
    });
    await routinesReadAnew();
    return [
      before,
      await answer(
        "the routines seen, after four people's marked steps",
        async () => await store().observedRoutines(),
        "hidden"
      ),
      await answer(
        "the routines seen, from the reader's own store",
        async () => await personalStore(personId).observedRoutines()
      ),
    ];
  },
  retireEventTeams: async ({ personId }) => [
    await answer("retiring a team in the shared store", async () => {
      await store().retireEventTeams([`team:${crypto.randomUUID()}`]);
    }),
    await answer("retiring a team in a personal store", async () => {
      await personalStore(personId).retireEventTeams([
        `team:${crypto.randomUUID()}`,
      ]);
    }),
  ],
  expireEvents: async ({ personId }) => [
    await answer("an expiry", async () => {
      await store().expireEvents();
    }),
    await answer("an expiry of the reader's own store", async () => {
      await personalStore(personId).expireEvents();
    }),
  ],
  ...memoryProbes,
  ...cardProbes,
} satisfies Record<StoreMember, Probe>;
