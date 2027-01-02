import { teammateErrors, teammateIdSchema } from "@grasp-os/shared/teammates";
import type { Key, Setup } from "@grasp-os/shared/teammates";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import type { Member } from "../auth/identity.ts";
import { teammateObject } from "../platform/durable-objects.ts";
import {
  requireTeammate,
  readsPlaybook,
  refuse,
  reviewsTeammate,
} from "../teammates/access.ts";
import type { SoulNamed, TurnContext } from "./assistant/agent.ts";
import type { AgentScope } from "./assistant/scope.ts";
import { isAskedKey, isCardAnswer, isRoutineKey } from "./entries.ts";
import type { Question } from "./turn.ts";

// The teammate a chat is with (`ChatBinding.about`), as the chat's person
// may have it now: read by its ID alone as a question comes and again
// before each request to the model (harness.ts), never from the page
// or from what an earlier read found. So a new playbook, a new owner, a
// pause or an erasure counts from the next request. The chat keeps none of
// it (chat/assistant/chat-agent.ts `teammateShown`): once someone may not read
// a playbook, all their chat still holds of it is what the teammate itself
// said in its answers.

/**
 * A teammate as a chat with it is told of it (chat/assistant/agent.ts
 * `teammateNoteText`).
 */
export interface ChatTeammate {
  id: Key["teammateId"];
  name: string;
  role: string;
  /** Whose teammate it is; null for nobody's now. */
  ownerName: string | null;
  state: "active" | "paused";
  starter: Setup["starter"];
  /**
   * Whether it may draft for people outside the company, each for review:
   * only for who sees it in its settings, its owner and admins.
   */
  outsideMail?: Setup["outsideMail"];
  /** Whether the person checks its drafts now: its owner or its backup. */
  reviews: boolean;
  /** Whether the person may change its name and settings now: its owner or an admin. */
  manages: boolean;
  /** Whether it is the person's own. */
  theirs: boolean;
  /** How it works, by its owner: only for who may read it; empty for one with no set work yet. */
  playbook?: string;
  /** Whether it opened this chat by asking what to help with (`ChatBinding.askedFirst`). */
  askedFirst?: boolean;
}

/**
 * Whether a turn of `scope` may propose its person a new Soul
 * (`TurnContext.souls`, chat/assistant/propose-soul.ts): in their own chat in
 * Grasp, whose page has the card, with no teammate in it; never in Plan
 * mode nor in a turn a routine asked, which finds nobody there.
 */
export const soulsIn = (
  teammate: ChatTeammate | undefined,
  personal: boolean,
  { via, plan, unattended }: Pick<AgentScope, "plan" | "unattended" | "via">
): Pick<TurnContext, "souls"> =>
  personal &&
  via === "web" &&
  teammate === undefined &&
  plan !== true &&
  unattended !== true
    ? { souls: true }
    : {};

/**
 * What a turn keeps of `teammate`, whom its chat is with
 * (`TurnContext.reviews`): its ID, where its person checks its drafts and
 * the answer reaches them alone (`personal`), and whether they may rename
 * it as well (`TurnContext.renames`), which a backup may not.
 */
export const reviewsIn = (
  teammate: ChatTeammate | undefined,
  personal: boolean
): Pick<TurnContext, "renames" | "reviews"> =>
  personal && teammate?.reviews === true
    ? {
        reviews: teammate.id,
        ...(teammate.manages ? { renames: true } : {}),
      }
    : {};

/** How a turn came to be asked: its question, as core has it, with its `key`, and whether it goes on from one cut off. */
export interface HowAsked {
  key: string | undefined;
  continues: boolean;
  question: Pick<Question, "built" | "handed" | "timeZone" | "typed">;
}

/**
 * Whether its person asked a turn in words of their own. Not one that goes
 * on once they answered a card (`isCardAnswer`) or from where it was cut off
 * (`continues`), nor one a routine or another chat asked, also asked again.
 */
const isInTheirWords = ({
  key,
  continues,
  question: { typed, handed, built },
}: HowAsked): boolean =>
  !continues &&
  !isCardAnswer(key) &&
  !isRoutineKey(key) &&
  !isAskedKey(key) &&
  // Of a question all theirs, core says none of these.
  typed === undefined &&
  handed === undefined &&
  built === undefined;

/**
 * And where a turn of `scope` may propose its person a routine
 * (`TurnContext.routines`), with it or, in any other chat, with a Soul of
 * theirs: only where the answer reaches them alone (`personal`), in Grasp,
 * whose page has the card, never in Plan mode nor in a turn a routine
 * asked, which finds nobody there. Grasp's staff have no Souls; a guest has
 * no chat. Where they asked the turn in words of their own it may do so at
 * once (`TurnContext.routinesAtOnce`).
 */
export const routinesIn = (
  teammate: ChatTeammate | undefined,
  personal: boolean,
  { via, plan, unattended }: Pick<AgentScope, "plan" | "unattended" | "via">,
  { staff }: Pick<Member, "staff">,
  asked: HowAsked
): Pick<TurnContext, "routines" | "routinesAtOnce"> => {
  if (
    !personal ||
    via !== "web" ||
    plan === true ||
    unattended === true ||
    staff
  ) {
    return {};
  }
  const { timeZone } = asked.question;
  return {
    routines: teammate?.id ?? "theirs",
    ...(isInTheirWords(asked)
      ? { routinesAtOnce: timeZone === undefined ? {} : { timeZone } }
      : {}),
  };
};

/**
 * And where `teammate`, which has no set work yet, may take what its owner
 * wants its help with for its work (`TurnContext.takesWork`,
 * teammate-work.ts): in their own chat with it, in a turn they asked
 * themselves, which no other chat did for them (`asked`).
 */
