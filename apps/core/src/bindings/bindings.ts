import { signCapability } from "@grasp-os/shared/capability";
import type {
  CapabilityDecision,
  HeldBinding,
} from "@grasp-os/shared/capability";
import {
  connectCallSchema,
  connectErrors,
  homeReadPermission,
  teammateMailPrefix,
} from "@grasp-os/shared/connect";
import type { ConnectCall, ConnectResult } from "@grasp-os/shared/connect";
import type { AttachmentBytes } from "@grasp-os/shared/connector-attachments";
import { isExpectedError, toOpaqueError } from "@grasp-os/shared/errors";
import type { ConnectionId, PermissionId } from "@grasp-os/shared/ids";
import { allInOrder } from "@grasp-os/shared/in-order";
import { errorFields, log } from "@grasp-os/shared/log";
import { bindingNameSchema } from "@grasp-os/shared/permissions";
import type {
  Authority,
  Permission,
  PermissionObject,
  WorkContext,
} from "@grasp-os/shared/permissions";
import { releasedAnswer } from "@grasp-os/shared/rpc-answers";
import { workflowErrors } from "@grasp-os/shared/workflows";
import { exports } from "cloudflare:workers";
import { z } from "zod";

import { requireWorkContext } from "../chat/assistant/work-contexts.ts";
import type { ConnectionBinding } from "../connections/binding.ts";
import { requireOfferedUse } from "../connections/offered.ts";
import { connectionAccessOf } from "../connections/owners.ts";
import { mailboxesFor } from "../connections/shared-mailboxes.ts";
import { classesOn, requireToolClassOn } from "../connections/tool-classes.ts";
import { authorize, grantedPermissions } from "../permissions/permissions.ts";
import {
  requireAudienceOfGrant,
  requireHomeConnection,
  ungrantedConnection,
} from "../permissions/ungranted-reads.ts";
import { stampedMail } from "../workflows/mail-stamps.ts";
import type { StampingRun } from "../workflows/mail-stamps.ts";

// What Apps and agents get in their env: one stub per granted permission,
// and nothing else. Each stub is a loopback entrypoint of core whose props
// core sets when it builds the env; the code holding the stub can call its
// methods but can't read or change its props. So who is calling, and for
// whom, comes from core, and every call is checked against the permission
// records again: revoking a permission stops the stubs already handed out.

type ConnectionObject = Extract<PermissionObject, { type: "connection" }>;

/** Who calls a connection, where, and by which permission. */
export interface CallGrant {
  authority: Authority;
  context: WorkContext;
  connection: ConnectionObject;
  permissionId: PermissionId;
  /**
   * The call comes from work that may only read (an App call through an
   * export marked `read`): connect then refuses its side effects.
   */
  readOnly?: boolean;
  /**
   * The call's input holds a value core keeps from people (a workflow's
   * sensitive parameter as a binding argument): connect keeps none of it.
   */
  sensitive?: boolean;
  /**
   * When the work the call comes from must end, in milliseconds since the
   * epoch: the capability expires by then, whatever its usual lifetime.
   */
  notAfter?: number;
  /**
   * When a side effect connect holds from the call ends unconfirmed, in
   * milliseconds since the epoch (`heldWritesEnd`); without it, one waits
   * until its person decides it.
   */
  heldUntil?: number;
  /** It comes from a chat app's conversation (`CapabilityClaims.chatApp`). */
  chatApp?: boolean;
  /**
   * For an App action's connector resource: the approved binding the call
   * comes through, which a held call pins and its confirmation checks.
   */
  binding?: HeldBinding;
}

/**
 * The capability for one call already allowed (`signedCall`, or with no
 * grant `signedUngrantedCall`): its context checked, its connector offered,
 * its class on for the person, then signed.
 */
