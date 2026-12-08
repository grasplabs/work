import type { LinkIntent } from "@grasp-os/shared/app-link-limits";
import type { LinkDecision } from "@grasp-os/shared/app-links";
import { appErrors } from "@grasp-os/shared/apps";
import type { App } from "@grasp-os/shared/apps";
import type {
  DecisionAnswerInput,
  DecisionConfirmation,
  DecisionReview,
  DecisionView,
} from "@grasp-os/shared/decisions";
import { authErrors, isExpectedError } from "@grasp-os/shared/errors";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  jsonBytes,
  pageBuildSchema,
  rateLimited,
  pageErrors,
  pageLimits,
} from "@grasp-os/shared/pages";
import type {
  OpenableApp,
  PageBuild,
  PageDelivery,
  AppErrorLog,
  AppVersionPush,
  PageBundle,
  PagesApi,
} from "@grasp-os/shared/pages";
import type { Identity } from "@grasp-os/shared/rpc";
import { TokenBuckets } from "@grasp-os/shared/token-bucket";

import { openFrame, renewalFor, saveAddressOf } from "./app-hosts.ts";
import { sealedPages } from "./app-releases.ts";
import { appFor, listApps, usableApp } from "./apps.ts";
import { appHost } from "./durable-objects.ts";
import type { GuestRpc } from "./guest-access.ts";
import { isStub } from "./page-callbacks.ts";
import type { PageCallback } from "./page-callbacks.ts";
import {
  deliveryOf,
  delivering,
  requireDelivery,
  standingOf,
} from "./page-delivery.ts";
import type { FrameBuild } from "./page-delivery.ts";
import { stageSealedFrame } from "./page-frame.ts";
import { pageLink } from "./page-links.ts";
import {
  QuerySubscriptions,
  hasRoleNow,
  pageReads,
} from "./query-subscriptions.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import { Subscription } from "./subscription.ts";
import {
  confirmPageDecision,
  decidePageRun,
  reviewPageDecision,
} from "./workflows/page-decisions.ts";

// What the frontend's page host reaches for the frames it runs (see
// @grasp-os/runtime/page): an App's page to load, its current version,
// how a frame's build stands, the decisions its runs ask on the page,
// and a frame's cookie renewed. Next to them, never on the frame bridge
// and for the App's builders only, its error log (`errors`): its pages'
// problems. What a frame asks of its App itself (its calls, live queries,
// streams, files and problems) goes to the App's own address
// (app-hosts.ts), never through the page.
//
// What a page may ask is bounded here and in the App's host, never only
// on the page, which a person can change: each person's requests of an
// App by rate (`admitted`), an answer by its size in bytes
// (`withinAnswer`). Who is asking is always the session core checked; a
// page names only its App, and has a role in it or is refused.
//
// Anyone with a role in the App (app-access.ts) uses its pages: opens
// them, calls its functions, reports problems, and starts, follows and
// answers its workflow runs (workflows/page-decisions.ts). Only its
// builders read its error log.
//
// A page's build needs nobody's approval: it reaches only its App's
// functions, as its viewer (page-delivery.ts says why that is enough).
// What still keeps the App's data from a page is its release revoked:
// every call here that reaches the App's data or its runs passes that
// gate. The build a decision is asked for is the one the page's own
// bundle named (`open`), never what the frame says.
//
// A callback the App keeps (a page's subscription) outlives the call
// that passed it, so each push through it checks again that the person
// still has a role in the App (`followVersion`), once per reading of the
// connection's session (at most every `sessionRecheckMs`) per App and
// connection. Once they don't (signed out, unshared, a team left, a role
// changed, a source they can't read), the callback is released and
// forwards nothing more: losing access stops a page within a few
// seconds, whatever the App does.

/**
 * Most Apps one connection follows the current version of at once
 * (`watchVersion`): the page follows each App its tab's frames run once,
 * however many frames of it are open, so this only bounds a page that
 * follows over and over.
 */
