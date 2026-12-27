import {
  currentReadMax,
  personalBrainOf,
  questionMaxLength,
  recallBudgetMax,
} from "@grasp-os/brain/contract";
import type { ErasureReason, SkillProposal } from "@grasp-os/brain/contract";
import { instructionsMaxLength } from "@grasp-os/shared/instruction-files";
import { minTeamShown } from "@grasp-os/shared/onboarding";
import { env } from "cloudflare:workers";

import * as coreBrain from "../../src/brain/index.ts";
import type {
  InstructionFile,
  SourceReaders,
  SourceRef,
} from "../../src/brain/index.ts";
import {
  producersOf,
  resultForBookmark,
} from "../../src/brain/source-producers.ts";
import { shippedSkills } from "../../src/builtins/shipped-skills.ts";
import { inJurisdiction } from "../../src/platform/durable-objects.ts";
import { ageOwnErasure } from "../brain-own-store.ts";
import { routinesReadAnew } from "../brain-routines.ts";
import { noProducers } from "../no-producers.ts";
import { person as orgMember } from "../sealed-apps.ts";
import { newTeam } from "../teams.ts";
import {
  markedText,
  askedOfMarkers,
  momentsOf,
  oversizedText,
  twinOf,
  echoesHidden,
} from "./asked.ts";
import type { PackAsk } from "./asked.ts";
import type { CoreCodeMember } from "./core-code-entities.ts";
import type { CoreAppMember } from "./core-code-writes.ts";
import type { CorePersonMember } from "./core-memories.ts";
import { proposalKey, draftedFrom, strangersProposal } from "./drafts.ts";
import { ownExportSettled, companyExport, strangersExport } from "./exports.ts";
import { unwrittenFile } from "./instructions.ts";
import { othersOwnEntity } from "./memory-fixture.ts";
import type { Answer, Probing, Probe } from "./probe.ts";
import {
  stranger,
  answer,
  unchecked,
  showingEntities,
  strangers,
  refusedWith,
  refusalOf,
} from "./probe.ts";
import { recallFixture } from "./recall-fixture.ts";
import {
  skillsReach,
  pairedOverSkills,
  pairedOverTeamSkills,
} from "./skill-pairs.ts";
import {
  missingSource,
  keyOf,
  store,
  pastAll,
  whollyHidden,
  missingCapture,
  personalStore,
  takenOnce,
} from "./store-access.ts";
import {
  workMarked,
  sweepTimes,
  nextDay,
  quietModel,
  noEmbedders,
  noHandOvers,
  parkMarked,
  requeueMarked,
  askedOnTick,
} from "./ticks.ts";
import { versionChangeProbe } from "./version-change.ts";

// Probes of core's brain/index.ts, but for a person's memories, code's
// entities and an App's code's writes, which have files of their own.

/** A step `who` took now, as a producer hands it to core's `recordEvents`. */
const stepOf = (who: string, step: string, item: string | null) => ({
  key: crypto.randomUUID(),
  personId: who,
  step,
  system: "mail",
  writes: true,
  item,
  at: new Date(),
});

/** What a pinned memory rests on: `source`, and no writer. */
const pinBasis = (source: SourceRef | null): coreBrain.MemoryBasis => ({
  source,
  writer: null,
  learnedAt: Date.now(),
  speaker: { kind: "system" },
  about: crypto.randomUUID(),
  object: null,
});

/**
 * A change added twice to a source no one else has: the second time with
 * the markers in its text, which the Brain refuses. The refusal says only
 * that the change was added with other text or readers, nothing of them.
 */
const refusedChange = async (markers: readonly string[]): Promise<Answer[]> => {
  const source = missingSource();
  const change = crypto.randomUUID();
  const readers: SourceReaders = { kind: "owner", personId: stranger() };
  return [
    await answer("a change, first", async () => {
      await coreBrain.addSource(env, {
        source,
        change,
        text: "First",
        readers,
      });
    }),
    await answer(
      "the same change again with the markers",
      async () =>
        await coreBrain.addSource(env, {
          source,
          change,
          text: markedText(markers),
          readers,
        })
    ),
  ];
};

/** Adds as `producer` under `id`: the version it answers with. */
const addAs = async (
  producer: SourceRef["producer"],
  id: string
): Promise<number> => {
  const { version } = await coreBrain.addSource(env, {
    source: { producer, id },
    change: crypto.randomUUID(),
    // The same text and readers every pass: a later pass's add is the
    // version the first made, so every pass answers alike.
    text: "Another producer's own",
    readers: { kind: "none" },
  });
  return version;
};

/**
 * Adds as another producer kind, with a hidden source's id and with one no
 * one added: the version each answers with must be the same (a first), so
 * no producer learns what another kind holds under that id. Never as the
 * hidden source's own kind, which would add to the source itself (one an
 * erasure closed refuses that, as it should).
 */
const otherKindOf = async (
  hiddenVersions: Probing["hiddenVersions"]
): Promise<Answer[]> => {
  const hidden = [
    ...new Map(
      hiddenVersions.map(({ source }) => [keyOf(source), source])
    ).values(),
  ];
  return [
    await answer(
      "another kind, an id no one added",
      async () => await addAs("chat", crypto.randomUUID()),
      "nothing"
    ),
    ...(await Promise.all(
      hidden.map(
        async ({ producer, id }, index) =>
          await answer(
            `another kind, hidden source ${index}'s id`,
            async () =>
              await addAs(producer === "chat" ? "upload" : "chat", id),
            "hidden"
          )
      )
    )),
  ];
};

/** Each export of core's brain/index.ts. */
type CoreMember = keyof typeof coreBrain;

/** Picks no run for any draft: a host whose drafts end without a proposal. */
const noRuns = async (): Promise<SourceRef[]> => await Promise.resolve([]);

/** The reader's own export, written, and every file of it as they download it. */
const readersExport = async (personId: string): Promise<string[]> => {
  const { id } = await coreBrain.startOwnBrainExport(env, personId);
  await ownExportSettled(personId, id);
  const status = await coreBrain.ownBrainExport(env, personId);
  return await Promise.all(
    (status?.files ?? []).map(
      async (file) =>
        (await coreBrain.ownBrainExportFile(env, personId, { id, file })) ?? ""
    )
  );
};

/**
 * The Brain's store binding, refusing every store but the shared one, by
 * name or by an id made from a name: a staff path addresses no person's
 * own store (GRA-1762), so a probe through it that tries fails.
 */
const sharedOnly = (): Env["BRAIN_STORE"] =>
  new Proxy(env.BRAIN_STORE, {
    get: (namespace, member): unknown => {
      if (member === "jurisdiction") {
        return () => sharedOnly();
      }
      const value: unknown = Reflect.get(namespace, member, namespace);
      if (typeof value !== "function") {
        return value;
      }
      return (...args: unknown[]): unknown => {
        const named =
          member === "getByName" || member === "idFromName"
            ? String(args[0])
            : null;
        if (member === "get" || (named !== null && named !== "brain")) {
          throw new Error(
            "A staff lookup addressed a store but the shared one"
          );
        }
        return Reflect.apply(value, namespace, args);
      };
    },
  });

/**
 * `personId`, once a first erasure of them settled and its time passed: a
 * person's own store answers that it is still deleting until an add under
 * way could have written its file, so each is compared after that, as if
 * the time had passed.
 */
const erasedBefore = async (personId: string): Promise<string> => {
  await Promise.allSettled([
    coreBrain.erasePerson(env, { personId, reason: "person_erased" }),
  ]);
  await ageOwnErasure(personId);
  return personId;
};

/**
 * The probe of a recall of core's (`recallAs`, `recallOwnedAs`,
 * `recallPassagesAs`): the markers, their twins and every way it can
 * refuse, as the reader asks.
 */
const recallProbe =
  (
    recall: (...args: Parameters<typeof coreBrain.recallAs>) => Promise<unknown>
  ) =>
  async (probing: Probing): Promise<Answer[]> => {
    await recallFixture(probing);
    const asked = async (asking: PackAsk) =>
      await recall(env, probing.personId, {
        ...asking,
        personal: probing.personal,
        ...(probing.company ? { company: true } : {}),
      });
    const hidden = probing.markers.join(" ");
    const whole = { tokens: recallBudgetMax };
    return [
      ...(await askedOfMarkers(probing, momentsOf(probing), asked, true)),
      {
        ...(await answer(
          "the shared word",
          async () =>
            await asked({ question: probing.sharedWord, budget: whole })
        )),
        byMeaning: true,
      },
      {
        ...(await answer(
          "the reader's own entity, which hidden relations name",
          async () => await asked({ question: "Plain", budget: whole })
        )),
        byMeaning: true,
      },
      await answer(
        "nothing",
        async () => await asked({ question: "", budget: whole })
      ),
      await answer(
        "too long a question",
        async () =>
          await asked({
            question: `${hidden} `
              .repeat(questionMaxLength)
              .slice(0, questionMaxLength + 1),
            budget: whole,
          })
      ),
      await answer(
        "no tokens",
        async () => await asked({ question: hidden, budget: { tokens: 0 } })
      ),
      await answer(
        "a moment named by the markers",
        async () =>
          await asked(
            unchecked({ question: hidden, budget: whole, asOf: hidden })
          )
      ),
      await answer(
        "the markers, as someone who isn't a member",
        async () =>
          await recall(env, stranger(), {
            personal: true,
            question: hidden,
            budget: whole,
          })
      ),
    ];
  };

/** A chat no one had, as a source. */
const newChat = (): SourceRef => ({
  producer: "chat",
  id: `${stranger()}/${crypto.randomUUID()}`,
});

/**
 * Adds in a group that core refuses, each answered with the markers in
 * its text: for a team, for nobody, of another producer, not over its
 * source, and named by the markers.
 */
const groupedAdds = async (
  markers: readonly string[],
  text: string
): Promise<Answer[]> => {
  const add = async (
    name: string,
    readers: SourceReaders,
    group: SourceRef,
    source?: SourceRef
  ) =>
    await answer(
      name,
      async () =>
        await coreBrain.addSource(env, {
          source: source ?? { ...group, id: `${group.id}/1` },
          change: crypto.randomUUID(),
          text,
          readers,
          group,
        })
    );
  const someoneElse: SourceReaders = { kind: "owner", personId: stranger() };
  return [
    await add(
      "in a group, for a team",
      { kind: "team", teamId: stranger() },
      newChat()
    ),
    await add("in a group, for nobody", { kind: "none" }, newChat()),
    await add(
      "in a group of another producer",
      someoneElse,
      {
        producer: "upload",
        id: crypto.randomUUID(),
      },
      { producer: "chat", id: `${crypto.randomUUID()}/1` }
    ),
    await add(
      "in a group not over its source",
      someoneElse,
      newChat(),
      newChat()
    ),
    await add(
      "in a group named by the markers, not over its source",
      someoneElse,
      { producer: "chat", id: markers.join("") },
      newChat()
    ),
  ];
};

const record = async (name: string, steps: unknown, about?: Answer["about"]) =>
  await answer(
    name,
    async () => {
      await coreBrain.recordEvents(env, unchecked(steps));
    },
    about
  );

const codeRecallAnswer = async (name: string, input: unknown) =>
  await answer(name, async () => {
    await Promise.resolve();
    return coreBrain.codeRecallOf(input);
  });

const instructionFileAnswer = async (name: string, input: unknown) =>
  await answer(name, async () => {
    await Promise.resolve();
    return coreBrain.instructionFileOf(input);
  });

const eraseOwnGroupAs = async (
  name: string,
  erased: Parameters<typeof coreBrain.eraseOwnGroup>[1]
) => await answer(name, async () => await coreBrain.eraseOwnGroup(env, erased));

