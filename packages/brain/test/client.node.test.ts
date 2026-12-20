import { createBrainClient } from "@grasp-os/brain";
import type {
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
    "keeps the original limits %o when resolving a question",
    async (limits) => {
      const shared = handle(({ question }) => found(question));
      const find = vi.spyOn(shared, "find");
      const turn = createBrainClient({ shared }).startTurnRecall({
        ...request,
        ...limits,
      });
      await turn.first;
      const next = await turn.prepareNext({ reader });
      await next.read({ question: "shipment" });
      expect(find).toHaveBeenCalledWith(
        expect.objectContaining({ question: "shipment", ...limits })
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
      const turn = client.startTurnRecall(request, company);
      const first = await turn.first;
      expect(first.fromOwn).toBeTruthy();
      const next = await turn.prepareNext({ reader, company });
      await expect(next.fallback()).resolves.toBeNull();
      const resolved = await next.read({ question: "shipment" });
      expect(resolved.pack.items.map((item) => item.source)).toStrictEqual([
        "resolved-own",
        "resolved-shared",
      ]);
    }
  );

  it("combines stable searches, but never falls back across a membership loss", async () => {
    const shared = handle(({ question }) => found(question));
    const turn = createBrainClient({ shared }).startTurnRecall(
      request,
      company
    );
    const first = await turn.first;
    const stable = await turn.prepareNext({ reader, company });
    await expect(stable.fallback()).resolves.toStrictEqual(first);
    const combined = await stable.read({ question: "shipment" });
    expect(combined.pack.items.map((item) => item.source)).toStrictEqual([
      "shipment",
      "delivery",
    ]);
    const reduced = await turn.prepareNext({
      reader: { ...reader, groups: ["company"] },
      company,
    });
    await expect(reduced.fallback()).resolves.toBeNull();
    const fresh = await reduced.read({ question: "shipment" });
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
    const turn = createBrainClient({
      shared,
      own,
      stillAllowed: async (records, personal) => {
        checked.push([records, personal]);
        return await Promise.resolve(false);
      },
    }).startTurnRecall(request, company);
    await turn.first;
    const next = await turn.prepareNext({ reader, company });
    const result = await next.read({ question: "shipment" });
    expect(order).toStrictEqual(["delivery", "delivery", "shipment"]);
    expect(checked).toStrictEqual([[["record"], ["run"]]]);
    expect(result.pack.items.map((item) => item.source)).toStrictEqual([
      "shipment",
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
    const turn = client.startTurnRecall(
      { ...request, budget: { tokens: 10 } },
      company
    );
    const { pack } = await turn.first;
    await turn.noteOutcome(pack);
    await turn.noteOutcome(pack);
    expect(pack.items.map((item) => item.source)).toStrictEqual(["company"]);
    expect(outcomes).toStrictEqual([
      { mode: "automatic", empty: false, truncated: false },
    ]);
    expect(errors).toStrictEqual([new Error("offline")]);
  });
});
