// Where Google and Microsoft Entra ID answer an OpenID client: fixed rather
// than discovered, so signing in fetches no discovery document. Core signs
// in with them directly where it has its own OAuth apps (on-prem, a local
// stack); the router's sign-in broker does for every Grasp-hosted
// deployment (@grasp-os/shared/sign-in-broker).

/** An OpenID provider's issuer and the endpoints a client calls. */
export interface IdentityProviderEndpoints {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksEndpoint: string;
}

/**
 * Google's, for every Google account, at Google's own URLs, unless a
 * local stand-in answers at `localOrigin`, under its `/google`.
 */
export const googleEndpoints = (
  localOrigin?: string
): IdentityProviderEndpoints => {
  const base = localOrigin === undefined ? undefined : `${localOrigin}/google`;
  const issuer = base ?? "https://accounts.google.com";
  return {
    issuer,
    authorizationEndpoint: `${issuer}/o/oauth2/v2/auth`,
    tokenEndpoint: `${base ?? "https://oauth2.googleapis.com"}/token`,
    jwksEndpoint: `${base ?? "https://www.googleapis.com"}/oauth2/v3/certs`,
  };
};

/** Where Microsoft Entra ID answers. */
export const microsoftOrigin = "https://login.microsoftonline.com";

/**
 * Entra's for tenant `tenantId`, at `origin` (Microsoft's, unless a local
 * stand-in answers): the tenant's own issuer, not `common`, so an ID token
 * from any other tenant carries another `iss` and fails verification.
 */
export const entraEndpoints = (
  origin: string,
  tenantId: string
): IdentityProviderEndpoints => {
  const base = `${origin}/${tenantId}`;
  return {
    issuer: `${base}/v2.0`,
    authorizationEndpoint: `${base}/oauth2/v2.0/authorize`,
    tokenEndpoint: `${base}/oauth2/v2.0/token`,
    jwksEndpoint: `${base}/discovery/v2.0/keys`,
  };
};
