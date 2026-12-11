import { deploymentConfig } from "@grasp-os/shared/config";
import { signInConfigSchema } from "@grasp-os/shared/deployment-config";
import type { SignInConfig } from "@grasp-os/shared/deployment-config";
import {
  entraEndpoints,
  googleEndpoints,
  microsoftOrigin,
} from "@grasp-os/shared/identity-providers";
import type { IdentityProviderEndpoints } from "@grasp-os/shared/identity-providers";
import { relayedClientOf } from "@grasp-os/shared/oauth-relay";
import { loopbackHosts } from "@grasp-os/shared/router";
import {
  brokerAuthorizationEndpoint,
  brokerClientSecret,
  brokerIssuer,
  brokerJwksEndpoint,
  brokerTokenEndpoint,
} from "@grasp-os/shared/sign-in-broker";
import type { BrokerUpstream } from "@grasp-os/shared/sign-in-broker";

/**
 * The deployment's sign-in config (the `SIGN_IN` var the admin sets), or
 * `undefined` when none is set. A config that doesn't parse counts as none:
 * sign-in fails closed.
 */
export const signInConfig = (
  env: Pick<Env, "SIGN_IN">
): SignInConfig | undefined =>
  deploymentConfig(signInConfigSchema, "SIGN_IN", env.SIGN_IN);

/** Whether `value` is an origin on this machine, e.g. `http://localhost:8787`. */
const isLocalOrigin = (value: string): boolean =>
  URL.canParse(value) &&
  new URL(value).origin === value &&
  loopbackHosts.has(new URL(value).hostname);

const isSet = (secret: string | undefined): secret is string =>
  secret !== undefined && secret !== "";

/** The IdPs people can sign in with. The ids are also callback path segments. */
export const providerIds = {
  entra: "microsoft",
  google: "google",
  staff: "grasp-staff",
} as const;
type ProviderId = (typeof providerIds)[keyof typeof providerIds];

/**
 * The provider of the accounts the organization's directory made, keyed by
 * Entra object id, beside Entra sign-ins' (directory-members.ts). Nobody
 * signs in with it.
 */
export const directoryProviderId = "entra-directory";

/**
 * One OIDC provider as the SSO plugin takes it. Endpoints are fixed rather
 * than discovered: no discovery fetch at sign-in, and no UserInfo call, so
 * the claims checked are always those of the verified ID token.
 */
export interface OidcProvider extends IdentityProviderEndpoints {
  providerId: ProviderId;
  /** Shown on the sign-in button. */
  label: string;
  clientId: string;
  clientSecret: string;
}

/**
 * Where a stand-in for Entra and Google answers instead of them, if
 * anywhere: local development and the end-to-end tests sign in through one
 * on this machine (`DEV_IDP_ORIGIN`, set with `wrangler dev --var`, never
 * in wrangler.jsonc; apps/core/test/idp-worker.ts). It applies only while
 * both it and the deployment's own origin (`SIGN_IN.origin`) are on this
 * machine. A deployment's origin is its public hostname, set by the
 * admin, so setting the var alone does nothing there; and whoever can set
 * both already controls sign-in.
 */
export const devIdpOrigin = (
  env: Env,
  config: SignInConfig
): string | undefined => {
  const devIdp = env.DEV_IDP_ORIGIN;
  return devIdp !== undefined &&
    isLocalOrigin(devIdp) &&
    isLocalOrigin(config.origin)
    ? devIdp
    : undefined;
};

/** A provider on offer, before its endpoints and secret. */
export interface SignInProvider {
  providerId: ProviderId;
  /** Shown on the sign-in button. */
  label: string;
  /** The IdP it signs in at. */
  upstream: BrokerUpstream;
  /** The install's own app at that IdP, as `SIGN_IN` names it (on-prem); none when Grasp hosts it. */
  clientId?: string;
}

/** `clientId` as a provider's own app, where the config names one. */
const ownAppOf = (clientId: string | undefined): { clientId?: string } =>
  clientId === undefined ? {} : { clientId };

