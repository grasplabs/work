import type { FrameCall, PageBridge } from "@grasp-os/runtime/page";
import { functionRequestMaxBytes } from "@grasp-os/shared/function-limits";
import { pageLimits } from "@grasp-os/shared/page-limits";
import { portTransport } from "@grasp-os/shared/page-port";
import { valueDepth } from "@grasp-os/shared/value-depth";
import { RpcSession } from "capnweb";
import type { RpcStub } from "capnweb";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { openBridge } from "./page-bridge.ts";
import type { FrameTarget } from "./page-bridge.ts";

// The page's bridge, from the frame's end of a real `MessagePort`: a
// page that sends more, bigger and deeper than it may, and a page that
// stops it. What the bridge passes on is stood in for; what core itself
// refuses is tested there.

/** What a card picture's read is answered with unless a test says otherwise. */
const nullAnswer = { result: { ok: true, value: null } };

/** What reached the page, and what it handed out: `answer` to a picture's read. */
const coreStandIn = (answer: unknown = nullAnswer) => {
  const samples: string[] = [];
  const decided: { decision: string; answer: unknown }[] = [];
  const reports: string[] = [];
  const links: unknown[][] = [];
  const saves: string[][] = [];
  const saveRenewals: (() => Promise<void>)[] = [];
  const renewals: string[] = [];
  const navigations: { href: string; push: boolean }[] = [];
  const followers: ((href: string) => void)[] = [];
  const guards: boolean[] = [];
  const calls: FrameCall[] = [];
  const held: string[] = [];
  const drops: (() => void)[] = [];
  const target: FrameTarget = {
    sample: async (request) => {
      samples.push(request);
      return await Promise.resolve(answer);
    },
    reported: (kind) => {
      reports.push(kind);
      return 1;
    },
    decide: async (_run, decision, given) => {
      decided.push({ decision, answer: given });
      return await Promise.resolve("decided");
    },
    openLink: async (resource, url) => {
      links.push([resource, url]);
      await Promise.resolve();
    },
    save: async (resource, file, renew) => {
      saves.push([resource, file]);
      saveRenewals.push(renew);
      await Promise.resolve();
    },
    renew: async () => {
      renewals.push("renewed");
      return await Promise.resolve(`key-${renewals.length}`);
    },
    keepAlive: (onDropped) => {
      held.push("held");
      drops.push(onDropped);
      return () => {
        held.push("let go");
      };
    },
    location: () => "/notes/n1",
    navigated: (href, push) => {
      navigations.push({ href, push });
    },
    follow: (toFrame) => {
      followers.push(toFrame);
    },
    leaveGuard: (guarded) => {
      guards.push(guarded);
    },
    called: (call) => {
      calls.push(call);
    },
  };
  // A method of the target the bridge doesn't serve: what a frame would
  // reach, were the bridge to pass on any name it is sent.
  const unservedCalls: unknown[] = [];
  Object.assign(target, {
    internal: async (...args: unknown[]) => {
      unservedCalls.push(args);
      return await Promise.resolve("answered");
    },
  });
  return {
    unservedCalls,
    samples,
    decided,
    guards,
    calls,
    held,
    drops,
    links,
    saves,
    saveRenewals,
    renewals,
    navigations,
    followers,
    reports,
    target,
  };
};

/** A frame on its port, talking to the page's bridge as the runtime does. */
const framed = (answer?: unknown) => {
  const core = coreStandIn(answer);
  const { port1, port2 } = new MessageChannel();
  const broken = { times: 0 };
  const close = openBridge(port1, core.target, () => {
    broken.times += 1;
  });
  const page: RpcStub<PageBridge> = new RpcSession<PageBridge>(
    portTransport(port2)
  ).getRemoteMain();
  return { ...core, broken, close, page, port: port2 };
};

/** `nested(depth)` as Cap'n Web writes it: each array as `[[...]]`. */
const wireNested = (depth: number): unknown => {
  let value: unknown = "bottom";
  for (let level = 1; level < depth; level += 1) {
    value = [[value]];
  }
  return value;
};

