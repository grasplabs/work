// @vitest-environment happy-dom
import { authErrors } from "@grasp-os/shared/errors";
import { roleErrors } from "@grasp-os/shared/roles";
import type { CoreApi } from "@grasp-os/shared/rpc";
import { RpcSession, RpcTarget } from "capnweb";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import { markMade, showsMadeTip } from "../apps/made-tip.ts";
import { close as closeNotice, isClosed } from "../apps/test-data-closed.ts";
import { activeChat, setActiveChat } from "../chat/active-chat.ts";
import { slotOf } from "../chat/chat-subject.ts";
import { draftFor } from "../chat/composer/drafts.ts";
import { reconnectQuietMs } from "../chat/composer/reconnecting.ts";
import { closeBanner } from "../frame/closed-banners.ts";
import { keptOriginal, readOriginal } from "../home/home-originals.ts";
import { keptKey, keptLinesKey } from "../onboarding/kept.ts";
import { tabLink } from "../pages/tab-link.ts";
import { keepChatLink, pendingChatLink } from "../settings/chat-link.ts";
import { keepStill } from "../souls/kept-stills.ts";
import { coreStandIn, tabOn } from "../testing/test-core.ts";
import {
  CoreConnection,
  frameReadMs,
  heartbeatMs,
  heldPingMs,
  readWithin,
  shellStatus,
  signOut,
} from "./core-connection.ts";
import type { HostCheck, SessionEnded } from "./core-connection.ts";
import { changeFailureText } from "./core-dropped-error.ts";
import { CoreTimeoutError, timeoutMs, wait } from "./core.ts";

/** The socket's own words when it closes under what was on its way. */
const socketClosed = "Peer closed WebSocket: 1006";

// The tab's one connection to core (spec 11.2), shared by the shell and
// every App frame, with a stand-in for core: what each new connection
// says about who is signed in on it is all the tab learns. How it could
// go wrong, each tried below: frames opening connections of their own; a
// frame waiting for a reconnect giving up as the shell's calls do; a
// reconnect as someone else, or as nobody, handed to anyone, or leaving a
// frame running; a frame that joins after the end handed a stub; a
// connection that answers after the end handed out; one frame's stop
// keeping the others running; reconnects outside 1 to 30 s, or all at the
// same moment.

/**
 * Who a new connection says is signed in: a person (once `held` lets it
 * answer, if given), nobody, or core down.
 */
type Answer =
  | {
      userId: string;
      name?: string;
      held?: Promise<unknown>;
      /** Their session ended: core refuses to say who they are. */
      gone?: boolean;
      /** When their session runs out (ISO 8601), as core says. */
      expiresAt?: string;
    }
  | "nobody"
  | "down";

/** A stand-in connection to core, and what happened to it. */
interface Fake {
  readonly answer: Answer;
  disposed: boolean;
  /** Whether the page let go of the person's session on it. */
  sessionDisposed: boolean;
  /** Breaks it, as a dropped socket does. */
  break: () => void;
  /** Breaks it as core does once the session ended before its time (close code 4401). */
  endSession: () => void;
  /** Breaks it as core does once the session ran its length (close code 4410). */
  expireSession: () => void;
  /** Stops it answering anything, without saying so, as a socket the network died under. */
  silence: () => void;
  /** Answers every ping it held back since, as a socket that recovers. */
  speak: () => void;
  /** Can't be asked for a ping at all: asking throws, as calling what isn't there does. */
  losePing: () => void;
  readonly session: object;
}

/**
 * A tab on a stand-in core: `answers` says who each new connection finds
 * signed in, in turn, the last for every connection after. With
 * `pageEvents`, it hears the document's own events, and reads whether it
 * is shown from the document, in place of `page`. `onReload` is told the
 * moment the page would load again, where a browser stops running it.
 */
const tab = (
  answers: Answer[],
  {
    pageEvents = false,
    onReload,
  }: { pageEvents?: boolean; onReload?: () => void } = {}
) => {
  /**
   * Whether the tab is in front, what a fresh request to core finds, and
   * how long core takes to say it.
   */
  const page: { visible: boolean; host: HostCheck; hostTakesMs: number } = {
    visible: true,
    host: "answers",
    hostTakesMs: 0,
  };
  const opened: Fake[] = [];
  /**
   * The page's clock, as a browser's (`performance.now()`): milliseconds
   * since the tab loaded, never the time of day, which the test's clock
   * moves on as the fake timers run.
   */
  const loadedAt = Date.now();
  const sinceLoad = (): number => Date.now() - loadedAt;
  /** How core closed each stand-in connection as its session ended. */
  const closedAs = new WeakMap<object, "signed-out" | "expired">();
  const ended: string[] = [];
  /** What the tab asked core, by name, on any connection. */
  const asked: string[] = [];
  let back: (() => void) | undefined;
  let offline: (() => void) | undefined;
  const core = new CoreConnection({
    onSessionEnded: () => {
      ended.push("page reloads");
      onReload?.();
    },
    connect: () => {
      const answer = answers[Math.min(opened.length, answers.length - 1)];
      if (answer === undefined) {
        throw new Error("No answer scripted.");
      }
      let broken: ((error: unknown) => void) | undefined;
      let silent = false;
      const held: (() => void)[] = [];
      const session = {
        [Symbol.dispose]: () => {
          // oxlint-disable-next-line no-use-before-define -- set below, before anyone lets go of it
          fake.sessionDisposed = true;
        },
        whoami: async () => {
          asked.push("whoami");
          if (typeof answer !== "object") {
            return await Promise.resolve({});
          }
          // As it is when asked: a test may rename the person meanwhile.
          const { userId, name, gone, expiresAt } = answer;
          if (gone === true) {
            throw authErrors.create("auth.unauthenticated");
          }
          return await Promise.resolve({
            userId,
            ...(name === undefined ? {} : { name }),
            ...(expiresAt === undefined ? {} : { expiresAt }),
          });
        },
      };
      const fake: Fake = {
        answer,
        disposed: false,
        sessionDisposed: false,
        break: () => {
          broken?.(new Error(socketClosed));
        },
        endSession: () => {
          // oxlint-disable-next-line no-use-before-define -- set below, before anyone ends it
          closedAs.set(stub, "signed-out");
          broken?.(new Error(socketClosed));
        },
        expireSession: () => {
          // oxlint-disable-next-line no-use-before-define -- set below, before anyone ends it
          closedAs.set(stub, "expired");
          broken?.(new Error(socketClosed));
        },
        silence: () => {
          silent = true;
        },
        speak: () => {
          silent = false;
          for (const pong of held.splice(0)) {
            pong();
          }
        },
        losePing: () => {
          // oxlint-disable-next-line no-use-before-define -- set below, before anyone loses it
          Reflect.deleteProperty(standIn, "ping");
        },
        session,
      };
      opened.push(fake);
      const { api: stub, standIn } = coreStandIn({
        authenticate: async () => {
          await (typeof answer === "object" ? answer.held : undefined);
          if (answer === "down") {
            throw new Error("The socket closed.");
          }
          if (answer === "nobody") {
            throw authErrors.create("auth.unauthenticated");
          }
          return session;
        },
        ping: async () => {
          asked.push("ping");
          if (silent) {
            const later = Promise.withResolvers<string>();
            held.push(() => {
              later.resolve("pong");
            });
            return await later.promise;
          }
          return await Promise.resolve("pong");
        },
        signInOptions: async () => {
          asked.push("signInOptions");
          return await Promise.resolve([]);
        },
        guestSignIn: async () => await Promise.resolve(true),
        onRpcBroken: (onBroken: (error: unknown) => void) => {
          broken = onBroken;
        },
        [Symbol.dispose]: () => {
          fake.disposed = true;
        },
      });
      return stub;
    },
    ...(pageEvents
      ? {
          clock: {
            now: sinceLoad,
            visible: () => document.visibilityState === "visible",
          },
        }
      : {
          watchPage: (onBack: () => void, onOffline: () => void) => {
            back = onBack;
            offline = onOffline;
          },
          clock: { now: sinceLoad, visible: () => page.visible },
        }),
    endedAs: (api) => closedAs.get(api),
    checkHost: async () => {
      const said = Promise.withResolvers<HostCheck>();
      setTimeout(() => {
        said.resolve(page.host);
      }, page.hostTakesMs);
      return await said.promise;
    },
  });
  return {
    core,
    page,
    opened,
    ended,
    asked,
    comeBack: () => {
      back?.();
    },
    goOffline: () => {
      offline?.();
    },
  };
};

