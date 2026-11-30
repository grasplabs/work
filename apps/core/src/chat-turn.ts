import { agentErrors } from "@grasp-os/shared/agent";
import {
  chatFilesPerQuestionMax,
  chatMentionsMax,
  seedTitleOf,
} from "@grasp-os/shared/chat";
import type { ChatChannel, ChatMake } from "@grasp-os/shared/chat";
import {
  internalErrors,
  isExpectedError,
  withReference,
} from "@grasp-os/shared/errors";
import type { ChatId, ChatRef } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { modelEfforts } from "@grasp-os/shared/models";
import { permissionErrors } from "@grasp-os/shared/permissions";
import type { Authority } from "@grasp-os/shared/permissions";
import type { Role } from "@grasp-os/shared/roles";
import { canBuild, roleSchema } from "@grasp-os/shared/roles";
import { subjectSchema } from "@grasp-os/shared/subject";
import { z } from "zod";

import { documentsOf } from "./agent-documents.ts";
import { auditAgentCall } from "./agent-scope.ts";
import type { AgentScope } from "./agent-scope.ts";
import { heldIn } from "./agent-skills.ts";
import type { TurnContext, TurnResult } from "./agent.ts";
import type { turnAgent } from "./agents.ts";
import { accountNameOf, memberRole } from "./auth/identity.ts";
import { skillsFor, skillsReachOf } from "./brain-skills.ts";
import { channelText, turnCheckOf } from "./channels/stephen-rules.ts";
import type { TurnCheck } from "./channels/stephen-rules.ts";
import type { TurnEnd, TurnRequest, TurnStop } from "./chat-harness.ts";
import { generatedTitle } from "./chat-titles.ts";
import { chatSession } from "./durable-objects.ts";
import { allInOrder } from "./in-order.ts";
import { instructionFilesFor } from "./instruction-files.ts";
import type { InstructionContext } from "./instruction-files.ts";
import { modelSettings } from "./models.ts";

// A chat's turn as its own object takes it (chat-session.ts): the question
// checked, what the model reads besides it, and the record of the turn
// while its asker waits on it. Moved here from the person's object
// (workspace.ts), which keeps the person's list and hands the turn over.

/** A chat as a turn of it reads it: what its own object holds of it. */
export interface TurnChat {
  ref: ChatRef;
  personId: string;
  /** The agent the turn runs as: the chat's, or the one its question addressed. */
  agentId: string;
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
  make: ChatMake | null;
}

/**
 * A chat's turn while its object takes it: its ID (random, and only this
 * turn's, the request ID of its question), and what it gathers for its
 * asker as the chat keeps its messages. Only in memory: a turn pi goes on
 * with after the object restarted keeps its messages all the same.
 */
