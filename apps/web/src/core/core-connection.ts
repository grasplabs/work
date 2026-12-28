import { authErrors } from "@grasp-os/shared/errors";
import { roleErrors } from "@grasp-os/shared/roles";
import type { CoreApi, Identity, SignInOption } from "@grasp-os/shared/rpc";
import type { RpcStub } from "capnweb";

import { forgetAppPins } from "../apps/kept-apps.ts";
import { forgetMadeTips } from "../apps/made-tip.ts";
import { forgetClosedNotices } from "../apps/test-data-closed.ts";
import { forgetActiveChats } from "../chat/active-chat.ts";
import { forgetDrafts } from "../chat/composer/drafts.ts";
import {
  forgetQuestions,
  restoreQuestions,
} from "../chat/composer/pending-question.ts";
import { forgetPins } from "../chat/list/pins.ts";
import { forgetClosedBanners } from "../frame/closed-banners.ts";
import { forgetOriginals } from "../home/home-originals.ts";
import { forgetKeptSetups } from "../onboarding/kept.ts";
import { forgetAppAddresses } from "../pages/app-addresses.ts";
import { forgetChatLink } from "../settings/chat-link.ts";
import { forgetStills } from "../souls/kept-stills.ts";
import { stopTypedWrites } from "../stored.ts";
import type { Whose } from "../stored.ts";
import { forgetUnsaved } from "../unsaved.ts";
import { CoreDroppedError } from "./core-dropped-error.ts";
import {
  connectCore,
  CoreTimeoutError,
  deadline,
  isConnectionFailure,
  isTransient,
  reconnectDelay,
  retrying,
  sessionEndOf,
  timeoutMs,
  unlessAborted,
  withTimeout,
} from "./core.ts";
import type { Session } from "./core.ts";
import { liveBuild, onItsWay } from "./newer-build.ts";

/**
 * Why the person's session ended under the page: `signed-out` before its
 * time (signed out here or elsewhere, revoked, removed), `expired` once it
 * ran its fixed length, `principal-changed` with someone else signed in on
 * the browser.
 */
export type SessionEnded = "signed-out" | "expired" | "principal-changed";

// What this browser keeps of the person signed in, and when it goes. A
// computer others may use keeps none of it for them:
//
// - What they typed and didn't send (chat drafts, chat/composer/drafts.ts; what
//   wasn't sent of what they asked, chat/composer/pending-question.ts; a
//   half-done setup with the message they wrote to their employees and
//   the lines said on its steps, onboarding/kept.ts), kept per person,
//   by one rule (`forgetTyped`): a sign-out pressed on this page forgets
//   everyone's typed text on the browser (`signOut`); a session found
//   ended forgets the typed text of the person whose session it was, never
//   anyone else's, unless it merely ran out, when it stays for them to
//   find once they sign in again; a sign-in keeps only the signed-in
//   person's (as every connection answers; the
//   interview's page forgets everyone's as it leaves to sign in: interview/route.tsx `SignIn`, and so does the
//   sign-in page for a session that is no member's: routes/sign-in.tsx).
// - The rest (open chats, a chat link this tab kept for a sign-in, which
//   Apps they made or closed a notice of, the mails Home read, the pictures
//   of Souls): gone
//   however the session ends, ran out too.
//
// A page whose session ended (`end`) forgets at once, before anything it
// then waits for, and a page that forgot typed text writes none again
// (stored.ts `stopTypedWrites`): what it still runs before it loads again
// (a question failing as signed out, dictation stopping, a setup's timer)
// writes nothing back. One whose session merely ran out forgot none, and
// still puts a question back for its person.
//
// A page whose connection finds nobody signed in, and knew nobody, can't
// know why the last session ended: it forgets what a page left signed out
// may (`forgetSignedOut`), wherever the person then signs in, and what
// was typed stays until the next sign-in keeps only that person's.

/**
 * Forgets what a page left signed out forgets of whoever was signed in:
 * their open chats, their pinned chats and Apps, which Apps they made or
 * closed a notice of, the page banners they closed, the mails Home read,
 * and the pictures of Souls. Not what they typed and didn't send (`forgetTyped`), nor what the tab
 * keeps for a sign-in under way (a chat link), which the next sign-in
 * needs.
 */
const forgetSignedOut = (): void => {
  forgetActiveChats();
  forgetPins();
  forgetAppPins();
  forgetMadeTips();
  forgetClosedNotices();
  forgetClosedBanners();
  forgetOriginals();
  forgetUnsaved();
  forgetStills();
};

/**
 * Forgets what the people `whose` names typed in this browser and didn't
 * send: everyone's when it names nobody.
 */
export const forgetTyped = (whose?: Whose): void => {
  forgetDrafts(whose);
  forgetQuestions(whose);
  forgetKeptSetups(whose);
};

/**
 * Forgets what this browser kept of `person`, whose session ended, `why`
 * (see above): all of it, but for what they typed and didn't send when it
 * merely ran out; never what anyone else typed, and nobody's typed text
 * when the page knew nobody. Sign out pressed on this page (`signingOut`)
 * is the browser's own: everyone's typed text goes.
 */
const forgetEnded = (
  why: SessionEnded,
  person: Identity | undefined,
  signingOut: boolean
): void => {
  forgetSignedOut();
  forgetChatLink();
  if (signingOut) {
    forgetTyped();
  } else if (why !== "expired" && person !== undefined) {
    forgetTyped({ of: person.userId });
  }
};

/**
 * How long past a session's end the page waits before taking a session
 * found gone for one that ran out: the browser's clock may be ahead of
 * core's. Within it, the page can't be sure, and takes it for signed out,
 * forgetting what was typed: the safe side.
 */
const expiryLeewayMs = 5 * 60_000;

/** What waiting for a connection is refused with once the session ended so. */
const endedErrors: Readonly<Record<SessionEnded, () => Error>> = {
  "signed-out": () => authErrors.create("auth.unauthenticated"),
  expired: () => authErrors.create("auth.unauthenticated"),
  "principal-changed": () => authErrors.create("auth.principal_changed"),
};

/** Loads the page again: what every page of Grasp does once its session ended. */
const reload = (): void => {
  window.location.reload();
};

const closedError = (): Error =>
  new Error("The page closed its connection to core.");

