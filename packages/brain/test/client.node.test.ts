import { createBrainClient } from "@grasp-os/brain";
import type {
  BrainClient,
  BrainStoreHandle,
  RecallScope,
  ConversationalRecallRequest,
} from "@grasp-os/brain";
import type {
  Finding,
  RecallRequest,
  RecallOutcome,
} from "@grasp-os/brain/contract";
import { describe, expect, it, vi } from "vite-plus/test";

const reader = { person: "member", groups: ["company", "team"] };
const company = { person: null, groups: ["company"] };
const request: RecallRequest = {
  reader,
  question: "delivery",
  budget: { tokens: 1000 },
};
const passage = (source: string, row = 1) => ({
  row,
  source,
  version: 1,
  position: 0,
  addedAt: 1,
  text: "delivery",
  length: 8,
  words: 1,
  bodyWords: 1,
  exact: 1,
  stops: 0,
  evidenceWeek: "2026-W48",
});
const found = (...sources: string[]): Finding => ({
  words: sources.map((source, index) => passage(source, index + 1)),
  subjects: [],
  terms: sources.length ? [0] : [],
  exact: [],
  capped: [],
  stopWords: [],
  meaning: [],
  memories: { words: [], entities: [], meaning: [], rivals: [] },
  snapshot: { epoch: "stable", revocable: false, revocableKeys: [] },
});
const unexpected = (): never => {
  throw new Error("Unexpected store operation");
};
const handle = (
  find: (input: Parameters<BrainStoreHandle["find"]>[0]) => Finding
): BrainStoreHandle => ({
  find: async (input) => await Promise.resolve(find(input)),
  accessEpoch: vi
    .fn<BrainStoreHandle["accessEpoch"]>()
    .mockResolvedValue("stable"),
  readEntityNames: unexpected,
  counterparts: unexpected,
  readableMemories: unexpected,
  noteRecallOutcome: async () => {
    await Promise.resolve();
  },
});

const searched = async (
  client: BrainClient,
  input: ConversationalRecallRequest
) => {
  const result = await client.recall(input);
  if (result.action !== "search") {
    throw new Error("Expected a search");
  }
  return result;
};

const literal = {
  question: request.question,
  budget: request.budget,
  scope: async () => await Promise.resolve({ reader, company }),
  model: async () => await Promise.resolve({ action: "search", query: null }),
};
const failedResolution = new Error("Resolved embedding unavailable");
const failSecond = async (query: string) => {
  if (query === "shipment") {
    throw failedResolution;
  }
  return await Promise.resolve({});
};

/** Which end of a long message (`pasted`) a search asks. */
const endOf = (question: string) =>
  question.startsWith("delivery") ? "opening" : "closing";