/** A frame on `core`: what it was told of the session ending. */
const frameOn = (core: CoreConnection) => {
  const told: SessionEnded[] = [];
  const joined = tabLink(core, (why) => {
    told.push(why);
  });
  return { ...joined, told };
};

/** The code `promise` is refused with. */
const refusal = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
    return "answered";
  } catch (error) {
    return authErrors.codeOf(error) ?? error;
  }
};

const one = { userId: "one" };
const two = { userId: "two" };

/**
 * What `userId` typed and didn't send in this browser: a chat's draft, and
 * a half-done setup with the message they wrote and its steps' lines.
 */
const typedBy = (userId: string): void => {
  localStorage.setItem(
    `grasp.chat.draft.${userId}.chat-1`,
    JSON.stringify({ text: "Who owes us?", mentions: [] })
  );
  localStorage.setItem(
    keptKey(userId),
    JSON.stringify({ reached: 3, message: "Hi all, ..." })
  );
  localStorage.setItem(keptLinesKey(userId), JSON.stringify({}));
};

/** What this browser still keeps of what `userId` typed. */
const typedOf = (userId: string) => ({
  draft: draftFor(userId, "chat-1", "chat").text,
  setup: localStorage.getItem(keptKey(userId)) !== null,
  lines: localStorage.getItem(keptLinesKey(userId)) !== null,
});

const allTyped = { draft: "Who owes us?", setup: true, lines: true };
const noneTyped = { draft: "", setup: false, lines: false };

/**
 * What a person leaves open in this tab besides what they typed: a chat,
 * an App they just made and a notice they closed in another, the picture
 * of a Soul, and, for a sign-in under way, a chat link.
 */
const leftOpen = (): void => {
  setActiveChat("their-chat", "chat");
  markMade("invoice-desk");
  closeNotice("invoice-desk", "emptied-1");
  keepStill("cloud-mint", "data:image/png;base64,", true);
  keepChatLink("their-chat-link-secret");
};

/** What of `leftOpen` this tab still holds. */
const stillOpen = () => ({
  chat: activeChat() !== undefined,
  madeTip: showsMadeTip("invoice-desk"),
  noticeClosed: isClosed("invoice-desk", "emptied-1"),
  stills: Object.keys(localStorage).some((key) => key.includes("cloud-mint")),
  chatLink: pendingChatLink() !== undefined,
});

const noneOpen = {
  chat: false,
  madeTip: false,
  noticeClosed: false,
  stills: false,
  chatLink: false,
};

/** What the document says of whether the tab is shown, saying nothing of it. */
const shownAs = (state: DocumentVisibilityState): void => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
};

