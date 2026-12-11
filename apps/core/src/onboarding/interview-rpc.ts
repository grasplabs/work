import {
  approvedFactsSchema,
  interviewErrors,
  interviewFeedbackSchema,
  interviewNoticeSchema,
  interviewSaveSchema,
  remindAtSchema,
} from "@grasp-os/shared/interview-links";
import type {
  ApprovedFact,
  InterviewApi,
  InterviewApproval,
  InterviewDeleted,
  InterviewFeedback,
  InterviewLater,
  InterviewParticipation,
  InterviewSave,
  InterviewSaved,
  InterviewSession,
  InterviewWithdrawal,
} from "@grasp-os/shared/interview-links";
import {
  voiceOpenSchema,
  voicePassSchema,
} from "@grasp-os/shared/interview-voice";
import type {
  VoiceOpen,
  VoiceSessionJoin,
} from "@grasp-os/shared/interview-voice";
import { log } from "@grasp-os/shared/log";
import type { z } from "zod";

import { CoreRpcTarget } from "../rpc-target.ts";
import { sessionCaller } from "./interview-caller.ts";
import { eraseOwedOfPersonQuietly } from "./new-brain.ts";
import { onboardingStore } from "./store-stub.ts";
import type { LinkActed, LinkAnswer, LinkCaller } from "./store.ts";
import { companyName } from "./team-map.ts";
import { closeVoice, openVoice } from "./voice.ts";

// Everyone's own interview (`@grasp-os/shared/interview-links`): the
// page's calls over core's connection (`CoreApi.interview`), each reading
// the session of the company's sign-in again (interview-caller.ts). How it
// can fail, from the threat model (GRA-307, L1 to L11, and GRA-1790), and
// what stops it:
//
// - A session for someone's interview alone reaching anything else: its
//   connection hands out this target and nothing of a member's
//   (rpc.ts `CoreRpc.authenticate` refuses it), and this target hands out
//   no other.
// - Someone else signed in, the company's admin among them (L1, L3): the
//   interview belongs to the account that first opened it signed in with
//   the address it was sent to, verified by the company's sign-in
//   (GRA-1790); everything on it needs that account's session, and anyone
//   else is told they have no interview, as for one that never was.
// - Where a link's secret alone opens it (a staging test company,
//   interview-caller.ts `linkOpenEnabled`): the secret is 256 bits, made
//   from core's key and a random id per person (link-secret.ts); the store
//   keeps the id and the secret's hash, and is only ever given hashes. It
//   is never in a log, an error, the audit log or a referrer
//   (`no-referrer` on the page, frontend.ts).
// - Two tabs losing a save (L4): saves are versioned, and one from an
//   older copy is refused with the copy kept.
// - Opening too early, while paused, or too late (L5, L6, L8): a link
//   opens once it was sent (the store's alarm, by its day and its lead),
//   while the interviews run and the agreements are in; after the plan's
//   last day what was said can be read and deleted, and nothing more.
//   Once they approved what was read back, adding and deleting work for
//   7 days (DELETE_DAYS) for the account the link belongs to; after that
//   it only reads.
// - Someone taken off the list (L7): their link, and what they said, go
//   with them, and their link answers as one that never was (L10).
// - A lost device (L9): nothing to do; they sign in on another one. Staff
//   give a new start from Grasp's admin when an interview went wrong
//   (admin-command.ts).
// - Floods (L11): the router limits the connection's upgrades
//   (`RPC_RATE_LIMIT`) and the farewells (`INTERVIEW_RATE_LIMIT`), each
//   connection counts its calls before anything is looked up
//   (`connectionCallsPerMinute`), and the store counts calls per interview
//   (`linkCallsPerMinute`).
// - The company reading what someone said, or what they did with it: what
//   someone does in their interview is in the onboarding's own log, which only
//   staff read, never in the audit log, which the company's admin reads.
//   Who took part is no secret from the company (Nick, 30 Nov 2026): their
//   sign-in is in their company's own sign-in records, as every sign-in
//   is, and the page says so before they sign in (GRA-1790); Grasp makes
//   no membership for them while the gate is closed.
//
// And from the threat model of read-back approval (GRA-329, T1 to T8):
//
// - Recording or a model before they agreed to take part (T1): `participate`
//   keeps the notice they read, its purpose and audience; every turn, story
//   and live transcription is refused without it (the store's
//   `#participating`).
// - An edited fact keeping its approval (T2): `approve` names each fact's
//   revision, a hash of exactly what was read back and kept; only a fact
//   whose saved revision was approved counts, whatever the page says.
// - An approval replayed or sent twice, or a lost answer (T3, T7): the
//   receipt is made from the revisions approved, so the same approval
//   answers the same receipt; one of a revision no longer kept is refused
//   with the copy kept.
// - Withdrawing (T5): `withdraw` stops recording, models, drawing and the
//   brain at once, and takes out what the brain has that rests on them.

/** What the store answered, or its refusal thrown. */
const valueOf = <T>(result: LinkAnswer<T>): T => {
  if (result.ok) {
    return result.value;
  }
  if (result.code === "interview.not_found") {
    log.warn("interview.not_found", {});
  }
  throw interviewErrors.create(result.code);
};

/** `input`, as `schema` reads it, or refused as `interview.invalid`. */
const parsed = <Schema extends z.ZodType>(
  schema: Schema,
  input: unknown
): z.output<Schema> =>
  interviewErrors.parse("interview.invalid", schema, input);

