import type {
  CapabilityDecision,
  HeldBinding,
} from "@grasp-os/shared/capability";
import { connectionIdSchema, permissionIdSchema } from "@grasp-os/shared/ids";
import {
  authoritySchema,
  permissionErrors,
} from "@grasp-os/shared/permissions";
import type { CodeSubject, WorkContext } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";

import {
  signedCall,
  signedHomeCall,
  signedUngrantedCall,
} from "../../bindings/bindings.ts";
import { requireHeldBinding } from "../../bindings/resource-bindings.ts";
import { conversation } from "../../platform/durable-objects.ts";

// A person deciding a call that waits for them, from their own session:
// confirming a held action (pending-actions.ts) or resolving a call of
// unknown outcome (unknown-outcomes.ts). Either can send the call, so
// each is signed only as the call itself would be allowed now: the same
// App or agent, the App version whose code made it, the resource binding
// it came through still serving it, and its permission and context
// checked again (`signedCall`). One path for both, so neither checks
// less.

/** A call waiting for its person, as connect recorded where it came from. */
export interface DecidedCall {
  subject: CodeSubject;
  mode: "interactive" | "workflow";
  /** The App version whose code made it; null for an agent's. */
  appVersion: number | null;
  context: WorkContext;
  /** Null for a call that needs no grant (permissions/ungranted-reads.ts). */
  permissionId: string | null;
  /** The App's approved resource binding it came through, if any. */
  binding?: HeldBinding | undefined;
  connectionId: string;
  resource: string | null;
  action: string;
  idempotencyKey: string;
}

/** Errors thrown because a call's resource binding no longer serves it. */
const bindingRefusals = new WeakSet<object>();

/**
 * Whether `error` refused a decision because the call's resource binding
 * no longer serves it (revoked, replaced, drifted), or couldn't be read
 * to say.
 */
export const refusedForBinding = (error: unknown): boolean =>
  typeof error === "object" && error !== null && bindingRefusals.has(error);

/**
 * The capability carrying `decision` on `call`, for `identity`, the person
 * it acts for: refused (`permission.denied`) once its permission, context or resource
 * binding no longer allows it, as `signedCall` and `requireHeldBinding`
 * would refuse the call itself now.
 */
export const reauthorizedCapability = async (
  env: Env,
  identity: Identity,
  call: DecidedCall,
  decision: CapabilityDecision
): Promise<string> => {
  const { subject, binding } = call;
  // Recording that it happened closes the call and can never send it.
  if (
    call.context.type === "chat" &&
    (decision.kind === "confirm" || decision.choice === "not_happened")
  ) {
    // Connect keys a chat call by its chat and pending action ID. A
    // resolution must use that same evidence after the wait is gone.
    const prefix = `${call.context.chatId}:`;
    const id =
      decision.kind === "confirm"
        ? decision.pendingActionId
        : call.idempotencyKey.slice(prefix.length);
    if (call.idempotencyKey !== prefix + id) {
      throw permissionErrors.create("permission.denied", {
        action: call.action,
      });
    }
    if (
      !(await conversation(env, call.context).holdReadable(
        identity.userId,
        `connection:${id}`
      ))
    ) {
      throw permissionErrors.create("permission.denied", {
        action: call.action,
      });
    }
  }
  // An App's call names the version whose code made it: one naming none
  // is refused, as `authorize` would refuse it.
  if (subject.type === "app") {
    if (call.appVersion === null) {
      throw permissionErrors.create("permission.denied", {
        action: call.action,
      });
    }
    // A call an App made through a resource binding is decided only while
    // that binding would still serve it now, as a live request would.
    if (binding !== undefined) {
      try {
        await requireHeldBinding(
          env,
          subject.appId,
          call.appVersion,
          binding,
          call.action
        );
      } catch (error) {
        if (typeof error === "object" && error !== null) {
          bindingRefusals.add(error);
        }
        throw error;
      }
    }
  }
  const authority = authoritySchema.parse({
    subject,
    onBehalfOf: identity.userId,
    mode: call.mode,
    ...(call.appVersion === null ? {} : { appVersion: call.appVersion }),
  });
  const allowed = {
    authority,
    context: call.context,
    connection: {
      type: "connection" as const,
      connectionId: connectionIdSchema.parse(call.connectionId),
      resource: call.resource ?? undefined,
    },
  };
  const scope = { action: call.action, idempotencyKey: call.idempotencyKey };
  // A call with no grant (permissions/ungranted-reads.ts): a write through a
  // shared connection, or a read held because it would visit a web address or
  // is paid, decided only while the person still uses that connection so, by
  // the same rule as the call itself.
  if (call.permissionId === null) {
    // One the person pressed on their own Home (home/calls.ts), whose
    // answer was lost, is theirs to settle through that connection alone.
    const { capability } =
      call.context.type === "home"
        ? await signedHomeCall(
            env,
            {
              authority,
              connectionId: allowed.connection.connectionId,
              press: true,
            },
            scope,
            decision
          )
        : await signedUngrantedCall(env, allowed, scope, decision);
    return capability;
  }
  const { capability } = await signedCall(
    env,
    {
      ...allowed,
      permissionId: permissionIdSchema.parse(call.permissionId),
      ...(binding === undefined ? {} : { binding }),
    },
    scope,
    decision
  );
  return capability;
};