const maxVersionSubscriptions = 20;

/**
 * Counts one request of the person's of App `app`'s pages (`admitted`),
 * for an App whose role core checks already, or checks beside it: a
 * page's call (`PageFrameRpc.call`), a call of a draft's preview.
 * `page.rate_limited` past what one person's pages of an App may ask.
 */
export const countedRequest = async (
  env: Env,
  by: Pick<Identity, "userId">,
  app: AppId
): Promise<void> => {
  if (!(await appHost(env, app).admitRequest(by.userId))) {
    throw rateLimited();
  }
};

/**
 * The App `app` names, for the person, once the App's host has counted
 * this request of theirs, before anything is read: `page.rate_limited`
 * past what one person's pages of an App may ask
 * (`pageLimits.requests`), `app.not_found` for what names no App.
 */
const admittedApp = async (
  env: Env,
  by: Identity,
  app: unknown
): Promise<App> => {
  const named = appIdSchema.safeParse(app);
  if (!named.success) {
    throw appErrors.create("app.not_found");
  }
  await countedRequest(env, by, named.data);
  return await usableApp(env, by, named.data);
};

/** `admittedApp`, for its ID. */
export const admitted = async (
  env: Env,
  by: Identity,
  app: unknown
): Promise<AppId> => {
  const { id } = await admittedApp(env, by, app);
  return id;
};

/** `answer`, if it is no more than a page takes in one call. */
export const withinAnswer = <Answer>(answer: Answer): Answer => {
  if (jsonBytes(answer, pageLimits.answerBytes) > pageLimits.answerBytes) {
    throw pageErrors.create("page.answer_too_large");
  }
  return answer;
};

/**
 * A running App's pages, built from its current version: only a build
 * that gets the App's data now (its release not revoked), once this
 * request of theirs is counted (`admitted`). One that doesn't is refused
 * before its code is where a frame can load it; one that does is put
 * there, from what its release sealed, which its manifest names and is
 * read only when its frame isn't staged already (`stageSealedFrame`), and
 * handed to the frame at the App's own address with a code for this
 * person's session (`openFrame`), its document marked with that build
 * and version. Which route the frame shows is its router's, from
 * the page's address: the routes are the App's code, which reads what it
 * is given as anyone's link (spec 10.7.7), so core never reads the
 * address.
 */
const openPage = async (
  env: Env,
  by: Identity & { sessionId: string },
  app: unknown
): Promise<PageBundle> => {
  const {
    id,
    name: appName,
    currentVersion: version,
  } = await admittedApp(env, by, app);
  if (version === null) {
    throw appErrors.create("app.not_running");
  }
  // A version with no pages seals none.
  const sealed = await sealedPages(env, id, version);
  if (sealed === undefined) {
    throw pageErrors.create("page.not_found");
  }
  const { artifact } = sealed;
  const build = { artifact, version };
  await requireDelivery(env, by, id, build, {
    operation: "open",
    stage: "admission",
  });
  const frame = await stageSealedFrame(env, id, artifact, sealed);
  return {
    app: id,
    name: appName,
    version,
    artifact,
    frame: await openFrame(env, by, {
      app: id,
      kind: "published",
      frame,
      artifact,
      updates: false,
      run: { kind: "release", build },
    }),
  };
};

/**
 * Follows `app`'s current version for `by`'s page (`PagesApi.watchVersion`,
 * spec 11.5), through the connection's way to the App's host
 * (`QuerySubscriptions.follow`), which tells it when another version was
 * made current and when the person's access may have dropped. Threat
 * model, and how each is closed:
 *
 * - Someone without a role in the App learns its version: every push is
 *   read as the person behind the connection then (its session read again
 *   and the App's rules, `getApp`), never from the event; once they lost
 *   the App (or their session, or it is someone else's) the refusal is
 *   the last push and the page's callback is let go of.
 * - An event that is forged, late or twice: it only makes core read the
 *   version again; only core reaches an App's host.
 * - A missed event: the version is pushed at once, and again on every
 *   look the host's restart or a revocation causes; a page that connects
 *   again follows anew, and gets it at once.
 * - Pushes out of order: one at a time, each read when its turn comes,
 *   so the last the page gets is the newest.
 * - A page that follows without end: at most `maxVersionSubscriptions`
 *   per connection, each let go of when it is released, its callback is
 *   gone, or the connection closes.
 */