const capabilityFor = async (
  env: Env,
  {
    authority,
    context,
    connection,
    permissionId,
    readOnly,
    sensitive,
    notAfter,
    heldUntil,
    chatApp,
    binding,
  }: Omit<CallGrant, "permissionId"> & { permissionId: PermissionId | null },
  { action, idempotencyKey }: Pick<ConnectCall, "action" | "idempotencyKey">,
  decision?: CapabilityDecision
) => {
  const ofAgent = authority.subject.type === "agent";
  const { 1: read } = await allInOrder([
    (async () => {
      // The context is checked first: a call from a chat or App that isn't
      // there is refused as that, whatever its class.
      await requireWorkContext(env, authority, context);
      // Then the admin's word over every use of the connector: no chat,
      // Home, App or workflow, and no confirmation of a held call, gets past
      // it. Only once the context is checked, however long that took, as
      // nothing asks it again: connect doesn't know it.
      await requireOfferedUse(env, connection.connectionId);
    })(),
    // Beside both: core takes from it only what it is a connection to, which
    // never changes. Whether it is there, whose and active, connect asks
    // again itself (its connectors/connections.ts `usableConnection`).
    ofAgent ? connectionAccessOf(env, [connection.connectionId]) : undefined,
  ]);
  // The chat's agent may call only the classes the company turned on for
  // its person: one that is off never reaches connect
  // (connections/tool-classes.ts). Only once both checks above passed, as
  // it may ask a connector's own server for its list.
  const classed = await requireToolClassOn(
    env,
    authority,
    connection,
    context.type === "home" ? homeReadPermission(action) : action,
    {
      onHome: context.type === "home",
      read,
      // Without a key it can only be made, never read as a held call's
      // outcome is, for which connect asks no choice (its calls/call.ts
      // `heldOutcome`).
      chosenAgain: idempotencyKey === undefined,
    }
  );
  const scope = {
    connectionId: connection.connectionId,
    resource: connection.resource,
    action,
    idempotencyKey,
  };
  const capability = await signCapability(
    env.CAPABILITY_SIGNING_KEY,
    authority,
    {
      ...scope,
      readOnly,
      sensitive,
      notAfter,
      heldUntil,
      chatApp,
      origin: {
        permissionId,
        context,
        ...(binding === undefined ? {} : { binding }),
      },
      context,
      decision,
      // The chat's agent reaches the connection's own mailbox and those
      // its company pointed it at for them, no other
      // (connections/shared-mailboxes.ts).
      ...(ofAgent
        ? { mailboxes: await mailboxesFor(env, authority.onBehalfOf) }
        : {}),
      ...(classed.toolClass === undefined
        ? {}
        : { toolClass: classed.toolClass }),
      // For every caller: a refusal marks a connection for reconnecting
      // only for a right of a class on, which connecting again gives
      // (connect's credentials/tokens.ts `markIfGrantLacks`).
      classesOn: await classesOn(env),
    }
  );
  return { capability, scope };
};

/**
 * Checks the permission of an App, agent or workflow in `context`, then
 * signs the capability connect needs for exactly this call,
 * saying whether the call may only read, and the permission and context
 * to check again should connect hold it for them.
 * `decision` is what a person decided of a call waiting for them: a held
 * action confirmed, or a call of unknown outcome resolved, only ever
 * signed through `reauthorizedCapability`
 * (connections/held-actions/decided-calls.ts). Core makes capabilities here and
 * nowhere else, and nothing outside core reaches this function.
 */
export const signedCall = async (
  env: Env,
  grant: CallGrant,
  call: Pick<ConnectCall, "action" | "idempotencyKey">,
  decision?: CapabilityDecision
) => {
  const { authority, connection, permissionId, context } = grant;
  await authorize(
    env,
    authority,
    connection,
    call.action,
    permissionId,
    context
  );
  // A grant cannot widen the shared connection's current audience, even
  // when the person lost access after their workflow started.
  if (
    authority.subject.type === "agent" ||
    authority.subject.type === "workflow"
  ) {
    await requireAudienceOfGrant(
      env,
      authority,
      connection.connectionId,
      call.action
    );
  }
  return await capabilityFor(env, grant, call, decision);
};

/**
 * Signs the capability for a call of the chat's agent that needs no grant
 * (permissions/ungranted-reads.ts), checked here again whoever asks: of a
 * connection active and the chat's person's own, only a tool whose class reads,
 * signed read-only, so connect refuses anything but a read (the caller
 * holds it to a turn whose answer reaches its person alone); or of a
 * shared one whose audience holds the person, any tool,
 * whose side effects connect holds for the person. A call connect held
 * for its person is confirmed (`decision`) and its answer read under its
 * `idempotencyKey`, each checked here again as the call would be now.
 */
export const signedUngrantedCall = async (
  env: Env,
  grant: Omit<CallGrant, "permissionId" | "readOnly" | "binding" | "sensitive">,
  { action, idempotencyKey }: Pick<ConnectCall, "action" | "idempotencyKey">,
  decision?: CapabilityDecision
) => {
  const { readOnly } = await ungrantedConnection(
    env,
    grant.authority,
    grant.connection.connectionId,
    action
  );
  return await capabilityFor(
    env,
    { ...grant, permissionId: null, readOnly },
    { action, idempotencyKey },
    decision
  );
};

/**
 * Signs the capability for a call of a person's own Home (home/calls.ts),
 * checked here again whoever asks: only through a connection that is
 * active, offered and that person's own, never a shared one. `press` is
 * false for a lookup, which must be a tool whose class reads and is signed
 * read-only; true for what the person pressed on a card, which connect
 * carries out at once, as their press is their confirmation.
 */