describe("the tab's one connection to core", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("serves the shell and every App frame over one connection", async () => {
    const { core, opened } = tab([one]);
    const shell = await core.session();
    const first = frameOn(core);
    const second = frameOn(core);

    const seen = [await first.link.session(), await second.link.session()];
    expect(seen).toStrictEqual([shell, shell]);

    // A frame that leaves takes nothing from the others.
    first.leave();
    await expect(second.link.session()).resolves.toBe(shell);
    expect(opened.map(({ disposed }) => disposed)).toStrictEqual([false]);
  });

  it("lets a frame wait out a reconnect as long as it takes, while the shell's call gives up in its seconds", async () => {
    // Each pause its whole ceiling. The shell's call cuts the first (1 s)
    // short; the four after it (2, 4, 8 and 16 s) keep core out for 30 s,
    // longer than the shell waits. Drawn at random, they could add up to
    // less than its five seconds.
    vi.spyOn(Math, "random").mockReturnValue(1);
    const { core, opened } = tab([one, "down", "down", "down", "down", one]);
    const before = await core.session();
    const frame = frameOn(core);
    opened[0]?.break();

    const shell = refusal(core.session());
    const waiting = frame.link.session();
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(shell).resolves.toBeInstanceOf(CoreTimeoutError);

    // Core comes back after several attempts, half a minute on.
    await vi.advanceTimersByTimeAsync(60_000);
    const after = await waiting;
    expect(after).not.toBe(before);
    expect({ after, told: frame.told }).toStrictEqual({
      after: opened.at(-1)?.session,
      told: [],
    });
  });

  it("sends nothing a frame asked for once it left, when core is back", async () => {
    const { core, opened } = tab([one, "down", one]);
    await core.session();
    const frame = frameOn(core);
    opened[0]?.break();
    const sent: string[] = [];
    const opening = refusal(
      frame.link.retrying(async () => {
        sent.push("open");
        return await Promise.resolve("opened");
      })
    );

    frame.leave();
    await vi.advanceTimersByTimeAsync(60_000);
    expect({
      refused: (await opening) instanceof Error,
      sent,
    }).toStrictEqual({ refused: true, sent: [] });
    // The connection stays, for the tab's other frames and its shell.
    await expect(core.session()).resolves.toBe(opened.at(-1)?.session);
  });

  it.each([
    { found: two, why: "principal-changed", code: "auth.principal_changed" },
    { found: "nobody", why: "signed-out", code: "auth.unauthenticated" },
  ] as const)(
    "stops every frame before the page reloads when a reconnect finds $why, hands the connection to nobody, and forgets what the person kept here",
    async ({ found, why, code }) => {
      const { core, opened, ended } = tab([one, found]);
      await core.session();
      const first = frameOn(core);
      const second = frameOn(core);
      setActiveChat("their-chat", "chat");
      setActiveChat("their-app-chat", slotOf({ kind: "app", id: "invoices" }));
      keepChatLink("their-chat-link-secret");
      const draft = "grasp.chat.draft.one.chat-1";
      localStorage.setItem(draft, JSON.stringify({ text: "Who owes us?" }));
      // Into the same record as the page's reload, so the order is seen.
      const listening = core.onEnded(() => {
        ended.push("frame stopped");
      });
      opened[0]?.break();
      const waiting = refusal(first.link.session());
      await vi.advanceTimersByTimeAsync(1000);

      expect({
        told: [first.told, second.told],
        order: ended,
        disposed: opened[1]?.disposed,
        waiting: await waiting,
        chats: [
          activeChat(),
          activeChat(slotOf({ kind: "app", id: "invoices" })),
        ],
        chatLink: pendingChatLink(),
        draft: localStorage.getItem(draft),
      }).toStrictEqual({
        told: [[why], [why]],
        order: ["frame stopped", "page reloads"],
        disposed: true,
        waiting: code,
        chats: [undefined, undefined],
        chatLink: undefined,
        draft: null,
      });

      // Nobody gets a stub after the end, a frame that joins late neither.
      const late = frameOn(core);
      expect({
        frame: await refusal(late.link.session()),
        shell: await refusal(core.api()),
        told: late.told,
      }).toStrictEqual({ frame: code, shell: code, told: [] });
      listening();
    }
  );

  it("reads what the person didn't send from storage as they come in, not again on each new connection, as another tab may show it still", async () => {
    // Nothing anyone can have back: reading storage lets it go.
    const unsent = "grasp.chat.unsent.one.chat-1.key-1";
    localStorage.setItem(unsent, "before");
    const { core, opened } = tab([one, one]);
    await core.session();
    const cameIn = localStorage.getItem(unsent);
    localStorage.setItem(unsent, "since");
    opened[0]?.break();
    const again = core.session();
    await vi.advanceTimersByTimeAsync(1000);
    await again;

    expect({
      connections: opened.length,
      cameIn,
      again: localStorage.getItem(unsent),
    }).toStrictEqual({ connections: 2, cameIn: null, again: "since" });
  });

  it("ends for every frame once the browser's session turns out to be someone else's", async () => {
    const { core, opened, ended } = tab([one]);
    await core.session();
    const first = frameOn(core);
    const second = frameOn(core);
    const gone = frameOn(core);
    gone.leave();

    core.end("principal-changed");

    expect({
      told: [first.told, second.told, gone.told],
      ended,
      disposed: opened[0]?.disposed,
      session: await refusal(second.link.session()),
    }).toStrictEqual({
      told: [["principal-changed"], ["principal-changed"], []],
      ended: ["page reloads"],
      disposed: true,
      session: "auth.principal_changed",
    });

    // Once only: ending again tells nobody twice.
    core.end("principal-changed");
    expect({ told: first.told, ended }).toStrictEqual({
      told: ["principal-changed"],
      ended: ["page reloads"],
    });
  });

  it("stops every frame when the person signs out, and forgets the chat link they opened in the tab, what they typed and didn't send and the chats, Souls and apps they pinned, and the banners they closed, so whoever signs in next isn't offered either", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => await Promise.resolve(new Response("{}")))
    );
    const { core, ended } = tab([one]);
    await core.session();
    const frame = frameOn(core);
    keepChatLink("their-chat-link-secret");
    const draft = "grasp.chat.draft.one.chat-1";
    localStorage.setItem(draft, JSON.stringify({ text: "Who owes us?" }));
    const pins = "grasp.chat.pins:one";
    localStorage.setItem(pins, JSON.stringify(["chat-1"]));
    const soulPins = "grasp.soul.pins:one";
    localStorage.setItem(soulPins, JSON.stringify(["tm_1"]));
    const appPins = "grasp.apps.pins:one";
    localStorage.setItem(appPins, JSON.stringify(["app-1"]));
    closeBanner("agreements");
    const banners = "grasp.banners.closed";
    const kept = pendingChatLink();

    await signOut(core);
    await vi.advanceTimersByTimeAsync(0);

    expect({
      kept,
      banners: localStorage.getItem(banners),
      after: pendingChatLink(),
      draft: localStorage.getItem(draft),
      pins: localStorage.getItem(pins),
      soulPins: localStorage.getItem(soulPins),
      appPins: localStorage.getItem(appPins),
    }).toStrictEqual({
      kept: "their-chat-link-secret",
      banners: "[]",
      after: undefined,
      draft: null,
      pins: null,
      soulPins: null,
      appPins: null,
    });
    expect(frame.told).toStrictEqual(["signed-out"]);
    expect(ended).toStrictEqual(["page reloads"]);
    await expect(refusal(frame.link.session())).resolves.toBe(
      "auth.unauthenticated"
    );
  });

  it("forgets the setup an admin left half done, with the message they wrote to their employees and its steps' lines, when they sign out, and an earlier account's as they signed in", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => await Promise.resolve(new Response("{}")))
    );
    const draft = JSON.stringify({ reached: 3, message: "Hi all, ..." });
    localStorage.setItem(keptKey("an-earlier-account"), draft);
    const { core } = tab([one]);
    await core.session();
    const earlier = localStorage.getItem(keptKey("an-earlier-account"));
    typedBy("one");
    localStorage.setItem("grasp.voice.on", "off");

    await signOut(core);
    await vi.advanceTimersByTimeAsync(0);

    expect({
      earlier,
      theirs: typedOf("one"),
      // What isn't anyone's words stays.
      voice: localStorage.getItem("grasp.voice.on"),
    }).toStrictEqual({ earlier: null, theirs: noneTyped, voice: "off" });
  });

  it("stops every frame and ends the page the moment core closes the connection as signed out, connecting no more, and forgets what the person typed and didn't send and everything they left open, as signing out here does", async () => {
    const { core, opened, ended } = tab([one]);
    await core.session();
    const frame = frameOn(core);
    typedBy("one");
    leftOpen();
    const mail = { text: "Can you meet on Tuesday?", truncated: false };
    const home = tabOn({
      home: { originalEmail: async () => await Promise.resolve(mail) },
    });
    const read = await readOriginal(home, "brief:1", "state-1");

    // Signed out on another device, or removed: core closes the connection.
    opened[0]?.endSession();
    await vi.advanceTimersByTimeAsync(0);

    expect({
      mail: [read, keptOriginal(home, "brief:1", "state-1")],
      told: frame.told,
      ended,
      opened: opened.length,
      typed: typedOf("one"),
      open: stillOpen(),
    }).toStrictEqual({
      mail: [mail, undefined],
      told: ["signed-out"],
      ended: ["page reloads"],
      opened: 1,
      typed: noneTyped,
      open: noneOpen,
    });
    await expect(refusal(core.session())).resolves.toBe("auth.unauthenticated");
  });

  it("keeps what the person typed and didn't send when core closes the connection as their session ran out, for them to find once signed in again, and forgets the rest", async () => {
    const { core, opened, ended } = tab([one]);
    await core.session();
    const frame = frameOn(core);
    typedBy("one");
    leftOpen();

    opened[0]?.expireSession();
    await vi.advanceTimersByTimeAsync(0);
    const after = {
      told: [...frame.told],
      ended: [...ended],
      open: stillOpen(),
    };
    // They sign in again: the page loads anew, on a connection as them.
    const again = tab([one]);
    await again.core.session();

    expect({ after, typed: typedOf("one") }).toStrictEqual({
      after: {
        told: ["expired"],
        ended: ["page reloads"],
        open: noneOpen,
      },
      typed: allTyped,
    });
  });

  it.each([
    // The laptop slept through the session's end, and well past it.
    { away: "past its end", awayMs: 13 * 3_600_000, why: "expired" },
    // Ended elsewhere before its time.
    { away: "before its end", awayMs: 3_600_000, why: "signed-out" },
    // Just past it: the browser's clock may run ahead of core's, so the
    // page can't be sure it ran out, and takes the safe side.
    {
      away: "a minute past its end",
      awayMs: 12 * 3_600_000 + 60_000,
      why: "signed-out",
    },
  ] as const)(
    "when a connection made again after the tab was away $away finds the session gone, takes it as $why",
    async ({ awayMs, why }) => {
      vi.setSystemTime(new Date("2026-12-01T08:00:00.000Z"));
      const { core, page, opened, ended, comeBack } = tab([
        { userId: "one", expiresAt: "2026-12-01T20:00:00.000Z" },
        { userId: "one", gone: true },
      ]);
      await core.session();
      vi.spyOn(Math, "random").mockReturnValue(1);
      const frame = frameOn(core);
      typedBy("one");
      page.visible = false;
      opened[0]?.break();
      await vi.advanceTimersByTimeAsync(awayMs);

      page.visible = true;
      comeBack();
      await vi.advanceTimersByTimeAsync(0);

      expect({ told: frame.told, ended, typed: typedOf("one") }).toStrictEqual({
        told: [why],
        ended: ["page reloads"],
        typed: why === "expired" ? allTyped : noneTyped,
      });
    }
  );

  it("forgets what the last person left open as a page's first connection finds nobody signed in, wherever they then sign in, but keeps the links a sign-in under way needs, and what was typed for its own person", async () => {
    typedBy("one");
    leftOpen();
    const { core } = tab(["nobody"]);

    await refusal(core.session());

    expect({ open: stillOpen(), typed: typedOf("one") }).toStrictEqual({
      open: { ...noneOpen, chatLink: true },
      typed: allTyped,
    });
  });

  it.each([
    // Its session ran out just then: the sign-out's own deletion can close
    // the connection so.
    { close: "expireSession" },
    // A tab still knowing one, while two signed in elsewhere on the
    // browser and typed: two's session ends, and the tab hears of it.
    { close: "endSession" },
  ] as const)(
    "forgets everyone's typed text, written before or while Sign out is on its way, once the page ends under it ($close)",
    async ({ close }) => {
      const answered = Promise.withResolvers<Response>();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => await answered.promise)
      );
      const atReload: unknown[] = [];
      const { core, opened } = tab([one], {
        onReload: () => {
          atReload.push({ one: typedOf("one"), two: typedOf("two") });
        },
      });
      await core.session();
      typedBy("one");

      const signingOut = signOut(core);
      // A timer, an effect or another tab writes while core is asked.
      typedBy("one");
      typedBy("two");
      opened[0]?.[close]();
      await vi.advanceTimersByTimeAsync(0);
      const reloadedWith = [...atReload];
      answered.resolve(new Response("{}"));
      await signingOut;

      expect(reloadedWith).toStrictEqual([{ one: noneTyped, two: noneTyped }]);
    }
  );

  it("keeps the person's typed text, and the page, when Sign out fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => await Promise.resolve(new Response("", { status: 503 }))
      )
    );
    const { core, ended } = tab([one]);
    await core.session();
    typedBy("one");

    const refused = await signOut(core)
      .then(() => "signed out")
      .catch((error: unknown) => (error instanceof Error ? error.message : ""));
    await vi.advanceTimersByTimeAsync(0);

    expect({ refused, ended, one: typedOf("one") }).toStrictEqual({
      refused: "Signing out failed (503).",
      ended: [],
      one: allTyped,
    });
  });

  it("forgets only the typed text of the person whose session ended, never someone else's who signed in on the browser meanwhile", async () => {
    // A tab frozen in the background; its person's session is revoked,
    // someone else signs in in another tab and types; then it wakes to
    // core's late close.
    const { core, opened } = tab([one]);
    await core.session();
    typedBy("one");
    typedBy("two");

    opened[0]?.endSession();
    await vi.advanceTimersByTimeAsync(0);

    expect({ one: typedOf("one"), two: typedOf("two") }).toStrictEqual({
      one: noneTyped,
      two: allTyped,
    });
  });

  it("reads a session found gone by the end of the session the person was last connected on, not their first", async () => {
    vi.setSystemTime(new Date("2026-12-01T08:00:00.000Z"));
    const { core, page, opened, comeBack } = tab([
      { userId: "one", expiresAt: "2026-12-01T20:00:00.000Z" },
      // Signed in again meanwhile, on a session that ends a day later.
      { userId: "one", expiresAt: "2026-12-02T20:00:00.000Z" },
      { userId: "one", gone: true },
    ]);
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(0);
    opened[0]?.break();
    await vi.advanceTimersByTimeAsync(1000);
    await core.session();
    typedBy("one");
    vi.spyOn(Math, "random").mockReturnValue(1);

    // Away past the first session's end, before the second's: revoked.
    page.visible = false;
    opened[1]?.break();
    await vi.advanceTimersByTimeAsync(13 * 3_600_000);
    page.visible = true;
    comeBack();
    await vi.advanceTimersByTimeAsync(0);

    expect({ opened: opened.length, typed: typedOf("one") }).toStrictEqual({
      opened: 3,
      typed: noneTyped,
    });
  });

  it("keeps the typed text of whoever is signed in now when a tab left in the background finds someone else signed in", async () => {
    const { core, opened, comeBack } = tab([one, two]);
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(0);
    typedBy("one");
    typedBy("two");

    opened[0]?.break();
    comeBack();
    await vi.advanceTimersByTimeAsync(1000);

    expect({ one: typedOf("one"), two: typedOf("two") }).toStrictEqual({
      one: noneTyped,
      two: allTyped,
    });
  });

  it("keeps only the typed text of whoever signs in, so what someone else left on the browser, its page opened anew, stays for nobody else", async () => {
    typedBy("one");
    typedBy("two");
    const { core } = tab([two]);

    await core.session();

    expect({ one: typedOf("one"), two: typedOf("two") }).toStrictEqual({
      one: noneTyped,
      two: allTyped,
    });
  });

  it("tells every frame, and still reloads, when stopping one of them throws", async () => {
    const { core, ended } = tab([one]);
    await core.session();
    tabLink(core, () => {
      throw new Error("The frame was gone already.");
    });
    const after = frameOn(core);

    expect(() => {
      core.end("signed-out");
    }).toThrow(AggregateError);
    await vi.advanceTimersByTimeAsync(0);
    expect(after.told).toStrictEqual(["signed-out"]);
    expect(ended).toStrictEqual(["page reloads"]);
  });

  it("lets go of the session core handed out when it then won't say who it is for, and counts nobody signed in", async () => {
    const { core, opened } = tab([{ userId: "one", gone: true }]);

    const refused = await refusal(core.session());

    expect({
      refused,
      sessionDisposed: opened[0]?.sessionDisposed,
    }).toStrictEqual({
      refused: "auth.unauthenticated",
      sessionDisposed: true,
    });
  });

  it("lets go of a connection that answers after the session ended", async () => {
    const held = Promise.withResolvers<boolean>();
    const { core, opened } = tab([one, { ...one, held: held.promise }]);
    await core.session();
    const frame = frameOn(core);
    opened[0]?.break();
    // The reconnect is under way when the page ends the session.
    await vi.advanceTimersByTimeAsync(1000);
    expect(opened).toHaveLength(2);
    const waiting = refusal(frame.link.session());
    core.end("signed-out");
    held.resolve(true);
    await vi.advanceTimersByTimeAsync(60_000);

    await expect(waiting).resolves.toBe("auth.unauthenticated");
    expect(opened[1]?.disposed).toBeTruthy();
    expect(opened).toHaveLength(2);
  });

  it("waits up to a ceiling that doubles from 1 s to 30 s between reconnects, with full jitter", async () => {
    const { core, opened } = tab([one, "down"]);
    await core.session();
    const random = vi.spyOn(Math, "random").mockReturnValue(1);
    opened[0]?.break();
    const attempts: number[] = [];
    const start = Date.now();
    for (let second = 0; second <= 120; second += 1) {
      const before = opened.length;
      // oxlint-disable-next-line no-await-in-loop -- one second at a time
      await vi.advanceTimersByTimeAsync(1000);
      if (opened.length > before) {
        attempts.push((Date.now() - start) / 1000);
      }
    }
    expect(attempts.slice(0, 7)).toStrictEqual([1, 3, 7, 15, 31, 61, 91]);

    // Jittered: anywhere from no wait up to the ceiling, here half of it.
    random.mockReturnValue(0.5);
    await vi.advanceTimersByTimeAsync(30_000);
    const now = opened.length;
    await vi.advanceTimersByTimeAsync(45_000);
    expect(opened).toHaveLength(now + 3);
  });

  it("tries at once when someone asks for core, instead of waiting out its pause", async () => {
    const { core, opened } = tab([one, "down", "down", one]);
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(1);
    opened[0]?.break();
    // Two failed attempts in: the next pause is 4 s.
    await vi.advanceTimersByTimeAsync(3000);
    expect(opened).toHaveLength(3);

    // Asked twice at once: one attempt, which both get.
    const asked = [core.session(), core.session()];
    await vi.advanceTimersByTimeAsync(0);
    expect(opened).toHaveLength(4);
    await expect(Promise.all(asked)).resolves.toStrictEqual([
      opened[3]?.session,
      opened[3]?.session,
    ]);
  });

  it("says whether core can be reached as it finds out: checking, reachable, unreachable while it tries again, reachable once back", async () => {
    const { core, opened } = tab([one, "down", one]);
    const seen: string[] = [core.reach];
    core.watchReach(() => {
      seen.push(core.reach);
    });
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(1);
    opened[0]?.break();
    // The first try after the drop fails; the one after its pause answers.
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2000);
    await core.session();

    expect(seen).toStrictEqual([
      "checking",
      "reachable",
      "unreachable",
      "checking",
      "unreachable",
      "checking",
      "reachable",
    ]);
  });

  it("connects again by itself when core's end of an idle connection is cut, back before the chat would say it is reconnecting, and the next call answers there", async () => {
    const { core, opened, ended } = tab([one, one]);
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(1);
    const seen: string[] = [];
    core.watchReach(() => {
      seen.push(core.reach);
    });

    opened[0]?.break();
    await vi.advanceTimersByTimeAsync(reconnectQuietMs - 1);

    expect({ connections: opened.length, seen, ended }).toStrictEqual({
      connections: 2,
      seen: ["unreachable", "checking", "reachable"],
      ended: [],
    });
    await expect(core.session()).resolves.toBe(opened[1]?.session);
  });

  it("finds a connection that died without saying so within seconds while something depends on it, and asks nothing once nothing does", async () => {
    const { core, opened, asked } = tab([one, one]);
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(0);
    const pings = () => asked.filter((name) => name === "ping").length;
    const letGo = core.keepAlive();
    // Asked at once, then every 2.5 s, while it answers.
    await vi.advanceTimersByTimeAsync(5000);
    const answering = { pings: pings(), reach: core.reach };

    // The network dies under it: nothing answers, nothing closes.
    opened[0]?.silence();
    await vi.advanceTimersByTimeAsync(heartbeatMs + 5000 + 250);
    const noticed = opened[0]?.disposed;
    await vi.advanceTimersByTimeAsync(1);
    // Connected again, and still kept alive on the new connection.
    const again = { opened: opened.length, reach: core.reach };

    letGo();
    const before = pings();
    await vi.advanceTimersByTimeAsync(60_000);

    expect({
      answering,
      noticed,
      again,
      afterLettingGo: pings() - before,
    }).toStrictEqual({
      answering: { pings: 3, reach: "reachable" },
      noticed: true,
      again: { opened: 2, reach: "reachable" },
      afterLettingGo: 0,
    });
  });

  it("lets no frozen or hidden tab, nor core too busy to answer, look like a dead socket, and lets go of one that is", async () => {
    const { core, page, opened } = tab([one, one]);
    await core.session();
    const letGo = core.keepAlive();
    await vi.advanceTimersByTimeAsync(0);
    opened[0]?.silence();
    // The page stands still for a minute (a frozen tab, a stalled
    // machine): no time passes for it, however long the clock jumps.
    for (let stall = 0; stall < 10; stall += 1) {
      vi.setSystemTime(Date.now() + 60_000);
      // oxlint-disable-next-line no-await-in-loop -- one stall after another
      await vi.advanceTimersByTimeAsync(250);
    }
    const frozen = opened[0]?.disposed;
    // In the back: nothing counts.
    page.visible = false;
    await vi.advanceTimersByTimeAsync(60_000);
    const hidden = opened[0]?.disposed;
    // In front, its ping unanswered, but core doesn't answer a fresh
    // request either: busy, not dead.
    page.visible = true;
    page.host = "busy";
    await vi.advanceTimersByTimeAsync(20_000);
    const busy = opened[0]?.disposed;
    // Core answers a fresh request while the socket says nothing: dead.
    page.host = "answers";
    await vi.advanceTimersByTimeAsync(heartbeatMs + 5000 + 250);
    letGo();

    expect({ frozen, hidden, busy, dead: opened[0]?.disposed }).toStrictEqual({
      frozen: false,
      hidden: false,
      busy: false,
      dead: true,
    });
  });

  it("keeps a socket whose ping answers late, while core is asked over HTTP", async () => {
    const { core, page, opened } = tab([one, one]);
    await core.session();
    const letGo = core.keepAlive();
    await vi.advanceTimersByTimeAsync(0);
    opened[0]?.silence();
    page.hostTakesMs = 3000;
    // The next ping (at 2.5 s) waits out its 5 s; core is asked, and takes
    // 3 s; the socket recovers meanwhile.
    await vi.advanceTimersByTimeAsync(heartbeatMs + 5000 + 250 + 1000);
    opened[0]?.speak();
    await vi.advanceTimersByTimeAsync(3000);
    const kept = opened[0]?.disposed;
    letGo();

    expect({ kept, opened: opened.length }).toStrictEqual({
      kept: false,
      opened: 1,
    });
  });

  it("lets no ping that waits behind a large message let a working connection go, yet lets go of one that died under it", async () => {
    const { core, opened } = tab([one, one]);
    await core.session();
    const letGo = core.keepAlive();
    await vi.advanceTimersByTimeAsync(0);
    // A file goes out: the socket answers nothing until it has.
    const uploading = core.holdHeartbeat();
    opened[0]?.silence();
    await vi.advanceTimersByTimeAsync(60_000);
    const slowUpload = opened[0]?.disposed;
    // It never answers: the socket died under the upload.
    await vi.advanceTimersByTimeAsync(heldPingMs);
    const died = opened[0]?.disposed;
    uploading();
    letGo();

    expect({ slowUpload, died }).toStrictEqual({
      slowUpload: false,
      died: true,
    });
  });

  it("lets go of the connection at once when the browser goes offline, and connects again as it comes back online", async () => {
    const { core, opened, goOffline, comeBack } = tab([one, "down", one]);
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(1);

    goOffline();
    // The first try after it fails, as nothing connects offline.
    await vi.advanceTimersByTimeAsync(1000);
    const offline = { disposed: opened[0]?.disposed, reach: core.reach };
    // Online again: it tries at once, not after its next pause.
    comeBack();
    await vi.advanceTimersByTimeAsync(0);

    expect({ offline, opened: opened.length, reach: core.reach }).toStrictEqual(
      {
        offline: { disposed: true, reach: "unreachable" },
        opened: 3,
        reach: "reachable",
      }
    );
  });

  it("lets go of a connection it can't even ask whether it still answers as the page comes back, and connects again, with nothing left unhandled", async () => {
    const { core, opened, comeBack } = tab([one]);
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(1);
    const unhandled: unknown[] = [];
    const note = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", note);
    onTestFinished(() => {
      process.off("unhandledRejection", note);
    });
    opened[0]?.losePing();

    comeBack();
    await vi.advanceTimersByTimeAsync(0);
    const lookedAt = { disposed: opened[0]?.disposed, reach: core.reach };
    // Connected again after its first pause.
    await vi.advanceTimersByTimeAsync(1000);

    expect({
      lookedAt,
      opened: opened.length,
      reach: core.reach,
      unhandled,
    }).toStrictEqual({
      lookedAt: { disposed: true, reach: "unreachable" },
      opened: 2,
      reach: "reachable",
      unhandled: [],
    });
    await expect(core.session()).resolves.toBe(opened[1]?.session);
  });

  it("tries at once when the page comes back, once per pause however often it does", async () => {
    const { core, opened, comeBack } = tab([one, "down", "down", one]);
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(1);
    opened[0]?.break();
    await vi.advanceTimersByTimeAsync(1000);
    // The next pause is 2 s.
    expect(opened).toHaveLength(2);
    const frame = frameOn(core);
    const waiting = frame.link.session();

    // Back several times at once: one attempt, then the next pause (4 s).
    for (let times = 0; times < 5; times += 1) {
      comeBack();
    }
    await vi.advanceTimersByTimeAsync(3999);
    expect(opened).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    await expect(waiting).resolves.toBe(opened[3]?.session);
  });

  it("asks again at a jittered moment when a frame's call fails in a way that may pass", async () => {
    const { core } = tab([one]);
    await core.session();
    const frame = frameOn(core);
    const random = vi.spyOn(Math, "random");
    const asked = async (draw: number): Promise<number[]> => {
      random.mockReturnValue(draw);
      const at: number[] = [];
      const start = Date.now();
      await refusal(
        frame.link.retrying(async () => {
          at.push(Date.now() - start);
          await Promise.resolve();
          if (at.length === 1) {
            throw new Error("The connection broke.");
          }
        })
      );
      return at;
    };

    const early = asked(0);
    await vi.advanceTimersByTimeAsync(1000);
    const late = asked(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect({ early: await early, late: await late }).toStrictEqual({
      early: [0, 500],
      late: [0, 1000],
    });
  });

  it("lets no call given up on already cut a reconnect pause short", async () => {
    const { core, opened } = tab([one, "down", one]);
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(1);
    opened[0]?.break();
    await vi.advanceTimersByTimeAsync(1000);
    // The next pause is 2 s.
    const gaveUp = new Error("Gave up.");
    const given = AbortSignal.abort(gaveUp);
    const refused = [
      await refusal(core.session(given)),
      await refusal(core.api(given)),
    ];
    await vi.advanceTimersByTimeAsync(1999);
    expect({ refused, attempts: opened.length }).toStrictEqual({
      refused: [gaveUp, gaveUp],
      attempts: 2,
    });
  });

  it("makes no more reconnect attempts than its pauses allow, however often App frames ask", async () => {
    const { core, opened } = tab([one, "down"]);
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(1);
    const frames = [frameOn(core), frameOn(core), frameOn(core)];
    opened[0]?.break();
    const attempts: number[] = [];
    const start = Date.now();
    for (let tick = 0; tick < 400; tick += 1) {
      for (const frame of frames) {
        void refusal(frame.link.session());
        void refusal(
          frame.link.retrying(async () => await Promise.resolve("asked"))
        );
      }
      const before = opened.length;
      // oxlint-disable-next-line no-await-in-loop -- a tenth of a second at a time
      await vi.advanceTimersByTimeAsync(100);
      if (opened.length > before) {
        attempts.push(Math.round((Date.now() - start) / 100) / 10);
      }
    }
    expect(attempts).toStrictEqual([1, 3, 7, 15, 31]);
  });

  it("keeps a hidden tab's open connection, connects no more once it drops there, however a followed chat or a frame asks, and connects again the moment the tab is shown, where they follow again", async () => {
    const { core, page, opened, comeBack } = tab([one, one]);
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(1);
    let answered = 0;
    core.onConnected(() => {
      answered += 1;
    });
    const frame = frameOn(core);

    // In the back for an hour, its connection open: left as it is.
    page.visible = false;
    await vi.advanceTimersByTimeAsync(3_600_000);
    const keptOpen = { disposed: opened[0]?.disposed, reach: core.reach };

    // The browser closes it; a followed chat asks again at once, with no
    // deadline, and a frame waits for the next connection.
    opened[0]?.break();
    const stopping = new AbortController();
    const followed = core.session(stopping.signal);
    const waiting = frame.link.session();
    await vi.advanceTimersByTimeAsync(3_600_000);
    const whileHidden = { opened: opened.length, reach: core.reach, answered };

    // Shown: it connects at once, and both are served there.
    page.visible = true;
    comeBack();
    await vi.advanceTimersByTimeAsync(0);

    expect({
      keptOpen,
      whileHidden,
      opened: opened.length,
      reach: core.reach,
      answered,
      served: await Promise.all([followed, waiting]),
    }).toStrictEqual({
      keptOpen: { disposed: false, reach: "reachable" },
      whileHidden: { opened: 1, reach: "unreachable", answered: 0 },
      opened: 2,
      reach: "reachable",
      answered: 1,
      served: [opened[1]?.session, opened[1]?.session],
    });
  });

  it("stops trying while the tab is hidden when core was out of reach, and tries again at once as it is shown, not as the browser comes online", async () => {
    const { core, page, opened, comeBack } = tab([one, "down", one]);
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(1);
    opened[0]?.break();
    // In front, it tries after its first pause, and core is down.
    await vi.advanceTimersByTimeAsync(1000);
    const inFront = opened.length;

    page.visible = false;
    await vi.advanceTimersByTimeAsync(3_600_000);
    const hidden = opened.length;
    // Online again while still hidden, as a flaky network says often: no try.
    comeBack();
    await vi.advanceTimersByTimeAsync(3_600_000);
    const online = opened.length;

    page.visible = true;
    comeBack();
    await vi.advanceTimersByTimeAsync(0);

    expect({ inFront, hidden, online, shown: opened.length }).toStrictEqual({
      inFront: 2,
      hidden: 2,
      online: 2,
      shown: 3,
    });
    await expect(core.session()).resolves.toBe(opened[2]?.session);
  });

  it("connects again as a person asks in front while it still waits for the tab to be shown, as when the browser showed it without saying so", async () => {
    const { core, page, opened } = tab([one, one]);
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(1);
    page.visible = false;
    opened[0]?.break();
    await vi.advanceTimersByTimeAsync(3_600_000);
    const hidden = opened.length;

    // Shown, and nothing said so: the person's next call connects.
    page.visible = true;
    const asked = core.session();
    await vi.advanceTimersByTimeAsync(0);

    expect({ hidden, opened: opened.length }).toStrictEqual({
      hidden: 1,
      opened: 2,
    });
    await expect(asked).resolves.toBe(opened[1]?.session);
  });

  it("connects again as the browser restores the page without saying the tab is shown", async () => {
    onTestFinished(() => {
      shownAs("visible");
    });
    const { core, opened } = tab([one, one], { pageEvents: true });
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(1);
    shownAs("hidden");
    opened[0]?.break();
    await vi.advanceTimersByTimeAsync(3_600_000);
    const hidden = opened.length;

    // Restored from the page kept for Back: `pageshow`, no
    // `visibilitychange`.
    shownAs("visible");
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(0);

    expect({ hidden, opened: opened.length }).toStrictEqual({
      hidden: 1,
      opened: 2,
    });
    core.end("signed-out");
  });

  it("ends the page as the tab is shown again when the person's session ran out while it was hidden and its connection dropped", async () => {
    const { core, page, opened, ended, comeBack } = tab([
      one,
      { userId: "one", gone: true },
    ]);
    await core.session();
    vi.spyOn(Math, "random").mockReturnValue(1);
    const frame = frameOn(core);
    page.visible = false;
    opened[0]?.break();
    await vi.advanceTimersByTimeAsync(8 * 3_600_000);
    const hidden = { opened: opened.length, ended: [...ended] };

    page.visible = true;
    comeBack();
    await vi.advanceTimersByTimeAsync(0);

    expect({ hidden, ended, told: frame.told }).toStrictEqual({
      hidden: { opened: 1, ended: [] },
      ended: ["page reloads"],
      told: ["signed-out"],
    });
  });
});