const followVersion = (
  env: Env,
  check: SessionCheck,
  by: Identity,
  app: AppId,
  stub: PageCallback,
  queries: QuerySubscriptions,
  subscriptions: Set<Disposable>
): Subscription => {
  const toPage = stub.dup();
  const state: { live: boolean; following?: Disposable; turn: Promise<void> } =
    { live: true, turn: Promise.resolve() };
  const held: Disposable = {
    [Symbol.dispose]: () => {
      if (!state.live) {
        return;
      }
      state.live = false;
      subscriptions.delete(held);
      state.following?.[Symbol.dispose]();
      toPage[Symbol.dispose]();
    },
  };
  const release = (): void => {
    held[Symbol.dispose]();
  };
  /** What to push now: the version as the person may read it, if read. */
  const read = async (
    recheck: boolean
  ): Promise<AppVersionPush | undefined> => {
    try {
      const person = await check();
      if (person.userId !== by.userId) {
        throw authErrors.create("auth.principal_changed");
      }
      const { currentVersion } = await usableApp(env, person, app);
      return { type: "current", version: currentVersion, recheck };
    } catch (error) {
      if (!isExpectedError(error)) {
        // Read again at the next event: the database away for a moment
        // is no lost role.
        log.warn("page.version_read_failed", {
          appId: app,
          ...errorFields(error),
        });
        return undefined;
      }
      return {
        type: "refused",
        error: { code: error.code, message: error.message },
      };
    }
  };
  const pushNow = async (recheck: boolean): Promise<void> => {
    const sent = state.live ? await read(recheck) : undefined;
    if (sent === undefined || !state.live) {
      return;
    }
    try {
      await toPage(sent);
    } catch {
      // The page didn't take it: gone, or its callback failed.
      release();
      return;
    }
    if (sent.type === "refused") {
      release();
    }
  };
  const push = async (recheck: boolean): Promise<void> => {
    const before = state.turn;
    const mine = (async (): Promise<void> => {
      await before;
      await pushNow(recheck);
    })();
    state.turn = mine;
    await mine;
  };
  subscriptions.add(held);
  state.following = queries.follow(
    by,
    app,
    async () => {
      await push(true);
    },
    release,
    async () => {
      await push(false);
    }
  );
  void push(false);
  return new Subscription(async () => {
    release();
    await Promise.resolve();
  });
};

/**
 * How often a person may list the Apps they may open: one listing checks
 * every App they have a role in, so each person's listings are counted,
 * in this isolate, apart from their requests of any one App.
 */
const openableReads = new TokenBuckets({ burst: 10, perMinute: 30 });

/**
 * How often a person's pages may ask whether a frame's build still gets
 * its App's data (`PagesApi.delivery`), in this isolate, apart from their
 * requests of the App: a page asks on core's own push of the App's
 * version, or once for a request of the frame's core refused, so a page
 * following a few new versions in two tabs never spends its next open.
 */
const deliveryChecks = new TokenBuckets({ burst: 20, perMinute: 60 });

/**
 * The live Apps `by` may open now (`PagesApi.opensApps`): each App they
 * have a role in that is live, checked as opening it is (`usableApp`),
 * so one they would be refused (one they can't read, or for a guest one
 * that holds a source) isn't listed. Counted apart (`openableReads`).
 */
