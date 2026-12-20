// Hand-overs through the work queue (src/handover.ts), driven as core's
// clock drives the shared store: the host puts a source's key on the
// queue, and a tick asks the host to hand it over. Each test's storage is
// its own; the host here is the test's.
import { handOversMax, handOversPerPage } from "@grasp-os/brain/contract";
import type {
  AskModel,
  Embedders,
  HandOverAnswer,
  HandOvers,
} from "@grasp-os/brain/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { workAttemptsMax } from "../src/work.ts";

/** The shared store, where hand-overs are queued. */
const store = () => env.BRAIN_STORE.getByName("brain");

/** The host's model: never asked here. */
const quietAsk: AskModel = async () => {
  await Promise.resolve();
  return { kind: "answer", text: "", model: "test/model" };
};

/** No model ships: nothing is embedded. */
const noEmbedders: Embedders = {
  model: null,
  embed: async () => {
    await Promise.resolve();
    return { kind: "unavailable" };
  },
};

/**
 * A host keeping each source it is asked to hand over, and each page it
 * is asked for, failing while `failing`, and saying it added each once it
 * doesn't.
 */
const hostOf = (
  failing = false
): HandOvers & { asked: string[]; pages: string[][]; failing: boolean } => {
  const asked: string[] = [];
  const pages: string[][] = [];
  const host = {
    asked,
    pages,
    failing,
    handOver: async (sources: string[]): Promise<HandOverAnswer[]> => {
      await Promise.resolve();
      host.asked.push(...sources);
      host.pages.push(sources);
      if (host.failing) {
        throw new Error("The host is out of reach");
      }
      return sources.map(() => ({ kind: "added", version: 1 }));
    },
  };
  return host;
};

/** The queue's clock across a test: only forward, as core's clock goes. */
const clock = { at: Date.now() };

const tickRequest = (host: HandOvers, aheadMs = 0) => {
  clock.at = Math.max(clock.at, Date.now()) + aheadMs;
  return {
    ask: quietAsk,
    at: new Date(clock.at),
    embedders: noEmbedders,
    handOvers: host,
    contextTokens: null,
  };
};

/** One tick with `host`, `aheadMs` past the last. */
const tick = async (host: HandOvers, aheadMs = 0): Promise<void> => {
  await store().work(tickRequest(host, aheadMs));
};

/** The hand-overs parked before this test: the store is the file's. */
let parkedBefore = new Set<string>();

/** The hand-overs parked now, as keys. */
const parkedNow = async (): Promise<string[]> =>
  await runInDurableObject(store(), (_instance, state) =>
    state.storage.sql
      .exec<{ key: string }>(
        "SELECT key FROM work_items WHERE kind = 'source.handover' AND parked_at IS NOT NULL"
      )
      .toArray()
      .map(({ key }) => key)
  );

/** The queue's hand-overs, waiting and parked since this test began. */
const queued = async (): Promise<{ waiting: number; parked: string[] }> => {
  const overview = await store().workOverview();
  const parked = await parkedNow();
  return {
    waiting:
      overview.waiting.find(({ kind }) => kind === "source.handover")?.count ??
      0,
    parked: parked.filter((key) => !parkedBefore.has(key)),
  };
};

const handoverRefusal = async (request: unknown): Promise<string> => {
  try {
    // SAFETY: the store checks what it is given; this hands it what
    // the type rules out, as a caller outside TypeScript could.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    await store().handOver(request as never);
    return "taken";
  } catch {
    return "refused";
  }
};