/** The providers `config` names, whichever way they sign in. */
const configuredProviders = (config: SignInConfig): SignInProvider[] => [
  ...(config.entra
    ? [
        {
          providerId: providerIds.entra,
          label: "Microsoft",
          // As Entra's issuer, and the broker's path, name the tenant.
          upstream: {
            kind: "microsoft" as const,
            tenantId: config.entra.tenantId.toLowerCase(),
          },
          ...ownAppOf(config.entra.clientId),
        },
      ]
    : []),
  ...(config.google
    ? [
        {
          providerId: providerIds.google,
          label: "Google",
          upstream: { kind: "google" as const },
          ...ownAppOf(config.google.clientId),
        },
      ]
    : []),
  // Staff sign in with Google, through Grasp's own Workspace.
  ...(config.staff
    ? [
        {
          providerId: providerIds.staff,
          label: "Grasp staff",
          upstream: { kind: "google" as const },
          ...ownAppOf(config.staff.clientId),
        },
      ]
    : []),
];

/** The install's own secret for its app at `upstream`'s IdP (on-prem). */
const ownSecretOf = (env: Env, upstream: BrokerUpstream): string | undefined =>
  upstream.kind === "microsoft"
    ? env.ENTRA_CLIENT_SECRET
    : env.GOOGLE_CLIENT_SECRET;

/**
 * The providers this deployment offers. Which way they sign in is the
 * config's alone (`callbackOrigin`), never whether a secret is present:
 *
 * - Grasp-hosted, behind the relay: every provider the config names,
 *   through the router's sign-in broker on the relay host
 *   (@grasp-os/shared/sign-in-broker), which alone holds Grasp's Google
 *   and Entra apps. The deployment is a client of the broker's own, so
 *   it holds no secret of Grasp's. Fails closed without the router
 *   secret its client secret comes from.
 * - On-prem: straight at the install's own Entra or Google app, each
 *   provider whose app the config names and whose secret the operator
 *   set. No Grasp host takes part.
 *
 * Staff sign-in is offered whenever it is configured; whether the
 * organization lets staff in is checked as they sign in (auth.ts).
 */
export const signInProviders = (
  env: Env,
  config: SignInConfig
): SignInProvider[] => {
  const configured = configuredProviders(config);
  const { callbackOrigin } = config;
  if (callbackOrigin !== undefined) {
    // The config refuses a relay origin that serves no client at `origin`.
    return isSet(env.ROUTER_SECRET) &&
      relayedClientOf(config.origin, callbackOrigin) !== null
      ? configured
      : [];
  }
  return configured.filter(
    ({ upstream, clientId }) =>
      clientId !== undefined && isSet(ownSecretOf(env, upstream))
  );
};

/**
 * The OpenID client of each provider on offer (`signInProviders`): for a
 * Grasp-hosted deployment, at the broker on its relay host, with its
 * hostname label as its client id and the client secret derived from its
 * router secret, as the router derives it too
 * (`brokerClientSecret`); on-prem, at the IdP itself (Google, or Entra's
 * pinned tenant), or the local stand-in (`devIdpOrigin`), with the
 * install's own app.
 */
export const oidcProviders = async (
  env: Env,
  config: SignInConfig
): Promise<OidcProvider[]> => {
  const offered = signInProviders(env, config);
  const { callbackOrigin } = config;
  if (callbackOrigin === undefined) {
    const devIdp = devIdpOrigin(env, config);
    return offered.map(({ providerId, label, upstream, clientId }) => ({
      providerId,
      label,
      ...(upstream.kind === "microsoft"
        ? entraEndpoints(devIdp ?? microsoftOrigin, upstream.tenantId)
        : googleEndpoints(devIdp)),
      // On offer only with both (`signInProviders`).
      clientId: clientId ?? "",
      clientSecret: ownSecretOf(env, upstream) ?? "",
    }));
  }
  const client = relayedClientOf(config.origin, callbackOrigin);
  if (client === null || offered.length === 0) {
    return [];
  }
  const clientSecret = await brokerClientSecret(env.ROUTER_SECRET);
  return offered.map(({ providerId, label, upstream }) => {
    const issuer = brokerIssuer(callbackOrigin, upstream);
    return {
      providerId,
      label,
      issuer,
      authorizationEndpoint: brokerAuthorizationEndpoint(issuer),
      tokenEndpoint: brokerTokenEndpoint(callbackOrigin),
      jwksEndpoint: brokerJwksEndpoint(callbackOrigin),
      clientId: client.label,
      clientSecret,
    };
  });
};
