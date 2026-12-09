// @vitest-environment happy-dom
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { agentSockets } from "./agent-socket.ts";
import type { AgentSide } from "./agent-socket.ts";
import type { LiveHandlers } from "./live.ts";

// A conversation's opening asked of core ahead (live.ts `warmLive`), as
// they press "I'm ready" at the guide's end, and taken as the page joins it
// (`joinLive`): core is asked once, and the conversation joins with what it
// answered then. The ways it can fail, tried here:
//
// - Core asked again as the page joins, so pressing "I'm ready" still waits
//   for core and ElevenLabs.
// - An opening taken twice, or one asked for another conversation (another
//   language, another link) taken for this one.
// - One taken past its time, when its token may no longer join.
// - One let go of without telling core, so it holds the minutes it took.
// - Asked again after one was let go of, each holding a conversation's
//   minutes against the link's day, so its next conversation is refused.
// - Another conversation opened on the link while the one let go of is
//   still held there, core not yet told: refused as one held elsewhere
//   (409 `interview.voice_elsewhere`).
// Each test loads live.ts afresh: what it holds lives as long as the page.

/** What opens a conversation, as the loop asks for it. */
const request = {
  action: "open" as const,
  event: "start" as const,
  secret: "s".repeat(43),
  locale: "en" as const,
  facts: [],
  phase: "open" as const,
  minutes: 0,
  adding: false,
  before: [],
};

const bodySchema = z.looseObject({
  action: z.string(),
  locale: z.string().optional(),
  pass: z.string().optional(),
});

/** What the page asked core, in turn: opens and closes, with what tells them apart. */
let posted: {
  action: string;
  locale?: string | undefined;
  pass?: string | undefined;
  keepalive: boolean;
}[] = [];

/**
 * Core as faked: each conversation it opens told apart by its pass and
 * context. What `held` names (`open 1`, `close 1`: the action, and which
 * of them) is answered only once its promise settles.
 */
const core = (held: Record<string, Promise<unknown>> = {}) => {
  posted = [];
  let opens = 0;
  let closes = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (_input, init) => {
      const body = bodySchema.parse(
        JSON.parse(typeof init?.body === "string" ? init.body : "{}")
      );
      posted.push({
        action: body.action,
        ...(body.locale === undefined ? {} : { locale: body.locale }),
        ...(body.pass === undefined ? {} : { pass: body.pass }),
        keepalive: init?.keepalive === true,
      });
      if (body.action !== "open") {
        closes += 1;
        await held[`${body.action} ${closes}`];
        return await Promise.resolve(new Response(null, { status: 204 }));
      }
      opens += 1;
      await held[`open ${opens}`];
      return await Promise.resolve(
        Response.json({
          signedUrl:
            "wss://api.eu.residency.elevenlabs.io/v1/convai/conversation?token=x",
          location: "eu-residency",
          context: `Opened ${opens}.`,
          pass: `pass-${opens}`,
        })
      );
    })
  );
};

/** What the conversation told the page: these tests look at core and the socket instead. */
const heardBack: string[] = [];
const on: LiveHandlers = {
  segment: () => {
    heardBack.push("segment");
  },
  doing: (doing) => {
    heardBack.push(doing);
  },
  part: (part) => {
    heardBack.push(part);
  },
  note: () => "ok",
  ended: () => {
    heardBack.push("ended");
  },
  finished: () => {
    heardBack.push("finished");
  },
  notThem: () => {
    heardBack.push("notThem");
  },
  stopped: () => {
    heardBack.push("stopped");
  },
  typeInstead: () => {
    heardBack.push("typeInstead");
  },
  failed: () => {
    heardBack.push("failed");
  },
};

/** Which of core's openings a conversation joined with, by the context it told the agent. */
const openedWith = (side: AgentSide | undefined): string | undefined => {
  const told = side?.heard.find(
    (heard) =>
      heard.type === "contextual_update" &&
      typeof heard.text === "string" &&
      heard.text.startsWith("Opened ")
  );
  return typeof told?.text === "string" ? told.text : undefined;
};

/** live.ts as a page loads it: nothing asked ahead yet. */
const freshLive = async () => {
  vi.resetModules();
  return await import("./live.ts");
};

/** Lets what was started go on until it waits on nothing. */
const settled = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

