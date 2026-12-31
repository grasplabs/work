import { agentErrors } from "@grasp-os/shared/agent";
import type { HeldAppCall } from "@grasp-os/shared/chat-held";
import type { ChatChannel } from "@grasp-os/shared/chat-platforms";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { waitedCallWallMs } from "@grasp-os/shared/function-limits";
import { appIdSchema, chatIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";
import type { Permission } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import { z } from "zod";

import { appFor, findApp } from "../../apps/apps.ts";
import { callAppFunction } from "../../apps/functions/functions.ts";
import type { FunctionAnswer } from "../../apps/functions/functions.ts";
import { memberOf } from "../../auth/identity.ts";
import type { Member } from "../../auth/identity.ts";
import { requireActs } from "../../channels/stephen-reach.ts";
import { grantedPermissions } from "../../permissions/permissions.ts";
import { conversation } from "../../platform/durable-objects.ts";
import {
  channelWorkspaceId,
  personalWorkspaceId,
} from "../../platform/personal-workspace.ts";
import type { AgentConversation } from "../assistant/conversation.ts";
import { readDenied } from "../assistant/person.ts";
import { chatAuthority, chatContext } from "../assistant/scope.ts";
import type { AgentScope } from "../assistant/scope.ts";
import { requireWorkContext } from "../assistant/work-contexts.ts";
import { heldAppCallsPage } from "./calls.ts";
import type { HeldAppCallRow } from "./calls.ts";

// Writes to an App that a chat's agent asked for after its chat used
// something only its person may read, or what someone else may have written
// (chat/private-reads.ts, `mustConfirmForOthers`), held for that person
// (GRA-1843; the threat model is on the issue): an App's data is read by
// its members, so what the chat read could reach them, and what others
// wrote could steer the write. The agent's call only holds; the write
// runs when its person confirms it in Grasp, through their own session.
// How each way it can fail is closed:
//
// - A write without its person: nothing runs until the person confirms
//   it. Nobody else finds it: a hold of another's chat, or another
//   person's, answers exactly as one that doesn't exist
//   (`agent.held_call_not_found`).
// - A confirmation of something other than what was shown: the hold
//   keeps the request exactly as the agent's code sent it, which the
//   card shows whole, and the person confirms its SHA-256; another
//   request is another hold.
// - Confirmed twice, or replayed: it is decided once, in the write that
//   takes it from waiting (the chat's own object's), which empties its
//   request, so it runs at most once.
// - Authority lost between asking and confirming: holding checks the
//   agent's grant and the person's role in the App as the call would, so a
//   write that couldn't run is refused at once; confirming checks both
//   again before the call, and the grant again before every protected
//   step of it (`stillAllowed`). So is, on a chat app's card, whether
//   Stephen does things there (channels/stephen-reach.ts `requireActs`): before
//   the hold is taken, refused with it still waiting, and before every
//   protected step.
// - A hold waiting for ever, or keeping what it would send: it lapses
//   after a day (`heldStartMs`, as a held start does), and whenever the
//   chat's holds are next read its request is emptied, its end recorded
//   (`chat.app_call.lapsed`) and its agent told; it is neither listed nor
//   confirmable after.
// - A hold carrying what was erased since its chat read it: once anything
//   the chat read is found erased, every hold still waiting there is
//   withdrawn the same way, its function's name emptied too
//   (`chat.app_call.withdrawn`), as no rule finds what of a request quotes
//   it. Listing and confirming check first, and
//   are refused while that can't be asked (chat/assistant/conversation.ts
//   `#dropErasedCopies`).
// - What the App answers never reaches the model: the agent is told
//   how it ended alone (`heldAppCallDecided`), and reads the App again
//   if it needs to, under the checks every read has.
// Holding is audited as the agent's call that holds it (`agent.call`,
// naming the hold); confirming and declining each in the write that makes
// them (`chat.app_call.confirmed`, `.declined`), and how a confirmed one
// ended once it did (`.ended`, its outcome alone, taken from the App's
// answer before anything after the call can fail).

/** Whether `permissions` hold `action` on App `app` (an `app` permission). */
export const grantsAppAction =
  (app: string, action: "read" | "write") =>
  (permissions: Permission[]): boolean =>
    permissions.some(
      ({ object, actions }) =>
        object.type === "app" &&
        object.appId === app &&
        actions.includes(action)
    );

/** The function a request names, read only to show it. */
const referenceSchema = z.looseObject({
  reference: z.looseObject({ name: z.string().min(1).max(256) }),
});

/** What the agent's code is answered for a write held for its person. */
export interface HeldAppCallAnswer {
  held: { id: string; expiresAt: string };
}

/**
 * Holds the write `request` (the call's JSON text, of `kind`) to App
 * `app`, which the agent of `scope` may make and its person may reach, for
 * that person to confirm in the chat.
 */
export const holdAppCall = async (
  env: Env,
  scope: AgentScope,
  app: AppId,
  request: string,
  kind: string
): Promise<HeldAppCallAnswer> => {
  const { reference } = referenceSchema.parse(JSON.parse(request));
  const held = await conversation(env, scope).holdAppCall(
    scope.personId,
    {
      agentId: scope.agentId,
      appId: app,
      function: reference.name,
      kind,
      request,
      requestHash: await sha256Hex(request),
    },
    Date.now(),
    {
      runId: scope.runId,
      ...(scope.approved === undefined ? {} : { approved: scope.approved }),
    }
  );
  return {
    held: { id: held.id, expiresAt: new Date(held.expiresAt).toISOString() },
  };
};

/**
 * Where `userId`'s conversations that came through `via` are: their chats
 * in Grasp, or their chat app conversations (channels/conversation.ts).
 */
const workspaceOf = (userId: string, via: ChatChannel) =>
  via === "web" ? personalWorkspaceId(userId) : channelWorkspaceId(userId);

/**
 * The object of `userId`'s own conversation `chatId` that came through
 * `via`, as their page or card names it: refused as no such chat for
 * anything that isn't a chat's ID.
 */
export const ownChat = (
  env: Env,
  userId: string,
  chatId: unknown,
  via: ChatChannel
) => {
  const id = chatIdSchema.safeParse(chatId);
  if (!id.success) {
    throw agentErrors.create("agent.chat_not_found");
  }
  return conversation(env, {
    workspaceId: workspaceOf(userId, via),
    chatId: id.data,
  });
};

/** `row` as the person's page reads it, with the App's name now. */
const shownAppCall = async (
  env: Env,
  row: HeldAppCallRow
): Promise<HeldAppCall> => {
  let appName: string | null = null;
  try {
    ({ name: appName } = await findApp(env, row.appId));
  } catch (error) {
    // Removed since: shown by its ID, and refused on confirming.
    if (!isExpectedError(error)) {
      throw error;
    }
  }
  return {
    id: row.id,
    appId: row.appId,
    appName,
    function: row.function,
    kind: row.kind,
    request: row.request,
    requestHash: row.requestHash,
    heldAt: new Date(row.heldAt).toISOString(),
    expiresAt: new Date(row.expiresAt).toISOString(),
  };
};

/** `rows`, as their person's page or card shows them, with each App's name now. */
export const shownAppCalls = async (
  env: Env,
  rows: readonly HeldAppCallRow[]
): Promise<HeldAppCall[]> =>
  await Promise.all(rows.map(async (row) => await shownAppCall(env, row)));

/**
 * Every App write held for `personId` in `chat` that still waits, oldest
 * first, page after page, as their card shows it: only where the chat came
 * through `via` (a chat app's card, held.ts), where they are shown and
 * decided.
 */
export const waitingAppCalls = async (
  env: Env,
  chat: Pick<AgentConversation, "heldAppCalls">,
  personId: string,
  via: ChatChannel
): Promise<HeldAppCall[]> => {
  const rows: HeldAppCallRow[] = [];
  let page: HeldAppCallRow[];
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page goes on from the last
    page = await chat.heldAppCalls(personId, via, Date.now(), rows.at(-1)?.id);
    rows.push(...page);
  } while (page.length === heldAppCallsPage);
  return await shownAppCalls(env, rows);
};

