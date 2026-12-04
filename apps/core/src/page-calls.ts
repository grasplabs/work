import {
  authErrors,
  internalErrors,
  isExpectedError,
  requestErrors,
} from "@grasp-os/shared/errors";
import { functionRequestMaxBytes } from "@grasp-os/shared/function-limits";
import { functionErrors } from "@grasp-os/shared/functions";
import type { AppErrorPayload } from "@grasp-os/shared/functions";
import { readAtMost } from "@grasp-os/shared/http";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { isRecord } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  appFunctionPath,
  jsonBytes,
  pageErrors,
  pageLeaseHeader,
  pageLimits,
  rateLimited,
  streamCallActions,
} from "@grasp-os/shared/pages";
import type { StreamCallAction } from "@grasp-os/shared/pages";
import type { Identity } from "@grasp-os/shared/rpc";
import { idempotencyKeySchema } from "@grasp-os/shared/submissions";

import {
  accessFrom,
  accessOf,
  actionInvocation,
  invocationName,
} from "./action-invocation.ts";
import { functionRoles } from "./app-access.ts";
import {
  callPageFunction,
  readFunctionRequest,
  refusalOf,
} from "./app-functions.ts";
import type { FunctionAnswer, FunctionRequest } from "./app-functions.ts";
import { requireNotRevoked } from "./app-releases.ts";
import { currentVersionOf } from "./apps.ts";
import { readSession, sessionPerson } from "./auth/identity.ts";
import {
  admittedFrom,
  callerIn,
  callerNow,
  readCall,
} from "./call-admission.ts";
import type { AdmittedCall } from "./call-admission.ts";
import { callDraftOn } from "./draft-runs.ts";
import { appHost, appPreview } from "./durable-objects.ts";
import { errorResponse } from "./errors.ts";
import { identifyAppUser } from "./guest-access.ts";
import { isOwnOrigin } from "./own-origin.ts";
import {
  delivering,
  personRefusal,
  readLease,
  requireDelivery,
} from "./page-delivery.ts";
import type { PageLease, Standing } from "./page-delivery.ts";
import { isWorkflowMutationPath } from "./page-workflows.ts";
import { routeMember } from "./staff-audit.ts";

