import { heldNothing } from "@grasp-os/brain/skill-needs";
import { agentErrors } from "@grasp-os/shared/agent";
import { seedTitleOf } from "@grasp-os/shared/chat";
import type { ChatStop } from "@grasp-os/shared/chat";
import { chatFilesPerQuestionMax } from "@grasp-os/shared/chat-files";
import { chatMentionsMax } from "@grasp-os/shared/chat-mentions";
import type { KeptChatMake } from "@grasp-os/shared/chat-plans";
import type { ChatChannel } from "@grasp-os/shared/chat-platforms";
import { withinTime } from "@grasp-os/shared/deadline";
import { internalErrors, isExpectedError } from "@grasp-os/shared/errors";
import type { ChatId, ChatRef } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  chatQuestionCredentials,
  modelEfforts,
  modelErrors,
} from "@grasp-os/shared/models";
import type { ModelErrorCode } from "@grasp-os/shared/models";
import { permissionErrors } from "@grasp-os/shared/permissions";
import type { Authority } from "@grasp-os/shared/permissions";
import type { Role } from "@grasp-os/shared/roles";
import { canBuild, isAdmin, roleSchema } from "@grasp-os/shared/roles";
import { chatSubjectSchema } from "@grasp-os/shared/subject";
import type { ChatAbout, ChatSubject } from "@grasp-os/shared/subject";
import { teammateErrors } from "@grasp-os/shared/teammates";
import { z } from "zod";

import { accountNameOf, memberOf } from "../auth/identity.ts";
import type { Member } from "../auth/identity.ts";
import { profileAs } from "../brain/index.ts";
import type { HeldNow } from "../brain/skill-selection.ts";
import { skillsFor, skillsReachOf } from "../brain/skill-selection.ts";
import { channelText } from "../channels/stephen-rules.ts";
import type { AdmittedSession } from "../models/models.ts";
import { quotedPromptText } from "../models/prompt-text.ts";
import { companyDayZone } from "../organization/company-day.ts";
import { allInOrder } from "../platform/in-order.ts";
import { instructionFilesFor } from "../skills/instruction-files.ts";
import type { InstructionContext } from "../skills/instruction-files.ts";
import { isTurnSkill } from "./assistant/agent.ts";
import type {
  QuestionSubject,
  TurnContext,
  TurnSkill,
} from "./assistant/agent.ts";
import { restsSchema } from "./assistant/chat-code-runs.ts";
import { reachableTools } from "./assistant/connections.ts";
import type { AgentListedConnection } from "./assistant/connections.ts";
import { auditAgentCall, chatAgentId } from "./assistant/scope.ts";
import type { AgentScope } from "./assistant/scope.ts";
import { heldBy, heldIn } from "./assistant/skills.ts";
import { sameSubject } from "./binding.ts";
import type { TurnRequest, TurnStop } from "./harness.ts";
import { generatedTitle } from "./titles.ts";

// A chat's turn as its own object takes it (session.ts): the question
// checked, what the model reads besides it, and the record of the turn
// while its asker waits on it. Moved here from the person's object
// (workspace.ts), which keeps the person's list and hands the turn over.

/** A chat as a turn of it reads it: what its own object holds of it. */
export interface TurnChat {
  ref: ChatRef;
  personId: string;
  via: ChatChannel;
  /** The thread of a chat app it is the person's chat for; null for none. */
  thread: string | null;
}

/**
 * What its person's list keeps of a chat that its turn reads, handed over
 * with the question (workspace.ts): its title, which its first question
 * may name it from (`seedTitleOf`), and what "Make something" started it
 * to make, if anything.
 */
export interface TurnListed {
  title: string;
  make: KeptChatMake | null;
}

/**
 * A chat's turn while its object takes it: its ID (random, and only this
 * turn's, the request ID of its question), and what it gathers for its
 * asker as the chat keeps its messages. Only in memory: a turn pi goes on
 * with after the object restarted keeps its messages all the same.
 */
