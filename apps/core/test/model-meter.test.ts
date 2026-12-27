import { adminCommandEnvelopeSchema } from "@grasp-os/shared/admin-command";
import type { AdminCommand } from "@grasp-os/shared/admin-command";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { graspAiRequests, modelUsage } from "../src/db/core/schema.ts";
import { parseModelRef } from "../src/models/catalog.ts";
import {
  answerCapOf,
  endUnanswered,
  heldFor,
  quoteModel,
  reserveRequest,
  unseenNanosOf,
  usageCounter,
} from "../src/models/meter.ts";
import type { Reservation } from "../src/models/meter.ts";
import { graspAiMeter, graspAiSpent, spendMonth } from "../src/models/spend.ts";
import { recordResponse } from "../src/models/usage.ts";
import { applyCommand } from "../src/staff/command.ts";
import {
  adminCommands,
  adminSnapshot,
  command,
  deliver,
  envelopeOf,
} from "./admin-command.ts";
import { afterHold } from "./grasp-ai-holds.ts";
import { auditedDuring, outcome } from "./sign-in.ts";

const model = "anthropic/claude-sonnet-4-5";
const prices = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
const reserve = async (period: string, dollars: number, DB = env.DB) =>
  await reserveRequest({ ...env, DB, SPEND_MONTH: period }, model, {
    prices,
    reservedNanos: dollars * 1_000_000_000,
  });

/** The database, which commits a request's insert and then loses its answer. */
const losingAnswers = () =>
  afterHold(env.DB, async () => {
    await Promise.reject(new Error("D1_ERROR: Network connection lost."));
  });

const refOf = (name: string) => {
  const ref = parseModelRef(name);
  if (!ref) {
    throw new Error("Missing model");
  }
  return ref;
};

/** The cases whose events, in order, gave every count of `name`'s answer. */
const countedOf = (name: string, cases: Record<string, unknown[]>) =>
  Object.entries(cases).flatMap(([title, events]) => {
    const follow = usageCounter(refOf(name));
    return events.map(follow).at(-1) === undefined ? [] : [title];
  });

const messageStart = (usage: unknown) => ({
  type: "message_start",
  message: { usage },
});
const messageEnd = (usage: unknown) => ({ type: "message_delta", usage });
const messageStop = { type: "message_stop" };

const responded = (usage: unknown, type = "response.completed") => [
  { type: "response.created", response: {} },
  { type, response: { usage } },
];

const record = async (
  reservation: Reservation,
  estimated: boolean,
  cost = estimated ? 125 : 0.004557
) => {
  const { id } = reservation;
  const trigger = { type: "person", userId: "meter-user" } as const;
  await recordResponse(env, {
    at: Date.now(),
    spend: { trigger },
    entry: { actor: trigger, action: "model.call", requestId: id },
    usage: {
      id,
      model,
      purpose: "chat.turn",
      credential: "platform",
      feature: "organization",
      inputTokens: 1100,
      outputTokens: 100,
      cacheReadTokens: 90,
      cacheWriteTokens: 10,
      cost,
      estimated,
      settlement: {
        reservation,
        unseenNanos: cost * 1_000_000_000,
        cacheWriteHourTokens: 10,
        providerRequestId: "req_123",
      },
    },
  });
};