/** Lets go of a connection or a stub on it, which may be broken already. */
const disposeQuietly = (core: Disposable): void => {
  try {
    core[Symbol.dispose]();
  } catch {
    // Broken already.
  }
};

/** Waits for `promise` to settle, whichever way. */
const settled = async (promise: Promise<unknown>): Promise<void> => {
  try {
    await promise;
  } catch {
    // Whoever needs the outcome awaits the promise itself.
  }
};

/** A connection that answered: core's API, and the signed-in person's. */
interface Connected {
  api: RpcStub<CoreApi>;
  /** None for a connection nobody is signed in on. */
  session?: Session;
  person?: Identity;
  /**
   * Whether the company's onboarding is behind it, as core answers
   * (`onboardingBehind`), asked beside who is signed in on the tab's first
   * connection; undefined when core couldn't say.
   */
  behind?: Promise<boolean | undefined>;
}

/** What `asked` answers, or undefined when it fails. */
const unlessFailed = async <T>(asked: Promise<T>): Promise<T | undefined> => {
  try {
    return await asked;
  } catch {
    return undefined;
  }
};

/**
 * `api` with its signed-in API and who that is for, in one round trip:
 * Cap'n Web sends a call on a result that hasn't come back yet at once,
 * and core makes it once that result is there. With `withBehind`, whether
 * the company's onboarding is behind it goes in the same round trip, its
 * answer not waited for, so the connection never waits on it. Refused for
 * nobody, the session let go of when core handed one out and then refused
 * to say whose it is.
 */
const signedIn = async (
  api: RpcStub<CoreApi>,
  withBehind: boolean
): Promise<Connected> => {
  const authenticated = api.authenticate();
  const behind = withBehind
    ? unlessFailed(authenticated.onboarding.behind())
    : undefined;
  const [session, person] = await Promise.allSettled([
    authenticated,
    authenticated.whoami(),
  ]);
  if (session.status === "rejected") {
    throw session.reason;
  }
  if (person.status === "rejected") {
    disposeQuietly(session.value);
    throw person.reason;
  }
  return { api, session: session.value, person: person.value, behind };
};

/**
 * `api` once it has said who is signed in on it, which is the first thing
 * every connection is asked. Core out of reach or failing rejects; nobody
 * signed in is an answer. Which build of the frontend core serves goes in
 * the same round trip, as `behind` does in `signedIn`: told to the page
 * (newer-build.ts) whenever it comes, never waited for, and nothing if it
 * fails. A release drops every connection, so a page open across it hears
 * of the newer one as it connects again.
 */
const answered = async (
  api: RpcStub<CoreApi>,
  withBehind: boolean
): Promise<Connected> => {
  void (async () => {
    try {
      liveBuild(await api.frontendBuild());
    } catch {
      // Not said: the page keeps what it knew.
    }
  })();
  try {
    return await withTimeout(signedIn(api, withBehind));
  } catch (error) {
    if (authErrors.codeOf(error) === "auth.unauthenticated") {
      return { api };
    }
    throw error;
  }
};

/**
 * Listens for the page coming back (to the tab, or online), when a socket
 * may have died without saying so and a reconnect wait is worth cutting
 * short (a hidden tab's waits for it to be shown), and for the browser
 * going offline, when no socket can work. `visibilitychange` covers the
 * tab frozen and resumed, and the page kept for Back and restored: the
 * browser hides a page before it freezes or keeps it, and shows it as it
 * comes back. `pageshow` too, for a browser that restores a page kept for
 * Back without saying it is shown.
 */
const onPageBack = (back: () => void, offline: () => void): void => {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      back();
    }
  });
  window.addEventListener("pageshow", back);
  window.addEventListener("online", back);
  window.addEventListener("offline", offline);
};

/**
 * How often the open connection is asked whether it still answers while
 * something depends on hearing from core (`keepAlive`).
 */
export const heartbeatMs = 2500;

/**
 * How long a ping may wait behind a large message going out
 * (`holdHeartbeat`): a file's 13 MB at 1 Mbit/s and more.
 */
export const heldPingMs = 120_000;

/**
 * Whether core answers, as the connection last found: trying to reach it,
 * reached, or not reached on the last try (it tries again by itself). For
 * a page that failed, to say truthfully whether Grasp can be reached.
 */
export type CoreReach = "checking" | "reachable" | "unreachable";

/**
 * How a caller waits for the connection. A person waiting (the shell's
 * calls, which give up in a few seconds) cuts a reconnect pause short; an
 * App frame is patient: it waits for the next attempt the backoff makes,
 * so however often a page asks during an outage, it never adds one.
 */
export interface Waiting {
  patient?: boolean;
}

/**
 * Whether a call is safe to make twice (`CoreConnection.withSession`): a
 * read, or a change core takes once by a key it carries.
 */
export interface Repeat {
  repeatable?: boolean;
}

/**
 * `attempt`, and, when it is `repeatable` and its connection dropped under
 * it (`CoreDroppedError`), once more (`again`); dropped there too, it says
 * Grasp can't be reached. Each attempt waits for a connection of its own.
 */
export const onceMoreIfDropped = async <T>(
  attempt: (again: boolean) => Promise<T>,
  { repeatable = false }: Repeat
): Promise<T> => {
  try {
    return await attempt(false);
  } catch (error) {
    if (!repeatable || !(error instanceof CoreDroppedError)) {
      throw error;
    }
  }
  try {
    return await attempt(true);
  } catch (error) {
    throw error instanceof CoreDroppedError
      ? new CoreTimeoutError(timeoutMs)
      : error;
  }
};

/** What a tab's connection is made with. */
export interface CoreConnectionOptions {
  /**
   * Called once the person's session ended under the page, `why`, as the
   * page's last act: every App frame on the connection told, the Apps'
   * addresses forgotten, and what the browser kept of the person
   * (`forgetEnded`). By default the page loads again (`reload`); a
   * stand-in in tests.
   */
  onSessionEnded?: (why: SessionEnded) => void;
  /** Opens a connection to core: a stand-in in tests. */
  connect?: () => RpcStub<CoreApi>;
  /**
   * Calls `back` when the page comes back, and `offline` when the browser
   * goes offline: never in tests.
   */
  watchPage?: (back: () => void, offline: () => void) => void;
  /**
   * Whether the page's clock runs for the heartbeat now: its time, and
   * whether the tab is in front, which a reconnect waits for too. A
   * stand-in in tests.
   */
  clock?: PageClock;
  /** Asks core over a fresh request whether it answers: a stand-in in tests. */
  checkHost?: () => Promise<HostCheck>;
  /**
   * How core closed a connection as its session ended, if it did
   * (`sessionEndOf`): a stand-in in tests.
   */
  endedAs?: (api: RpcStub<CoreApi>) => "signed-out" | "expired" | undefined;
  /**
   * Whether the tab's first connection asks whether the company's
   * onboarding is behind it, in the round trip that opens it
   * (`openedBehind`): where the page the tab opened on asks it at once,
   * the shell's (app-routes.tsx). Nowhere else: each call of Grasp's staff
   * is in the client's audit log. Asked as the first connection opens;
   * never when not given.
   */
  asksOnboarding?: () => boolean;
}

