import { brainOf, recallBudgetMax } from "@grasp-os/brain-next/contract";
import type { Pack } from "@grasp-os/brain-next/contract";
import {
  modelFileKey,
  modelFilesOf,
  shippedModel,
} from "@grasp-os/embed/model-files";
import { brainWithoutMeaningReasons } from "@grasp-os/shared/brain-report";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  calls,
  poisonWord,
  putTestModel,
} from "../../../packages/embed/test/test-models.ts";
import type {
  BreakableEmbedder,
  Breakage,
} from "../../../packages/embed/test/test-models.ts";
import {
  addSource,
  brainStaffReport,
  recallAs,
  rememberAs,
} from "../src/brain-next.ts";
import type {
  RecalledPack,
  SourceReaders,
  SourceRef,
} from "../src/brain-next.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { questionVectorMs } from "../src/embedder.ts";
import { soleReadersOf } from "./brain-next-sole-readers.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { mockIdp } from "./idp.ts";
import { meantAs } from "./meaning-vectors.ts";
import { signedInWithRole } from "./sign-in.ts";
import { testBinding } from "./test-env.ts";

// Recall by meaning through core (GRA-1769), with the embed package's
// int8 test model as if it shipped and its breakable embedder in core's
// EMBEDDER's place (BREAKABLE_EMBEDDER in vite.config.ts). Core embeds the
// question with its question embedder and hands the vector on with its
// build; however that embedder fails, every recall answers, exactly as
// recall by words and exact parts alone, and the log says why, with
// nothing of the question or the person.

const idp = mockIdp();

/** `value`, as the type its binding has in core's tests. */
const asBound = (value: unknown): never =>
  // SAFETY: vite.config.ts binds BREAKABLE_EMBEDDER to `BreakableEmbedder`,
  // which the Worker's own types don't know.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  value as never;

/** The breakable embedders, which this file's tests give core as EMBEDDER. */
const embedders = (): DurableObjectNamespace<BreakableEmbedder> =>
  asBound(testBinding("BREAKABLE_EMBEDDER"));

/** Core's question embedder: the object every question goes to. */
const questions = () => embedders().getByName("questions");

const store = () => brainOf(inJurisdiction(env, env.BRAIN_STORE));

const english =
  "The supplier sends the invoice on the first day of every month. Payment is due thirty days later.";

/** A question in Dutch sharing no word with the passage. */
const question = "Wanneer moeten wij de leverancier betalen?";

/** A second passage, in Dutch, sharing a word with `withWords` only. */
const dutch = "Pallets staan klaar in hal drie.";

/** A question the words way finds `dutch` for. */
const withWords = `${question} En de pallets?`;

/** How many recalls the store counted by meaning, and without it for any reason. */
const recallCounts = async (): Promise<{
  meaning: number;
  without: number;
}> => {
  const { recall } = await brainStaffReport(env);
  return {
    meaning: recall.ways.meaning.recalls,
    without: Object.values(recall.withoutMeaning).reduce(
      (sum, count) => sum + count,
      0
    ),
  };
};

/** What core logs when a recall goes without the person's use of memories. */
const withoutUse = "brain.recall.without_use";

/** What core logged as warnings while `run` ran, and its answer. */
const warnedOf = async <T>(
  run: () => Promise<T>
): Promise<{ value: T; warned: unknown[] }> => {
  const warned: unknown[] = [];
  const spy = vi
    .spyOn(console, "warn")
    .mockImplementation((...args: unknown[]) => {
      warned.push(...args);
    });
  try {
    return { value: await run(), warned };
  } finally {
    spy.mockRestore();
  }
};