/** Whether `value` is an object with a `code`, as an error's own properties travel. */
const isCoded = (value: unknown): value is { code: unknown } =>
  typeof value === "object" && value !== null && "code" in value;

/**
 * A frame that speaks Cap'n Web's messages by hand on its port, as a
 * page's code can: `push` sends an expression and gives the ID it gets
 * (1, 2, ... in order), `pull` what one settled as: its answer, or the
 * code of its error (written `["error", name, message, stack?, own]`).
 */
const rawFramed = () => {
  const core = coreStandIn();
  const { port1, port2 } = new MessageChannel();
  const broken = { times: 0 };
  const close = openBridge(port1, core.target, () => {
    broken.times += 1;
  });
  const waiting = new Map<number, (outcome: unknown) => void>();
  port2.addEventListener("message", (event: MessageEvent<unknown>) => {
    const message: unknown =
      typeof event.data === "string" ? JSON.parse(event.data) : undefined;
    if (!Array.isArray(message)) {
      return;
    }
    const kind: unknown = message[0];
    const id: unknown = message[1];
    const value: unknown = message[2];
    if (typeof id !== "number") {
      return;
    }
    if (kind === "resolve") {
      waiting.get(id)?.({ answered: value });
    } else if (kind === "reject") {
      const own = Array.isArray(value) ? value.find(isCoded) : undefined;
      waiting.get(id)?.(own?.code ?? value);
    }
  });
  port2.start();
  let pushed = 0;
  const push = (expression: unknown): number => {
    port2.postMessage(JSON.stringify(["push", expression]));
    pushed += 1;
    return pushed;
  };
  const pull = async (id: number): Promise<unknown> => {
    const settled = Promise.withResolvers<unknown>();
    waiting.set(id, settled.resolve);
    port2.postMessage(JSON.stringify(["pull", id]));
    return await settled.promise;
  };
  return { ...core, broken, close, push, pull };
};

/** An answer to decision `notes` of a run, one string, as Cap'n Web writes it. */
const notesCall = (text: string): unknown => [
  "pipeline",
  0,
  ["decide"],
  ["run-1", "notes", text],
];

/**
 * `notesCall` padded so the message that pushes it (`["push", ...]` as
 * `rawFramed` sends it) is exactly `length` code units.
 */
const paddedCall = (length: number): unknown => {
  const bare = JSON.stringify(["push", notesCall("")]).length;
  return notesCall("x".repeat(length - bare));
};

/** How a call of the frame's ended: its answer, or why not. */
const outcome = async (call: Promise<unknown>): Promise<unknown> => {
  try {
    return await call;
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error
      ? error.code
      : "refused";
  }
};

/**
 * A request of the frame's that the page answers: a card picture's read,
 * as its client makes one. `answered` once the answer reached the frame,
 * else what refused it.
 */
const poke = async (
  frame: { page: { sample: (request: string) => Promise<unknown> } },
  request = "{}"
): Promise<unknown> => {
  const answer = await outcome(frame.page.sample(request));
  return JSON.stringify(answer) === JSON.stringify(nullAnswer)
    ? "answered"
    : answer;
};

/** `value`, however a page that isn't type-checked would pass it. */
const unchecked = (value: unknown): never =>
  // SAFETY: invalid on purpose; the bridge must refuse it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  value as never;

/** A value `depth` levels deep: arrays around a leaf, which is a level too. */
const nested = (depth: number): unknown => {
  let value: unknown = "bottom";
  for (let level = 1; level < depth; level += 1) {
    value = [value];
  }
  return value;
};

