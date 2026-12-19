// The bulk embedders (src/pool.ts), through their Durable Objects, on the
// int8 test model: a batch comes back as one embedder alone would embed
// it; a text the model fails on is that text's answer alone; what a call
// deferred goes in the next call; and a call that breaks whole, or runs
// out of time, gives nothing and blames no text, keeping what was embedded
// before then; every call is told when the batch gives up; and where the
// objects share the caller's thread, every batch goes to one object.
import { env } from "cloudflare:workers";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { maxTextsPerCall } from "../src/embedder.ts";
import { modelIdentity } from "../src/model-files.ts";
import { bulkEmbedders, embedWithPool } from "../src/pool.ts";
import {
  budgetTexts,
  calls,
  poisonWord,
  putTestModel,
  slowMs,
} from "./test-models.ts";
import type { Breakage } from "./test-models.ts";
import { floatModel, int8Model, trapWord } from "./worker.ts";

/** A batch of the most texts one call takes. */
const texts = Array.from(
  { length: maxTextsPerCall },
  (_, index) =>
    `Factuur ${index} van de leverancier, te betalen binnen dertig dagen.`
);

/** Breaks every bulk embedder as `breakage`, or mends them (null). */
const breakBulk = async (breakage: Breakage | null): Promise<void> => {
  await Promise.all(
    Array.from({ length: bulkEmbedders }, async (_, index) => {
      await env.BREAKABLE.getByName(`bulk-${index}`).breakAs(breakage);
    })
  );
};

/** What one embedder alone gives `batch`, one text after the other. */
const alone = async (batch: readonly string[] = texts): Promise<number[][]> => {
  const embedder = env.INT8.getByName("alone");
  const vectors: number[][] = [];
  for (const text of batch) {
    // oxlint-disable-next-line no-await-in-loop -- one object embeds one text at a time
    const { vector } = await embedder.embed(text);
    vectors.push([...vector]);
  }
  return vectors;
};

const send = async (text: string) =>
  await embedWithPool(env.BREAKABLE, [text], {
    timeoutMs: 60_000,
    sharedThread: false,
  });

