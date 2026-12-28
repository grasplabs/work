import type { sso } from "@better-auth/sso";
import type { AuditEntry } from "@grasp-os/shared/audit";
import { actorOf } from "@grasp-os/shared/audit";
import type { SignInConfig } from "@grasp-os/shared/deployment-config";
import { fromBase64Url } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  staffListTeamRefusals,
  teamNameKey,
} from "@grasp-os/shared/onboarding";
import { ac, roles } from "@grasp-os/shared/roles";
import type { Role, guestRole } from "@grasp-os/shared/roles";
import { routerClientIpHeader } from "@grasp-os/shared/router";
import { accountPickerPrompt } from "@grasp-os/shared/sign-in";
import type { SignInRefusal } from "@grasp-os/shared/sign-in";
import type { AuthContext } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { admin } from "better-auth/plugins/admin";
import { emailOTP } from "better-auth/plugins/email-otp";
import { organization } from "better-auth/plugins/organization";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { keepAuditEvent } from "../audit/outbox.ts";
import { keepSignInAddress } from "../brain/source-readers.ts";
import {
  accounts,
  invitations,
  members,
  organizations,
  sessions,
  ssoProviders,
  teamMembers,
  teams,
  users,
  verifications,
} from "../db/core/schema.ts";
import { pinTeamMember, placeMember } from "../directory/teams.ts";
import { directoryKinds, tieSignedIn } from "../directory/ties.ts";
import { mayComeIn, memberMayBeIn } from "../onboarding/gate.ts";
import { onboardingStore } from "../onboarding/store-stub.ts";
import { namedOnListUnmade } from "../organization/staff-list-teams.ts";
import {
  teamAccessMayHaveDropped,
  teamGone,
  tellKept,
} from "../permissions/access-revocations.ts";
import { identityChanged } from "../rpc/identity-changes.ts";
import { checkClaims } from "./claims.ts";
import {
  devIdpOrigin,
  directoryProviderId,
  oidcProviders,
  providerIds,
  signInConfig,
  signInProviders,
} from "./config.ts";
import type { OidcProvider } from "./config.ts";
import { isErasedEmail, isErasedSubject, subjectsOf } from "./erased-people.ts";
import { graspSystem, guestSource } from "./grasp-system.ts";
import type { Join } from "./grasp-system.ts";
import {
  guestAddress,
  guestCodeDigits,
  guestCodeLifetimeS,
  guestCodeTries,
  guestSignInPath,
  isGuestNow,
  mailGuestCode,
} from "./guest-codes.ts";
import {
  adoptDirectoryMember,
  ensureMember,
  openInvitation,
} from "./joining.ts";
import {
  activeMember,
  mayNotAct,
  notBanned,
  organizationId,
} from "./membership-sql.ts";
import { staffAccessOn } from "./staff-access.ts";

/** Better Auth's routes, under core's API. */
export const authBasePath = "/api/auth";

const hour = 60 * 60 * 1000;
/**
 * How long each kind of session lasts, set as it starts (`startSession`),
 * and never extended: people sign in again, which checks them again (an
 * offboarded person keeps access for at most this long without a
 * revocation). Members, and someone in for their interview alone, sign in
 * with their IdP; staff end sooner, after a working day; a guest signs in
 * with a code mailed to them (guest-codes.ts).
 */
const sessionLifetimeMs = {
  member: 12 * hour,
  interview: 12 * hour,
  staff: 8 * hour,
  guest: 24 * hour,
} as const;

/**
 * Better Auth's own session lifetime, which its cookie keeps: the longest
 * kind's, so none is cut short by its cookie.
 */
const longestSessionMs = Math.max(...Object.values(sessionLifetimeMs));

/** When a session of `kind` starting now ends. */
const endOf = (kind: keyof typeof sessionLifetimeMs): Date =>
  new Date(Date.now() + sessionLifetimeMs[kind]);

const schema = {
  users,
  sessions,
  accounts,
  verifications,
  organizations,
  members,
  invitations,
  teams,
  teamMembers,
  ssoProviders,
};

/** Better Auth's log lines, message only: arguments can hold tokens or claims. */
const authLogger = {
  level: "warn" as const,
  log: (level: "debug" | "info" | "warn" | "error", message: string) => {
    log[level === "error" ? "error" : "warn"]("auth", { message });
  },
};

/** Whether `userId` is banned (`notBanned`): removed, or suspended by the directory. */
const isBanned = async (env: Env, userId: string): Promise<boolean> => {
  const row = await drizzle(env.DB).get<{ free: number }>(
    sql`SELECT ${notBanned(userId)} AS free`
  );
  return row.free === 0;
};

/**
 * Records a change Better Auth has made. Better Auth commits the change
 * itself, so its event can't join the change's batch; a failed request
 * wouldn't undo the change, so recording it never fails the request.
 */
const record = async (env: Env, entry: AuditEntry): Promise<void> => {
  await keepAuditEvent(env, drizzle(env.DB), entry);
};

/** `userId`'s address, as their sign-in gave it. */
const emailOf = async (
  env: Env,
  userId: string
): Promise<string | undefined> => {
  const [user] = await drizzle(env.DB)
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId));
  return user?.email;
};