// How a page calls its App's functions (spec 32.6). A running App's page
// and a builder's preview of their draft both call over the frame's own
// way to its App on the tab's one connection (pages-rpc.ts,
// `PageFrameRpc.call`), the connection their live queries go over, so a
// save goes to an isolate already running, as the page's session already
// read, and its answer comes back the way its refreshed results do; each
// call is decided here (`pageCall`). What a call runs on is the lease core
// signed for the frame (page-delivery.ts): the App's current release on
// the App's store, or the builder's draft on a throwaway store with no
// resources (draft-runs.ts). Threat model, and how each is closed:
//
// - A preview reaching the App's real store or a resource. No store is
//   ever named by a page: it follows from what the signed lease runs on.
//   A draft runs on its throwaway store, which no inventory lists, with
//   nothing bound (draft-runs.ts); its actions run in the same invocation
//   objects as a release's, by a name of their own, and tell no webhook
//   (action-invocation.ts). A draft's lease on a path that only a
//   release's page reaches (files, links) is refused, never taken for no
//   lease (`leasedBuild`).
// - A page of one App calling another. The frame is bound to the App it
//   was opened for, which the person had a role in then, and the lease is
//   signed over it: another App's lease is no lease here, so the call is
//   code core didn't serve, refused unless the App's data is `ordinary`
//   (page-delivery.ts), and then only as the person, with their own role
//   in this App.
// - Forged release, draft or store. Each is in the lease, under a MAC
//   only core can make, over the person, the App, the build and the
//   target; anything else is no lease. A draft's chat is looked up in the
//   person's own Workspace object, which knows no one else's.
// - Another person's lease, or session. A lease is signed for one person,
//   read for the person the frame was opened for; the frame refuses every
//   call once its connection's session is anyone else's
//   (`auth.principal_changed`). Another site can't call as them either:
//   the connection is taken only from the deployment's own pages
//   (`Origin`, rpc.ts), and only its session's person calls on it.
// - A session that ended. The connection reads it again before a call
//   once its reading is a few seconds old, at once when the person's
//   object says it may have ended, and again before the answer goes back
//   (rpc.ts, call-context.ts). Who they are now (a member and their role
//   and teams, or a guest) is read with the call's admission, in its own
//   batch (`callerNow`).
// - Skipping the rate limits. Every call is counted against the person's
//   requests of the App's pages, whether on the release or a draft, by the
//   App's own object, which every connection of every person to the App
//   ends at. The count starts with the call and is not waited for before
//   the call runs: a refusal still stops everything the call would leave
//   behind, as each step that leaves something waits for it (`counted`):
//   an action or a workflow's start before it runs, a mutation's commit
//   and each resource request before they are made, and every answer
//   before it goes back. So past the limit a call may run its query's or
//   mutation's own code once, on what the person may read anyway, and
//   commits nothing and answers nothing; once a count on the connection
//   was refused, every call on it waits for its own count first, until
//   one is admitted again (pages-rpc.ts).
// - A request or an answer too large: the connection refuses a message
//   past its bound before anything parses it (rpc.ts), the frame a
//   request past `functionRequestMaxBytes`, and the call reads one no
//   further (`readFunctionRequest`); an answer larger than a frame takes
//   is refused (`page.answer_too_large`).
// - Someone who lost their role, a build whose release was revoked. The
//   role is read on every call, by the call itself, with everything else
//   the call is admitted on, as one snapshot (call-admission.ts), never
//   kept past the call; a release's build is checked before the call and
//   read again before its answer (`delivering`), its roles again before
//   each commit and each resource request (function-host.ts), and a
//   draft's builder before each commit.
//
// A streaming action (spec 10.7.6) stays a request of its own, at
// `POST <path>/<app>/<stream | attach | cancel>`, through the same
// admission (`admitMember`), and runs in an object of its own
// (action-invocation.ts), which keeps its latest progress and its
// receipt. Not the connection: the tab's one connection is shared by the
// shell and every frame, and a stream's frames outlive the call that
// started it, held until the page reads them and checked again on a
// timer (`relay`): on the connection they would count against what the
// whole tab may hold unreleased (`coreRpcAccounting`), and its checks
// against the connection's one invocation's subrequests (rpc.ts), so one
// long or chatty stream could end the tab's connection for everything on
// it. A request of its own has its own backpressure and its own budget.
// Its frames outlive the request that started them too, so:
// - Progress reaches someone who lost access, or code whose release was
//   revoked: the relay checks again, at most every `streamRecheckMs`
//   before progress and always before the result, that the session is
//   still the person's, their role in the App and the build's delivery;
//   checked on a timer, frames or not, so a silent action is checked too;
//   a refusal ends the relay with it and cancels the invocation at once.
// - Access narrowed since the stream started reaches what it computed:
//   the relay refuses once the person's role or teams differ from those
//   it started under (`function.access_changed`), and so does the
//   invocation on an attach or a join.
// - Another person reaches the stream: the invocation is named by the
//   person signed in, never by anything in the request.
// - Another site starts one: only the deployment's own pages (`Origin`),
//   only with a JSON body, which no form sends without a preflight core
//   never answers, and only for the person the page names
//   (`personRefusal`).
//
// A plain action sent under a key runs in the same object, without
// progress (`streaming: false`), so a lost answer is recovered by its key:
// the resend, on whichever connection, joins the run under way or answers
// its receipt, never runs it again.

/** How long a page waits for a function's answer. */
const pageCallMs = 30_000;

const streamActions: ReadonlySet<string> = new Set(streamCallActions);

const isStreamAction = (value: string): value is StreamCallAction =>
  streamActions.has(value);

/** The App ID and what to do, if `pathname` is a streaming action's call. */
const functionStreamCall = (
  pathname: string
): { app: string; action: StreamCallAction } | undefined => {
  const prefix = `${appFunctionPath}/`;
  if (!pathname.startsWith(prefix)) {
    return undefined;
  }
  const [app, action, ...rest] = pathname.slice(prefix.length).split("/");
  if (
    app === undefined ||
    app.length === 0 ||
    action === undefined ||
    rest.length > 0 ||
    !isStreamAction(action)
  ) {
    return undefined;
  }
  return { app, action };
};

/** The status a refusal before the call answers with. */
export const statusOf = (code: string): number => {
  if (code === "page.rate_limited") {
    return 429;
  }
  if (code === "request.timeout") {
    return 408;
  }
  if (code.startsWith("auth.")) {
    return 401;
  }
  return 403;
};