/** The page's time, and whether the tab is in front, for the heartbeat. */
export interface PageClock {
  now: () => number;
  visible: () => boolean;
}

/**
 * What a fresh request to core says while the socket says nothing: it
 * answers (the socket alone is dead), the network fails it (nothing can
 * reach core), or it waits too (core is busy, as a stalled machine is,
 * which says nothing of the socket).
 */
export type HostCheck = "answers" | "unreachable" | "busy";

const pageClock: PageClock = {
  now: () => performance.now(),
  visible: () => document.visibilityState === "visible",
};

/**
 * Asks core over plain HTTP, beside the socket: `/rpc` answers a request
 * that isn't a socket's at once, with a refusal, which is all it needs.
 */
const fetchHost = async (): Promise<HostCheck> => {
  try {
    await withTimeout(fetch("/rpc", { cache: "no-store" }));
    return "answers";
  } catch (error) {
    return error instanceof CoreTimeoutError ? "busy" : "unreachable";
  }
};

/**
 * How often the heartbeat looks at its clock while a ping waits; a gap
 * between two looks longer than {@link stallMs} is time the page stood
 * still (a tab the browser froze or throttled, a machine too busy to run
 * it), which never counts towards a ping's wait.
 */
const tickMs = 250;
const stallMs = 1000;

/**
 * The tab's one connection to core (spec 11.2), which everything the page
 * asks of core goes over: loaders, actions, its status, followed chats,
 * notifications, and what the page asks for the App frames it runs, a
 * draft's preview among them (pages/tab-link.ts), each of which reaches
 * its App itself, at the App's own address. It opens when first
 * used and connects again whenever it drops, for as long as it takes,
 * while the tab is shown or the person's work is under way: an idle
 * hidden tab connects again once it is shown (`#untilShown`), a socket
 * still open in it staying open meanwhile. Each attempt comes
 * after a pause of up to 1 to 30 s (`reconnectDelay`), cut short when the
 * page comes back to the tab or online, or a person asks for it (trying
 * again need not wait out the pause; an App frame never cuts it,
 * `Waiting`). Once per pause at most: an attempt starts the next, longer
 * one. Whoever asks for it
 * meanwhile waits for the next connection, in the order they asked: the
 * shell for a few seconds per call (`deadline()`), App frames for as long
 * as it takes. A call already on its way when the connection drops is
 * made once more on the next connection when it is safe twice (a read, or
 * a change core takes once by its key: `Repeat`); any other fails with
 * `CoreDroppedError`, as it may have gone through, and is never made twice.
 * Drops are expected, not rare: the platform may end the invocation that
 * holds the socket at any moment (core's rpc.ts). Stubs passed over a
 * connection that dropped
 * (a followed chat's updates, a frame's capability) break with it; their
 * owners subscribe again on the next.
 *
 * A connection is for whoever was signed in when it first answered.
 * Once a new one finds that person's session gone (signed out, revoked,
 * removed from the organization, or someone else signed in), or the page
 * ends it (`end`: signing out, or a frame told by core that the browser's
 * session is someone else's), it closes for good: every App frame on it
 * is told (`onEnded`) and stops before anything else happens, whoever
 * waits for it or asks later is refused with the ending's own error, and
 * `onSessionEnded` is called. Threat model, each tried in
 * core-connection.test.ts:
 *
 * - Another tab signs in as someone else: this socket stays the first
 *   person's; a connection made again is checked before it is handed
 *   out, and ends the session instead.
 * - A reconnect racing the end: a connection that answers after the end
 *   is let go of, never handed to anyone.
 * - A frame joining after the end: refused with the ending's error, so it
 *   shows the ending, never a stub.
 * - A frame whose stopping throws: the others are told all the same.
 */
