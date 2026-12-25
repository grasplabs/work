import { z } from "zod";

import {
  aiKeyIdSchema,
  aiKeyRevisionSchema,
  aiProviderIdSchema,
  organizationProviderIdSchema,
} from "./ai-providers.ts";
import {
  companyToolClassSchema,
  companyToolClasses,
  toolClasses,
} from "./connect.ts";
import type { CompanyToolClass, ToolClass } from "./connect.ts";
import { fromBase64Url, sha256Hex, toBase64Url } from "./encoding.ts";
import { defineErrorFamily } from "./errors.ts";
import {
  connectionIdSchema,
  identifierSchema,
  permissionIdSchema,
} from "./ids.ts";
import {
  authoritySchema,
  permissionActionSchema,
  workContextSchema,
} from "./permissions.ts";
import type { Authority } from "./permissions.ts";

// A capability is what lets connect act on a call from core without
// trusting core's caller: core checks the permission, then signs exactly
// what it allows (who, for whom, which connection, resource and action,
// which idempotency key) for a few seconds; connect verifies every field
// against the call before it does anything.
//
// The scheme is HMAC-SHA256 with a secret only core and connect hold
// (`CAPABILITY_SIGNING_KEY`), over the token's own payload text:
// `base64url(JSON claims) "." base64url(MAC)`. Both ends are ours and share
// the secret, so a MAC does what a signature would, with less to go wrong.
//
// Replays: connect keeps no record of used capabilities. A capability names
// one exact call and expires quickly, and a side effect is bound to the
// idempotency key it names, so replaying one repeats at most that same call
// within its lifetime, and a write returns its stored result instead of
// running again.

/** How long core makes a capability valid for: one call, not a session. */
export const capabilityTtlMs = 30_000;

/** The longest lifetime connect accepts, however a capability was made. */
export const capabilityMaxTtlMs = 60_000;

/** How far ahead of connect's clock a capability may have been issued. */
export const capabilityClockSkewMs = 5000;

/** The shortest signing key accepted, in characters. */
export const capabilityKeyMinLength = 32;

/** Keeps a MAC made here from ever passing as one made for anything else. */
const macContext = "grasp-os capability v1\n";

/** An approved resource binding, as a held call pins it. */
export const heldBindingSchema = z.strictObject({
  id: identifierSchema,
  declarationHash: z.string().regex(/^[0-9a-f]{64}$/u),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/u),
});
export type HeldBinding = z.infer<typeof heldBindingSchema>;

/** Where a call a person is there for comes from (`origin`). */
const originSchema = z.strictObject({
  /**
   * The grant the call was allowed under; null for a call in its
   * person's own chat that needs none (core's ungranted-reads.ts): always
   * `readOnly` but the chat's agent's through a shared connection
   * (`verifyCapability`).
   */
  permissionId: permissionIdSchema.nullable(),
  context: workContextSchema,
  /**
   * For an App action's connector resource: the approved binding the call
   * came through, with the declaration and contract it served then. Core
   * resolves the binding again, as a live request would, before it signs
   * a decision of a call held or of unknown outcome, and refuses on any
   * difference; connect compares the decision's with the call's.
   */
  binding: heldBindingSchema.optional(),
});

/**
 * What a person decided of a call waiting for them, as core signs it:
 * confirming the held action `pendingActionId`, or resolving a call of
 * unknown outcome by `choice`, at the claim of its key they were shown
 * (`claimedAt`; one sent again since, and lost again, is another call to
 * decide on). One kind never stands for the other: connect compares the
 * whole decision with the one it expects.
 */
export const capabilityDecisionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("confirm"), pendingActionId: z.uuid() }),
  z.strictObject({
    kind: z.literal("resolve"),
    choice: z.enum(["happened", "not_happened"]),
    claimedAt: z.int().nonnegative(),
  }),
]);
export type CapabilityDecision = z.infer<typeof capabilityDecisionSchema>;