/** `answer`, unless it is more than a frame takes in one call. */
const withinFrame = (answer: FunctionAnswer): FunctionAnswer => {
  if (jsonBytes(answer, pageLimits.answerBytes) > pageLimits.answerBytes) {
    throw pageErrors.create("page.answer_too_large");
  }
  return answer;
};

/** Whether `request` says its body is JSON. */
const isJson = (request: Request): boolean =>
  request.headers.get("content-type")?.split(";")[0]?.trim() ===
  "application/json";

/**
 * A refusal as its error response, or an unexpected failure, logged as
 * `event`, as `internal.unexpected`.
 */
const refusalResponse = (
  error: unknown,
  requestId: string,
  event: string
): Response => {
  if (isExpectedError(error)) {
    return errorResponse(statusOf(error.code), error, requestId);
  }
  log.error(event, { requestId, ...errorFields(error) });
  return errorResponse(
    500,
    internalErrors.create("internal.unexpected"),
    requestId
  );
};

/** How much of a path's App ID a log line keeps: the path is the caller's. */
const loggedAppMaxLength = 128;

/**
 * The body of `request`, read no further than a call may be, whatever
 * its `content-length` says: `request.too_large` past it.
 */
const boundedBody = async (request: Request): Promise<string> => {
  // SAFETY: a request's body in workerd is a byte stream, of Uint8Array
  // chunks; its type says `any` only for streams in general.
  const stream = request.body as ReadableStream<Uint8Array> | null;
  const length = Number(request.headers.get("content-length") ?? 0);
  const body =
    stream === null || length > functionRequestMaxBytes
      ? undefined
      : await readAtMost(stream, functionRequestMaxBytes);
  if (body === undefined) {
    throw requestErrors.create("request.too_large");
  }
  return new TextDecoder().decode(body);
};

/** The release's build a lease names, if it names one: a draft's has none. */
const buildOf = (lease: PageLease | undefined) =>
  lease?.kind === "release" ? lease.build : undefined;

/**
 * A page's call core admitted (call-admission.ts): who, the App and what
 * else it was admitted on, what it runs on.
 */
interface PageCall extends AdmittedCall {
  readonly person: Identity;
  /** The lease core signed for the frame, if it signed one for them. */
  readonly lease: PageLease | undefined;
  /** Who calls now, read again: the session still theirs. */
  readonly current: () => Promise<Identity | undefined>;
}

/** A streaming action's request core admitted (`admitMember`), and its body. */
interface MemberCall extends PageCall {
  readonly body: string;
}

/**
 * The Apps this isolate admitted a call of: only one of those has the
 * person's request counted while its body is read, as counting wakes the
 * App's host, which a made-up App ID must never do. What it holds decides
 * no access, and is no App's but its ID.
 */
const admittedHere = new Set<string>();

/**
 * What every streaming action's request passes (see the header): a session, the person
 * the page names, the body bounded, then, from one snapshot read after the
 * body (call-admission.ts), who its person is, their role in the App, and
 * the person's rate, refused in that order, before a body that couldn't
 * be read is. Read after the body, so a client that sends its body slowly
 * is decided on the database as it is once it has, never as it was when
 * it began. A refusal as the response to answer; one that is thrown is
 * the caller's to answer.
 */