export const takesWorkIn = (
  teammate: ChatTeammate | undefined,
  personal: boolean,
  { via, plan, unattended }: Pick<AgentScope, "plan" | "unattended" | "via">,
  asked: boolean
): Pick<TurnContext, "takesWork"> =>
  personal &&
  via === "web" &&
  plan !== true &&
  unattended !== true &&
  !asked &&
  teammate?.theirs === true &&
  teammate.role === ""
    ? { takesWork: teammate.id }
    : {};

/**
 * And whether `teammate` may put an emoji on what its person wrote
 * (`TurnContext.reacts`, chat/assistant/react.ts): in a chat of their own in
 * Grasp, whose page shows it, in a turn they asked in words of theirs: in any
 * other they wait for what it does, and the chat shows no message of theirs to
 * put it on.
 */
export const reactsIn = (
  teammate: ChatTeammate | undefined,
  personal: boolean,
  { via, plan, unattended }: Pick<AgentScope, "plan" | "unattended" | "via">,
  asked: HowAsked
): Pick<TurnContext, "reacts"> =>
  teammate !== undefined &&
  personal &&
  via === "web" &&
  plan !== true &&
  unattended !== true &&
  isInTheirWords(asked)
    ? { reacts: true }
    : {};

/** Whether a turn of `scope` is one a routine asked (`TurnContext.routine`), by its question's `key`. */
export const routineIn = (
  personal: boolean,
  { via }: Pick<AgentScope, "via">,
  key: string | undefined
): Pick<TurnContext, "routine"> =>
  personal && via === "web" && isRoutineKey(key) ? { routine: true } : {};

/**
 * And which of `souls`, its person's own at work (`soulsOf`), a turn of
 * `scope` may ask for a part of its work (`TurnContext.helpers`,
 * ask-soul.ts): any but the one its chat is with, where the answer
 * reaches the person alone, in Grasp. A routine's turn may, as nobody has to
 * answer. Never in Plan mode, nor in a turn another chat asked (`asked`):
 * so a Soul asked never asks on.
 */
export const helpersIn = (
  souls: readonly (SoulNamed & { theirs: boolean })[],
  teammate: ChatTeammate | undefined,
  personal: boolean,
  { via, plan }: Pick<AgentScope, "plan" | "via">,
  { staff }: Pick<Member, "staff">,
  asked: boolean
): Pick<TurnContext, "asked" | "helpers"> => {
  if (asked) {
    return { asked: true };
  }
  const helpers = souls.flatMap(({ theirs, id, name, role }) =>
    theirs && id !== teammate?.id ? [{ id, name, role }] : []
  );
  return personal &&
    via === "web" &&
    plan !== true &&
    !staff &&
    helpers.length > 0
    ? { helpers }
    : {};
};

/**
 * Teammate `id`, where `personId` may chat with it, each in a chat of their
 * own: its owner also while it is paused; anyone else, its backup too, only
 * while it is active, as for any new work (`teammate.paused`). Refused as
 * one that isn't there (`teammate.not_found`) for a guest, once it or the
 * person is gone, and while its owner is suspended, when it works for
 * nobody.
 */
export const mayChatWith = async (env: Env, personId: string, id: string) => {
  const parsed = teammateIdSchema.safeParse(id);
  return parsed.success
    ? await requireTeammate(
        env,
        personId,
        { teammateId: parsed.data },
        "public",
        "workingOrOwned"
      )
    : refuse("not_found");
};

/**
 * Whether teammate `id` opens a chat of `personId`'s by asking what to help
 * with (apps/web chat/first-question-card.tsx): it is theirs, and has no set
 * work yet.
 */
export const asksFirst = async (
  env: Env,
  personId: string,
  id: string
): Promise<boolean> => {
  const row = await drizzle(env.DB).get(
    sql`select 1 from teammates where id=${id} and owner_id=${personId} and role='' and state!='erased'`
  );
  return row !== undefined;
};

/**
 * Teammate `id` as a chat of `personId`'s with it is told of it, where they
 * may have one (`mayChatWith`). Its playbook is told to who may read it in
 * its settings (`readsPlaybook`). Anyone else's chat isn't told that there
 * is one either: the model can't give away what it never had.
 */
export const chatTeammate = async (
  env: Env,
  personId: string,
  id: string
): Promise<ChatTeammate> => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- at most one retry after a concurrent ownership change
    const row = await mayChatWith(env, personId, id);
    const manages = row.owner_id === personId || !!row.admin;
    const told = {
      id: row.id,
      name: row.name,
      role: row.role,
      ownerName: row.owner_name,
      state: row.state,
      starter: row.starter,
      ...(manages ? { outsideMail: row.outside_mail } : {}),
      reviews: reviewsTeammate(row, personId),
      manages,
      theirs: row.owner_id === personId,
    };
    if (!readsPlaybook(row, personId)) {
      // What an owner chooses to share of a playbook with colleagues would be
      // told here, and nowhere else.
      return told;
    }
    const key = { teammateId: row.id };
    const teammate = teammateObject(env, key.teammateId);
    try {
      // oxlint-disable-next-line no-await-in-loop -- at most one retry after a concurrent ownership change
      return { ...told, playbook: await teammate.instructions(personId, key) };
    } catch (error) {
      if (
        attempt === 1 ||
        teammateErrors.codeOf(error) !== "teammate.forbidden"
      ) {
        throw error;
      }
      // Theirs to read no more since `row` was: read again, as it is now.
    }
  }
  return refuse("forbidden");
};