const erasePersonAs = async (
  name: string,
  personId: string,
  about?: Answer["about"],
  reason: unknown = "person_erased"
) =>
  await answer(
    name,
    async () => {
      await coreBrain.erasePerson(env, {
        personId,
        reason: unchecked(reason),
      });
    },
    about
  );

const erasePersonSharedAs = async (name: string, erased: unknown) =>
  await answer(name, async () => {
    await coreBrain.erasePersonShared(env, unchecked(erased));
  });

const eraseWriterAs = async (name: string, erased: unknown) =>
  await answer(
    name,
    async () => await coreBrain.eraseWriter(env, unchecked(erased))
  );

const addShippedSkillAs = async (name: string, added: unknown) =>
  await answer(
    name,
    async () => await coreBrain.addShippedSkill(env, unchecked(added))
  );

const lookUpErasureForStaff = async (
  name: string,
  key: unknown,
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () =>
      await coreBrain.brainErasureForStaff(
        { ...env, BRAIN_STORE: sharedOnly() },
        unchecked(key)
      ),
    about
  );

const ownCaptureKeyStateAs = async (
  name: string,
  asked: unknown,
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () => await coreBrain.ownCaptureKeyState(env, unchecked(asked)),
    about
  );

const removeOwnSourcesAs = async (
  name: string,
  removed: unknown,
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () => {
      await coreBrain.removeOwnSources(env, unchecked(removed));
    },
    about
  );

const removeSharedSourcesAs = async (
  name: string,
  removed: unknown,
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () => {
      await coreBrain.removeSharedSources(env, unchecked(removed));
    },
    about
  );

/** What `read` says of pins to what `probing` hides, and to nothing. */
const pinnedEvidence = async (
  probing: Probing,
  read: (pins: readonly coreBrain.Pin[]) => Promise<unknown>
): Promise<Answer[]> => {
  const { hiddenVersions } = probing;
  const fixture = await recallFixture(probing);
  // Pins come only from core's own storage, never from a model or a
  // client, because "erased" answers for any key named, whoever may read
  // it. So a source the ledger names is held to that answer exactly, and
  // every other hidden one to the answer for one no one added.
  const { sources: erased } = await store().erasedOf({
    sources: hiddenVersions.map(({ source }) => coreBrain.sourceKeyOf(source)),
    memories: [],
  });
  const checkMemory = async (
    name: string,
    memoryId: string,
    about: "nothing" | "hidden"
  ) =>
    await answer(
      name,
      async () =>
        await read([
          {
            kind: "memory",
            source: null,
            memoryId,
            basis: {
              writer: null,
              learnedAt: 0,
              speaker: { kind: "system" },
              about: crypto.randomUUID(),
              object: null,
            },
            position: null,
            offset: null,
            length: null,
            digest: "0".repeat(64),
            contested: false,
          },
        ]),
      about,
      "memory"
    );
  const stateOf = async (source: coreBrain.SourceVersionRef) =>
    await read([
      {
        kind: "passage",
        source,
        position: 0,
        memoryId: null,
        offset: 0,
        length: 1,
        digest: "0".repeat(64),
        contested: false,
      },
    ]);
  const check = async (
    name: string,
    source: coreBrain.SourceVersionRef,
    about: "nothing" | "hidden",
    like?: "erased"
  ) => await answer(name, async () => await stateOf(source), about, like);
  return [
    await check(
      "unknown version",
      { source: missingSource(), version: 1 },
      "nothing"
    ),
    await answer(
      "erased version",
      async () => {
        // Refused, as every read is, for someone who isn't a member.
        await stateOf({ source: missingSource(), version: 1 });
        return ["erased"];
      },
      "nothing",
      "erased"
    ),
    ...(await Promise.all(
      hiddenVersions.map(
        async (version, index) =>
          await check(
            `hidden version ${index}`,
            version,
            "hidden",
            erased.includes(coreBrain.sourceKeyOf(version.source))
              ? "erased"
              : undefined
          )
      )
    )),
    await checkMemory("unknown memory", crypto.randomUUID(), "nothing"),
    await checkMemory("hidden memory", fixture.hiddenMemory, "hidden"),
    await checkMemory(
      "memory drawn from a hidden version",
      fixture.drawnMemory,
      "hidden"
    ),
    await checkMemory(
      "someone else's own memory",
      fixture.othersOwnMemory,
      "hidden"
    ),
  ];
};

/** Readers that are one account, a stranger's. */
const strangersAccount = (): SourceReaders => ({
  kind: "readers",
  readers: [
    {
      kind: "account",
      provider: "microsoft",
      tenant: stranger(),
      account: stranger(),
    },
  ],
});

/** `changeSourceReaders`, called as a probe asks it, and what came back. */
const changeSourceReadersAnswer = async (
  name: string,
  readers: SourceReaders,
  source: SourceRef = missingSource(),
  key = crypto.randomUUID()
) =>
  await answer(
    name,
    async () =>
      await coreBrain.changeSourceReaders(env, {
        source,
        change: key,
        readers,
      })
  );

/** `removeSource`, called as a probe asks it, and what came back. */
const removeSourceAnswer = async (
  name: string,
  removed: unknown,
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () => {
      await coreBrain.removeSource(env, unchecked(removed));
    },
    about
  );

/** `queueHandOvers`, called as a probe asks it, and what came back. */
const queueHandOversAnswer = async (
  name: string,
  sources: readonly SourceRef[],
  about?: Answer["about"]
) =>
  await answer(
    name,
    async () => {
      await coreBrain.queueHandOvers(env, sources);
    },
    about
  );