// Who the shell knows is signed in, on every way to a page: as core said in
// the round trip that opened the connection, not asked again on every
// click. How it could go wrong, each tried below: a round trip before every
// page's own reads; a changed name, role or team never shown; nobody
// signed in remembered, so signing in never counts; someone core said is
// gone still shown.
describe("who the shell knows is signed in", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("knows who is signed in from the round trip that opened the connection, on the first page and every page after, asking core nothing more", async () => {
    const { core, asked } = tab([one]);
    const first = await shellStatus(core);

    const later = [
      await shellStatus(core),
      await shellStatus(core),
      await shellStatus(core),
    ];

    expect({ asked, later }).toStrictEqual({
      // The connection's own, as it opened: once.
      asked: ["whoami"],
      later: [first, first, first],
    });
    expect(first).toStrictEqual({ connected: true, identity: one });
  });

  it("shows what it knows at once once it's half a minute old, and asks again behind the page for the page after", async () => {
    const person = { userId: "one", name: "One" };
    const { core, asked } = tab([person]);
    await shellStatus(core);
    person.name = "Uno";
    await vi.advanceTimersByTimeAsync(frameReadMs);
    asked.length = 0;

    const shown = await shellStatus(core);
    const meanwhile = await shellStatus(core);
    await vi.advanceTimersByTimeAsync(0);
    const after = await shellStatus(core);

    expect({
      names: [shown, meanwhile, after].map(({ identity }) => identity?.name),
      asked: asked.toSorted(),
    }).toStrictEqual({
      names: ["One", "One", "Uno"],
      // Asked once, however many pages were opened meanwhile, and only
      // who is signed in.
      asked: ["whoami"],
    });
  });

  it("keeps nobody signed in for no page: the page after a connection that finds someone shows them", async () => {
    const { core, opened } = tab(["nobody", one]);

    const before = await shellStatus(core);
    opened[0]?.break();
    await vi.advanceTimersByTimeAsync(30_000);
    const after = await shellStatus(core);

    expect({ before, after }).toStrictEqual({
      before: { connected: true, identity: undefined },
      after: { connected: true, identity: one },
    });
  });

  it("asks again at once when core refuses a call for the person's role, and the page after shows what core says now", async () => {
    const person = { userId: "one", name: "Admin" };
    const { core } = tab([person]);
    await shellStatus(core);
    person.name = "Member";

    const refused = await refusal(
      core.withSession(async () => {
        throw await Promise.resolve(roleErrors.create("role.forbidden"));
      })
    );
    await vi.advanceTimersByTimeAsync(0);
    const { identity } = await shellStatus(core);

    expect({
      refused: roleErrors.codeOf(refused),
      name: identity?.name,
    }).toStrictEqual({ refused: "role.forbidden", name: "Member" });
  });

  it("sends the page after to sign in once core, asked again behind the page, says nobody is, and asks core itself from then on", async () => {
    const person: { userId: string; gone?: boolean } = { userId: "one" };
    const { core, asked } = tab([person]);
    await shellStatus(core);
    person.gone = true;
    await vi.advanceTimersByTimeAsync(frameReadMs);

    const shown = await shellStatus(core);
    await vi.advanceTimersByTimeAsync(0);
    asked.length = 0;
    const after = await shellStatus(core);
    const again = await shellStatus(core);

    expect({
      shown: shown.identity?.userId,
      after: after.identity,
      again: again.identity,
      asked,
    }).toStrictEqual({
      shown: "one",
      after: undefined,
      again: undefined,
      // Nobody is never kept: each page asks.
      asked: ["whoami", "whoami"],
    });
  });

  it("serves what it knows while core is out of reach mid-session, so each page shows its own reads failing", async () => {
    const { core, opened } = tab([one, "down"]);
    const before = await shellStatus(core);
    opened[0]?.break();

    const meanwhile = await shellStatus(core);
    await vi.advanceTimersByTimeAsync(frameReadMs);
    const old = await shellStatus(core);
    // The ask behind the page gives up; what core said last stands.
    await vi.advanceTimersByTimeAsync(20_000);
    const afterAsk = await shellStatus(core);

    expect([meanwhile, old, afterAsk]).toStrictEqual([before, before, before]);
    expect(before).toMatchObject({ connected: true, identity: one });
  });
});