const admitMember = async (
  request: Request,
  env: Env,
  app: string,
  requestId: string
): Promise<MemberCall | Response> => {
  const operation = "app.functions.stream";
  const signedIn = await readSession(env, request.headers);
  if (signedIn === undefined) {
    return errorResponse(
      401,
      authErrors.create("auth.unauthenticated"),
      requestId
    );
  }
  const { read } = signedIn;
  const named = appIdSchema.safeParse(app);
  const lease = named.success
    ? await readLease(
        env,
        read.userId,
        named.data,
        request.headers.get(pageLeaseHeader)
      )
    : undefined;
  // Someone other than the person the frame is for has nothing read or
  // counted. Anyone else's request is counted while its body is read, for
  // an App this isolate admitted before, which is known to be one; for
  // any other once it is known. A body that can't be read (too large, or
  // cut off) is refused only once everything before it was decided, as
  // when it was read last: a staff member's ask is audited all the same.
  const refusal = personRefusal(request.headers, read.userId);
  const ahead =
    refusal === undefined
      ? await Promise.all([
          boundedBody(request).then(
            (body) => ({ body }),
            (error: unknown) => ({ unread: error })
          ),
          named.success && !read.interview && admittedHere.has(named.data)
            ? appHost(env, named.data).admitRequest(read.userId)
            : undefined,
        ])
      : { refused: refusal };
  const rows = await readCall(env, read.userId, app, buildOf(lease));
  const { member, guest } = callerIn(rows);
  // A staff member's ask is in the client's audit log, refused or
  // not (staff-audit.ts).
  const person = await routeMember(
    env,
    // A guest's too: page calls are one of the routes open to guests
    // (guest-access.ts `guestRoutes`).
    sessionPerson(read, member, guest),
    operation,
    { app }
  );
  if (person === undefined) {
    return errorResponse(
      401,
      authErrors.create("auth.unauthenticated"),
      requestId
    );
  }
  if ("refused" in ahead) {
    // Who was named and who is signed in stay out of the log: only why,
    // and for which App.
    log.info("app_function.person_refused", {
      requestId,
      app: app.slice(0, loggedAppMaxLength),
      reason: ahead.refused.code,
    });
    return errorResponse(
      statusOf(ahead.refused.code),
      ahead.refused,
      requestId
    );
  }
  const [sent, counted] = ahead;
  const admitted = await admittedFrom(env, person, rows);
  const { id } = admitted.app;
  admittedHere.add(id);
  if (!(counted ?? (await appHost(env, id).admitRequest(person.userId)))) {
    throw rateLimited();
  }
  if ("unread" in sent) {
    throw sent.unread;
  }
  const { body } = sent;
  return {
    ...admitted,
    person,
    body,
    lease,
    current: async () => await identifyAppUser(env, request.headers, operation),
  };
};

/** One frame's line as the relay reads it: its type, if it is JSON at all. */
const frameOf = (line: string): { type?: unknown; result?: unknown } => {
  try {
    const frame: unknown = JSON.parse(line);
    return isRecord(frame) ? frame : {};
  } catch {
    return {};
  }
};

/** The call and its key, if `body` is an action sent under a valid key. */
const keyedAction = (
  body: string
): { call: FunctionRequest; key: string } | undefined => {
  let call: FunctionRequest;
  try {
    call = readFunctionRequest(body);
  } catch {
    // The call refuses it, as it refuses any request it can't read.
    return undefined;
  }
  const key = idempotencyKeySchema.safeParse(call.idempotencyKey);
  return call.reference.kind === "action" && key.success
    ? { call, key: key.data }
    : undefined;
};

/**
 * The draft a call's lease names, if it names one: the App's preview's
 * seed now, which a draft action's invocation is named by, so one kept
 * from before its test data was reset is never found again.
 */
const draftOf = async (
  env: Env,
  { app: { id }, lease }: PageCall
): Promise<{ seed: string } | undefined> => {
  if (lease?.kind !== "draft") {
    return undefined;
  }
  const { seed } = await appPreview(env, id).run();
  return { seed };
};

/**
 * Refuses, as a call is refused, unless what `call` runs on gets the
 * App's data now: a release's build (`requireDelivery`); a draft reaches
 * none of the App's data, and its builder is checked by its run.
 * `standing` is what the call was admitted on, for its admission's check.
 */
const requireRuns = async (
  env: Env,
  person: Identity,
  { app: { id }, lease }: Pick<PageCall, "app" | "lease">,
  operation: "call" | "stream",
  stage: "admission" | "delivery" | "push",
  standing?: Standing
): Promise<void> => {
  if (lease?.kind === "draft") {
    return;
  }
  await requireDelivery(
    env,
    person,
    id,
    buildOf(lease),
    { operation, stage },
    standing
  );
};

/**
 * The release versions an invocation's answer comes from: the App's
 * current one, which answers every page's call, and the one it runs, or
 * ran, under (`ActionInvocation.version`), which a join, an attach or a
 * receipt may have from before a publish. None for a draft's.
 */
const releasesOf = async (
  env: Env,
  invocation: ReturnType<typeof actionInvocation>,
  { person, app: { id }, lease }: PageCall
): Promise<readonly number[]> => {
  if (lease?.kind === "draft") {
    return [];
  }
  const running = await invocation.version(person.userId);
  return [
    ...new Set([
      await currentVersionOf(env, id),
      ...(running === undefined ? [] : [running]),
    ]),
  ];
};

/**
 * Whether the caller of `call` is still who they were, with the access
 * `access` fingerprints (organization role, teams and role in the App,
 * `accessOf`), what it runs on still gets the App's data, and no release
 * it runs under (`versions`) was revoked: throws the refusal otherwise.
 * The build's delivery reads the App's current release only, which a
 * publish moves on from the one an invocation ran.
 */