describe("the page's bridge to a page", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("passes a card picture's read on as the text the frame sent, and nothing else", async () => {
    const frame = framed();
    const request = JSON.stringify({ reference: {}, args: { title: "é" } });
    const results = {
      text: await outcome(frame.page.sample(request)),
      object: await outcome(frame.page.sample(unchecked({ request }))),
      tooLong: await outcome(
        frame.page.sample("x".repeat(functionRequestMaxBytes + 1))
      ),
    };
    expect(results).toStrictEqual({
      text: { result: { ok: true, value: null } },
      object: "page.invalid",
      tooLong: "page.invalid",
    });
    expect(frame.samples).toStrictEqual([request]);
    frame.close();
  });

  it("hands the frame where the page's address is, and passes on only where in its own App the router went", async () => {
    const frame = framed();
    const location = await frame.page.location();
    const went = [
      ["/notes/n2?tab=edit#title", true],
      ["/", false],
      // Never another origin, or what a browser may read as one.
      ["https://evil.test/", true],
      ["//evil.test/", true],
      ["/\\evil.test", true],
      ["/notes /n1", true],
      ["notes", true],
      // Never up out of the App's part of the page's address.
      ["/../../settings", true],
      ["/notes/%2E%2e/%2e./members", true],
      ["/./notes", false],
      [`/${"x".repeat(pageLimits.hrefLength)}`, true],
      [{ href: "/notes" }, true],
      ["/notes", "yes"],
    ];
    for (const [href, push] of went) {
      // oxlint-disable-next-line no-await-in-loop -- each goes in order, as a router moves
      await frame.page.navigated(unchecked(href), unchecked(push));
    }
    frame.close();

    expect({ location, reached: frame.navigations }).toStrictEqual({
      location: "/notes/n1",
      reached: [
        { href: "/notes/n2?tab=edit#title", push: true },
        { href: "/", push: false },
      ],
    });
  });

  it("moves the router past its budget no further: a frame can't flood the page's history", async () => {
    const frame = framed();
    const { burst } = pageLimits.navigations;
    for (let at = 0; at < burst + 5; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each goes in order, as a router moves
      await frame.page.navigated(`/notes/${String(at)}`, true);
    }
    frame.close();
    expect(frame.navigations).toHaveLength(burst);
  });

  it("tells the frame's router where the page's address went, once it asked to follow it", async () => {
    const frame = framed();
    const heard: string[] = [];
    await frame.page.follow((href: string) => {
      heard.push(href);
    });
    // Asked twice, the frame is told once.
    await frame.page.follow(() => {
      heard.push("again");
    });
    for (const follower of frame.followers) {
      follower("/notes/n3");
    }
    await vi.waitFor(() => {
      expect(heard).toStrictEqual(["/notes/n3"]);
    });
    frame.close();
  });

  it("passes on whether the page holds unsaved edits, and nothing but that", async () => {
    const frame = framed();
    await frame.page.leaveGuard(true);
    await frame.page.leaveGuard(unchecked("yes"));
    await frame.page.leaveGuard(false);
    await frame.page.location();
    frame.close();
    expect(frame.guards).toStrictEqual([true, false]);
  });

  it("gathers leave guards past their budget and passes on the newest, so the page ends with what the page said last", async () => {
    vi.useFakeTimers();
    try {
      const frame = framed();
      const { burst } = pageLimits.leaveGuards;
      for (let at = 0; at < burst + 5; at += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each goes in order, as a page sends them
        await frame.page.leaveGuard(at % 2 === 0);
      }
      // The newest of those held back: what the page said last.
      await frame.page.leaveGuard(false);
      const withinBudget = frame.guards.length;
      await vi.advanceTimersByTimeAsync(60_000);
      const settled = [...frame.guards];
      frame.close();
      expect({
        withinBudget,
        passedLater: settled.length - withinBudget,
        last: settled.at(-1),
      }).toStrictEqual({ withinBudget: burst, passedLater: 1, last: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes on how every call went, however many at once: the last may be a query that works again, which its frame says once", async () => {
    const frame = framed();
    const failed: FrameCall = {
      name: "notes.list",
      kind: "query",
      outcome: "failed",
      code: "internal.unexpected",
      waiting: 0,
    };
    const worked: FrameCall = { ...failed, outcome: "succeeded", code: null };
    const said = [
      ...Array.from({ length: pageLimits.requests.burst + 5 }, () => failed),
      worked,
    ];
    await Promise.all(
      said.map(async (call) => {
        await frame.page.called(call);
      })
    );
    frame.close();
    expect(frame.calls).toStrictEqual(said);
  });

  it("lets a burst of requests through, refuses the rest, and fills again with time", async () => {
    const frame = framed();
    const flood = await Promise.all(
      Array.from({ length: 200 }, async (_value, index) =>
        // Malformed ones count too.
        index % 2 === 0
          ? await poke(frame)
          : await outcome(frame.page.decide(unchecked(index), "notes", null))
      )
    );
    const reachedInFlood = frame.samples.length;
    // 120 a minute: two more after a second.
    vi.setSystemTime(1_001_000);
    const later = await Promise.all(
      [0, 0, 0].map(async () => await poke(frame))
    );
    frame.close();

    expect({
      answered: flood.filter((result) => result === "answered").length,
      invalid: flood.filter((result) => result === "page.invalid").length,
      refused: flood.filter((result) => result === "page.rate_limited").length,
      reachedInFlood,
      later,
    }).toStrictEqual({
      answered: 10,
      invalid: 10,
      refused: 180,
      reachedInFlood: 10,
      later: ["answered", "answered", "page.rate_limited"],
    });
  });

  it("passes on twenty reports of a flood, valid or not, and no more", async () => {
    const frame = framed();
    for (let count = 0; count < 5; count += 1) {
      void outcome(frame.page.reported(unchecked("alert")));
    }
    for (let count = 0; count < 1000; count += 1) {
      void outcome(frame.page.reported("error"));
    }
    // In order on the one port: once this is answered, so are the reports.
    await poke(frame);
    frame.close();

    expect(frame.reports).toStrictEqual(
      Array.from({ length: 15 }, () => "error")
    );
  });

  it("takes a message exactly as long as a message may be, and ends the session over one code unit more", async () => {
    const atLimit = rawFramed();
    const exact = atLimit.pull(
      atLimit.push(paddedCall(pageLimits.rpc.maxMessageSize))
    );
    await expect(exact).resolves.toStrictEqual({ answered: "decided" });
    atLimit.close();

    const pastLimit = rawFramed();
    pastLimit.push(paddedCall(pageLimits.rpc.maxMessageSize + 1));
    await vi.waitFor(() => {
      expect(pastLimit.broken.times).toBe(1);
    });
    pastLimit.close();
    expect({
      exactReached: atLimit.decided.length,
      pastReached: pastLimit.decided.length,
    }).toStrictEqual({ exactReached: 1, pastReached: 0 });
  });

  it("hands the frame an answer as large as a public function's output", async () => {
    const value = "x".repeat(pageLimits.answerBytes - 2);
    const frame = framed({ result: { ok: true, value } });
    const answered = await outcome(frame.page.sample("{}"));
    frame.close();
    expect({
      bytes: new TextEncoder().encode(JSON.stringify(value)).byteLength,
      whole:
        JSON.stringify(answered) ===
        JSON.stringify({ result: { ok: true, value } }),
      broken: frame.broken.times,
    }).toStrictEqual({
      bytes: pageLimits.answerBytes,
      whole: true,
      broken: 0,
    });
  });

  it("counts a message's length in code units, not signs", async () => {
    const frame = framed();
    const fits = await outcome(frame.page.sample("x".repeat(200_000)));
    // Half as many signs, each two code units: counted as units, not signs.
    const tooLong = await outcome(frame.page.sample("😀".repeat(140_000)));
    const after = await poke(frame);
    frame.close();

    expect({
      fits,
      tooLong,
      after,
      reached: frame.samples.length,
      // The page is told, once, so it can say the page stopped.
      broken: frame.broken.times,
    }).toStrictEqual({
      // Past what a read takes, but a message the port takes.
      fits: "page.invalid",
      tooLong: "refused",
      after: "refused",
      reached: 0,
      broken: 1,
    });
  });

  it("passes on a value as deep as values may be, and ends the session over one level more", async () => {
    const frame = framed();
    const deepest = await outcome(
      frame.page.decide("run-1", "notes", nested(valueDepth + 1))
    );
    const tooDeep = await outcome(
      frame.page.decide("run-1", "notes", nested(valueDepth + 2))
    );
    frame.close();

    expect({
      deepest,
      tooDeep,
      reached: frame.decided,
      broken: frame.broken.times,
    }).toStrictEqual({
      deepest: "decided",
      tooDeep: "refused",
      // Whole, every level of it: an argument passed straight may be one
      // level deeper than values nest (`rpcArgumentDepth`).
      reached: [{ decision: "notes", answer: nested(valueDepth + 1) }],
      broken: 1,
    });
  });

  it("refuses a value built from many messages deeper than values may be, before it reaches core, and passes one as deep", async () => {
    const frame = rawFramed();
    // A value `base` levels deep, then `levels` more pushes, each an array
    // around the push before: no message is deeper than `base`.
    const built = (base: number, levels: number): number => {
      let pushed = frame.push(wireNested(base));
      for (let level = 0; level < levels; level += 1) {
        pushed = frame.push([[["pipeline", pushed]]]);
      }
      return pushed;
    };
    const called = async (pushed: number): Promise<unknown> =>
      await frame.pull(
        frame.push([
          "pipeline",
          0,
          ["decide"],
          ["run-1", "notes", ["pipeline", pushed]],
        ])
      );

    const deepest = await called(built(valueDepth - 8, 9));
    const oneMore = await called(built(valueDepth - 8, 10));
    // Thousands of levels: refused as such, not by running out of stack.
    const farDeeper = await called(built(30, 100));
    // Passed as a decision's answer, straight.
    const asInput = await frame.pull(
      frame.push([
        "pipeline",
        0,
        ["decide"],
        ["run-1", "invoices", ["pipeline", built(30, 100)]],
      ])
    );
    const after = await called(built(1, 0));
    frame.close();

    expect({
      deepest,
      oneMore,
      farDeeper,
      asInput,
      after,
      reached: frame.decided,
      broken: frame.broken.times,
    }).toStrictEqual({
      deepest: { answered: "decided" },
      oneMore: "request.too_deep",
      farDeeper: "request.too_deep",
      asInput: "request.too_deep",
      after: { answered: "decided" },
      reached: [
        { decision: "notes", answer: nested(valueDepth + 1) },
        { decision: "notes", answer: "bottom" },
      ],
      // The session goes on.
      broken: 0,
    });
  });

  it("serves a frame no method of the page's target the bridge doesn't serve, and passes it on nowhere", async () => {
    const frame = rawFramed();
    const called = await frame.pull(
      frame.push(["pipeline", 0, ["internal"], ["notes", [["a"]]]])
    );
    // The session goes on.
    const after = await frame.pull(
      frame.push(["pipeline", 0, ["sample"], ["{}"]])
    );
    frame.close();

    expect({
      called:
        typeof called === "object" && called !== null && "answered" in called,
      after,
      reached: {
        unserved: frame.unservedCalls,
        decisions: frame.decided,
        samples: frame.samples,
      },
    }).toStrictEqual({
      called: false,
      after: { answered: nullAnswer },
      reached: { unserved: [], decisions: [], samples: ["{}"] },
    });
  });

  it("refuses a value a key every object has carries in, a prototype and an error's own among them", async () => {
    const frame = rawFramed();
    let deep = frame.push(wireNested(30));
    for (let level = 0; level < 100; level += 1) {
      deep = frame.push([[["pipeline", deep]]]);
    }
    const shallow = frame.push({ approved: true });
    const called = async (key: string, pushed: number): Promise<unknown> =>
      await frame.pull(
        frame.push([
          "pipeline",
          0,
          ["decide"],
          ["run-1", "notes", { [key]: ["pipeline", pushed] }],
        ])
      );

    const outcomes = {
      protoDeep: await called("__proto__", deep),
      protoShallow: await called("__proto__", shallow),
      constructorDeep: await called("constructor", deep),
      toJSONDeep: await called("toJSON", deep),
      // Cap'n Web gives it `errors` as a property `Object.keys` skips.
      aggregateDeep: await frame.pull(
        frame.push([
          "pipeline",
          0,
          ["decide"],
          [
            "run-1",
            "notes",
            [
              "error",
              "AggregateError",
              "m",
              null,
              { errors: ["pipeline", deep] },
            ],
          ],
        ])
      ),
    };
    frame.close();

    expect({ outcomes, reached: frame.decided }).toStrictEqual({
      outcomes: {
        protoDeep: "request.unsupported_value",
        protoShallow: "request.unsupported_value",
        constructorDeep: "request.too_deep",
        toJSONDeep: "request.too_deep",
        aggregateDeep: "request.too_deep",
      },
      reached: [],
    });
  });

  it("refuses a value held so many times over it is more than a message may hold", async () => {
    const frame = rawFramed();
    // Each push holds the one before twice: 2^10 copies of 1,000 signs, far
    // past the bridge's message size. Cap'n Web copies every reference before
    // the check runs (GRA-424), so more copies only make the test slow.
    let pushed = frame.push("x".repeat(1000));
    for (let level = 0; level < 10; level += 1) {
      pushed = frame.push([
        [
          ["pipeline", pushed],
          ["pipeline", pushed],
        ],
      ]);
    }
    const held = await frame.pull(
      frame.push([
        "pipeline",
        0,
        ["decide"],
        ["run-1", "notes", ["pipeline", pushed]],
      ])
    );
    frame.close();

    expect({ held, reached: frame.decided }).toStrictEqual({
      held: "request.too_large",
      reached: [],
    });
  });

  it("ends the session over anything on the port that isn't its text", async () => {
    const frame = framed();
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a port has no target origin
    frame.port.postMessage({ type: "grasp:page-mounted", trusted: true });
    const after = await poke(frame);
    frame.close();

    expect({
      after,
      reached: frame.decided,
      broken: frame.broken.times,
    }).toStrictEqual({ after: "refused", reached: [], broken: 1 });
  });

  it("answers nothing more once closed", async () => {
    const frame = framed();
    frame.close();
    // Twice does nothing more.
    frame.close();
    const after = await poke(frame);

    expect({
      after,
      reached: frame.decided,
      // Closed by the page itself: nothing broke.
      broken: frame.broken.times,
    }).toStrictEqual({ after: "refused", reached: [], broken: 0 });
  });

  it("puts core's refusal in the page's words, and words nothing that isn't one", async () => {
    const frame = framed();
    const worded = {
      known: await outcome(
        frame.page.words("app_data.no_table", "No such table.")
      ),
      unknown: await outcome(
        frame.page.words("notes.full", "The notebook is full.")
      ),
      tool: await outcome(
        frame.page.words("connect.action_failed", "It failed.", "Quota hit.")
      ),
      notText: await outcome(
        frame.page.words(unchecked(7), "The notebook is full.")
      ),
      tooLong: await outcome(
        frame.page.words(
          "notes.full",
          "x".repeat(pageLimits.report.message + 1)
        )
      ),
    };
    frame.close();

    expect({
      ...worded,
      tool:
        typeof worded.tool === "string" && worded.tool.includes("Quota hit."),
    }).toStrictEqual({
      known: "This table is no longer in the App. Reload the page.",
      unknown: "The notebook is full.",
      tool: true,
      notText: "page.invalid",
      tooLong: "page.invalid",
    });
  });

  it("passes a link to open on, each counted as a request", async () => {
    const frame = framed();
    const asked = await Promise.all(
      Array.from(
        { length: pageLimits.requests.burst + 4 },
        async () =>
          await outcome(frame.page.openLink("help", "https://help.example.com"))
      )
    );
    frame.close();

    expect({
      opened: asked.filter((result) => result === undefined).length,
      refused: asked.filter((result) => result === "page.rate_limited").length,
      links: frame.links.length,
    }).toStrictEqual({
      opened: pageLimits.requests.burst,
      refused: 4,
      links: pageLimits.requests.burst,
    });
  });

  it("passes a save on only for a files resource and a file ID as core names them, never a path or a query", async () => {
    const frame = framed();
    const file = "00000000-0000-4000-8000-000000000001";
    const asked = await Promise.all(
      [
        ["attachments", file],
        ["../uploads", file],
        ["attachments", `${file}/../../_grasp/renew`],
        ["attachments", `${file}?until=9999999999999`],
        ["attachments?x=1", file],
        ["attachments", "%2e%2e"],
        [42, file],
        ["attachments", { file }],
      ].map(
        async ([resource, named]) =>
          await outcome(frame.page.save(unchecked(resource), unchecked(named)))
      )
    );
    frame.close();

    expect({ asked, saves: frame.saves }).toStrictEqual({
      asked: [
        undefined,
        "page.invalid",
        "page.invalid",
        "page.invalid",
        "page.invalid",
        "page.invalid",
        "page.invalid",
        "page.invalid",
      ],
      saves: [["attachments", file]],
    });
  });

  it("takes the frame's renewal once, renews through it for each refused save, holds nothing per save, and lets go of it with the frame", async () => {
    const frame = framed();
    const file = "00000000-0000-4000-8000-000000000001";
    const inFrame = { renewed: 0, released: 0, other: 0 };
    const renewal = Object.assign(
      async () => {
        inFrame.renewed += 1;
        await Promise.resolve();
      },
      {
        [Symbol.dispose]: () => {
          inFrame.released += 1;
        },
      }
    );
    // Before the frame hands one, a refused save has nothing to renew.
    await frame.page.save("attachments", file);
    const unhanded = await outcome(
      frame.saveRenewals[0]?.() ?? Promise.resolve()
    );
    await frame.page.renewal(renewal);
    // A second one is never taken.
    await frame.page.renewal(async () => {
      inFrame.other += 1;
      await Promise.resolve();
    });
    await Promise.all(
      [1, 2, 3].map(async () => {
        await frame.page.save("attachments", file);
      })
    );
    for (const renew of frame.saveRenewals.slice(1)) {
      // oxlint-disable-next-line no-await-in-loop -- one renewal after another
      await renew();
    }
    // Many saves later, the frame's one renewal is all the page holds.
    const held = { ...inFrame };
    frame.close();
    await vi.waitFor(() => {
      expect(inFrame.released).toBe(1);
    });

    expect({ unhanded, held, saves: frame.saves.length }).toStrictEqual({
      unhanded: "refused",
      held: { renewed: 3, released: 0, other: 0 },
      saves: 4,
    });
  });

  it("holds no renewal of a frame whose page saves nothing", async () => {
    const frame = framed();
    const { save: _saves, ...withoutSaves } = frame.target;
    const { port1, port2 } = new MessageChannel();
    const close = openBridge(port1, withoutSaves, () => {
      // A broken bridge is another test's.
    });
    const preview: RpcStub<PageBridge> = new RpcSession<PageBridge>(
      portTransport(port2)
    ).getRemoteMain();
    const inFrame = { released: 0 };
    await preview.renewal(
      Object.assign(
        async () => {
          await Promise.resolve();
        },
        {
          [Symbol.dispose]: () => {
            inFrame.released += 1;
          },
        }
      )
    );

    // Let go of as the call ends, with the frame still there.
    await vi.waitFor(() => {
      expect(inFrame.released).toBe(1);
    });
    close();
    frame.close();
  });

  it("refuses a save in a frame whose page saves nothing, and hands a renewal's key the target makes, never one the frame names", async () => {
    const frame = framed();
    const { save: _saves, ...withoutSaves } = frame.target;
    const { port1, port2 } = new MessageChannel();
    const close = openBridge(port1, withoutSaves, () => {
      // A broken bridge is another test's.
    });
    const preview: RpcStub<PageBridge> = new RpcSession<PageBridge>(
      portTransport(port2)
    ).getRemoteMain();
    const refused = await outcome(
      preview.save("attachments", "00000000-0000-4000-8000-000000000001")
    );
    const key = await frame.page.renew();
    close();
    frame.close();

    expect({ refused, key, renewals: frame.renewals }).toStrictEqual({
      refused: "page.invalid",
      key: "key-1",
      renewals: ["renewed"],
    });
  });

  it("holds the page's heartbeat while the frame's call waits, tells the frame once core no longer answers, and lets go with the frame", async () => {
    const frame = framed();
    const told = Promise.withResolvers<null>();
    await frame.page.keepAlive(() => {
      told.resolve(null);
    });
    // The page found core no longer answers.
    for (const dropped of frame.drops) {
      dropped();
    }
    await told.promise;
    await frame.page.letGo();
    // Held again, then the frame goes: the page lets go of it too.
    await frame.page.keepAlive(() => {
      // Not told again here.
    });
    frame.close();

    expect(frame.held).toStrictEqual(["held", "let go", "held", "let go"]);
  });

  it("ends the session over references that would copy without end, and a fresh page still works", async () => {
    const frame = rawFramed();
    // Push "x", then each message an array of two references to the one
    // before: a copy that doubles each step, as GRA-424's probe does.
    frame.push("x");
    for (let level = 1; level <= 16; level += 1) {
      frame.push([
        [
          ["pipeline", level],
          ["pipeline", level],
        ],
      ]);
    }
    await vi.waitFor(() => {
      expect(frame.broken.times).toBe(1);
    });
    frame.close();

    // The tab lives: a fresh bridge still answers a call.
    const fresh = framed();
    const answered = await poke(fresh);
    fresh.close();
    expect(answered).toBe("answered");
  });

  it("ends the session when what the frame never releases holds too much, and a fresh page still works", async () => {
    const frame = rawFramed();
    // Forty values of four thousand small numbers each, never released:
    // little text (well within what the port holds unread), but a lot of
    // heap once parsed and kept, which the session's bytes don't allow.
    const dense = [Array.from({ length: 4000 }, (_value, index) => index % 10)];
    for (let count = 0; count < 40; count += 1) {
      frame.push(dense);
    }
    await vi.waitFor(() => {
      expect(frame.broken.times).toBe(1);
    });
    frame.close();

    const fresh = framed();
    const answered = await poke(fresh);
    fresh.close();
    expect(answered).toBe("answered");
  });

  it("passes a call with the largest request a page may send, again and again", async () => {
    const frame = framed();
    // As long as a function call's request may be, each answered and let go.
    const largest = "x".repeat(functionRequestMaxBytes);
    // One after another: each answered, and let go, before the next.
    const answers: unknown[] = [];
    for (let count = 0; count < 5; count += 1) {
      // oxlint-disable-next-line no-await-in-loop -- in turn on purpose: each call must be answered before the next is sent
      answers.push(await poke(frame, largest));
    }
    frame.close();
    expect({ answers, broken: frame.broken.times }).toStrictEqual({
      answers: ["answered", "answered", "answered", "answered", "answered"],
      broken: 0,
    });
  });

  it("passes reopen to an editable preview target and ignores it when the target takes none", async () => {
    const live = framed();
    await live.page.reopen();
    live.close();

    let reopened = 0;
    const core = coreStandIn();
    const { port1, port2 } = new MessageChannel();
    const close = openBridge(
      port1,
      {
        ...core.target,
        reopen: () => {
          reopened += 1;
        },
      },
      () => {
        // Never breaks here.
      }
    );
    const preview: RpcStub<PageBridge> = new RpcSession<PageBridge>(
      portTransport(port2)
    ).getRemoteMain();
    await preview.reopen();
    close();

    expect(reopened).toBe(1);
  });
});
