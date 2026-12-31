// @vitest-environment happy-dom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

// A page whose session ended (core-connection.ts `end`) forgets the typed
// text it must at once, before anything it waits for, and a page that
// forgot typed text writes none again (stored.ts): a page whose session
// ended only loads again. One whose session merely ran out forgot none,
// and still puts a question back for its person. Its reload here doesn't stop it, as a browser's doesn't
// stop what is already running: a question failing as signed out, the
// chat's dictation stopping as the layout resets, a setup's timer all
// still write. How it could fail, each tried below: any of them writing
// the text back; the tab closed while the Apps' addresses forget, before
// anything was forgotten; Sign out pressed twice, or failing, after the
// page started to leave, taken for no sign-out at all.

// The page's modules, loaded cold once: fetched while this file loads,
// before any hook or test runs, so none of the time one is given goes to it,
// however busy the machine is. Each test's own copy, loaded afresh, finds
// them built.
await Promise.all([
  import("./core-connection.ts"),
  import("../chat/composer/drafts.ts"),
  import("../onboarding/kept.ts"),
  import("../pages/app-addresses.ts"),
  import("../teammates/unsent-drafts.ts"),
  import("../testing/test-core.ts"),
]);

/** Each test's own page: the modules fresh, as a page loaded anew. */
const page = async () => {
  vi.resetModules();
  const connection = await import("./core-connection.ts");
  const drafts = await import("../chat/composer/drafts.ts");
  const kept = await import("../onboarding/kept.ts");
  const addresses = await import("../pages/app-addresses.ts");
  const teammates = await import("../teammates/unsent-drafts.ts");
  const { coreStandIn } = await import("../testing/test-core.ts");
  return { connection, drafts, kept, addresses, teammates, coreStandIn };
};

type Page = Awaited<ReturnType<typeof page>>;

/** How core closes the connection as its session ended. */
type Close = "signed-out" | "expired";

/**
 * The page's connection, signed in as `one`: `close` closes it as core
 * does once the session ended; `ended` hears the page load again, which
 * stops nothing.
 */
const signedIn = async ({ connection, coreStandIn }: Page) => {
  const ended: string[] = [];
  const closedAs = new WeakMap<object, Close>();
  let broken: ((error: unknown) => void) | undefined;
  let stub: object | undefined;
  const core = new connection.CoreConnection({
    onSessionEnded: () => {
      ended.push("page loads again");
    },
    connect: () => {
      const { api } = coreStandIn({
        authenticate: async () =>
          await Promise.resolve({
            whoami: async () => await Promise.resolve({ userId: "one" }),
          }),
        onRpcBroken: (onBroken: (error: unknown) => void) => {
          broken = onBroken;
        },
      });
      stub = api;
      return api;
    },
    watchPage: () => {
      // The page never comes back to the tab in these tests.
    },
    endedAs: (api) => closedAs.get(api),
  });
  await core.session();
  return {
    core,
    ended,
    close: (as: Close) => {
      if (stub !== undefined) {
        closedAs.set(stub, as);
      }
      broken?.(new Error("Peer closed WebSocket"));
    },
  };
};

/** What `userId` typed and didn't send: a chat's draft, a setup's message. */
const typedBy = ({ kept }: Page, userId: string): void => {
  localStorage.setItem(
    `grasp.chat.draft.${userId}.chat-1`,
    JSON.stringify({ text: "Who owes us?", mentions: [] })
  );
  localStorage.setItem(
    kept.keptKey(userId),
    JSON.stringify({ reached: 3, message: "Hi all, ..." })
  );
};

/** Whether this browser still keeps what `userId` typed. */
const typedOf = ({ kept }: Page, userId: string) => ({
  draft: localStorage.getItem(`grasp.chat.draft.${userId}.chat-1`) !== null,
  setup: localStorage.getItem(kept.keptKey(userId)) !== null,
  lines: localStorage.getItem(kept.keptLinesKey(userId)) !== null,
});

/** Whether the browser would ask before this page goes. */
const asksToLeave = (): boolean =>
  !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

const none = { draft: false, setup: false, lines: false };