const stillTheirs = async (
  env: Env,
  call: PageCall,
  { access, versions }: { access: string; versions: readonly number[] },
  operation: "call" | "stream",
  stage: "push" | "delivery"
): Promise<void> => {
  const now = await call.current();
  if (now?.userId !== call.person.userId) {
    throw authErrors.create("auth.unauthenticated");
  }
  // Refuses, too, someone with no role in the App any more.
  if ((await accessOf(env, now, call.app.id)) !== access) {
    throw functionErrors.create("function.access_changed");
  }
  await requireRuns(env, now, call, operation, stage);
  for (const version of versions) {
    // oxlint-disable-next-line no-await-in-loop -- one or two, in turn
    await requireNotRevoked(env, call.app.id, version);
  }
};

/**
 * `refusal`, of an action's answer after it ran, as the outcome it
 * withholds: `submission.outcome_unknown`, uncertain, with the key that
 * recovers it once the person may have it again and the refusal's code.
 */
const withheld = (
  refusal: { readonly code: string },
  key: string
): AppErrorPayload => ({
  code: "submission.outcome_unknown",
  message:
    "Whether this finished is unknown: its answer was withheld. Sending it again with the same idempotency key gets its outcome, and never runs it a second time.",
  category: "uncertain",
  retryable: false,
  requestId: crypto.randomUUID(),
  details: { idempotencyKey: key, refusal: refusal.code },
});

/** What a keyed action answers: what it ran, as far as its invocation keeps. */
interface KeyedAnswer {
  readonly result: unknown;
  readonly provenance: null;
  readonly manifestHash: null;
}

/**
 * The answer to the plain action `call`, under `key`, for `admittedCall`:
 * from the invocation its key names (action-invocation.ts), which starts
 * it, joins it or answers its receipt, read to its result, on the release
 * or the draft its lease names. Its result comes from core's own object,
 * so it is handed on as it is.
 */
const keyedAnswer = async (
  env: Env,
  admittedCall: PageCall,
  { call, key }: { call: FunctionRequest; key: string }
): Promise<KeyedAnswer> => {
  const {
    person,
    app: { id },
  } = admittedCall;
  // Nothing ran yet: a build refused is refused as any call is.
  await requireRuns(
    env,
    person,
    admittedCall,
    "call",
    "admission",
    admittedCall.standing
  );
  const draft = await draftOf(env, admittedCall);
  const name = await invocationName(person.userId, id, call, key, {
    streaming: false,
    ...(draft === undefined ? {} : { draft }),
  });
  const access = await accessFrom(person, admittedCall.roles);
  const invocation = actionInvocation(env, name);
  const frames = await invocation.open({
    by: {
      userId: person.userId,
      role: person.role,
      teams: person.teams,
      staff: person.staff,
    },
    access,
    app: id,
    ...(draft === undefined ? {} : { draft: true as const }),
    name,
    call,
    streaming: false,
    attach: false,
    // A page's form, told to the App's webhooks once the run succeeds,
    // named as its own release resolves it (action-invocation.ts).
    form: { key },
  });
  const text = await new Response(frames).text();
  const frame = text
    .split("\n")
    .map((line) => frameOf(line))
    .find(({ type }) => type === "result");
  if (frame === undefined) {
    throw new Error("The invocation ended without a result.");
  }
  const versions = await releasesOf(env, invocation, admittedCall);
  const answer: KeyedAnswer = {
    result: frame.result,
    provenance: null,
    manifestHash: null,
  };
  // Checked again before the answer is handed over, as a stream's relay
  // checks before its result: someone signed out, whose access changed,
  // or whose build's or answer's release was revoked while it ran gets
  // nothing of it. The run settles on its own receipt whatever happens
  // here, and may have changed something: the refusal is no answer to
  // what it did, so it goes back as an outcome withheld, with its key,
  // never as a failure that invites a resubmit under a fresh one.
  try {
    await stillTheirs(
      env,
      admittedCall,
      { access, versions },
      "call",
      "delivery"
    );
  } catch (error) {
    if (!isExpectedError(error)) {
      throw error;
    }
    return { ...answer, result: { ok: false, error: withheld(error, key) } };
  }
  if (jsonBytes(answer, pageLimits.answerBytes) <= pageLimits.answerBytes) {
    return answer;
  }
  // The action ran, and its receipt holds an answer larger than a page
  // takes: what it did is unknown to the page, not refused.
  const refusal = refusalOf(
    pageErrors.create("page.answer_too_large"),
    crypto.randomUUID()
  );
  return {
    ...answer,
    result: {
      ok: false,
      error: {
        ...refusal,
        category: "uncertain",
        details: { idempotencyKey: key },
      },
    },
  };
};