describe("a conversation's opening asked ahead", () => {
  // ElevenLabs's SDK and live.ts's own modules, loaded before any test's
  // clock starts: each test then only runs live.ts afresh (`freshLive`).
  // Loaded first by a test, they cost it what a cold load costs (seconds
  // on a loaded machine), and a test timed out on it keeps running
  // unseen, asking the next test's core and hearing its page go.
  beforeAll(async () => {
    await import("@elevenlabs/client");
    await import("./live.ts");
  });

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
    });
    core();
  });

  afterEach(async () => {
    await vi.runOnlyPendingTimersAsync();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks core once, though asked for twice, and the conversation joins with it without asking again", async () => {
    const { joinLive, warmLive } = await freshLive();
    const sides = agentSockets();
    warmLive(request, true);
    warmLive(request, true);
    await settled();
    const askedAhead = posted.length;
    // Its minutes moved on meanwhile: the same conversation still.
    const live = await joinLive({ ...request, minutes: 1 }, on, true);
    await settled();

    expect({
      askedAhead,
      joined: live !== null && !("refused" in live),
      posted,
      openedWith: openedWith(sides[0]),
    }).toStrictEqual({
      askedAhead: 1,
      joined: true,
      posted: [{ action: "open", locale: "en", keepalive: false }],
      openedWith: "Opened 1.",
    });
    if (live !== null && !("refused" in live)) {
      await live.close();
    }
  });

  it("is taken once: the next conversation asks core anew", async () => {
    const { joinLive, warmLive } = await freshLive();
    const sides = agentSockets();
    warmLive(request, true);
    await settled();
    const first = await joinLive(request, on, true);
    if (first !== null && !("refused" in first)) {
      await first.close();
    }
    const second = await joinLive(request, on, true);
    await settled();

    expect({
      opens: posted.filter(({ action }) => action === "open").length,
      openedWith: sides.map(openedWith),
    }).toStrictEqual({ opens: 2, openedWith: ["Opened 1.", "Opened 2."] });
    if (second !== null && !("refused" in second)) {
      await second.close();
    }
  });

  it("is let go of, and core told, when the conversation joined is another: another language", async () => {
    const { joinLive, warmLive } = await freshLive();
    const sides = agentSockets();
    warmLive(request, true);
    await settled();
    const live = await joinLive({ ...request, locale: "nl" }, on, true);
    await settled();

    expect({
      posted,
      openedWith: openedWith(sides[0]),
    }).toStrictEqual({
      posted: [
        { action: "open", locale: "en", keepalive: false },
        { action: "close", pass: "pass-1", keepalive: true },
        { action: "open", locale: "nl", keepalive: false },
      ],
      openedWith: "Opened 2.",
    });
    if (live !== null && !("refused" in live)) {
      await live.close();
    }
  });

  it("is let go of once it is too old to take, and the conversation opens anew", async () => {
    const { joinLive, warmLive } = await freshLive();
    const sides = agentSockets();
    warmLive(request, true);
    await settled();
    await vi.advanceTimersByTimeAsync(50_000);
    const live = await joinLive(request, on, true);
    await settled();

    expect({
      posted: posted.map(({ action, pass }) =>
        pass === undefined ? action : `${action} ${pass}`
      ),
      openedWith: openedWith(sides[0]),
    }).toStrictEqual({
      posted: ["open", "close pass-1", "open"],
      openedWith: "Opened 2.",
    });
    if (live !== null && !("refused" in live)) {
      await live.close();
    }
  });

  it("is let go of before another conversation opens, though core still answers for it: never two at once", async () => {
    const answering = Promise.withResolvers<null>();
    core({ "open 1": answering.promise });
    const { joinLive, warmLive } = await freshLive();
    const sides = agentSockets();
    warmLive(request, true);
    await settled();
    // Another language, while core still opens the one asked ahead.
    const joining = joinLive({ ...request, locale: "nl" }, on, true);
    await settled();
    const whileAsked = posted.map(({ action }) => action);
    answering.resolve(null);
    const live = await joining;
    await settled();

    expect({
      whileAsked,
      posted: posted.map(({ action, pass }) =>
        pass === undefined ? action : `${action} ${pass}`
      ),
      openedWith: openedWith(sides[0]),
    }).toStrictEqual({
      whileAsked: ["open"],
      posted: ["open", "close pass-1", "open"],
      openedWith: "Opened 2.",
    });
    if (live !== null && !("refused" in live)) {
      await live.close();
    }
  });

  it("is let go of when the loop stops, and a conversation opened right after waits until core was told", async () => {
    const telling = Promise.withResolvers<null>();
    core({ "close 1": telling.promise });
    const { forgetWarmLive, joinLive, warmLive } = await freshLive();
    const sides = agentSockets();
    warmLive(request, true);
    await settled();
    // Paused, or taken over in another tab, and started again at once.
    forgetWarmLive();
    const joining = joinLive(request, on, true);
    await settled();
    const whileTold = posted.map(({ action }) => action);
    telling.resolve(null);
    const live = await joining;
    await settled();

    expect({
      whileTold,
      posted: posted.map(({ action }) => action),
      openedWith: openedWith(sides[0]),
    }).toStrictEqual({
      whileTold: ["open", "close"],
      posted: ["open", "close", "open"],
      openedWith: "Opened 2.",
    });
    if (live !== null && !("refused" in live)) {
      await live.close();
    }
  });

  it("is let go of as the page goes, core told, and never asked ahead again on that link", async () => {
    const { warmLive } = await freshLive();
    warmLive(request, true);
    await settled();
    window.dispatchEvent(new Event("pagehide"));
    await settled();
    warmLive({ ...request, locale: "nl" }, true);
    await settled();
    // Another link's is asked for as before.
    warmLive({ ...request, secret: "t".repeat(43) }, true);
    await settled();

    expect(posted).toStrictEqual([
      { action: "open", locale: "en", keepalive: false },
      { action: "close", pass: "pass-1", keepalive: true },
      { action: "open", locale: "en", keepalive: false },
    ]);
  });
});
