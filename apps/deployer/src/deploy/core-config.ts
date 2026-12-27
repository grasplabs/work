/**
 * The deployment config every deploy derives for a client's core:
 * `SIGN_IN`, from the client's record, `MAIL_FROM`, the stage's one mail
 * sender (@grasp-os/shared/names, `platformMailSender`), `MAIL_INBOX`,
 * the client's one inbound address (`organizationInbox`), and
 * `RUNTIME_PROFILE`, `cloudflare`: every client runs on Cloudflare, which
 * enforces Code Mode's CPU limit, so its run records say so (core's
 * src/chat/assistant/code-mode.ts), and `APPS_ORIGIN`, where its Apps'
 * addresses are (`appsOriginOf`). Derived on every deploy, so each one keeps
 * them. And the check every deploy makes of the config it is about to set
 * before it changes anything (`checkDeployedConfig`).
 */
import {
  adminUnreachable,
  clientSignInSchema,
} from "@grasp-os/shared/deployer/sign-in";
import {
  signInConfigSchema,
  unreachableAdmins,
} from "@grasp-os/shared/deployment-config";
import type { SignInConfig } from "@grasp-os/shared/deployment-config";
import {
  appsDomain,
  clientDomain,
  organizationInbox,
  platformMailSender,
} from "@grasp-os/shared/names";
import type { Stage } from "@grasp-os/shared/names";
import { oauthRelayOrigin } from "@grasp-os/shared/oauth-relay";

import { DeployError } from "./errors.ts";

/**
 * The runtime every client's core and connect run on: Cloudflare, where
 * the isolates Code Mode and a client's connectors load have their CPU
 * limit enforced. Not a setting: a client can't make its run records
 * claim otherwise, nor have its connect run client connectors without it
 * (connect's src/connectors/client-connectors.ts).
 */
export const clientRuntimeProfile = "cloudflare";

/**
 * Grasp's own Google Workspace, by its primary domain: its people sign in
 * as Grasp's staff wherever the organization lets them (core's
 * src/auth/staff-access.ts, a setting of its own, not this config), as core
 * checks the `hd` of their Google ID token against it.
 */
const graspWorkspace = "joingrasp.com";

/**
 * Client `clientId`'s `SIGN_IN`, from its record's `signIn` (JSON), at
 * `https://<clientId>.<domain>`; undefined for a client without one.
 * Refused (`sign_in_incomplete`) when the record doesn't parse (its
 * message says `admin_unreachable` when no first admin could sign in), so
 * no deploy leaves its people unable to sign in unnoticed. It names no
 * client id: a client signs in through the router's sign-in broker, which
 * alone holds Grasp's Entra and Google apps (apps/router's
 * sign-in-broker.ts).
 */
const signInOf = (
  clientId: string,
  signIn: string | null,
  domain: string,
  oauthRelay: Stage | undefined
): SignInConfig | undefined => {
  if (signIn === null) {
    return undefined;
  }
  const incomplete = (why: string): DeployError =>
    new DeployError("sign_in_incomplete", `${clientId}'s sign-in: ${why}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(signIn);
  } catch {
    // Not JSON: refused below, as a record that doesn't parse.
  }
  const record = clientSignInSchema.safeParse(parsed);
  if (!record.success) {
    // Named by its code, never its emails: a deploy's error is audited.
    const unreachable = record.error.issues.some(
      (issue) =>
        issue.code === "custom" && issue.params?.code === adminUnreachable
    );
    throw incomplete(
      unreachable
        ? `${adminUnreachable}: no first admin can sign in`
        : "its record doesn't parse"
    );
  }
  const { entraTenantId, googleHostedDomain } = record.data;
  // The relay sends browsers back only to its stage's hosted domain.
  if (oauthRelay !== undefined && domain !== clientDomain(oauthRelay)) {
    throw incomplete(
      `the OAuth relay serves clients under ${clientDomain(oauthRelay)}, not ${domain}`
    );
  }
  const config = signInConfigSchema.safeParse({
    origin: `https://${clientId}.${domain}`,
    // Relay mode: the client signs in through the sign-in broker on the
    // stage's relay host, and its connections come back through the OAuth
    // relay there (@grasp-os/shared/oauth-relay), so Grasp's shared OAuth
    // apps name one redirect URI, not one per client.
    ...(oauthRelay === undefined
      ? {}
      : { callbackOrigin: oauthRelayOrigin(oauthRelay) }),
    domains: record.data.domains,
    admins: record.data.admins,
    ...(entraTenantId === undefined
      ? {}
      : { entra: { tenantId: entraTenantId } }),
    ...(googleHostedDomain === undefined
      ? {}
      : { google: { hostedDomain: googleHostedDomain } }),
    // Grasp's staff sign in to the client's site, with Google.
    staff: { hostedDomain: graspWorkspace },
  });
  if (!config.success) {
    throw incomplete("core wouldn't take it");
  }
  return config.data;
};

