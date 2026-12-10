// @vitest-environment happy-dom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { agentSockets } from "./agent-socket.ts";
import type { AgentSide } from "./agent-socket.ts";
import type * as LiveModule from "./live.ts";
import type { Live, LiveHandlers } from "./live.ts";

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
// Each also leaves nothing behind, passed or failed: what it joined is
// closed and what it asked ahead let go of after it, its timers run out on
// its own clock, and nothing in it waits on real time.

// ElevenLabs's SDK, its audio worklets and live.ts's own modules, loaded cold
// once: fetched while this file loads, before any hook or test runs, so none of
// the time one is given goes to it, however busy the machine is. Each test's
// own copy of live.ts, loaded afresh, finds them built.
await Promise.all([
  import("./live.ts"),
  import("@elevenlabs/client"),
  import("@elevenlabs/client/worklets/rawAudioProcessor.js?url"),
  import("@elevenlabs/client/worklets/audioConcatProcessor.js?url"),
]);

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

/** live.ts as this test's page loaded it (`beforeEach`): nothing asked ahead yet. */
let page: typeof LiveModule;

/** The conversations this test's page joined: closed after it, however it ended. */
let joined: Live[] = [];

/** Joins as the loop does (live.ts `joinLive`), the conversation kept to close after the test. */
const joinLive = async (
  ...args: Parameters<typeof page.joinLive>
): ReturnType<typeof page.joinLive> => {
  const live = await page.joinLive(...args);
  if (live !== null && !("refused" in live)) {
    joined.push(live);
  }
  return live;
};

/** Lets what was started go on until it waits on nothing. */
const settled = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(0);
};

describe("a conversation's opening asked ahead", () => {
  // live.ts loaded afresh for each test, with all the SDK code it loads as
  // a conversation opens, before the test's clock starts: loading takes
  // real time (seconds on a loaded machine), and a test that timed out on
  // it went on unseen once it loaded, asking the next test's core.
  beforeEach(async () => {
    vi.resetModules();
    [page] = await Promise.all([
      import("./live.ts"),
      import("@elevenlabs/client"),
      import("@elevenlabs/client/worklets/rawAudioProcessor.js?url"),
      import("@elevenlabs/client/worklets/audioConcatProcessor.js?url"),
    ]);
    // Every clock live.ts reads, its 5 s watch for quiet included: none
    // runs on real time beside the test's.
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "Date",
        "performance",
      ],
    });
    core();
    heardBack.length = 0;
  });

  // Also after a test that failed: else what it left (a conversation still
  // on, an opening still held, each listening for the page to go) tells
  // the next test's core as its page goes.
  afterEach(async () => {
    const left = joined;
    joined = [];
    await Promise.all(
      left.map(async (live) => {
        await live.close();
      })
    );
    page.forgetWarmLive();
    await vi.runOnlyPendingTimersAsync();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks core once, though asked for twice, and the conversation joins with it without asking again", async () => {
    const sides = agentSockets();
    page.warmLive(request, true);
    page.warmLive(request, true);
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
  });

  it("is taken once: the next conversation asks core anew", async () => {
    const sides = agentSockets();
    page.warmLive(request, true);
    await settled();
    const first = await joinLive(request, on, true);
    if (first !== null && !("refused" in first)) {
      await first.close();
    }
    await joinLive(request, on, true);
    await settled();

    expect({
      opens: posted.filter(({ action }) => action === "open").length,
      openedWith: sides.map(openedWith),
    }).toStrictEqual({ opens: 2, openedWith: ["Opened 1.", "Opened 2."] });
  });

  it("is let go of, and core told, when the conversation joined is another: another language", async () => {
    const sides = agentSockets();
    page.warmLive(request, true);
    await settled();
    await joinLive({ ...request, locale: "nl" }, on, true);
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
  });

  it("is let go of once it is too old to take, and the conversation opens anew", async () => {
    const sides = agentSockets();
    page.warmLive(request, true);
    await settled();
    await vi.advanceTimersByTimeAsync(50_000);
    await joinLive(request, on, true);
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
  });

  it("is let go of before another conversation opens, though core still answers for it: never two at once", async () => {
    const answering = Promise.withResolvers<null>();
    core({ "open 1": answering.promise });
    const sides = agentSockets();
    page.warmLive(request, true);
    await settled();
    // Another language, while core still opens the one asked ahead.
    const joining = joinLive({ ...request, locale: "nl" }, on, true);
    await settled();
    const whileAsked = posted.map(({ action }) => action);
    answering.resolve(null);
    await joining;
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
  });

  it("is let go of when the loop stops, and a conversation opened right after waits until core was told", async () => {
    const telling = Promise.withResolvers<null>();
    core({ "close 1": telling.promise });
    const sides = agentSockets();
    page.warmLive(request, true);
    await settled();
    // Paused, or taken over in another tab, and started again at once.
    page.forgetWarmLive();
    const joining = joinLive(request, on, true);
    await settled();
    const whileTold = posted.map(({ action }) => action);
    telling.resolve(null);
    await joining;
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
  });

  it("is let go of as the page goes, core told, and never asked ahead again on that link", async () => {
    page.warmLive(request, true);
    await settled();
    window.dispatchEvent(new Event("pagehide"));
    await settled();
    page.warmLive({ ...request, locale: "nl" }, true);
    await settled();
    // Another link's is asked for as before.
    page.warmLive({ ...request, secret: "t".repeat(43) }, true);
    await settled();

    expect(posted).toStrictEqual([
      { action: "open", locale: "en", keepalive: false },
      { action: "close", pass: "pass-1", keepalive: true },
      { action: "open", locale: "en", keepalive: false },
    ]);
  });
});
