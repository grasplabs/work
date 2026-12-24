import { appsShareSiteWith } from "@grasp-os/shared/app-addresses";
import { actorOf } from "@grasp-os/shared/audit";
import { log } from "@grasp-os/shared/log";
import {
  billingChangeSchema,
  billingSettingsSchema,
  noBilling,
  orgSettingsErrors,
  staffAccessDefault,
  staffAccessSettingsSchema,
} from "@grasp-os/shared/org-settings";
import type {
  AppsAddressSettings,
  BillingChange,
  BillingSettings,
  OrgSettingsApi,
  SignInSettings,
  StaffAccessSettings,
  StaffAccessView,
} from "@grasp-os/shared/org-settings";
import { isAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, eq, not, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { z } from "zod";

import { appsOriginOf } from "./apps-origin.ts";
import { auditedBatch, outboxedIfChanged } from "./audit-outbox.ts";
import { activeMember, organizationId } from "./auth/auth.ts";
import { providerIds, signInConfig, signInProviders } from "./auth/config.ts";
import { adminReaches } from "./console-signed.ts";
import { orgSettings, sessions } from "./db/core/schema.ts";
import { identityChanged } from "./identity-changes.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import {
  staffAccessKind,
  staffAccessOn,
  staffAccessOnSql,
} from "./staff-access.ts";

// The organization's settings an admin keeps beside its name and time
// zone (@grasp-os/shared/org-settings): billing, and whether Grasp's staff may
// sign in (staff-access.ts), each a row in `org_settings`; and, read only,
// how people sign in, from the deployment's config. Its admins read and
// change them, Grasp staff included (whose every view and change is
// audited, staff-audit.ts), but for Grasp's staff access, which only the
// organization's own admins change: staff never decide whether they may
// be here. A change writes only while the admin still is one and the
// setting is as it was read, with its audit event in the same batch, naming
// the fields that changed, never their values (an address or an email is the
// client's business, not the log's).

/** A kind of setting: its row, how it is checked, and what it is until set. */
interface Kind<T> {
  key: "billing" | "member_teammates" | typeof staffAccessKind;
  schema: z.ZodType<T>;
  /** What a change of it may name: the whole of it, or some of its fields. */
  change: z.ZodType<Partial<T>>;
  fallback: T;
  unreadable?: T;
  invalid:
    | "org_settings.billing_invalid"
    | "org_settings.staff_access_invalid"
    | "org_settings.member_teammates_invalid";
}

const memberCreation: Kind<{ on: boolean }> = {
  key: "member_teammates",
  schema: staffAccessSettingsSchema,
  change: staffAccessSettingsSchema,
  fallback: { on: true },
  unreadable: { on: false },
  invalid: "org_settings.member_teammates_invalid",
};
const billing: Kind<BillingSettings> = {
  key: "billing",
  schema: billingSettingsSchema,
  change: billingChangeSchema,
  fallback: noBilling,
  invalid: "org_settings.billing_invalid",
};

const staffAccess: Kind<StaffAccessSettings> = {
  key: staffAccessKind,
  schema: staffAccessSettingsSchema,
  change: staffAccessSettingsSchema,
  fallback: staffAccessDefault,
  invalid: "org_settings.staff_access_invalid",
};

/**
 * A setting as stored, and its row's own text, checked again as it is
 * read: one that no longer parses (a rule tightened since it was saved)
 * reads as unset, and says so in the logs, rather than handing a page what
 * it can't show.
 */
const storedSetting = async <T>(
  env: Env,
  kind: Kind<T>
): Promise<{ text: string | undefined; setting: T }> => {
  const [row] = await drizzle(env.DB)
    .select({ value: orgSettings.value })
    .from(orgSettings)
    .where(eq(orgSettings.kind, kind.key));
  if (row === undefined) {
    return { text: undefined, setting: kind.fallback };
  }
  let value: unknown;
  try {
    value = JSON.parse(row.value);
  } catch {
    value = null;
  }
  const parsed = kind.schema.safeParse(value);
  if (!parsed.success) {
    log.warn("org_settings.unreadable", { kind: kind.key });
    return { text: row.value, setting: kind.unreadable ?? kind.fallback };
  }
  return { text: row.value, setting: parsed.data };
};