/** What a capability says. Unknown fields make it invalid. */
export const capabilityClaimsSchema = z
  .strictObject({
    v: z.literal(1),
    /** Only connect accepts it. */
    aud: z.literal("connect"),
    /** Unique per capability, so calls can be told apart in the audit log. */
    jti: z.uuid(),
    /** Issued and expires, in milliseconds since the epoch. */
    iat: z.int().nonnegative(),
    exp: z.int().nonnegative(),
    authority: authoritySchema,
    connectionId: connectionIdSchema,
    /** The one resource in the connection it covers, or the whole connection. */
    resource: identifierSchema.nullable(),
    action: permissionActionSchema,
    /** A side effect's key; connect stores its result under it. */
    idempotencyKey: identifierSchema.nullable(),
    /**
     * The call comes from work that may only read (an App call through an
     * export marked `read`): connect refuses every side effect of it, before
     * holding or running one. Only the capability says it.
     */
    readOnly: z.boolean().default(false),
    /**
     * The call's input holds a value core keeps from people: a workflow's
     * sensitive parameter, put in as a binding argument. Connect keeps none
     * of its input under its key, so no listing of a call of unknown
     * outcome shows it, and saying such a call didn't happen is refused, as
     * for one whose input is no longer kept. Only the capability says it.
     */
    sensitive: z.boolean().default(false),
    /**
     * What core checks again if connect holds the call, or loses its
     * answer, and the person decides it: the permission that allowed it and
     * the context it came from.
     */
    origin: originSchema,
    /**
     * Where the call is made: the chat, App or run, for the audit log. A
     * chat's agent is its workspace's, in every chat, so only this says
     * which chat called.
     */
    context: workContextSchema.optional(),
    /**
     * When a side effect connect holds from this call ends unconfirmed, in
     * milliseconds since the epoch: after it, connect declines it as
     * expired, and a confirmation runs nothing. Core sets it for a chat on a
     * chat platform, where a card scrolls away and its values may have moved
     * on (midnight of the company's day); without it, a held side effect
     * waits until it is decided. Only the capability says it.
     */
    heldUntil: z.int().nonnegative().optional(),
    /**
     * The call comes from a conversation in a chat app (Teams, Slack), which
     * Grasp never shows as a chat: a side effect held from it is decided on
     * its card there, and Grasp's own list of what waits leaves it out
     * (`listPendingActions`). Only the capability says it.
     */
    chatApp: z.boolean().default(false),
    /**
     * Only on the capability core signs once a person decided a call that
     * waits for them, from their own session, after checking its permission
     * and context again (`CapabilityDecision`). Connect decides that call
     * only with it, only as it says, and takes it nowhere else: a call or a
     * held call's read with one is refused.
     */
    decision: capabilityDecisionSchema.optional(),
    /**
     * Required for an agent, and only for one: the shared mailboxes its company
     * pointed it at for the person it acts for, in lower case (core's
     * shared-mailboxes.ts). Its calls of every native mail tool, Google's
     * and Microsoft's, reach those and the connection's own mailbox, no
     * other (connect's mailboxes.ts); `[]` is no shared mailbox pointed, its
     * own mailbox only. An App's or independent workflow's capability
     * carries none, refused otherwise: the permission it acts under names
     * what it reaches, and connect takes every address in the list as known
     * (its audit event names it in plain).
     */
    mailboxes: z.array(z.string().min(1).max(254)).max(50).optional(),
    /**
     * Only for a chat's agent on a company app: the class core let the call
     * through as (core's tool-classes.ts). Connect classes a connector's
     * tool again from its server's list as it is at the call, and refuses
     * the call (`connect.class_changed`) when the two differ.
     */
    toolClass: z.enum(toolClasses).optional(),
    /**
     * The classes on for anyone in the company (core's tool-classes.ts),
     * whose rights a suite's consent asks for now, for every caller: connect
     * marks a connection for reconnecting at a refusal only when its grant
     * lacks a right of the call's class among these, which connecting again
     * gives (tokens.ts `markIfGrantLacks`). Only core says it, so no caller
     * can make a refusal disconnect someone.
     */
    classesOn: z.array(companyToolClassSchema).max(companyToolClasses.length),
  })
  .refine(
    ({ authority, mailboxes }) =>
      (authority.subject.type === "agent") === (mailboxes !== undefined),
    {
      path: ["mailboxes"],
      message:
        "An agent's capability names its pointed mailboxes; any other's none",
    }
  );
