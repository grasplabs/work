import { appErrors } from "@grasp-os/shared/apps";
import {
  authErrors,
  isExpectedError,
  requestErrors,
} from "@grasp-os/shared/errors";
import type { CodedError } from "@grasp-os/shared/errors";
import { functionRequestMaxBytes } from "@grasp-os/shared/function-limits";
import type { AppId } from "@grasp-os/shared/ids";
import {
  frameSocketCloseCodes,
  pageLiveProtocol,
} from "@grasp-os/shared/page-limits";
import {
  pageErrors,
  pageHrefSchema,
  pageProblemSchema,
  rateLimited,
} from "@grasp-os/shared/pages";
import type { PageFrameApi, QuerySnapshotPush } from "@grasp-os/shared/pages";
import { boundedText, jsonOf } from "@grasp-os/shared/request-body";
import type { Identity } from "@grasp-os/shared/rpc";
import { z } from "zod";

import { auditStaffRoute } from "../../audit/staff-audit.ts";
import { errorResponse } from "../../http/errors.ts";
import { appObject, appPreview } from "../../platform/durable-objects.ts";
import { connectionAuthority, serveRpc } from "../../rpc.ts";
import { isStub } from "../../rpc/page-callbacks.ts";
import type { SessionCheck } from "../../rpc/session-check.ts";
import { Subscription } from "../../rpc/subscription.ts";
import { CoreRpcTarget, frameRpcAccounting } from "../../rpc/target.ts";
import { usableApp } from "../apps.ts";
import { readCall } from "../functions/call-admission.ts";
import type { FrameCaller } from "./address-route.ts";
import { buildOf, pageCall, statusOf } from "./calls.ts";
import { requireDelivery } from "./delivery.ts";
import type { FrameBuild, FrameRun } from "./delivery.ts";
import { QuerySubscriptions, pageReads } from "./query-subscriptions.ts";
import { countedRequest } from "./rpc.ts";

// A frame's own connection to its App, at the App's own address
// (address-route.ts, `pageLivePath`): the socket the runtime in the frame
// opens, over which its calls and live queries go, with no page between.
// Who calls is the person the address's cookie names, read again as every
// connection's session is (src/rpc.ts `connectionAuthority`); which build is
// core's mark the frame's document was handed (address-route.ts
// `frameMarkOf`), never what the frame says.

/** What a frame's connection holds (`PageFrameRpc`). */
interface FrameConnection {
  readonly env: Env;
  readonly check: SessionCheck;
  /** Who the address's cookie named as the connection opened. */
  readonly userId: string;
  readonly app: AppId;
  /** What the frame's calls run on, as core marked its build; none for code core didn't serve. */
  readonly run: FrameRun | undefined;
  /** The connection's live queries. */
  readonly queries: QuerySubscriptions;
}

/**
 * One frame's way to its App: a running App's page, or a builder's
 * preview of their draft, as its address and its build's mark say
 * (calls.ts says how one path for both is kept apart). Threat model,
 * and how each is closed:
 *
 * - Another App's frame, or a page of another site, connecting: the
 *   socket opens only for the App's own address's documents (`Origin`),
 *   with its cookie, for someone who may use the App there now
 *   (`frameLiveResponse`); another App's address is another origin, its
 *   cookie another host's.
 * - Frame A decided on frame B's build: every call is decided on the
 *   build this frame's document was marked with, never on what another
 *   frame of the App runs, so a frame whose build was revoked is refused
 *   while another frame's goes on.
 * - A preview reaching the App's real data: a draft's frame reads only
 *   its draft on the throwaway store (apps/drafts/runs.ts), and a frame at the
 *   draft's address runs nothing but the draft; a frame at the published
 *   address never runs the draft.
 * - A closed frame following on: what it follows (its live queries, the
 *   callbacks its server calls passed) is kept in `#held`, let go of all
 *   at once as the connection ends; a closed frame is refused every call,
 *   and its callbacks push nothing more.
 * - Another person: a call checks the connection's session as every call
 *   does, and is refused unless it is still the person the cookie named
 *   (`auth.principal_changed`).
 */
export class PageFrameRpc extends CoreRpcTarget implements PageFrameApi {
  readonly #connection: FrameConnection;
  /** What the frame follows, let go of when it closes. */
  readonly #held = new Set<Disposable>();
  #closed = false;

  constructor(connection: FrameConnection) {
    super();
    this.#connection = connection;
  }

