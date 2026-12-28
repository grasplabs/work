import { z } from "zod";

import { inboundRecipientOf, maxInboxNameLength } from "./inbound-mail.ts";
import { relayedClientOf } from "./oauth-relay.ts";
import { loopbackHosts } from "./router.ts";

// The deployment config vars the admin sets on core, as core parses them
// (with `deploymentConfig`, @grasp-os/shared/config) and the admin
// validates them before it deploys: one schema for both, so the admin
// never sets a value core would refuse. Each var is deployment config,
// never an in-product setting, so no admin session can change it.
// `PLATFORM_CHANGE`'s schema is in @grasp-os/shared/platform-change.

// SIGN_IN (core's src/auth/config.ts)

export const domainSchema = z
  .string()
  .regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u, "a lowercase domain, e.g. acme.com");

/** An HTTPS origin, or plain HTTP on this machine for local development. */
const isOrigin = (value: string): boolean => {
  if (!URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  const secure =
    url.protocol === "https:" ||
    (url.protocol === "http:" && loopbackHosts.has(url.hostname));
  return secure && url.origin === value;
};

/**
 * The install's own OAuth app at an IdP, by its client id: on-prem alone,
 * where core signs in at the IdP itself. A Grasp-hosted deployment names
 * none: it signs in through the sign-in broker, which alone holds Grasp's
 * apps (@grasp-os/shared/sign-in-broker).
 */
const ownAppSchema = z.string().min(1).optional();

/** A Google Workspace, pinned by its primary domain (`hd`), and the install's own OAuth app it signs in through. */
const googleWorkspaceSchema = z.object({
  hostedDomain: domainSchema,
  clientId: ownAppSchema,
});

/**
 * The shape of the config a core must parse to let anyone in: `SIGN_IN`
 * ({@link signInConfigSchema}), which a core that can't parse lets nobody
 * sign in with, and `MAIL_FROM` ({@link mailFromSchema}), which a guest's
 * sign-in code is mailed from. One number, bumped whenever that shape changes so that a
 * core built before can no longer parse what the admin now writes (a field
 * it requires gone or renamed, one it refuses added, a value it refuses
 * allowed, a `.refine` that narrows what it accepts), and whenever another
 * config the core must parse to let people in comes or changes so.
 *
 * Every release names the shape its core reads (its manifest's
 * `coreConfigShape`), and the admin sends a config only to a release that
 * reads exactly the shape it writes
 * (apps/deployer/src/hosting/operation/start.ts):
 * an older release waits for a deploy of one at the admin's shape, a newer
 * one for the admin to be updated to its shape. So an admin that bumps it
 * goes out when no operation is in flight and a release at the new shape
 * is on the channel. packages/shared/test/core-config-shape.test.ts fails
 * when the schema's structure changes and this number doesn't (see there
 * for what it can't see).
 *
 * 3: the platform's domain moved to joingrasp.app. A core built before
 * accepts only the old domain's relay origin and deployment origins
 * (`relayedClientOf`, in the relay refine below), so it can't parse a
 * `SIGN_IN` the deployer now writes: such a release is refused before
 * upload, as any release at an older shape is.
 *
 * 4: every client's core is given `APPS_ORIGIN`, where its Apps open
 * (apps/deployer's core-config.ts). A core of this shape opens no App
 * without it, and an admin before it writes none: such an admin never
 * rolls a release of this shape out.
 *
 * 5: a Grasp-hosted core's `SIGN_IN` names no client id of Grasp's Entra
 * and Google apps, which the router's sign-in broker alone holds. A core
 * built before requires one for each IdP, so it can't parse what the
 * deployer now writes, and none from before the broker (which signed in
 * with those apps itself) is ever deployed again.
 */
export const coreConfigShape = 5;

/**
 * How people sign in to a deployment: the `SIGN_IN` var. Its shape is
 * {@link coreConfigShape}: an incompatible change bumps it. A compromised
 * admin session can't add a tenant or widen the domains. Without it
 * nobody can sign in.
 *
 * It names at least one IdP for the client's people: its Entra tenant, its
 * Google Workspace, or both. One that names neither isn't a sign-in config
 * (its people could never sign in), so it's refused here, where core and
 * the admin both read it.
 */
export const signInConfigSchema = z
  .object({
    /**
     * The deployment's own address, e.g. `https://acme.<domain>`: where the
     * IdPs send people back, and the only page that may open `/rpc`.
     */
    origin: z.url().refine(isOrigin, "an https origin, without a path"),
    /**
     * Relay mode, for Grasp-hosted clients only: the relay host's origin
     * of the stage the deployment is hosted in (`https://auth.joingrasp.app`
     * or `https://auth.staging.joingrasp.app`, @grasp-os/shared/names). Core
     * signs in through the sign-in broker there (@grasp-os/shared/
     * sign-in-broker), and connections come back through the OAuth relay
     * there (@grasp-os/shared/oauth-relay). Only with an `origin` under
     * that stage's hosted domain. Absent, the default, core signs in
     * straight at the IdPs with its own OAuth apps, which come back to
     * `origin` itself, as on-prem has it.
     */
    callbackOrigin: z.url().optional(),
    /** Email domains people may sign in with, exactly (no subdomains). */
    domains: z.array(domainSchema).min(1),
    /** Emails that get the admin role when they join. */
    admins: z.array(z.email().toLowerCase()).default([]),
    /*
     * A deployment may offer both IdPs, but a person is one account at one of
     * them: an email already signed in through one is refused through the
     * other, as accounts are never linked by email (threat model R15).
     */
    /** The client's Microsoft Entra tenant, pinned. */
    entra: z.object({ tenantId: z.guid(), clientId: ownAppSchema }).optional(),
    /** The client's Google Workspace, pinned by its primary domain (`hd`). */
    google: googleWorkspaceSchema.optional(),
    /**
     * How Grasp's staff sign in here, with Google: through Grasp's OAuth
     * app, the people of its Workspace (pinned by its primary domain,
     * `hd`). Whether they may is the organization's own setting, not this
     * config (core's auth/staff-access.ts). Absent, nobody signs in as staff.
     */
    staff: googleWorkspaceSchema.optional(),
  })
  .refine(({ entra, google }) => entra !== undefined || google !== undefined, {
    message: "An Entra tenant or a Google Workspace",
    path: ["entra"],
  })
  .refine(
    ({ origin, callbackOrigin }) =>
      callbackOrigin === undefined ||
      relayedClientOf(origin, callbackOrigin) !== null,
    {
      message:
        "A stage's OAuth relay origin, for an origin under that stage's hosted domain",
      path: ["callbackOrigin"],
    }
  );
export type SignInConfig = z.infer<typeof signInConfigSchema>;

/**
 * The domain of `email`, as core's sign-in reads it (core's
 * src/auth/claims.ts): after the last `@`, lowercase.
 */
const emailDomainOf = (email: string): string | undefined => {
  const at = email.lastIndexOf("@");
  return at > 0 ? email.slice(at + 1).toLowerCase() : undefined;
};

/**
 * The admins of `config` who can never sign in: core signs in only people
 * whose email is in one of its `domains`, whichever IdP they come from.
 */
export const unreachableAdmins = ({
  domains,
  admins,
}: {
  domains: readonly string[];
  admins: readonly string[];
}): string[] =>
  admins.filter((email) => {
    const domain = emailDomainOf(email);
    return domain === undefined || !domains.includes(domain);
  });

// Model roles (core's src/models/models.ts)

/**
 * What core's own features ask the gateway for, rather than a model:
 * `quick` for a line someone is waiting to hear, `careful` for reading and
 * writing that must be right. Both go to the organization's default
 * model (core's `defaultModelOf`): it chooses its models, not one for
 * each kind of work.
 */
export const modelRoles = ["quick", "careful"] as const;
export type ModelRole = (typeof modelRoles)[number];

// MAIL_FROM (core's src/platform/mail.ts)

/**
 * `MAIL_FROM`: who the mail core sends is from, `"<name>" <<address>>`:
 * an address on a sending domain, hosted the stage's one sender
 * (./names.ts, `platformMailSender`), which the gateway sends from and
 * refuses any other, and the name shown with it. The name is one line
 * with no quotes or angle brackets, so it can't change the header it goes
 * in.
 * Unset, core sends no mail: each one fails, and says why.
 */
export const mailFromSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^"<>\r\n]+$/u, "One line, without quotes or angle brackets"),
  address: z.email().max(254),
});
export type MailFrom = z.infer<typeof mailFromSchema>;

// MAIL_INBOX (core's src/platform/mail.ts)

/**
 * `MAIL_INBOX`: the one address the organization receives mail at, its
 * inbox (./inbound-mail.ts), as plain text: hosted, its client id at the
 * stage's inbound mail domain (./names.ts, `organizationInbox`); on-prem,
 * the address its install's mail server hands core mail for. Lower case,
 * with no `+` in it, as the inbox a recipient is read as, and at most
 * `maxInboxNameLength` characters before its `@`, so every address core
 * makes there fits (./inbound-mail.ts). Unset, or not
 * one, core takes no mail: every message bounces as an unknown address,
 * and the app says inbound mail isn't set up.
 */
export const mailInboxSchema = z
  .email()
  .max(254)
  .refine(
    (address) =>
      inboundRecipientOf(address)?.inbox === address &&
      address.indexOf("@") <= maxInboxNameLength,
    `An address in lower case, without a + in it, and at most ${String(maxInboxNameLength)} characters before its @`
  );
