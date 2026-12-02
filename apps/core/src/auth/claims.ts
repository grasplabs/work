import { staffWindowOpen } from "@grasp-os/shared/deployment-config";
import type { SignInConfig } from "@grasp-os/shared/deployment-config";
import type { SignInRefusal } from "@grasp-os/shared/sign-in";

import { providerIds } from "./config.ts";

/** Why a verified ID token doesn't get someone in. Shown to them as a code. */
type ClaimsRefusal = Exclude<SignInRefusal, "method_not_allowed">;

type Claims = Readonly<Record<string, unknown>>;

const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

/** The lowercased domain of the token's email claim, if it has one. */
const emailDomain = (claims: Claims): string | undefined => {
  const { email } = claims;
  if (!nonEmpty(email)) {
    return undefined;
  }
  const at = email.lastIndexOf("@");
  return at > 0 ? email.slice(at + 1).toLowerCase() : undefined;
};

const inDomains = (claims: Claims, domains: readonly string[]): boolean => {
  const domain = emailDomain(claims);
  return domain !== undefined && domains.includes(domain);
};

/**
 * Entra: the tenant (`tid`) is the pinned one and the object id (`oid`), the
 * person's stable id in that tenant, is present. The issuer is pinned to the
 * same tenant when the token is verified; this checks it again from the claim.
 */
const inEntraTenant = (claims: Claims, tenantId: string): boolean =>
  nonEmpty(claims.tid) &&
  claims.tid.toLowerCase() === tenantId.toLowerCase() &&
  nonEmpty(claims.oid);

/**
 * Entra's `acct` optional claim: 0 for the tenant's own members, 1 for B2B
 * guests, whose account lives in another tenant. Without the claim (the app
 * registration must add it) nobody can tell, so that is refused too.
 */
const isTenantMember = (claims: Claims): boolean =>
  claims.acct === 0 || claims.acct === "0";

const checkEntra = (
  claims: Claims,
  tenantId: string,
  domains: readonly string[]
): ClaimsRefusal | undefined => {
  if (!inEntraTenant(claims, tenantId)) {
    return "tenant_mismatch";
  }
  if (!isTenantMember(claims)) {
    return "guest_not_allowed";
  }
  return inDomains(claims, domains) ? undefined : "domain_not_allowed";
};

/**
 * Google: the Workspace (`hd`) is the pinned one, and Google verified the
 * address. `hd` is set only for accounts of a Google Workspace, its primary
 * domain, and Google signs it; a consumer account with the same address
 * has none, so the address's own domain never stands in for it.
 */
const checkGoogle = (
  claims: Claims,
  hostedDomain: string
): ClaimsRefusal | undefined => {
  if (claims.hd !== hostedDomain) {
    return "tenant_mismatch";
  }
  return claims.email_verified === true ? undefined : "email_unverified";
};

/**
 * Checks the claims of a verified ID token against the deployment's config,
 * on every sign-in, before any user, account or session is written.
 *
 * The domain check sits on top of the tenant check, never instead of it: an
 * email claim alone proves nothing (anyone can create a Google or Entra
 * account with any address, "nOAuth").
 */
export const checkClaims = (
  config: SignInConfig,
  providerId: string,
  claims: Claims,
  now: number
): ClaimsRefusal | undefined => {
  if (providerId === providerIds.entra && config.entra) {
    return checkEntra(claims, config.entra.tenantId, config.domains);
  }
  if (providerId === providerIds.google && config.google) {
    return (
      checkGoogle(claims, config.google.hostedDomain) ??
      (inDomains(claims, config.domains) ? undefined : "domain_not_allowed")
    );
  }
  if (providerId === providerIds.staff && config.staff) {
    if (!staffWindowOpen(config, now)) {
      return "staff_window_closed";
    }
    const { hostedDomain } = config.staff;
    // A window for Grasp's admin alone offers no staff sign-in (config.ts).
    return hostedDomain === undefined
      ? "provider_unknown"
      : checkGoogle(claims, hostedDomain);
  }
  return "provider_unknown";
};