export const signedHomeCall = async (
  env: Env,
  {
    authority,
    connectionId,
    press,
  }: { authority: Authority; connectionId: ConnectionId; press: boolean },
  call: Pick<ConnectCall, "action" | "idempotencyKey">,
  decision?: CapabilityDecision
) => {
  await requireHomeConnection(env, authority, connectionId, {
    action: homeReadPermission(call.action),
    press,
  });
  return await capabilityFor(
    env,
    {
      authority,
      context: { type: "home" },
      connection: { type: "connection", connectionId },
      permissionId: null,
      readOnly: !press,
      sensitive: call.idempotencyKey?.startsWith(teammateMailPrefix) === true,
    },
    call,
    decision
  );
};

/**
 * What an error looks like inside a sandbox: expected refusals as they are,
 * anything else replaced, so no internals reach App or agent code.
 */
export const forSandbox = (error: unknown): Error => {
  if (!isExpectedError(error)) {
    log.error("binding.failed", errorFields(error));
  }
  return toOpaqueError(error);
};

/** What App or agent code passes to a connection stub; the rest is core's. */
const stubCallSchema = z.tuple([
  connectCallSchema.shape.action,
  connectCallSchema.shape.input,
  z
    .strictObject({ idempotencyKey: connectCallSchema.shape.idempotencyKey })
    .optional(),
]);

/** Whether a stub takes a call of `action` with `input`, as far as its shape. */
export const isStubCall = (action: unknown, input: unknown): boolean =>
  stubCallSchema.safeParse([action, input]).success;

/** A connection permission, as a stub holds it, and where it works. */
export interface ConnectionGrant {
  context: WorkContext;
  /** The permission the stub was built from: only it counts on each call. */
  permissionId: PermissionId;
  connection: ConnectionObject;
}

/**
 * A call with no grant (permissions/ungranted-reads.ts): signed by
 * `signedUngrantedCall`, never authorized by a permission.
 */
export interface UngrantedRead {
  context: WorkContext;
  permissionId: null;
  connection: ConnectionObject;
}

/**
 * Refuses a workflow's connection call with a key other than its step's
 * (`stepKey`; none outside a step): core, not workflow or App code, holds
 * the key to a workflow's side effects, so a retry, a replay or another
 * run can't repeat or reuse one with a key of its own making. No key is
 * fine: a read needs none, and connect refuses a side effect without one.
 */
export const requireStepKey = (
  key: string | undefined,
  stepKey: string | undefined
): void => {
  if (key !== undefined && key !== stepKey) {
    throw workflowErrors.create("workflow.idempotency_key_invalid");
  }
};

/**
 * Who a stub call acts for, as its resolver finds them for one call: the
 * authority, and whether the work it comes from may only read.
 */
export interface StubCaller {
  authority: Authority;
  readOnly?: boolean;
  /** Its input holds a sensitive value (`CallGrant.sensitive`). */
  sensitive?: boolean;
  /** When the work it comes from must end: the capability expires by then. */
  notAfter?: number;
  /** When a side effect connect holds from it ends (`CallGrant.heldUntil`). */
  heldUntil?: number;
  /** It comes from a chat app's conversation (`CallGrant.chatApp`). */
  chatApp?: boolean;
  /**
   * The resolver's last word, asked just before the call goes to connect,
   * after the permission check and the signing awaited: whether the work
   * it comes from may still act.
   */
  stillAllowed?: () => Promise<void>;
  /**
   * The workflow run the call is a step of, and the step's key, as core
   * knows them, never as the call names them: mail it sends to the
   * deployment's own domain is stamped with the run
   * (workflows/mail-stamps.ts).
   */
  stamping?: StampingRun;
}

/**
 * Who a stub call acts for: one authority for every call (an agent's
 * stub), or a resolver asked on each call, given the call's idempotency
 * key, which it may refuse.
 */
export type StubAuthority =
  | Authority
  | ((key: string | undefined) => Promise<StubCaller>);

/**
 * Everything of a stub call before connect sees it: the feature, the
 * call's shape, the permission and the signed capability, and what to ask
 * last (`StubCaller.stillAllowed`). What it refuses connect never saw, so
 * connect recorded nothing of it; errors as the sandbox sees them.
 */
