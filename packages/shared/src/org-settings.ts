import { z } from "zod";

import { defineErrorFamily } from "./errors.ts";
import type { ClearCachesResult, OrgStorageSummary } from "./org-storage.ts";

// The organization's settings an admin keeps in Grasp (core's
// org-settings.ts), beside its name and time zone (organization.ts): how
// it is billed, whether people may have agents of their own and whether
// Grasp's staff may sign in; and, read only, how its people sign in, which
// Grasp sets up for the deployment. Only the organization's admins read
// them, Grasp's staff among them, and change them, but for Grasp's staff
// access, which only its own admins change; every change is audited,
// naming what changed, never the values.

/** One line of text, as an invoice prints it. */
const lineSchema = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u);

/**
 * An EU VAT number as invoices print it: its country's two letters, then
 * up to twelve letters and digits, without spaces.
 */
export const vatNumberSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}[0-9A-Z]{2,12}$/u);

/**
 * What appears on every invoice, and which billing emails go out. Grasp
 * keeps them; no payment provider is linked yet, so there is no plan,
 * card or invoice to show beside them.
 */
export const billingSettingsSchema = z.strictObject({
  /** Where invoices and receipts go; null until set. */
  email: z.email().max(254).nullable(),
  company: lineSchema(120).nullable(),
  /** The postal address, one line per line of it. */
  address: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .regex(/^[^\p{Cc}]*(?:\n[^\p{Cc}]*)*$/u)
    .nullable(),
  vatNumber: vatNumberSchema.nullable(),
  /** Each invoice as a PDF to the billing email, as it is issued. */
  emailInvoices: z.boolean(),
  /** A receipt to the billing email each time a payment goes through. */
  emailReceipts: z.boolean(),
});
export type BillingSettings = z.output<typeof billingSettingsSchema>;
export type BillingSettingsInput = z.input<typeof billingSettingsSchema>;

/** Billing until an admin sets it: nothing on file, no emails. */
export const noBilling: BillingSettings = {
  email: null,
  company: null,
  address: null,
  vatNumber: null,
  emailInvoices: false,
  emailReceipts: false,
};

/** One identity provider people sign in with, as the deployment sets it up. */
export interface SignInProvider {
  provider: "microsoft" | "google";
  /** The Entra tenant, pinned: its ID tokens alone are taken. */
  tenantId?: string;
  /** The Google Workspace, pinned by its primary domain. */
  hostedDomain?: string;
  clientId: string;
  /**
   * Whether it has its client secret, never the secret: on-prem the
   * install's own; on a Grasp-hosted deployment the one derived for the
   * sign-in broker.
   */
  secretSet: boolean;
  /** Offered on the sign-in page: set up, with its client secret. */
  offered: boolean;
}

/**
 * How the organization's people sign in, read only: Grasp sets it up for
 * the deployment (its `SIGN_IN` config and client secrets), so changing it
 * isn't a setting here. No secret is ever in it.
 */
/**
 * Where an install's Apps open (core's app-addresses.ts), as the install
 * set it up: the wildcard name every App's address is one label of
 * (`origin`, such as `https://*.apps.example.com`), or null while none is
 * set, when no App opens. Only an install on its own premises has it to
 * set: a deployment Grasp hosts has it set by Grasp.
 */
export interface AppsAddressSettings {
  origin: string | null;
  /**
   * Whether the Apps' address shares a site with Grasp's own
   * (`appsShareSiteWith`): set up so, Apps are kept less apart from Grasp
   * than on a domain of their own.
   */
  sharesSite: boolean;
}

export interface SignInSettings {
  /** Whether sign-in is set up at all; none is offered until it is. */
  configured: boolean;
  /** The email domains people may sign in with. */
  domains: string[];
  providers: SignInProvider[];
}

/**
 * Whether people may have agents of their own (core's agents.ts): on
 * until an admin turns it off. Off, nobody makes one, and those people
 * have don't answer; they stay, for their owners to delete or for the
 * company to turn back on.
 */
export interface OwnAgentsSettings {
  on: boolean;
}

export const ownAgentsSettingsSchema = z.strictObject({ on: z.boolean() });

/** Agents of people's own, until an admin says otherwise. */
export const ownAgentsDefault: OwnAgentsSettings = { on: true };