describe("handing a source over through the queue", () => {
  beforeEach(async () => {
    parkedBefore = new Set(await parkedNow());
  });

  it("serves a read and honours an erasure while draining immediately answered pages", async () => {
    const host = hostOf();
    const erased = "upload:erased";
    await store().addSource({
      source: erased,
      change: crypto.randomUUID(),
      access: { kind: "audience", group: "team" },
      text: "A source due to be handed over.",
    });
    // Finish the first bucket sweep before the read can race its I/O.
    await tick(host);
    const sources = Array.from(
      { length: handOversMax },
      (_, at) => `upload:local-${at}`
    );
    await store().handOver({
      items: sources.map((source) => ({ source, priority: "conversation" })),
    });
    await store().handOver({
      items: [{ source: erased, priority: "conversation" }],
    });

    // Answer in the object so even the host needs no I/O. A read on the
    // next event-loop turn must get in before the last claim.
    const waiting = await runInDurableObject(store(), async (instance) => {
      const ticking = instance.work(tickRequest(host));
      await scheduler.wait(0);
      const during = instance.workOverview();
      await instance.eraseSource({ source: erased, reason: "deleted" });
      await ticking;
      return (
        during.waiting.find(({ kind }) => kind === "source.handover")?.count ??
        0
      );
    });
    expect(waiting).toBeGreaterThan(0);
    expect(waiting).toBeLessThan(sources.length);
    expect(host.asked.toSorted()).toStrictEqual(sources.toSorted());
  });

  it("asks the host to hand each source over once, however often it was put on before a tick", async () => {
    const host = hostOf();

    await store().handOver({
      items: [
        { source: "upload:a", priority: "conversation" },
        { source: "run:b", priority: "conversation" },
      ],
    });
    await store().handOver({
      items: [{ source: "upload:a", priority: "conversation" }],
    });
    await tick(host);

    expect({
      asked: host.asked.toSorted(),
      queue: await queued(),
    }).toStrictEqual({
      asked: ["run:b", "upload:a"],
      queue: { waiting: 0, parked: [] },
    });
  });

  it("tries a hand-over the host failed again after its backoff, and parks it where staff see it after too many failures", async () => {
    const host = hostOf(true);
    await store().handOver({
      items: [{ source: "upload:late", priority: "conversation" }],
    });

    await tick(host);
    const afterOne = await queued();
    // Each next failure waits twice as long: 1, 2, 4 and 8 minutes.
    for (let attempt = 1; attempt < workAttemptsMax; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one tick after another, past each backoff
      await tick(host, 2 ** attempt * 60_000);
    }

    expect({
      afterOne,
      asked: host.asked.length,
      parked: await queued(),
    }).toStrictEqual({
      afterOne: { waiting: 1, parked: [] },
      asked: workAttemptsMax,
      parked: { waiting: 0, parked: ["upload:late"] },
    });
  });

  it("hands a failed one over once the host answers again, and is done with it", async () => {
    const host = hostOf(true);
    await store().handOver({
      items: [{ source: "run:again", priority: "conversation" }],
    });
    await tick(host);
    host.failing = false;
    await tick(host, 2 * 60_000);

    expect({ asked: host.asked, queue: await queued() }).toStrictEqual({
      asked: ["run:again", "run:again"],
      queue: { waiting: 0, parked: [] },
    });
  });

  it("refuses what isn't a source's key or a class of work, putting nothing on", async () => {
    expect({
      empty: await handoverRefusal({ items: [] }),
      noKey: await handoverRefusal({
        items: [{ source: "", priority: "conversation" }],
      }),
      unknownClass: await handoverRefusal({
        items: [{ source: "upload:a", priority: "asked" }],
      }),
      queue: await queued(),
    }).toStrictEqual({
      empty: "refused",
      noKey: "refused",
      unknownClass: "refused",
      queue: { waiting: 0, parked: [] },
    });
  });

  it("refuses hand-overs on a person's own store, putting nothing on its queue", async () => {
    const own = env.BRAIN_STORE.getByName(`person:${crypto.randomUUID()}`);
    let refused = "";
    try {
      await own.handOver({
        items: [{ source: "run:a", priority: "conversation" }],
      });
    } catch (error) {
      refused = error instanceof Error ? error.message : "refused";
    }
    const overview = await own.workOverview();

    expect({
      refused,
      waiting: overview.waiting.length,
      parked: overview.parked.length,
    }).toStrictEqual({
      refused: "The Brain refused it: only the shared store takes this",
      waiting: 0,
      parked: 0,
    });
  });

  it("settles a hand-over the host refused as done, never trying it again, and tries one whose answer isn't one again", async () => {
    const asked: string[] = [];
    const answering = (answer: unknown): HandOvers => ({
      handOver: async (sources) => {
        await Promise.resolve();
        asked.push(...sources);
        // SAFETY: the store checks what the host answers; this hands it
        // what the type rules out, as a host outside TypeScript could.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        return sources.map(() => answer as HandOverAnswer);
      },
    });
    await store().handOver({
      items: [{ source: "run:refused", priority: "conversation" }],
    });
    await tick(answering({ kind: "refused", reason: "too_large" }));
    await tick(
      answering({ kind: "refused", reason: "too_large" }),
      20 * 60_000
    );
    const afterRefused = { asked: [...asked], queue: await queued() };
    asked.length = 0;
    await store().handOver({
      items: [{ source: "run:odd", priority: "conversation" }],
    });
    await tick(answering({ kind: "maybe" }));

    expect({
      afterRefused,
      odd: { asked, queue: await queued() },
    }).toStrictEqual({
      afterRefused: {
        asked: ["run:refused"],
        queue: { waiting: 0, parked: [] },
      },
      odd: { asked: ["run:odd"], queue: { waiting: 1, parked: [] } },
    });
  });

  it("asks the host for the hand-overs due as pages, each item settled by its own answer, and tries one the host failed again alone", async () => {
    const sources = Array.from(
      { length: handOversPerPage + 3 },
      (_, at) => `upload:page-${at}-${crypto.randomUUID()}`
    );
    const [flaky = ""] = sources.slice(-1);
    let failedOnce = false;
    const pages: string[][] = [];
    const host: HandOvers = {
      handOver: async (asked) => {
        await Promise.resolve();
        pages.push(asked);
        return asked.map((source) => {
          if (source === flaky && !failedOnce) {
            failedOnce = true;
            return { kind: "failed" };
          }
          return { kind: "nothing" };
        });
      },
    };
    // What earlier tests left waiting, past its backoff, handed over first.
    await tick(hostOf(), 60 * 60_000);
    await store().handOver({
      items: sources.map((source) => ({ source, priority: "conversation" })),
    });

    await tick(host);
    const first = {
      asked: pages.flat().toSorted(),
      calls: pages.length,
      queue: await queued(),
    };
    pages.length = 0;
    await tick(host, 2 * 60_000);

    expect({
      first,
      again: pages,
      queue: await queued(),
    }).toStrictEqual({
      // Every item due, once, in as few calls as pages hold them.
      first: {
        asked: sources.toSorted(),
        calls: Math.ceil(sources.length / handOversPerPage),
        queue: { waiting: 1, parked: [] },
      },
      again: [[flaky]],
      queue: { waiting: 0, parked: [] },
    });
  });

  it("tries every item of a page again when the host answers its page with too few answers, or fails it whole, and hands each over once it answers", async () => {
    const sources = Array.from(
      { length: 3 },
      (_, at) => `upload:short-${at}-${crypto.randomUUID()}`
    );
    const asked: string[][] = [];
    const short: HandOvers = {
      handOver: async (page) => {
        await Promise.resolve();
        asked.push(page);
        return page.slice(1).map(() => ({ kind: "nothing" as const }));
      },
    };
    const failing = hostOf(true);
    const answering = hostOf();
    await tick(hostOf(), 60 * 60_000);
    await store().handOver({
      items: sources.map((source) => ({ source, priority: "conversation" })),
    });

    await tick(short);
    const afterShort = await queued();
    await tick(failing, 2 * 60_000);
    const afterThrow = await queued();
    await tick(answering, 4 * 60_000);

    expect({
      asked: asked.map((page) => page.toSorted()),
      afterShort,
      failed: failing.pages.map((page) => page.toSorted()),
      afterThrow,
      handed: answering.pages.map((page) => page.toSorted()),
      queue: await queued(),
    }).toStrictEqual({
      asked: [sources.toSorted()],
      afterShort: { waiting: sources.length, parked: [] },
      failed: [sources.toSorted()],
      afterThrow: { waiting: sources.length, parked: [] },
      handed: [sources.toSorted()],
      queue: { waiting: 0, parked: [] },
    });
  });
});