/**
 * Whether `request` asks for what takes effect as it runs, outside any
 * commit: an action, or the start of one of the App's workflows (a
 * workflow reference's mutation, page-workflows.ts). Its count is waited
 * for before it runs (see the header). One that doesn't read as a call
 * is refused by the call, which runs nothing.
 */
const takesEffectAsItRuns = (request: string): boolean => {
  let call: FunctionRequest;
  try {
    call = readFunctionRequest(request);
  } catch {
    return false;
  }
  return (
    call.reference.kind === "action" ||
    isWorkflowMutationPath(call.reference.name)
  );
};

/**
 * A page's call of its App's functions, admitted (see the header): an
 * action under a key through its invocation; any other call on what the
 * lease names, the App's current release inside its build's delivery or
 * the builder's draft, each step that leaves something waiting for the
 * call's count (`counted`). Answers the call's `FunctionAnswer`, whatever
 * its result.
 */
const admittedPageCall = async (
  env: Env,
  admittedCall: PageCall,
  request: string,
  counted: () => Promise<void>
): Promise<unknown> => {
  const {
    person,
    app: { id },
    lease,
  } = admittedCall;
  const keyed = keyedAction(request);
  if (keyed !== undefined) {
    // Checks delivery itself, before the run and again before its answer.
    return await keyedAnswer(env, admittedCall, keyed);
  }
  const deadline = Date.now() + pageCallMs;
  if (lease?.kind === "draft") {
    return withinFrame(
      await callDraftOn(env, person, id, request, {
        deadline,
        origin: "page",
        admitted: admittedCall.roles,
        counted,
      })
    );
  }
  const answer = await delivering(
    env,
    person,
    id,
    buildOf(lease),
    "call",
    async () =>
      withinFrame(
        await callPageFunction(env, person, admittedCall, request, deadline, {
          // A page's keyed mutation commits its form with its writes.
          tellsForm: true,
          counted,
        })
      ),
    admittedCall.standing
  );
  // A guest's answer goes out only while they still have the App, read
  // again now: one that gained a source while the call ran (GRA-2235,
  // app-access.ts) keeps what the call read here. A keyed action's answer
  // is held to it by `stillTheirs` before it goes out; a stream's before
  // its result and, for a guest, before each frame (`relay`).
  if (person.guest === true) {
    await functionRoles(env, person, id);
  }
  return answer;
};

/**
 * A page's call of its App's functions (see the header), as the frame's
 * way to its App on the tab's connection hands it over (pages-rpc.ts,
 * `PageFrameRpc.call`): `by` is who the connection's session says calls,
 * the person the frame is for; `app` and `lease` the frame's; `current`
 * reads its session again; `counted` is the call's count against the
 * person's requests of the App's pages, started with the call, which
 * throws `page.rate_limited` once it is refused. Who calls now, their
 * role in the App and what else the call is admitted on are read in one
 * batch (call-admission.ts). Answers the call's `FunctionAnswer`,
 * whatever its result; throws a refusal of the call itself.
 */
export const pageCall = async (
  env: Env,
  {
    by,
    app,
    lease,
    request,
    current,
    counted,
  }: {
    readonly by: Identity;
    readonly app: AppId;
    readonly lease: PageLease | undefined;
    readonly request: string;
    readonly current: () => Promise<Identity | undefined>;
    readonly counted: () => Promise<void>;
  }
): Promise<unknown> => {
  let answer: unknown;
  try {
    const rows = await readCall(env, by.userId, app, buildOf(lease));
    const person = callerNow(by, rows);
    if (person === undefined) {
      throw authErrors.create("auth.unauthenticated");
    }
    const admittedCall: PageCall = {
      ...(await admittedFrom(env, person, rows)),
      person,
      lease,
      current,
    };
    if (takesEffectAsItRuns(request)) {
      await counted();
    }
    answer = await admittedPageCall(env, admittedCall, request, counted);
  } catch (error) {
    // Past the person's requests, that is what they hear, whatever else
    // refused the call.
    await counted();
    throw error;
  }
  // Past the person's requests nothing is answered, whatever ran.
  await counted();
  return answer;
};

