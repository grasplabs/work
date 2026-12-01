import type { ChatPlatform } from "@grasp-os/shared/chat";
import { connectErrors, wasTaken } from "@grasp-os/shared/connect";
import type {
  ConnectionPerson,
  ConnectResult,
  PendingAction,
  PendingActionsApi,
} from "@grasp-os/shared/connect";
import { isExpectedError } from "@grasp-os/shared/errors";
import { functionErrors } from "@grasp-os/shared/functions";
import { errorFields, log } from "@grasp-os/shared/log";
import { authoritySchema } from "@grasp-os/shared/permissions";
import type { Authority, WorkContext } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import { serviceWordsOf } from "@grasp-os/shared/service-words";
import { z } from "zod";

import type { HeldOutcome } from "./chat-held-calls.ts";
import { personOf } from "./connections.ts";
import { reauthorizedCapability, refusedForBinding } from "./decided-calls.ts";
import {
  callObject,
  channelConversation,
  workspace,
} from "./durable-objects.ts";
import { isChannelWorkspace } from "./personal-workspace.ts";
import { mustConfirmForOthers } from "./private-reads.ts";
import { isProviderUnreachable } from "./resource-adapter.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import { requireWorkContext } from "./work-contexts.ts";

// Side effects that connect holds for their person (threat model R7):
// from chat and from a person using an App; as core shows them to that
// person and lets them decide. Connect keeps the held actions; core names
// the person from their session, read fresh on every call, as it does for
// connecting accounts. Confirming is the one way a held action runs: core
// checks the App's or agent's permission and its context again, as for
// any call, and signs a capability that confirms exactly that action for
// that person. A held
// action of a chat that read what only its person may read runs on
// confirmation too; the list warns of it.
// Nothing an App or agent holds reaches this: it is only on `/rpc`, behind
// the person's session (CN8).

/**
 * Tells the chat a held action came from that connect decided it
 * (`Workspace.heldDecided`), so the step that waits on it reads how it
 * ended and goes on (held-steps.ts): only that chat's own person's
 * decision. Right after the decision, which connect keeps: the two can't
 * be one write. A failure is logged, and the decision stands. Only for a
 * decision made outside the chat: a Teams card, or the Inbox, which
 * confirms through `pendingActions.confirm`.
 */
const tellChat = async (
  env: Env,
  held: PendingAction,
  userId: string,
  outcome: HeldOutcome
): Promise<void> => {
  if (held.context.type !== "chat") {
    return;
  }
  const { workspaceId, chatId } = held.context;
  try {
    // Again should the object reset under the call (`callObject`): told
    // twice, the step reads the same decision once (`Workspace.heldDecided`).
    await callObject(async () => {
      // A chat app's conversation, straight to its object, which checks
      // it is the person's (channel-conversation.ts).
      if (isChannelWorkspace(workspaceId)) {
        await channelConversation(env, { workspaceId, chatId }).heldDecided(
          userId,
          held.id,
          outcome === "expired"
        );
        return;
      }
      await workspace(env, workspaceId).heldDecided(
        chatId,
        userId,
        { id: held.id },
        outcome
      );
    });
  } catch (error) {
    log.warn("chat.held_outcome_failed", {
      workspaceId,
      chatId,
      ...errorFields(error),
    });
  }
};

/**
 * Runs the held action connect found (`held`) for `identity`, its person,
 * with the input they were shown (`request.inputHash`): refused like any
 * call once the App's or agent's permission is gone, its context is
 * gone, or the person has left, and the action keeps waiting
 * (unless its binding is stale). What `confirmPendingAction` and a step
 * whose held calls its person decided in the chat (held-steps.ts) run.
 */