export type CapabilityClaims = z.infer<typeof capabilityClaimsSchema>;

/** The one call a capability is for, as the call itself states it. */
export interface CapabilityCall {
  input?: unknown;
  connectionId: string;
  resource?: string | undefined;
  /**
   * When the work the call comes from must end, in milliseconds since the
   * epoch: the capability expires by then, if that is sooner than its own
   * lifetime.
   */
  notAfter?: number | undefined;
  action: string;
  idempotencyKey?: string | undefined;
}

/** The call a capability is for, and what core signs with it. */
export interface CapabilityScope extends CapabilityCall {
  /** The caller may only read: signed, not compared. */
  readOnly?: boolean | undefined;
  /** The call's input holds a sensitive value: signed, not compared. */
  sensitive?: boolean | undefined;
  /** What core checks again when a held call is confirmed: signed. */
  origin: z.input<typeof originSchema>;
  /** Where the call is made, for the audit log: signed, not compared. */
  context?: z.input<typeof workContextSchema> | undefined;
  /** When a side effect held from it ends unconfirmed: signed, not compared. */
  heldUntil?: number | undefined;
  /** It comes from a chat app's conversation: signed, not compared. */
  chatApp?: boolean | undefined;
  /** What a person decided of the call: signed, not compared. */
  decision?: CapabilityDecision | undefined;
  /** Required for an agent, refused for any other: `CapabilityClaims.mailboxes`. */
  mailboxes?: readonly string[] | undefined;
  /** Only for a chat's agent: `CapabilityClaims.toolClass`. */
  toolClass?: ToolClass | undefined;
  /** The classes on for anyone: `CapabilityClaims.classesOn`. */
  classesOn: readonly CompanyToolClass[];
}

/** Why connect refuses a call before looking at it any further. */
export const capabilityErrors = defineErrorFamily({
  "capability.invalid":
    "This call doesn't carry a valid capability for this action.",
});

type MacUsage = "sign" | "verify";

const tokenPattern = /^(?<payload>[A-Za-z0-9_-]+)\.(?<mac>[A-Za-z0-9_-]+)$/u;

const macKey = async (secret: string, usage: MacUsage): Promise<CryptoKey> => {
  if (secret.length < capabilityKeyMinLength) {
    throw new Error(
      `The capability signing key must be at least ${capabilityKeyMinLength} characters`
    );
  }
  return await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage]
  );
};

const macInput = (
  payload: string,
  context: string = macContext
): Uint8Array<ArrayBuffer> => new TextEncoder().encode(`${context}${payload}`);

/**
 * Makes the capability for one call, valid for {@link capabilityTtlMs}.
 * Core calls it in exactly one place, after the permission check.
 */
export const signCapability = async (
  secret: string,
  authority: Authority,
  scope: CapabilityScope,
  now: number = Date.now()
): Promise<string> => {
  const claims = {
    v: 1,
    aud: "connect",
    jti: crypto.randomUUID(),
    iat: now,
    exp: Math.min(
      now + capabilityTtlMs,
      scope.notAfter ?? Number.POSITIVE_INFINITY
    ),
    authority,
    connectionId: scope.connectionId,
    resource: scope.resource ?? null,
    action: scope.action,
    idempotencyKey: scope.idempotencyKey ?? null,
    readOnly: scope.readOnly === true,
    sensitive: scope.sensitive === true,
    origin: scope.origin,
    ...(scope.context === undefined ? {} : { context: scope.context }),
    ...(scope.heldUntil === undefined ? {} : { heldUntil: scope.heldUntil }),
    ...(scope.chatApp === true ? { chatApp: true } : {}),
    ...(scope.decision === undefined ? {} : { decision: scope.decision }),
    ...(scope.mailboxes === undefined
      ? {}
      : { mailboxes: [...scope.mailboxes] }),
    ...(scope.toolClass === undefined ? {} : { toolClass: scope.toolClass }),
    classesOn: [...scope.classesOn],
  };
  capabilityClaimsSchema.parse(claims);
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const mac = await crypto.subtle.sign(
    "HMAC",
    await macKey(secret, "sign"),
    macInput(payload)
  );
  return `${payload}.${toBase64Url(new Uint8Array(mac))}`;
};