/** A setting as it is now. */
const readSetting = async <T>(env: Env, kind: Kind<T>): Promise<T> => {
  const { setting } = await storedSetting(env, kind);
  return setting;
};

/** Admins read the settings, Grasp staff included; nobody else does. */
const requireReader = (by: Identity): void => {
  if (!isAdmin(by.role)) {
    throw roleErrors.create("role.forbidden");
  }
};

/** The fields of `next` whose value differs from `before`'s, by name, comma-separated. */
const changedFields = (before: object, next: object): string => {
  const was = new Map(Object.entries(before));
  return Object.entries(next)
    .filter(
      ([field, value]) =>
        JSON.stringify(value) !== JSON.stringify(was.get(field))
    )
    .map(([field]) => field)
    .toSorted()
    .join(",");
};

/** Refuses `by` unless they are an admin still, now. */
const requireStillAdmin = async (env: Env, by: Identity): Promise<void> => {
  const still = await drizzle(env.DB).get<{ admin: number }>(
    sql`SELECT ${activeMember(env, by.userId, ["admin"])} AS admin`
  );
  if (still.admin !== 1) {
    throw roleErrors.create("role.forbidden");
  }
};

/**
 * Changes the fields of a setting that `input`, checked, names, while `by`
 * is an admin (Grasp's staff access: one of the organization's own): in one
 * batch, the write (only over the very setting the change was made to, and
 * while they still are an admin) and its audit event, recorded only when it
 * wrote. Another change that came first is read, and this one made over it.
 */
const saveSetting = async <T extends object>(
  env: Env,
  by: Identity,
  kind: Kind<T>,
  input: unknown
): Promise<T> => {
  if (!isAdmin(by.role) || (by.staff && kind.key === staffAccessKind)) {
    log.warn("org_settings.refused", { actor: by.userId, kind: kind.key });
    throw roleErrors.create("role.forbidden");
  }
  const parsed = kind.change.safeParse(input);
  if (!parsed.success) {
    throw orgSettingsErrors.create(kind.invalid);
  }
  const { text, setting: before } = await storedSetting(env, kind);
  const next = { ...before, ...parsed.data };
  const value = JSON.stringify(next);
  const fields = changedFields(before, next);
  if (value === text || (text === undefined && fields === "")) {
    await requireStillAdmin(env, by);
    return next;
  }
  const now = Date.now();
  const db = drizzle(env.DB);
  // A row only while the person is still an admin.
  const whileAdmin = db
    .select({
      kind: sql<string>`${kind.key}`.as("kind"),
      value: sql<string>`${value}`.as("value"),
      updatedAt: sql<Date>`${now}`.as("updated_at"),
    })
    .from(sql`(SELECT 1)`)
    .where(activeMember(env, by.userId, ["admin"]));
  const [written] = await auditedBatch(env, db, [
    db
      .insert(orgSettings)
      .select(whileAdmin)
      .onConflictDoUpdate({
        target: orgSettings.kind,
        set: { value, updatedAt: new Date(now) },
        // None was there as it was read: the one there now came first.
        setWhere: text === undefined ? sql`false` : eq(orgSettings.value, text),
      }),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: `org_settings.${kind.key}.updated`,
      target: { type: "organization", id: organizationId },
      detail: { fields },
    }),
  ]);
  if (written.meta.changes > 0) {
    return next;
  }
  // They stopped being an admin since their session was checked, or
  // another change came first.
  await requireStillAdmin(env, by);
  return await saveSetting(env, by, kind, input);
};

/**
 * Ends every staff session while Grasp's staff access is off, and tells
 * their connections (identity-changes.ts), so they are out at once rather
 * than at their next call. The switch itself is what keeps them out: a
 * staff session is nobody's while it is off (auth/identity.ts), so this
 * holds the condition in its own statement and needs no batch with it.
 */