export const confirmHeld = async (
  env: Env,
  identity: Identity,
  held: PendingAction,
  request: {
    person: ConnectionPerson;
    id: unknown;
    inputHash: unknown;
    via?: ChatPlatform;
  }
): Promise<ConnectResult> => {
  const { person } = request;
  let capability: string;
  try {
    // A binding connect can no longer read is refused, never skipped.
    if (held.binding === "unreadable") {
      throw functionErrors.create("permission.unavailable");
    }
    capability = await reauthorizedCapability(
      env,
      identity,
      {
        ...held,
        binding: held.binding ?? undefined,
      },
      { kind: "confirm", pendingActionId: held.id }
    );
  } catch (error) {
    // Refused here (the permission is gone, the person has left, the
    // context is invalid): recorded as connect records its own refusals,
    // and the action keeps waiting, unless its binding is stale (below).
    await env.CONNECT.refuseConfirmation({
      person,
      id: held.id,
      reason: isExpectedError(error) ? error.code : "internal.unexpected",
    }).catch((auditError: unknown) => {
      log.error("audit.record_failed", errorFields(auditError));
    });
    // Its binding no longer serves it (revoked, replaced, drifted, a
    // version that changed the declaration): dropped, recorded, its key
    // left free, so the same call made again is decided afresh. One whose
    // provider couldn't be reached to say isn't known to be stale: it
    // keeps waiting, for the person to confirm once it can be checked.
    const staleBinding =
      held.binding === "unreadable" || refusedForBinding(error);
    if (staleBinding && !isProviderUnreachable(error)) {
      await env.CONNECT.dropStaleBinding({ person, id: held.id }).catch(
        (dropError: unknown) => {
          log.error("pending.stale_drop_failed", errorFields(dropError));
        }
      );
    }
    throw error;
  }
  return await env.CONNECT.confirmAction({ ...request, capability });
};

/** `confirmHeld`, its chat told how it ended (`tellChat`). */
const confirmTelling = async (
  env: Env,
  identity: Identity,
  held: PendingAction,
  request: Parameters<typeof confirmHeld>[3]
): Promise<ConnectResult> => {
  let result: ConnectResult;
  try {
    result = await confirmHeld(env, identity, held, request);
  } catch (error) {
    // Only when this confirmation took it (`markTaken`): a refused one
    // tells nothing, whatever another decision did meanwhile.
    // Its day ended (a chat platform's): connect declined it as expired.
    if (connectErrors.codeOf(error) === "connect.pending_expired") {
      await tellChat(env, held, identity.userId, "expired");
    }
    if (wasTaken(error)) {
      // Sent, with no answer: it may have been carried out, which a
      // failure would deny.
      await tellChat(
        env,
        held,
        identity.userId,
        connectErrors.codeOf(error) === "connect.outcome_unknown"
          ? "unknown"
          : "failed"
      );
    }
    throw error;
  }
  await tellChat(env, held, identity.userId, "confirmed");
  return result;
};

/**
 * `error` as a confirmation answers it: a tool's own failure
 * (`connect.action_failed`) with what its service said cut
 * (`serviceWordsOf`), as a JSON string, or left out when it said nothing,
 * so a reply of any length reaches the page or the chat app short. Any
 * other error as it is.
 */
const withServiceWordsCut = (error: unknown): unknown => {
  const output = isExpectedError(error) ? error.details?.output : undefined;
  if (
    !isExpectedError(error) ||
    error.code !== "connect.action_failed" ||
    typeof output !== "string"
  ) {
    return error;
  }
  const { output: _whole, ...rest } = error.details ?? {};
  const said = serviceWordsOf(output);
  error.details =
    said === undefined ? rest : { ...rest, output: JSON.stringify(said) };
  return error;
};

/**
 * Runs the held action `id` for the signed-in person it waits for, with
 * the input they were shown (`inputHash`): its answer, as the call would
 * have had it. Refused like any call once the App's or agent's permission
 * is gone, its context is gone, or the person has left; and by
 * connect for anyone the action doesn't wait for, Grasp staff included,
 * which it records. The chat's step that waits on it is told (`tellChat`).
 */
export const confirmPendingAction = async (
  env: Env,
  identity: Identity,
  id: unknown,
  inputHash: unknown,
  via?: ChatPlatform
): Promise<ConnectResult> => {
  const person = await personOf(env, identity);
  const request = {
    person,
    id,
    inputHash,
    ...(via === undefined ? {} : { via }),
  };
  // Connect finds none for staff, and only the person's own.
  const parsedId = z.uuid().safeParse(id);
  const held = parsedId.success
    ? await env.CONNECT.pendingAction({ person, id: parsedId.data })
    : null;
  if (held === null) {
    // Connect refuses it, and records who tried: nothing confirms it,
    // whatever connect answers.
    await env.CONNECT.confirmAction({ ...request, capability: null });
    throw connectErrors.create("connect.pending_not_found");
  }
  try {
    return await confirmTelling(env, identity, held, request);
  } catch (error) {
    throw withServiceWordsCut(error);
  }
};