/**
 * How often a stream's relay checks again that its person is signed in,
 * with the role and teams the stream started under, and that the
 * page's build still gets the App's data: on a timer, whether frames
 * come or not, and before the result whatever the time.
 */
const streamRecheckMs = 5000;

/** What the relay of one stream needs besides its frames. */
interface RelayOf {
  readonly env: Env;
  readonly call: MemberCall;
  /** The access the request was admitted under (`accessOf`). */
  readonly access: string;
  /** The release versions the stream runs under, the caller's among them. */
  readonly versions: readonly number[];
  readonly requestId: string;
  /** Cancels the invocation: the person or the build lost access. */
  readonly cancel: () => Promise<unknown>;
}

/**
 * The invocation's frames as the page gets them (see the header): each
 * line passed on as it is read, the result only after a check of its own
 * and within what a page takes in one answer, and the person and the
 * build checked again every `streamRecheckMs` meanwhile, frames or not.
 * A refusal ends the relay with a `refused` line carrying it, and cancels
 * the invocation at once.
 */
const relay = (
  frames: ReadableStream<Uint8Array>,
  { env, call, access, versions, requestId, cancel }: RelayOf
): ReadableStream<Uint8Array> => {
  const reader = frames.pipeThrough(new TextDecoderStream()).getReader();
  const encoder = new TextEncoder();
  let buffered = "";
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const still = async (stage: "push" | "delivery"): Promise<void> => {
    await stillTheirs(env, call, { access, versions }, "stream", stage);
  };
  const finish = async (): Promise<void> => {
    done = true;
    clearTimeout(timer);
    try {
      await reader.cancel();
    } catch {
      // Closed already.
    }
  };
  const nextLine = async (): Promise<string | undefined> => {
    for (;;) {
      const end = buffered.indexOf("\n");
      if (end !== -1) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        return line;
      }
      // oxlint-disable-next-line no-await-in-loop -- one chunk after another
      const { done: ended, value } = await reader.read();
      if (ended) {
        return undefined;
      }
      buffered += value;
    }
  };
  let refuse: ((error: unknown) => Promise<void>) | undefined;
  return new ReadableStream(
    {
      start: (controller) => {
        refuse = async (error) => {
          if (done) {
            return;
          }
          const refusal = refusalOf(error, requestId);
          try {
            controller.enqueue(
              encoder.encode(
                `${JSON.stringify({ type: "refused", error: refusal })}\n`
              )
            );
            controller.close();
          } catch {
            // The page dropped the stream already: nobody reads the
            // refusal, but the invocation is cancelled all the same.
          }
          await finish();
          try {
            await cancel();
          } catch (cancelError) {
            log.warn("app_function.stream_cancel_failed", {
              requestId,
              ...errorFields(cancelError),
            });
          }
        };
        // Runs on a timer nobody awaits: it never throws.
        const check = async (): Promise<void> => {
          try {
            await still("push");
          } catch (error) {
            try {
              await refuse?.(error);
            } catch (refuseError) {
              log.warn("app_function.stream_refuse_failed", {
                requestId,
                ...errorFields(refuseError),
              });
            }
            return;
          }
          if (!done) {
            timer = setTimeout(() => {
              void check();
            }, streamRecheckMs);
          }
        };
        timer = setTimeout(() => {
          void check();
        }, streamRecheckMs);
      },
      pull: async (controller) => {
        const line = await nextLine();
        if (done) {
          return;
        }
        if (line === undefined) {
          controller.close();
          await finish();
          return;
        }
        const frame = frameOf(line);
        if (frame.type !== "result") {
          // A guest's progress goes out only while they still have the
          // App, read again before each frame: one that gained a source
          // meanwhile closes to them at once (GRA-2235, app-access.ts).
          if (call.person.guest === true) {
            try {
              await still("push");
            } catch (error) {
              await refuse?.(error);
              return;
            }
          }
          controller.enqueue(encoder.encode(`${line}\n`));
          return;
        }
        try {
          await still("delivery");
        } catch (error) {
          await refuse?.(error);
          return;
        }
        // As a plain call's answer: no more than a page takes in one.
        const fits =
          jsonBytes(frame.result, pageLimits.answerBytes) <=
          pageLimits.answerBytes;
        const out = fits
          ? line
          : JSON.stringify({
              type: "result",
              seq: 1,
              result: {
                ok: false,
                error: refusalOf(
                  pageErrors.create("page.answer_too_large"),
                  requestId
                ),
              },
            });
        controller.enqueue(encoder.encode(`${out}\n`));
        controller.close();
        await finish();
      },
      cancel: async () => {
        await finish();
      },
    },
    { highWaterMark: 0 }
  );
};