/**
 * Why `value` can't be core's `SIGN_IN`, as a code, or null when it can:
 * `sign_in_invalid` when core wouldn't parse it (one that names neither an
 * Entra tenant nor a Google Workspace included: nobody could sign in),
 * `admin_unreachable` when it names no admin, or one whose email isn't in
 * its domains (the rule `clientSignInSchema` applies to a client's
 * record). Checked on the `SIGN_IN` a deploy is about to set. A code,
 * never the emails: a deploy's error is audited.
 */
export const signInSettingProblem = (
  value: unknown
): "sign_in_invalid" | typeof adminUnreachable | null => {
  const config = signInConfigSchema.safeParse(value);
  if (!config.success) {
    return "sign_in_invalid";
  }
  return config.data.admins.length === 0 ||
    unreachableAdmins(config.data).length > 0
    ? adminUnreachable
    : null;
};

/**
 * Throws `sign_in_incomplete` unless `vars`, the config vars a deploy
 * of client `clientId` is about to set on core, has no `SIGN_IN` or one
 * with an admin who can sign in (`signInSettingProblem`).
 */
const checkDeployedSignIn = (
  clientId: string,
  vars: Readonly<Record<string, unknown>>
): void => {
  if (vars.SIGN_IN === undefined) {
    return;
  }
  const problem = signInSettingProblem(vars.SIGN_IN);
  if (problem !== null) {
    throw new DeployError(
      "sign_in_incomplete",
      `${clientId}'s SIGN_IN to deploy: ${problem}`
    );
  }
};

/**
 * Throws unless core would take the config a deploy of client `clientId`
 * is about to set on core (`vars`): `sign_in_incomplete` for a `SIGN_IN`
 * nobody, or no admin, could sign in with (`checkDeployedSignIn`). The
 * error never names an email.
 */
export const checkDeployedConfig = checkDeployedSignIn;

/**
 * Where client `clientId`'s Apps' addresses are in `stage`
 * (@grasp-os/shared/app-addresses): one label each below the stage's Apps'
 * domain, ending in the client's id, which the router finds the client's
 * core by (apps/router).
 */
export const appsOriginOf = (clientId: string, stage: Stage): string =>
  `https://*-${clientId}.${appsDomain(stage)}`;

/** What a client's derived core config is made from. */
export interface CoreConfigInputs {
  clientId: string;
  /** The name staff gave it, which core calls the company while it has none of its own. */
  name: string;
  /**
   * The stage it runs in, whose one mail sender its mail is from, and
   * whose inbound mail domain its inbox is at.
   */
  stage: Stage;
  /** Its record's sign-in, JSON; null when it has none. */
  signIn: string | null;
  /** The domain clients are served under. */
  domain: string;
  /**
   * Relay mode (`oauthRelayOf`, src/deploy/context.ts): the stage whose
   * relay host the client signs in and connects accounts through, as
   * Grasp-hosted clients do. Absent, its `SIGN_IN` names no relay, and
   * with no OAuth app of its own nobody signs in there: a local run or a
   * test, which no relay serves.
   */
  oauthRelay?: Stage;
  /**
   * The onboarding its company starts with, as its record keeps it
   * (`clients.startingFlow`); null or absent for all of it.
   */
  startingFlow?: string | null;
  /**
   * When it was added, where its deployment starts closed
   * (`clients.closedFrom`); null or absent where it starts open.
   */
  closedFrom?: Date | null;
}

/**
 * The deployment config vars a deploy derives for a client's core:
 * `RUNTIME_PROFILE`, `CLIENT_ID`, `CLIENT_NAME`, `MAIL_FROM`
 * (`platformMailSender`), `MAIL_INBOX` (`organizationInbox`) and
 * `APPS_ORIGIN` (`appsOriginOf`) always,
 * `SIGN_IN` when its record has sign-in, `ONBOARDING_START` when
 * its record names the onboarding it starts with (core reads it once, as
 * its onboarding is first kept), `ONBOARDING_CLOSED_FROM` when it was
 * added with an onboarding (core reads it while its gate was never moved). Every model key is its connect's. `CLIENT_ID` is what core answers the provisioning probe with
 * (src/hosting/probe.ts).
 */
export const derivedCoreConfig = ({
  clientId,
  name,
  stage,
  signIn,
  domain,
  oauthRelay,
  startingFlow = null,
  closedFrom = null,
}: CoreConfigInputs): Record<string, unknown> => {
  const config = signInOf(clientId, signIn, domain, oauthRelay);
  return {
    RUNTIME_PROFILE: clientRuntimeProfile,
    CLIENT_ID: clientId,
    CLIENT_NAME: name,
    MAIL_FROM: platformMailSender(stage),
    MAIL_INBOX: organizationInbox(clientId, stage),
    APPS_ORIGIN: appsOriginOf(clientId, stage),
    ...(config === undefined ? {} : { SIGN_IN: config }),
    ...(startingFlow === null ? {} : { ONBOARDING_START: startingFlow }),
    ...(closedFrom === null
      ? {}
      : { ONBOARDING_CLOSED_FROM: closedFrom.toISOString() }),
  };
};