describe("standalone Brain client", () => {
  it("plans a question and packs shared, personal and passage-only searches in Node", async () => {
    const outcomes: RecallOutcome[] = [];
    const shared = handle(({ only }) =>
      found(only === "passages" ? "sdk" : "company")
    );
    shared.noteRecallOutcome = async (outcome) => {
      outcomes.push(outcome);
      await Promise.resolve();
    };
    const client = createBrainClient({
      shared,
      own: handle(() => found("personal")),
    });
    const automatic = await client.recall({
      ...request,
      model: async () =>
        await Promise.resolve({ action: "search", query: null }),
    });
    const both = await client.recall(request);
    const attributed = await client.recallOwned(request);
    const sdk = await client.recallPassages({ ...request, reader: company });
    expect(
      both.items.map(({ source, evidenceWeek }) => [source, evidenceWeek])
    ).toStrictEqual([
      ["company", "2026-W48"],
      ["personal", "2026-W48"],
    ]);
    expect(automatic).toMatchObject({
      action: "search",
      query: request.question,
      pack: both,
      fromOwn: true,
    });
    expect(attributed).toMatchObject({ fromOwn: true, pack: both });
    expect(sdk.items.map((item) => item.source)).toStrictEqual(["sdk"]);
    expect(outcomes).toHaveLength(4);
  });

  it("skips or defers before opening a run, resolving access or embedding", async () => {
    const bind = vi.fn<typeof unexpected>(unexpected);
    const client = createBrainClient(bind);
    const input = {
      question: "Thanks!",
      budget: request.budget,
      beforeSearch: unexpected,
      scope: unexpected,
      embed: unexpected,
    };
    await expect(
      client.recall({
        ...input,
        fallbackOnDefer: true,
        model: async () =>
          await Promise.resolve({ action: "skip", query: null }),
      })
    ).resolves.toStrictEqual({ action: "skip" });
    await expect(
      client.recall({
        ...input,
        model: async () => await Promise.resolve(null),
      })
    ).resolves.toStrictEqual({ action: "defer", reason: "invalid" });
    expect(bind).not.toHaveBeenCalled();
  });

  it("searches only the bounded literal on a permitted deferral", async () => {
    const shared = handle(({ question }) => found(question));
    const note = vi.spyOn(shared, "noteRecallOutcome");
    const result = await createBrainClient({ shared }).recall({
      ...request,
      question: "  delivery  ",
      fallbackOnDefer: true,
      recordOutcome: false,
      model: async () => await Promise.reject(new Error("offline")),
    });
    if (result.action !== "search") {
      throw new Error("Expected a literal search");
    }
    expect(result.pack.items.map((item) => item.source)).toStrictEqual([
      "delivery",
    ]);
    expect(note).not.toHaveBeenCalled();
    await result.noteOutcome();
    await result.noteOutcome();
    expect(note).toHaveBeenCalledExactlyOnceWith({
      mode: "automatic",
      empty: false,
      truncated: false,
    });
  });

  const followUp = {
    question: request.question,
    history: [{ role: "user", content: "When is the shipment?" }] as const,
    budget: request.budget,
    model: async () =>
      await Promise.resolve({ action: "search", query: "shipment" }),
  };

  it("embeds both queries, giving the resolved subject priority under one budget", async () => {
    const shared = handle(({ question }) => found(question));
    const note = vi.spyOn(shared, "noteRecallOutcome");
    const embed = vi.fn<NonNullable<ConversationalRecallRequest["embed"]>>(
      async (_query: string) =>
        await Promise.resolve({ withoutMeaning: "failed" as const })
    );
    const result = await createBrainClient({ shared }).recall({
      ...followUp,
      reader,
      budget: { tokens: 10 },
      embed,
    });
    if (result.action !== "search") {
      throw new Error("Expected a contextual search");
    }
    expect(embed.mock.calls).toStrictEqual([["delivery"], ["shipment"]]);
    expect(result.pack.items.map((item) => item.source)).toStrictEqual([
      "shipment",
    ]);
    expect(note).toHaveBeenCalledOnce();
  });

  it("requires a successful membership refresh before falling back", async () => {
    const shared = handle(({ question }) => found(question));
    const client = createBrainClient({ shared });
    const scope = vi
      .fn<() => Promise<RecallScope>>()
      .mockResolvedValue({ reader });
    const error = new Error("Embedder unavailable");
    const embed = async (query: string) => {
      if (query === "shipment") {
        throw error;
      }
      return await Promise.resolve({});
    };
    const result = await client.recall({ ...followUp, scope, embed });
    expect(result).toMatchObject({
      action: "search",
      pack: { items: [{ source: "delivery" }] },
    });
    expect(scope).toHaveBeenCalledTimes(2);
    scope
      .mockResolvedValueOnce({ reader })
      .mockRejectedValueOnce(new Error("Membership unknown"));
    await expect(client.recall({ ...followUp, scope, embed })).rejects.toThrow(
      "Membership unknown"
    );
    scope
      .mockResolvedValueOnce({ reader })
      .mockResolvedValueOnce({ reader: { ...reader, groups: [] } });
    await expect(client.recall({ ...followUp, scope, embed })).rejects.toThrow(
      "Embedder unavailable"
    );
  });

  it("keeps a personal store bound to the same person across both passes", async () => {
    const own = handle(({ question }) => found(question));
    const find = vi.spyOn(own, "find");
    const client = createBrainClient({ shared: handle(() => found()), own });
    const scope = vi
      .fn<() => Promise<RecallScope>>()
      .mockResolvedValueOnce({ reader })
      .mockResolvedValueOnce({ reader: { ...reader, person: "other" } });
    await expect(client.recall({ ...followUp, scope })).rejects.toThrow(
      "Cannot change reader"
    );
    expect(find).toHaveBeenCalledOnce();
  });

  it.each([{ asOf: new Date("2025-01-01") }, { only: "passages" as const }])(
    "applies %o to a direct recall",
    async (limits) => {
      const shared = handle(({ question }) => found(question));
      const find = vi.spyOn(shared, "find");
      await createBrainClient({ shared }).recall({ ...request, ...limits });
      expect(find).toHaveBeenCalledWith(
        expect.objectContaining({ question: request.question, ...limits })
      );
    }
  );

  it.each(["shared", "own", "linked"])(
    "drops the literal answer after the %s epoch changes",
    async (change) => {
      const store = (name: string) => {
        const result = handle(({ question, linkedMemories }) => {
          const hit = found(
            question === request.question
              ? `literal-${name}`
              : `resolved-${name}`
          );
          if (name === "shared") {
            hit.otherSubjects = {
              witnesses: new Map([["subject", "witness"]]),
              at: new Date(1),
              companyOnly: new Set(),
            };
          }
          if (
            (name === change && question !== request.question) ||
            (change === "linked" && linkedMemories)
          ) {
            hit.snapshot = {
              epoch: "changed",
              revocable: false,
              revocableKeys: [],
            };
          }
          return hit;
        });
        if (name === change) {
          vi.spyOn(result, "accessEpoch").mockResolvedValue("changed");
        }
        return result;
      };
      const client = createBrainClient({
        shared: store("shared"),
        own: store("own"),
      });
      const first = await searched(client, literal);
      expect(first.fromOwn).toBeTruthy();
      const input = { ...followUp, scope: literal.scope };
      await expect(client.recall({ ...input, embed: failSecond })).rejects.toBe(
        failedResolution
      );
      const resolved = await searched(client, input);
      expect(resolved.pack.items.map((item) => item.source)).toStrictEqual([
        "resolved-own",
        "resolved-shared",
      ]);
    }
  );

  it("combines stable searches, but never falls back across a membership loss", async () => {
    const shared = handle(({ question }) => found(question));
    const client = createBrainClient({ shared });
    const first = await searched(client, literal);
    const stable = { ...followUp, scope: literal.scope };
    const onFallback = vi.fn<() => void>();
    const fallback = await searched(client, {
      ...stable,
      embed: failSecond,
      onFallback,
    });
    expect(onFallback).toHaveBeenCalledOnce();
    const evidence = ({ pack, fromOwn, resting, standing }: typeof first) => ({
      pack,
      fromOwn,
      resting,
      standing,
    });
    expect(evidence(fallback)).toStrictEqual(evidence(first));
    const combined = await searched(client, stable);
    expect(combined.pack.items.map((item) => item.source)).toStrictEqual([
      "shipment",
      "delivery",
    ]);
    const reduced = () => ({
      ...followUp,
      scope: vi
        .fn<() => Promise<RecallScope>>()
        .mockResolvedValueOnce({ reader, company })
        .mockResolvedValueOnce({
          reader: { ...reader, groups: ["company"] },
          company,
        }),
    });
    await expect(
      client.recall({ ...reduced(), embed: failSecond })
    ).rejects.toBe(failedResolution);
    const fresh = await searched(client, reduced());
    expect(fresh.pack.items.map((item) => item.source)).toStrictEqual([
      "shipment",
    ]);
  });

  it("refreshes the literal first and rechecks both stores before merging it", async () => {
    const order: string[] = [];
    const shared = handle(({ question }) => {
      order.push(question);
      return {
        ...found(question),
        snapshot: {
          epoch: "stable",
          revocable: true,
          revocableKeys: ["record"],
        },
      };
    });
    const own = handle(() => ({
      ...found(),
      snapshot: { epoch: "stable", revocable: true, revocableKeys: ["run"] },
    }));
    const checked: string[][][] = [];
    const client = createBrainClient({
      shared,
      own,
      stillAllowed: async (records, personal) => {
        checked.push([records, personal]);
        return await Promise.resolve(false);
      },
    });
    const result = await searched(client, {
      ...followUp,
      scope: literal.scope,
    });
    expect(order).toStrictEqual(["delivery", "delivery", "shipment"]);
    expect(checked).toStrictEqual([[["record"], ["run"]]]);
    expect(result.pack.items.map((item) => item.source)).toStrictEqual([
      "shipment",
    ]);
  });

  /** A long message, whose opening and closing are searched apart. */
  const pasted = {
    ...literal,
    question: `delivery ${"crane ".repeat(400)}regards`,
  };

  it.each([
    ["once", ["1", "2", "2"], ["opening", "closing"]],
    ["again", ["1", "2", "3"], ["opening"]],
  ])(
    "keeps what a long message's opening finds when the store changes %s",
    async (_how, epochs, sources) => {
      const searches: string[] = [];
      const shared = handle(({ question }) => {
        const epoch = epochs[searches.length] ?? "late";
        searches.push(endOf(question));
        return {
          ...found(endOf(question)),
          snapshot: { epoch, revocable: false, revocableKeys: [] },
        };
      });
      const { pack } = await searched(createBrainClient({ shared }), pasted);
      expect(searches).toStrictEqual(["opening", "closing", "opening"]);
      expect(pack.items.map(({ source }) => source)).toStrictEqual(sources);
    }
  );

  it.each([
    ["still", true, ["opening", "closing"]],
    ["no longer", false, ["opening"]],
  ])(
    "rechecks what a long message's closing found when it may %s be read",
    async (_how, allowed, sources) => {
      const shared = handle(({ question }) => ({
        ...found(endOf(question)),
        snapshot: {
          epoch: "stable",
          revocable: true,
          revocableKeys: [endOf(question)],
        },
      }));
      const checked: string[][] = [];
      const client = createBrainClient({
        shared,
        stillAllowed: async (records) => {
          checked.push(records);
          return await Promise.resolve(checked.length > 1 && allowed);
        },
      });
      const { pack } = await searched(client, pasted);
      expect(checked).toStrictEqual([["opening"], ["closing"]]);
      expect(pack.items.map(({ source }) => source)).toStrictEqual(sources);
    }
  );

  it("searches a long message's opening again as who the person is now", async () => {
    const readers: [string, string[]][] = [];
    const shared = handle(({ question, reader: { groups } }) => {
      readers.push([endOf(question), groups]);
      return found(endOf(question));
    });
    const { pack } = await searched(createBrainClient({ shared }), {
      ...pasted,
      scope: vi
        .fn<() => Promise<RecallScope>>()
        .mockResolvedValueOnce({ reader, company })
        .mockResolvedValueOnce({
          reader: { ...reader, groups: ["company"] },
          company,
        }),
    });
    expect(readers).toStrictEqual([
      ["opening", ["company", "team"]],
      ["closing", ["company"]],
      ["opening", ["company"]],
    ]);
    expect(pack.items.map(({ source }) => source)).toStrictEqual([
      "opening",
      "closing",
    ]);
  });

  it("hands over the company pack when a restricted hit misses the budget and counts the settled result once", async () => {
    const shared = handle(() => ({
      ...found("company", "restricted"),
      restrictedRows: new Set([2]),
      companyCoverage: true,
    }));
    const outcomes: RecallOutcome[] = [];
    shared.noteRecallOutcome = async (outcome) => {
      outcomes.push(outcome);
      await Promise.reject(new Error("offline"));
    };
    const errors: unknown[] = [];
    const client = createBrainClient({
      shared,
      onOutcomeError: (error) => {
        errors.push(error);
      },
    });
    const { pack, noteOutcome } = await searched(client, {
      ...literal,
      budget: { tokens: 10 },
      recordOutcome: false,
    });
    await noteOutcome();
    await noteOutcome();
    expect(pack.items.map((item) => item.source)).toStrictEqual(["company"]);
    expect(outcomes).toStrictEqual([
      { mode: "automatic", empty: false, truncated: false },
    ]);
    expect(errors).toStrictEqual([new Error("offline")]);
  });
});