export class CoreConnection {
  readonly #onSessionEnded: (why: SessionEnded) => void;
  readonly #connectCore: () => RpcStub<CoreApi>;
  readonly #watchPage: (back: () => void, offline: () => void) => void;
  readonly #clock: PageClock;
  readonly #checkHost: () => Promise<HostCheck>;
  readonly #endedAs: (
    api: RpcStub<CoreApi>
  ) => "signed-out" | "expired" | undefined;
  readonly #asksOnboarding: () => boolean;
  #closed = false;
  /** Refuses whoever waits for a connection once the connection closed. */
  readonly #closing = new AbortController();
  /** How many Sign outs pressed on this page core hasn't refused (`signOut`). */
  #signOutsPressed = 0;
  /** Who the last connection that answered someone was signed in as. */
  #person: Identity | undefined;
  /** The open connection; none while connecting. */
  #live: RpcStub<CoreApi> | undefined;
  /**
   * What each connection that broke failed with, as Cap'n Web told it: what
   * every call on it is failed with (`#droppedUnder`).
   */
  readonly #brokenWith = new WeakMap<RpcStub<CoreApi>, { error: unknown }>();
  #connected: Promise<Connected> | undefined;
  /** Cuts the current reconnect wait short, while there is one. */
  #wake: (() => void) | undefined;
  /** Ends a reconnect's wait for the hidden tab to be shown (`#untilShown`). */
  #shown: (() => void) | undefined;
  /** The App frames on the connection, each told once it ends. */
  readonly #frames = new Set<(why: SessionEnded) => void>();
  /** Told each time core refuses a call for the person's role. */
  readonly #roleRefusals = new Set<() => void>();
  #reach: CoreReach = "checking";
  /** Told each time `reach` changes. */
  readonly #reachWatchers = new Set<() => void>();
  /** Told each time a connection answers. */
  readonly #answered = new Set<() => void>();
  /** How many depend on hearing from core now (`keepAlive`). */
  #keptAlive = 0;
  /** How many large messages go out now (`holdHeartbeat`). */
  #held = 0;
  /** How many have gone out since the page opened, held or let go of. */
  #holds = 0;
  #heartbeat: ReturnType<typeof setInterval> | undefined;

  constructor({
    onSessionEnded = reload,
    connect = connectCore,
    watchPage = onPageBack,
    clock = pageClock,
    checkHost = fetchHost,
    endedAs = sessionEndOf,
    asksOnboarding = () => false,
  }: CoreConnectionOptions) {
    this.#onSessionEnded = onSessionEnded;
    this.#connectCore = connect;
    this.#watchPage = watchPage;
    this.#clock = clock;
    this.#checkHost = checkHost;
    this.#endedAs = endedAs;
    this.#asksOnboarding = asksOnboarding;
  }

  /** Whether core answers, as the connection last found ({@link CoreReach}). */
  get reach(): CoreReach {
    return this.#reach;
  }

  /** Tells `changed` each time `reach` changes. Returns what stops it listening. */
  watchReach(changed: () => void): () => void {
    this.#reachWatchers.add(changed);
    return () => {
      this.#reachWatchers.delete(changed);
    };
  }

  #setReach(next: CoreReach): void {
    if (next === this.#reach) {
      return;
    }
    this.#reach = next;
    for (const changed of this.#reachWatchers) {
      changed();
    }
  }

  /**
   * Core's API for anyone, signed in or not, once the connection is there:
   * waited for no longer than `signal` allows (a few seconds unless given),
   * then refused with its reason.
   */
  async api(signal = deadline()): Promise<RpcStub<CoreApi>> {
    const { api } = await this.#current(signal, {});
    return api;
  }

  /**
   * The signed-in person's API, once the connection is there, waited for
   * as `api` is. Ask again for each call: one kept from before a drop is of
   * the connection that dropped. Refused as core refuses it when nobody is
   * signed in.
   */
  async session(signal = deadline(), waiting: Waiting = {}): Promise<Session> {
    const { session } = await this.#signedIn(signal, waiting);
    return session;
  }

  /**
   * Who the connection is for, once it is there, waited for as `api` is:
   * the person every connection it hands out is signed in as. Refused when
   * nobody is signed in.
   */
  async person(signal = deadline(), waiting: Waiting = {}): Promise<Identity> {
    const { person } = await this.#signedIn(signal, waiting);
    return person;
  }

  /**
   * Whether the company's onboarding was behind it as the tab's first
   * connection opened, as core said beside who is signed in, waited for as
   * `api` is. Handed out once: undefined after that, on any later
   * connection, for nobody signed in, where it wasn't asked
   * (`asksOnboarding`), and when core couldn't say. Once only, so an
   * answer that never comes is waited for once, never on every page.
   */
  async openedBehind(signal = deadline()): Promise<boolean | undefined> {
    const connected = await this.#current(signal, {});
    const { behind } = connected;
    connected.behind = undefined;
    return behind === undefined
      ? undefined
      : await unlessAborted(behind, signal);
  }

  /**
   * Runs `run` with the signed-in person's API ({@link session}). Given up
   * on while it waits for the connection, `run` never runs, so nothing it
   * would call is sent once core is back. Failed because its connection
   * dropped under it (or was let go of as dead, `keepAlive`, which may
   * have been wrong), it fails with `CoreDroppedError`, unless the caller
   * says it is safe twice (`repeatable`: a read, or a change core takes
   * once by a key it carries, such as a chat's question): then it runs
   * once more on the next connection, so a drop costs the person nothing,
   * and a drop there too says Grasp can't be reached. Each try waits for
   * its connection as long as `signal` allows, or a few seconds of its
   * own: a first try that took long (a question's files going up) leaves
   * the next its own wait. The second waits out the reconnect's pause, as
   * an App frame does (`Waiting`), never cutting it short: when core
   * restarts, every tab with a read on its way would come back at once.
   */
  async withSession<T>(
    run: (session: Session) => Promise<T>,
    signal?: AbortSignal,
    repeat: Repeat = {}
  ): Promise<T> {
    // On its way until it settled, tries and waits for the connection
    // included: no navigation loads the page anew meanwhile
    // (newer-build.ts), whatever the call is.
    const arrived = onItsWay();
    try {
      return await onceMoreIfDropped(
        async (again) =>
          await this.#withSessionOnce(run, signal ?? deadline(), {
            patient: again,
          }),
        repeat
      );
    } finally {
      arrived();
    }
  }

  /** `withSession`, on one connection, waited for as `waiting` says. */
  async #withSessionOnce<T>(
    run: (session: Session) => Promise<T>,
    signal: AbortSignal,
    waiting: Waiting
  ): Promise<T> {
    const { api, session } = await this.#signedIn(signal, waiting);
    try {
      return await run(session);
    } catch (error) {
      // Their role may have changed under the page (an admin made a
      // member): whoever knows who is signed in asks core again.
      if (roleErrors.codeOf(error) === "role.forbidden") {
        for (const refused of this.#roleRefusals) {
          refused();
        }
      }
      throw this.#droppedUnder(api, error);
    }
  }

  /**
   * What a call on `api` that failed with `error` fails with: core's
   * answer, or the page's own failure, as it is; the connection dropping
   * under it as `CoreDroppedError`, never the socket's own words; and, the
   * connection closed for good meanwhile, the ending's own error. A drop
   * only when the failure is the connection's own: Cap'n Web fails every
   * call on a session that broke (or was let go of as dead, `keepAlive`)
   * with the very error it tells `onRpcBroken`, before it fails them
   * (`#brokenWith`). Anything else `run` throws meanwhile, the page's own
   * fault, stays as it is.
   */
  #droppedUnder(api: RpcStub<CoreApi>, error: unknown): unknown {
    const broken = this.#brokenWith.get(api);
    if (
      broken === undefined ||
      error !== broken.error ||
      !isConnectionFailure(error)
    ) {
      return error;
    }
    if (this.#closed) {
      return this.#closing.signal.reason;
    }
    return new CoreDroppedError(error);
  }

  /**
   * Tells `onRefused` each time core refuses a call `withSession` ran for
   * the person's role. Returns what stops it listening.
   */
  onRoleRefused(onRefused: () => void): () => void {
    this.#roleRefusals.add(onRefused);
    return () => {
      this.#roleRefusals.delete(onRefused);
    };
  }

  /**
   * Asks the open connection whether it still answers, at once and every
   * {@link heartbeatMs} after, for as long as something depends on hearing
   * from core (an answer coming in, a question on its way). A socket can
   * die without saying so, the network gone under it, and a call on it
   * then waits for good; one that doesn't answer a ping in a few seconds
   * (`timeoutMs`) is let go of, as a dropped one is, so whoever waits on
   * it fails, the page connects again and says so, and a followed chat
   * picks up where it was. Noticed within 7.5 s at most. Returns what lets
   * go of it; once nothing holds it, it asks no more.
   */
  keepAlive(): () => void {
    this.#keptAlive += 1;
    if (this.#keptAlive === 1) {
      // A hidden tab's reconnect waits no more (`#untilShown`).
      this.#shown?.();
      void this.#probe();
      // Only while the tab is in front: one in the back is checked as it
      // comes back (`#back`).
      this.#heartbeat = setInterval(() => {
        if (this.#clock.visible()) {
          void this.#probe();
        }
      }, heartbeatMs);
    }
    let held = true;
    return () => {
      if (!held) {
        return;
      }
      held = false;
      this.#keptAlive -= 1;
      if (this.#keptAlive === 0) {
        clearInterval(this.#heartbeat);
        this.#heartbeat = undefined;
      }
    };
  }

  /**
   * Holds off the heartbeat while a large message goes out, such as a
   * file: a ping waits behind it on the socket, and a slow upload would
   * read as a dead connection. Meanwhile a ping waits as long as a slow
   * upload may take ({@link heldPingMs}), and one sent before it that
   * fails lets nothing go. Returns what lets go.
   */
  holdHeartbeat(): () => void {
    this.#held += 1;
    this.#holds += 1;
    let held = true;
    return () => {
      if (held) {
        held = false;
        this.#held -= 1;
      }
    };
  }

  /** Whether a connection is open now, one that answered and hasn't dropped. */
  get connected(): boolean {
    return !this.#closed && this.#live !== undefined;
  }

  /**
   * Tells `onAnswered` each time a connection answers from now on: the
   * first, or one made again after a drop. Returns what stops it listening.
   */
  onConnected(onAnswered: () => void): () => void {
    this.#answered.add(onAnswered);
    return () => {
      this.#answered.delete(onAnswered);
    };
  }

  /**
   * Tells `onEnded` once if the person's session ends while it listens.
   * Returns what stops it listening.
   */
  onEnded(onEnded: (why: SessionEnded) => void): () => void {
    this.#frames.add(onEnded);
    return () => {
      this.#frames.delete(onEnded);
    };
  }

  /**
   * Ends the person's session on the page, `why`: as when a new connection
   * finds it gone. Once only; a connection closed already changes nothing.
   */
  end(why: SessionEnded): void {
    if (this.#closed) {
      return;
    }
    // Forgotten at once, before anything the page then waits for (the tab
    // may close meanwhile); a page that forgot typed text writes none again.
    const signingOut = this.#signOutsPressed > 0;
    if (signingOut || why !== "expired") {
      stopTypedWrites();
    }
    forgetEnded(why, this.#person, signingOut);
    this.#close(endedErrors[why]());
    // A copy, emptied first: whoever stops a frame can't be told twice.
    const frames = [...this.#frames];
    this.#frames.clear();
    // Every frame is told, whatever stopping one of them throws: nothing
    // would tell those after it again.
    const failures: unknown[] = [];
    for (const frame of frames) {
      try {
        frame(why);
      } catch (error) {
        failures.push(error);
      }
    }
    void this.#leave(why);
    if (failures.length > 0) {
      throw new AggregateError(failures, "Stopping a frame failed.");
    }
  }

  /**
   * Sign out was pressed on this page: should it end now, it forgets
   * everyone's typed text. Returns what says core refused this one, which
   * changes nothing once the page has ended, and nothing twice.
   */
  signOutPressed(): () => void {
    this.#signOutsPressed += 1;
    let refused = false;
    return () => {
      if (refused || this.#closed) {
        return;
      }
      refused = true;
      this.#signOutsPressed -= 1;
    };
  }

  /**
   * Leaves the page as its session ended, `why`: the Apps' addresses this
   * browser opened forget what they kept, when the session ended for good
   * (not for someone else signed in, whose session an App's address
   * forgets at its next open); then the page loads again.
   */
  async #leave(why: SessionEnded): Promise<void> {
    if (why !== "principal-changed") {
      try {
        await forgetAppAddresses();
      } catch {
        // The page loads again all the same; an address forgets at its
        // next open.
      }
    }
    this.#onSessionEnded(why);
  }

  /**
   * How the person's session ended, found gone by a connection made again
   * (core closed none, or the page didn't hear it: a laptop asleep): run
   * out once its end has passed by the time of day, by more than the
   * clock's leeway; before then, or unknown, signed out. The time of day,
   * never the page's clock, which counts from the page's load.
   */
  #gone(): "signed-out" | "expired" {
    const end = Date.parse(this.#person?.expiresAt ?? "");
    return Date.now() >= end + expiryLeewayMs ? "expired" : "signed-out";
  }

  /**
   * Closes the connection for good: whoever waits for it, or asks later,
   * is refused with `reason`.
   */
  #close(reason: Error): void {
    this.#closed = true;
    this.#closing.abort(reason);
    this.#wake?.();
    this.#shown?.();
    clearInterval(this.#heartbeat);
    if (this.#live !== undefined) {
      disposeQuietly(this.#live);
      this.#live = undefined;
    }
  }

  /** The connection, with someone signed in on it, or refused. */
  async #signedIn(
    signal: AbortSignal,
    waiting: Waiting
  ): Promise<{ api: RpcStub<CoreApi>; session: Session; person: Identity }> {
    const { api, session, person } = await this.#current(signal, waiting);
    if (session === undefined || person === undefined) {
      throw authErrors.create("auth.unauthenticated");
    }
    return { api, session, person };
  }

  /**
   * The connection, unless `signal` gives up first or it closes. Checked
   * again once it is there, so what gave up in the same moment isn't sent
   * either.
   */
  async #current(
    signal: AbortSignal,
    { patient = false }: Waiting
  ): Promise<Connected> {
    this.#closing.signal.throwIfAborted();
    // A call given up on already wants nothing: it neither opens the
    // connection nor cuts a reconnect pause short.
    signal.throwIfAborted();
    // A person wants core now, such as trying again: a reconnect waiting
    // out its pause tries at once. Only a pause is cut short, so however
    // many ask, one attempt is made at a time. App frames never cut it.
    if (!patient) {
      this.#wake?.();
      // Asked in front while a reconnect still waits for the tab to be
      // shown: the browser showed it without saying so.
      if (this.#shown !== undefined && this.#clock.visible()) {
        this.#shown();
      }
    }
    // One wait that either ends, so a call that gave up during an outage
    // leaves nothing waiting on the connection behind it.
    const connected = await unlessAborted(
      this.#opened(),
      AbortSignal.any([signal, this.#closing.signal])
    );
    this.#closing.signal.throwIfAborted();
    signal.throwIfAborted();
    return connected;
  }

  async #opened(): Promise<Connected> {
    if (this.#connected === undefined) {
      this.#connected = this.#connect();
      this.#watchPage(
        () => {
          this.#back();
        },
        () => {
          this.#offline();
        }
      );
    }
    return await this.#connected;
  }

  /**
   * The pause before reconnect attempt `attempt`, unless the page comes
   * back or the connection closes first.
   */
  async #nap(attempt: number): Promise<void> {
    // Whether the page cut it short; nobody needs to know.
    const woken = Promise.withResolvers<boolean>();
    const timer = setTimeout(() => {
      woken.resolve(false);
    }, reconnectDelay(attempt));
    this.#wake = () => {
      woken.resolve(true);
    };
    try {
      await woken.promise;
    } finally {
      clearTimeout(timer);
      this.#wake = undefined;
    }
  }

  /**
   * Waits, while the tab is hidden and nothing depends on hearing from
   * core, until the tab is shown or the connection closes. An idle hidden
   * tab connects no more by itself, as TanStack Query's retries wait for
   * focus: the browser closes a background tab's socket every minute or
   * so, and each connection made again has every App frame and followed
   * chat subscribe again, which is work core does and bills, all night for
   * a tab left open. The page comes back to what is current through the
   * reconnect it makes then, as after any drop. While the person's own
   * work is under way (`keepAlive`: a question on its way, an answer
   * coming in) it connects again as in front, so a question sent before
   * they switched tab still goes, and an answer still comes in. Going
   * online doesn't end the wait, nor does a call made while the tab is
   * hidden: a followed chat asks again at once, and would reconnect the
   * hidden tab; what is asked waits for the tab to be shown. A person's
   * call while it is in front ends it (`#current`), as does the page
   * shown (`#back`).
   */
  async #untilShown(): Promise<void> {
    if (this.#closed || this.#keptAlive > 0 || this.#clock.visible()) {
      return;
    }
    // Whether the page came back or the connection closed; nobody needs to know.
    const shown = Promise.withResolvers<boolean>();
    this.#shown = () => {
      shown.resolve(true);
    };
    try {
      await shown.promise;
    } finally {
      this.#shown = undefined;
    }
  }

  /**
   * A connection that answered, tried until one does: at once the first
   * time, or after a pause for reconnect `attempt`. Only one that answered
   * is handed on: Cap'n Web keeps what is sent while a socket is still
   * connecting, and fails it all at once when it doesn't connect.
   */
  async #connect(attempt?: number): Promise<Connected> {
    let next = attempt;
    for (;;) {
      if (next !== undefined) {
        // oxlint-disable-next-line no-await-in-loop -- one attempt at a time
        await this.#nap(next);
        // oxlint-disable-next-line no-await-in-loop -- one attempt at a time
        await this.#untilShown();
      }
      next = (next ?? -1) + 1;
      if (this.#closed) {
        // Closed while waiting: a new connection would never be closed.
        throw closedError();
      }
      this.#setReach("checking");
      const api = this.#connectCore();
      let connected: Connected;
      try {
        // Whether the onboarding is behind the company on the first only:
        // the shell's first page needs it beside who is signed in.
        // oxlint-disable-next-line no-await-in-loop -- one attempt at a time
        connected = await answered(
          api,
          this.#person === undefined && this.#asksOnboarding()
        );
      } catch {
        disposeQuietly(api);
        this.#setReach("unreachable");
        continue;
      }
      if (this.#closed) {
        // Closed while it answered: nobody may get it, nothing closes it.
        disposeQuietly(api);
        throw closedError();
      }
      const { person } = connected;
      if (
        this.#person !== undefined &&
        person?.userId !== this.#person.userId
      ) {
        disposeQuietly(api);
        const why = person === undefined ? this.#gone() : "principal-changed";
        this.end(why);
        throw endedErrors[why]();
      }
      // Signed in: only their own typed text stays in this browser, and who
      // they are is as this connection says, its session's end with it.
      // Nobody (and nobody known before, or the session ended above):
      // whoever was last signed in left this page signed out, wherever the
      // next person signs in.
      if (person === undefined) {
        forgetSignedOut();
      } else {
        forgetPins(person.userId);
        forgetAppPins(person.userId);
        forgetTyped({ but: person.userId });
        // Before any page reads a chat one of them was starting; not on
        // each new connection, as the page has them by then.
        if (this.#person === undefined) {
          restoreQuestions(person.userId);
        }
        this.#person = person;
      }
      this.#live = api;
      this.#setReach("reachable");
      // Registered after the answer, it still hears of a break before it.
      api.onRpcBroken((reason) => {
        if (!this.#brokenWith.has(api)) {
          this.#brokenWith.set(api, { error: reason });
        }
        this.#lost(api);
      });
      for (const onAnswered of this.#answered) {
        onAnswered();
      }
      return connected;
    }
  }

  /**
   * `api` broke: from now on, whoever asks waits for the next connection.
   * A connection that isn't the open one any more changes nothing.
   */
  #lost(api: RpcStub<CoreApi>): void {
    if (this.#closed || this.#live !== api) {
      return;
    }
    // Core closed it as the session ended: the page ends now, every App
    // frame stopped and what it showed gone, never after a reconnect's
    // pause and a look.
    const ended = this.#endedAs(api);
    if (ended !== undefined) {
      this.end(ended);
      return;
    }
    this.#live = undefined;
    this.#setReach("unreachable");
    this.#connected = this.#connect(0);
    void settled(this.#connected);
  }

  /**
   * The page came back to the tab or online: a reconnect waiting for its
   * pause tries now, and a socket that died while the tab slept, or with
   * the network, which doesn't always say so, is asked whether it still
   * answers, rather than leaving the person's next click to hang on it.
   */
  #back(): void {
    this.#wake?.();
    // Online in a hidden tab is no reason to connect (`#untilShown`).
    if (this.#shown !== undefined && this.#clock.visible()) {
      this.#shown();
    }
    void this.#probeOrDrop();
  }

  /**
   * Looks whether the open connection still answers (`#probe`). A look
   * that itself fails (the socket couldn't even be asked) finds no socket
   * that answers: it is let go of as one that broke, and the page
   * connects again.
   */
  async #probeOrDrop(): Promise<void> {
    const api = this.#live;
    try {
      await this.#probe();
    } catch {
      if (api !== undefined) {
        this.#drop(api);
      }
    }
  }

  /**
   * Asks the open connection whether it still answers, and lets it go only
   * when it is dead, never when the page or core merely stood still, as
   * T3 Code checks a silent socket: its ping unanswered for `timeoutMs` of
   * the page running in front ({@link answersWithin}), and then a fresh
   * request to core answered, or failed by the network, while the socket
   * still says nothing. Core too busy to answer either leaves it be.
   */
  async #probe(): Promise<void> {
    const api = this.#live;
    if (api === undefined) {
      return;
    }
    const holds = this.#holds;
    const ping = api.ping();
    // Its answer, however late: one that comes while core is asked over
    // HTTP still says the socket works.
    let heard = false;
    const hear = async (): Promise<void> => {
      await settled(ping);
      heard = true;
    };
    void hear();
    if (
      // Behind a large message, a ping waits as long as a slow upload may
      // take, so a socket that died while one went is still let go of.
      (await this.#answersWithin(
        ping,
        this.#held > 0 ? heldPingMs : timeoutMs
      )) ||
      // Behind a large message that went out meanwhile, a ping is late,
      // not lost.
      this.#holds !== holds ||
      this.#live !== api ||
      (await this.#checkHost()) === "busy" ||
      heard
    ) {
      return;
    }
    this.#drop(api);
  }

  /**
   * Whether `asked` settles before `ms` of the page running in front have
   * passed: time in the back, and time the page stood still, don't count.
   */
  async #answersWithin(asked: Promise<unknown>, ms: number): Promise<boolean> {
    const answer = Promise.withResolvers<boolean>();
    const hear = async (): Promise<void> => {
      await settled(asked);
      answer.resolve(true);
    };
    void hear();
    let waited = 0;
    let last = this.#clock.now();
    const looking = setInterval(() => {
      const now = this.#clock.now();
      const gap = now - last;
      last = now;
      if (this.#clock.visible() && gap <= stallMs) {
        waited += gap;
      }
      if (waited >= ms) {
        answer.resolve(false);
      }
    }, tickMs);
    try {
      return await answer.promise;
    } finally {
      clearInterval(looking);
    }
  }

  /**
   * The browser went offline: no socket works now, though one may not say
   * so, so the open one is let go of at once, and the page reconnects as
   * the browser comes back online.
   */
  #offline(): void {
    if (this.#live !== undefined) {
      this.#drop(this.#live);
    }
  }

  /** Lets go of `api`, which answers no more, as a connection that broke. */
  #drop(api: RpcStub<CoreApi>): void {
    this.#lost(api);
    disposeQuietly(api);
  }
}