  /**
   * Keeps `held` until the frame closes; a frame that closed while it was
   * being made (its call admitted, its subscription opened) lets go of it
   * at once.
   */
  #retain(held: Disposable): void {
    this.#held.add(held);
    if (this.#closed) {
      held[Symbol.dispose]();
    }
  }

  /** Refuses once the frame closed (`page.invalid`). */
  #assertOpen(): void {
    if (this.#closed) {
      throw pageErrors.create("page.invalid");
    }
  }

  /** The person behind the connection, still the cookie's, if it is open. */
  async #person(): Promise<Identity> {
    this.#assertOpen();
    const by = await this.#connection.check();
    // Closed while the session was checked: nothing goes on.
    this.#assertOpen();
    if (by.userId !== this.#connection.userId) {
      throw authErrors.create("auth.principal_changed");
    }
    return by;
  }

  /** The build of the App's release the frame runs, if its mark names one. */
  get #build(): FrameBuild | undefined {
    return buildOf(this.#connection.run);
  }

  /**
   * `subscription`, kept until it is released or the frame closes: the
   * page gets a hold that releases both.
   */
  async #hold(
    open: (ended: () => void) => Subscription | Promise<Subscription>
  ): Promise<Subscription> {
    // Told when the subscription ends on its own (a refusal, a store
    // that can't be watched, a callback the page no longer takes): the
    // frame forgets it then, so ended ones don't pile up while it's open.
    const state: { hold?: Subscription; ended: boolean } = {
      ended: false,
    };
    // Ended, it is still released: what holds it besides its callback goes
    // now, not at the next push.
    const subscription = await open(() => {
      state.ended = true;
      void state.hold?.release();
    });
    const hold = new Subscription(async () => {
      this.#held.delete(hold);
      await subscription.release();
    });
    state.hold = hold;
    if (state.ended) {
      await hold.release();
    } else {
      this.#retain(hold);
    }
    return hold;
  }

  /**
   * One call of the App's functions (calls.ts): `request` as the
   * page's client wrote it. The connection's session (read again once its
   * reading is a few seconds old) and what the call is admitted on
   * (apps/functions/call-admission.ts) are read together once the call counted
   * against the person's requests of the App's pages (`countedRequest`), and
   * nothing of the call runs until all three pass. A staff member's call is in the
   * client's audit log by its App, as each is made (audit/staff-audit.ts). A
   * mutation's commit is answered once the frame shows it in every query
   * it follows that the commit changed (`QuerySubscriptions.settled`): a
   * page that awaits it never shows what was there before.
   */
  async call(request: string): Promise<unknown> {
    this.#assertOpen();
    const { env, app, run, check, userId, queries } = this.#connection;
    await countedRequest(env, { userId }, app);
    const [by, rows] = await Promise.all([
      this.#person(),
      readCall(env, userId, app, this.#build),
    ]);
    await auditStaffRoute(env, by, "app.functions", { app });
    // Counted and audited, as a request that can't be read always was.
    if (
      typeof request !== "string" ||
      request.length > functionRequestMaxBytes
    ) {
      throw pageErrors.create("page.invalid");
    }
    return await pageCall(env, {
      by,
      rows,
      run,
      request,
      // Read anew, its membership with it, never the reading the call
      // began on: what a keyed action's answer is checked against.
      current: async () => {
        check.forget?.();
        return await check();
      },
      settled: async (commit) => {
        await queries.settled(app, commit, this);
      },
    });
  }

  async watchQuery(
    request: string,
    onSnapshot: (snapshot: QuerySnapshotPush) => unknown
  ): Promise<Subscription> {
    this.#assertOpen();
    const { env, app, run, queries, userId } = this.#connection;
    // Following is a request like any other, counted before anything is
    // read; what core then pushes is not counted (query-subscriptions.ts
    // bounds it).
    await countedRequest(env, { userId }, app);
    const by = await this.#person();
    const { id } = await usableApp(env, by, app);
    if (
      typeof request !== "string" ||
      request.length > functionRequestMaxBytes ||
      !isStub(onSnapshot)
    ) {
      throw pageErrors.create("page.invalid");
    }
    // A draft's builder is checked as it is read (apps/drafts/runs.ts).
    if (run?.kind !== "draft") {
      await requireDelivery(env, by, id, this.#build, {
        operation: "watchQuery",
        stage: "admission",
      });
    }
    return await this.#hold((ended) =>
      queries.subscribe(by, id, run, request, onSnapshot, ended, this)
    );
  }

  /** Lets go of everything the frame follows; refuses its calls from now on. */
  close(): void {
    this.#closed = true;
    // Each takes itself off the set as it goes, which a set allows.
    for (const held of this.#held) {
      held[Symbol.dispose]();
    }
    this.#held.clear();
  }

  [Symbol.dispose](): void {
    this.close();
  }
}

/**
 * The answer to a frame's upgrade that opens `client`: with the
 * subprotocol it asked for (`pageLiveProtocol`), as a browser fails a
 * socket whose answer names none of those it offered.
 */
const upgraded = (client: WebSocket): Response =>
  new Response(null, {
    status: 101,
    webSocket: client,
    headers: { "sec-websocket-protocol": pageLiveProtocol },
  });