describe("recall by meaning, through core", () => {
  let personId = "";
  /** The team of the person alone their sources are for. */
  let readers: SourceReaders = { kind: "none" };
  /** The person's sources, by the Brain's key for each (core's brain-next.ts). */
  const sources = new Map<string, SourceRef>();
  /**
   * Sources the person may not read, holding the words `withWords` finds
   * by: another person's team's, and that person's own.
   */
  const hidden = new Set<string>();

  /**
   * The pack the store gives the person by words and exact parts alone,
   * each item citing its source as core does.
   */
  const withoutMeaning = async (asked: string): Promise<RecalledPack> => {
    const pack: Pack = await store().recall({
      question: asked,
      reader: {
        person: personId,
        groups: readers.kind === "team" ? [`team:${readers.teamId}`] : [],
      },
      budget: { tokens: recallBudgetMax },
    });
    return {
      ...pack,
      items: pack.items.map((item) => ({
        ...item,
        source: sources.get(item.source) ?? { producer: "upload", id: "" },
      })),
      memories: pack.memories.map((memory) => ({
        ...memory,
        store: "shared" as const,
        // The shared store holds no memories: a type's adapter, never compared.
        said: "system" as const,
        source:
          memory.source === null
            ? null
            : {
                source: sources.get(memory.source.source) ?? {
                  producer: "upload",
                  id: "",
                },
                version: memory.source.version,
              },
      })),
    };
  };

  /**
   * What core recalls for `asked`, as the person, and what it logged. On a
   * clock that stands still, core's too (its objects run in the tests'
   * isolate): the question's vector and the person's use of memories are
   * each waited for at most `questionVectorMs`, and on a busy runner a
   * working embedder or Workspace took longer, so the recall went without
   * them. Once `runsOut` settles (a wait the recall can't end itself has
   * begun), the clock goes on by that limit and no further, so the recall
   * answers only if it waits no longer. Its use of memories, waited for
   * alongside, may have run out with it, as the Workspace's pace decides,
   * so that warning is left out of what it logged. A recall that must wait
   * out its limit on the real clock (`waitsOut`, an embedder held until the
   * test mends it) leaves it out too.
   */
  const recalled = async (
    asked: string,
    {
      asker = personId,
      waitsOut = false,
      runsOut,
      asOf,
    }: {
      asker?: string;
      waitsOut?: boolean;
      runsOut?: Promise<unknown>;
      asOf?: Date;
    } = {}
  ) => {
    if (!waitsOut) {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    }
    try {
      const recall = warnedOf(
        async () =>
          await recallAs(env, asker, {
            personal: true,
            question: asked,
            budget: { tokens: recallBudgetMax },
            ...(asOf === undefined ? {} : { asOf }),
          })
      );
      if (runsOut !== undefined) {
        // The limit, and not a moment more: on a clock that moves no
        // further, the recall answers only if it waits for nothing past it.
        await runsOut;
        await vi.advanceTimersByTimeAsync(questionVectorMs);
      }
      const { value, warned } = await recall;
      return {
        value,
        warned:
          waitsOut || runsOut !== undefined
            ? warned.filter(
                (each) =>
                  !(
                    typeof each === "object" &&
                    each !== null &&
                    Reflect.get(each, "event") === withoutUse
                  )
              )
            : warned,
      };
    } finally {
      vi.useRealTimers();
    }
  };

  /**
   * The person and their passage, embedded, once for the file: inside the
   * first test, as the identity provider answers inside a test only.
   */
  const setUp = async (): Promise<void> => {
    if (personId !== "") {
      return;
    }
    ({ userId: personId } = await signedInWithRole(idp, "user"));
    // In the shared store, which core's clock embeds: a person's own store
    // does its own work (its alarm).
    readers = await soleReadersOf(personId);
    for (const text of [english, dutch]) {
      const source: SourceRef = { producer: "upload", id: crypto.randomUUID() };
      sources.set(`${source.producer}:${source.id}`, source);
      // oxlint-disable-next-line no-await-in-loop -- one source at a time
      await addSource(env, {
        source,
        change: crypto.randomUUID(),
        text,
        readers,
      });
      if (text === english) {
        // What it means is the question's meaning: the test model's
        // scores mean nothing.
        // oxlint-disable-next-line no-await-in-loop -- one source at a time
        await meantAs(
          brainOf(inJurisdiction(env, env.BRAIN_STORE)),
          source,
          1,
          question
        );
      }
    }
    // What the person may not read, holding the words they recall by, so a
    // recall that goes without meaning shows whether it keeps to them.
    const { userId: other } = await signedInWithRole(idp, "user");
    for (const othersReaders of [
      await soleReadersOf(other),
      { kind: "owner", personId: other } as const,
    ]) {
      const source: SourceRef = { producer: "upload", id: crypto.randomUUID() };
      hidden.add(source.id);
      // oxlint-disable-next-line no-await-in-loop -- one source at a time
      await addSource(env, {
        source,
        change: crypto.randomUUID(),
        text: "De pallets voor de andere klant staan in hal vier.",
        readers: othersReaders,
      });
    }
    await brainWorkedNow();
    // Loaded once, as the clock warms it, so no question waits for it.
    await questions().embed("Warm-up.");
  };

  beforeEach(async () => {
    // Core's embedder is the breakable one for this file's tests; the next
    // file starts with the env as configured (start-each-file.ts).
    Reflect.set(env, "EMBEDDER", embedders());
    await questions().breakAs(null);
    await setUp();
  });

  it("finds a passage that shares no word with the question by meaning, logs nothing, and counts the recall by meaning for staff", async () => {
    const before = await recallCounts();
    const { value, warned } = await recalled(question);
    const after = await recallCounts();
    const byWords = await withoutMeaning(question);

    expect({
      english: value.items
        .filter(({ text }) => text === english)
        .map(({ found }) => found),
      hiddenCited: value.items.filter(({ source }) => hidden.has(source.id)),
      byWords: byWords.items,
      warned,
      meaning: after.meaning - before.meaning,
      without: after.without - before.without,
    }).toStrictEqual({
      english: ["meaning"],
      hiddenCited: [],
      byWords: [],
      warned: [],
      meaning: 1,
      without: 0,
    });
  });

  it.for<{ breakage: Breakage; asked: string; reason: string }>([
    { breakage: "held", asked: withWords, reason: "timed_out" },
    { breakage: "crash", asked: withWords, reason: "failed" },
    {
      breakage: "trap",
      asked: `${withWords} ${poisonWord}`,
      reason: "refused",
    },
    { breakage: "nan", asked: withWords, reason: "unusable" },
    { breakage: "zeros", asked: withWords, reason: "unusable" },
  ])(
    "answers by words and exact parts alone when the question embedder is $breakage, logging $reason and nothing of the question or the person, and counting it for staff",
    async ({ breakage, asked, reason }) => {
      await questions().breakAs(breakage);

      const before = await brainStaffReport(env);
      const { value, warned } = await recalled(asked, {
        waitsOut: breakage === "held",
      });
      const after = await brainStaffReport(env);
      await questions().breakAs(null);

      const byWords = await withoutMeaning(asked);
      const said = JSON.stringify(warned);
      expect({
        pack: value,
        byWords: byWords.items.map(({ text, found }) => ({ text, found })),
        hiddenCited: value.items.filter(({ source }) => hidden.has(source.id)),
        warned,
        tellsQuestion: said.includes("leverancier"),
        tellsPerson: said.includes(personId),
        counted: Object.fromEntries(
          brainWithoutMeaningReasons.map((each) => [
            each,
            after.recall.withoutMeaning[each] -
              before.recall.withoutMeaning[each],
          ])
        ),
        meaning:
          after.recall.ways.meaning.recalls -
          before.recall.ways.meaning.recalls,
      }).toStrictEqual({
        pack: byWords,
        byWords: [{ text: dutch, found: "words" }],
        hiddenCited: [],
        warned: [{ event: "brain.recall.without_meaning", reason }],
        tellsQuestion: false,
        tellsPerson: false,
        counted: Object.fromEntries(
          brainWithoutMeaningReasons.map((each) => [
            each,
            each === reason ? 1 : 0,
          ])
        ),
        meaning: 0,
      });
    }
  );

  it("answers by words while the model's files are missing, asking the question embedder once and warning of no recall, and by meaning once they are back", async () => {
    // The question embedder fails as one does without the files, and the
    // files are gone from the bucket, as on a stack started without them.
    await questions().breakAs("crash");
    await Promise.all(
      modelFilesOf(shippedModel).map(async (file) => {
        await env.MODEL_FILES.delete(modelFileKey(file));
      })
    );
    const before = await recallCounts();
    const askedBefore = calls.length;
    const first = await recalled(withWords);
    const askedFirst = calls.length;
    const second = await recalled(withWords);
    const askedSecond = calls.length;
    const missing = await recallCounts();
    await putTestModel(env.MODEL_FILES, shippedModel);
    await questions().breakAs(null);
    const back = await recalled(question);

    expect({
      found: [first, second].map(({ value }) =>
        value.items.map(({ text, found }) => ({ text, found }))
      ),
      warned: [first.warned, second.warned],
      asked: [askedFirst - askedBefore, askedSecond - askedFirst],
      without: missing.without - before.without,
      back: back.value.items
        .filter(({ text }) => text === english)
        .map(({ found }) => found),
      backWarned: back.warned,
    }).toStrictEqual({
      found: [
        [{ text: dutch, found: "words" }],
        [{ text: dutch, found: "words" }],
      ],
      warned: [[], []],
      asked: [1, 0],
      without: 2,
      back: ["meaning"],
      backWarned: [],
    });
  });

  it.for<{
    when: "after a failed question" | "while the files are missing";
    bucket: "throws" | "hangs";
    reason: string;
    /** How often the recall asks the question embedder. */
    asked: number;
  }>([
    {
      when: "after a failed question",
      bucket: "throws",
      reason: "failed",
      asked: 1,
    },
    {
      when: "after a failed question",
      bucket: "hangs",
      reason: "failed",
      asked: 1,
    },
    {
      when: "while the files are missing",
      bucket: "throws",
      reason: "failed",
      asked: 1,
    },
    // The look at the bucket takes the whole limit, so the question is
    // late and the embedder isn't asked: a call then would reach it after
    // the recall gave up, and break it while the test mends it.
    {
      when: "while the files are missing",
      bucket: "hangs",
      reason: "timed_out",
      asked: 0,
    },
  ])(
    "answers by words within the question's limit when the model files bucket $bucket $when",
    async ({ when, bucket, reason, asked }) => {
      const files = env.MODEL_FILES;
      await questions().breakAs("crash");
      if (when === "while the files are missing") {
        await Promise.all(
          modelFilesOf(shippedModel).map(async (file) => {
            await files.delete(modelFileKey(file));
          })
        );
        // Core now knows they are missing, and looks at the bucket first.
        await recalled(withWords);
      }
      // A bucket that is down, or one that never answers: asked, it says so.
      const lookedAt = Promise.withResolvers<true>();
      const broken = {
        head: async (): Promise<never> => {
          lookedAt.resolve(true);
          return bucket === "throws"
            ? await Promise.reject(new Error("The bucket is down"))
            : await Promise.withResolvers<never>().promise;
        },
      };
      Reflect.set(env, "MODEL_FILES", broken);
      const askedBefore = calls.length;
      try {
        // The bucket that hangs never answers: the recall answers once the
        // question's limit is over from the look's start, not later.
        const { value, warned } = await recalled(
          withWords,
          bucket === "hangs" ? { runsOut: lookedAt.promise } : {}
        );
        Reflect.set(env, "MODEL_FILES", files);
        await questions().breakAs(null);
        const byWords = await withoutMeaning(withWords);

        expect({
          pack: value,
          warned,
          asked: calls
            .slice(askedBefore)
            .filter(({ texts }) => texts.includes(withWords)).length,
        }).toStrictEqual({
          pack: byWords,
          warned: [{ event: "brain.recall.without_meaning", reason }],
          asked,
        });
      } finally {
        Reflect.set(env, "MODEL_FILES", files);
        await putTestModel(files, shippedModel);
        await questions().breakAs(null);
        // So no later test starts with the files known missing.
        await recalled(question);
      }
    }
  );

  it("looks up names without embedding common words alone, but embeds a quoted phrase of them", async () => {
    const statement = "Will runs the depot";
    const { userId: asker } = await signedInWithRole(idp, "user");
    await rememberAs(env, asker, {
      change: crypto.randomUUID(),
      about: { kind: "person", names: ["Will"] },
      type: "fact",
      statement,
      quote: statement,
    });
    const before = calls.length;
    const counts = await recallCounts();
    const name = await recalled("Who is Will?", { asker });
    const facts = await recallAs(env, asker, {
      only: "memories",
      question: "Will depot",
      personal: true,
      budget: { tokens: 800 },
    });
    expect(facts.memories.map((fact) => fact.statement)).toContain(statement);
    const followUp = await recalled("And him?");
    const symbol = await recalled("👍");
    const phrase = await recalled('"on the"');
    const after = await recallCounts();
    const questionId = questions().id.toString();

    expect({
      asked: calls
        .slice(before)
        .filter(({ object }) => object === questionId)
        .flatMap(({ texts }) => texts),
      memories: name.value.memories.map((memory) => [
        memory.statement,
        memory.found,
        memory.store,
      ]),
      passages: [name, followUp, symbol].flatMap(({ value }) => value.items),
      exact: phrase.value.items
        .filter(({ found }) => found === "exact")
        .map(({ text }) => text),
      meaning: after.meaning - counts.meaning,
      without: after.without - counts.without,
    }).toStrictEqual({
      asked: ['"on the"'],
      memories: [[statement, "entities", "own"]],
      passages: [],
      exact: [english],
      meaning: 1,
      without: 0,
    });
  });

  it("asks the question embedder nothing as of a moment, and logs nothing", async () => {
    // A working embedder, on the clock that stands still: a call would show in
    // `asked`, and the person's use of memories is read whatever the runner.
    const before = calls.length;

    const { value, warned } = await recalled(withWords, { asOf: new Date() });
    const asked = calls
      .slice(before)
      .filter(({ texts }) => texts.includes(withWords)).length;

    expect({
      asked,
      warned,
      found: value.items.map(({ text, found }) => ({ text, found })),
    }).toStrictEqual({
      asked: 0,
      warned: [],
      found: [{ text: dutch, found: "words" }],
    });
  });
});
