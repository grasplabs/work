import { appErrors } from "@grasp-os/shared/apps";
import { actorOf, createAuditEvent } from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { appIdSchema, identifierSchema } from "@grasp-os/shared/ids";
import {
  authoritySchema,
  permissionErrors,
} from "@grasp-os/shared/permissions";
import type { Authority } from "@grasp-os/shared/permissions";
import { requireAdmin, roleErrors, roleSchema } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { agentInstructionFile, changeableAgent } from "./agents.ts";
import { editableApp } from "./apps.ts";
import { keepEvent, uuidFromHash } from "./audit-outbox.ts";
import { memberOf } from "./auth/identity.ts";
import type { Member } from "./auth/identity.ts";
import {
  addInstructionFile,
  instructionFileOf,
  readInstructionFilesAs,
} from "./brain/index.ts";
import type { InstructionFile, InstructionFileVersion } from "./brain/index.ts";

// Instruction files (GRA-1771): what people write for every chat to start
// with, kept in the Brain (brain/index.ts). This file holds the two rules:
// which files a chat or run gets (`instructionFilesFor`), and who may
// write each (`saveInstructionFile`). Neither takes anyone on the
// caller's word: loading takes the agent's verified `Authority`, saving a
// signed-in person's `Identity`, and the role and membership behind both
// are read from core's records at each call.
//
// Which files, by where the agent works:
//
// - a chat of the person's own: the company's, the App's when the chat is
//   about an App they build now (chat-binding.ts; never several Apps', nor
//   a workflow's: none has a file), and, only in a turn whose answer reaches
//   them alone (`personal`), their own;
// - a shared channel: the company's, never a person's, which others there
//   would read through the agent;
// - an AI step of a workflow: none, so a run does the same whoever's
//   files changed.
//
// Never an agent's file (agents.ts): chats run as the platform's assistant,
// and the company's agents don't answer in them. Their files are written
// on the agents pages and kept, read by nothing until agents do.
//
// `personal` is the turn's one gate for a person's own content, as their
// own recall and their own skills take it (workspace.ts, `answersAlone`):
// their attended chat, in Grasp or their direct message on a chat app
// (GRA-1821). Not a turn nobody asked for there and then (a wake-up, an
// event), which what woke it steers.
//
// Shared files first, so the part many chats share comes first and stays
// the same.
//
// Who writes: a person their own file; an admin the company's; whoever
// may change an agent its agent's (`changeableAgent`: the company's own
// admins one of the company's, its owner a person's own); one of an
// App's builders its App's (as its code). Never code (an agent, App or workflow), whoever it
// acts for: a file an agent could write is an instruction a document it
// read could plant. The one exception is the chat a person starts from New
// agent, which writes the file of the one agent it makes for them and of
// no other (`saveAgentInstructions`, agent-setup.ts). No chat reads that
// file, and the one that writes it reaches no connection, App or workflow,
// so it reads no mail, file or page of anyone's accounts (`setupApis`,
// agent-apis.ts): only what the person says and attaches, and the Brain.

/**
 * Where an agent works in a chat, beyond who it is and whom it acts for
 * (its `Authority`): a chat others share, or one of the person's own, with
 * the App they work on and whether its answer reaches them alone
 * (`personal`). Both are vouched for by the chat's host, which knows
 * whether the chat is shared on its platform and who asked the turn
 * (workspace.ts); an `Authority` carries neither. The App is checked
 * here: its file is given only to one of its builders.
 */
const instructionContextSchema = z.discriminatedUnion("conversation", [
  z.strictObject({
    conversation: z.literal("own"),
    appId: appIdSchema.optional(),
    personal: z.boolean(),
  }),
  z.strictObject({ conversation: z.literal("channel") }),
]);

/** Where an agent works in a chat, beyond its `Authority`. */
export type InstructionContext = z.input<typeof instructionContextSchema>;