const invalid = (reason: "malformed" | "mac" | "expired" | "scope") =>
  capabilityErrors.create("capability.invalid", { reason });

/** Whether one of `keys` made `mac` over `payload`, in constant time each. */
const madeWithOneOf = async (
  keys: readonly CryptoKey[],
  mac: Uint8Array<ArrayBuffer>,
  payload: string,
  context: string
): Promise<boolean> => {
  const checks = await Promise.all(
    keys.map(
      async (key) =>
        await crypto.subtle.verify("HMAC", key, mac, macInput(payload, context))
    )
  );
  return checks.includes(true);
};

/**
 * The JSON a token made under `context` carries, if the MAC over its
 * payload holds for one of `secrets`; throws otherwise.
 */
const readPayload = async (
  secrets: readonly string[],
  token: unknown,
  context: string
): Promise<unknown> => {
  const parts = typeof token === "string" ? tokenPattern.exec(token) : null;
  const payload = parts?.groups?.payload;
  const mac = parts?.groups?.mac;
  if (payload === undefined || mac === undefined) {
    throw invalid("malformed");
  }
  // The keys are checked before anything else. The current key must be
  // sound; a previous one that isn't is left out, so a slip while rotating
  // can't stop calls made with the current key.
  const [current, ...previous] = secrets;
  if (current === undefined) {
    throw new Error("No capability signing key to verify with");
  }
  const keys = await Promise.all(
    [
      current,
      ...previous.filter((secret) => secret.length >= capabilityKeyMinLength),
    ].map(async (secret) => await macKey(secret, "verify"))
  );
  let macBytes: Uint8Array<ArrayBuffer>;
  try {
    macBytes = fromBase64Url(mac);
  } catch {
    throw invalid("malformed");
  }
  if (!(await madeWithOneOf(keys, macBytes, payload, context))) {
    throw invalid("mac");
  }
  try {
    const json = new TextDecoder("utf-8", { fatal: true }).decode(
      fromBase64Url(payload)
    );
    return JSON.parse(json);
  } catch {
    throw invalid("malformed");
  }
};

/** The claims, if the MAC over the payload holds; throws otherwise. */
const readClaims = async (
  secrets: readonly string[],
  token: unknown
): Promise<CapabilityClaims> => {
  const payload = await readPayload(secrets, token, macContext);
  const parsed = capabilityClaimsSchema.safeParse(payload);
  if (!parsed.success) {
    throw invalid("malformed");
  }
  return parsed.data;
};

export const calendarInputHash = async ({
  connectionId,
  action,
  input,
}: CapabilityCall) =>
  await sha256Hex(JSON.stringify([connectionId, action, input]));
const calendarRead = (claims: CapabilityClaims) =>
  claims.classesOn.includes("read-own") &&
  claims.readOnly &&
  claims.resource === null &&
  claims.idempotencyKey === null &&
  claims.exp - claims.iat <= capabilityTtlMs &&
  claims.decision === undefined &&
  claims.heldUntil === undefined &&
  !claims.chatApp &&
  !claims.sensitive &&
  claims.toolClass === undefined;
const calendarOnly = async (
  claims: CapabilityClaims,
  scope: CapabilityCall
) => {
  const { context, origin, authority, action } = claims;
  if (authority.subject.type !== "teammate") {
    return context?.type !== "teammate" && origin.context.type !== "teammate";
  }
  return (
    context?.type === "teammate" &&
    context.actor.teammateId === authority.subject.teammateId &&
    JSON.stringify(context) === JSON.stringify(origin.context) &&
    origin.permissionId !== null &&
    origin.binding === undefined &&
    (action === "calendar.calendars.primary.events.list" ||
      action === "me.calendarView.list") &&
    calendarRead(claims) &&
    scope.input !== undefined &&
    context.inputHash === (await calendarInputHash(scope))
  );
};

/**
 * Checks a capability against the call it came with: made with one of
 * `secrets` (the current key, and the previous one while a rotation is
 * under way), for connect, still valid, and for exactly this connection,
 * resource, action and idempotency key. Returns what it says (who, for
 * whom, how); throws `capability.invalid` otherwise.
 */