const signStaffOut = async (env: Env): Promise<void> => {
  const ended = await drizzle(env.DB)
    .delete(sessions)
    .where(and(eq(sessions.staff, true), not(staffAccessOnSql)))
    .returning({ userId: sessions.userId });
  identityChanged(
    env,
    ended.map(({ userId }) => userId)
  );
};

/**
 * How people sign in, from the deployment's config (auth/config.ts): what
 * is set up, and which providers the sign-in page offers, by the same
 * rule it does (`signInProviders`), never a secret itself.
 */
const signInOf = (env: Env): SignInSettings => {
  const config = signInConfig(env);
  if (config === undefined) {
    return { configured: false, domains: [], providers: [] };
  }
  const onOffer = new Set(
    signInProviders(env, config).map(({ providerId }) => providerId)
  );
  const entra = onOffer.has(providerIds.entra);
  const google = onOffer.has(providerIds.google);
  return {
    configured: true,
    domains: config.domains,
    providers: [
      ...(config.entra === undefined
        ? []
        : [
            {
              provider: "microsoft" as const,
              tenantId: config.entra.tenantId,
              secretSet: entra,
              offered: entra,
            },
          ]),
      ...(config.google === undefined
        ? []
        : [
            {
              provider: "google" as const,
              hostedDomain: config.google.hostedDomain,
              secretSet: google,
              offered: google,
            },
          ]),
    ],
  };
};

/** A signed-in person's `orgSettings`. */
export class OrgSettingsRpc extends CoreRpcTarget implements OrgSettingsApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async memberTeammates() {
    return await withPerson(this.#check, async (by) => {
      requireReader(by);
      return await readSetting(this.#env, memberCreation);
    });
  }
  async updateMemberTeammates(input: { on: boolean }) {
    return await withPerson(
      this.#check,
      async (by) => await saveSetting(this.#env, by, memberCreation, input)
    );
  }
  async billing(): Promise<BillingSettings> {
    return await withPerson(this.#check, async (by) => {
      requireReader(by);
      return await readSetting(this.#env, billing);
    });
  }

  async updateBilling(input: BillingChange): Promise<BillingSettings> {
    return await withPerson(
      this.#check,
      async (by) => await saveSetting(this.#env, by, billing, input)
    );
  }

  async staffAccess(): Promise<StaffAccessView> {
    return await withPerson(this.#check, async (by) => {
      requireReader(by);
      return await this.#staffAccessView();
    });
  }

  async updateStaffAccess(input: unknown): Promise<StaffAccessView> {
    return await withPerson(this.#check, async (by) => {
      const { on } = await saveSetting(this.#env, by, staffAccess, input);
      if (!on) {
        await signStaffOut(this.#env);
      }
      return await this.#staffAccessView();
    });
  }

  /**
   * The switch, offered wherever Grasp's staff can get in at all: staff
   * sign-in is configured, or Grasp's admin can call this core (on its
   * own premises it can't).
   */
  async #staffAccessView(): Promise<StaffAccessView> {
    return {
      offered:
        signInConfig(this.#env)?.staff !== undefined || adminReaches(this.#env),
      // As every check of who acts reads it, so the card never says
      // otherwise (staff-access.ts).
      on: await staffAccessOn(this.#env),
    };
  }

  async signIn(): Promise<SignInSettings> {
    return await withPerson(this.#check, (by) => {
      requireReader(by);
      return signInOf(this.#env);
    });
  }

  async appsAddress(): Promise<AppsAddressSettings | null> {
    return await withPerson(this.#check, (by) => {
      requireReader(by);
      // Hosted, Grasp sets it with every deploy: nothing for the
      // organization to check.
      if (this.#env.RUNTIME_PROFILE === "cloudflare") {
        return null;
      }
      const origin = appsOriginOf(this.#env) ?? null;
      const grasp = signInConfig(this.#env)?.origin;
      return {
        origin,
        sharesSite:
          origin !== null &&
          grasp !== undefined &&
          appsShareSiteWith(origin, new URL(grasp).hostname),
      };
    });
  }
}