/** The call a stream request carries, with the key it must have. */
const streamRequestOf = (
  body: string
): { call: FunctionRequest; key: string } => {
  const call = readFunctionRequest(body);
  const key = idempotencyKeySchema.safeParse(call.idempotencyKey);
  if (!key.success || call.reference.kind !== "action") {
    throw functionErrors.create("contract.invalid_request");
  }
  return { call, key: key.data };
};

/**
 * `POST /api/app-functions/<app>/<stream | attach | cancel>`: one of the
 * App's streaming actions (spec 10.7.6), for the member signed in, as
 * their page running what its lease names, each admitted as a start is,
 * against the person's role now. `stream` starts the invocation its key
 * names (or joins it, with the same input) and `attach` reads it again
 * without ever starting it, each answering its frames as JSON lines
 * (action-invocation.ts), relayed only while the person and the build
 * still get the App's data; `cancel` asks it to stop, answering
 * `{ requested }`: whether it was still running, never what stopping did,
 * which its result says.
 */
const appStreamResponse = async (
  request: Request,
  env: Env,
  app: string,
  action: StreamCallAction,
  requestId: string
): Promise<Response> => {
  try {
    const admittedCall = await admitMember(request, env, app, requestId);
    if (admittedCall instanceof Response) {
      return admittedCall;
    }
    const {
      person,
      app: { id },
      body,
    } = admittedCall;
    await requireRuns(
      env,
      person,
      admittedCall,
      "stream",
      "admission",
      admittedCall.standing
    );
    const { call, key } = streamRequestOf(body);
    const draft = await draftOf(env, admittedCall);
    const name = await invocationName(person.userId, id, call, key, {
      streaming: true,
      ...(draft === undefined ? {} : { draft }),
    });
    const invocation = actionInvocation(env, name);
    if (action === "cancel") {
      return Response.json({
        requested: await invocation.cancel(person.userId),
      });
    }
    // Admitted as a start is, against the person's access as admitted,
    // which the invocation compares with the access it started under.
    const access = await accessFrom(person, admittedCall.roles);
    const frames = await invocation.open({
      by: {
        userId: person.userId,
        role: person.role,
        teams: person.teams,
        staff: person.staff,
      },
      access,
      app: id,
      ...(draft === undefined ? {} : { draft: true as const }),
      name,
      call,
      streaming: true,
      attach: action === "attach",
      // A start's form, told to the App's webhooks once its run succeeds,
      // named as its own release resolves it (action-invocation.ts).
      ...(action === "stream" ? { form: { key } } : {}),
    });
    // The release it runs under, besides the caller's: a join or an attach
    // may follow a run a release published since started.
    const versions = await releasesOf(env, invocation, admittedCall);
    return new Response(
      relay(frames, {
        env,
        call: admittedCall,
        access,
        versions,
        requestId,
        cancel: async () => await invocation.cancel(person.userId),
      }),
      {
        headers: {
          "content-type": "application/x-ndjson; charset=utf-8",
          "cache-control": "no-store",
        },
      }
    );
  } catch (error) {
    if (requestErrors.codeOf(error) === "request.too_large") {
      return errorResponse(
        413,
        requestErrors.create("request.too_large"),
        requestId
      );
    }
    return refusalResponse(error, requestId, "app_function.stream_failed");
  }
};

/**
 * The response to `request` when `pathname` is one of a streaming
 * action's calls (`<path>/<app>/<stream | attach | cancel>`); undefined
 * for any other path. Only a POST from the deployment's own pages, with a
 * JSON body, is taken (see the header).
 */
export const pageCallRoute = async (
  request: Request,
  env: Env,
  pathname: string,
  requestId: string
): Promise<Response | undefined> => {
  const stream = functionStreamCall(pathname);
  if (stream === undefined) {
    return undefined;
  }
  if (request.method !== "POST") {
    return errorResponse(
      404,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  if (!(isOwnOrigin(request, env) && isJson(request))) {
    return errorResponse(
      403,
      requestErrors.create("request.forbidden"),
      requestId
    );
  }
  return await appStreamResponse(
    request,
    env,
    stream.app,
    stream.action,
    requestId
  );
};