/** The member `userId`, from core's records: refused once they no longer are one. */
const memberNamed = async (env: Env, userId: string): Promise<Member> => {
  const member = await memberOf(env, userId);
  if (member === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  return member;
};

/**
 * Whether `member` may change the App `appId` now, as its builders change
 * it (`editableApp`, app-access.ts): their role in it, and, shared with
 * them, that they may read every source it holds; and that it isn't
 * archived. The App's file reaches a chat on the rule that lets it be
 * edited. Any other answer to that check is no; anything else still
 * fails the call.
 */
const buildsApp = async (
  env: Env,
  member: Member,
  appId: string
): Promise<boolean> => {
  try {
    await editableApp(env, member, appId);
    return true;
  } catch (error) {
    if (
      roleErrors.codeOf(error) === "role.forbidden" ||
      appErrors.codeOf(error) === "app.not_found" ||
      appErrors.codeOf(error) === "app.unreadable" ||
      appErrors.codeOf(error) === "app.archived"
    ) {
      return false;
    }
    throw error;
  }
};

/** The company's files, the same in every context that gets them. */
const companyFiles: InstructionFile[] = [
  { scope: "company", name: "instructions" },
  { scope: "company", name: "facts" },
];

/** The files `context` gets, read as `member`, in the order above. */
const filesOf = async (
  env: Env,
  member: Member,
  context: z.output<typeof instructionContextSchema>
): Promise<InstructionFileVersion[]> => {
  if (context.conversation === "channel") {
    return await readInstructionFilesAs(env, member.userId, companyFiles);
  }
  // Their own file only where the answer reaches them alone (above).
  const person: InstructionFile = { scope: "person", personId: member.userId };
  const own = context.personal ? [person] : [];
  const { appId } = context;
  // An App's file is for those who may change it, while it isn't
  // archived. A chat about an App they no longer build, or one put away,
  // goes on without it, as with an App that has none: refusing would end
  // the chat over a file, and tell them it exists.
  if (appId === undefined || !(await buildsApp(env, member, appId))) {
    return await readInstructionFilesAs(env, member.userId, [
      ...companyFiles,
      ...own,
    ]);
  }
  return await readInstructionFilesAs(
    env,
    member.userId,
    [...companyFiles, { scope: "app", appId }, ...own],
    appId
  );
};

/**
 * The instruction files the agent `authority` gets in `context`, as they
 * are now, whole, in the order above; a file never written is left out.
 * The person is the one it acts for, the agent its own subject. A
 * workflow's AI step (`mode` "workflow") gets none and needs no context.
 * Refused with `permission.context_invalid` for code that isn't an agent,
 * and for a chat without a context or with one that isn't one; with
 * `permission.person_inactive` once the person is no longer a member.
 * Working on an App they don't build, its file is left out; where the
 * answer doesn't reach them alone (`personal` false), the person's own.
 * `member`, the person as their turn's setup read them a moment ago
 * (chat-turn.ts `memberTakingTurn`), is taken in place of reading them again;
 * read now without it.
 */
export const instructionFilesFor = async (
  env: Env,
  by: Authority,
  input?: InstructionContext,
  member?: Member
): Promise<InstructionFileVersion[]> => {
  const authority = permissionErrors.parse(
    "permission.context_invalid",
    authoritySchema,
    by
  );
  if (authority.mode === "workflow") {
    return [];
  }
  if (authority.subject.type !== "agent") {
    // An App serves many people, and would carry one person's file to
    // the others.
    throw permissionErrors.create("permission.context_invalid");
  }
  const context = permissionErrors.parse(
    "permission.context_invalid",
    instructionContextSchema,
    input
  );
  const read = await filesOf(
    env,
    member?.userId === authority.onBehalfOf
      ? member
      : await memberNamed(env, authority.onBehalfOf),
    context
  );
  // An emptied file is a version of its own, which nothing loads.
  return read.filter(({ text }) => text.trim() !== "");
};

/**
 * A signed-in person's session, as the RPC layer builds an `Identity`:
 * checked whole, so nothing else passes for one. Their role and
 * membership are read from core's records, not from here.
 */
const identitySchema = z.strictObject({
  userId: identifierSchema,
  email: z.string(),
  name: z.string(),
  role: roleSchema,
  teams: z.array(z.strictObject({ id: z.string(), name: z.string() })),
  staff: z.boolean(),
  expiresAt: z.string(),
}) satisfies z.ZodType<Identity>;

/**
 * The signed-in person `by`, as a member now: refused with
 * `permission.denied` for any code's `Authority`, whoever it acts for, and
 * `permission.invalid` for anything that isn't a session's `Identity`.
 */
const signedInMember = async (
  env: Env,
  by: Identity | Authority,
  action: "read" | "write"
): Promise<Member> => {
  if (typeof by === "object" && by !== null && "subject" in by) {
    throw permissionErrors.create("permission.denied", { action });
  }
  const person = permissionErrors.parse(
    "permission.invalid",
    identitySchema,
    by
  );
  return await memberNamed(env, person.userId);
};

/**
 * `file`, placed, once `member` may write it by the rule above: refused
 * otherwise. An agent's is placed with its owner when it is a person's
 * own, so the Brain keeps it in their store.
 */
const writable = async (
  env: Env,
  member: Member,
  file: InstructionFile
): Promise<InstructionFile> => {
  switch (file.scope) {
    case "person": {
      if (file.personId !== member.userId) {
        throw roleErrors.create("role.forbidden");
      }
      return file;
    }
    case "company": {
      requireAdmin(member);
      return file;
    }
    case "agent": {
      // Only an agent someone may change has a file they may write: none
      // is kept under an ID nobody made or one deleted, and another
      // person's own agent answers an admin as such an ID does
      // (`agent.unknown`), so one who learnt its ID from the audit log
      // learns nothing more and tells it nothing.
      return agentInstructionFile(
        await changeableAgent(env, member, file.agentId)
      );
    }
    case "app": {
      await editableApp(env, member, file.appId);
      return file;
    }
    default: {
      throw roleErrors.create("role.forbidden");
    }
  }
};

/**
 * A save as a person's page sends it, checked whole before anything is
 * read: `after`, the version it was edited from (0 for a file never
 * written), named by every save, whatever the caller's types said. The
 * file is checked as `instructionFileOf` checks it; `change` and `text`
 * as the Brain checks them (`addInstructionFile`).
 */
const savedSchema = z.strictObject({
  file: z.unknown(),
  change: z.string(),
  text: z.string(),
  after: z.int().min(0),
});

/** The file's own ID in the audit log: its scope and whose it is. */
const instructionFileId = (file: InstructionFile): string => {
  switch (file.scope) {
    case "company": {
      return `company:${file.name}`;
    }
    case "person": {
      return `person:${file.personId}`;
    }
    case "app": {
      return `app:${file.appId}`;
    }
    case "agent": {
      return `agent:${file.agentId}`;
    }
    default: {
      throw new Error("Unknown instruction file");
    }
  }
};

/** Saves the next version of `file`, which `member` was found to may write, and records it. */
const keptVersion = async (
  env: Env,
  member: Member,
  file: InstructionFile,
  { change, text, after }: { change: string; text: string; after: number }
): Promise<{ file: InstructionFile; version: number }> => {
  const { addedAt, ...added } = await addInstructionFile(env, {
    file,
    change,
    text,
    after,
  });
  // Recorded once the version is there, so an entry never reads as a
  // save that wasn't made, in core's outbox (`keepEvent`), which the
  // clock's drain hands to the log and tries again until the log has it:
  // a log out of reach neither fails the save, which is done, nor leaves
  // it unrecorded, and nobody has to save again for it. Every try makes
  // the same event: its ID from who saved which file under which change,
  // its time the version's own (which the Brain answers a repeat of the
  // change with too), and the rest fixed by those, so the outbox and the
  // log keep it once, a retry the log already has a duplicate, never a
  // conflict: one event per save. Which file and version, never its text.
  const id = instructionFileId(file);
  const event = createAuditEvent(
    {
      actor: actorOf(member),
      action: "instructions.saved",
      target: { type: "instructions", id },
      detail: { scope: file.scope, version: added.version },
    },
    "core"
  );
  await keepEvent(env, drizzle(env.DB), {
    ...event,
    at: addedAt.toISOString(),
    id: uuidFromHash(
      await sha256Hex(
        JSON.stringify(["instructions.saved", member.userId, id, change])
      )
    ),
  });
  return added;
};

/**
 * Saves `text` as the next version of the instruction file `file`, by the
 * signed-in person `by`, once the rule above lets them, with their role
 * read from core's records now. Refused with `permission.denied` for any
 * code's `Authority` (an agent's, an App's, a workflow's), whoever it
 * acts for; `permission.person_inactive` for someone no longer a member;
 * `role.forbidden` (or the App's own refusals) for a file not theirs to
 * write; `agent.unknown` for an agent the company doesn't have;
 * `instructions.too_large` over `instructionsMaxLength` UTF-16 units;
 * `instructions.changed` once `after`, the version it was edited from
 * (0 for none), is no longer the current one; `permission.invalid` for an
 * `Identity` or file that isn't one, or a save that isn't one (one that
 * names no `after` among them); `brain.restoring` while the Brain restores
 * an export, to be saved again later. Empty text empties the file, which
 * then loads nowhere. `change` names this save, minted before its first
 * try, so a retry saves it once.
 *
 * A person's route passes the session's `Identity` as the RPC layer built
 * it, never one assembled by code acting for someone: code passes its own
 * `Authority`, and is refused.
 */
export const saveInstructionFile = async (
  env: Env,
  by: Identity | Authority,
  saved: { file: InstructionFile; change: string; text: string; after: number }
): Promise<{ file: InstructionFile; version: number }> => {
  // A save without `after` would overwrite whatever is current.
  const { change, text, after, ...named } = permissionErrors.parse(
    "permission.invalid",
    savedSchema,
    saved
  );
  const asked = instructionFileOf(named.file);
  const member = await signedInMember(env, by, "write");
  const file = await writable(env, member, asked);
  return await keptVersion(env, member, file, { change, text, after });
};

/**
 * The instruction file `file` as it is now, for the signed-in person `by`
 * to edit: only one they may write (the rule above), so this reads no
 * file its saving wouldn't let them change. `null` while it was never
 * written. Refused as `saveInstructionFile` refuses.
 */
export const instructionFileToEdit = async (
  env: Env,
  by: Identity | Authority,
  input: unknown
): Promise<{ version: number; text: string } | null> => {
  const named = instructionFileOf(input);
  const member = await signedInMember(env, by, "read");
  const file = await writable(env, member, named);
  // An App's file is read as one of its builders, which `writable` has
  // just checked.
  const [found] = await readInstructionFilesAs(
    env,
    member.userId,
    [file],
    file.scope === "app" ? file.appId : undefined
  );
  return found === undefined
    ? null
    : { version: found.version, text: found.text };
};

/**
 * What the agent `agentId` is told, for the chat that makes it
 * (agent-setup.ts), acting for `member`: as `instructionFileToEdit` reads
 * it for them.
 */
export const readAgentInstructions = async (
  env: Env,
  member: Member,
  agentId: string
): Promise<{ version: number; text: string } | null> => {
  const file = await writable(env, member, { scope: "agent", agentId });
  const [found] = await readInstructionFilesAs(env, member.userId, [file]);
  return found === undefined
    ? null
    : { version: found.version, text: found.text };
};

/**
 * Saves what the agent `agentId` is told, for the chat that makes it
 * (agent-setup.ts), acting for `member`, as `saveInstructionFile` saves
 * and records it for them. An agent's file alone, and only of an agent
 * they may change: no chat starts with one, and a person's, the company's
 * and an App's, which chats do, are never written here.
 */
export const saveAgentInstructions = async (
  env: Env,
  member: Member,
  agentId: string,
  saved: { change: string; text: string; after: number }
): Promise<void> => {
  const file = await writable(env, member, { scope: "agent", agentId });
  await keptVersion(env, member, file, saved);
};