export interface LiveTurn {
  id: string;
  /** Whether it got under way: what its person's list shows running. */
  started: boolean;
  /**
   * Whether it got under way (`started`), told once: true as it goes to
   * pi, false when it was refused before. What a question queued into it
   * (`send`) waits for first.
   */
  underWay: PromiseWithResolvers<boolean>;
  /** Settles once the object holds the turn no more (`#endLive`). */
  ended: PromiseWithResolvers<void>;
}

/**
 * Where a chat's agent works, for its instruction files: never a person's
 * own file, nor an App's, where others read the answer (a chat others
 * share); in a chat of theirs, the App it is about (`about`, as its person
 * may build it now: subjects.ts `boundSubject`), from its first
 * question on, and their own file only in a turn whose answer reaches them
 * alone (`personal`, `answersAlone`): the one gate their own recall and
 * skills take too.
 */
const instructionContextOf = (
  shared: boolean,
  about: QuestionSubject | undefined,
  personal: boolean
): InstructionContext => {
  if (shared) {
    return { conversation: "channel" };
  }
  return about?.kind === "app"
    ? { conversation: "own", appId: about.id, personal }
    : { conversation: "own", personal };
};

/**
 * A question for a chat's agent, the model to answer it with, and how hard
 * that model thinks first (`ChatQuestion`).
 */
export const questionSchema = z.strictObject({
  text: z.string().trim().min(1).max(100_000),
  /** Of `text`, what its person typed, where they didn't type all of it (routines.ts): core's own word, never the page's. */
  typed: z.string().optional(),
  /** `<provider>/<model>`, one the deployment allows; none for its default (a chat app's). */
  model: z.string().min(1).optional(),
  effort: z.enum(modelEfforts).optional(),
  credential: z.enum(chatQuestionCredentials).optional(),
  /** The chat's files it carries (`attachFile`), each once. */
  files: z
    .array(z.uuid())
    .max(chatFilesPerQuestionMax)
    .refine((files) => new Set(files).size === files.length)
    .optional(),
  /**
   * What the person has open beside the chat as they ask
   * (`ChatQuestion.viewing`): found by name, for them, as its turn is set up
   * (harness.ts).
   */
  viewing: chatSubjectSchema.optional(),
  /** The page's (`ChatQuestion.timeZone`), as it says it: one core doesn't know holds up no question, only what goes by it (routine-proposals.ts `mayAtOnce`). */
  timeZone: z.string().max(64).optional(),
  /**
   * What the person picked with `/` or `@` in it, as core found each for them
   * (`ChatsApi.send`), by name: never the page's word for a name.
   */
  mentions: z
    .array(
      z.discriminatedUnion("kind", [
        z.strictObject({
          kind: z.enum(["app", "workflow"]),
          id: z.string().min(1),
          name: z.string().min(1),
        }),
        z.strictObject({
          kind: z.literal("agent"),
          face: z.string().optional(),
          id: z.string().min(1),
          name: z.string().min(1),
        }),
        z.strictObject({
          kind: z.literal("connector"),
          provider: z.string(),
          hasLogo: z.boolean(),
          id: z.string().min(1),
          name: z.string().min(1),
        }),
        z.strictObject({
          kind: z.literal("skill"),
          scope: z.enum(["grasp", "person", "company", "team"]),
          team: z.string().optional(),
          version: z.number().int().positive(),
          provider: z.string().optional(),
          id: z.string().min(1),
          name: z.string().min(1),
        }),
        z.strictObject({
          kind: z.literal("person"),
          id: z.string().min(1),
          name: z.string().min(1),
          role: roleSchema.optional(),
          teams: z.array(z.string()).optional(),
        }),
      ])
    )
    .max(chatMentionsMax)
    .optional(),
  /**
   * Build it, said to the chat's plan (by its call): what core made of it
   * (`ChatsApi.build`), never the page's word.
   */
  built: z
    .strictObject({
      plan: z.string(),
      app: z.strictObject({ id: z.string(), name: z.string() }).optional(),
      workflow: z.strictObject({ id: z.string(), name: z.string() }).optional(),
    })
    .optional(),
  /**
   * What the words of the chat that asks this one for a part of its work
   * rest on (ask-soul.ts): core's own word, never the page's.
   */
  rests: restsSchema.optional(),
  /** The run that took that over, as such a question is asked again (`ChatTranscript.lastQuestion`): core's own word too. */
  handed: z.string().optional(),
  /** The message it asks again, by its entry (`ChatTranscript.lastQuestion`): core's own word too. */
  again: z.int().positive().optional(),
});
export type Question = z.input<typeof questionSchema>;