const openableApps = async (env: Env, by: Identity): Promise<OpenableApp[]> => {
  if (!openableReads.take(by.userId)) {
    throw rateLimited();
  }
  const found = await listApps(env, by);
  const live = found.filter(
    ({ currentVersion, archived }) => currentVersion !== null && !archived
  );
  const opens = await Promise.all(
    live.map(async ({ id }) => await hasRoleNow(env, by, id, "user"))
  );
  return live
    .filter((_, at) => opens[at] === true)
    .map(({ id, name, description }) => ({ app: id, name, description }));
};

const errorLog = async (
  env: Env,
  by: Identity,
  app: unknown
): Promise<AppErrorLog> => {
  const { id } = await appFor(env, by, app, "builder");
  return await appHost(env, id).errors();
};

/**
 * A signed-in person's `pages`. Like the other APIs of a session, every
 * call checks the session first and hands the identity that check returned
 * on; each function checks the person's role.
 */
export class PagesRpc extends CoreRpcTarget implements PagesApi {
  readonly #env: Env;
  readonly #check: SessionCheck;
  /** The connection's check for a method a guest may call too (guest-access.ts). */
  readonly #open: (method: GuestRpc) => SessionCheck;
  /** The session the connection is signed in with, which a frame's code is bound to. */
  readonly #sessionId: string;

  /** This connection's version subscriptions that haven't been released. */
  readonly #versionSubscriptions = new Set<Disposable>();

  /** How this connection follows its Apps' versions (query-subscriptions.ts). */
  readonly #queries: QuerySubscriptions;

