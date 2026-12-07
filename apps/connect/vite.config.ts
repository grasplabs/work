import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineProject } from "vite-plus";

import { startCompanyNetwork } from "./test/company-network-fake.ts";
import {
  testClientConnectorFile,
  testClientDraftConnectorFile,
  testClientTemplateDraftConnectorFile,
  testClientProbeConnectorFile,
  testConnectorsFile,
  testUrlConnectorFile,
} from "./test/global-setup.ts";
import {
  appClients,
  clients,
  teamsBot,
  testComposioKey,
} from "./test/provider-config.ts";

const migrations = await readD1Migrations(
  `${import.meta.dirname}/src/db/migrations`
);

/**
 * The live smoke tests' tenant and workspace (test/*.live.test.ts), passed
 * on only when set: without them, they are skipped.
 */
const smokeBindings = Object.fromEntries(
  [
    "M365_SMOKE_ACCESS_TOKEN",
    "M365_SMOKE_MAILBOX",
    "M365_SMOKE_DRIVE",
    "M365_SMOKE_WRITES",
    "M365_SMOKE_FOREIGN_FOLDER",
    "GOOGLE_SMOKE_ACCESS_TOKEN",
    "GOOGLE_SMOKE_MAILBOX",
    "GOOGLE_SMOKE_CALENDAR",
    "GOOGLE_SMOKE_DRIVE",
    "GOOGLE_SMOKE_WRITES",
    "MCP_LIVE_CONNECTOR",
    "MCP_LIVE_CALLBACK",
    "MCP_LIVE_READ",
    "MCP_LIVE_READ_INPUT",
    "MCP_LIVE_WRITE",
    "MCP_LIVE_WRITE_INPUT",
    "RECORD_CREDENTIAL",
  ].flatMap((name) => {
    const value = process.env[name];
    return value === undefined || value === "" ? [] : [[name, value]];
  })
);

/**
 * `CONNECT_WALK_ALL=1` walks every order of the Composio tool-sync tests
 * (test/composio-connections.test.ts) instead of a sample: minutes, so
 * for local runs.
 */
const walkAll: Record<string, string> =
  process.env.CONNECT_WALK_ALL === "1" ? { CONNECT_WALK_ALL: "1" } : {};

/**
 * The system inside the client's network the tests reach through the
 * company network (test/company-network-fake.ts): its origin.
 */
const companyNetworkOrigin = await startCompanyNetwork();

/** Seals the tests' tokens: 32 bytes, in base64, as a real key is. */
const testTokenKey = btoa("test-token-key-of-exactly-32-b!!");

export default defineProject({
  resolve: {
    alias: {
      // The tests' connectors: the release's and the sample one (see the
      // setup).
      "#connectors": testConnectorsFile,
      // A connector made from a URL, as core builds it (see the setup).
      "#test-url-connector": testUrlConnectorFile,
      // A connector a client built in Grasp, as core builds it (see the
      // setup).
      "#test-client-connector": testClientConnectorFile,
      // One with `probe.*` tools, which connect runs once it is approved.
      "#test-client-probe-connector": testClientProbeConnectorFile,
      // A draft of one, which connect replays against its fixtures.
      "#test-client-draft-connector": testClientDraftConnectorFile,
      // One whose host is a template.
      "#test-client-template-draft-connector":
        testClientTemplateDraftConnectorFile,
    },
  },
  test: {
    // No module cache on disk: the root vite.config.ts says why.
    fsModuleCache: false,
    // Its tests, in workerd; build.test.ts is Node's (the root's `scripts`).
    include: ["test/**/*.test.ts"],
    // Builds the connectors the tests load, once per run.
    globalSetup: ["./test/global-setup.ts"],
    // Checks the runtime is workerd, then brings the connect database up to
    // the committed migrations: one after the other, as listed (Vitest's
    // default runs them at once), so the check reports before the
    // migrations fail on their `cloudflare:` imports.
    setupFiles: [
      "../../scripts/assert-workerd.ts",
      "./test/apply-migrations.ts",
    ],
    sequence: { setupFiles: "list" },
    // Logs go straight to workerd's output, not to Vitest: one from another
    // request than the test's could leave the file waiting forever (see
    // core's vite.config.ts).
    disableConsoleIntercept: true,
    // Tests run in workerd alongside core's, which build Apps and run
    // workflows and so load the machine; Vitest's 5 s default is too short
    // there. The same default as core's (vite.config.ts).
    testTimeout: 60_000,
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Tests run fully local, including in CI without Cloudflare credentials.
      remoteBindings: false,
      miniflare: {
        bindings: {
          // workerd has no Cloudflare jurisdiction (src/clock.ts).
          DURABLE_OBJECT_JURISDICTION: "none",
          CAPABILITY_SIGNING_KEY:
            "test-capability-signing-key-of-32-chars-or-more",
          // As while rotating keys.
          CAPABILITY_SIGNING_KEY_PREVIOUS:
            "test-previous-signing-key-of-32-chars-or-more",
          TOKEN_ENCRYPTION_KEY: testTokenKey,
          // Grasp's OAuth apps, as test/oauth-provider.ts knows them.
          MICROSOFT_DIRECTORY_CLIENT_ID: clients.microsoftDirectory.id,
          MICROSOFT_DIRECTORY_CLIENT_SECRET: clients.microsoftDirectory.secret,
          MICROSOFT_DOCUMENTS_CLIENT_ID: clients.microsoftDocuments.id,
          MICROSOFT_DOCUMENTS_CLIENT_SECRET: clients.microsoftDocuments.secret,
          GOOGLE_DIRECTORY_CLIENT_ID: clients.googleDirectory.id,
          GOOGLE_DIRECTORY_CLIENT_SECRET: clients.googleDirectory.secret,
          GOOGLE_DOCUMENTS_CLIENT_ID: clients.googleDocuments.id,
          GOOGLE_DOCUMENTS_CLIENT_SECRET: clients.googleDocuments.secret,
          // Grasp's apps at the apps, as test/app-provider.ts knows them.
          APP_OAUTH_CLIENTS: JSON.stringify(appClients),
          // Grasp's key for Composio, as test/composio-api.ts checks it.
          COMPOSIO_API_KEY: testComposioKey,
          // The client's own Teams bot, as test/bot-connector.ts knows it.
          TEAMS_BOT_ID: teamsBot.id,
          TEAMS_BOT_TENANT_ID: teamsBot.tenant,
          TEAMS_BOT_SECRET: teamsBot.secret,
          CONNECT_MIGRATIONS: migrations,
          COMPANY_NETWORK_TEST_ORIGIN: companyNetworkOrigin,
          ...smokeBindings,
          ...walkAll,
        },
        // The route into the company network, as on-prem: a workerd network
        // of its own that allows only the approved address
        // (src/company-network.ts).
        serviceBindings: {
          COMPANY_NETWORK: { network: { allow: ["127.0.0.1/32"] } },
        },
      },
    }),
  ],
});