/**
 * A question with what it says of its chat, which the chat's own object
 * takes before its turn (session.ts `send`): what the chat is about,
 * as core found the person may build it, or chat with it
 * (`ChatQuestion.about`), and whether it puts the chat in Plan mode
 * (`ChatQuestion.planMode`).
 */
export type AskedQuestion = Question & {
  about?: ChatAbout;
  planMode?: true;
};

/**
 * How a question sent while its chat's turn runs goes into that turn
 * (`ChatHarness.queueQuestion`): its own ID there, and the page's key for
 * it (`send`), which its entry keeps with it; and whether it puts the chat
 * in Plan mode (`ChatQuestion.planMode`), once pi has it.
 */
export interface QueuedAs {
  id: string;
  key: string | undefined;
  planMode?: true;
}

/**
 * The turn's question (`TurnRequest`): as asked, with the files it carries,
 * what the chat is about (`subject`), what it was started to make and has
 * yet to (`make`), whether it is asked in Plan mode (`plan`), and the page's
 * key for it (`key`), which its entry keeps with it.
 */
export const turnQuestion = (
  {
    text,
    typed,
    model,
    effort,
    mentions,
    built,
    handed,
    again,
  }: Omit<z.output<typeof questionSchema>, "rests"> & { model: string },
  files: { id: string; type: string }[],
  {
    subject,
    make,
    plan,
    key,
  }: {
    subject: QuestionSubject | undefined;
    make: KeptChatMake | null;
    plan: boolean;
    key: string | undefined;
  }
): TurnRequest["question"] => ({
  ...(key === undefined ? {} : { key }),
  text,
  ...(typed === undefined ? {} : { typed }),
  model,
  ...(effort === undefined ? {} : { effort }),
  files,
  ...(subject === undefined ? {} : { subject }),
  ...(mentions === undefined ? {} : { mentions }),
  ...(make === null ? {} : { make }),
  ...(built === undefined ? {} : { built }),
  ...(handed === undefined ? {} : { handed }),
  ...(again === undefined ? {} : { again }),
  ...(plan ? { plan: true as const } : {}),
});

/**
 * What a turn may change that is held to both `a` and `b`
 * (`AgentScope.targets`), each none for whatever its person may.
 */
export const bothTargets = (
  a: readonly ChatSubject[] | undefined,
  b: readonly ChatSubject[] | undefined
): readonly ChatSubject[] | undefined =>
  a === undefined || b === undefined
    ? (a ?? b)
    : a.filter((one) => b.some((other) => sameSubject(one, other)));

/** Whether the gateway stopped the turn, by a code of its own (`TurnStop`). */
const isGatewayStop = (stop: TurnStop): stop is ModelErrorCode =>
  modelErrors.codeOf({ code: stop }) !== undefined;

