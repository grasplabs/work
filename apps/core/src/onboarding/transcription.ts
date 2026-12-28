import { actorOf } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import { authErrors, requestErrors } from "@grasp-os/shared/errors";
import type { CodedError } from "@grasp-os/shared/errors";
import { log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import { jsonOf } from "@grasp-os/shared/request-body";
import {
  transcriptionCloseCodes,
  transcriptionCommitSchema,
  transcriptionErrors,
  maxTranscriptionFrameBytes,
  transcriptionStartSchema,
  maxTranscriptionTextBytes,
} from "@grasp-os/shared/voice";
import type {
  TranscriptionMessage,
  TranscriptionSession,
} from "@grasp-os/shared/voice";
import type { z } from "zod";

import { auditStaffRoute } from "../audit/staff-audit.ts";
import { identify } from "../auth/identity.ts";
import { errorResponse } from "../http/errors.ts";
import { isOwnOrigin } from "../http/own-origin.ts";
import { voiceModels } from "../models/voice/gateway.ts";
import type {
  Listening,
  ListeningCall,
  ListeningOutcome,
} from "../models/voice/gateway.ts";
import {
  platformTranscription,
  transcriptionModel,
} from "../models/voice/transcription.ts";
import { sessionRecheckMs } from "../rpc/session-check.ts";
import { onboardingStore } from "./store-stub.ts";

// `GET /api/transcription` (`@grasp-os/shared/voice`): what a member dictates
// into the chat's composer (GRA-1998), written down as they say it. The page
// streams its microphone to its own origin over a WebSocket, as `connect-src
// 'self'` allows and nothing else; core relays it to live transcription behind
// its interface (src/models/voice/transcription.ts), which reaches the provider
// fixed in src/models/platform-ai.ts, through connect with Grasp's own key. No
// provider token or host ever reaches the browser (GRA-361, A2).
//
// The socket's protocol, one session per socket:
//
// - Open: `GET /api/transcription`, `Upgrade: websocket`, from the
//   deployment's own origin (426 without the upgrade, 403 from any other
//   origin, or none). The URL carries nothing secret.
// - The page's first frame, within `startWaitMs`, is text: `{"type": "start",
//   "language", "sampleRate"}` (`transcriptionStartSchema`). Whoever is signed
//   in dictates, by the session cookie the upgrade carried.
// - Core answers `{"type": "ready", "maxSeconds"}` once the
//   upstream is open, or an `error` frame and closes.
// - Then the page sends binary frames of audio, 16-bit little-endian PCM,
//   mono, at `sampleRate`, each at most `maxTranscriptionFrameBytes`, and
//   `{"type": "commit"}` to settle what was said so far. Audio before
//   `ready` is refused.
// - Core sends `{"type": "partial", "text"}` as it hears, and `{"type":
//   "final", "text", "words"}` once settled, words timed in ms.
// - `{"type": "error", "code", "message"}` comes before core closes for
//   any reason but an ordinary end; the close code says how
//   (`transcriptionCloseCodes`): 1000 ended, 1008 refused, 1011 failed.
// - When either side closes, core closes the other.
//
// What it must not do, and what stops it:
//
// - Listen for anyone (GRA-361, C4): only for someone signed in. Nothing
//   reaches the upstream before that, and nothing but `start` is read until
//   it.
// - Keep listening once that no longer holds (GRA-361, L7, L8): the session of
//   whoever is signed in is checked again every `sessionRecheckMs` while the
//   socket is open (it carries audio all the while, so it is always in use, as
//   a `/rpc` connection is while it is asked or sent something), and a socket
//   ends once it fails, or once the check can't be made.
// - Lend someone's cookie to another site: browsers send cookies with
//   any WebSocket upgrade, so the upgrade must come from the deployment's
//   own origin (`isOwnOrigin`), as `/rpc`'s.
// - Keep the audio (A1): each frame is passed on and dropped; only its
//   length is counted. Nothing heard is logged, counted or audited.
// - Run up the bill (C1): a socket hears at most `maxSessionSeconds` of audio,
//   and is open at most `maxOpenMs`, then ends; each person has minutes a day
//   (`heardBudget`), which a socket holds as it opens (the store's
//   `transcriptionOpened`), so sockets opened side by side share one budget;
//   the router limits sockets opened per address (`VOICE_RATE_LIMIT`). The
//   model gateway admits each socket as it opens, for the seconds it holds,
//   before the upstream is opened (models/voice/gateway.ts, `listen`), judged
//   by the rules as any model call; once it closed, it is charged the seconds
//   it heard, and audited as a model call, never with anything heard.
//
// Every member may dictate (GRA-1998), where only admins could listen.
// What that changes, and what holds it:
//
// - Who gets in. Anyone `identify` finds behind the upgrade's session: a
//   current member of this organization, whatever their role. Nobody
//   signed in, a removed or erased member, a session for an interview
//   alone (GRA-1790) and anyone before Grasp's go but its admins have no
//   identity and are refused. A deployment holds one organization: a
//   member of another has no session here. Grasp's staff dictate as the
//   admins they are here, each ask in the client's audit log
//   (`auditStaffRoute`).
// - One person running up Grasp's bill, which is every member's now, not
//   a few admins': each person has the half hour a day an admin had
//   (`heardBudget`), counted by their user ID alone, so no role
//   has two and a change of role starts none; held as a socket opens, so
//   any number of sockets, tabs or devices side by side share it, and a
//   socket whose close is never counted keeps what it held. The most a
//   deployment can hear a day is its members times that, and the
//   gateway's own limits on Grasp's key stand above it.
// - Opening and closing sockets with nothing said, each an upstream
//   session on Grasp's key and a `model.call` in the audit log for none
//   of the budget: a socket's close counts what the gateway charges, its
//   seconds rounded up, and a second at least (the store's
//   `transcriptionClosed`), for staff too. So a day's
//   budget is at most as many sockets as it has seconds, 1,800 a person.
// - Accepted, as decided: dictation is on Grasp's key, so it is in
//   Grasp's own spend and never in the organization's spend overview or
//   under its month's limit; what bounds it is the members times 1,800
//   seconds a day.
// - Spending someone else's minutes: the budget is keyed by the session's
//   user ID, never by anything the page sends. The start names no person.
// - A member removed, erased or signed out while a socket is open: the
//   check every `sessionRecheckMs` finds nobody, and ends it, upstream
//   too. A changed role ends nothing: every role may dictate.
// - Another site opening it with a member's cookie (cross-site WebSocket
//   hijacking), to listen or to spend their minutes: the own-origin check
//   on the upgrade, before any socket is made, holds for every member as
//   it did for an admin.
// - What they dictate kept anywhere: nothing more is stored than before.
//   The store holds the seconds held against today's budget under the
//   user ID, gone the next day; the words go back to the page alone, and
//   to a chat only if the member sends them, as typed words do.
// - The audit log saying something else than what happened: a dictation
//   is one `model.call` when its socket closed, by the member
//   (`actorOf`), for `chat.dictation`, with the seconds heard and their
//   cost, never per frame and never anything heard; refused by the
//   gateway, one `model.refused`. It is not the onboarding's: nothing is
//   written in the onboarding's name, and none of it counts in the
//   onboarding's use.
// - The words transcription listens out for (`listeningTerms`): a
//   dictation gets the company's own, as an admin's did, never a team's
//   names. They go to the provider as hints, and come back only when
//   said.

/** How long the page has to send `start`. */
const startWaitMs = 10_000;

/** The most audio one socket takes, in seconds: then the page opens another. */
const maxSessionSeconds = 15 * 60;

/**
 * The longest one socket stays open, audio or not: twice the audio it may
 * hear, for the pauses of someone talking.
 */
const maxOpenMs = 2 * maxSessionSeconds * 1000;

/** Seconds of dictation heard a day for a person, whatever their role: half an hour. */
const heardBudget = 30 * 60;

/** What the gateway is told a socket is for: a person's dictation, counted as theirs. */
const dictationListening = {
  purpose: "chat.dictation",
  work: { platform: "dictation" },
} as const satisfies Pick<ListeningCall, "purpose" | "work">;

/** The gateway's refusals, as the page is told them; any other is a failure. */
const gatewayRefusals: Partial<
  Record<string, Parameters<typeof transcriptionErrors.create>[0]>
> = {
  "model.unconfigured": "transcription.unavailable",
  "model.not_allowed": "transcription.unavailable",
};

/** Bytes of one second of audio at `sampleRate`: 16-bit, mono. */
const bytesPerSecond = (sampleRate: number): number => sampleRate * 2;

type Start = z.output<typeof transcriptionStartSchema>;

/** Whom a session is for: what it is counted under, and how it is noted. */
interface Hearer {
  who: string;
  /** Seconds heard under `who` today, before this session. */
  heard: number;
  by: AuditActor;
  /** Checks again that it may still listen: why not, or `undefined`. */
  still: () => Promise<CodedError | undefined>;
}

/**
 * Why someone signed in no longer may listen, or `undefined`: their
 * session ended, or they were removed, and `identify` finds nobody.
 */
const signedInStill = async (
  env: Env,
  headers: Headers,
  userId: string
): Promise<CodedError | undefined> => {
  const person = await identify(env, headers);
  return person?.userId === userId
    ? undefined
    : authErrors.create("auth.unauthenticated");
};

/** Whom a session is for, or why it is refused: someone signed in, Grasp's staff included. */
const forSignedIn = async (
  env: Env,
  headers: Headers
): Promise<Hearer | CodedError> => {
  const person = await identify(env, headers);
  if (person === undefined) {
    return authErrors.create("auth.unauthenticated");
  }
  // A staff member's view is in the client's audit log (audit/staff-audit.ts).
  await auditStaffRoute(env, person, "onboarding.transcription");
  // One budget a person, by their user ID, whatever their role.
  const { who, heard } = await onboardingStore(env).heardForUser(person.userId);
  return {
    who,
    heard,
    by: actorOf(person),
    still: async () => await signedInStill(env, headers, person.userId),
  };
};

/** Sends `message` to the page, if its socket is still open. */
const tell = (socket: WebSocket, message: TranscriptionMessage): void => {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
};

/** Closes `socket` as it may still be: a socket closed already stays so. */
const closeQuietly = (socket: WebSocket, code: number): void => {
  try {
    socket.close(code, code === transcriptionCloseCodes.ended ? "Done" : "");
  } catch {
    // Closed already.
  }
};

/** How a session ended, as its socket closes (`transcriptionCloseCodes`). */
type Ended = keyof typeof transcriptionCloseCodes;

/**
 * How a session the gateway admitted ended, as its audit entry says:
 * cancelled when it ended before its upstream opened.
 */
const outcomeOf = (
  ended: Ended,
  session: TranscriptionSession | undefined
): ListeningOutcome => {
  if (ended === "failed") {
    return "failed";
  }
  return session === undefined ? "cancelled" : "answered";
};

/** One page's socket, and the session it relays to. */
class Relay {
  readonly #env: Env;
  readonly #headers: Headers;
  readonly #socket: WebSocket;
  readonly #requestId: string;
  readonly #ctx: Pick<ExecutionContext, "waitUntil">;
  #state: "waiting" | "starting" | "open" | "ended" = "waiting";
  #deadline: ReturnType<typeof setTimeout> | undefined = undefined;
  #session: TranscriptionSession | undefined = undefined;
  #hearer: Hearer | undefined = undefined;
  /** What the model gateway admitted, to charge once the session ends. */
  #listening: Listening | undefined = undefined;
  /** Seconds this socket holds of its budget, and the day it holds them on. */
  #held = 0;
  #day = "";
  #recheck: ReturnType<typeof setInterval> | undefined = undefined;
  #rate = 0;
  /** Bytes of audio passed on, and the most this socket may. */
  #bytes = 0;
  #maxBytes = 0;
  /** Whether the most was set by the day's budget rather than the socket's length. */
  #byBudget = false;

  constructor(
    env: Env,
    headers: Headers,
    socket: WebSocket,
    requestId: string,
    ctx: Pick<ExecutionContext, "waitUntil">
  ) {
    this.#env = env;
    this.#headers = headers;
    this.#socket = socket;
    this.#requestId = requestId;
    this.#ctx = ctx;
  }

  listen(): void {
    this.#socket.addEventListener("message", (event) => {
      const data: unknown = event.data;
      this.#heard(data);
    });
    this.#socket.addEventListener("close", () => {
      this.#end("ended");
    });
    this.#socket.addEventListener("error", () => {
      this.#end("ended");
    });
    this.#deadline = setTimeout(() => {
      this.#refuse(transcriptionErrors.create("transcription.invalid"));
    }, startWaitMs);
  }

  #heard(data: unknown): void {
    if (this.#state === "waiting" && typeof data === "string") {
      // Runs for as long as the socket is open: the socket keeps it alive.
      void this.#start(data);
    } else if (this.#state === "open" && typeof data === "string") {
      this.#control(data);
    } else if (this.#state === "open" && data instanceof ArrayBuffer) {
      this.#audio(data);
    } else if (this.#state !== "ended") {
      // Audio before `start`, or anything before `ready`.
      this.#refuse(transcriptionErrors.create("transcription.invalid"));
    }
  }

  async #start(text: string): Promise<void> {
    this.#state = "starting";
    clearTimeout(this.#deadline);
    const parsed = transcriptionStartSchema.safeParse(
      text.length > maxTranscriptionTextBytes ? undefined : jsonOf(text)
    );
    if (!parsed.success) {
      this.#refuse(transcriptionErrors.create("transcription.invalid"));
      return;
    }
    const start = parsed.data;
    let hearer: Hearer | CodedError;
    try {
      hearer = await forSignedIn(this.#env, this.#headers);
    } catch {
      log.error("transcription.check_failed", { requestId: this.#requestId });
      this.#fail(transcriptionErrors.create("transcription.failed"));
      return;
    }
    if (this.#isEnded()) {
      return;
    }
    if (hearer instanceof Error) {
      this.#refuse(hearer);
      return;
    }
    if (hearer.heard >= heardBudget) {
      this.#refuse(transcriptionErrors.create("transcription.allowance_used"));
      return;
    }
    await this.#open(start, hearer);
  }

  async #open(start: Start, hearer: Hearer): Promise<void> {
    let held: { held: number; day: string };
    try {
      held = await onboardingStore(this.#env).transcriptionOpened({
        who: hearer.who,
        budget: heardBudget,
        most: maxSessionSeconds,
      });
    } catch {
      log.error("transcription.hold_failed", { requestId: this.#requestId });
      this.#fail(transcriptionErrors.create("transcription.failed"));
      return;
    }
    if (held.held <= 0) {
      // Spent meanwhile, by another socket.
      this.#refuse(transcriptionErrors.create("transcription.allowance_used"));
      return;
    }
    this.#hearer = hearer;
    this.#held = held.held;
    this.#day = held.day;
    if (this.#isEnded()) {
      // Ended while it was held, which `#end` couldn't give back yet.
      this.#ctx.waitUntil(this.#count());
      return;
    }
    const listening = await this.#admitted(hearer, held.held);
    if (listening === undefined) {
      return;
    }
    let session: TranscriptionSession;
    try {
      // The page names none: what to listen out for is the store's.
      const keyterms = await onboardingStore(this.#env).listeningTerms();
      session = await platformTranscription(listening).open({
        language: start.language,
        keyterms,
        sampleRate: start.sampleRate,
      });
    } catch (error) {
      const code = transcriptionErrors.codeOf(error) ?? "transcription.failed";
      log.warn("transcription.unopened", { requestId: this.#requestId, code });
      this.#fail(transcriptionErrors.create(code));
      return;
    }
    // The page left while it opened.
    if (this.#isEnded()) {
      session.close();
      return;
    }
    this.#session = session;
    this.#rate = start.sampleRate;
    this.#byBudget = held.held < maxSessionSeconds;
    this.#maxBytes = held.held * bytesPerSecond(this.#rate);
    this.#state = "open";
    tell(this.#socket, {
      type: "ready",
      maxSeconds: held.held,
    });
    const openedAt = Date.now();
    this.#recheck = setInterval(() => {
      void this.#checkAgain(hearer, openedAt);
    }, sessionRecheckMs);
    void this.#relay(session);
  }

  /**
   * The model gateway's admission for the seconds held: the platform's
   * key, the rules and the deployment's budgets, before anything is sent
   * upstream. `undefined` once the session ended, refused, failed, or
   * left by the page meanwhile; what was admitted then is given back.
   */
  async #admitted(
    hearer: Hearer,
    seconds: number
  ): Promise<Listening | undefined> {
    let listening: Listening;
    try {
      listening = await voiceModels(this.#env).listen({
        model: transcriptionModel,
        seconds,
        // Open at most `maxOpenMs`, ended by the check after it.
        openMs: maxOpenMs + sessionRecheckMs,
        ...dictationListening,
        trigger: hearer.by,
        requestId: this.#requestId,
      });
    } catch (error) {
      const modelCode = modelErrors.codeOf(error);
      const code = gatewayRefusals[modelCode ?? ""] ?? "transcription.failed";
      log.warn("transcription.unadmitted", {
        requestId: this.#requestId,
        code: modelCode ?? code,
      });
      this.#fail(transcriptionErrors.create(code));
      return undefined;
    }
    this.#listening = listening;
    if (this.#isEnded()) {
      // The page left while it was admitted: nothing heard.
      this.#ctx.waitUntil(this.#charge("cancelled"));
      return undefined;
    }
    return listening;
  }

  /** Ends the session once it has been open too long, or may no longer listen. */
  async #checkAgain(hearer: Hearer, openedAt: number): Promise<void> {
    if (Date.now() - openedAt >= maxOpenMs) {
      this.#end("ended", transcriptionErrors.create("transcription.expired"));
      return;
    }
    let why: CodedError | undefined;
    try {
      why = await hearer.still();
    } catch {
      // Fails closed: a check that can't be made doesn't let it go on.
      log.error("transcription.check_failed", { requestId: this.#requestId });
      this.#fail(transcriptionErrors.create("transcription.failed"));
      return;
    }
    if (why !== undefined) {
      this.#refuse(why);
    }
  }

  /** Passes on what the upstream hears, until it ends. */
  async #relay(session: TranscriptionSession): Promise<void> {
    for await (const event of session.events) {
      if (this.#isEnded()) {
        return;
      }
      if (event.type === "partial") {
        tell(this.#socket, { type: "partial", text: event.text });
      } else if (event.type === "committed") {
        tell(this.#socket, {
          type: "final",
          text: event.text,
          words: event.words,
        });
      } else {
        log.warn("transcription.upstream_failed", {
          requestId: this.#requestId,
          code: event.code,
        });
        this.#fail(transcriptionErrors.create("transcription.failed"));
        return;
      }
    }
    this.#end("ended");
  }

  /** Whether the session ended, while an await gave the page time to end it. */
  #isEnded(): boolean {
    return this.#state === "ended";
  }

  #control(text: string): void {
    const parsed = transcriptionCommitSchema.safeParse(
      text.length > maxTranscriptionTextBytes ? undefined : jsonOf(text)
    );
    if (parsed.success) {
      this.#session?.commit();
    } else {
      this.#refuse(transcriptionErrors.create("transcription.invalid"));
    }
  }

  #audio(data: ArrayBuffer): void {
    const size = data.byteLength;
    if (size === 0 || size > maxTranscriptionFrameBytes || size % 2 !== 0) {
      this.#refuse(transcriptionErrors.create("transcription.invalid"));
      return;
    }
    if (this.#bytes + size > this.#maxBytes) {
      if (this.#byBudget) {
        this.#refuse(
          transcriptionErrors.create("transcription.allowance_used")
        );
      } else {
        this.#end("ended", transcriptionErrors.create("transcription.expired"));
      }
      return;
    }
    this.#bytes += size;
    this.#session?.send(new Uint8Array(data));
  }

  #refuse(error: CodedError): void {
    this.#end("refused", error);
  }

  #fail(error: CodedError): void {
    this.#end("failed", error);
  }

  /**
   * Ends the session once, whoever ended it: the upstream closed with
   * the page, the page with the upstream, and what it heard counted.
   */
  #end(ended: Ended, error?: CodedError): void {
    if (this.#isEnded()) {
      return;
    }
    this.#state = "ended";
    clearTimeout(this.#deadline);
    clearInterval(this.#recheck);
    this.#session?.close();
    if (error !== undefined) {
      tell(this.#socket, {
        type: "error",
        code: error.code,
        message: error.message,
      });
    }
    closeQuietly(this.#socket, transcriptionCloseCodes[ended]);
    if (this.#hearer !== undefined) {
      this.#ctx.waitUntil(this.#count());
    }
    if (this.#listening !== undefined) {
      this.#ctx.waitUntil(this.#charge(outcomeOf(ended, this.#session)));
    }
  }

  /** Seconds of audio passed on upstream. */
  #seconds(): number {
    return this.#rate === 0 ? 0 : this.#bytes / bytesPerSecond(this.#rate);
  }

  /**
   * Charges what the upstream heard against the deployment's budgets, and
   * audits it as a model call (`Listening.heard`, which never throws).
   */
  async #charge(outcome: ListeningOutcome): Promise<void> {
    await this.#listening?.heard(this.#seconds(), outcome);
  }

  async #count(): Promise<void> {
    const hearer = this.#hearer;
    if (hearer === undefined) {
      return;
    }
    try {
      await onboardingStore(this.#env).transcriptionClosed({
        who: hearer.who,
        seconds: this.#seconds(),
        held: this.#held,
        day: this.#day,
      });
    } catch {
      log.error("transcription.count_failed", { requestId: this.#requestId });
    }
  }
}

/** `GET /api/transcription`: a live transcription, for whoever is signed in. */
export const transcriptionResponse = (
  request: Request,
  env: Env,
  requestId: string,
  ctx: Pick<ExecutionContext, "waitUntil">
): Response => {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    const response = errorResponse(
      426,
      requestErrors.create("request.upgrade_required"),
      requestId
    );
    response.headers.set("Upgrade", "websocket");
    return response;
  }
  if (!isOwnOrigin(request, env)) {
    return errorResponse(
      403,
      requestErrors.create("request.forbidden"),
      requestId
    );
  }
  const { 0: client, 1: server } = new WebSocketPair();
  // Audio as bytes, in order, rather than a `Blob` read later.
  server.binaryType = "arraybuffer";
  server.accept();
  new Relay(env, request.headers, server, requestId, ctx).listen();
  return new Response(null, { status: 101, webSocket: client });
};