export const verifyCapability = async (
  secrets: readonly string[],
  token: unknown,
  scope: CapabilityCall,
  now: number = Date.now()
): Promise<CapabilityClaims> => {
  const claims = await readClaims(secrets, token);
  if (!(await calendarOnly(claims, scope))) {
    throw invalid("scope");
  }
  const live =
    claims.iat <= now + capabilityClockSkewMs &&
    now < claims.exp &&
    claims.exp - claims.iat <= capabilityMaxTtlMs;
  if (!live) {
    throw invalid("expired");
  }
  const matches =
    claims.connectionId === scope.connectionId &&
    claims.resource === (scope.resource ?? null) &&
    claims.action === scope.action &&
    claims.idempotencyKey === (scope.idempotencyKey ?? null);
  // A call no grant allows may only read, but the chat's agent's in a chat
  // through a shared connection its person's audience holds (core's
  // ungranted-reads.ts): every side effect of that agent waits for its
  // person to confirm it (`interactive`), and the confirmation is signed
  // again by core; through a personal connection, connect's call.ts
  // `connectionFor` refuses it. On their own Home it is what they pressed
  // there themself, through a connection of their own (core's
  // home-calls.ts). Whatever else signed one, connect takes nothing but a
  // read from it.
  const grantless = claims.origin.permissionId === null;
  const heldForPerson =
    claims.authority.subject.type === "agent" &&
    claims.authority.mode === "interactive" &&
    (claims.origin.context.type === "chat" ||
      claims.origin.context.type === "home");
  if (!matches || (grantless && !claims.readOnly && !heldForPerson)) {
    throw invalid("scope");
  }
  return claims;
};

// Only a search, or one page opened, in the actor's personal workspace. The
// tenant is fixed by the gateway binding and its signing key. Never sign raw
// query text or an address.
const webContext = "grasp-os connect.web v2\n";
// A page may have to run its own code before it has any text.
const webLifetimeMs = { "web.search": 10_000, "web.open": 30_000 } as const;
export const webQueryMaxLength = 500;
export const webQueriesMax = 3;
export const webFreshnessValues = ["day", "week", "month"] as const;
export const webFreshnessSchema = z.enum(webFreshnessValues);
export type WebFreshness = z.infer<typeof webFreshnessSchema>;

const webQuerySchema = z.string().min(1).max(webQueryMaxLength).regex(/\S/u);

const webRequestSchema = z.strictObject({
  actor: identifierSchema,
  agentId: identifierSchema,
  workspace: identifierSchema,
  chat: identifierSchema,
  policyRevision: identifierSchema,
  grant: z.string().min(1),
});

export const webSearchRequestSchema = webRequestSchema.extend({
  queries: z
    .array(webQuerySchema)
    .min(1)
    .max(webQueriesMax)
    .refine(
      (queries) =>
        new Set(queries.map((query) => query.trim().toLowerCase())).size ===
        queries.length,
      "Duplicate queries"
    ),
  freshness: webFreshnessSchema.optional(),
});
export type WebSearchRequest = z.infer<typeof webSearchRequestSchema>;

export const webUrlMaxLength = 2048;
export const webOpenRequestSchema = webRequestSchema.extend({
  url: z.string().min(1).max(webUrlMaxLength),
});
export type WebOpenRequest = z.infer<typeof webOpenRequestSchema>;

type WebInput = Omit<WebSearchRequest, "grant"> | Omit<WebOpenRequest, "grant">;
const webScope = async (input: WebInput) => {
  const { actor, agentId, workspace, chat, policyRevision } = input;
  const [operation, asked] =
    "url" in input
      ? (["web.open", { url: input.url }] as const)
      : ([
          "web.search",
          {
            queries: input.queries,
            ...(input.freshness === undefined
              ? {}
              : { freshness: input.freshness }),
          },
        ] as const);
  return {
    aud: "connect.web",
    operation,
    actor,
    agentId,
    workspace,
    chat,
    policyRevision,
    digest: await sha256Hex(JSON.stringify(asked)),
  };
};
export const signWebGrant = async (
  secret: string,
  input: WebInput,
  now = Date.now()
): Promise<string> => {
  const scope = await webScope(input);
  const until = now + webLifetimeMs[scope.operation];
  const claims = {
    ...scope,
    requestId: crypto.randomUUID(),
    expiresAt: until,
    deadline: until,
  };
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const mac = await crypto.subtle.sign(
    "HMAC",
    await macKey(secret, "sign"),
    macInput(payload, webContext)
  );
  return `${payload}.${toBase64Url(new Uint8Array(mac))}`;
};