// A call on its way when the tab's connection drops, as Cloudflare ends
// the invocation that holds it (`loadShed`), with core a real Cap'n Web
// session over a socket in memory: what the page hears, and in which
// order, is the library's own. How it could go wrong, each tried below:
// a read the drop costs the page; a change made twice by a retry; a
// change that fails with the socket's own words, or as if core refused
// it; a read tried for good on a connection that keeps dropping; a session
// that ended under the call reported as a drop; the page's own failure
// taken for one.

/** One end of a socket in memory: what it was sent, read in order. */
const socketEnd = () => {
  const inbox: string[] = [];
  let waiting: PromiseWithResolvers<string> | undefined;
  let closed: Error | undefined;
  return {
    deliver: (message: string): void => {
      if (waiting === undefined) {
        inbox.push(message);
        return;
      }
      waiting.resolve(message);
      waiting = undefined;
    },
    close: (reason: Error): void => {
      closed ??= reason;
      waiting?.reject(closed);
      waiting = undefined;
    },
    receive: async (): Promise<string> => {
      const next = inbox.shift();
      if (next !== undefined) {
        return next;
      }
      if (closed !== undefined) {
        throw closed;
      }
      waiting = Promise.withResolvers<string>();
      return await waiting.promise;
    },
  };
};

/**
 * A socket in memory between the page and core: `drop` closes it under
 * both, as a shed does, and each side's read fails with the socket's words.
 */