const signedStub = async (
  env: Env,
  authority: StubAuthority,
  { context, permissionId, connection }: ConnectionGrant | UngrantedRead,
  call: unknown[]
): Promise<{
  request: ConnectCall;
  stillAllowed?: () => Promise<void>;
  stamping?: StampingRun;
}> => {
  const parsed = stubCallSchema.safeParse(call);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const [action, input, options] = parsed.data;
  try {
    const caller: StubCaller =
      typeof authority === "function"
        ? await authority(options?.idempotencyKey)
        : { authority };
    const allowed = {
      authority: caller.authority,
      notAfter: caller.notAfter,
      heldUntil: caller.heldUntil,
      chatApp: caller.chatApp,
      context,
      connection,
    };
    const { capability, scope } =
      permissionId === null
        ? await signedUngrantedCall(env, allowed, {
            action,
            idempotencyKey: options?.idempotencyKey,
          })
        : await signedCall(
            env,
            {
              ...allowed,
              readOnly: caller.readOnly,
              sensitive: caller.sensitive,
              permissionId,
            },
            { action, idempotencyKey: options?.idempotencyKey }
          );
    return {
      request: { capability, ...scope, input },
      ...(caller.stillAllowed === undefined
        ? {}
        : { stillAllowed: caller.stillAllowed }),
      ...(caller.stamping === undefined ? {} : { stamping: caller.stamping }),
    };
  } catch (error) {
    throw forSandbox(error);
  }
};

/** A stub call, signed, as `signedStub` makes it, for connect. */
export const signedStubCall = async (
  env: Env,
  authority: StubAuthority,
  grant: ConnectionGrant | UngrantedRead,
  call: unknown[]
): Promise<ConnectCall> => {
  const { request } = await signedStub(env, authority, grant, call);
  return request;
};

/**
 * Runs one stub call for `authority` (or for whoever it resolves to, given
 * the call's idempotency key, which the resolver may refuse), with errors
 * as the sandbox sees them. Every connection call of App, agent and
 * workflow code comes through here.
 */
export const runStubCall = async (
  env: Env,
  authority: StubAuthority,
  grant: ConnectionGrant,
  call: unknown[],
  files?: AttachmentBytes
): Promise<ConnectResult> => {
  const { request, stillAllowed, stamping } = await signedStub(
    env,
    authority,
    grant,
    call
  );
  try {
    // A run's mail carries the run's stamp, recorded before the call
    // leaves, so the runs it starts join its lineage. A record that fails
    // fails the call, which sent nothing.
    const sent =
      stamping === undefined
        ? request
        : { ...request, ...(await stampedMail(env, stamping, request)) };
    await stillAllowed?.();
    // The bytes of the files the call attaches (GRA-887) come from core's
    // workflow host alone, as a parameter here: no stub's `call` options
    // can carry them, so App and agent code attach nothing of its own.
    // Connect's answer is data (its output as JSON text), handed on
    // released: App and agent code get it from a method of core's own
    // (`ConnectionBinding.call`).
    return releasedAnswer(
      await env.CONNECT.call(
        files === undefined ? sent : { ...sent, attachments: files }
      )
    );
  } catch (error) {
    throw forSandbox(error);
  }
};

/**
 * One stub per active permission `stubOf` makes one for, under the
 * permission's binding name. A name that is no longer valid (say, one the
 * platform took for itself since) is left out and logged, so the rest
 * still work.
 */
export const stubsOf = <Stub>(
  permissions: Permission[],
  stubOf: (permission: Permission) => Stub | undefined
): Record<string, Stub> => {
  const stubs: Record<string, Stub> = {};
  for (const permission of permissions) {
    const { id, binding } = permission;
    if (bindingNameSchema.safeParse(binding).success) {
      const stub = stubOf(permission);
      if (stub !== undefined) {
        stubs[binding] = stub;
      }
    } else {
      log.warn("binding.name_invalid", { permissionId: id, binding });
    }
  }
  return stubs;
};

/** A connection permission as its grant in `context`; nothing for any other. */
export const connectionGrantOf =
  (context: WorkContext) =>
  ({ id, object }: Permission): ConnectionGrant | undefined =>
    object.type === "connection"
      ? { context, permissionId: id, connection: object }
      : undefined;

/**
 * The env for one authority working in `context`, built from the
 * permission records as they are now, every stub acting for
 * `authority.onBehalfOf` and working in `context`: a stub for each
 * connection it was granted, and nothing else.
 * Throws `permission.person_inactive` when that person has left.
 */
export const bindingsFor = async (
  env: Env,
  authority: Authority,
  context: WorkContext
): Promise<Record<string, Fetcher<ConnectionBinding>>> => {
  const grantOf = connectionGrantOf(context);
  const permissions = await grantedPermissions(env, authority, context);
  return stubsOf(permissions, (permission) => {
    const grant = grantOf(permission);
    return grant === undefined
      ? undefined
      : exports.ConnectionBinding({ props: { ...grant, authority } });
  });
};