/**
 * Whether an admin's open invitation makes `email` an admin as they join:
 * they come in while the gate is closed as the admin they are about to
 * be, so an admin can bring another in for the onboarding.
 */
const invitedAsAdmin = async (
  env: Env,
  email: string | undefined
): Promise<boolean> => {
  if (email === undefined) {
    return false;
  }
  const invitation = await openInvitation(env, email.toLowerCase(), Date.now());
  return invitation?.role === "admin";
};

/**
 * Whether the directory made whoever Entra names by the object id `oid` a
 * member, and they are an admin now: someone an admin promoted before
 * they ever signed in. Their user still holds the directory's placeholder
 * address until their first sign-in adopts it (`adoptDirectoryMember`),
 * so their verified email finds no admin; their object id does.
 */
const directoryAdmin = async (
  env: Env,
  oid: string | null | undefined
): Promise<boolean> => {
  if (oid === null || oid === undefined || oid === "") {
    return false;
  }
  const [held] = await drizzle(env.DB)
    .select({ userId: accounts.userId })
    .from(accounts)
    .where(
      and(
        eq(accounts.providerId, directoryProviderId),
        sql`lower(${accounts.oid}) = lower(${oid})`,
        activeMember(env, accounts.userId, ["admin"])
      )
    )
    .limit(1);
  return held !== undefined;
};

/** The Entra object id `userId` signed in with, if they did. */
const entraOidOf = async (env: Env, userId: string): Promise<string | null> => {
  const [account] = await drizzle(env.DB)
    .select({ oid: accounts.oid })
    .from(accounts)
    .where(
      and(
        eq(accounts.userId, userId),
        eq(accounts.providerId, providerIds.entra)
      )
    )
    .limit(1);
  return account?.oid ?? null;
};

/**
 * Whether the gate lets `userId` in: checked again as their session is
 * made, beside the check of their claims (`validateUserInfo`).
 */
const gateLetsIn = async (
  env: Env,
  config: SignInConfig,
  userId: string
): Promise<boolean> => {
  const email = await emailOf(env, userId);
  return (
    (await mayComeIn(env, config, email)) ||
    (await invitedAsAdmin(env, email)) ||
    (await directoryAdmin(env, await entraOidOf(env, userId)))
  );
};

/**
 * Whether `email`, verified by the company's sign-in, opens someone's
 * interview link while the gate is closed (GRA-1790, the store's
 * `interviewInvites`). Fails closed: an onboarding that can't be asked
 * lets nobody in for an interview.
 */
