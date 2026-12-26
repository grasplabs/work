/**
 * The sign-in config and IdP secrets the tests run with: a client at
 * `https://acme.grasp.test` with both an Entra tenant and a Google Workspace,
 * and Grasp's staff signing in with Google. Imported by vite.config.ts
 * (Node) and by the tests (workerd), so it only holds data.
 */
import { acmeTenant } from "../../connect/test/provider-config.ts";

export const clientOrigin = "https://acme.grasp.test";

/**
 * Where the tests' Apps' addresses are, their `APPS_ORIGIN`
 * (@grasp-os/shared/app-addresses), in the shape the deployer gives a
 * hosted client's: one label per App, ending in the client's id, on a
 * site of their own apart from Grasp's, as `graspusercontent.com` is.
 */
export const testAppsOrigin = "https://*-acme.graspusercontent.test";

/**
 * The Apps' addresses of a local stack whose core is reached at `core`
 * (`http://localhost:8787`): one label each below `apps.localhost`, which
 * every browser and Node resolve to this machine by themselves, at core's
 * own port. As in production, every App's address is of one site, and
 * Grasp's (`localhost`) of another.
 */
export const localAppsOrigin = (core: string): string =>
  core.replace("//localhost", "//*.apps.localhost");

/**
 * The one address the tests' organization receives mail at, its
 * `MAIL_INBOX` (src/platform/mail.ts): mail for an email trigger or a run's reply
 * adds `+` and a tag (@grasp-os/shared/inbound-mail).
 */
export const testInbox = "acme@inbound.grasp.test";

// The same tenant connect's fake Entra knows, so people connect accounts
// from the tenant they sign in from.
export { acmeTenant, otherTenant } from "../../connect/test/provider-config.ts";
/** Grasp's Google Workspace, by its primary domain. */
export const staffDomain = "grasp.test";

export const entraClient = { id: "grasp-os-entra-app", secret: "entra-secret" };
export const googleClient = {
  id: "grasp-os-google-app",
  secret: "google-secret",
};

export const signInConfig = {
  origin: clientOrigin,
  domains: ["acme.test"],
  admins: ["ada@acme.test"],
  entra: { tenantId: acmeTenant, clientId: entraClient.id },
  google: { hostedDomain: "acme.test", clientId: googleClient.id },
  staff: { clientId: googleClient.id, hostedDomain: staffDomain },
};

export const testSignIn = {
  SIGN_IN: signInConfig,
  ENTRA_CLIENT_SECRET: entraClient.secret,
  GOOGLE_CLIENT_SECRET: googleClient.secret,
  APPS_ORIGIN: testAppsOrigin,
};

/** Where the fake IdP runs for `vp run dev`; e2e/stack.ts picks the e2e one. */
export const localIdpPort = 8788;
export const localIdpOrigin = `http://localhost:${localIdpPort}`;

/** Who is admin when they join a local stack. */
export const localAdmin = "admin@acme.test";

/**
 * The one Grasp staff member of a local stack, who signs in with Google
 * through Grasp's Workspace.
 */
export const localStaff = `staff@${staffDomain}`;

/**
 * Core's sign-in vars for a local stack at `origin`: the client's Entra
 * tenant, answered by the fake IdP (test/idp-worker.ts) at `idpOrigin`, so
 * people sign in through the product as they do in production; and
 * Grasp's staff ({@link localStaff}) with Google through Grasp's
 * Workspace, answered by the same fake IdP. Only test values.
 */
export const localSignIn = (origin: string, idpOrigin = localIdpOrigin) => ({
  SIGN_IN: {
    origin,
    domains: ["acme.test"],
    admins: [localAdmin],
    entra: { tenantId: acmeTenant, clientId: entraClient.id },
    staff: { clientId: googleClient.id, hostedDomain: staffDomain },
  },
  ENTRA_CLIENT_SECRET: entraClient.secret,
  GOOGLE_CLIENT_SECRET: googleClient.secret,
  DEV_IDP_ORIGIN: idpOrigin,
});