/**
 * How many calls one connection may make on interviews a minute, counted
 * in memory before a session or an interview is looked up: as many as the
 * store takes on one interview (`linkCallsPerMinute`).
 */
export const connectionCallsPerMinute = 60;

/** A connection's calls on interviews in the minute since `since`. */
export interface CallCount {
  since: number;
  made: number;
}

/** The signed-in person's own interview, over core's connection (`CoreApi.interview`). */
export class InterviewRpc extends CoreRpcTarget implements InterviewApi {
  readonly #env: Env;
  readonly #headers: Headers;
  readonly #calls: CallCount;
  readonly #link: string | undefined;

  /**
   * For the connection whose upgrade carried `headers` (only its cookie),
   * counting on its `calls`, and `link`, a link's secret, where it alone
   * opens an interview.
   */
  constructor(env: Env, headers: Headers, calls: CallCount, link?: string) {
    super();
    this.#env = env;
    this.#headers = headers;
    this.#calls = calls;
    this.#link = link;
  }

  /**
   * Who calls, read again for each call: `interview.limited` past the
   * connection's calls (`connectionCallsPerMinute`), before anything is
   * looked up; `interview.sign_in` for nobody who may.
   */
  async #caller(): Promise<LinkCaller> {
    const now = Date.now();
    if (now - this.#calls.since >= 60_000) {
      this.#calls.since = now;
      this.#calls.made = 0;
    }
    this.#calls.made += 1;
    if (this.#calls.made > connectionCallsPerMinute) {
      throw interviewErrors.create("interview.limited");
    }
    const caller = await sessionCaller(this.#env, this.#headers, this.#link);
    if (caller === undefined) {
      throw interviewErrors.create("interview.sign_in");
    }
    return caller;
  }

  /**
   * What a call of their own took out of their interview leaves the new
   * Brain in the same call, and what it added goes in: the store says
   * whose interview it is, and the teams whose claims they backed before
   * it (`LinkWork`), only to whoever holds it, so anyone else's call does
   * no more than on an interview that never was. Whether every erasure it
   * owed landed (`eraseOwedOfPersonQuietly`).
   */
  async #settled(result: LinkActed<unknown>): Promise<boolean> {
    return (
      result.work === undefined ||
      (await eraseOwedOfPersonQuietly(
        this.#env,
        result.work.person,
        result.work.backed
      ))
    );
  }

  async open(): Promise<InterviewSession> {
    const caller = await this.#caller();
    const session = valueOf(
      await onboardingStore(this.#env).openInterview(caller)
    );
    // The company's name, which the start screen names: only for the
    // interview's own account, as everything else the session holds.
    return { ...session, company: await companyName(this.#env) };
  }

  async save(save: InterviewSave): Promise<InterviewSaved> {
    const { version, progress, page } = parsed(interviewSaveSchema, save);
    const { account } = await this.#caller();
    const result = await onboardingStore(this.#env).saveInterview(
      account,
      version,
      progress,
      page
    );
    await this.#settled(result);
    return valueOf(result);
  }

  async delete(): Promise<InterviewDeleted> {
    const { account } = await this.#caller();
    const result = await onboardingStore(this.#env).deleteInterview(account);
    // Done at once in the store; what the Brain kept is still being
    // removed while any of its erasures didn't land, and the page says so.
    const removed = await this.#settled(result);
    const deleted = valueOf(result);
    return removed ? deleted : { ...deleted, removing: true };
  }

  async participate(notice: number): Promise<InterviewParticipation> {
    const agreed = parsed(interviewNoticeSchema, notice);
    const { account } = await this.#caller();
    return valueOf(
      await onboardingStore(this.#env).participate(account, agreed)
    );
  }

  async approve(facts: ApprovedFact[]): Promise<InterviewApproval> {
    const approved = parsed(approvedFactsSchema, facts);
    const { account } = await this.#caller();
    const result = await onboardingStore(this.#env).approve(account, approved);
    await this.#settled(result);
    return valueOf(result);
  }

  async withdraw(): Promise<InterviewWithdrawal> {
    const { account } = await this.#caller();
    const result = await onboardingStore(this.#env).withdraw(account);
    // Final at once in the store; what the Brain kept is still being
    // removed while any of its erasures didn't land, and the page says so.
    const removed = await this.#settled(result);
    const withdrawn = valueOf(result);
    return removed ? withdrawn : { ...withdrawn, removing: true };
  }

  async remindLater(at: string): Promise<InterviewLater> {
    const when = parsed(remindAtSchema, at);
    const { account } = await this.#caller();
    return valueOf(await onboardingStore(this.#env).remindLater(account, when));
  }

  async giveFeedback(feedback: string): Promise<InterviewFeedback> {
    const written = parsed(interviewFeedbackSchema, feedback);
    const { account } = await this.#caller();
    return valueOf(
      await onboardingStore(this.#env).giveFeedback(account, written)
    );
  }

  async openVoice(open: VoiceOpen): Promise<VoiceSessionJoin> {
    const asked = parsed(voiceOpenSchema, open);
    return await openVoice(this.#env, await this.#caller(), asked);
  }

  async closeVoice(pass: string): Promise<void> {
    const held = parsed(voicePassSchema, pass);
    await closeVoice(this.#env, await this.#caller(), held);
  }
}