/**
 * A socket accepted only to be closed with `code` at once, `why` its
 * reason: a browser sees no status of a refused upgrade, only a close's
 * code and reason, which the runtime reads as the refusal it stands for
 * (`frameSocketErrorCodes`).
 */
const closedSocket = (code: number, why: CodedError): Response => {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.close(code, why.message);
  return upgraded(client);
};

/**
 * Serves a frame's socket for `caller` (`pageLivePath`), as its address
 * read them (address-route.ts `frameCaller`): its calls and live queries as
 * `PageFrameRpc` decides them, over Cap'n Web as a browser's connection
 * is served (src/rpc.ts `serveRpc`), its session read again as every
 * connection's is, and closed as one is when it ends, sized as the
 * frame's port to its page is (`frameRpcAccounting`), and kept by the
 * person's object apart from Grasp's own connections, so a frame's
 * sockets never push one of those out (rpc/person-connections.ts). Closed at
 * once, with a code the runtime reads, for a session gone (it renews its
 * cookie, then connects again), someone who may not use the App here,
 * a person past their requests of the App's pages (each connection is
 * one, counted before their access is read: `frameCaller`), or, at a
 * draft's address (`draft`), no draft's build.
 */
export const frameLiveResponse = (
  env: Env,
  caller: FrameCaller | "signed-out" | "refused" | "rate-limited",
  draft: boolean,
  requestId: string
): Response => {
  if (caller === "signed-out") {
    return closedSocket(
      frameSocketCloseCodes.sessionEnded,
      authErrors.create("auth.unauthenticated")
    );
  }
  if (caller === "rate-limited") {
    return closedSocket(frameSocketCloseCodes.rateLimited, rateLimited());
  }
  if (caller === "refused") {
    return closedSocket(
      frameSocketCloseCodes.refused,
      requestErrors.create("request.forbidden")
    );
  }
  if (draft && caller.run === undefined) {
    return closedSocket(
      frameSocketCloseCodes.noBuild,
      appErrors.create("app.preview_outdated")
    );
  }
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  const { check, closing, endConnection } = connectionAuthority(
    {
      env,
      kind: "frame",
      connectedAs: caller.person,
      expiresAt: caller.expiresAt,
      read: caller.read,
    },
    server
  );
  const frame = new PageFrameRpc({
    env,
    check,
    userId: caller.person.userId,
    app: caller.app,
    run: caller.run,
    // A frame's live queries, pushed as its person.
    queries: new QuerySubscriptions(env, pageReads(env, check)),
  });
  closing.addEventListener("abort", () => {
    frame.close();
  });
  serveRpc(server, frame, frameRpcAccounting, requestId, endConnection);
  return upgraded(client);
};

/** The most bytes of a problem's body read: its message and stack, held to size, and where. */
const problemBytes = 32 * 1024;

/** What a frame posts of a problem (`pageProblemsPath`). */
const problemSchema = z.strictObject({
  /** Where in the App it happened: the route the frame's router is at. */
  path: pageHrefSchema,
  problem: pageProblemSchema,
  /** A draft's preview's: the build of the draft's page code it ran (`PreviewAt`). */
  at: z.union([z.int(), z.strictObject({ appVersion: z.int() })]).optional(),
});

/**
 * Keeps a problem a frame's page ran into, as `caller` (address-route.ts
 * `frameCaller`), counted against what one person's pages and all of the
 * App's may report before anything of it is read, a draft's preview's as
 * a running App's: a running App's in the App's error log its builders
 * read, at the version its build's mark names, only while that build gets
 * the App's data (a revoked release's frame keeps nothing); a draft's
 * preview's for the next check of the draft by any builder's agent
 * (`AppPreview.report`), at the build of the draft it names. Code core
 * didn't serve has no version to report at.
 */
export const frameProblemResponse = async (
  request: Request,
  env: Env,
  caller: FrameCaller,
  requestId: string
): Promise<Response> => {
  const { app, run, person } = caller;
  try {
    // Counted before anything was read (address-route.ts `admitOf`): a report
    // that says nothing valid, or more than is kept, costs the App's log
    // one number at most.
    const report = pageErrors.parse(
      "page.invalid",
      problemSchema,
      jsonOf((await boundedText(request.body, problemBytes)) ?? "")
    );
    if (run?.kind === "draft") {
      await appPreview(env, app).report(report.at, report.path, report.problem);
      return Response.json({});
    }
    if (run === undefined) {
      throw pageErrors.create("page.invalid");
    }
    await requireDelivery(env, person, app, run.build, {
      operation: "report",
      stage: "admission",
    });
    await appObject(env, app).logError({
      at: new Date().toISOString(),
      version: run.build.version,
      path: report.path,
      ...report.problem,
    });
    return Response.json({});
  } catch (error) {
    if (isExpectedError(error)) {
      return errorResponse(statusOf(error.code), error, requestId);
    }
    throw error;
  }
};