const interviewInvites = async (
  env: Env,
  email: string | undefined
): Promise<boolean> => {
  if (email === undefined) {
    return false;
  }
  try {
    return await onboardingStore(env).interviewInvites(email);
  } catch (error) {
    log.error("auth.interview_check_failed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return false;
  }
};

/** A claim of an IdP's verified profile, if it is a string. */
const claimOf = (
  profile: Record<string, unknown> | undefined,
  claim: string
): string | null => {
  const value = profile?.[claim];
  return typeof value === "string" ? value : null;
};

/**
 * Whether a sign-in through `provider`, with the verified `profile` and
 * `email` it brings, is someone erased: by the address that was theirs, or
 * by the subject or Entra object id their account had, as the account it
 * would make names them (`subjectsOf`: the SSO plugin keys an account by
 * the ID token's `sub`).
 */
const isErasedSignIn = async (
  env: Env,
  provider: string | undefined,
  email: unknown,
  profile: Record<string, unknown> | undefined
): Promise<boolean> => {
  if (typeof email === "string" && (await isErasedEmail(env, email))) {
    return true;
  }
  const sub = claimOf(profile, "sub");
  if (provider === undefined || sub === null) {
    return false;
  }
  return await isErasedSubject(
    env,
    subjectsOf(
      { providerId: provider, accountId: sub, oid: claimOf(profile, "oid") },
      directoryProviderId
    )
  );
};

/**
 * Ties the directory's people their sign-in accounts name to the member
 * signing in (directory/people.ts, GRA-2056), by the daily read's own
 * rule. Their sign-in goes on whatever comes of it: the next read ties
 * them all the same.
 */
const tieAtSignIn = async (env: Env, userId: string): Promise<void> => {
  try {
    await tieSignedIn(env, userId);
    // And placed in the teams their departments fill, by the same rule.
    for (const kind of directoryKinds) {
      // oxlint-disable-next-line no-await-in-loop -- one provider at a time
      await tellKept(env, await placeMember(env, kind, userId));
    }
  } catch (error) {
    log.error("directory.tie_failed", errorFields(error));
  }
};

/**
 * Why someone whose ID token passed its checks may not come in now:
 * Grasp's staff while the organization keeps them out (staff-access.ts);
 * anyone else while the company is onboarding, but for its admins (and
 * whoever an admin invited as one) and those an interview link went to,
 * for their interview alone (onboarding/gate.ts). Before any user or
 * membership is made.
 */
const comingInRefusal = async (
  env: Env,
  config: SignInConfig,
  provider: string,
  email: string | undefined,
  oid: string | undefined
): Promise<SignInRefusal | undefined> => {
  if (provider === providerIds.staff) {
    return (await staffAccessOn(env)) ? undefined : "staff_access_off";
  }
  const mayCome =
    (await mayComeIn(env, config, email)) ||
    (await invitedAsAdmin(env, email)) ||
    (provider === providerIds.entra && (await directoryAdmin(env, oid))) ||
    (await interviewInvites(env, email));
  return mayCome ? undefined : "not_open_yet";
};

/**
 * The session a sign-in through `providerId` gets, or `false` for none.
 * Staff sessions are marked and cut short; everyone else's opens in the
 * deployment's organization, as a member.
 */
const startSession = async <T extends { expiresAt: Date; userId: string }>(
  env: Env,
  config: SignInConfig,
  session: T,
  providerId: string | undefined,
  path: string | undefined,
  join: Join
) => {
  if (path === guestSignInPath) {
    // A guest, by a code mailed to them (guest-codes.ts): only someone who
    // is a guest now, and only while the gate lets the company's own
    // people in. They join nothing, and reach nothing of the company
    // (identity.ts `sessionIdentity`, the `/organization/` hook).
    return (await isGuestNow(env, session.userId)) &&
      (await gateLetsIn(env, config, session.userId))
      ? {
          data: {
            ...session,
            staff: false,
            interview: false,
            guest: true,
            expiresAt: endOf("guest"),
          },
        }
      : false;
  }
  if (providerId === providerIds.staff && config.staff) {
    // Only while the organization lets Grasp's staff in (staff-access.ts),
    // checked again here after the claims were.
    return (await staffAccessOn(env))
      ? {
          data: {
            ...session,
            staff: true,
            expiresAt: endOf("staff"),
          },
        }
      : false;
  }
  const fromClient =
    providerId === providerIds.entra || providerId === providerIds.google;
  if (!fromClient) {
    // Sessions come only from an SSO callback.
    return false;
  }
  if (await gateLetsIn(env, config, session.userId)) {
    // Someone the directory made a member before they ever signed in is
    // that member from their first Microsoft sign-in on, by the object id
    // their verified ID token names; an interview of theirs goes with them
    // (the store's `accountMoved`).
    const userId =
      providerId === providerIds.entra
        ? await adoptDirectoryMember(env, session.userId, async (from, to) => {
            await onboardingStore(env).accountMoved(from, to);
          })
        : session.userId;
    // For members.
    if (!(await ensureMember(env, config, userId, join))) {
      return false;
    }
    // Asked again of the member they now are: an invitation that let them
    // in as an admin may have been withdrawn before they joined, and they
    // joined as a user, whom a closed gate keeps out.
    if (!(await memberMayBeIn(env, config, userId))) {
      return false;
    }
    await tieAtSignIn(env, userId);
    return {
      data: {
        ...session,
        userId,
        staff: false,
        interview: false,
        activeOrganizationId: organizationId,
        expiresAt: endOf("member"),
      },
    };
  }
  // The gate is closed to them: a session for their own interview alone,
  // if a link of one went to their address (GRA-1790). They join nothing:
  // no membership is made, a member the directory made is not adopted (and
  // nothing of it reaches the company's audit log), and the session reaches
  // no route but the interview's (identity.ts `sessionIdentity`, the
  // `/organization/` hook). Nobody an admin removed comes in for one either.
  const { userId } = session;
  return (await interviewInvites(env, await emailOf(env, userId))) &&
    !(await mayNotAct(env, userId))
    ? {
        data: {
          ...session,
          userId,
          staff: false,
          interview: true,
          expiresAt: endOf("interview"),
        },
      }
    : false;
};

const idTokenClaimsSchema = z.looseObject({
  oid: z.string().optional(),
  email: z.string().optional(),
  email_verified: z.boolean().optional(),
  tid: z.string().optional(),
  hd: z.string().optional(),
});

/** The claims of an ID token the SSO plugin verified in this request, as far as core keeps them. */
const claimsOf = (idToken: unknown): z.infer<typeof idTokenClaimsSchema> => {
  const payload = typeof idToken === "string" ? idToken.split(".")[1] : "";
  if (payload === undefined || payload === "") {
    return {};
  }
  try {
    const json = new TextDecoder().decode(fromBase64Url(payload));
    return idTokenClaimsSchema.parse(JSON.parse(json));
  } catch {
    return {};
  }
};

/**
 * What a sign-in keeps of its verified ID token: the Entra object ID
 * (`oid`); the address only where the provider marks it verified
 * (`email_verified`, as Google's tokens do; a Google sign-in is refused
 * without it, claims.ts), which an item's reader list may name its
 * account by (brain/source-readers.ts); and the tenant the token was checked
 * against (claims.ts), Entra's `tid` or Google's `hd`, which that account
 * counts in only while the sign-in config names it. Entra's `email` is
 * never verified, so none of Entra's is kept.
 */
const keptClaimsOf = (
  idToken: unknown
): {
  oid: string | null;
  verifiedEmail: string | null;
  verifiedEmailAt: Date | null;
  verifiedTenant: string | null;
} => {
  const claims = claimsOf(idToken);
  const verifiedEmail =
    claims.email_verified === true ? (claims.email ?? null) : null;
  return {
    oid: claims.oid ?? null,
    verifiedEmail,
    verifiedEmailAt: verifiedEmail === null ? null : new Date(),
    verifiedTenant: claims.tid ?? claims.hd ?? null,
  };
};

/** Keeps the address a sign-in proved, if any (brain/source-readers.ts). */
const keepSignInAddressOf = async (
  env: Env,
  account: Record<string, unknown>
): Promise<void> => {
  const { userId, verifiedEmail } = account;
  if (typeof userId === "string" && typeof verifiedEmail === "string") {
    await keepSignInAddress(env, userId, verifiedEmail);
  }
};

/**
 * What is kept of an account from a sign-in: no IdP tokens (core never
 * holds provider tokens, R1), only the Entra object id and a verified
 * address taken from the ID token before it is dropped (`keptClaimsOf`).
 */
const withoutTokens = <T extends Record<string, unknown>>(account: T) => ({
  data: {
    ...account,
    ...(account.idToken === undefined ? {} : keptClaimsOf(account.idToken)),
    accessToken: null,
    refreshToken: null,
    idToken: null,
  },
});

/** The ids a member or team change names; nothing else is recorded. */
const changeSchema = z.looseObject({
  teamId: z.string().optional(),
  userId: z.string().optional(),
});
const returnedSchema = z.looseObject({ id: z.string().optional() });

type Change = z.infer<typeof changeSchema>;
type Returned = z.infer<typeof returnedSchema>;

/**
 * The team changes that are audited (R16): what each records, from the
 * request and what the route returned. Identifiers only.
 */
const auditedChanges: Record<
  string,
  (
    change: Change,
    returned: Returned
  ) => Pick<AuditEntry, "action" | "target" | "detail">
> = {
  "/organization/create-team": (_change, returned) => ({
    action: "team.created",
    target: { type: "team", id: returned.id ?? "unknown" },
  }),
  "/organization/update-team": (change) => ({
    action: "team.updated",
    target: { type: "team", id: change.teamId ?? "unknown" },
  }),
  "/organization/remove-team": (change) => ({
    action: "team.deleted",
    target: { type: "team", id: change.teamId ?? "unknown" },
  }),
  // A hand add or removal pins the pair (`pinTeamMember`): the directory's
  // read leaves it as the admin set it until an admin lets it.
  "/organization/add-team-member": (change) => ({
    action: "team.member.added",
    target: { type: "team", id: change.teamId ?? "unknown" },
    detail: { userId: change.userId ?? null, pinned: "in" },
  }),
  "/organization/remove-team-member": (change) => ({
    action: "team.member.removed",
    target: { type: "team", id: change.teamId ?? "unknown" },
    detail: { userId: change.userId ?? null, pinned: "out" },
  }),
};

/**
 * Better Auth's SSO plugin, loaded the first time an Auth is made: it
 * brings SAML and XML parsing, which would cost every isolate's startup
 * (Cloudflare caps the CPU a Worker's startup may use) though most
 * requests never sign anyone in.
 */
const loadSso = async (): Promise<typeof sso> => {
  const { sso: plugin } = await import("@better-auth/sso");
  return plugin;
};

/**
 * Refuses a team made or renamed in Settings › Members under a name the
 * staff list gives a team it hasn't made yet (GRA-2055): the confirm keeps
 * the list's team by its id, so it would be a second of the name.
 */
const refuseNameOnListUnmade = async (env: Env, name: string) => {
  if (await namedOnListUnmade(env, name)) {
    throw new APIError("CONFLICT", {
      code: staffListTeamRefusals.notMadeYet,
      message:
        "A team on the staff list has this name. It appears here once the staff list is confirmed.",
    });
  }
};

/**
 * Why a user Better Auth would make some other way than an SSO sign-in
 * may not be made: none for a guest's, made by `graspSystem.inviteGuest`
 * alone (no route), once organization/guest-members.ts checked the address.
 */
const methodRefusal = (method: string): SignInRefusal | undefined =>
  method === guestSource ? undefined : "method_not_allowed";

/** The code a sign-in is refused with while the gate is closed to all. */
export const notOpenYet = "not_open_yet";

/** Better Auth's route that starts a sign-in at an IdP. */
const ssoStartPath = "/sign-in/sso";

/**
 * What a sign-in's start may add to the IdP's authorization request: the
 * IdP's account picker (`accountPickerPrompt`) alone, or nothing, and
 * never scopes of its own, which the plugin would ask for in place of the
 * configured ones. The rest of the body is the plugin's to check.
 */
const startAddsSchema = z.object({
  additionalParams: z
    .strictObject({ prompt: z.literal(accountPickerPrompt) })
    .optional(),
  scopes: z.never().optional(),
});

/**
 * Refuses a sign-in's start (`ssoStartPath`) that asks the IdP for
 * anything but its account picker, before the plugin builds the IdP's
 * address. The sign-in page asks for the picker on the attempt after a
 * refused one (apps/web core/core.ts `signInAddress`), so the person can choose
 * another account than the one the IdP's own session would sign in again.
 * How it could fail, and what holds it:
 * - The request's `additionalParams` as an injection point: the plugin
 *   copies them onto the IdP's address as they come, and the browser
 *   writes them. Only `prompt=select_account` passes, as that one key
 *   with that one value: no other prompt, no other parameter.
 * - The request's `scopes`, which the plugin asks the IdP for in place
 *   of the configured `openid email profile`: refused whenever sent. A
 *   login hint (`loginHint`) still passes, as the plugin sends it: it
 *   only fills in the IdP's address field.
 * - A silent sign-in forced from a page or link (`prompt=none`): refused
 *   here, and by the sign-in broker for a Grasp-hosted deployment
 *   (apps/router sign-in-broker.ts). A link can't start a sign-in at all:
 *   the start is a JSON POST from the page's own origin (Better Auth's
 *   origin check), and a crafted `?error=` on the sign-in page only adds
 *   the picker, one step more at the IdP, never one fewer.
 * - The IdP's or Grasp's checks skipped: the picker adds a page at the
 *   IdP and changes nothing it checks; the token comes back to the same
 *   callback, through the same state, PKCE and claim checks
 *   (`validateUserInfo`), which this leaves as they are. The plugin itself
 *   refuses `additionalParams` that would replace its state, PKCE,
 *   nonce, scope or redirect URI.
 */
const refuseUnlessPickerAlone = (body: unknown): void => {
  if (!startAddsSchema.safeParse(body).success) {
    throw new APIError("BAD_REQUEST", {
      message:
        "A sign-in may ask the identity provider for its account picker alone, and for no scopes of its own.",
    });
  }
};

/** What signing in with a code sends: the address it is for. */
const codeSignInSchema = z.looseObject({ email: z.string() });

/**
 * Refuses a sign-in with a code (`guestSignInPath`) before the plugin
 * reads or spends anything: while the gate keeps the company's own people
 * out, for everyone alike; then for any address that isn't a guest's now,
 * exactly as a wrong code is refused, so it says nothing of who is one:
 * after the same reads a wrong code costs (the newest code's row, then
 * spending it), against a row nobody but a guest ever has. Every refusal
 * of the route answers alike besides (routes.ts). Members never sign in
 * with a code, and the plugin never strips an unverified member's
 * accounts (it does so for an address it signs in that isn't verified
 * yet).
 */
const refuseUnlessGuest = async (
  env: Env,
  config: SignInConfig,
  body: unknown,
  codes: ReturnType<typeof emailOTP>,
  rows: Pick<
    AuthContext["internalAdapter"],
    "findVerificationValue" | "consumeVerificationValue"
  >
): Promise<void> => {
  if (!(await mayComeIn(env, config))) {
    throw new APIError("FORBIDDEN", {
      code: notOpenYet,
      message: "Grasp isn't open yet.",
    });
  }
  const asked = codeSignInSchema.safeParse(body);
  if (!(asked.success && (await guestAddress(env, asked.data.email)))) {
    const row = `sign-in-otp-${asked.data?.email.toLowerCase() ?? ""}`;
    await rows.findVerificationValue(row);
    await rows.consumeVerificationValue(row);
    throw APIError.from("BAD_REQUEST", codes.$ERROR_CODES.INVALID_OTP);
  }
};

/** Who is in team `teamId` now. */
const teamMemberIds = async (env: Env, teamId: string): Promise<string[]> => {
  const rows = await drizzle(env.DB)
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(eq(teamMembers.teamId, teamId));
  return rows.map(({ userId }) => userId);
};

const createAuth = (
  env: Env,
  config: SignInConfig,
  providers: OidcProvider[],
  ssoOf: typeof sso
) => {
  const db = drizzle(env.DB);
  /** Who was in each team being deleted, read before it goes (`beforeDeleteTeam`). */
  const leavingTeam = new Map<string, string[]>();
  // Guests' one way in (guest-codes.ts): never a member's, never a user
  // made. Codes are kept hashed, and mailed by core alone.
  const codes = emailOTP({
    otpLength: guestCodeDigits,
    expiresIn: guestCodeLifetimeS,
    allowedAttempts: guestCodeTries,
    storeOTP: "hashed",
    disableSignUp: true,
    sendVerificationOTP: async (data) => {
      await mailGuestCode(env, data);
    },
  });
  // Better Auth's own `addMember` joins people as they sign in
  // (`ensureMember`): the instance it is part of is made below, before
  // anyone can sign in.
  const library: {
    addMember?: (input: {
      body: {
        userId: string;
        organizationId: string;
        role: Role | typeof guestRole;
      };
    }) => Promise<{ id: string }>;
  } = {};
  const join: Join = async (userId, role) => {
    if (library.addMember === undefined) {
      throw new Error("Better Auth isn't made yet.");
    }
    const { id } = await library.addMember({
      body: { userId, organizationId, role },
    });
    return id;
  };
  const auth = betterAuth({
    appName: "Grasp",
    // The deployment's own address from its config, never the request's.
    baseURL: config.origin,
    basePath: authBasePath,
    // The SSO plugin calls no IdP on a private address unless it is
    // trusted: only a local stack's stand-in for Entra (config.ts) is.
    trustedOrigins: [devIdpOrigin(env, config)].filter(
      (origin) => origin !== undefined
    ),
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, {
      provider: "sqlite",
      usePlural: true,
      schema,
    }),
    // One door out (R13): nothing leaves core but the sign-in itself.
    telemetry: { enabled: false },
    logger: authLogger,
    // Better Auth keeps its counts per isolate, so its limits would limit
    // nothing across a deployment. Rate limits on sign-in belong at the
    // router, in front of every core.
    rateLimit: { enabled: false },
    session: {
      expiresIn: longestSessionMs / 1000,
      disableSessionRefresh: true,
      additionalFields: {
        staff: { type: "boolean", defaultValue: false, input: false },
        interview: { type: "boolean", defaultValue: false, input: false },
        guest: { type: "boolean", defaultValue: false, input: false },
      },
    },
    // Never link an IdP account to an existing user by email.
    account: {
      accountLinking: { enabled: false },
      additionalFields: {
        oid: { type: "string", required: false, input: false },
        verifiedEmail: { type: "string", required: false, input: false },
        verifiedEmailAt: { type: "date", required: false, input: false },
        verifiedTenant: { type: "string", required: false, input: false },
      },
    },
    advanced: {
      // The client's IP, kept on its session, comes from the router's header
      // alone, never `x-forwarded-for`. Trusted because nothing reaches
      // Better Auth without the router secret (entry.ts) and the router
      // replaces any copy the client sent. A local stack has no router, so
      // nothing sets it there and its sessions carry no client IP.
      ipAddress: { ipAddressHeaders: [routerClientIpHeader] },
      // Host-only cookies (`__Host-`): no Domain, so no other client's
      // hostname under the product domain can read or plant them.
      useSecureCookies: false,
      cookiePrefix: "__Host-grasp",
      defaultCookieAttributes: {
        secure: true,
        httpOnly: true,
        sameSite: "lax",
        path: "/",
      },
    },
    // Refused sign-ins land on the frontend with `?error=<code>`. What fails
    // otherwise (the database, a bug) is thrown on to core, which answers and
    // logs it with the request's id: Better Auth would print the whole error,
    // the statement's values with it, and answer nothing.
    onAPIError: { errorURL: "/", throw: true },
    user: {
      // Runs with the verified ID token's claims before a user or account
      // is created or linked, and again on every sign-in.
      validateUserInfo: async ({ user, source }) => {
        const provider = source.sso?.providerId;
        const refusal: SignInRefusal | undefined =
          source.method === "sso-oidc" && provider !== undefined
            ? (checkClaims(config, provider, source.sso?.profile ?? {}) ??
              (await comingInRefusal(
                env,
                config,
                provider,
                user.email,
                z.string().safeParse(source.sso?.profile?.oid).data
              )))
            : methodRefusal(source.method);
        if (refusal !== undefined) {
          log.warn("auth.refused", { provider, refusal });
          return { error: refusal };
        }
        // Someone erased (organization/erasure/person-erasure.ts), by the
        // address or an identity that was theirs: refused here, before Better
        // Auth writes a user, an account or an email for them, so nothing of
        // theirs is stored again. They are told what a removed person is,
        // nothing more.
        const erased = await isErasedSignIn(
          env,
          provider,
          user.email,
          source.sso?.profile
        );
        if (erased) {
          log.warn("auth.refused", { provider, refusal: "erased" });
        }
        return erased ? { error: "unable to create session" } : undefined;
      },
    },
    databaseHooks: {
      // Sign-in needs no IdP tokens after the claims are checked, so none
      // are kept: core never holds provider tokens (R1).
      // Better Auth's hooks must return promises, even with nothing to await.
      account: {
        create: {
          // oxlint-disable-next-line require-await
          before: async (account) => withoutTokens(account),
          after: async (account) => {
            await keepSignInAddressOf(env, account);
          },
        },
        update: {
          // oxlint-disable-next-line require-await
          before: async (account) => withoutTokens(account),
          after: async (account) => {
            await keepSignInAddressOf(env, account);
          },
        },
      },
      session: {
        create: {
          before: async (session, context) =>
            await startSession(
              env,
              config,
              session,
              context?.params?.providerId,
              context?.path,
              join
            ),
          after: async (session) => {
            if (session.staff === true) {
              await record(env, {
                actor: actorOf({ userId: session.userId, staff: true }),
                action: "staff.session.started",
                target: { type: "session", id: session.id },
                detail: { expiresAt: session.expiresAt.toISOString() },
              });
              return;
            }
            // The gate again, now the session is stored: one the gate
            // closed on after `startSession` looked is gone either way, by
            // this or by the close, which ends every stored session; and an
            // interview's that the gate opened on is gone, by this or by the
            // opening, which ends every interview's session, so they sign
            // in again as a member.
            const open = await gateLetsIn(env, config, session.userId);
            // And a guest's: one removed after `startSession` looked is
            // gone either way, by this or by the removal, which ends every
            // stored session of theirs.
            const noGuest =
              session.guest === true &&
              !(await isGuestNow(env, session.userId));
            // And anyone's banned after the admin plugin looked: gone
            // either way, by this or by the ban, which ends every stored
            // session of theirs (auth/bans.ts).
            if (
              (session.interview === true ? open : !open) ||
              noGuest ||
              (await isBanned(env, session.userId))
            ) {
              await drizzle(env.DB)
                .delete(sessions)
                .where(eq(sessions.id, session.id));
              return;
            }
            if (session.guest === true) {
              await record(env, {
                actor: actorOf({ userId: session.userId, staff: false }),
                action: "member.guest_signed_in",
                target: { type: "session", id: session.id },
              });
            }
          },
        },
        // Signing out (and any other session Better Auth ends): the open
        // connections of that person read their sessions again now, so
        // the tab signed out of closes in their other tabs too
        // (rpc/identity-changes.ts).
        delete: {
          // oxlint-disable-next-line require-await
          after: async (session) => {
            identityChanged(env, [session.userId]);
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (context) => {
        if (context.path === ssoStartPath) {
          refuseUnlessPickerAlone(context.body);
          return;
        }
        if (context.path === guestSignInPath) {
          await refuseUnlessGuest(
            env,
            config,
            context.body,
            codes,
            context.context.internalAdapter
          );
          return;
        }
        if (!context.path.startsWith("/organization/")) {
          return;
        }
        // A removed person's membership row may outlive the removal if
        // deleting it failed; the organization plugin would still trust it.
        // An interview's session reaches nothing of the organization, though
        // the directory may have made them a member already (GRA-1790).
        const caller = await getSessionFromCtx(context);
        if (
          caller &&
          (caller.session.interview === true ||
            (await mayNotAct(env, caller.user.id)))
        ) {
          throw new APIError("FORBIDDEN", { message: "Not a member." });
        }
      }),
      after: createAuthMiddleware(async (context) => {
        const describe = auditedChanges[context.path];
        const { returned } = context.context;
        if (describe === undefined || returned instanceof Error) {
          return;
        }
        const actor = await getSessionFromCtx(context);
        if (!actor) {
          return;
        }
        await record(env, {
          actor: actorOf({
            userId: actor.user.id,
            staff: actor.session.staff === true,
          }),
          ...describe(
            changeSchema.parse(context.body ?? {}),
            returnedSchema.safeParse(returned).data ?? {}
          ),
        });
      }),
    },
    plugins: [
      codes,
      // For its ban alone: its fields, and its refusal of every new
      // session of someone banned, which runs before `startSession`. None
      // of its routes is on (routes.ts); core writes its ban (auth/bans.ts).
      admin(),
      graspSystem(join),
      organization({
        // Its access control and roles (@grasp-os/shared/roles). Admin is
        // its creator role, which its last-owner checks read.
        ac,
        roles,
        creatorRole: "admin",
        // Everyone in the company may be a member: the plugin counts the
        // members against this on every `addMember`, 100 unless told.
        // It is also the row limit of its member lists.
        membershipLimit: Number.MAX_SAFE_INTEGER,
        allowUserToCreateOrganization: false,
        disableOrganizationDeletion: true,
        // An organization may have no teams at all: an admin deletes
        // the last one as any other (Settings › Members).
        teams: { enabled: true, allowRemovingAllTeams: true },
        // Leaving a team, or the team's deletion, can take a role in each
        // App shared with it away: their hosts tell the open pages to
        // look again (permissions/access-revocations.ts).
        organizationHooks: {
          // An admin's hand change of a membership, pinned ahead of Better
          // Auth's own write (directory/teams.ts): the directory's read
          // never undoes it. These two routes alone change a membership
          // by hand (routes.ts keeps the others off).
          beforeAddTeamMember: async ({ teamMember }) => {
            // Teams are the company's: a guest is never in one, nor is
            // anyone else who may not act (`mayAct`).
            if (await mayNotAct(env, teamMember.userId)) {
              throw new APIError("FORBIDDEN", { message: "Not a member." });
            }
            await pinTeamMember(
              env,
              teamMember.teamId,
              teamMember.userId,
              true
            );
          },
          beforeRemoveTeamMember: async ({ teamMember }) => {
            await pinTeamMember(
              env,
              teamMember.teamId,
              teamMember.userId,
              false
            );
          },
          // Their teams are part of who they are: their open connections
          // answer with the new ones from the next call
          // (rpc/identity-changes.ts).
          // oxlint-disable-next-line require-await
          afterAddTeamMember: async ({ teamMember }) => {
            identityChanged(env, [teamMember.userId]);
          },
          afterRemoveTeamMember: async ({ teamMember }) => {
            identityChanged(env, [teamMember.userId]);
            await teamAccessMayHaveDropped(
              env,
              teamMember.teamId,
              teamMember.userId
            );
          },
          afterDeleteTeam: async ({ team }) => {
            identityChanged(env, leavingTeam.get(team.id) ?? []);
            leavingTeam.delete(team.id);
            await teamGone(env, team.id);
            // Only a team deletion needs the Brain on the sign-in path.
            const { teamEventsDeleted } =
              await import("../brain/event-retention.ts");
            await teamEventsDeleted(env, team.id);
          },
          // The onboarding's staff list names these same teams (GRA-2055,
          // organization/staff-list-teams.ts), whose names change here alone: a
          // rename shows on the list at once. The rename is kept whatever comes
          // of that, so a failure is logged, not answered: the list's next
          // save takes the name from here again (`intoMembersTeams`). A
          // team on the list, saved or confirmed, is taken off there
          // first, so it never names one gone.
          afterUpdateTeam: async ({ team }) => {
            if (team === null) {
              return;
            }
            try {
              await onboardingStore(env).renameTeam(team.id, team.name);
            } catch (error) {
              log.error("onboarding.team_rename_unfollowed", {
                teamId: team.id,
                error: error instanceof Error ? error.name : "unknown",
              });
            }
          },
          beforeDeleteTeam: async ({ team }) => {
            if (await onboardingStore(env).listsTeam(team.id)) {
              throw new APIError("CONFLICT", {
                code: staffListTeamRefusals.onList,
                message: "The team is on the staff list.",
              });
            }
            // Its members' teams change with it: read before it goes,
            // told once it went (`afterDeleteTeam`, rpc/identity-changes.ts).
            leavingTeam.set(team.id, await teamMemberIds(env, team.id));
          },
          // A name the staff list gives a team it hasn't made yet stays its
          // own (GRA-2055, `refuseNameOnListUnmade`).
          beforeCreateTeam: async ({ team }) => {
            await refuseNameOnListUnmade(env, team.name);
          },
          // Renamed to it too: the same second team at the confirm.
          beforeUpdateTeam: async ({ team, updates }) => {
            if (
              updates.name !== undefined &&
              teamNameKey(updates.name) !== teamNameKey(team.name)
            ) {
              await refuseNameOnListUnmade(env, updates.name);
            }
          },
        },
      }),
      ssoOf({
        // Providers come only from deployment config, never from the
        // database: registering one in-product is off.
        defaultSSO: providers.map((provider) => ({
          providerId: provider.providerId,
          domain: config.domains[0] ?? "",
          oidcConfig: {
            issuer: provider.issuer,
            clientId: provider.clientId,
            clientSecret: provider.clientSecret,
            pkce: true,
            // The plugin's type requires it, but with every endpoint below
            // set it never fetches it.
            discoveryEndpoint: `${provider.issuer}/.well-known/openid-configuration`,
            authorizationEndpoint: provider.authorizationEndpoint,
            tokenEndpoint: provider.tokenEndpoint,
            jwksEndpoint: provider.jwksEndpoint,
            tokenEndpointAuthentication: "client_secret_post",
            scopes: ["openid", "email", "profile"],
          },
        })),
        providersLimit: 0,
        // Every provider, the broker included, sends people back to this
        // deployment's own `/sso/callback/<provider>`: the plugin's own
        // redirect URI, the one the broker holds each client to
        // (@grasp-os/shared/sign-in-broker, `brokerRedirectUri`).
      }),
    ],
  });
  library.addMember = auth.api.addMember;
  return auth;
};

export type Auth = ReturnType<typeof createAuth>;

/**
 * Better Auth instances by env, one per sign-in config, local IdP stand-in
 * and set of providers on offer: everything `createAuth` is made from
 * beside the env, so a config changed on the same env (tests change
 * `SIGN_IN` on the shared one) never meets an instance made for another.
 * Each is kept only once its setup settled (`$context`, which every call
 * of it awaits), so no request ever awaits a promise another request made:
 * a request cancelled during the setup leaves nothing behind, and the next
 * one makes its own.
 */
const auths = new WeakMap<Env, Map<string, Auth>>();

/**
 * Better Auth for this deployment, or `undefined` while sign-in isn't
 * configured. Fails closed: without the secret or the config nobody is
 * signed in.
 */
export const authFor = async (
  env: Env,
  config: SignInConfig | undefined
): Promise<Auth | undefined> => {
  if (!(config && env.BETTER_AUTH_SECRET)) {
    return undefined;
  }
  const key = JSON.stringify([
    config,
    devIdpOrigin(env, config) ?? null,
    signInProviders(env, config).map(({ providerId }) => providerId),
  ]);
  const byProviders = auths.get(env) ?? new Map<string, Auth>();
  auths.set(env, byProviders);
  const kept = byProviders.get(key);
  if (kept !== undefined) {
    return kept;
  }
  const auth = createAuth(
    env,
    config,
    await oidcProviders(env, config),
    await loadSso()
  );
  await auth.$context;
  byProviders.set(key, auth);
  return auth;
};

/**
 * Better Auth for a write the system makes (`graspSystem`, a guest's
 * invitation, a ban): never where sign-in isn't configured, where nobody
 * could have signed in to ask for one.
 */
export const systemAuth = async (env: Env): Promise<Auth> => {
  const auth = await authFor(env, signInConfig(env));
  if (auth === undefined) {
    throw new Error("Sign-in isn't configured.");
  }
  return auth;
};