/**
 * Who is signed in, as the shell knows it: none for nobody; not
 * `connected` when core couldn't say.
 */
export interface ShellStatus {
  connected: boolean;
  identity?: Identity;
}

/** Whether core answers, how people sign in here, and who is signed in. */
export interface CoreStatus extends ShellStatus {
  signInOptions: SignInOption[];
  /** Whether a guest can sign in here with a code sent by email. */
  guestSignIn: boolean;
}

/** The connections that said once who is signed in on them. */
const toldOnce = new WeakSet<CoreConnection>();

/**
 * Who is signed in on `core`, or `undefined` for nobody: the first time,
 * who its connection found as it opened (`person`), asked in the same
 * round trip that opened it, so the first page waits for no call of its
 * own; from then on, core asked now.
 */
const signedInAs = async (
  core: CoreConnection,
  signal: AbortSignal
): Promise<Identity | undefined> => {
  const first = !toldOnce.has(core);
  toldOnce.add(core);
  try {
    return first
      ? await core.person(signal)
      : await core.withSession(
          async (session) => await session.whoami(),
          signal,
          { repeatable: true }
        );
  } catch (error) {
    if (authErrors.codeOf(error) === "auth.unauthenticated") {
      return undefined;
    }
    throw error;
  }
};

/** Asks core once, as long as `signal` allows. */
const askCoreStatus = async (
  core: CoreConnection,
  signal: AbortSignal
): Promise<CoreStatus> => {
  const api = await core.api(signal);
  const [pong, signInOptions, guestSignIn, identity] = await Promise.all([
    api.ping(),
    api.signInOptions(),
    api.guestSignIn(),
    signedInAs(core, signal),
  ]);
  return { connected: pong === "pong", signInOptions, guestSignIn, identity };
};