/** The member `identity` is now, or refused as no longer one. */
const memberNow = async (
  env: Env,
  identity: Pick<Identity, "userId">
): Promise<Member> => {
  const member = await memberOf(env, identity.userId);
  if (member === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  return member;
};

/**
 * Runs held App call `row`, which its person just confirmed, as the
 * chat's agent acting for them, with every check of the agent's own call
 * made again: its answer, or the error that refused it.
 */
const runConfirmed = async (
  env: Env,
  person: Member,
  row: HeldAppCallRow,
  via: ChatChannel
): Promise<FunctionAnswer> => {
  const scope = {
    workspaceId: workspaceOf(person.userId, via),
    chatId: chatIdSchema.parse(row.chatId),
    agentId: row.agentId,
    personId: person.userId,
  };
  const app = appIdSchema.parse(row.appId);
  const authority = chatAuthority(scope);
  const requireAllowed = async () => {
    if (
      !grantsAppAction(app, "write")(await grantedPermissions(env, authority))
    ) {
      throw readDenied("write");
    }
    if (
      !(await conversation(env, scope).holdReadable(
        person.userId,
        `app:${row.id}`
      ))
    ) {
      throw readDenied("write");
    }
  };
  const stillAllowed = async () => {
    // Confirmed in a chat app: only while Stephen does things there. Asked
    // here, not before the call: it was taken by then, so it ends as a call
    // that failed, never as one still waiting.
    if (via !== "web") {
      await requireActs(env, person.userId, via);
    }
    await requireAllowed();
  };
  await requireAllowed();
  // The chat is still the hold's agent's to work in, as for its held
  // connection calls: a write held under any other agent than the
  // platform's assistant (`chatAgentId`) is refused
  // (`permission.context_invalid`).
  await requireWorkContext(env, authority, chatContext(scope));
  await appFor(env, person, app, "user");
  // The App's current version runs, as for any call: a hold names the App
  // and its request, never a version, so one published since takes it,
  // checking its arguments again.
  return await callAppFunction(env, person, app, row.request, "agent", {
    deadline: Date.now() + waitedCallWallMs,
    stillAllowed,
    agent: {
      agentId: row.agentId,
      heldAppCallId: row.id,
      workspaceId: scope.workspaceId,
      chatId: scope.chatId,
    },
  });
};

/**
 * Confirms held App call `id` of `identity`'s chat `chatId`, through the
 * channel it came through (`via`), for exactly the request whose SHA-256
 * is `requestHash`, and runs it, once. Throws `agent.answers_only`, the
 * call still waiting, in a chat app where Stephen only answers,
 * `agent.held_call_not_found`
 * for one that doesn't wait for them so, and the call's refusal or failure
 * as it came; the chat's agent is told how it ended.
 */
export const confirmHeldAppCall = async (
  env: Env,
  identity: Pick<Identity, "userId">,
  { chatId, via }: { chatId: string; via: ChatChannel },
  id: string,
  requestHash: string
): Promise<void> => {
  const person = await memberNow(env, identity);
  if (via !== "web") {
    await requireActs(env, person.userId, via);
  }
  const chat = ownChat(env, person.userId, chatId, via);
  const row = await chat.decideHeldAppCall(
    { userId: person.userId, staff: person.staff },
    via,
    id,
    { confirm: true, requestHash },
    Date.now()
  );
  let ok = false;
  try {
    const { result } = await runConfirmed(env, person, row, via);
    ({ ok } = result);
    if (!result.ok) {
      throw agentErrors.create("agent.held_call_failed", {
        code: result.error.code,
      });
    }
  } finally {
    try {
      await chat.heldAppCallDecided(
        person.userId,
        row,
        ok ? "confirmed" : "failed"
      );
    } catch (error) {
      // The write stands either way; the agent learns of it from the App.
      // Its outcome may then be unrecorded: a confirmation alone never
      // says it ran.
      log.warn("chat.held_app_call_note_failed", errorFields(error));
    }
  }
};

/**
 * Declines held App call `id` of `identity`'s chat `chatId`, through the
 * channel it came through (`via`): it never runs. Its agent is told it was
 * declined, or `skipped`, left unrun as an earlier write on its chat app
 * card failed, or `answersOnly`, as Stephen only answers there, recorded as
 * the system's. Throws `agent.held_call_not_found` for one that doesn't wait
 * for them.
 */
export const declineHeldAppCall = async (
  env: Env,
  identity: Pick<Identity, "userId" | "staff">,
  { chatId, via }: { chatId: string; via: ChatChannel },
  id: string,
  outcome: "declined" | "skipped" | "answersOnly" = "declined"
): Promise<void> => {
  const chat = ownChat(env, identity.userId, chatId, via);
  const row = await chat.decideHeldAppCall(
    { userId: identity.userId, staff: identity.staff },
    via,
    id,
    {
      confirm: false,
      ...(outcome === "answersOnly"
        ? { refused: { reason: "agent.answers_only", via } }
        : {}),
    },
    Date.now()
  );
  await chat.heldAppCallDecided(identity.userId, row, outcome);
};