export interface LiveTurn {
  id: string;
  /** The agent it runs as: the one its answers are kept under. */
  agentId: string;
  /** Whether nobody asked for it there and then (`askUnattended`): it only reads. */
  unattended: boolean;
  /**
   * Gives the chat back the agent it had before this turn: set while the
   * turn may still be refused before it starts, and run as it ends then.
   */
  unstarted?: () => void;
  /**
   * Whether its asker takes each memory its agent saved for the person
   * (agent-remember.ts), as their notices show them: a chat app's asker,
   * who posts each with its Undo (channels/remembered.ts), through its
   * person's object (`Workspace.memorySaved`).
   */
  remembers?: true;
  /** Each memory handed to the asker, settled once its asker has it or it was retired. */
  saving: Promise<unknown>[];
  /** Tells a chat platform's asker the answer's text so far. */
  onText?: (text: string) => unknown;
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
 * How often a chat platform is told an answer's text so far: Teams shows
 * an update about once a second, and each is a call back to the door.
 */
const textEveryMs = 300;

/**
 * `tell`, called with the latest text at most every {@link textEveryMs},
 * and once more at the end of a window that held more: text in between is
 * dropped, as the next call carries all of it.
 */
export const throttled = (tell: (text: string) => unknown) => {
  let last = Number.NEGATIVE_INFINITY;
  let gone = false;
  let pending: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // A caller that went away stops being told; the turn goes on.
  const send = async (text: string): Promise<void> => {
    last = Date.now();
    try {
      await tell(text);
    } catch {
      gone = true;
    }
  };
  return (text: string): void => {
    if (gone) {
      return;
    }
    const wait = last + textEveryMs - Date.now();
    if (wait <= 0) {
      void send(text);
      return;
    }
    pending = text;
    timer ??= setTimeout(() => {
      timer = undefined;
      if (pending !== undefined && !gone) {
        void send(pending);
        pending = undefined;
      }
    }, wait);
  };
};

/**
 * The App chat `chat` worked on last, as its work in its own object names
 * it (chat-work.ts: the latest of the subjects its agent wrote or its
 * Build it made), for its instruction file; null when that is a
 * workflow, or it worked on nothing. Only in a chat of the person's own,
 * in Grasp or their direct message on a chat app: a shared thread is read
 * by all in it. Only its App's builders get its file, checked at each turn
 * (instruction-files.ts).
 */
const lastAppOf = async (
  env: Env,
  { ref, personId, thread }: TurnChat
): Promise<string | null> => {
  if (thread !== null) {
    return null;
  }
  const [last] = await chatSession(env, ref).worked(personId);
  return last?.kind === "app" ? last.id : null;
};

/**
 * Where a chat's agent works, for its instruction files: never a person's
 * own file, nor an App's, where others read the answer (a chat others
 * share); in a chat of theirs, the App it worked on last (`lastAppOf`),
 * and their own file only in a turn
 * whose answer reaches them alone (`personal`, `answersAlone`): the one
 * gate their own recall and skills take too.
 */
const instructionContextOf = (
  shared: boolean,
  appId: string | null,
  personal: boolean
): InstructionContext => {
  if (shared) {
    return { conversation: "channel" };
  }
  return appId === null
    ? { conversation: "own", personal }
    : { conversation: "own", appId, personal };
};

/**
 * A question for a chat's agent, the model to answer it with, and how hard
 * that model thinks first (`ChatQuestion`).
 */
export const questionSchema = z.strictObject({
  text: z.string().trim().min(1).max(100_000),
  /** `<provider>/<model>`, one the deployment allows. */
  model: z.string().min(1),
  effort: z.enum(modelEfforts).optional(),
  /** The chat's files it carries (`attachFile`), each once. */
  files: z
    .array(z.uuid())
    .max(chatFilesPerQuestionMax)
    .refine((files) => new Set(files).size === files.length)
    .optional(),
  /** What it is about, as core found it (`ChatsApi.send`): never the page's word alone. */
  subject: subjectSchema.extend({ name: z.string().min(1) }).optional(),
  /**
   * What the person picked with `@` in it, as core found each for them
   * (`ChatsApi.send`), by name: never the page's word for a name.
   */
  mentions: z
    .array(
      z.discriminatedUnion("kind", [
        z.strictObject({
          kind: z.enum(["app", "workflow", "agent"]),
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
   * The person's question again, for the next agent they addressed in it:
   * kept for the model, never shown as a question of its own (`send`).
   */
  followUp: z.literal(true).optional(),
  /**
   * Build it, said to the chat's plan (by its call): what core made of it
   * (`ChatsApi.build`), never the page's word.
   */
  built: z
    .strictObject({
      plan: z.string(),
      app: z.strictObject({ id: z.string(), name: z.string() }).optional(),
      workflow: z.strictObject({ id: z.string(), name: z.string() }).optional(),
      project: z.string().optional(),
      agent: z.strictObject({ id: z.string(), name: z.string() }).optional(),
      agentAction: z.enum(["made", "changed"]).optional(),
      unfinished: z.literal(true).optional(),
    })
    .optional(),
});
export type Question = z.input<typeof questionSchema>;

/**
 * What the next agent the person addressed in a question reads, after the
 * answers before it: core's words, with its name as the chat lists it.
 */
export const followUpText = (name: string): string =>
  `The person addressed you too, ${JSON.stringify(name)}, in their question above. Answer it now as yourself, from what you know and may do. Don't repeat what another agent already said: add to it, or say where you differ.`;

/**
 * How a question sent while its chat's turn runs goes into that turn
 * (`ChatHarness.queueQuestion`): its own ID there, and the page's key for
 * it (`send`), which its entry keeps with it.
 */
export interface QueuedAs {
  id: string;
  key: string | undefined;
}

/**
 * The turn's question (`TurnRequest`): as asked, with the files it carries,
 * what the chat was started to make (`make`), if anything, and the page's
 * key for it (`key`), which its entry keeps with it.
 */
export const turnQuestion = (
  {
    text,
    model,
    effort,
    subject,
    mentions,
    built,
    followUp,
  }: z.output<typeof questionSchema>,
  files: { id: string; type: string }[],
  make: ChatMake | null,
  key: string | undefined
): TurnRequest["question"] => ({
  ...(followUp === undefined ? {} : { followUp }),
  ...(key === undefined ? {} : { key }),
  text,
  model,
  ...(effort === undefined ? {} : { effort }),
  files,
  ...(subject === undefined ? {} : { subject }),
  ...(mentions === undefined ? {} : { mentions }),
  ...(make === null ? {} : { make }),
  ...(built === undefined ? {} : { built }),
});

/**
 * What an answer may hold, as the person sees it labelled: everything the
 * chat has read from.
 */
export interface AnswerProvenance {
  sources: string[];
}

/** A turn's result, labelled with what it may hold. */
export type Answer = TurnResult & {
  provenance: AnswerProvenance;
  /**
   * In a chat that came through a chat platform: what the turn read, as a
   * held write's card says it on its check line (`turnCheckOf`), and the
   * mark of the text that told the model how to answer there
   * (`channelText`). Both `null` in Grasp's own app.
   */
  check: TurnCheck | null;
  channelText: string | null;
};

/** What a turn its guard stopped ends with, as its person reads it. */
export const turnStopError = (stop: TurnStop): Error => {
  switch (stop) {
    case "history_revoked": {
      return agentErrors.create("agent.history_revoked");
    }
    case "history_unchecked": {
      return agentErrors.create("agent.history_unchecked");
    }
    case "overdue": {
      return agentErrors.create("agent.turn_overdue");
    }
    case "lost": {
      return agentErrors.create("agent.turn_lost");
    }
    case "person_inactive": {
      return permissionErrors.create("permission.person_inactive");
    }
    case "unreadable": {
      return internalErrors.create("internal.unexpected");
    }
    default: {
      return internalErrors.create("internal.unexpected");
    }
  }
};

/**
 * Why a turn under way stopped short of an answer, as its person reads
 * it: an unplanned error is logged, and shown as one, with the log line's
 * request ID for them to quote.
 */
export const stopReason = (chatId: ChatId, error: unknown): string => {
  if (isExpectedError(error)) {
    return error.message;
  }
  const requestId = crypto.randomUUID();
  log.error("agent.turn_failed", { requestId, chatId, ...errorFields(error) });
  return withReference(
    internalErrors.create("internal.unexpected").message,
    requestId
  );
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

/** Whether a turn builds (`TurnContext.builds`): its person's own chat, with a role that builds. */
const buildsIn = ({
  shared,
  role,
}: {
  shared: boolean;
  role: Role | undefined;
}): boolean => !shared && role !== undefined && canBuild(role);

/**
 * Which agents a turn may draft for its person (`TurnContext.drafts`):
 * only one they asked for, in their own chat in Grasp; one of the
 * company's for its admins, else one of their own.
 */
const draftsOf = ({
  shared,
  unattended,
  via,
  role,
}: {
  shared: boolean;
  unattended: boolean;
  via: ChatChannel;
  role: Role | undefined;
}): TurnContext["drafts"] => {
  if (shared || unattended || via !== "web" || role === undefined) {
    return undefined;
  }
  return role === "admin" ? "company" : "own";
};

/**
 * Whether a turn of `chat` answers its person alone, so its recall may
 * hold what only they may read (their own store): only in a chat of
 * theirs that no thread others share is in, in a turn they started.
 * Their own chat in Grasp, and their direct message on a chat app (their
 * one chat there, `thread` null), which only a message the platform
 * itself names one-to-one reaches (`askThrough`, place `direct`): the
 * person and the agent alone (GRA-1821, decided 15 November 2026: the
 * agent there behaves as in their own chat in Grasp). The chat
 * app keeps that answer too, where its admins and compliance exports
 * read it. A chat for a thread others share (`thread`) is read by all of
 * them, however few the platform says it holds.
 *
 * A turn a schedule or an event woke (`unattended`) wasn't theirs to
 * start, and acts on what woke it: an event's words, from anyone, steer
 * it, and what it hands on goes where they lead, held changes included.
 * So it recalls nothing of their own store, though its chat may already
 * hold their own text an earlier turn of theirs recalled: that text is
 * there because they asked for it; a woken turn adds none they didn't.
 */
export const answersAlone = (
  { thread }: { thread: string | null },
  unattended: boolean
): boolean => thread === null && !unattended;

/**
 * A turn's record as its object takes it (`LiveTurn`), not yet under way,
 * gathering for its asker what `gathered` asks for.
 */
export const liveTurnOf = (
  id: string,
  agentId: string,
  unattended: boolean,
  asker: Pick<LiveTurn, "onText" | "remembers">
): LiveTurn => ({
  id,
  agentId,
  unattended,
  started: false,
  ...asker,
  saving: [],
  underWay: Promise.withResolvers(),
  ended: Promise.withResolvers(),
});

/**
 * `asker` for a turn's record: the answer's text told at most every
 * {@link textEveryMs} (`throttled`).
 */
export const askerOf = ({
  onText,
  remembers,
}: TurnAsker): Pick<LiveTurn, "onText" | "remembers"> => ({
  ...(onText === undefined ? {} : { onText: throttled(onText) }),
  ...(remembers === undefined ? {} : { remembers }),
});

/**
 * What an asker of a turn (`ChatSession.ask`) hears as it goes: the
 * answer's text so far, and each memory saved for the person.
 */
export interface TurnAsker {
  onText?: (text: string) => unknown;
  remembers?: true;
}

/**
 * How a turn's asker hears its end, or that its code step waits on its
 * person: labelled with what it may hold, and, in a chat that came
 * through a chat platform, what it read, as a held write's card says it
 * on its check line, and the mark of the text that told the model how to
 * answer there (`channel`).
 */
export const answerOf = (
  end: Pick<TurnEnd, "error"> & {
    answer: string;
    outcome: Answer["outcome"];
    reads: TurnCheck[];
    provenance: AnswerProvenance;
  },
  via: ChatChannel,
  channel: TurnContext["channel"]
): Answer => ({
  outcome: end.outcome,
  answer: end.answer,
  ...(end.error === undefined ? {} : { error: end.error }),
  provenance: end.provenance,
  check: via === "web" ? null : turnCheckOf(end.reads),
  channelText: channel?.mark ?? null,
});

/**
 * Refuses a turn its person may no longer take; else their role, which
 * the turn's context reads. A chat that holds all it may is its own
 * object's to refuse (chat-session.ts `#admitQuestion`).
 */
export const mayTakeTurn = async (
  env: Env,
  personId: string
): Promise<Role> => {
  const role = await memberRole(env.DB, personId);
  if (role === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  return role;
};

/** The agent's scope in `chat`: where it is, whose agent, for whom. */
export const turnScopeOf = (
  chat: TurnChat,
  unattended: boolean
): Omit<AgentScope, "runId"> => {
  const { personId, agentId, via, ref } = chat;
  // A turn whose answer reaches its person alone (`answersAlone`), in
  // Grasp or their direct message on a chat app: the only scope their
  // own skills steer (`AgentScope.ownChat`).
  const ownChat = answersAlone(chat, unattended);
  return {
    workspaceId: ref.workspaceId,
    agentId,
    chatId: ref.chatId,
    personId,
    via,
    ...(unattended ? { unattended: true } : {}),
    ...(ownChat ? { ownChat: true } : {}),
    ...(chat.thread === null ? {} : { shared: true }),
  };
};

/**
 * The model a turn asks: its agent's own (`agentModel`) while the
 * organization still has it among the models it chose, else the one the
 * question names. An agent whose model was taken away keeps answering.
 */
export const turnModel = async (
  env: Env,
  agentModel: string | undefined,
  named: string
): Promise<string> => {
  if (agentModel === undefined || agentModel === named) {
    return named;
  }
  const { models: chosen } = await modelSettings(env);
  return chosen.includes(agentModel) ? agentModel : named;
};

/**
 * The instruction files a turn of `chat` reads. A Brain that can't give
 * them leaves the turn without them, as it does without skills
 * (`turnSkills`) and without the person's own file when their store
 * fails (brain-next.ts): missing guidance is no question of access. A
 * refusal (who it acts for, where) still refuses the turn. One that went
 * without them is recorded, as the skills' call records it.
 */
const turnInstructions = async (
  env: Env,
  chat: TurnChat,
  scope: Parameters<typeof auditAgentCall>[1],
  authority: Authority,
  shared: boolean,
  personal: boolean
): Promise<Awaited<ReturnType<typeof instructionFilesFor>>> => {
  try {
    const appId = await lastAppOf(env, chat);
    return await instructionFilesFor(
      env,
      authority,
      instructionContextOf(shared, appId, personal)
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

/**
 * The skills a turn may use, from the Brain: guidance, never a grant
 * (brain-skills.ts). Their own skills only where the scope says so, a
 * turn they asked for in their own chat, and their teams' only where
 * nobody else reads the answer (`skillsReachOf`); only those whose needs
 * the chat's agent meets now (`heldIn`). Recorded as the code's calls
 * are, by count. A Brain that can't answer leaves the turn without
 * them, not without an answer: missing guidance is no question of access.
 */
const turnSkills = async (
  env: Env,
  scope: Parameters<typeof auditAgentCall>[1],
  authority: Authority,
  shared: boolean
): Promise<Awaited<ReturnType<typeof skillsFor>>> => {
  let skills: Awaited<ReturnType<typeof skillsFor>> = [];
  let unavailable = false;
  try {
    const reach = skillsReachOf(scope, shared);
    skills = await skillsFor(env, authority, reach, heldIn(env, scope, reach));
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
 * files of where it works (instruction-files.ts, read now, so an edit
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
    unattended,
  }: { shared: boolean; personal: boolean; unattended: boolean },
  agent: Awaited<ReturnType<typeof turnAgent>>,
  /** The chat's person's role now (`mayTakeTurn`). */
  role: Role
): Promise<TurnContext> => {
  const { via } = chat;
  const [instructions, skills, channel, kept, person] = await allInOrder([
    turnInstructions(env, chat, scope, authority, shared, personal),
    turnSkills(env, scope, authority, shared),
    // A chat that came through a chat platform: how to answer there.
    via === "web" ? undefined : channelText(),
    // The documents an admin gave the chat's agent, by name.
    agent === undefined ? [] : documentsOf(env, agent.id),
    namedPerson(env, scope.personId, personal),
  ]);
  // Only who builds is told how, reads Grasp's docs and gets the APIs
  // and tools to build with, in their own chat, in Grasp's app or their
  // direct message on a chat app: thousands of tokens in every request,
  // of no use to anyone else. Building, an App included, needs a role
  // that builds (app-access.ts).
  const builds = buildsIn({ shared, role });
  // Who drafts an agent for its person to make (`draftAgent`).
  const drafts = draftsOf({ shared, unattended, via, role });
  const documents = kept.map(({ id, name, type }) => ({ id, name, type }));
  return {
    ...person,
    instructions: instructions.map(({ file, text }) => ({ file, text })),
    skills,
    channel,
    builds,
    ...(drafts === undefined ? {} : { drafts }),
    // The first agent as Grasp ships it, with no document, is told
    // nothing more.
    ...(agent === undefined ||
    (agent.changedAt === null && documents.length === 0)
      ? {}
      : {
          agent: {
            name: agent.name,
            ...(documents.length === 0 ? {} : { documents }),
          },
        }),
  };
};

/**
 * The title the small model gives a chat from its first `question`
 * (chat-titles.ts), with the seed it replaces (`seedTitleOf`): what its
 * person's list keeps only while the chat is still called so
 * (`Workspace.chatChanged`), so a rename or a plan's name that came first
 * stays. None when it gave none, or the seed again.
 */
export const proposedTitle = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  question: string
): Promise<{ seed: string; title: string } | undefined> => {
  const seed = seedTitleOf(question);
  const title = await generatedTitle(env, scope, question);
  return title === undefined || title === seed ? undefined : { seed, title };
};
