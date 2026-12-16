/**
 * The tenants and Grasp's OAuth apps the fake providers know, in connect's
 * tests and in core's, which run the real connect. Imported by the vite
 * configs (Node) and the tests (workerd), so it only holds data.
 */
export const acmeTenant = "11111111-1111-4111-8111-111111111111";
export const otherTenant = "33333333-3333-4333-8333-333333333333";
export const acmeDomain = "acme.test";

/** Grasp's apps at the providers, as set on connect in the tests. */
export const clients = {
  microsoft: { id: "grasp-connect-entra", secret: "entra-connect-secret" },
  google: { id: "grasp-connect-google", secret: "google-connect-secret" },
  /** The directory's own Entra app and Google client. */
  microsoftDirectory: {
    id: "grasp-directory-entra",
    secret: "entra-directory-secret",
  },
  googleDirectory: {
    id: "grasp-directory-google",
    secret: "google-directory-secret",
  },
  /** The documents' own Entra app and Google client. */
  microsoftDocuments: {
    id: "grasp-documents-entra",
    secret: "entra-documents-secret",
  },
  googleDocuments: {
    id: "grasp-documents-google",
    secret: "google-documents-secret",
  },
} as const;

/** The key the tests' connections to an MCP server hold for it. */
export const testServerKey = "test-server-key";

/**
 * The client's own Teams bot, as set on connect in the tests: its Entra
 * app, in the client's tenant, and its secret, which test/bot-connector.ts
 * knows.
 */
export const teamsBot = {
  id: "acme-teams-bot",
  tenant: acmeTenant,
  secret: "acme-teams-bot-secret",
} as const;

/** Grasp's apps at the apps, the suites' included, as test/app-provider.ts knows them. */
export const appClients = {
  "sample-oauth": { id: "grasp-sample-oauth", secret: "sample-oauth-secret" },
  "sample-tenant": {
    id: "grasp-sample-tenant",
    secret: "sample-tenant-secret",
  },
  "sample-company": {
    id: "grasp-sample-company",
    secret: "sample-company-secret",
  },
  // The suites' connectors declare their sign-ins, as an app does.
  microsoft: clients.microsoft,
  google: clients.google,
  // A built-in that signs in with Grasp's app at its vendor, by its name.
  "connector:sample-notes": {
    id: "grasp-sample-notes",
    secret: "sample-notes-secret",
  },
  // Another, at a vendor with no revocation endpoint.
  "connector:sample-wiki": {
    id: "grasp-sample-wiki",
    secret: "sample-wiki-secret",
  },
} as const;