export const verifyWebGrant = async (
  keys: readonly string[],
  input: WebSearchRequest | WebOpenRequest
) => {
  const expected = await webScope(input);
  const parsed = z
    .strictObject({
      aud: z.literal(expected.aud),
      operation: z.literal(expected.operation),
      actor: identifierSchema,
      agentId: identifierSchema,
      workspace: identifierSchema,
      chat: identifierSchema,
      policyRevision: identifierSchema,
      digest: z.literal(expected.digest),
      requestId: z.uuid(),
      expiresAt: z.int(),
      deadline: z.int(),
    })
    .safeParse(await readPayload(keys, input.grant, webContext));
  if (!parsed.success) {
    throw invalid("malformed");
  }
  const claims = parsed.data;
  if (
    claims.actor !== input.actor ||
    claims.agentId !== input.agentId ||
    claims.workspace !== input.workspace ||
    claims.chat !== input.chat ||
    claims.workspace !== `person:${claims.actor}` ||
    claims.policyRevision !== input.policyRevision
  ) {
    throw invalid("scope");
  }
  const now = Date.now();
  if (
    claims.expiresAt <= now ||
    claims.expiresAt >
      now + webLifetimeMs[expected.operation] + capabilityClockSkewMs ||
    claims.deadline > claims.expiresAt ||
    claims.deadline <= now
  ) {
    throw invalid("expired");
  }
  return claims;
};

// The address of the icon of a page a search found, signed by core as the
// search answers, so connect fetches only an icon a search named and never
// one a browser or a model asks for. It names a public picture, not a
// person, and an old chat still draws its sources: it has no end but the
// signing key's.
const webIconContext = "grasp-os connect.web-icon v1\n";
export const webIconUrlMaxLength = 512;
const webIconClaims = z.strictObject({
  aud: z.literal("connect.web-icon"),
  url: z.string().max(webIconUrlMaxLength),
});

export const signWebIcon = async (
  secret: string,
  url: string
): Promise<string> => {
  const claims = webIconClaims.parse({ aud: "connect.web-icon", url });
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const mac = await crypto.subtle.sign(
    "HMAC",
    await macKey(secret, "sign"),
    macInput(payload, webIconContext)
  );
  return `${payload}.${toBase64Url(new Uint8Array(mac))}`;
};

/** The icon's address, if core signed it; throws `capability.invalid` otherwise. */
export const verifyWebIcon = async (
  keys: readonly string[],
  token: unknown
): Promise<string> => {
  const parsed = webIconClaims.safeParse(
    await readPayload(keys, token, webIconContext)
  );
  if (!parsed.success) {
    throw invalid("malformed");
  }
  return parsed.data.url;
};

// The model grant: core's capability for one provider request of a model
// call, which connect makes with a credential it holds (connect's
// model-transport.ts). Core signs it only once the model gateway decided the
// call (core's models.ts), for exactly that request: the credential (the
// organization's, Grasp's or a person's exact revision), the provider, host,
// request's ID and the hash of its body. Made with the same key and scheme as a capability, under a
// context of its own, so one never passes for the other. A grant isn't
// kept as used: within its few seconds it could be sent again, but only
// with the very body core signed for, to the same host on the same
// credential, and only by someone who read it out of core or connect,
// which hold the signing key anyway.

/** Keeps a model grant's MAC from ever passing for a capability's. */
const modelGrantContext = "grasp-os model grant v1\n";

/**
 * The longest a model request may stream, as its grant bounds it: a
 * listening's realtime socket (core's models.ts, `listen`), open for up to
 * an hour, is the longest. A text call's grant ends at its own deadline,
 * 15 minutes at most, well before.
 */
export const modelGrantMaxStreamMs = 61 * 60_000;