const socketPair = () => {
  const toPage = socketEnd();
  const toCore = socketEnd();
  let open = true;
  const drop = (): void => {
    open = false;
    const reason = new Error(socketClosed);
    toPage.close(reason);
    toCore.close(reason);
  };
  const side = (
    mine: ReturnType<typeof socketEnd>,
    theirs: ReturnType<typeof socketEnd>
  ) => ({
    send: (message: string): void => {
      if (open) {
        theirs.deliver(message);
      }
    },
    receive: async (): Promise<string> => await mine.receive(),
    abort: drop,
  });
  return { page: side(toPage, toCore), core: side(toCore, toPage), drop };
};

/**
 * What core does with a call on one connection: answers it; or takes it
 * and drops the connection under it before its answer leaves, as a shed
 * does, at once or after a long while (a question's files going up); or,
 * the person's session ended, closes the connection as signed out (close
 * code 4401) under it.
 */
type Outcome = "answers" | "drops" | "drops late" | "ends" | "hangs";

/** How long a call that drops late runs first: past a wait's few seconds. */
const lateMs = 3 * timeoutMs;

/** A call, as core makes it on connection `index`: what it took. */
type Take = (call: string) => Promise<string>;

/**
 * Core on one connection, as the person's session reaches it: their
 * session, its chats and the connection's own calls on one target, as
 * Cap'n Web serves a target's prototype methods and getters.
 */