  constructor(
    env: Env,
    check: SessionCheck,
    /**
     * The check for `method`, which lets a guest through for what
     * guest-access.ts opens to them; `check` refuses them.
     */
    open: (method: GuestRpc) => SessionCheck,
    sessionId: string
  ) {
    super();
    this.#env = env;
    this.#check = check;
    this.#open = open;
    this.#sessionId = sessionId;
    // What follows the App's version for the page (`followVersion`).
    this.#queries = new QuerySubscriptions(
      env,
      pageReads(env, open("pages.watchVersion"))
    );
  }

  async open(app: string): Promise<PageBundle> {
    return await withPerson(
      this.#open("pages.open"),
      async (by) =>
        await openPage(this.#env, { ...by, sessionId: this.#sessionId }, app)
    );
  }

  async opensApps(): Promise<OpenableApp[]> {
    return await withPerson(
      this.#open("pages.opensApps"),
      async (by) => await openableApps(this.#env, by)
    );
  }

  /**
   * `answer`, once this request of the person's is counted (`admitted`),
   * if `build` of App `app`, which the page's own bundle named, gets the
   * App's data now (`delivering`): read before and after `answer`.
   */
  async #forBuild<Answer>(
    method: GuestRpc,
    app: string,
    build: PageBuild,
    operation: string,
    answer: (by: Identity, id: AppId, named: FrameBuild) => Promise<Answer>
  ): Promise<Answer> {
    return await withPerson(this.#open(method), async (by) => {
      const id = await admitted(this.#env, by, app);
      const named: FrameBuild = pageErrors.parse(
        "page.invalid",
        pageBuildSchema,
        build
      );
      return await delivering(
        this.#env,
        by,
        id,
        named,
        operation,
        async () => await answer(by, id, named)
      );
    });
  }

  async delivery(app: string, build: PageBuild): Promise<PageDelivery> {
    return await withPerson(this.#open("pages.delivery"), async (by) => {
      // Counted apart from the App's requests (`deliveryChecks`), first;
      // then the person's role in the App, as every call's: someone who
      // lost it hears that, never how the App's build stands. Nobody's
      // frame of an archived App is delivered anything.
      if (!deliveryChecks.take(by.userId)) {
        throw rateLimited();
      }
      const { id } = await usableApp(this.#env, by, app);
      const named = pageErrors.parse("page.invalid", pageBuildSchema, build);
      return deliveryOf(await standingOf(this.#env, id, named));
    });
  }

  async reviewDecision(
    app: string,
    build: PageBuild,
    run: string,
    decision: string,
    answer: DecisionAnswerInput
  ): Promise<DecisionReview> {
    return await this.#forBuild(
      "pages.reviewDecision",
      app,
      build,
      "reviewDecision",
      async (by, id, { version }) =>
        await reviewPageDecision(
          this.#env,
          by,
          { app: id, version },
          run,
          decision,
          answer
        )
    );
  }

  async confirmDecision(
    app: string,
    build: PageBuild,
    run: string,
    decision: string,
    revision: string,
    answer: DecisionAnswerInput
  ): Promise<DecisionConfirmation> {
    return await this.#forBuild(
      "pages.confirmDecision",
      app,
      build,
      "confirmDecision",
      async (by, id, { version }) =>
        await confirmPageDecision(
          this.#env,
          by,
          { app: id, version },
          run,
          decision,
          revision,
          answer
        )
    );
  }

  async decide(
    app: string,
    build: PageBuild,
    run: string,
    decision: string,
    answer: DecisionAnswerInput,
    confirmation?: string
  ): Promise<DecisionView> {
    return await this.#forBuild(
      "pages.decide",
      app,
      build,
      "decide",
      async (by, id, { version }) =>
        await decidePageRun(
          this.#env,
          by,
          { app: id, version },
          run,
          decision,
          answer,
          confirmation
        )
    );
  }

  async renew(address: string): Promise<string> {
    return await withPerson(
      this.#open("pages.renew"),
      async (by) =>
        await renewalFor(
          this.#env,
          { userId: by.userId, sessionId: this.#sessionId },
          address
        )
    );
  }

  async checkLink(
    app: string,
    build: PageBuild,
    resource: string,
    url: string
  ): Promise<LinkDecision> {
    return await this.#forBuild(
      "pages.checkLink",
      app,
      build,
      "link",
      async (by, id) => await pageLink(this.#env, by, id, { resource, url })
    );
  }

  async openLink(
    app: string,
    build: PageBuild,
    resource: string,
    url: string,
    intent: LinkIntent
  ): Promise<LinkDecision> {
    return await this.#forBuild(
      "pages.openLink",
      app,
      build,
      "link",
      async (by, id) =>
        await pageLink(this.#env, by, id, { resource, url, intent })
    );
  }

  /**
   * The address Grasp's page saves file `file` of the App's files
   * resource `resource` from, for the page's frame running `build`, once
   * the person clicked to save it there: checked as a download of it is,
   * counted against their requests, and good for 30 s (app-hosts.ts
   * `saveAddressOf`).
   */
  async saveFile(
    app: string,
    build: PageBuild,
    resource: string,
    file: string
  ): Promise<string> {
    return await this.#forBuild(
      "pages.saveFile",
      app,
      build,
      "file",
      async (by, id, named) => {
        const { requireSaveable } = await import("./app-file-route.ts");
        return await saveAddressOf(
          this.#env,
          id,
          by.userId,
          named,
          await requireSaveable(this.#env, by, id, { resource, file })
        );
      }
    );
  }

  async watchVersion(
    app: string,
    onVersion: (push: AppVersionPush) => void
  ): Promise<Subscription> {
    const check = this.#open("pages.watchVersion");
    return await withPerson(check, async (by) => {
      // Following is a request like any other: a page that follows and
      // lets go over and over is held to what a person may ask.
      const id = await admitted(this.#env, by, app);
      if (!isStub(onVersion)) {
        throw pageErrors.create("page.invalid");
      }
      if (this.#versionSubscriptions.size >= maxVersionSubscriptions) {
        throw pageErrors.create("page.too_many_subscriptions");
      }
      return followVersion(
        this.#env,
        check,
        by,
        id,
        onVersion,
        this.#queries,
        this.#versionSubscriptions
      );
    });
  }

  async errors(app: string): Promise<AppErrorLog> {
    return await withPerson(
      this.#check,
      async (by) => await errorLog(this.#env, by, app)
    );
  }
}