/** What a model grant says. Unknown fields make it invalid. */
const providerGrant = z.strictObject({
  v: z.literal(1),
  aud: z.literal("connect.model"),
  jti: z.uuid(),
  /** Issued and expires (the start of the request), in ms since the epoch. */
  iat: z.int().nonnegative(),
  exp: z.int().nonnegative(),
  /** When connect cuts the request off, its stream too: the call's deadline. */
  notAfter: z.int().nonnegative(),
  /** Whose key: Grasp's for platform features (extended below for saved org/personal keys). */
  credential: z.literal("platform"),
  provider: aiProviderIdSchema,
  /** The host the request goes to, lowercase. */
  host: z.string().min(1).max(253),
  /** The gateway's ID for the request, for connect's log. */
  request: z.uuid(),
  /**
   * The SHA-256 of the request's body, hex: connect sends only the body
   * core signed for, so a grant taken elsewhere can't carry another
   * request to the provider within its few seconds.
   */
  body: z.string().regex(/^[\da-f]{64}$/u),
  /**
   * The request's method where it isn't POST: the GET that asks for an
   * agent's conversation token, whose body is empty. Absent for every
   * other request, which is a POST.
   */
  method: z.literal("GET").optional(),
});
export const modelGrantClaimsSchema = z.union([
  providerGrant,
  providerGrant.extend({
    credential: z.literal("organization"),
    provider: organizationProviderIdSchema,
    keyId: aiKeyIdSchema,
    revision: aiKeyRevisionSchema,
  }),
  providerGrant.extend({
    credential: z.literal("personal"),
    provider: organizationProviderIdSchema,
    userId: identifierSchema,
    keyId: aiKeyIdSchema,
    revision: aiKeyRevisionSchema,
  }),
]);
export type ModelGrantClaims = z.infer<typeof modelGrantClaimsSchema>;

/** What core signs a model grant for. */
export type ModelGrantScope = Pick<
  ModelGrantClaims,
  | "credential"
  | "provider"
  | "host"
  | "request"
  | "notAfter"
  | "body"
  | "method"
> & { userId?: string; keyId?: string; revision?: string };

/** Makes the grant for one provider request, valid to start for {@link capabilityTtlMs}. */
export const signModelGrant = async (
  secret: string,
  scope: ModelGrantScope,
  now: number = Date.now()
): Promise<string> => {
  const claims = modelGrantClaimsSchema.parse({
    v: 1,
    aud: "connect.model",
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + capabilityTtlMs,
    notAfter: Math.min(scope.notAfter, now + modelGrantMaxStreamMs),
    credential: scope.credential,
    ...(scope.userId === undefined ? {} : { userId: scope.userId }),
    ...(scope.keyId === undefined ? {} : { keyId: scope.keyId }),
    ...(scope.revision === undefined ? {} : { revision: scope.revision }),
    provider: scope.provider,
    host: scope.host.toLowerCase(),
    request: scope.request,
    body: scope.body,
    ...(scope.method === undefined ? {} : { method: scope.method }),
  });
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const mac = await crypto.subtle.sign(
    "HMAC",
    await macKey(secret, "sign"),
    macInput(payload, modelGrantContext)
  );
  return `${payload}.${toBase64Url(new Uint8Array(mac))}`;
};

/**
 * Checks a model grant: made with one of `secrets`, for connect's model
 * requests, and still valid to start. Returns what it says, which connect
 * then holds the request to (its credential, provider and host); throws
 * `capability.invalid` otherwise.
 */
export const verifyModelGrant = async (
  secrets: readonly string[],
  token: unknown,
  now: number = Date.now()
): Promise<ModelGrantClaims> => {
  const parsed = modelGrantClaimsSchema.safeParse(
    await readPayload(secrets, token, modelGrantContext)
  );
  if (!parsed.success) {
    throw invalid("malformed");
  }
  const claims = parsed.data;
  const live =
    claims.iat <= now + capabilityClockSkewMs &&
    now < claims.exp &&
    claims.exp - claims.iat <= capabilityMaxTtlMs &&
    claims.notAfter - claims.iat <= modelGrantMaxStreamMs;
  if (!live) {
    throw invalid("expired");
  }
  return claims;
};