/** How long to wait before asking core for its status again, each time. */
const statusRetryMs = [250, 500, 1000] as const;

/**
 * What `ask` finds out from core, each try within its few seconds. Core
 * failing or out of reach is asked again a few times, with a growing
 * pause, before it counts as unreachable (`unreachable`): one failed
 * request must not look like nobody being signed in. A connection that
 * hangs past the timeout counts as unreachable at once; it has had its
 * few seconds.
 */
const askedWithRetries = async <T>(
  ask: (signal: AbortSignal) => Promise<T>,
  unreachable: T
): Promise<T> => {
  try {
    return await retrying(
      async () => {
        const signal = deadline();
        return await unlessAborted(ask(signal), signal);
      },
      statusRetryMs,
      (failure) =>
        isTransient(failure) && !(failure instanceof CoreTimeoutError)
    );
  } catch {
    return unreachable;
  }
};

/**
 * Asks core over RPC whether it answers, how people sign in here and who is
 * signed in, for the pages outside the shell: someone signed in or not.
 */
export const loadCoreStatus = async (
  core: CoreConnection
): Promise<CoreStatus> =>
  await askedWithRetries(async (signal) => await askCoreStatus(core, signal), {
    connected: false,
    signInOptions: [],
    guestSignIn: false,
  });