describe("a page whose session ended", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
    document.body.replaceChildren();
  });

  it("writes no typed text again, whatever still runs on it once it asked to load again: a question put back, dictation saving, a setup's timer", async () => {
    const at = await page();
    const { close, ended } = await signedIn(at);
    typedBy(at, "one");

    close("signed-out");
    // The page asked to load again, and goes on running.
    await vi.advanceTimersByTimeAsync(0);
    const reloaded = [...ended];
    // A question failing as signed out goes back into its draft; the
    // layout's reset stops dictation, which saves what it heard.
    at.drafts.keepDraft("one", "chat-1", "chat", {
      text: "Who owes us?",
      mentions: [],
    });
    at.drafts.keepDraft("one", undefined, "chat", {
      text: "and since when",
      mentions: [],
    });
    // The setup's timers: its message and the lines said on its steps.
    at.kept.writeKept(at.kept.keptKey("one"), { message: "Hi all, ..." });
    at.kept.writeKept(at.kept.keptLinesKey("one"), { "en|plan": ["Hi"] });
    await vi.advanceTimersByTimeAsync(0);

    expect({
      reloaded,
      typed: typedOf(at, "one"),
      next: localStorage.getItem("grasp.chat.draft.one.new.chat"),
    }).toStrictEqual({
      reloaded: ["page loads again"],
      typed: none,
      next: null,
    });
  });

  it("has forgotten as its end returns, before the Apps' addresses forget: the tab may close meanwhile, and asks nothing first", async () => {
    const at = await page();
    at.addresses.rememberAppAddress("https://quiet.apps.example");
    const { core, close, ended } = await signedIn(at);
    typedBy(at, "one");
    at.teammates.keep(core, "soul-1 draft", "In my own words");
    const asked = asksToLeave();

    close("signed-out");

    expect({
      typed: typedOf(at, "one"),
      ended,
      asked,
      asks: asksToLeave(),
    }).toStrictEqual({ typed: none, ended: [], asked: true, asks: false });
  });

  it("forgets everyone's typed text for Sign out pressed twice, the second refused", async () => {
    const at = await page();
    const first = Promise.withResolvers<Response>();
    const answers = [
      first.promise,
      Promise.resolve(new Response("", { status: 503 })),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => await (answers.shift() ?? first.promise))
    );
    const { core } = await signedIn(at);
    typedBy(at, "one");
    typedBy(at, "two");

    const signingOut = at.connection.signOut(core);
    await expect(at.connection.signOut(core)).rejects.toThrow("503");
    first.resolve(new Response("{}"));
    await signingOut;

    expect({
      one: typedOf(at, "one"),
      two: typedOf(at, "two"),
    }).toStrictEqual({ one: none, two: none });
  });

  it("forgets everyone's typed text for Sign out pressed, the session running out under it, the sign-out then failing while the page leaves", async () => {
    const at = await page();
    at.addresses.rememberAppAddress("https://quiet.apps.example");
    const answered = Promise.withResolvers<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => await answered.promise)
    );
    const { core, close } = await signedIn(at);
    typedBy(at, "one");
    typedBy(at, "two");

    const signingOut = at.connection.signOut(core);
    close("expired");
    answered.resolve(new Response("", { status: 503 }));
    await expect(signingOut).rejects.toThrow("503");
    // The Apps' addresses given up on: the page loads again.
    await vi.advanceTimersByTimeAsync(5000);

    expect({
      one: typedOf(at, "one"),
      two: typedOf(at, "two"),
    }).toStrictEqual({ one: none, two: none });
  });

  it("forgets everyone's typed text for Sign out pressed once the page is already leaving as its session ran out", async () => {
    const at = await page();
    at.addresses.rememberAppAddress("https://quiet.apps.example");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => await Promise.resolve(new Response("{}")))
    );
    const { core, close } = await signedIn(at);
    typedBy(at, "one");
    typedBy(at, "two");

    // Ran out: the page keeps their text, and leaves.
    close("expired");
    await at.connection.signOut(core);
    // A question failing as signed out, put back after the sign-out.
    at.drafts.keepDraft("one", "chat-1", "chat", {
      text: "Who owes us?",
      mentions: [],
    });

    expect({
      one: typedOf(at, "one"),
      two: typedOf(at, "two"),
    }).toStrictEqual({ one: none, two: none });
  });

  it("puts a question back into its draft when its sending fails as the session ran out: it stays for its person", async () => {
    const at = await page();
    const { close, ended } = await signedIn(at);

    // The box was emptied as the question went; the session runs out
    // before core takes it, and the question goes back into the draft.
    close("expired");
    await vi.advanceTimersByTimeAsync(0);
    at.drafts.keepDraft("one", "chat-1", "chat", {
      text: "Who owes us?",
      mentions: [],
    });

    expect({
      ended,
      draft: at.drafts.draftFor("one", "chat-1", "chat").text,
      kept: localStorage.getItem("grasp.chat.draft.one.chat-1") !== null,
    }).toStrictEqual({
      ended: ["page loads again"],
      draft: "Who owes us?",
      kept: true,
    });
  });
});