/**
 * Whether Grasp's staff may sign in (core's staff-access.ts): on until an
 * admin turns it off. While on, they sign in as admins, each thing they
 * do in the audit log; off, they are signed out and refused.
 */
export interface StaffAccessSettings {
  on: boolean;
}

export const staffAccessSettingsSchema = z.strictObject({ on: z.boolean() });

/** Grasp's staff may sign in, until an admin says otherwise. */
export const staffAccessDefault: StaffAccessSettings = { on: true };

/**
 * Grasp's staff access as its admins see it: the switch, and whether
 * Grasp's staff can get in at all (staff sign-in is set up, or Grasp's
 * admin can call the deployment); without either, there is nothing to
 * switch.
 */
export interface StaffAccessView extends StaffAccessSettings {
  offered: boolean;
}

/**
 * What core answers Grasp's admin while the organization keeps Grasp's
 * staff out (core's staff-access.ts): its kickoff, commands, deck and
 * snapshot alike, and what the admin keys on.
 */
export const staffAccessOffCode = "org_settings.staff_access_off";

/**
 * What a core of a release before the switch answers Grasp's admin while
 * its staff window is closed, where a current one answers
 * {@link staffAccessOffCode}: the admin and each core are a release apart
 * during every rollout and for a pinned organization, so the admin tells
 * it apart from a refusal and says to deploy a current release (its
 * kickoff, commands and deck; an older core answers the snapshot as
 * before). Release skew alone: it goes, with what reads it in the admin,
 * once no organization can run a release older than the staff-access
 * switch.
 */
export const olderStaffOutCode = "onboarding.staff_only";

/** Why a change to the organization's settings was refused. */
export const orgSettingsErrors = defineErrorFamily({
  "org_settings.own_agents_invalid": "That isn't a yes or no.",
  "org_settings.staff_access_invalid": "That isn't a yes or no.",
  [staffAccessOffCode]:
    "This organization doesn't let Grasp staff in. Its admins can turn Grasp staff access back on in its settings.",
  "org_settings.billing_invalid":
    "Check the billing details: a valid email, the company name on one line, an address of up to 500 characters and an EU VAT number.",
});

/** The organization's settings, over `/rpc`, for its admins. */
export interface OrgSettingsApi {
  /** Billing as Grasp keeps it. Admins, Grasp staff included. */
  billing: () => Promise<BillingSettings>;
  /**
   * Replaces the billing details and emails. Admins, Grasp staff
   * included; audited when something changed.
   */
  updateBilling: (billing: BillingSettingsInput) => Promise<BillingSettings>;
  /**
   * How people sign in, as the deployment sets it up, never a secret.
   * Admins, Grasp staff included; not a setting anyone changes here.
   */
  signIn: () => Promise<SignInSettings>;
  /**
   * Where the Apps open, on an install on its own premises; null where
   * Grasp hosts the deployment and sets it. Admins, Grasp staff included;
   * not a setting anyone changes here.
   */
  appsAddress: () => Promise<AppsAddressSettings | null>;
  /**
   * Whether people may have agents of their own. Anyone of the company
   * reads it, to know whether they may make one.
   */
  ownAgents: () => Promise<OwnAgentsSettings>;
  /**
   * Turns agents of people's own on or off. Admins, Grasp staff included;
   * audited when it changed.
   */
  updateOwnAgents: (settings: OwnAgentsSettings) => Promise<OwnAgentsSettings>;
  /** Whether Grasp's staff may sign in. Admins, Grasp staff included. */
  staffAccess: () => Promise<StaffAccessView>;
  /**
   * Lets Grasp's staff sign in, or keeps them out: off signs every staff
   * member out at once. The organization's own admins only, never Grasp
   * staff; audited when it changed.
   */
  updateStaffAccess: (
    settings: StaffAccessSettings
  ) => Promise<StaffAccessView>;
  /**
   * What the organization keeps, counted now, in its parts
   * (@grasp-os/shared/org-storage). Admins, Grasp staff included.
   */
  storage: () => Promise<OrgStorageSummary>;
  /**
   * Deletes the caches Apps and voice make again when they need them, but
   * what an App's preview runs on, then counts again. Admins, Grasp staff
   * included; audited when it deleted anything.
   */
  clearCaches: () => Promise<ClearCachesResult>;
}