/**
 * Drops the held action `id` for the signed-in person it waits for: it
 * never runs. Connect refuses anyone the action doesn't wait for, and
 * records it, on the chat platform the person declined on (`via`) if any.
 * The chat's step that waits on it is told (`tellChat`).
 */
export const declinePendingAction = async (
  env: Env,
  identity: Identity,
  id: string,
  via?: ChatPlatform
): Promise<void> => {
  const person = await personOf(env, identity);
  const request = { person, id, ...(via === undefined ? {} : { via }) };
  // Read before it goes, to know which chat to tell: only the person's own.
  const held = z.uuid().safeParse(id).success
    ? await env.CONNECT.pendingAction({ person, id })
    : null;
  await env.CONNECT.declineAction(request);
  if (held !== null) {
    await tellChat(env, held, identity.userId, "declined");
  }
};

/**
 * What to warn of a held action from `context` (`PendingAction.warning`):
 * `privateRead` for a chat that read what only its person may read
 * (private-reads.ts `mustConfirmForOthers`), `unknown` for a context that
 * couldn't be checked (work-contexts.ts), nothing otherwise.
 */
const warningFor = async (
  env: Env,
  authority: Authority,
  context: WorkContext
): Promise<PendingAction["warning"]> => {
  try {
    await requireWorkContext(env, authority, context);
    return context.type === "chat" && (await mustConfirmForOthers(env, context))
      ? "privateRead"
      : undefined;
  } catch {
    return "unknown";
  }
};

/**
 * `waiting`, each with the warning its context calls for (`warningFor`),
 * so the person is warned before confirming what would now go out from
 * there. Each context (and the App or agent in it) is looked up once,
 * however many actions it holds.
 */
const withWarnings = async (
  env: Env,
  userId: string,
  waiting: PendingAction[]
): Promise<PendingAction[]> => {
  const lookups = new Map<string, Promise<PendingAction["warning"]>>();
  const warningNow = async (
    held: PendingAction
  ): Promise<PendingAction["warning"]> => {
    const key = JSON.stringify([held.subject, held.context, held.appVersion]);
    let lookup = lookups.get(key);
    if (lookup === undefined) {
      // An App's action names the version whose code asked for it; one
      // that doesn't can't be confirmed, nor checked.
      lookup =
        held.subject.type === "app" && held.appVersion === null
          ? Promise.resolve("unknown" as const)
          : warningFor(
              env,
              authoritySchema.parse({
                subject: held.subject,
                onBehalfOf: userId,
                mode: held.mode,
                ...(held.appVersion === null
                  ? {}
                  : { appVersion: held.appVersion }),
              }),
              held.context
            );
      lookups.set(key, lookup);
    }
    return await lookup;
  };
  return await Promise.all(
    waiting.map(async (held) => {
      const warning = await warningNow(held);
      return warning === undefined ? held : { ...held, warning };
    })
  );
};

/**
 * What connect holds for `person` (none for staff), each with its warning
 * (`withWarnings`): only what was held in Grasp, as a chat app's
 * conversation is no chat here (GRA-1919).
 */
export const heldInGrasp = async (
  env: Env,
  person: Identity
): Promise<PendingAction[]> =>
  person.staff
    ? []
    : await withWarnings(
        env,
        person.userId,
        await env.CONNECT.listPendingActions(
          await personOf(env, person),
          "grasp"
        )
      );

/** A signed-in person's held actions, over `/rpc`. */
export class PendingActionsRpc
  extends CoreRpcTarget
  implements PendingActionsApi
{
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(): Promise<PendingAction[]> {
    return await withPerson(
      this.#check,
      async (person) => await heldInGrasp(this.#env, person)
    );
  }

  async confirm(id: string, inputHash: string): Promise<ConnectResult> {
    return await withPerson(
      this.#check,
      async (person) =>
        await confirmPendingAction(this.#env, person, id, inputHash)
    );
  }

  async decline(id: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await declinePendingAction(this.#env, person, id);
    });
  }
}