/** Who is signed in on `core` (`signedInAs`), for the shell. */
const loadShellStatus = async (core: CoreConnection): Promise<ShellStatus> =>
  await askedWithRetries<ShellStatus>(
    async (signal) => ({
      connected: true,
      identity: await signedInAs(core, signal),
    }),
    { connected: false }
  );

/**
 * How long what the frame read for every page (who is signed in, the
 * sidebar's counts, the chat's models) is shown as it is before it is read
 * again, behind the page, on the way to another one.
 */
export const frameReadMs = 30_000;

/** What core last said of who is signed in, per connection, and when. */
interface KnownStatus {
  status: ShellStatus;
  at: number;
  /** The ask behind the page under way, if one is. */
  asking?: Promise<void>;
}

const knownStatuses = new WeakMap<CoreConnection, KnownStatus>();

/** The connections whose role refusals the shell listens for. */
const listening = new WeakSet<CoreConnection>();

/** Asks core again behind the page, keeping what it says once it answers. */
const askAgainBehind = async (
  core: CoreConnection,
  known: KnownStatus
): Promise<void> => {
  const status = await loadShellStatus(core);
  if (knownStatuses.get(core) !== known) {
    return;
  }
  if (!status.connected) {
    // Core couldn't say: what it said last stands, and the next page asks.
    known.asking = undefined;
  } else if (status.identity === undefined) {
    // Nobody now: the next page asks core itself, and is sent to sign in.
    knownStatuses.delete(core);
  } else {
    // oxlint-disable-next-line no-use-before-define -- each starts the other, only once both exist
    remember(core, status);
  }
};