describe("the bulk embedders", () => {
  beforeAll(async () => {
    await putTestModel(env.MODEL_FILES, int8Model);
  });

  beforeEach(async () => {
    await breakBulk(null);
  });

  it("spills when another caller has occupied the primary outside this pool", async () => {
    const primary = env.BREAKABLE.getByName("bulk-0");
    await primary.breakAs("held");
    calls.length = 0;
    const external = primary.embedBulk(
      ["external"],
      Date.now() + 60_000,
      false
    );
    try {
      await vi.waitFor(() => {
        expect(calls[0]?.object).toBe(primary.id.toString());
      });
      await expect(send("second")).resolves.toMatchObject({ kind: "vectors" });
      expect(calls[1]?.object).toBe(
        env.BREAKABLE.idFromName("bulk-1").toString()
      );
    } finally {
      await primary.breakAs(null);
      await external;
    }
    await send("alone");
    expect(calls[2]?.object).toBe(primary.id.toString());
  });

  it("uses the first idle object across independent callers, queuing on the last", async () => {
    calls.length = 0;
    await send("before");
    const slots = Array.from({ length: bulkEmbedders }, (_, index) =>
      env.BREAKABLE.getByName(`bulk-${index}`)
    );
    await breakBulk("held");
    const pending = [];
    try {
      for (const [index, slot] of slots.entries()) {
        pending.push(send(String(index)));
        // oxlint-disable-next-line no-await-in-loop -- hold each accepted call before starting the next
        await vi.waitFor(() => {
          expect(calls.at(index + 1)?.object).toBe(slot.id.toString());
        });
      }
      pending.push(send("queued"));
      await vi.waitFor(() => {
        expect(calls.at(bulkEmbedders + 1)?.object).toBe(
          slots.at(-1)?.id.toString()
        );
      });
    } finally {
      await breakBulk(null);
      const replies = await Promise.all(pending);
      expect(replies.every(({ kind }) => kind === "vectors")).toBeTruthy();
    }
    await send("after");
    expect(calls.map(({ object }) => object)).toStrictEqual([
      slots[0]?.id.toString(),
      ...slots.map((slot) => slot.id.toString()),
      slots.at(-1)?.id.toString(),
      slots[0]?.id.toString(),
    ]);
  });

  it("moves only unfinished texts to another hosted object after a broken call", async () => {
    await env.BREAKABLE.getByName("bulk-0").breakAs("poison");
    const batch = [...texts, poisonWord];
    calls.length = 0;
    const pooled = await embedWithPool(env.BREAKABLE, batch, {
      timeoutMs: 60_000,
      sharedThread: false,
    });
    expect(pooled).toStrictEqual({
      kind: "vectors",
      model: await modelIdentity(int8Model),
      results: await alone(batch),
    });
    expect(
      calls.map(({ object, texts: sent }) => [object, sent])
    ).toStrictEqual([
      [env.BREAKABLE.idFromName("bulk-0").toString(), texts],
      [env.BREAKABLE.idFromName("bulk-0").toString(), [poisonWord]],
      [env.BREAKABLE.idFromName("bulk-1").toString(), [poisonWord]],
    ]);
    expect(new Set(calls.map(({ giveUpAt }) => giveUpAt)).size).toBe(1);
  });

  it("embeds a batch as one embedder alone would, in order, with the build that made it", async () => {
    const pooled = await embedWithPool(env.BREAKABLE, texts, {
      timeoutMs: 60_000,
      sharedThread: false,
    });

    expect(pooled).toStrictEqual({
      kind: "vectors",
      model: await modelIdentity(int8Model),
      results: await alone(),
    });
  });

  it("answers a text the model fails on as unembeddable, and embeds its neighbours in the same call", async () => {
    const trapped = 6;
    const batch = texts.map((text, index) =>
      index === trapped ? `${text} ${trapWord}` : text
    );

    const pooled = await embedWithPool(env.TRAPPING, batch, {
      timeoutMs: 60_000,
      sharedThread: false,
    });

    const expected: (number[] | "unembeddable")[] = await alone();
    expected[trapped] = "unembeddable";
    expect(pooled).toStrictEqual({
      kind: "vectors",
      model: await modelIdentity(int8Model),
      results: expected,
    });
  });

  it("embeds a text one object's module failed on when another object embeds it, and fails it only when both do", async () => {
    await breakBulk("trap-once");
    const trapped = `${texts[3] ?? ""} ${poisonWord}`;
    const once = texts.map((text, index) => (index === 3 ? trapped : text));
    calls.length = 0;

    const pooled = await embedWithPool(env.BREAKABLE, once, {
      timeoutMs: 60_000,
      sharedThread: false,
    });

    // The calls that held the text: the one that failed on it, then the
    // one that embedded it, each on an object of its own.
    const objects = calls
      .filter((call) => call.texts.includes(trapped))
      .map(({ object }) => object);
    expect(calls.every((call) => call.giveWay)).toBeTruthy();
    // Every call, including the retry on another object, shares one deadline.
    expect([...new Set(calls.map(({ giveUpAt }) => giveUpAt))]).toStrictEqual([
      expect.any(Number),
    ]);
    expect({
      pooled,
      calls: objects.length,
      differ: new Set(objects).size === objects.length,
    }).toStrictEqual({
      pooled: {
        kind: "vectors",
        model: await modelIdentity(int8Model),
        results: await alone(once),
      },
      calls: 2,
      differ: true,
    });
  });

  it("sends every batch to the first object where the objects share the caller's thread, and a text its module failed on to another", async () => {
    await breakBulk("trap-once");
    const trapped = `${texts[5] ?? ""} ${poisonWord}`;
    const once = texts.map((text, index) => (index === 5 ? trapped : text));
    calls.length = 0;

    const pooled = await Promise.all(
      [texts, once, texts].map(
        async (batch) =>
          await embedWithPool(env.BREAKABLE, batch, {
            timeoutMs: 60_000,
            sharedThread: true,
          })
      )
    );

    expect(calls.every((call) => call.giveWay)).toBeTruthy();
    const first = env.BREAKABLE.getByName("bulk-0").id.toString();
    const model = await modelIdentity(int8Model);
    expect({
      pooled,
      objects: calls.map(({ object, texts: sent }) => {
        if (object === first) {
          return "first";
        }
        return sent.length === 1 && sent[0] === trapped ? "retry" : "other";
      }),
    }).toStrictEqual({
      pooled: [
        { kind: "vectors", model, results: await alone() },
        { kind: "vectors", model, results: await alone(once) },
        { kind: "vectors", model, results: await alone() },
      ],
      objects: ["first", "first", "first", "retry"],
    });
  });

  it("keeps what calls returned before one came too late, leaving that call's texts to try again", async () => {
    await breakBulk("late");
    const late = Array.from(
      { length: 4 },
      (_, index) => `Herinnering ${index}: ${poisonWord}`
    );
    calls.length = 0;

    const pooled = await embedWithPool(env.BREAKABLE, [...texts, ...late], {
      timeoutMs: 60_000,
      sharedThread: false,
    });

    expect({
      pooled,
      calls: calls.map((call) => call.texts.length),
      deadlines: new Set(calls.map(({ giveUpAt }) => giveUpAt)).size,
    }).toStrictEqual({
      pooled: {
        kind: "vectors",
        model: await modelIdentity(int8Model),
        results: [...(await alone()), null, null, null, null],
      },
      calls: [maxTextsPerCall, late.length],
      deadlines: 1,
    });
  });

  it("says which build gave a verdict, so one of another build is never taken for the expected one's", async () => {
    await putTestModel(env.MODEL_FILES, floatModel);
    await Promise.all(
      Array.from({ length: bulkEmbedders }, async (_, index) => {
        await env.FLOAT.getByName(`bulk-${index}`).breakAs("trap");
      })
    );
    await breakBulk("trap");
    const refused = texts.slice(0, 2).map((text) => `${text} ${poisonWord}`);

    const byOther = await embedWithPool(env.FLOAT, refused, {
      timeoutMs: 60_000,
      sharedThread: false,
    });
    const byOwn = await embedWithPool(env.BREAKABLE, refused, {
      timeoutMs: 60_000,
      sharedThread: false,
    });
    await Promise.all(
      Array.from({ length: bulkEmbedders }, async (_, index) => {
        await env.FLOAT.getByName(`bulk-${index}`).breakAs(null);
      })
    );

    expect({ byOther, byOwn }).toStrictEqual({
      byOther: {
        kind: "vectors",
        model: await modelIdentity(floatModel),
        results: ["unembeddable", "unembeddable"],
      },
      byOwn: {
        kind: "vectors",
        model: await modelIdentity(int8Model),
        results: ["unembeddable", "unembeddable"],
      },
    });
  });

  it("sends what a call deferred in the next call, as no failure", async () => {
    await breakBulk("budget");

    const pooled = await embedWithPool(env.BREAKABLE, texts, {
      timeoutMs: 60_000,
      sharedThread: false,
    });

    expect({ budgetTexts, pooled }).toStrictEqual({
      budgetTexts: 2,
      pooled: {
        kind: "vectors",
        model: await modelIdentity(int8Model),
        results: await alone(),
      },
    });
  });

  it("gives nothing, blaming no text, when its call breaks whole", async () => {
    await breakBulk("crash");

    await expect(
      embedWithPool(env.BREAKABLE, texts, {
        timeoutMs: 60_000,
        sharedThread: false,
      })
    ).resolves.toStrictEqual({ kind: "unavailable" });
  });

  it("ends the batch when its timer fires even if the clock still shows time left", async () => {
    await breakBulk("slow");
    calls.length = 0;
    // Keep Date behind the deadline when the timeout fires.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await expect(
        embedWithPool(env.BREAKABLE, texts, {
          timeoutMs: slowMs / 5,
          sharedThread: false,
        })
      ).resolves.toStrictEqual({ kind: "unavailable" });
      expect(calls.map(({ object }) => object)).toStrictEqual([
        env.BREAKABLE.idFromName("bulk-0").toString(),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