/** What a stopped turn ends with, as its person reads it. */
export const turnStopError = (stop: TurnStop): Error => {
  if (isGatewayStop(stop)) {
    return modelErrors.create(stop);
  }
  switch (stop) {
    case "history_revoked": {
      return agentErrors.create("agent.history_revoked");
    }
    case "history_unchecked": {
      return agentErrors.create("agent.history_unchecked");
    }
    case "unchecked": {
      return agentErrors.create("agent.turn_unchecked");
    }
    case "overdue": {
      return agentErrors.create("agent.turn_overdue");
    }
    case "spent": {
      return agentErrors.create("agent.turn_spent");
    }
    case "lost": {
      return agentErrors.create("agent.turn_lost");
    }
    case "held_unheard": {
      return agentErrors.create("agent.held_unheard");
    }
    case "person_inactive": {
      return permissionErrors.create("permission.person_inactive");
    }
    case "teammate_gone": {
      return teammateErrors.create("teammate.not_found");
    }
    case "teammate_paused": {
      return teammateErrors.create("teammate.paused");
    }
    case "unreadable": {
      return internalErrors.create("internal.unexpected");
    }
    default: {
      return internalErrors.create("internal.unexpected");
    }
  }
};

/** Logs `error`, an unplanned one that stopped a turn of chat `chatId`: the log line's request ID. */
const loggedFailure = (chatId: ChatId, error: unknown): string => {
  const requestId = crypto.randomUUID();
  log.error("agent.turn_failed", { requestId, chatId, ...errorFields(error) });
  return requestId;
};

/** An expected error, as a turn's stop is sent: its code and core's English. */
const stopOf = ({ code, message }: { code: string; message: string }) => ({
  code,
  message,
});

/**
 * Why a turn under way stopped short of an answer, as its person reads
 * it: an unplanned error is logged, and shown as one, with the log line's
 * request ID for them to quote; with `logged`, that line's, logged before.
 */
export const stopReason = (
  chatId: ChatId,
  error: unknown,
  logged?: string
): ChatStop =>
  isExpectedError(error)
    ? stopOf(error)
    : {
        ...stopOf(internalErrors.create("internal.unexpected")),
        details: { requestId: logged ?? loggedFailure(chatId, error) },
      };

/**
 * Why a turn under way stopped short, as its person reads it beside
 * Continue: a reason in words (it ran too long, it read something its
 * chat no longer may, its access couldn't be checked); none for an
 * unplanned failure, logged, where the page says the answer was cut off.
 */
export const turnStopReason = (
  chatId: ChatId,
  error: unknown
): ChatStop | null => {
  if (isExpectedError(error)) {
    return error.code === "internal.unexpected" ? null : stopOf(error);
  }
  loggedFailure(chatId, error);
  return null;
};

/**
 * The person a turn talks with, by their account's name, when it has one:
 * only where the answer reaches them alone (`personal`).
 */
const namedPerson = async (
  env: Env,
  personId: string,
  personal: boolean
): Promise<Pick<TurnContext, "person">> => {
  if (!personal) {
    return {};
  }
  const name = await accountNameOf(env.DB, personId);
  return name === undefined ? {} : { person: { name } };
};

/**
 * Whether a turn builds (`TurnContext.builds`): its person's own chat, with
 * a role that builds, and not one with a teammate, who answers and never
 * builds.
 */
const buildsIn = ({
  shared,
  teammate,
  role,
}: {
  shared: boolean;
  teammate: boolean;
  role: Role | undefined;
}): boolean => !shared && !teammate && role !== undefined && canBuild(role);

/**
 * Whether a turn of `chat` answers its person alone, so its recall may
 * hold what only they may read (their own store): only in a chat of theirs
 * that no thread others share is in. That is their own chat in Grasp, and
 * their direct message on a chat app (their one chat there, `thread`
 * null), which only a message the platform itself names one-to-one reaches
 * (`ChannelPlace` in channels/webhook-steps.ts): the person and the agent alone
 * (GRA-1821, decided 15 November 2026: the agent there behaves as in their
 * own chat in Grasp). The chat app keeps that answer too, where its admins
 * and compliance exports read it. A chat for a thread others share
 * (`thread`) is read by all of them, however few the platform says it
 * holds.
 */