describe("Grasp AI admission and settlement", () => {
  it("admits only what fits under concurrent load and releases a definite refusal", async () => {
    const month = "2071-01";
    const results = await Promise.all([reserve(month, 60), reserve(month, 60)]);
    const winners = results.filter((result) => result !== undefined);
    expect(winners).toHaveLength(1);
    const [first] = winners;
    if (!first) {
      throw new Error("Missing reservation");
    }
    await endUnanswered(env, first, 0);
    await endUnanswered(env, first, first.reservedNanos);
    await expect(reserve(month, 100)).resolves.toBeDefined();
    await expect(graspAiMeter(env, month)).resolves.toMatchObject({
      heldUsd: 100,
      review: 0,
    });
  });

  it("releases only its own unsent hold when the database loses the answer to its insert", async () => {
    const month = "2071-04";
    const other = await reserve(month, 60);
    await expect(reserve(month, 40, losingAnswers())).rejects.toThrow(
      /Failed query|Network connection lost/u
    );
    const rows = await drizzle(env.DB)
      .select()
      .from(graspAiRequests)
      .where(eq(graspAiRequests.period, month));
    expect(
      rows
        .map(({ id, state, heldNanos }) => ({
          other: id === other?.id,
          state,
          heldNanos,
        }))
        .toSorted((a, b) => a.heldNanos - b.heldNanos)
    ).toStrictEqual([
      { other: false, state: "refused", heldNanos: 0 },
      { other: true, state: "pending", heldNanos: 60_000_000_000 },
    ]);
    // The same request asked again finds the room it had.
    await expect(reserve(month, 40)).resolves.toBeDefined();
  });

  it("keeps the first request's hold when another insert meets its ID", async () => {
    const month = "2071-05";
    const id = crypto.randomUUID();
    const ids = vi.spyOn(crypto, "randomUUID").mockReturnValue(id);
    try {
      await reserve(month, 30);
      await expect(reserve(month, 30)).rejects.toThrow(/grasp_ai_requests/u);
    } finally {
      ids.mockRestore();
    }
    const rows = await drizzle(env.DB)
      .select()
      .from(graspAiRequests)
      .where(eq(graspAiRequests.period, month));
    expect(rows).toMatchObject([
      { id, state: "pending", heldNanos: 30_000_000_000 },
    ]);
  });

  it("settles once in the reserved month and counts cached tokens inside input", async () => {
    const month = "2071-02";
    const hold = await reserve(month, 75);
    if (!hold) {
      throw new Error("Missing reservation");
    }
    await Promise.all([record(hold, false), record(hold, false)]);
    await endUnanswered(env, hold, 0);
    await expect(graspAiSpent(env, month)).resolves.toBe(0.004557);
    await expect(graspAiMeter(env, month)).resolves.toStrictEqual({
      heldUsd: 0,
      review: 0,
      reported: 1,
      hits: 1,
      inputTokens: 1100,
      cacheReadTokens: 90,
      cacheWriteTokens: 10,
    });
    const [request] = await drizzle(env.DB)
      .select()
      .from(graspAiRequests)
      .where(eq(graspAiRequests.id, hold.id));
    expect(request).toMatchObject({
      state: "reported",
      cacheWriteHourTokens: 10,
      providerRequestId: "req_123",
    });
    expect(JSON.parse(request?.prices ?? "null")).toMatchObject({
      version: 1,
      usdPerMillion: prices,
    });
    await expect(reserve(month, 100)).resolves.toBeUndefined();
  });

  it("holds twice what a broken-off request is estimated at, up to its reservation, and separates estimates from reported spend", async () => {
    const month = "2071-03";
    const [lost, partial, orphan] = await Promise.all([
      reserve(month, 30),
      reserve(month, 30),
      reserve(month, 30),
    ]);
    if (!lost || !partial || !orphan) {
      throw new Error("Missing reservation");
    }
    await endUnanswered(env, lost, heldFor(lost, 2_000_000_000), "req_lost");
    await record(partial, true, 5);
    const db = drizzle(env.DB);
    await db
      .update(graspAiRequests)
      .set({ createdAt: new Date(0) })
      .where(eq(graspAiRequests.id, orphan.id));
    await expect(graspAiMeter(env, month)).resolves.toMatchObject({
      // The orphan's outcome is unknown, so all of its 30 stay.
      heldUsd: 4 + 10 + 30,
      review: 3,
      reported: 0,
    });
    await expect(graspAiSpent(env, month)).resolves.toBe(0);
    await expect(
      db.select().from(modelUsage).where(eq(modelUsage.id, partial.id))
    ).resolves.toMatchObject([{ estimated: true }]);
    // What a person looks the unknown outcome up by at the provider.
    await expect(
      db.select().from(graspAiRequests).where(eq(graspAiRequests.id, lost.id))
    ).resolves.toMatchObject([
      { state: "review", providerRequestId: "req_lost" },
    ]);
    const past = await reserve(month, 57);
    const fits = await reserve(month, 56);
    expect([past, fits]).toStrictEqual([
      undefined,
      expect.objectContaining({ period: month }),
    ]);
  });

  it("takes an answer nobody saw all of to be as long as its time and its cap allowed", () => {
    const usage = {
      input: 1000,
      output: 200,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 1200,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    const taken = (ms: number, answerCap?: number) =>
      Math.round(unseenNanosOf(refOf(model), usage, { ms, answerCap }));
    const input = 1000 * 3000;
    expect({
      atOnce: taken(0),
      // Two minutes of thinking it showed nothing of.
      thinking: taken(120_000),
      capped: taken(120_000, 500),
      unknownPrompt: unseenNanosOf(
        refOf(model),
        { ...usage, input: 0 },
        { ms: 120_000 }
      ),
    }).toStrictEqual({
      atOnce: input + 200 * 15_000,
      thinking: input + 12_000 * 15_000,
      capped: input + 500 * 15_000,
      unknownPrompt: 0,
    });
  });

  it("holds all of a reservation without an estimate, and never more than it", () => {
    const reservation = { reservedNanos: 100 };
    expect(
      [0, 0.2, 50, 51].map((estimate) => heldFor(reservation, estimate))
    ).toStrictEqual([100, 1, 100, 100]);
  });

  it("holds the whole window at the long-context price, and of the answer only what the request's cap allows", () => {
    const ref = refOf(model);
    const held = (payload: unknown) =>
      quoteModel(ref, answerCapOf(payload)).reservedNanos;
    // The extended window as a new one-hour cache, and the longest answer.
    const input = 1_048_576 * 12 * 1000;
    const whole = input + 64_000 * 22.5 * 1000;
    expect({
      chat: quoteModel(ref).reservedNanos,
      anthropic: held({ max_tokens: 1000 }),
      openai: held({ max_output_tokens: 1000 }),
      unusable: [{}, null, { max_tokens: 0 }, { max_tokens: "9" }].map(held),
    }).toStrictEqual({
      chat: whole,
      anthropic: input + 1000 * 22.5 * 1000,
      openai: input + 1000 * 22.5 * 1000,
      unusable: [whole, whole, whole, whole],
    });
  });

  it("takes Anthropic's counts as whole only when its own events gave each one, the input from the start where the end names the output alone", () => {
    const input = { input_tokens: 10 };
    const output = { output_tokens: 5 };
    const end = messageEnd(output);
    const cases = {
      startAndEnd: [messageStart(input), end],
      nullAtTheEnd: [
        messageStart(input),
        messageEnd({ ...output, input_tokens: null }),
      ],
      cacheOnly: [
        messageStart({
          input_tokens: 0,
          cache_read_input_tokens: 7,
          cache_creation_input_tokens: 4,
          cache_creation: { ephemeral_1h_input_tokens: 4 },
        }),
        end,
      ],
      noEnd: [messageStart({ ...input, ...output })],
      noOutput: [messageStart({ ...input, ...output }), messageEnd({})],
      noInput: [messageStart(output), end],
      noStart: [end],
      brokenAtTheEnd: [
        messageStart(input),
        messageEnd({ ...output, input_tokens: -1 }),
      ],
      brokenCache: [
        messageStart({ ...input, cache_read_input_tokens: "7" }),
        end,
      ],
      hourPastWrites: [
        messageStart({
          ...input,
          cache_creation_input_tokens: 1,
          cache_creation: { ephemeral_1h_input_tokens: 2 },
        }),
        end,
      ],
    };
    expect(
      countedOf(model, {
        ...Object.fromEntries(
          Object.entries(cases).map(([title, events]) => [
            title,
            [...events, messageStop],
          ])
        ),
        // Cut off after a count of the answer so far.
        noStop: cases.startAndEnd,
      })
    ).toStrictEqual(["startAndEnd", "nullAtTheEnd", "cacheOnly"]);
  });

  it("takes OpenAI's counts as whole only with its cached tokens inside its input, and its writes where they have a price", () => {
    const whole = {
      input_tokens: 100,
      output_tokens: 5,
      input_tokens_details: { cached_tokens: 60, cache_write_tokens: 40 },
    };
    const cached = (details: unknown) =>
      responded({ ...whole, input_tokens_details: details });
    const noWrite = cached({ cached_tokens: 60 });
    expect(
      countedOf("openai/gpt-6-luna", {
        whole: responded(whole),
        cutOff: responded(whole, "response.incomplete"),
        failed: responded(whole, "response.failed"),
        noUsage: responded(null),
        noDetails: cached(null),
        noRead: cached({ cache_write_tokens: 0 }),
        noWrite,
        pastInput: cached({ cached_tokens: 61, cache_write_tokens: 40 }),
        noInput: responded({ ...whole, input_tokens: undefined }),
        noOutput: responded({ ...whole, output_tokens: undefined }),
        fraction: responded({ ...whole, output_tokens: 0.5 }),
      })
    ).toStrictEqual(["whole", "cutOff"]);
    // GPT-5.5 charges a write as any input.
    expect(countedOf("openai/gpt-5.5", { noWrite })).toStrictEqual(["noWrite"]);
  });
});

const stored = async (id: string) =>
  await drizzle(env.DB)
    .select()
    .from(graspAiRequests)
    .where(eq(graspAiRequests.id, id));
const releaseOf = (id: string) =>
  envelopeOf({
    type: "grasp_ai.release",
    payload: { id, confirmedUnbilled: true },
  });

const hourAgo = 61 * 60 * 1000;
const held = async (
  fields: Partial<typeof graspAiRequests.$inferInsert> = {}
) => {
  const request = {
    id: crypto.randomUUID(),
    period: spendMonth(env),
    model,
    prices: "{}",
    reservedNanos: 5_000_000_000,
    heldNanos: 5_000_000_000,
    state: "review" as const,
    providerRequestId: "req_held",
    cacheWriteHourTokens: null,
    createdAt: new Date(Date.now() - hourAgo),
    endedAt: new Date(Date.now() - hourAgo),
    ...fields,
  };
  await drizzle(env.DB).insert(graspAiRequests).values(request);
  return request;
};

/** The usage row of the request `id`, as an answer that broke off left it. */
const usageOf = async (
  { id, period }: { id: string; period: string },
  fields: Partial<typeof modelUsage.$inferInsert> = {}
) => {
  await drizzle(env.DB)
    .insert(modelUsage)
    .values({
      id,
      period,
      personId: "meter-user",
      triggerType: "person",
      model,
      credential: "platform",
      feature: "organization",
      inputTokens: 1000,
      outputTokens: 7,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cost: 0.003105,
      costNanos: 3_105_000,
      estimated: true,
      createdAt: new Date(),
      ...fields,
    });
};

/** `env` whose database commits a staff command's batch and loses its answer. */
const losingBatch = (): Env => ({
  ...env,
  DB: new Proxy(env.DB, {
    get: (target, name): unknown => {
      const member: unknown = Reflect.get(target, name);
      if (typeof member !== "function") {
        return member;
      }
      return (...given: unknown[]): unknown => {
        const made: unknown = Reflect.apply(member, target, given);
        const [statements] = given;
        // Its event, its command's mark, and what it changes.
        return name === "batch" &&
          Array.isArray(statements) &&
          statements.length >= 3
          ? (async () => {
              await made;
              throw new Error("D1_ERROR: Network connection lost.");
            })()
          : made;
      };
    },
  }),
});

// Staff give back what a request holds only once they saw it unbilled. A
// release must never free one still out, one that was answered or one of a
// month already closed, nor say it did when it changed nothing.
describe("Grasp's staff releasing a hold", () => {
  it.each(["pending", "review"] as const)(
    "releases one left %s, keeps the rest of its record, and records it once however often it is delivered",
    async (state) => {
      const request = await held({ state });
      const envelope = releaseOf(request.id);
      const answers: unknown[] = [];
      const events = await auditedDuring(async () => {
        for (const _delivery of [1, 2]) {
          // oxlint-disable-next-line no-await-in-loop -- the second after the first
          const response = await deliver(envelope);
          // oxlint-disable-next-line no-await-in-loop -- as above
          answers.push(await response.json());
        }
        // Another command finds nothing to release, and says so.
        answers.push(
          await outcome(adminCommands().releaseGraspHold(request.id))
        );
      });
      expect(answers).toStrictEqual([
        { id: envelope.id, applied: "now" },
        { id: envelope.id, applied: "before" },
        "grasp_ai.hold_not_releasable",
      ]);
      const rows = await stored(request.id);
      expect(rows).toMatchObject([
        { ...request, state: "refused", heldNanos: 0 },
      ]);
      expect(
        events.filter(({ action }) => action === "grasp_ai.hold_released")
      ).toMatchObject([
        {
          target: { type: "grasp_ai_request", id: request.id },
          detail: {
            confirmedUnbilled: true,
            from: state,
            model,
            heldNanos: request.heldNanos,
            providerRequestId: "req_held",
          },
        },
      ]);
    }
  );

  const kept: {
    name: string;
    fields?: Partial<typeof graspAiRequests.$inferInsert>;
    /** Whether the usage it has is an estimate; none has none. */
    estimated?: boolean;
  }[] = [
    { name: "sent within the hour", fields: { createdAt: new Date() } },
    { name: "of another month", fields: { period: "2020-01" } },
    { name: "already settled", fields: { state: "reported", heldNanos: 0 } },
    {
      name: "the provider refused",
      fields: { state: "refused", heldNanos: 0 },
    },
    { name: "with usage counted", estimated: false },
    { name: "with usage estimated", estimated: true },
  ];

  it.each(kept)(
    "refuses one $name, and changes and records nothing",
    async ({ fields, estimated }) => {
      const request = await held(fields);
      if (estimated !== undefined) {
        await usageOf(request, { estimated });
      }
      const before = await stored(request.id);
      let refused: unknown;
      const events = await auditedDuring(async () => {
        refused = await outcome(adminCommands().releaseGraspHold(request.id));
      });
      expect({
        refused,
        after: await stored(request.id),
        released: events.filter(
          ({ action }) => action === "grasp_ai.hold_released"
        ),
      }).toStrictEqual({
        refused: "grasp_ai.hold_not_releasable",
        after: before,
        released: [],
      });
    }
  );

  it("refuses an ID nothing has", async () => {
    await expect(
      outcome(adminCommands().releaseGraspHold(crypto.randomUUID()))
    ).resolves.toBe("grasp_ai.hold_not_releasable");
  });
});

const spentNanos = async () =>
  Math.round((await graspAiSpent(env, spendMonth(env))) * 1_000_000_000);
const usageRows = async (id: string) =>
  await drizzle(env.DB).select().from(modelUsage).where(eq(modelUsage.id, id));

// Settling takes money off a hold, so it must be this very request, at its
// own counts and prices, once: not another's record pasted beside its ID,
// not counts past what it could cost, not one still out or already counted.
describe("Grasp's staff settling a hold", () => {
  const providerUsage = {
    inputTokens: 1100,
    outputTokens: 100,
    cacheReadTokens: 90,
    cacheWriteTokens: 10,
    cacheWriteHourTokens: 10,
  };
  // 1,000 at $3, 100 at $15, 90 at $0.30 and 10 at twice $3, a million.
  const costNanos = 4_587_000;
  const snapshot = JSON.stringify({
    version: 1,
    usdPerMillion: prices,
    cacheWriteHourMultiplier: 2,
  });
  const brokenOff = async (
    fields: Parameters<typeof held>[0] = {},
    used: Parameters<typeof usageOf>[1] | null = {}
  ) => {
    const request = await held({
      prices: snapshot,
      providerRequestId: `req_${crypto.randomUUID()}`,
      ...fields,
    });
    if (used !== null) {
      await usageOf(request, used);
    }
    return {
      request,
      payload: {
        id: request.id,
        providerRequestId: request.providerRequestId ?? "",
        providerUsage,
        confirmedUsage: true as const,
      },
    };
  };

  it("counts it once at the provider's counts and its own prices, however often it is delivered, and on record without anyone's name", async () => {
    // It cost more than its estimate held, and less than was reserved for it.
    const { request, payload } = await brokenOff({ heldNanos: 1_000_000 });
    const envelope = envelopeOf({ type: "grasp_ai.settle", payload });
    const before = await spentNanos();
    const answers: unknown[] = [];
    const events = await auditedDuring(async () => {
      for (const _delivery of [1, 2]) {
        // oxlint-disable-next-line no-await-in-loop -- the second after the first
        const response = await deliver(envelope);
        // oxlint-disable-next-line no-await-in-loop -- as above
        answers.push(await response.json());
      }
      answers.push(await outcome(adminCommands().settleGraspHold(payload)));
    });
    const { cacheWriteHourTokens, ...counts } = providerUsage;
    expect({
      answers,
      spent: (await spentNanos()) - before,
      request: await stored(request.id),
      usage: await usageRows(request.id),
    }).toMatchObject({
      answers: [
        { id: envelope.id, applied: "now" },
        { id: envelope.id, applied: "before" },
        "grasp_ai.hold_not_settleable",
      ],
      spent: costNanos,
      request: [
        { ...request, state: "reported", heldNanos: 0, cacheWriteHourTokens },
      ],
      usage: [
        {
          ...counts,
          personId: "meter-user",
          estimated: false,
          costNanos,
          cost: 0.004587,
        },
      ],
    });
    expect(
      events
        .filter(({ action }) => action === "grasp_ai.usage_settled")
        .map(({ target, detail }) => ({ target, detail }))
    ).toStrictEqual([
      {
        target: { type: "grasp_ai_request", id: request.id },
        detail: {
          confirmedUsage: true,
          costNanos,
          ...providerUsage,
          from: "review",
          model,
          heldNanos: request.heldNanos,
          providerRequestId: request.providerRequestId,
        },
      },
    ]);
    // What the retention sweep takes back is what settling counted.
    await drizzle(env.DB)
      .delete(modelUsage)
      .where(eq(modelUsage.id, request.id));
    await expect(spentNanos()).resolves.toBe(before);
  });

  const unsettleable: {
    name: string;
    fields?: Parameters<typeof held>[0];
    used?: Parameters<typeof usageOf>[1] | null;
    given?: object;
    shared?: boolean;
  }[] = [
    { name: "sent within the hour", fields: { createdAt: new Date() } },
    { name: "of another month", fields: { period: "2020-01" } },
    { name: "still out", fields: { state: "pending" } },
    { name: "without the provider's ID", fields: { providerRequestId: null } },
    { name: "without usage", used: null },
    { name: "already counted", used: { estimated: false } },
    { name: "whose usage is another model's", used: { model: "p/a" } },
    { name: "whose usage is not on Grasp AI", used: { feature: "voice" } },
    { name: "whose prices it can't read", fields: { prices: "{}" } },
    { name: "given another record", given: { providerRequestId: "req_no" } },
    { name: "whose provider ID another request has", shared: true },
    {
      name: "at counts past what was reserved for it",
      given: { providerUsage: { ...providerUsage, outputTokens: 400_000 } },
    },
  ];

  it.each(unsettleable)(
    "refuses one $name, and changes and records nothing",
    async ({ fields, used, given, shared }) => {
      const { request, payload } = await brokenOff(fields, used);
      if (shared === true) {
        await held({
          period: "2020-01",
          providerRequestId: request.providerRequestId,
        });
      }
      const state = async () => ({
        request: await stored(request.id),
        usage: await usageRows(request.id),
        spent: await spentNanos(),
      });
      const before = await state();
      let refused: unknown;
      const events = await auditedDuring(async () => {
        refused = await outcome(
          adminCommands().settleGraspHold({
            ...payload,
            // A record without an ID can't be named: any other stands in.
            providerRequestId: payload.providerRequestId || "req_none",
            ...given,
          })
        );
      });
      expect({
        refused,
        after: await state(),
        settled: events.filter(
          ({ action }) => action === "grasp_ai.usage_settled"
        ),
      }).toStrictEqual({
        refused: "grasp_ai.hold_not_settleable",
        after: before,
        settled: [],
      });
    }
  );

  it("takes no counts that can't be a provider's", async () => {
    const { request, payload } = await brokenOff();
    const wrong = [
      { cacheReadTokens: 1091 },
      { cacheWriteHourTokens: 11 },
      { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { outputTokens: 0.5 },
      { outputTokens: -1 },
    ];
    const refused = await Promise.all(
      wrong.map(
        async (counts) =>
          await outcome(
            adminCommands().settleGraspHold({
              ...payload,
              providerUsage: { ...providerUsage, ...counts },
            })
          )
      )
    );
    expect(refused).toStrictEqual(wrong.map(() => "request.forbidden"));
    await expect(stored(request.id)).resolves.toMatchObject([
      { state: "review", heldNanos: request.heldNanos },
    ]);
  });

  it("finds a release or a settlement applied when it is delivered again after its answer was lost", async () => {
    const released = await held();
    const { request, payload } = await brokenOff();
    const before = await spentNanos();
    const envelopes = [
      releaseOf(released.id),
      envelopeOf({ type: "grasp_ai.settle", payload }),
    ].map((envelope) => adminCommandEnvelopeSchema.parse(envelope));
    const again: unknown[] = [];
    for (const envelope of envelopes) {
      // oxlint-disable-next-line no-await-in-loop -- each lost, then delivered again
      await expect(applyCommand(losingBatch(), envelope)).rejects.toThrow(
        /Network connection lost/u
      );
      // oxlint-disable-next-line no-await-in-loop -- as above
      again.push(await applyCommand(env, envelope));
    }
    expect({
      again,
      states: [
        ...(await stored(released.id)),
        ...(await stored(request.id)),
      ].map(({ state, heldNanos }) => ({ state, heldNanos })),
      spent: (await spentNanos()) - before,
    }).toStrictEqual({
      again: envelopes.map(({ id }) => ({ id, applied: "before" })),
      states: [
        { state: "refused", heldNanos: 0 },
        { state: "reported", heldNanos: 0 },
      ],
      spent: costNanos,
    });
  });
});

// A command whose change landed but whose answer was lost comes again. If
// it applied again, it would undo what staff did since: give back access
// they took away.
describe("Grasp's staff changing a setting whose answer is lost", () => {
  afterEach(async () => {
    await env.DB.prepare(
      "DELETE FROM org_settings WHERE kind IN ('ai_access_personal', 'grasp_ai_model', 'grasp_ai_limit')"
    ).run();
  });

  const settings: {
    name: string;
    first: AdminCommand;
    since: AdminCommand;
    shown: object;
  }[] = [
    {
      name: "access",
      first: {
        type: "grasp_ai.access",
        payload: { scope: "personal", allowed: true },
      },
      since: {
        type: "grasp_ai.access",
        payload: { scope: "personal", allowed: false },
      },
      shown: { access: { personal: false } },
    },
    {
      name: "the limit",
      first: { type: "grasp_ai.limit", payload: { limitUsd: 900 } },
      since: { type: "grasp_ai.limit", payload: { limitUsd: 20 } },
      shown: { limitUsd: 20 },
    },
    {
      name: "the model",
      first: {
        type: "grasp_ai.model",
        payload: { model: "anthropic/claude-opus-5-5" },
      },
      since: {
        type: "grasp_ai.model",
        payload: { model: "anthropic/claude-sonnet-5-5" },
      },
      shown: { chosen: "anthropic/claude-sonnet-5-5" },
    },
  ];
  const cases = settings.flatMap((each) => [
    { ...each, when: "new", already: false },
    { ...each, when: "kept already", already: true },
  ]);

  it.each(cases)(
    "leaves $name as staff set it since when a value $when is delivered again",
    async ({ first, since, shown, already }) => {
      if (already) {
        await command(first);
      }
      const envelope = adminCommandEnvelopeSchema.parse(envelopeOf(first));
      await expect(applyCommand(losingBatch(), envelope)).rejects.toThrow(
        /Network connection lost/u
      );
      await command(since);
      const { graspAi: before } = await adminSnapshot();
      const again = await applyCommand(env, envelope);
      const { graspAi: after } = await adminSnapshot();
      expect(again).toStrictEqual({ id: envelope.id, applied: "before" });
      expect(after).toStrictEqual(before);
      expect(after).toMatchObject(shown);
    }
  );
});