/** Asks core again behind the page now, unless an ask is under way. */
const askNowBehind = (core: CoreConnection): void => {
  const known = knownStatuses.get(core);
  if (known !== undefined && known.asking === undefined) {
    known.asking = askAgainBehind(core, known);
  }
};

/**
 * Keeps what core said of who is signed in, and asks again as soon as core
 * refuses a call for the person's role.
 */
const remember = (core: CoreConnection, status: ShellStatus): void => {
  knownStatuses.set(core, { status, at: Date.now() });
  if (!listening.has(core)) {
    listening.add(core);
    core.onRoleRefused(() => {
      askNowBehind(core);
    });
  }
};

/**
 * Who is signed in, for the shell, asked on every way to a page: the first
 * time as the connection found as it opened (`signedInAs`), and core
 * itself every time after until it answered with someone signed in; from
 * then on that answer serves at once. Core is asked again
 * behind the page on the first way to a page once the answer is older than
 * {@link frameReadMs}, and at once when core refuses a call for the
 * person's role (a role lowered under the page): a changed role, team or
 * name shows from the page opened after that answer. A tab left alone shows
 * what it knew until one of those happens. While core is out of reach the
 * answer still serves, and each page shows its own reads failing. A round
 * trip on every click bought nothing a person could see: a session that
 * ends (signed out, revoked, removed, someone else signed in) is no answer
 * this waits for, as core closes the connection on it within seconds
 * (`sessionRecheckMs`) and the connection, once it reconnects, ends the
 * page (`CoreConnection`).
 */
export const shellStatus = async (
  core: CoreConnection
): Promise<ShellStatus> => {
  const known = knownStatuses.get(core);
  if (known === undefined) {
    const status = await loadShellStatus(core);
    if (status.connected && status.identity !== undefined) {
      remember(core, status);
    }
    return status;
  }
  if (Date.now() - known.at >= frameReadMs) {
    askNowBehind(core);
  }
  return known.status;
};

/**
 * `read` on the signed-in person's API over `core`, within a few seconds
 * all told (or as long as `signal` allows): the wait for a connection and
 * for the answer, and, the connection dropping under it, the wait for the
 * next and its answer there, as a read is safe twice (`repeatable`); a
 * page's loader is made again on every reload anyway. Given up on while it
 * waits for a connection, `read` isn't sent, once core is back, and core
 * counts as out of reach; sent already on a connection that looked open,
 * only its answer is no longer waited for, and the timeout says it was
 * asked (`CoreTimeoutError.asked`).
 */
export const readWithin = async <T>(
  core: Pick<CoreConnection, "withSession">,
  read: (session: Session) => Promise<T>,
  signal = deadline()
): Promise<T> => {
  // How many tries of `read` went out and haven't been answered yet.
  let waitingOnCore = 0;
  const sent = async (session: Session): Promise<T> => {
    waitingOnCore += 1;
    try {
      return await read(session);
    } finally {
      waitingOnCore -= 1;
    }
  };
  try {
    return await unlessAborted(
      core.withSession(sent, signal, { repeatable: true }),
      signal
    );
  } catch (error) {
    throw error instanceof CoreTimeoutError && waitingOnCore > 0
      ? new CoreTimeoutError(error.ms, { asked: true })
      : error;
  }
};

/**
 * Ends this browser's session and the tab's connection, which stops every
 * App frame on it, has the Apps' addresses forget, forgets what the
 * browser kept, everyone's typed text with it, and loads the page again,
 * signed out: as when core ends the session under the page. Marked as
 * pressed before core is asked, so however the page ends meanwhile (core
 * closing the connection as the session ran out, or ended in a tab that
 * knew someone else), it forgets everyone's typed text at once; a sign-out
 * core refuses, or that never reaches it, keeps the person's text and the
 * page.
 */
export const signOut = async (core: CoreConnection): Promise<void> => {
  const refused = core.signOutPressed();
  let response: Response;
  try {
    response = await fetch("/api/auth/sign-out", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
  } catch (error) {
    refused();
    throw error;
  }
  // Core didn't sign the person out (it failed, or a proxy answered).
  if (!response.ok) {
    refused();
    throw new Error(`Signing out failed (${response.status}).`);
  }
  // Signed out: nobody's typed text stays, though the page may have ended
  // already (as its session ran out) and kept the person's; a page that
  // forgot typed text writes none again.
  stopTypedWrites();
  forgetTyped();
  core.end("signed-out");
};