export const answersAlone = ({ thread }: { thread: string | null }): boolean =>
  thread === null;

/** A turn's record as its object takes it (`LiveTurn`), not yet under way. */
export const liveTurnOf = (id: string): LiveTurn => ({
  id,
  started: false,
  underWay: Promise.withResolvers(),
  ended: Promise.withResolvers(),
});

/**
 * Refuses a turn, or a question in one, its person may no longer take: else
 * them as a member, read now
 * with their teams in one round trip, which its context reads once for
 * all of its setup (`turnContext`). A chat that holds all it may is its own
 * object's to refuse (chat/assistant/conversation.ts `requireRoom`). Read again
 * for each turn, never kept from one to the next; each of its requests asks
 * again (chat/assistant/conversation.ts `turnGuard`).
 */
export const memberTakingTurn = async (
  env: Env,
  personId: string
): Promise<Member> => {
  const member = await memberOf(env, personId);
  if (member === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  return member;
};

/**
 * The agent's scope in `chat`: where it is, for whom, and what the turn may
 * change (`may`, binding.ts): nothing in Plan mode (`plan`), else what
 * `targets` names, if given, and by an approved plan only as that allows;
 * and whether nobody is there as it runs (`unattended`).
 * Always the platform's assistant (`chatAgentId`), never one of the
 * company's agents.
 */
export const turnScopeOf = (
  chat: TurnChat,
  {
    plan,
    targets,
    approved,
    unattended = false,
  }: {
    plan: boolean;
    targets: readonly ChatSubject[] | undefined;
    approved: string | undefined;
    unattended?: boolean;
  }
): Omit<AgentScope, "runId"> => {
  const { personId, via, ref } = chat;
  // A turn whose answer reaches its person alone (`answersAlone`), in
  // Grasp or their direct message on a chat app: the only scope their
  // own skills steer (`AgentScope.ownChat`).
  const ownChat = answersAlone(chat);
  return {
    workspaceId: ref.workspaceId,
    agentId: chatAgentId,
    chatId: ref.chatId,
    personId,
    via,
    ...(ownChat ? { ownChat: true } : {}),
    ...(chat.thread === null ? {} : { shared: true }),
    // Plan mode: the turn only reads (`AgentScope.plan`).
    ...(plan ? { plan: true as const } : {}),
    ...(targets === undefined ? {} : { targets }),
    ...(approved === undefined ? {} : { approved }),
    ...(unattended ? { unattended: true as const } : {}),
  };
};

/**
 * The instruction files a turn reads, with those of the App its chat is
 * `about`. A Brain that can't give
 * them leaves the turn without them, as it does without skills
 * (`turnSkills`) and without the person's own file when their store
 * fails (brain/index.ts): missing guidance is no question of access. A
 * refusal (who it acts for, where) still refuses the turn. One that went
 * without them is recorded, as the skills' call records it.
 */
const turnInstructions = async (
  env: Env,
  about: QuestionSubject | undefined,
  scope: Parameters<typeof auditAgentCall>[1],
  authority: Authority,
  { shared, personal }: { shared: boolean; personal: boolean },
  member: Member
): Promise<Awaited<ReturnType<typeof instructionFilesFor>>> => {
  try {
    return await instructionFilesFor(
      env,
      authority,
      instructionContextOf(shared, about, personal),
      member
    );
  } catch (error) {
    if (permissionErrors.codeOf(error) !== undefined) {
      throw error;
    }
    log.warn("instructions.turn_unavailable", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
    await auditAgentCall(env, scope, {
      method: "brain.instructions",
      detail: { files: 0, turn: true, unavailable: true },
    });
    return [];
  }
};

/** Optional guidance, like the person's own instruction file. */
const turnProfile = async (
  env: Env,
  scope: Parameters<typeof auditAgentCall>[1],
  member: Member
): Promise<TurnContext["profile"]> => {
  let profile: Awaited<ReturnType<typeof profileAs>>;
  try {
    profile = await profileAs(env, scope.personId, member);
  } catch (error) {
    if (permissionErrors.codeOf(error) !== undefined) {
      throw error;
    }
    log.warn("chat.profile_unavailable", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
    await auditAgentCall(env, scope, {
      method: "brain.profile",
      detail: { memories: 0, unavailable: true },
    });
    return undefined;
  }
  if (profile.statements.length === 0) {
    return undefined;
  }
  await auditAgentCall(env, scope, {
    method: "brain.profile",
    detail: { memories: profile.statements.length },
  });
  return profile;
};

/** `mayAsk`: how many tools more the chat may ask its person for on it. */
const connectionLine = (
  {
    name,
    label,
    scope,
    host,
    status,
    readTools,
    changeTools,
  }: AgentListedConnection,
  mayAsk: number
): string => {
  const state = {
    ready: "ready",
    needs_reauth: "needs sign-in again",
    no_tools: "no callable tools",
    no_read_tools: "no readable tools",
    closed: "closed",
  };
  return `- ${quotedPromptText(label)}${host === undefined ? "" : ` (${host})`}: ${scope}, ${state[status]}, ${readTools} read, ${changeTools} change${mayAsk === 0 ? "" : `, ${mayAsk} more you may ask for`}, id ${name}`;
};

/** Share this bounded lookup with the skill list. A failed lookup grants
 * nothing and cannot be mistaken for an empty list. */
const turnConnections = async (env: Env, scope: Omit<AgentScope, "runId">) => {
  try {
    return await withinTime(
      async () => await reachableTools(env, scope, true),
      1500
    );
  } catch (error) {
    log.warn("chat.connections_unavailable", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return null;
  }
};

/** Bounds `<connected>` token cost when an organization has many connections. */
const connectedNoteMaxChars = 4000;

const boundedConnectionLines = (entries: readonly string[]): string[] => {
  if (entries.length === 0) {
    return ["No connections are open in this chat."];
  }
  const intro =
    "Current access in this chat. Call by id and never show an id to the person.";
  const lines = [intro];
  let used = intro.length;
  for (const [index, entry] of entries.entries()) {
    const remaining = entries.length - index;
    const more = `... and ${remaining} more (call connectionsList to see all).`;
    if (
      lines.length > 1 &&
      used + 1 + entry.length + (remaining > 1 ? 1 + more.length : 0) >
        connectedNoteMaxChars
    ) {
      lines.push(more);
      break;
    }
    lines.push(entry);
    used += 1 + entry.length;
  }
  return lines;
};

/**
 * What the turn has now besides the question: today's date, how far the
 * Brain reads, and its connections, but in a chat that reaches none (no
 * `lookup`), such as one that sets an agent up.
 */
const connectedNote = async (
  env: Env,
  lookup: ReturnType<typeof turnConnections>
): Promise<string> => {
  const [timeZone, found] = await Promise.all([companyDayZone(env.DB), lookup]);
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone }).format(
    new Date()
  );
  const lines =
    found === null
      ? [
          "The live connection list could not be read right now. Check connectionsList before drawing conclusions.",
        ]
      : boundedConnectionLines(
          found.listed
            .map((each) =>
              connectionLine(
                each,
                each.status === "needs_reauth"
                  ? 0
                  : found.tools.filter(
                      ({ ask, connection }) => ask && connection === each.name
                    ).length
              )
            )
            .toSorted()
        );
  return [
    `<connected today="${today}" tz=${quotedPromptText(timeZone)}>`,
    ...lines,
    "</connected>",
  ].join("\n");
};

/**
 * Only ask for Grasp's defaults here. A private override must neither
 * appear in the prompt nor reveal itself by removing a default. Selection
 * resolves overrides with the full reach and pins what it hands over.
 */
const turnSkills = async (
  env: Env,
  scope: Parameters<typeof auditAgentCall>[1],
  authority: Authority,
  shared: boolean,
  member: Member,
  held?: HeldNow
): Promise<TurnSkill[]> => {
  let skills: TurnSkill[] = [];
  let unavailable = false;
  try {
    const available = await skillsFor(
      env,
      authority,
      "grasp",
      held ?? heldIn(env, scope, skillsReachOf(scope, shared)),
      member
    );
    skills = available.filter(isTurnSkill);
  } catch (error) {
    unavailable = true;
    log.warn("skills.turn_unavailable", {
      errorName: error instanceof Error ? error.name : typeof error,
    });
  }
  await auditAgentCall(env, scope, {
    method: "brain.skills",
    detail: {
      skills: skills.length,
      turn: true,
      ...(unavailable ? { unavailable } : {}),
    },
  });
  return skills;
};

/**
 * What the model reads this turn besides the question: the instruction
 * files of where it works (skills/instruction-files.ts, read now, so an edit
 * counts from the next turn), the skills it may use, from the Brain,
 * and how to answer on the chat platform it came through, if any. Each
 * read on its own, so all at once; a refusal said in this order.
 */
export const turnContext = async (
  env: Env,
  chat: TurnChat,
  scope: Parameters<typeof auditAgentCall>[1],
  authority: Authority,
  {
    shared,
    personal,
    about,
    teammate,
  }: {
    shared: boolean;
    personal: boolean;
    /** What the chat is about, as its person may change it now. */
    about: QuestionSubject | undefined;
    /** Whether the chat is with a teammate, which `about` never says. */
    teammate: boolean;
  },
  /**
   * The chat's person as a member now (`memberTakingTurn`), read once for the
   * whole setup: what its instruction files and skills read them as.
   */
  member: Member
): Promise<TurnContext> => {
  const { via } = chat;
  const { role } = member;
  const lookup = personal && !shared ? turnConnections(env, scope) : undefined;
  const held =
    lookup === undefined
      ? undefined
      : async () => {
          const found = await lookup;
          return found === null ? heldNothing : heldBy(found);
        };
  const [instructions, profile, skills, channel, person, connected] =
    await allInOrder([
      turnInstructions(
        env,
        about,
        scope,
        authority,
        { shared, personal },
        member
      ),
      personal && !shared ? turnProfile(env, scope, member) : undefined,
      turnSkills(env, scope, authority, shared, member, held),
      // A chat that came through a chat platform: how to answer there.
      via === "web" ? undefined : channelText(),
      namedPerson(env, scope.personId, personal),
      lookup === undefined ? undefined : connectedNote(env, lookup),
    ]);
  // Only who builds is told how, reads Grasp's docs and gets the APIs
  // and tools to build with, in their own chat, in Grasp's app or their
  // direct message on a chat app: thousands of tokens in every request,
  // of no use to anyone else. Building, an App included, needs a role
  // that builds (apps/access.ts).
  const builds = buildsIn({ shared, teammate, role });
  const admin = !shared && isAdmin(role);
  return {
    ...person,
    ...(connected === undefined ? {} : { connected }),
    ...(profile === undefined ? {} : { profile }),
    instructions: instructions.map(({ file, text }) => ({ file, text })),
    skills,
    channel,
    builds,
    ...(teammate ? { teammate: true } : {}),
    ...(admin ? { admin: true } : {}),
  };
};

/**
 * The title a chat gets from its first `question`, on the key that pays
 * for its `turn` (titles.ts), with the seed it replaces
 * (`seedTitleOf`): what its person's list keeps only while the chat is
 * still called so (`Workspace.chatChanged`), so a rename or a plan's name
 * that came first stays. None when it gave none, or the seed again.
 */
export const proposedTitle = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  question: string,
  turn: AdmittedSession
): Promise<{ seed: string; title: string } | undefined> => {
  const seed = seedTitleOf(question);
  const title = await generatedTitle(env, scope, question, turn);
  return title === undefined || title === seed ? undefined : { seed, title };
};