class CoreOnConnection extends RpcTarget {
  readonly #take: Take;

  constructor(take: Take) {
    super();
    this.#take = take;
  }

  authenticate(): this {
    return this;
  }

  get chats(): this {
    return this;
  }

  // oxlint-disable-next-line class-methods-use-this -- Cap'n Web exposes prototype methods only
  whoami(): { userId: string } {
    return { userId: "one" };
  }

  // oxlint-disable-next-line class-methods-use-this -- Cap'n Web exposes prototype methods only
  ping(): string {
    return "pong";
  }

  // oxlint-disable-next-line class-methods-use-this -- Cap'n Web exposes prototype methods only
  signInOptions(): never[] {
    return [];
  }

  async list(): Promise<string> {
    return await this.#take("chats.list");
  }

  async setName(name: string): Promise<string> {
    return await this.#take(`setName ${name}`);
  }
}

/**
 * A tab on a core whose connections, in turn, do with each call as
 * `outcomes` says, the last for every connection after: what core took,
 * by connection, and whether the page ended. `tabIs` says whether the tab
 * is shown, as it changes; shown when not given.
 */
const tabOverSockets = (outcomes: Outcome[], tabIs?: { visible: boolean }) => {
  const loadedAt = Date.now();
  const took: string[] = [];
  const signedOut = new WeakSet<object>();
  /** What the page hears of coming back, and of going offline. */
  const pageEvents: { back?: () => void; offline?: () => void } = {};
  let ended = false;
  let made = 0;
  const core = new CoreConnection({
    onSessionEnded: () => {
      ended = true;
    },
    connect: () => {
      const index = made;
      made += 1;
      const outcome = outcomes[Math.min(index, outcomes.length - 1)];
      const socket = socketPair();
      const page = new RpcSession<CoreApi>(socket.page).getRemoteMain();
      const take: Take = async (call) => {
        took.push(`${call} on ${index}`);
        if (outcome === "answers") {
          return await Promise.resolve(`${call} answered on ${index}`);
        }
        if (outcome === "hangs") {
          // Nothing comes back: core too slow to answer, or a socket the
          // network died under, which look the same to the page.
          return await Promise.withResolvers<never>().promise;
        }
        if (outcome === "ends") {
          signedOut.add(page);
        }
        if (outcome === "drops late") {
          await wait(lateMs);
        }
        socket.drop();
        return await Promise.withResolvers<never>().promise;
      };
      // oxlint-disable-next-line no-new -- the session serves core's side
      new RpcSession(socket.core, new CoreOnConnection(take));
      return page;
    },
    watchPage: (onBack, onOffline) => {
      pageEvents.back = onBack;
      pageEvents.offline = onOffline;
    },
    // In front unless `tabIs` says otherwise; its time counted from the
    // tab's load, as a browser's.
    clock: {
      now: () => Date.now() - loadedAt,
      visible: () => tabIs?.visible ?? true,
    },
    endedAs: (api) => (signedOut.has(api) ? "signed-out" : undefined),
  });
  return {
    core,
    took,
    ended: () => ended,
    connections: () => made,
    goOffline: () => {
      pageEvents.offline?.();
    },
  };
};