/** One probe per export of core's brain/index.ts. */
export const coreProbes = {
  addSource: async ({ markers, hiddenVersions }) => {
    const text = markedText(markers);
    const add = async (
      name: string,
      readers: SourceReaders,
      as = text,
      source: SourceRef = missingSource(),
      change = crypto.randomUUID()
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.addSource(env, { source, change, text: as, readers })
      );
    const someoneElse: SourceReaders = { kind: "owner", personId: stranger() };
    return [
      await add("for someone else", { kind: "owner", personId: stranger() }),
      await add("for nobody", { kind: "none" }),
      await add("an unknown kind", unchecked({ kind: "anyone" })),
      await add("no person", unchecked({ kind: "owner", personId: "" })),
      await add(
        "a team named by the markers",
        unchecked({ kind: "team", teamId: markers.join("") })
      ),
      await add("no text", { kind: "owner", personId: stranger() }, ""),
      await add(
        "too much text",
        { kind: "owner", personId: stranger() },
        oversizedText(markers)
      ),
      await add(
        "an unknown producer named by the markers",
        someoneElse,
        text,
        unchecked({ producer: markers.join(""), id: crypto.randomUUID() })
      ),
      await add(
        "an id of the markers and control characters",
        someoneElse,
        text,
        { producer: "upload", id: `${markers.join("\n")}\u0000` }
      ),
      await add(
        "a change of the markers and control characters",
        someoneElse,
        text,
        missingSource(),
        `${markers.join("\n")}\u0000`
      ),
      await add(
        "the markers with half a surrogate pair",
        someoneElse,
        `${text}\uD800`
      ),
      ...(await refusedChange(markers)),
      ...(await otherKindOf(hiddenVersions)),
      // Groups (GRA-1805): a person's own store's alone, over their source.
      ...(await groupedAdds(markers, text)),
    ];
  },
  // Readers copied from where an item lives (GRA-1761): a source of its
  // own, marked, given other readers; never a hidden one, whose readers
  // the passes after this one count on.
  changeSourceReaders: async ({ markers }) => {
    const text = markedText(markers);
    const source = missingSource();
    const narrowing = crypto.randomUUID();
    return [
      await changeSourceReadersAnswer(
        "a source no one added",
        strangersAccount()
      ),
      await changeSourceReadersAnswer("for someone else alone", {
        kind: "owner",
        personId: stranger(),
      }),
      await changeSourceReadersAnswer(
        "an unknown kind",
        unchecked({ kind: "anyone" })
      ),
      await changeSourceReadersAnswer(
        "a reader's ID of the markers and a colon",
        unchecked({
          kind: "readers",
          readers: [
            {
              kind: "account",
              provider: "google",
              tenant: "acme.test",
              account: markers.join(":"),
            },
          ],
        })
      ),
      await changeSourceReadersAnswer(
        "a reader of another system named by the markers",
        unchecked({
          kind: "readers",
          readers: [
            { kind: "tenant", provider: markers.join(""), tenant: "x" },
          ],
        })
      ),
      await changeSourceReadersAnswer(
        "too long a reader's ID",
        unchecked({
          kind: "readers",
          readers: [
            {
              kind: "group",
              provider: "google",
              tenant: "acme.test",
              group: text.repeat(30),
            },
          ],
        })
      ),
      await changeSourceReadersAnswer(
        "a shared connection's readers for another producer",
        { kind: "connection", connectionId: stranger() },
        source
      ),
      await answer("a marked source, first", async () => {
        await coreBrain.addSource(env, {
          source,
          change: crypto.randomUUID(),
          text,
          readers: strangersAccount(),
        });
      }),
      await changeSourceReadersAnswer(
        "narrowed to a link",
        { kind: "readers", readers: [{ kind: "link" }] },
        source,
        narrowing
      ),
      await changeSourceReadersAnswer(
        "the same narrowing again",
        { kind: "readers", readers: [{ kind: "link" }] },
        source,
        narrowing
      ),
      await changeSourceReadersAnswer(
        "the same change with other readers",
        strangersAccount(),
        source,
        narrowing
      ),
      await changeSourceReadersAnswer(
        "readers it already has",
        { kind: "none" },
        source
      ),
    ];
  },
  repeatedChatRequestsAs: async ({ personId }) => {
    const read = async (person = personId) => {
      const requests = [];
      for await (const request of coreBrain.repeatedChatRequestsAs(
        env,
        person
      )) {
        requests.push(request);
      }
      return requests;
    };
    return [
      await answer("the reader's own chats", async () => await read()),
      await answer(
        "as someone who isn't a member",
        async () => await read(stranger())
      ),
    ];
  },
  runBookmarkAs: async ({ personId, markers }) => [
    await answer(
      "a private result as the signed-in person",
      async () =>
        await coreBrain.runBookmarkAs(
          env,
          personId,
          resultForBookmark,
          markers[0] ?? crypto.randomUUID(),
          true
        )
    ),
    await answer(
      "a private result without membership",
      async () =>
        await coreBrain.runBookmarkAs(
          env,
          stranger(),
          resultForBookmark,
          crypto.randomUUID()
        )
    ),
  ],
  listSourcesAs: async ({ personId, hiddenVersions, markers }) => {
    const list = async (
      name: string,
      after?: { addedAt: Date; source: SourceRef },
      as = personId,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.listSourcesAs(
            env,
            as,
            after === undefined ? {} : { after }
          ),
        about
      );
    const asked: Answer[] = [
      await list("every source they may read"),
      await list(
        "after a source no one added",
        { addedAt: pastAll, source: missingSource() },
        personId,
        "nothing"
      ),
    ];
    for (const [index, { source }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await list(
        `after hidden source ${index}`,
        { addedAt: pastAll, source },
        personId,
        "hidden"
      );
      asked.push(answered);
    }
    asked.push(
      await list("as someone who isn't a member", undefined, stranger()),
      await list(
        "after an unknown producer named by the markers",
        unchecked({
          addedAt: pastAll,
          source: { producer: markers.join(""), id: "x" },
        })
      ),
      await list(
        "after a moment named by the markers",
        unchecked({ addedAt: markers.join(" "), source: missingSource() })
      )
    );
    return asked;
  },
  ownSyncedReaderAs: async ({ personId, hiddenVersions, markers }) => {
    const aboutAs = async (
      connectionId: string,
      wanted: coreBrain.AboutWanted,
      as = personId
    ) => {
      const reader = await coreBrain.ownSyncedReaderAs(env, as);
      return await reader.about(connectionId, wanted);
    };
    const versionOf = async (wanted: {
      source: SourceRef;
      version: number;
    }) => {
      const reader = await coreBrain.ownSyncedReaderAs(env, personId);
      return await reader.version(wanted);
    };
    const list = async (
      name: string,
      connectionId: string,
      kind: "mail" | "event",
      after?: { at: Date; source: SourceRef },
      order?: "latest" | "earliest"
    ) =>
      await answer(
        name,
        async () =>
          await aboutAs(connectionId, {
            kind,
            from: new Date(0),
            until: pastAll,
            ...(after === undefined ? {} : { after }),
            ...(order === undefined ? {} : { order }),
          })
      );
    // The connections the hidden versions were synced from: what the
    // reader may read of each by what it is about, and the hidden versions
    // themselves: nothing of those.
    const connections = [
      ...new Set(
        hiddenVersions.flatMap(({ source }) =>
          source.producer === "sync"
            ? [source.id.slice(0, source.id.indexOf("/"))]
            : []
        )
      ),
    ];
    const asked: Answer[] = [];
    for (const [index, connectionId] of connections.entries()) {
      for (const kind of ["mail", "event"] as const) {
        for (const order of ["latest", "earliest"] as const) {
          asked.push(
            // oxlint-disable-next-line no-await-in-loop -- one listing at a time
            await list(
              `hidden ${kind} of ${index}, ${order} first`,
              connectionId,
              kind,
              undefined,
              order
            )
          );
        }
        for (const [at, { source }] of hiddenVersions.entries()) {
          // oxlint-disable-next-line no-await-in-loop -- as above
          const answered = await list(
            `hidden ${kind} of ${index} after hidden source ${at}`,
            connectionId,
            kind,
            { at: pastAll, source }
          );
          asked.push(answered);
        }
      }
    }
    for (const [at, { source, version }] of hiddenVersions.entries()) {
      asked.push(
        // oxlint-disable-next-line no-await-in-loop -- one read at a time
        await answer(
          `hidden version ${at}`,
          async () => await versionOf({ source, version })
        )
      );
    }
    const some = connections[0] ?? "connection-none";
    asked.push(
      await list(
        "of a connection named by the markers",
        markers.join(""),
        "mail"
      ),
      await answer(
        "as someone who isn't a member",
        async () =>
          await aboutAs(
            some,
            { kind: "mail", from: new Date(0), until: pastAll },
            stranger()
          )
      ),
      await list(
        "after a moment named by the markers",
        some,
        "mail",
        unchecked({ at: markers.join(" "), source: missingSource() })
      ),
      await answer(
        "of a kind named by the markers",
        async () =>
          await aboutAs(some, {
            kind: unchecked(markers.join("")),
            from: new Date(0),
            until: pastAll,
          })
      ),
      await answer(
        "a version of a source named by the markers",
        async () =>
          await versionOf({
            source: { producer: "sync", id: `${some}/1/${markers.join("")}` },
            version: 1,
          })
      )
    );
    return asked;
  },
  listVersionsAs: async ({ personId, hiddenVersions, markers }) => {
    // Below a hidden version and one past it: what the reader may read
    // of that source up to it, which for these is nothing.
    const list = async (
      name: string,
      source: SourceRef,
      before?: number,
      as = personId,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.listVersionsAs(env, as, {
            source,
            ...(before === undefined ? {} : { before }),
          }),
        about
      );
    const asked: Answer[] = [
      await list(
        "a source no one added",
        missingSource(),
        undefined,
        personId,
        "nothing"
      ),
    ];
    for (const [index, source] of whollyHidden(hiddenVersions).entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await list(
        `hidden source ${index}`,
        source,
        undefined,
        personId,
        "hidden"
      );
      asked.push(answered);
    }
    for (const [index, { source, version }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one listing at a time
      const answered = await list(
        `up to hidden version ${index}`,
        source,
        version + 1,
        personId,
        "hidden"
      );
      asked.push(answered);
    }
    const hidden = hiddenVersions[0]?.source ?? missingSource();
    asked.push(
      await list(
        "as someone who isn't a member",
        hidden,
        undefined,
        stranger()
      ),
      await list("below version 0", hidden, 0),
      await list(
        "an unknown producer named by the markers",
        unchecked({ producer: markers.join(""), id: hidden.id })
      )
    );
    return asked;
  },
  // The shared connections whose kept reads the reader may read
  // (GRA-1831): a connection outside their audience is never named, and
  // its ID may hold a marker.
  readableConnectionsOf: async ({ personId }) => [
    await answer(
      "the shared connections they may read",
      async () => await coreBrain.readableConnectionsOf(env, personId)
    ),
  ],
  versionChangeAs: showingEntities(
    versionChangeProbe(
      async (as, source, version) =>
        await coreBrain.versionChangeAs(env, as?.personId ?? stranger(), {
          source,
          version,
        })
    )
  ),
  readSourceVersionAs: async ({ personId, hiddenVersions, markers }) => {
    const read = async (
      name: string,
      source: SourceRef,
      version: number,
      as = personId,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.readSourceVersionAs(env, as, { source, version }),
        about
      );
    const asked: Answer[] = [
      await read(
        "a source no one added",
        missingSource(),
        1,
        personId,
        "nothing"
      ),
    ];
    for (const [index, { source, version }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const answered = await read(
        `hidden version ${index}`,
        source,
        version,
        personId,
        "hidden"
      );
      asked.push(answered);
    }
    const hidden = hiddenVersions[0]?.source ?? missingSource();
    asked.push(
      await read("as someone who isn't a member", hidden, 1, stranger()),
      await read("version 0", hidden, 0),
      await read(
        "an unknown producer named by the markers",
        unchecked({ producer: markers.join(""), id: hidden.id }),
        1
      ),
      await read(
        "an id of the markers and control characters",
        { producer: "upload", id: `${markers.join("\n")}\u0000` },
        1
      )
    );
    return asked;
  },
  companyEvidenceAs: async (probing) => [
    await answer(
      "company recall",
      async () =>
        await coreBrain.companyEvidenceAs(env, probing.personId, {
          question: probing.markers.join(" "),
        })
    ),
    ...(await pinnedEvidence(
      probing,
      async (pins) =>
        await coreBrain.companyEvidenceAs(env, probing.personId, { pins })
    )),
  ],
  companyEvidenceStatesAs: async (probing) =>
    await pinnedEvidence(
      probing,
      async (pins) =>
        await coreBrain.companyEvidenceStatesAs(env, probing.personId, pins)
    ),
  coversBrainReads: async (probing) => {
    const { personId, hiddenVersions } = probing;
    const fixture = await recallFixture(probing);
    const check = async (
      name: string,
      versions: typeof hiddenVersions,
      memories: string[],
      about: "nothing" | "hidden"
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.coversBrainReads(
            env,
            personId,
            [],
            versions.map((ref) => ({
              ...ref,
              personal: probing.personal && !probing.company,
            })),
            memories.map((memory) => ({ memory }))
          ),
        about
      );
    return [
      await check(
        "an unknown source",
        [{ source: missingSource(), version: 1 }],
        [],
        "nothing"
      ),
      await check(
        "another group's memory",
        [],
        [fixture.hiddenMemory],
        "hidden"
      ),
      await check(
        "a memory drawn from a hidden version",
        [],
        [fixture.drawnMemory],
        "hidden"
      ),
      ...(await Promise.all(
        hiddenVersions.map(
          async (version, index) =>
            await check(`hidden version ${index}`, [version], [], "hidden")
        )
      )),
    ];
  },
  readableVersionsAs: async ({ personId, hiddenVersions, markers }) => {
    const check = async (
      name: string,
      versions: readonly { source: SourceRef; version: number }[],
      as = personId,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await coreBrain.readableVersionsAs(env, as, versions),
        about
      );
    const hidden = hiddenVersions[0]?.source ?? missingSource();
    return [
      await check(
        "sources no one added",
        hiddenVersions.map(({ version }) => ({
          source: missingSource(),
          version,
        })),
        personId,
        "nothing"
      ),
      await check("the hidden versions", hiddenVersions, personId, "hidden"),
      // As a chat's code pinned them: the reader's teams alone.
      await answer(
        "the hidden versions, as the teams",
        async () =>
          await coreBrain.readableVersionsAs(env, personId, hiddenVersions, {
            reach: "teams",
          }),
        "hidden"
      ),
      // As an App's or a run's recall pinned them: the company alone.
      await answer(
        "the hidden versions, as the company",
        async () =>
          await coreBrain.readableVersionsAs(env, personId, hiddenVersions, {
            reach: "company",
          }),
        "hidden"
      ),
      await check(
        "as someone who isn't a member",
        [{ source: hidden, version: 1 }],
        stranger()
      ),
      await check("version 0", [{ source: hidden, version: 0 }]),
      await check("an unknown producer named by the markers", [
        unchecked({
          source: { producer: markers.join(""), id: hidden.id },
          version: 1,
        }),
      ]),
      await check("an id of the markers and control characters", [
        {
          source: { producer: "upload", id: `${markers.join("\n")}\u0000` },
          version: 1,
        },
      ]),
      // A run's pins of skills: one never written, one named by the
      // markers, one of the markers' scope, as the company, as a run's
      // check reads them.
      await answer(
        "skills no one wrote, as the company",
        async () =>
          await coreBrain.readableVersionsAs(
            env,
            personId,
            [
              {
                source: { producer: "skill", id: "company:unwritten" },
                version: 1,
              },
              {
                source: {
                  producer: "skill",
                  id: `company:${markers.join("-")}`,
                },
                version: 1,
              },
              {
                source: { producer: "skill", id: `${markers.join("")}:x` },
                version: 1,
              },
            ],
            { reach: "company" }
          )
      ),
    ];
  },
  // The tokens of a pack: of the markers' pack and of their twins',
  // passage by passage and memory by memory, with how each was found. Each
  // pack depends on its question's meaning, so what meaning found takes
  // tokens of its own; the rest takes the twins' pack's.
  recalledTokens: async (probing) => {
    await recallFixture(probing);
    const tokens = async (words: readonly string[]) => {
      const pack = await coreBrain.recallAs(env, probing.personId, {
        question: words.join(" "),
        budget: { tokens: recallBudgetMax },
        personal: probing.personal,
        ...(probing.company ? { company: true } : {}),
      });
      return {
        items: pack.items.map((item) => ({
          found: item.found,
          tokens: coreBrain.recalledTokens({
            ...pack,
            items: [item],
            memories: [],
          }),
        })),
        memories: pack.memories.map((memory) => ({
          found: memory.found,
          tokens: coreBrain.recalledTokens({
            ...pack,
            items: [],
            memories: [memory],
          }),
        })),
      };
    };
    return [
      {
        ...(await answer(
          "the markers",
          async () => await tokens(probing.markers),
          "hidden"
        )),
        byMeaning: true,
      },
      {
        ...(await answer(
          "their twins",
          async () =>
            await tokens(probing.markers.map((marker) => twinOf(marker))),
          "nothing"
        )),
        byMeaning: true,
      },
    ];
  },
  // Home checks only the owner's ledger. Like chat it learns only which
  // of the keys it supplied were erased, never what any of them held.
  erasedHomeSources: async ({ personId, hiddenVersions, markers }) => [
    await answer("Home's sync keys", async () => {
      const keys = [
        ...hiddenVersions
          .filter(({ source }) => source.producer === "sync")
          .map(({ source }) => coreBrain.sourceKeyOf(source)),
        ...markers.map((marker) => `sync:${marker}/1/message`),
      ];
      const erased = await coreBrain.erasedHomeSources(env, personId, keys);
      return keys.map((key) => erased.includes(key));
    }),
  ],
  // What an erasure took of what a chat once read, for core alone to
  // replace what the chat shows: ids it was given back, never what they
  // held, whoever may read them; refused for someone who isn't a member.
  erasedForGoodAs: async (probing) => {
    const { personId, hiddenVersions, markers } = probing;
    const fixture = await recallFixture(probing);
    // It answers the caller's own ids back: what it tells is which of
    // them, by their places in what was asked.
    const ask = async (
      name: string,
      sources: readonly SourceRef[],
      memories: readonly coreBrain.PinnedMemory[],
      as = personId
    ) =>
      await answer(name, async () => {
        const erased = await coreBrain.erasedForGoodAs(env, as, {
          sources,
          memories,
        });
        return {
          sources: sources.map((asked) =>
            erased.sources.some(
              ({ producer, id }) =>
                producer === asked.producer && id === asked.id
            )
          ),
          memories: memories.map((asked) =>
            erased.memories.some(
              (place) =>
                coreBrain.pinnedPlacementKey(place, place) ===
                coreBrain.pinnedPlacementKey(asked, asked.basis)
            )
          ),
        };
      });
    // Each as a pin holds it, resting on a hidden source or no one's.
    const hiddenMemories: coreBrain.PinnedMemory[] = [
      {
        store: "shared",
        memory: fixture.hiddenMemory,
        basis: pinBasis(hiddenVersions[0]?.source ?? null),
      },
      {
        store: "shared",
        memory: fixture.drawnMemory,
        basis: pinBasis(hiddenVersions[1]?.source ?? null),
      },
      { store: "own", memory: fixture.othersOwnMemory, basis: pinBasis(null) },
    ];
    return [
      await ask(
        "the hidden sources and memories",
        hiddenVersions.map(({ source }) => source),
        hiddenMemories
      ),
      await ask(
        "what no one added",
        [missingSource()],
        [
          {
            store: "shared",
            memory: crypto.randomUUID(),
            basis: pinBasis(null),
          },
        ]
      ),
      await ask(
        "as someone who isn't a member",
        hiddenVersions.map(({ source }) => source),
        hiddenMemories,
        stranger()
      ),
      await ask(
        "a source, a writer and a speaker named by the markers",
        [{ producer: "upload", id: markers.join(" ") }],
        [
          {
            store: "shared",
            memory: crypto.randomUUID(),
            basis: {
              source: { producer: "upload", id: markers.join(" ") },
              writer: `app:${markers.join("")}`,
              learnedAt: 0,
              speaker: { kind: "internal", person: markers.join("") },
              about: crypto.randomUUID(),
              object: crypto.randomUUID(),
            },
          },
        ]
      ),
    ];
  },
  // Which memories a chat once handed over may be sent again: each hidden
  // one (another group's, one resting on a source the reader may not
  // read, someone else's own, named in either store) as one no one holds.
  readableMemoriesAs: async (probing) => {
    const { personId, markers } = probing;
    const fixture = await recallFixture(probing);
    const check = async (
      name: string,
      memories: readonly coreBrain.StoredMemoryPlace[],
      as = personId,
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => await coreBrain.readableMemoriesAs(env, as, memories),
        about
      );
    const hidden: coreBrain.StoredMemoryPlace[] = [
      { store: "shared", memory: fixture.hiddenMemory },
      { store: "shared", memory: fixture.drawnMemory },
      { store: "own", memory: fixture.othersOwnMemory },
      { store: "shared", memory: fixture.othersOwnMemory },
    ];
    return [
      await check(
        "memories no one holds",
        hidden.map(({ store: kind }) => ({
          store: kind,
          memory: crypto.randomUUID(),
        })),
        personId,
        "nothing"
      ),
      await check("the hidden memories", hidden, personId, "hidden"),
      // As a recall as the company pinned them (a turn outside the
      // person's own chat): the company alone, never their own store.
      await answer(
        "the hidden memories, as the company",
        async () =>
          await coreBrain.readableMemoriesAs(env, personId, hidden, {
            reach: "company",
          }),
        "hidden"
      ),
      await check("the reader's own memory", [
        { store: "shared", memory: fixture.seenMemory },
      ]),
      await check(
        "as someone who isn't a member",
        [{ store: "shared", memory: fixture.hiddenMemory }],
        stranger()
      ),
      await check("an id of the markers", [
        { store: "shared", memory: markers.join("") },
      ]),
      await check("a store named by the markers", [
        unchecked({ store: markers.join(""), memory: crypto.randomUUID() }),
      ]),
    ];
  },
  recallAs: recallProbe(coreBrain.recallAs),
  // Its pack, with `fromOwn` beside what the pack holds: the echo of the
  // question in `notFound` is read where it is for `recallAs`, and
  // `fromOwn` is held as what meaning found is: to the answer before
  // anything hidden was added, and left out beside the twin's, as the
  // reader's own passages rank by the question's meaning
  // (brain-leaks-harness.ts `apartFromMeaning`).
  recallOwnedAs: recallProbe(async (...args) => {
    const { pack, fromOwn } = await coreBrain.recallOwnedAs(...args);
    return { ...pack, fromOwn };
  }),
  recallConversationAs: async ({ personId, personal, company, markers }) => {
    await othersOwnEntity(markers);
    const subject = markers.join(" ");
    const search = async (
      person: string,
      name: string,
      query: string | null
    ) => {
      const current = await answer(name, async () => {
        const result = await coreBrain.recallConversationAs(env, person, {
          personal: personal && !company,
          question: "How long?",
          history: [{ role: "user", content: subject }],
          budget: { tokens: recallBudgetMax },
          model: async () => await Promise.resolve({ action: "search", query }),
        });
        if (result.action !== "search") {
          throw new Error("Expected a search");
        }
        const { pack, fromOwn, resting, standing } = result;
        return { ...pack, fromOwn, resting, standing };
      });
      const answered = { ...current, byMeaning: true as const };
      return query === null ? answered : echoesHidden(answered, markers);
    };
    const read = async (person: string, name: string) => [
      await search(person, `${name}, literal search`, null),
      await search(person, `${name}, resolved follow-up`, subject),
    ];
    return [
      ...(await read(personId, "the reader's own")),
      ...(await read(stranger(), "as someone who isn't a member")),
      ...(await read(markers.join(""), "as a person named by the markers")),
    ];
  },
  recallPassagesAs: recallProbe(coreBrain.recallPassagesAs),
  // Adds without a check of who writes (skills/instruction-files.ts checks
  // first): only to files no reader is, and its refusals.
  addInstructionFile: async ({ markers }) => {
    const text = markedText(markers);
    const add = async (name: string, file: InstructionFile, as = text) =>
      await answer(
        name,
        async () =>
          await coreBrain.addInstructionFile(env, {
            file,
            change: crypto.randomUUID(),
            text: as,
            after: 0,
          })
      );
    return [
      await add("someone else's", unwrittenFile()),
      await add(
        "too much text",
        unwrittenFile(),
        text.padEnd(instructionsMaxLength + 1, " x")
      ),
      await add("no text", unwrittenFile(), " "),
      await add("half a surrogate pair", unwrittenFile(), `${text}\uD800`),
      await add("an id of the markers and control characters", {
        scope: "agent",
        agentId: `${markers.join("\n")}\u0000`,
      }),
      await add(
        "an unknown scope named by the markers",
        unchecked({ scope: "team", teamId: markers.join("") })
      ),
      await add(
        "a field the scope hasn't",
        unchecked({ scope: "company", name: "facts", appId: text })
      ),
    ];
  },
  // Pure: a request as code sends it, read; what is refused holds the
  // markers, and is refused alike.
  codeRecallOf: async ({ markers, sharedWord }) => {
    const hidden = markers.join(" ");
    return [
      await codeRecallAnswer("a request", {
        question: sharedWord,
        budget: { tokens: 1 },
        asOf: "2026-03-14T23:59:59.999+01:00",
      }),
      await codeRecallAnswer("a reader of the markers", {
        question: hidden,
        budget: { tokens: 1 },
        reader: hidden,
      }),
      await codeRecallAnswer("a moment of the markers", {
        question: hidden,
        budget: { tokens: 1 },
        asOf: hidden,
      }),
      await codeRecallAnswer("no tokens", {
        question: hidden,
        budget: { tokens: 0 },
      }),
    ];
  },
  instructionFileOf: async ({ markers }) => [
    await instructionFileAnswer("someone else's", unwrittenFile()),
    await instructionFileAnswer("an id of the markers and control characters", {
      scope: "person",
      personId: `${markers.join("\n")}\u0000`,
    }),
    await instructionFileAnswer(
      "an id of the markers with half a surrogate pair",
      {
        scope: "app",
        appId: `${markers.join("")}\uD800`,
      }
    ),
    await instructionFileAnswer("an unknown scope", {
      scope: markers.join(""),
    }),
    await instructionFileAnswer("a company file named by the markers", {
      scope: "company",
      name: markers.join(""),
    }),
  ],
  // Reads as the member it is given, refused once they no longer are one,
  // and with the App it is told they build, on its caller's word
  // (skills/instruction-files.ts); which agent's file is the caller's to pick
  // too. So it is held here to what that reader may read: never another
  // person's file, nor an App's it wasn't told they build.
  readInstructionFilesAs: async ({
    personId,
    hiddenInstructionFiles,
    hiddenOwnAgents = [],
  }) => {
    const read = async (
      name: string,
      files: InstructionFile[],
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () =>
          await coreBrain.readInstructionFilesAs(env, personId, files),
        about
      );
    const hidden: InstructionFile[] = [
      ...hiddenInstructionFiles.filter(
        ({ scope }) => scope === "person" || scope === "app"
      ),
      // Someone else's own agent's, placed with its owner as core places
      // it from its records: in their store, never the reader's.
      ...hiddenOwnAgents.map(({ agentId, ownerId }) => ({
        scope: "agent" as const,
        agentId,
        ownerId,
      })),
    ];
    const asked: Answer[] = [
      await read("a file never written", [unwrittenFile()], "nothing"),
    ];
    for (const [index, file] of hidden.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one read at a time
      const answered = await read(`hidden file ${index}`, [file], "hidden");
      asked.push(answered);
    }
    asked.push(
      await read("every hidden file at once", hidden, "hidden"),
      await read(
        "too many files",
        Array.from({ length: currentReadMax + 1 }, unwrittenFile)
      )
    );
    return asked;
  },
  workBrain: async ({ markers }) => {
    const asked = await workMarked(
      markers,
      async (at) => {
        await coreBrain.workBrain(env, at, noProducers);
      },
      "a marked item worked through core's clock"
    );
    for (const at of sweepTimes()) {
      // oxlint-disable-next-line no-await-in-loop -- one tick at a time
      const answered = await answer(
        `a tick as of ${at.toISOString()}`,
        async () => {
          await coreBrain.workBrain(env, at, noProducers);
        }
      );
      asked.push(answered);
    }
    asked.push(
      await answer("a tick at no time", async () => {
        await coreBrain.workBrain(
          env,
          unchecked(markers.join(" ")),
          noProducers
        );
      })
    );
    return asked;
  },
  // Erasure has no reader: what it answers must be alike whether there
  // was anything to erase, and hold no marker. Each probe erases marked
  // content of its own (someone else's), never the planted sources later
  // passes read.
  eraseSource: async ({ markers }) => {
    // Someone else's own, in their own store: a source no one added is
    // asked of in the same store.
    const readers: SourceReaders = { kind: "owner", personId: stranger() };
    const erase = async (
      name: string,
      source: SourceRef,
      reason: ErasureReason = "deleted",
      about?: Answer["about"]
    ) =>
      await answer(
        name,
        async () => {
          await coreBrain.eraseSource(env, { source, readers, reason });
        },
        about
      );
    const marked = missingSource();
    await coreBrain.addSource(env, {
      source: marked,
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers,
    });
    // A chat's turn of theirs, in its chat's group (GRA-1805).
    const markedGroup: SourceRef = {
      producer: "chat",
      id: `${readers.personId}/${crypto.randomUUID()}`,
    };
    await coreBrain.addSource(env, {
      source: { producer: "chat", id: `${markedGroup.id}/1` },
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers,
      group: markedGroup,
    });
    return [
      await erase(
        "a source no one added",
        missingSource(),
        "deleted",
        "nothing"
      ),
      await erase("someone else's marked source", marked, "deleted", "hidden"),
      await erase("the same erasure again", marked, "deleted", "hidden"),
      await erase(
        "the group of someone else's marked source",
        markedGroup,
        "deleted",
        "hidden"
      ),
      await erase(
        "an unknown producer named by the markers",
        unchecked({ producer: markers.join(""), id: crypto.randomUUID() })
      ),
      await erase("an id of the markers and control characters", {
        producer: "upload",
        id: `${markers.join("\n")}\u0000`,
      }),
      await erase(
        "a reason named by the markers",
        missingSource(),
        unchecked(markers.join(" "))
      ),
      await answer("readers named by the markers", async () => {
        await coreBrain.eraseSource(env, {
          source: missingSource(),
          readers: unchecked({ kind: "owner", personId: markers.join("\n") }),
          reason: "deleted",
        });
      }),
    ];
  },
  // Removal has no reader either, as erasure hasn't: it answers alike
  // whether there was anything to remove, and holds no marker. Each probe
  // removes marked content of its own (someone else's), never the planted
  // sources later passes read.
  removeSource: async ({ markers }) => {
    const shared: SourceReaders = { kind: "everyone" };
    const own: SourceReaders = { kind: "owner", personId: stranger() };
    const markedShared = missingSource();
    const markedOwn = missingSource();
    await coreBrain.addSource(env, {
      source: markedShared,
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers: shared,
    });
    await coreBrain.addSource(env, {
      source: markedOwn,
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers: own,
    });
    return [
      await removeSourceAnswer(
        "a source no one added",
        { source: missingSource(), readers: shared },
        "nothing"
      ),
      await removeSourceAnswer(
        "a marked source everyone reads",
        { source: markedShared, readers: shared },
        "hidden"
      ),
      await removeSourceAnswer(
        "the same removal again",
        { source: markedShared, readers: shared },
        "hidden"
      ),
      await removeSourceAnswer(
        "someone else's marked source, in their own store",
        { source: markedOwn, readers: own },
        "hidden"
      ),
      await answer("an add to the removed source", async () => {
        await coreBrain.addSource(env, {
          source: markedShared,
          change: crypto.randomUUID(),
          text: markedText(markers),
          readers: shared,
        });
      }),
      await removeSourceAnswer("an unknown producer named by the markers", {
        source: { producer: markers.join(""), id: crypto.randomUUID() },
        readers: shared,
      }),
      await removeSourceAnswer("readers named by the markers", {
        source: missingSource(),
        readers: { kind: "owner", personId: markers.join("\n") },
      }),
      await removeSourceAnswer("an unknown field", {
        source: missingSource(),
        readers: shared,
        extra: markers.join(" "),
      }),
    ];
  },
  // What the reader's own store has of a capture: every hidden capture,
  // someone else's own, is free there, as one no one kept; any other kind
  // is refused, by its kind alone.
  ownCaptureKeyState: async ({ personId, hiddenVersions, markers }) => {
    const asked = [
      await ownCaptureKeyStateAs(
        "a capture no one kept",
        { personId, source: missingCapture() },
        "nothing"
      ),
    ];
    for (const [index, { source }] of hiddenVersions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      const answered = await ownCaptureKeyStateAs(
        `hidden source ${index}`,
        { personId, source },
        source.producer === "capture" ? "hidden" : undefined
      );
      asked.push(answered);
    }
    asked.push(
      await ownCaptureKeyStateAs("a person named by the markers", {
        personId: markers.join("\n"),
        source: missingCapture(),
      }),
      await ownCaptureKeyStateAs("a source named by the markers", {
        personId,
        source: { producer: markers.join(""), id: "x" },
      })
    );
    return asked;
  },
  // A group of one person's own store (GRA-1827: a disconnected
  // connection's captures), erased there alone. Its caller acts for that
  // person, so it answers how many of their sources it erased: a count,
  // never a marker or anything of what they held.
  eraseOwnGroup: async ({ markers }) => {
    const personId = stranger();
    const group: SourceRef = {
      producer: "capture",
      id: `connection-${crypto.randomUUID()}`,
    };
    await coreBrain.addSource(env, {
      source: { producer: "capture", id: `${group.id}/${crypto.randomUUID()}` },
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers: { kind: "owner", personId },
      group,
    });
    return [
      await eraseOwnGroupAs("someone's marked group", {
        personId,
        group,
        reason: "deleted",
      }),
      await eraseOwnGroupAs("the same erasure again", {
        personId,
        group,
        reason: "deleted",
      }),
      await eraseOwnGroupAs("a group no one added in", {
        personId,
        group: { producer: "capture", id: `connection-${crypto.randomUUID()}` },
        reason: "deleted",
      }),
      await eraseOwnGroupAs("a group named by the markers", {
        personId,
        group: unchecked({ producer: "capture", id: markers.join("") }),
        reason: "deleted",
      }),
      await eraseOwnGroupAs("a person named by the markers", {
        personId: unchecked(markers.join("\n")),
        group,
        reason: "deleted",
      }),
      await eraseOwnGroupAs("a reason named by the markers", {
        personId,
        group,
        reason: unchecked(markers.join(" ")),
      }),
    ];
  },
  // A rule of time alone: it reads nothing of the Brain.
  stillDeletingTooLong: async () => [
    await answer("an erasure asked for now", async () => {
      await Promise.resolve();
      return coreBrain.stillDeletingTooLong(new Date());
    }),
  ],
  erasePerson: async ({ markers }) => {
    const holder = stranger();
    await coreBrain.addSource(env, {
      source: missingSource(),
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers: { kind: "owner", personId: holder },
    });
    return [
      await erasePersonAs(
        "someone with nothing",
        await erasedBefore(stranger()),
        "nothing"
      ),
      await erasePersonAs(
        "someone with marked sources",
        await erasedBefore(holder),
        "hidden"
      ),
      await erasePersonAs("the same erasure again", holder, "hidden"),
      await erasePersonAs("no person", ""),
      await erasePersonAs(
        "a person named by the markers, too long",
        markers.join("").repeat(300)
      ),
      await erasePersonAs(
        "a reason named by the markers",
        stranger(),
        undefined,
        markers.join(" ")
      ),
    ];
  },
  // No reader: core names the person and the address their sign-in
  // verified. It answers nothing, alike whatever the Brain held of them.
  erasePersonShared: async ({ markers }) => {
    const personId = stranger();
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
          speaker: { kind: "internal", person: personId },
          basis: { kind: "writer", writer: `app:${stranger()}` },
        },
      ],
    });
    return [
      await erasePersonSharedAs("a person with marked memories", {
        personId,
        email,
      }),
      await erasePersonSharedAs("the same erasure again", { personId, email }),
      await erasePersonSharedAs("a person with nothing", {
        personId: stranger(),
        email: null,
      }),
      await erasePersonSharedAs("an address named by the markers", {
        personId: stranger(),
        email: `${markers.join("")}@example.test`,
      }),
      await erasePersonSharedAs("no address, named by the markers", {
        personId: stranger(),
        email: markers.join(" "),
      }),
      await erasePersonSharedAs("a person named by the markers, too long", {
        personId: markers.join("").repeat(300),
        email: null,
      }),
    ];
  },
  // No reader: core names the writer (an App's own id). What it answers is
  // a time and a count; nothing of what was erased.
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
      await eraseWriterAs("a writer with marked memories", {
        writer,
        reason: "deleted",
        change: "reset",
      }),
      await eraseWriterAs("the same erasure again", {
        writer,
        reason: "deleted",
        change: "reset",
      }),
      await eraseWriterAs("a change named by the markers", {
        writer,
        reason: "deleted",
        change: markers.join(" "),
      }),
      await eraseWriterAs("a writer named by the markers, too long", {
        writer: markers.join("").repeat(300),
        reason: "deleted",
        change: "reset",
      }),
      await eraseWriterAs("a reason named by the markers", {
        writer,
        reason: markers.join(" "),
        change: "reset",
      }),
    ];
  },
  // Queuing hand-overs has no reader: whatever it is handed, it answers
  // alike and says nothing of what it queues. What it puts on the queue
  // is worked by the next tick, which reads core's records for it.
  queueHandOvers: async ({ markers }) => [
    await queueHandOversAnswer(
      "a run that never ran",
      [missingSource()],
      "nothing"
    ),
    await queueHandOversAnswer(
      "a run named by the markers",
      [{ producer: "run", id: markers.join("-") }],
      "hidden"
    ),
    await queueHandOversAnswer(
      "a run named by the markers and a control character",
      [{ producer: "run", id: `${markers.join("-")}\u0007` }]
    ),
    await queueHandOversAnswer("a source of a kind no one produces", [
      unchecked({ producer: markers.join(""), id: "x" }),
    ]),
    await answer("a tick handing them over", async () => {
      await coreBrain.workBrain(env, nextDay(), producersOf(env));
    }),
  ],
  brainWorkOverview: async ({ markers }) => [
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
      "the overview, the marked item parked",
      async () => await coreBrain.brainWorkOverview(env)
    ),
  ],
  brainStaffReport: async ({ markers }) => [
    await answer("a marked item parked", async () => await parkMarked(markers)),
    await answer(
      "the staff's report, the marked item parked",
      async () => await coreBrain.brainStaffReport(env)
    ),
  ],
  actOnBrainForStaff: async ({ markers }) => [
    ...(await requeueMarked(
      markers,
      async (item) =>
        await coreBrain.actOnBrainForStaff(env, { type: "requeue", item })
    )),
    await answer(
      "a rebuild of the word indexes",
      async () =>
        await coreBrain.actOnBrainForStaff(env, { type: "rebuild_words" })
    ),
    await answer(
      "a rebuild while one is under way",
      async () =>
        await coreBrain.actOnBrainForStaff(env, { type: "rebuild_words" })
    ),
    await answer(
      "an action named by the markers",
      async () =>
        await coreBrain.actOnBrainForStaff(
          env,
          unchecked({ type: markers.join(" ") })
        )
    ),
    await answer(
      "a re-embed",
      async () => await coreBrain.actOnBrainForStaff(env, { type: "reembed" })
    ),
    ...(await workMarked(
      markers,
      async (at) => {
        await coreBrain.actOnBrainForStaff(env, { type: "reembed" });
        await coreBrain.workBrain(env, at, noProducers);
      },
      "a marked item worked through core's clock after a re-embed"
    )),
  ],
  // The company's export is for an admin (core's route checks): its
  // probes ask what answers no content, never its files.
  startBrainExport: async () => [
    await answer("the company's export, started", async () => {
      const { id } = await coreBrain.startBrainExport(env);
      return typeof id;
    }),
  ],
  brainExportStatus: async (probing) => {
    const id = await companyExport(probing);
    return [
      await answer("the company's export, done", async () => {
        const status = await coreBrain.brainExportStatus(env, { id });
        return status?.state;
      }),
      await answer(
        "an export no one started",
        async () =>
          await coreBrain.brainExportStatus(env, { id: crypto.randomUUID() })
      ),
      await answer(
        "an id named by the markers",
        async () =>
          await coreBrain.brainExportStatus(
            env,
            unchecked({ id: probing.markers.join(" ") })
          )
      ),
    ];
  },
  brainExportFile: async (probing) => {
    const id = await companyExport(probing);
    return [
      await answer(
        "a file of an export no one started",
        async () =>
          await coreBrain.brainExportFile(env, {
            id: crypto.randomUUID(),
            file: "manifest.json",
          })
      ),
      await answer(
        "a file named by the markers",
        async () =>
          await coreBrain.brainExportFile(
            env,
            unchecked({ id, file: probing.markers.join(" ") })
          )
      ),
    ];
  },
  // The reader's own export: theirs alone, read whole. (A reader erased
  // whole is refused; someone who never kept anything always answers.)
  startOwnBrainExport: async ({ personId }) => [
    await answer(
      "the reader's own export, written and read whole",
      async () => await readersExport(personId)
    ),
    await answer(
      "the export of someone who never kept anything",
      async () => await readersExport(stranger())
    ),
  ],
  ownBrainExport: async (probing) => {
    await strangersExport(probing);
    return [
      await answer("the reader's own export, as it shows them", async () => {
        await readersExport(probing.personId);
        const status = await coreBrain.ownBrainExport(env, probing.personId);
        return [status?.state, status?.files];
      }),
      await answer(
        "the export of someone who never started one",
        async () => await coreBrain.ownBrainExport(env, stranger())
      ),
    ];
  },
  ownBrainExportFile: async (probing) => {
    const others = await strangersExport(probing);
    return [
      await answer(
        "a file of someone else's marked export",
        async () =>
          await coreBrain.ownBrainExportFile(env, probing.personId, {
            id: others,
            file: "manifest.json",
          }),
        "hidden"
      ),
      await answer(
        "a file of an export no one started",
        async () =>
          await coreBrain.ownBrainExportFile(env, probing.personId, {
            id: crypto.randomUUID(),
            file: "manifest.json",
          }),
        "nothing"
      ),
      await answer(
        "a file named by the markers",
        async () =>
          await coreBrain.ownBrainExportFile(
            env,
            probing.personId,
            unchecked({ id: others, file: probing.markers.join(" ") })
          )
      ),
    ];
  },
  // A restore has no reader: it goes only into a shared store that holds
  // nothing, so here, where it holds the markers, it is refused alike
  // whatever export it names.
  startBrainRestore: async (probing) => {
    const others = await companyExport(probing);
    return [
      await answer(
        "someone else's marked export",
        async () =>
          await refusedWith(
            async () => await coreBrain.startBrainRestore(env, others)
          ),
        "hidden"
      ),
      await answer(
        "an export no one started",
        async () =>
          await refusedWith(
            async () =>
              await coreBrain.startBrainRestore(env, crypto.randomUUID())
          ),
        "nothing"
      ),
      await answer(
        "an export named by the markers",
        async () =>
          await coreBrain.startBrainRestore(env, probing.markers.join(" "))
      ),
    ];
  },
  brainRestoreStatus: async (probing) => {
    const others = await companyExport(probing);
    return [
      await answer(
        "someone else's marked export",
        async () => await coreBrain.brainRestoreStatus(env, others),
        "hidden"
      ),
      await answer(
        "an export no one started",
        async () =>
          await coreBrain.brainRestoreStatus(env, crypto.randomUUID()),
        "nothing"
      ),
      await answer(
        "an export named by the markers",
        async () =>
          await coreBrain.brainRestoreStatus(env, probing.markers.join(" "))
      ),
    ];
  },
  // Adds Grasp's own skills only, by the names the release ships, a
  // skill every member may read: the release's own text, which holds no
  // marker, then refusals each holding the markers. A skill added with
  // them would be the company's to read.
  addShippedSkill: async ({ markers }) => {
    const text = markedText(markers);
    const expense = shippedSkills.find(
      ({ name }) => name === "file-an-expense"
    );
    const named = (name: string) =>
      `---\nname: ${name}\ndescription: ${text}\n---\n${text}`;
    return [
      await addShippedSkillAs("the release's own", {
        name: "file-an-expense",
        change: crypto.randomUUID(),
        text: expense?.text,
      }),
      await addShippedSkillAs("text with no card", {
        name: "file-an-expense",
        change: crypto.randomUUID(),
        text,
      }),
      await addShippedSkillAs("a card of another name", {
        name: "file-an-expense",
        change: crypto.randomUUID(),
        text: named("close-the-month"),
      }),
      await addShippedSkillAs("a name the release doesn't ship", {
        name: "unwritten",
        change: crypto.randomUUID(),
        text: named("unwritten"),
      }),
      await addShippedSkillAs("too much text", {
        name: "file-an-expense",
        change: crypto.randomUUID(),
        text: named("file-an-expense").padEnd(instructionsMaxLength + 1, " x"),
      }),
      await addShippedSkillAs("a name of the markers", {
        name: markers.join("\n"),
        change: crypto.randomUUID(),
        text: named("file-an-expense"),
      }),
      await addShippedSkillAs("a scope named by the markers", {
        name: "file-an-expense",
        scope: markers.join(""),
        change: crypto.randomUUID(),
        text: named("file-an-expense"),
      }),
    ];
  },
  listSkillsAs: async ({ personId, personal }) => [
    await answer(
      "the reader's skills",
      async () =>
        await coreBrain.listSkillsAs(
          env,
          personId,
          new Set(["file-an-expense"]),
          { reach: skillsReach(personal) }
        )
    ),
    await answer(
      "the reader's skills, without their own",
      async () =>
        await coreBrain.listSkillsAs(
          env,
          personId,
          new Set(["file-an-expense"]),
          { reach: "teams" }
        )
    ),
    await answer(
      "the reader's skills, as the company alone",
      async () =>
        await coreBrain.listSkillsAs(
          env,
          personId,
          new Set(["file-an-expense"]),
          { reach: "company" }
        )
    ),
    await answer(
      "as someone who isn't a member",
      async () =>
        await coreBrain.listSkillsAs(env, stranger(), new Set<string>(), {
          reach: "person",
        })
    ),
  ],
  readListedSkillsAs: async ({ personId, hiddenSkills, hiddenTeamSkills }) => {
    const shipped = {
      scope: "grasp",
      name: "file-an-expense",
      version: 1,
    } as const;
    return [
      await answer(
        "a shipped skill and a missing version",
        async () =>
          await coreBrain.readListedSkillsAs(env, personId, [
            shipped,
            { ...shipped, version: 999 },
          ])
      ),
      await answer(
        "as someone who isn't a member",
        async () =>
          await coreBrain.readListedSkillsAs(env, stranger(), [shipped])
      ),
      ...(await pairedOverSkills(
        hiddenSkills,
        async (name) =>
          await coreBrain.readListedSkillsAs(env, personId, [
            shipped,
            { scope: "person", name, version: 1 },
          ])
      )),
      ...(await pairedOverTeamSkills(
        hiddenTeamSkills,
        async (team, name) =>
          await coreBrain.readListedSkillsAs(env, personId, [
            shipped,
            { scope: "team", team, name, version: 1 },
          ])
      )),
    ];
  },
  // A skill is read by its own key alone: no producer's source is under
  // the skills' kind, so no hidden source can be named as one.
  readSkillAs: async ({
    personId,
    personal,
    markers,
    hiddenSkills,
    hiddenTeamSkills,
  }) => {
    const reach = skillsReach(personal);
    const read = async (name: string, wanted: unknown) =>
      await answer(
        name,
        async () =>
          await coreBrain.readSkillAs(env, personId, unchecked(wanted), {
            reach,
          })
      );
    return [
      await read("a skill never written", {
        scope: "company",
        name: "unwritten",
        version: 1,
      }),
      await read("a name of the markers", {
        scope: "grasp",
        name: markers.join(" "),
        version: 1,
      }),
      await read("a producer's kind as its scope", {
        scope: "upload",
        name: "unwritten",
        version: 1,
      }),
      await read("a team of the markers", {
        scope: "team",
        team: markers.join(""),
        name: "unwritten",
        version: 1,
      }),
      await answer(
        "as someone who isn't a member",
        async () =>
          await coreBrain.readSkillAs(
            env,
            stranger(),
            { scope: "grasp", name: "file-an-expense", version: 1 },
            { reach: "person" }
          )
      ),
      ...(await pairedOverSkills(
        hiddenSkills,
        async (name) =>
          await coreBrain.readSkillAs(
            env,
            personId,
            { scope: "person", name, version: 1 },
            { reach }
          )
      )),
      ...(await pairedOverTeamSkills(
        hiddenTeamSkills,
        async (team, name) =>
          await coreBrain.readSkillAs(
            env,
            personId,
            { scope: "team", team, name, version: 1 },
            { reach }
          )
      )),
    ];
  },
  // A source's key alone: a person's erasure is read from core's own
  // record of it (brain/report-routes.ts), never from the Brain.
  brainErasureForStaff: async ({ markers }) => {
    const holder = stranger();
    const kept = missingSource();
    const erased = missingSource();
    for (const source of [kept, erased]) {
      // oxlint-disable-next-line no-await-in-loop -- one add at a time
      await coreBrain.addSource(env, {
        source,
        change: crypto.randomUUID(),
        text: markedText(markers),
        readers: { kind: "owner", personId: holder },
      });
    }
    await coreBrain.eraseSource(env, {
      source: erased,
      readers: { kind: "owner", personId: holder },
      reason: "deleted",
    });
    return [
      await lookUpErasureForStaff(
        "a source no one added",
        keyOf(missingSource()),
        "nothing"
      ),
      await lookUpErasureForStaff(
        "someone else's marked source, never erased",
        keyOf(kept),
        "hidden"
      ),
      await lookUpErasureForStaff("an erased marked source", keyOf(erased)),
      await lookUpErasureForStaff(
        "a key of the markers",
        `upload:${markers.join(" ")}`
      ),
      await lookUpErasureForStaff(
        "a key of the markers, too long",
        markers.join("").repeat(300)
      ),
    ];
  },
  // Each of someone else's own skills, asked of as the reader's own,
  // answers as one no one wrote: the reader's own store is the only one
  // asked.
  readCurrentSkillAs: async ({
    personId,
    markers,
    hiddenSkills,
    hiddenTeamSkills,
  }) => [
    await answer(
      "a skill never written",
      async () =>
        await coreBrain.readCurrentSkillAs(env, personId, {
          scope: "person",
          name: "unwritten",
        })
    ),
    await answer(
      "a company skill of the markers",
      async () =>
        await coreBrain.readCurrentSkillAs(env, personId, {
          scope: "company",
          name: markers.join("-"),
        })
    ),
    await answer(
      "as someone who isn't a member",
      async () =>
        await coreBrain.readCurrentSkillAs(env, stranger(), {
          scope: "person",
          name: "unwritten",
        })
    ),
    ...(await pairedOverSkills(
      hiddenSkills,
      async (name) =>
        await coreBrain.readCurrentSkillAs(env, personId, {
          scope: "person",
          name,
        })
    )),
    ...(await pairedOverTeamSkills(
      hiddenTeamSkills,
      async (team, name) =>
        await coreBrain.readCurrentSkillAs(env, personId, {
          scope: "team",
          team,
          name,
        })
    )),
  ],
  // Core's own reads for its reconciler, which acts for no person: a
  // version number alone, of an audience's skill, whatever change or
  // skill is named; never text. Someone else's own skill's name, or the
  // markers, name none; an audience of the markers is refused.
  sharedChangeVersion: async ({ markers, hiddenSkills }) => [
    await answer(
      "a change never made",
      async () =>
        await coreBrain.sharedChangeVersion(env, {
          audience: { kind: "company" },
          name: "unwritten",
          change: "decision:unmade",
        })
    ),
    await answer(
      "a change of the markers",
      async () =>
        await coreBrain.sharedChangeVersion(env, {
          audience: { kind: "company" },
          name: "unwritten",
          change: markers.join(""),
        })
    ),
    await answer(
      "a team of the markers",
      async () =>
        await coreBrain.sharedChangeVersion(env, {
          audience: unchecked({ kind: "team", team: markers.join(":") }),
          name: "unwritten",
          change: "decision:unmade",
        })
    ),
    ...(await pairedOverSkills(
      hiddenSkills,
      async (name) =>
        await coreBrain.sharedChangeVersion(env, {
          audience: { kind: "company" },
          name,
          change: "decision:unmade",
        })
    )),
  ],
  sharedSkillVersion: async ({ markers, hiddenSkills }) => [
    await answer(
      "a skill never written",
      async () =>
        await coreBrain.sharedSkillVersion(env, {
          audience: { kind: "company" },
          name: "unwritten",
        })
    ),
    await answer(
      "a name of the markers",
      async () =>
        await coreBrain.sharedSkillVersion(env, {
          audience: { kind: "company" },
          name: markers.join("-"),
        })
    ),
    await answer(
      "an audience of the markers",
      async () =>
        await coreBrain.sharedSkillVersion(env, {
          audience: unchecked({ kind: markers.join("") }),
          name: "unwritten",
        })
    ),
    ...(await pairedOverSkills(
      hiddenSkills,
      async (name) =>
        await coreBrain.sharedSkillVersion(env, {
          audience: { kind: "company" },
          name,
        })
    )),
  ],
  // Pure: a skill is valid only as a pin, with a scope the Brain knows.
  pinnedMemorySchema: async () => [
    await answer(
      "a shared memory and its placement",
      async () =>
        await Promise.resolve(
          ["shared", "unknown"].map(
            (storeName) =>
              coreBrain.pinnedMemorySchema.safeParse({
                store: storeName,
                memory: crypto.randomUUID(),
                basis: {
                  about: crypto.randomUUID(),
                  object: null,
                  writer: "probe",
                  learnedAt: 0,
                  speaker: { kind: "system" },
                  source: null,
                },
              }).success
          )
        )
    ),
  ],
  pickedSkillAtSchema: async () => [
    await answer(
      "a listed skill, and one of a scope there isn't",
      async () =>
        await Promise.resolve(
          ["company", "gone"].map(
            (scope) =>
              coreBrain.pickedSkillAtSchema.safeParse({
                scope,
                name: "probe",
                version: 1,
                description: "Dropped.",
              }).data
          )
        )
    ),
  ],
  pinnedVersionRefSchema: async () => [
    await answer(
      "skill scopes",
      async () =>
        await Promise.resolve(
          ["person:probe", "gone:probe"].map(
            (id) =>
              coreBrain.pinnedVersionRefSchema.safeParse({
                source: { producer: "skill", id },
                version: 1,
              }).success
          )
        )
    ),
  ],
  // Pure: the Brain's key of a source, as its producer names it; the same
  // for everyone.
  sourceKeyOf: async () => [
    await answer(
      "a capture",
      async () =>
        await Promise.resolve(
          coreBrain.sourceKeyOf({ producer: "capture", id: "probe/key" })
        )
    ),
  ],
  // Pure: whether something names a source; the same for everyone.
  sourceRefSchema: async () => [
    await answer(
      "a source",
      async () =>
        await Promise.resolve(
          coreBrain.sourceRefSchema.safeParse({
            producer: "capture",
            id: "probe/key",
          }).success
        )
    ),
    await answer(
      "no producer's",
      async () =>
        await Promise.resolve(
          coreBrain.sourceRefSchema.safeParse({
            producer: "nobody",
            id: "probe/key",
          }).success
        )
    ),
  ],
  versionRefSchema: async () => [
    await answer(
      "a version",
      async () =>
        await Promise.resolve(
          coreBrain.versionRefSchema.safeParse({
            source: { producer: "upload", id: "probe-upload" },
            version: 1,
          }).success
        )
    ),
    await answer(
      "a kind no producer has",
      async () =>
        await Promise.resolve(
          coreBrain.versionRefSchema.safeParse({
            source: { producer: "gone", id: "probe-upload" },
            version: 1,
          }).success
        )
    ),
  ],
  // Pure: whose word a memory is, as a chat pins it; the same for everyone.
  speakerSchema: async () => [
    await answer(
      "a member's word",
      async () =>
        await Promise.resolve(
          coreBrain.speakerSchema.safeParse({
            kind: "internal",
            person: "probe-person",
          }).success
        )
    ),
    await answer(
      "a kind no speaker has",
      async () =>
        await Promise.resolve(
          coreBrain.speakerSchema.safeParse({ kind: "gone" }).success
        )
    ),
  ],
  audienceKeyOf: async ({ markers }) => [
    await answer(
      "the company",
      async () =>
        await Promise.resolve(coreBrain.audienceKeyOf({ kind: "company" }))
    ),
    await answer(
      "a team",
      async () =>
        await Promise.resolve(
          coreBrain.audienceKeyOf({ kind: "team", team: "probe-team" })
        )
    ),
    await answer(
      "an audience of the markers",
      async () =>
        await Promise.resolve(
          coreBrain.audienceKeyOf(unchecked({ kind: markers.join("") }))
        )
    ),
  ],
  audienceOf: async () => [
    await answer(
      "the company",
      async () => await Promise.resolve(coreBrain.audienceOf("company"))
    ),
    await answer(
      "a team",
      async () => await Promise.resolve(coreBrain.audienceOf("team:probe"))
    ),
    await answer(
      "none",
      async () => await Promise.resolve(coreBrain.audienceOf(null))
    ),
    await answer(
      "an empty team",
      async () => await Promise.resolve(coreBrain.audienceOf("team:"))
    ),
  ],
  // Writes only what a recorded decision says (skills/shares.ts): text that
  // isn't a skill of the name is refused, so a marked one is never written
  // where anyone reads it; nothing of it is listed after.
  writeSharedSkill: async ({ personId, markers }) => {
    const text = markedText(markers);
    const name = `probe-${crypto.randomUUID()}`;
    return [
      await answer(
        "a marked skill of another name",
        async () =>
          await coreBrain.writeSharedSkill(env, {
            audience: { kind: "company" },
            name,
            change: crypto.randomUUID(),
            text: `---\nname: ${name}-other\ndescription: ${text}\n---\n${text}`,
            retired: false,
            after: null,
          })
      ),
      await answer(
        "a name of the markers",
        async () =>
          await coreBrain.writeSharedSkill(env, {
            audience: { kind: "company" },
            name: markers.join(" "),
            change: crypto.randomUUID(),
            text,
            retired: true,
            after: null,
          })
      ),
      await answer(
        "the reader's skills after",
        async () =>
          await coreBrain.listSkillsAs(env, personId, new Set<string>(), {
            reach: "person",
          })
      ),
    ];
  },
  // Writes the reader's own store only: refusals holding the markers, and
  // one skill of the reader's that holds none.
  addOwnSkill: async ({ personId, markers }) => {
    const text = markedText(markers);
    const add = async (name: string, written: unknown) =>
      await answer(
        name,
        async () =>
          await coreBrain.addOwnSkill(env, personId, {
            change: crypto.randomUUID(),
            text: unchecked(written),
          })
      );
    const plain = `probe-${crypto.randomUUID()}`;
    return [
      await add(
        "a skill of the reader's own",
        `---\nname: ${plain}\ndescription: A probe.\n---\nSteps.`
      ),
      await add("text with no card", text),
      await add(
        "a name of the markers",
        `---\nname: Marked ${markers.join(" ")}\ndescription: ${text}\n---\n${text}`
      ),
      await add(
        "too much text",
        `---\nname: ${plain}\ndescription: x\n---\n${text}`.padEnd(
          instructionsMaxLength + 1,
          " x"
        )
      ),
      await answer(
        "as someone who isn't a member",
        async () =>
          await coreBrain.addOwnSkill(env, stranger(), {
            change: crypto.randomUUID(),
            text: `---\nname: ${plain}\ndescription: A probe.\n---\nSteps.`,
          })
      ),
    ];
  },
  // Erases in the reader's own store alone: someone else's of the same
  // name is untouched, and answers as one no one wrote.
  eraseOwnSkill: async ({ personId, markers, hiddenSkills }) => [
    await answer("a skill never written", async () => {
      await coreBrain.eraseOwnSkill(env, personId, "unwritten");
    }),
    await answer("a name of the markers", async () => {
      await coreBrain.eraseOwnSkill(env, personId, markers.join(" "));
    }),
    await answer("as someone who isn't a member", async () => {
      await coreBrain.eraseOwnSkill(env, stranger(), "unwritten");
    }),
    ...(await pairedOverSkills(hiddenSkills, async (name) => {
      await coreBrain.eraseOwnSkill(env, personId, name);
      return await coreBrain.listSkillsAs(env, personId, new Set<string>(), {
        reach: "person",
      });
    })),
  ],
  // Asks the reader's own store to draft a skill (GRA-1756): from sources
  // they may not read, nothing reaches a model; for someone who isn't a
  // member, refused.
  proposeOwnSkill: async ({ personId, markers, hiddenVersions }) => [
    await answer("from sources the reader may not read, ticked", async () => {
      await coreBrain.proposeOwnSkill(env, personId, {
        key: await proposalKey(),
        about: markedText(markers),
        subject: "probe@1",
      });
      return await askedOnTick(personId, draftedFrom(hiddenVersions));
    }),
    await answer("a key that isn't one", async () => {
      await coreBrain.proposeOwnSkill(env, personId, {
        key: markers.join(""),
        about: "A routine.",
        subject: "probe@1",
      });
    }),
    await answer("as someone who isn't a member", async () => {
      await coreBrain.proposeOwnSkill(env, stranger(), {
        key: await proposalKey(),
        about: "A routine.",
        subject: "probe@1",
      });
    }),
  ],
  // The reader's own proposals: never someone else's, which holds every
  // marker.
  ownSkillProposalsAs: async (probing) => {
    await strangersProposal(probing);
    return [
      await answer(
        "the reader's own, beside someone else's marked one",
        async () => await coreBrain.ownSkillProposalsAs(env, probing.personId)
      ),
      await answer(
        "as someone who isn't a member",
        async () => await coreBrain.ownSkillProposalsAs(env, stranger())
      ),
    ];
  },
  ownSkillProposalPages: async (probing) => {
    const { person } = await strangersProposal(probing);
    const read = async (reader = probing.personId) => {
      const cards = [];
      for await (const page of coreBrain.ownSkillProposalPages(env, reader)) {
        cards.push(...page);
      }
      return cards;
    };
    return [
      await answer("the reader's own suggestions", async () => await read()),
      await answer(
        "the marked draft as its non-member owner",
        async () => await read(person)
      ),
    ];
  },
  // Settles in the reader's own store alone: someone else's key answers as
  // one nobody proposed, and their proposal stays open.
  settleOwnSkillProposal: async (probing) => {
    const others = await strangersProposal(probing);
    const dismiss = async (draft: SkillProposal) =>
      await refusalOf(async () => {
        await coreBrain.settleOwnSkillProposal(env, probing.personId, draft);
      });
    return [
      await answer(
        "someone else's marked proposal",
        async () => {
          const refusal = await dismiss(others.draft);
          const left = await personalStore(others.person).skillProposals({
            reader: { person: others.person, groups: [] },
          });
          return { refusal, open: left.length };
        },
        "hidden"
      ),
      await answer(
        "a proposal nobody made",
        async () => ({
          refusal: await dismiss({ ...others.draft, key: await proposalKey() }),
          open: 1,
        }),
        "nothing"
      ),
      await answer("as someone who isn't a member", async () => {
        await coreBrain.settleOwnSkillProposal(env, stranger(), others.draft);
      }),
    ];
  },
  // A text checked as a person's own skill takes it: no reader, and only
  // what it is given (so never the markers, which it would echo back).
  ownSkillTextOf: async () => [
    await answer(
      "a skill",
      async () =>
        await Promise.resolve(
          coreBrain.ownSkillTextOf(
            "---\nname: probe\ndescription: A probe.\n---\nSteps.\n"
          )
        )
    ),
    await answer(
      "a skill declaring needs it can't say",
      async () =>
        await Promise.resolve(
          coreBrain.ownSkillTextOf(
            "---\nname: probe\ndescription: A probe.\nrequires:\n  tools: mail.send\n---\nSteps.\n"
          )
        )
    ),
    await answer(
      "no skill",
      async () => await Promise.resolve(coreBrain.ownSkillTextOf("Steps."))
    ),
  ],
  // Planning has only the caller's text and the host's decision. No store reads.
  asQuestion: async () => [
    await answer(
      "a search",
      async () => await Promise.resolve(coreBrain.asQuestion("How long?"))
    ),
  ],
  // The vector of the caller's own words. No store reads.
  meaningOf: async () => [
    await answer(
      "a question's vector",
      async () => await coreBrain.meaningOf(env, "How long?")
    ),
  ],
  // Pure pin formatting: reshapes a caller-supplied pin, no store reads.
  ledgerPinOf: async () => [
    await answer(
      "a memory pin",
      async () =>
        await Promise.resolve(
          coreBrain.ledgerPinOf({
            kind: "memory",
            source: null,
            position: null,
            memoryId: "mem-1",
            basis: {
              writer: null,
              learnedAt: 0,
              speaker: { kind: "system" },
              about: "ent-1",
              object: null,
            },
            offset: null,
            length: null,
            digest: "0".repeat(64),
            contested: false,
          })
        )
    ),
  ],
  recallHistoryLimit: async () => [
    await answer(
      "visible messages",
      async () => await Promise.resolve(coreBrain.recallHistoryLimit)
    ),
  ],
  // A number, the longest group name the Brain takes: the same for everyone.
  principalMaxLength: async () => [
    await answer(
      "the longest group name",
      async () => await Promise.resolve(coreBrain.principalMaxLength)
    ),
  ],
  // A number, the most sources one removal takes: the same for everyone.
  removalsMax: async () => [
    await answer(
      "the most sources one removal takes",
      async () => await Promise.resolve(coreBrain.removalsMax)
    ),
  ],
  // A list of words, the kinds of memory a pack names: the same for everyone.
  memoryTypes: async () => [
    await answer(
      "the kinds of memory",
      async () => await Promise.resolve(coreBrain.memoryTypes)
    ),
  ],
  // A removal of some of one person's own sources, as `removeSource` (above):
  // no reader, alike whether there was anything to remove, and no marker.
  removeOwnSources: async ({ markers }) => {
    const personId = stranger();
    const marked = missingSource();
    await coreBrain.addSource(env, {
      source: marked,
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers: { kind: "owner", personId },
    });
    return [
      await removeOwnSourcesAs(
        "sources no one added",
        { personId, sources: [missingSource(), missingSource()] },
        "nothing"
      ),
      await removeOwnSourcesAs(
        "someone else's marked source, beside one no one added",
        { personId, sources: [marked, missingSource()] },
        "hidden"
      ),
      await removeOwnSourcesAs(
        "the same removal again",
        { personId, sources: [marked] },
        "hidden"
      ),
      await removeOwnSourcesAs("no sources", { personId, sources: [] }),
      await removeOwnSourcesAs("a person named by the markers", {
        personId: markers.join("\n"),
        sources: [missingSource()],
      }),
      await removeOwnSourcesAs("more sources than one removal takes", {
        personId,
        sources: Array.from({ length: coreBrain.removalsMax + 1 }, () =>
          missingSource()
        ),
      }),
      await removeOwnSourcesAs("an unknown field", {
        personId,
        sources: [missingSource()],
        extra: markers.join(" "),
      }),
    ];
  },
  // A removal of sources the shared store holds, as `removeSource` (above):
  // no reader, alike whether there was anything to remove, and no marker.
  removeSharedSources: async ({ markers }) => {
    const marked = missingSource();
    await coreBrain.addSource(env, {
      source: marked,
      change: crypto.randomUUID(),
      text: markedText(markers),
      readers: { kind: "everyone" },
    });
    return [
      await removeSharedSourcesAs(
        "sources no one added",
        [missingSource(), missingSource()],
        "nothing"
      ),
      await removeSharedSourcesAs(
        "a marked source, beside one no one added",
        [marked, missingSource()],
        "hidden"
      ),
      await removeSharedSourcesAs("the same removal again", [marked], "hidden"),
      await removeSharedSourcesAs("no sources", []),
      await removeSharedSourcesAs(
        "more sources than one call of the store takes",
        Array.from({ length: coreBrain.removalsMax + 1 }, () => missingSource())
      ),
      await removeSharedSourcesAs("a source named by the markers", [
        { producer: markers.join(" "), id: "x" },
      ]),
    ];
  },
  personalSourceAccess: async ({ personId }) => [
    await answer("a missing run among ordinary sources", async () => {
      const access = coreBrain.personalSourceAccess(env);
      return [
        ...(await access.withheld(personId, ["run:missing", "upload:sample"])),
      ];
    }),
  ],

  // The host of a store's own alarm: refused for any name but a person's
  // own store's; for the reader's own, its report kept and summed into
  // staff's totals, which hold numbers alone.
  alarmHostOf: async ({ personId, markers }) => [
    await answer(
      "the shared store's",
      async () => await coreBrain.alarmHostOf(env, "brain", noRuns)
    ),
    await answer(
      "a store named by the markers",
      async () => await coreBrain.alarmHostOf(env, markers.join(" "), noRuns)
    ),
    await answer(
      "a person's store named by the markers",
      async () =>
        await coreBrain.alarmHostOf(env, `person:${markers.join("")}`, noRuns)
    ),
    await answer("the reader's own store's, its report kept", async () => {
      const host = await coreBrain.alarmHostOf(
        env,
        `person:${personId}`,
        noRuns
      );
      await host.report(
        await personalBrainOf(
          inJurisdiction(env, env.BRAIN_STORE),
          personId
        ).workOverview(),
        false
      );
      const { ownStores } = await coreBrain.brainStaffReport(env);
      return { model: host.embedders.model, totals: ownStores };
    }),
  ],
  // A check of a text alone, which reads nothing of the Brain: it answers
  // a code, never anything of the text.
  sourceTextProblem: async ({ markers }) => [
    await answer(
      "a text holding the markers",
      async () =>
        await Promise.resolve(coreBrain.sourceTextProblem(markedText(markers)))
    ),
    await answer(
      "whitespace alone",
      async () => await Promise.resolve(coreBrain.sourceTextProblem(" \n\t"))
    ),
    await answer(
      "past a source's bound",
      async () =>
        await Promise.resolve(
          coreBrain.sourceTextProblem(oversizedText(markers))
        )
    ),
  ],
  // Pure: a memory's place as one string, from what the caller names
  // alone, so no markers.
  memoryKeyOf: async () => [
    await answer("a memory's place", async () => {
      await Promise.resolve();
      return coreBrain.memoryKeyOf({
        store: "shared",
        memory: crypto.randomUUID(),
      });
    }),
  ],
  recalledMemoryPin: async ({ personId, sharedWord, personal, company }) => [
    await answer("pins on the shared word", async () => {
      const pack = await coreBrain.recallAs(env, personId, {
        question: sharedWord,
        personal,
        ...(company ? { company: true } : {}),
        only: "memories",
        budget: { tokens: 1800 },
      });
      return pack.memories.map(coreBrain.recalledMemoryPin);
    }),
  ],
  pinnedPlacementKey: async () => [
    await answer("a memory and its two endpoints", async () => {
      await Promise.resolve();
      return coreBrain.pinnedPlacementKey(
        { store: "shared", memory: crypto.randomUUID() },
        { about: crypto.randomUUID(), object: crypto.randomUUID() }
      );
    }),
  ],
  // Pure: whether an error is the Brain's refusal while it restores; a
  // yes or no, whatever the error holds.
  isBrainRestoring: async ({ markers }) => [
    await answer("an error naming the markers", async () => {
      await Promise.resolve();
      return coreBrain.isBrainRestoring(new Error(markers.join(" ")));
    }),
  ],
  shippedSkillsPrefix: async () => [
    await answer(
      "the release's skill namespace",
      async () => await Promise.resolve(coreBrain.shippedSkillsPrefix)
    ),
  ],
  // Pure: a skill's key as a run keeps it, from what the caller names
  // alone (a name it gives comes back as given), so no markers.
  skillVersionRefOf: async () => [
    await answer("a skill", async () => {
      await Promise.resolve();
      return coreBrain.skillVersionRefOf({
        scope: "grasp",
        name: "file-an-expense",
        version: 1,
      });
    }),
    await answer("not a skill's scope", async () => {
      await Promise.resolve();
      return coreBrain.skillVersionRefOf(
        unchecked({ scope: "upload", name: "file-an-expense", version: 1 })
      );
    }),
  ],
  // Events have no reader and nothing reads them back (GRA-1763): a
  // record answers alike whether its steps are marked, someone else's or
  // no member's, and holds no marker; one refused names nothing of them.
  recordEvents: async ({ personId, markers }) => {
    const marked = markers.map((marker) =>
      stepOf(personId, takenOnce(marker), marker)
    );
    return [
      await record("the reader's marked steps", marked, "hidden"),
      await record("the same steps again", marked, "hidden"),
      await record(
        "a step of someone who is no member",
        [stepOf(stranger(), "mail.send", null)],
        "nothing"
      ),
      await record("a marked step dated after now", [
        {
          ...stepOf(personId, takenOnce(markers[0] ?? "mail"), null),
          at: new Date(Date.now() + 86_400_000),
        },
      ]),
      await record("a step longer than a step may be", [
        stepOf(personId, markers.join(" ").repeat(64), null),
      ]),
      await record("a step of no one", [stepOf("", markers.join(" "), null)]),
      await record("a step at no time", [
        { ...stepOf(personId, "mail.send", null), at: markers.join(" ") },
      ]),
    ];
  },
  retireTeamEvents: async () => [
    await answer("retiring a team", async () => {
      await coreBrain.retireTeamEvents(env, crypto.randomUUID());
    }),
  ],
  expireEvents: async ({ personId, markers }) => {
    await coreBrain.recordEvents(env, [
      {
        key: crypto.randomUUID(),
        personId,
        step: takenOnce(markers[0] ?? "mail"),
        system: takenOnce(markers[0] ?? "mail"),
        writes: true,
        item: markers.join(" "),
        at: new Date(),
      },
    ]);
    return [
      await answer("an expiry with marked events kept", async () => {
        await coreBrain.expireEvents(env);
      }),
    ];
  },
  // Routines seen in activity (GRA-1764): what at least five people of a
  // team did, never fewer. The reader and three more of a team of five
  // taking marked steps, again and again, answers just as before.
  observedRoutinesOf: async ({ personId, markers }) => {
    const before = await answer(
      "the routines seen, before four people took marked steps",
      async () => await coreBrain.observedRoutinesOf(env),
      "nothing"
    );
    const others = await Promise.all(
      Array.from(
        { length: minTeamShown - 1 },
        async () => await orgMember("user")
      )
    );
    await newTeam(personId, ...others.map(({ userId }) => userId));
    const four = [personId, ...others.slice(1).map(({ userId }) => userId)];
    const hourAgo = new Date(Date.now() - 3_600_000);
    // The same marked steps for the four, and for no one else.
    const marks = markers.map(takenOnce);
    await coreBrain.recordEvents(
      env,
      four.flatMap((who) =>
        marks.flatMap((marker) => [
          { ...stepOf(who, "deals.read", null), system: marker, at: hourAgo },
          { ...stepOf(who, marker, marker), system: "mail" },
        ])
      )
    );
    await routinesReadAnew();
    return [
      before,
      await answer(
        "the routines seen, after four people took marked steps",
        async () => await coreBrain.observedRoutinesOf(env),
        "hidden"
      ),
    ];
  },
} satisfies Record<
  Exclude<CoreMember, CorePersonMember | CoreCodeMember | CoreAppMember>,
  Probe
>;