/** How `promise` ends: its answer, or what it was refused with. */
const outcomeOf = async (promise: Promise<unknown>) => {
  try {
    return { answer: await promise };
  } catch (error) {
    return {
      refused: error instanceof Error ? error.name : "not an error",
      message: error instanceof Error ? error.message : String(error),
      code: authErrors.codeOf(error),
      // What a change that failed so says (`useCoreAction`).
      asChange: changeFailureText(error),
    };
  }
};

describe("a call on its way when the tab's connection drops", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads again on the next connection, and the page gets its answer from there", async () => {
    const { core, took } = tabOverSockets(["drops", "answers"]);

    const reading = outcomeOf(
      readWithin(core, async (session) => await session.chats.list())
    );
    // Up to the first reconnect's pause, which a person waiting cuts short.
    await vi.advanceTimersByTimeAsync(1000);

    expect({ read: await reading, took }).toStrictEqual({
      read: { answer: "chats.list answered on 1" },
      took: ["chats.list on 0", "chats.list on 1"],
    });
  });

  it("says Grasp can't be reached once the next connection drops under the read too, and reads no more", async () => {
    const { core, took } = tabOverSockets(["drops", "drops", "answers"]);

    const reading = outcomeOf(
      readWithin(core, async (session) => await session.chats.list())
    );
    await vi.advanceTimersByTimeAsync(5000);

    expect({ read: await reading, took }).toStrictEqual({
      read: {
        refused: "CoreTimeoutError",
        message: "Grasp can't be reached right now. Try again in a moment.",
        code: undefined,
        asChange: "Grasp can't be reached right now. Try again in a moment.",
      },
      took: ["chats.list on 0", "chats.list on 1"],
    });
  });

  it("says Grasp is taking longer than usual, not that it can't be reached, when the read went out on an open connection and no answer came in time", async () => {
    const { core, took } = tabOverSockets(["hangs"]);

    const reading = outcomeOf(
      readWithin(core, async (session) => await session.chats.list())
    );
    await vi.advanceTimersByTimeAsync(timeoutMs);

    expect({ read: await reading, took }).toStrictEqual({
      read: {
        refused: "CoreTimeoutError",
        message: "Grasp is taking longer than usual. Try again in a moment.",
        code: undefined,
        asChange: "Grasp is taking longer than usual. Try again in a moment.",
      },
      took: ["chats.list on 0"],
    });
  });

  it("fails a change once, saying it may have gone through, and never makes it again by itself", async () => {
    const { core, took } = tabOverSockets(["drops", "answers"]);

    const changing = outcomeOf(
      core.withSession(async (session) => {
        await session.setName("Ada");
      })
    );
    await vi.advanceTimersByTimeAsync(1000);
    const failed = await changing;
    // The person, told, looks and asks again: on the connection made since.
    const again = await outcomeOf(
      core.withSession(async (session) => {
        await session.setName("Ada");
      })
    );

    expect({ failed, again, took }).toStrictEqual({
      failed: {
        refused: "CoreDroppedError",
        message: "Grasp can't be reached right now. Try again in a moment.",
        code: undefined,
        asChange:
          "The connection to Grasp dropped before this was confirmed. It may have gone through: check before you try again.",
      },
      again: { answer: undefined },
      took: ["setName Ada on 0", "setName Ada on 1"],
    });
  });

  it("asks a call safe twice again on the next connection when its first try ran long before it dropped, as a question's files going up do", async () => {
    const { core, took } = tabOverSockets(["drops late", "answers"]);

    const asking = outcomeOf(
      core.withSession(
        async (session) => {
          await session.setName("Ada");
        },
        undefined,
        { repeatable: true }
      )
    );
    await vi.advanceTimersByTimeAsync(lateMs + 1000);

    expect({ asked: await asking, took }).toStrictEqual({
      asked: { answer: undefined },
      took: ["setName Ada on 0", "setName Ada on 1"],
    });
  });

  it("still connects again in a hidden tab while a question is on its way, so it goes through, and connects no more once nothing is", async () => {
    const page = { visible: true };
    const { core, took, connections, goOffline } = tabOverSockets(
      ["drops late", "answers"],
      page
    );
    // A question goes, kept alive while it is on its way (chat/composer/use-ask.ts), and
    // the person switches tab while its files go up.
    const letGo = core.keepAlive();
    const asking = outcomeOf(
      core.withSession(
        async (session) => {
          await session.setName("Ada");
        },
        undefined,
        { repeatable: true }
      )
    );
    page.visible = false;
    await vi.advanceTimersByTimeAsync(lateMs + 1000);
    const asked = await asking;
    letGo();

    // Lost again once nothing depends on it: it waits for the tab.
    goOffline();
    await vi.advanceTimersByTimeAsync(3_600_000);

    expect({ asked, took, connections: connections() }).toStrictEqual({
      asked: { answer: undefined },
      took: ["setName Ada on 0", "setName Ada on 1"],
      connections: 2,
    });
  });

  it("reads again on the next connection when the page lets go of one gone silent, as going offline does", async () => {
    const { core, took, goOffline } = tabOverSockets(["hangs", "answers"]);

    const reading = outcomeOf(
      readWithin(core, async (session) => await session.chats.list())
    );
    await vi.advanceTimersByTimeAsync(0);
    goOffline();
    await vi.advanceTimersByTimeAsync(1000);

    expect({ read: await reading, took }).toStrictEqual({
      read: { answer: "chats.list answered on 1" },
      took: ["chats.list on 0", "chats.list on 1"],
    });
  });

  it("sends a dropped read no more once the page that wanted it was left while it waits to read again", async () => {
    const { core, took } = tabOverSockets(["drops", "answers"]);
    const left = new AbortController();

    const reading = outcomeOf(
      readWithin(
        core,
        async (session) => await session.chats.list(),
        left.signal
      )
    );
    await vi.advanceTimersByTimeAsync(0);
    left.abort(new Error("The page was left."));
    await vi.advanceTimersByTimeAsync(5000);

    expect({ read: await reading, took }).toStrictEqual({
      read: {
        refused: "Error",
        message: "The page was left.",
        code: undefined,
        asChange: "The page was left.",
      },
      took: ["chats.list on 0"],
    });
  });

  it("refuses a call as signed out, not dropped, when core closed the connection under it because the session ended", async () => {
    const { core, took, ended } = tabOverSockets(["ends"]);

    const changing = outcomeOf(
      core.withSession(async (session) => {
        await session.setName("Ada");
      })
    );
    await vi.advanceTimersByTimeAsync(1000);

    expect({ change: await changing, took, ended: ended() }).toStrictEqual({
      change: {
        refused: "Error",
        message: "Sign in to continue.",
        code: "auth.unauthenticated",
        asChange: "Sign in to continue.",
      },
      took: ["setName Ada on 0"],
      ended: true,
    });
  });

  it("leaves the page's own failure as it is, while the connection holds and when it dropped meanwhile", async () => {
    const own = new TypeError("The page read its answer wrong.");
    const holding = tabOverSockets(["answers"]);
    const dropping = tabOverSockets(["drops", "answers"]);

    const whileHolding = outcomeOf(
      holding.core.withSession(async (session) => {
        await session.chats.list();
        throw own;
      })
    );
    // The page catches the drop itself and fails on its own account: its
    // own error, not the connection's, so no drop, made once.
    const whileDropped = outcomeOf(
      dropping.core.withSession(
        async (session) => {
          await session.chats.list().catch(() => {
            throw own;
          });
        },
        undefined,
        { repeatable: true }
      )
    );
    await vi.advanceTimersByTimeAsync(1000);

    const theirs = {
      refused: "TypeError",
      message: own.message,
      code: undefined,
      asChange: own.message,
    };
    expect({
      whileHolding: await whileHolding,
      whileDropped: await whileDropped,
      took: dropping.took,
    }).toStrictEqual({
      whileHolding: theirs,
      whileDropped: theirs,
      took: ["chats.list on 0"],
    });
  });
});
