import { generateKeyPairSync } from "node:crypto";
import { builtinModules } from "node:module";

import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import type { ShippedModel } from "@grasp-os/embed/model-files";
import { defaultExclude, defineProject } from "vite-plus";
import type { UserWorkspaceConfig } from "vite-plus";

import { int8Model } from "../../packages/embed/test/test-model-files.ts";
import { oxcParseTestConfig } from "../../packages/runtime/oxc-parse-test-config.ts";
import { appClients } from "../connect/test/provider-config.ts";
import { digestModuleOf, testBlueprintsModule } from "./build-blueprints.ts";
import { buildSteps, lastBuildStep } from "./build-steps.ts";
import { connectBundle, connectModules } from "./test/build-connect.ts";
import { testVersionModule } from "./test/compiler-version.ts";
import {
  connectClient,
  connectProvidersScript,
  connectVersionMetadata,
  platformAnthropicKey,
  platformMistralKey,
  platformElevenLabsKey,
  directoryClient,
  documentsClient,
  googleConnectClient,
  googleDirectoryClient,
  platformOpenAiKey,
  slackApp,
  teamsBot,
} from "./test/connect-providers.ts";
import {
  linearService,
  sampleNotesInstallPage,
} from "./test/linear-service.ts";
import { logoDevTestKey } from "./test/logo-dev-fake.ts";
import {
  npmService,
  packageBuilderControl,
  packageBuilderService,
} from "./test/package-builder-service.ts";
import { shippedModelPlugin } from "./test/shipped-model-plugin.ts";
import { testInbox, testSignIn } from "./test/sign-in-config.ts";
import { testAssets } from "./test/test-run.ts";
import { withNoBackgroundCompile } from "./workerd-v8-flags.ts";

// Background compilation off in the tests' workerd (workerd-v8-flags.ts).
process.env.MINIFLARE_WORKERD_V8_FLAGS = withNoBackgroundCompile(
  process.env.MINIFLARE_WORKERD_V8_FLAGS
);

const coreMigrations = await readD1Migrations(
  `${import.meta.dirname}/src/db/core/migrations`
);
const connectMigrations = await readD1Migrations(
  `${import.meta.dirname}/../connect/src/db/migrations`
);

/**
 * Core's step limit in tests: well above what any test workflow takes,
 * but low enough to reach.
 */
const testStepLimit = 60;

/** Shared by core and connect, as in a deployment. */
const capabilitySigningKey = "test-capability-signing-key-of-32-chars-or-more";

/**
 * The tests that run the compiler on whole Apps: the App compiler's,
 * and the App sandbox's, which builds each App's server code. They run as
 * their own project (vite.pages.config.ts), after the others, so their
 * long compiles don't starve the light tests of CPU.
 */
export const pageTests = [
  "test/page*.test.ts",
  "test/app-releases*.test.ts",
  "test/migration-run.test.ts",
  "test/app-functions.test.ts",
  "test/app-packages.test.ts",
  "test/app-packages-bundling.test.ts",
  "test/app-invocation-isolation.test.ts",
  "test/release-retention.test.ts",
  "test/release-controls.test.ts",
  "test/app-publish-stores.test.ts",
  "test/app-publish.test.ts",
  "test/draft-publish.test.ts",
  "test/app-tests.test.ts",
  "test/app-test-live*.test.ts",
  "test/draft-runs.test.ts",
  "test/app-files-*.test.ts",
  "test/resource-bindings*.test.ts",
  "test/brain-recall-code.test.ts",
  "test/brain-skills-code.test.ts",
  "test/brain-entities-code.test.ts",
  "test/brain-writes-code.test.ts",
  "test/resource-connectors*.test.ts",
  "test/sealed-workflow-starts*.test.ts",
  "test/definition-export.test.ts",
  "test/workflow-query-subscriptions.test.ts",
  "test/agent-apps.test.ts",
  "test/agent-app-functions.test.ts",
  "test/workflow-app-functions.test.ts",
  "test/workflow-app-calls.test.ts",
  "test/agent-builds*.test.ts",
  "test/app-chat-build.test.ts",
  "test/app-preview.test.ts",
  "test/app-preview-rebuilds.test.ts",
  "test/workflow-ai-steps.test.ts",
  "test/decisions.test.ts",
  "test/decision-confirmations.test.ts",
  "test/decision-deadlines.test.ts",
  "test/saved-builds.test.ts",
  "test/app-gate.test.ts",
  "test/workflow-overview.test.ts",
  "test/email-trigger-messages.test.ts",
  "test/mail-ingress.test.ts",
  "test/run-retention.test.ts",
  "test/run-controls.test.ts",
  "test/run-summary.test.ts",
  "test/run-history.test.ts",
  "test/run-object.test.ts",
  "test/rpc-targets.test.ts",
  "test/app-function-calls.test.ts",
  "test/workflow-schema-builds.test.ts",
  "test/type-check-parity.test.ts",
];

/** Core's Worker test setup, shared by each of core's test projects. */
export const coreProject = (
  test: UserWorkspaceConfig["test"],
  {
    sandboxSocket,
    builderSocket,
    bindings = {},
    services = {},
    model = int8Model,
  }: {
    /**
     * For the on-prem project: the sandbox supervisor's socket, read when
     * its pool starts, which core's `SANDBOX_HOST` is bound to, as on-prem
     * binds it, instead of running App code unbounded.
     */
    sandboxSocket?: () => string;
    /**
     * For the on-prem project: the package builder's socket, beside the
     * supervisor's, which core's `PACKAGE_BUILDER` is bound to, as
     * on-prem binds it, instead of the builder answered in Node
     * (test/package-builder-service.ts).
     */
    builderSocket?: () => string;
    /** Bindings a project adds to the tests' env, such as a run's size. */
    bindings?: Record<string, unknown>;
    /**
     * Services a project binds, each answered in Node, such as the
     * evaluation's local model files (vite.brain-eval.config.ts).
     */
    services?: Record<
      string,
      (request: Request) => Response | Promise<Response>
    >;
    /**
     * The embedding model core runs as the one it ships
     * (test/shipped-model-plugin.ts): the embed package's int8 test model
     * unless a project names another, its files put in `MODEL_FILES` as
     * each file starts (start-each-file.ts), so core embeds as a
     * deployment does.
     */
    model?: ShippedModel;
  } = {}
) =>
  defineProject({
    test: {
      // No module cache on disk: the root vite.config.ts says why.
      fsModuleCache: false,
      // Writes the assets the tests serve and bundles connect, once per run,
      // so each project also runs on its own.
      globalSetup: [
        "./test/global-setup.ts",
        ...(sandboxSocket === undefined ? [] : ["./test/sandbox-setup.ts"]),
      ],
      // A worker's test files share one runtime, which loads core once:
      // starting workerd and loading core took longer than most files'
      // tests. Each file still starts with empty storage and the env as
      // configured here (start-each-file.ts), after a check that the
      // runtime is workerd.
      isolate: false,
      setupFiles: [
        "../../scripts/assert-workerd.ts",
        "./test/start-each-file.ts",
      ],
      // Logs go straight to workerd's output, not to Vitest over RPC. A log
      // from another request (a workflow run, a cron run, a Durable
      // Object) can't use the test's socket, so the pool holds it until the
      // test next sends something; one logged after the file's last message
      // was never sent, and the file waited for its reply forever.
      disableConsoleIntercept: true,
      // Tests here build Apps and run workflows in workerd, which takes far
      // longer than Vitest's 5 s default, most of all on a loaded CI runner.
      testTimeout: 60_000,
      // Microsoft's Teams SDK, under the Teams adapter, is CommonJS that
      // requires dual packages (msal-node, lru-cache) the tests' module
      // fallback can't load: bundled first, as Wrangler bundles it for the
      // Worker, so each require resolves. Node's built-ins stay imports,
      // which workerd's nodejs_compat serves.
      //
      // The rest are bundled for speed: each worker's runtime fetches every
      // module it loads from Vitest one request at a time, and these
      // libraries are thousands of small ones (pi-ai's TypeBox alone over
      // 500). Bundled, a worker loads core in less than half the requests
      // (some 1,400 instead of 3,400), which six workers on a CI runner
      // all make at once. Every specifier core imports from them is
      // listed: one left off still loads, module by module, but as a second
      // copy of the library next to the bundled one.
      deps: {
        optimizer: {
          ssr: {
            enabled: true,
            include: [
              "@chat-adapter/teams",
              "zod",
              "drizzle-orm",
              "drizzle-orm/d1",
              "drizzle-orm/sqlite-core",
              "drizzle-orm/batch",
              "drizzle-orm/durable-sqlite",
              "@earendil-works/pi-ai",
              "@earendil-works/pi-ai/utils/transcript",
              "@earendil-works/pi-ai/models",
              "@earendil-works/pi-ai/utils/estimate",
              "@earendil-works/pi-ai/utils/event-stream",
              "@earendil-works/pi-ai/providers/faux",
              "@earendil-works/pi-ai/providers/anthropic.models",
              "@earendil-works/pi-ai/providers/google.models",
              "@earendil-works/pi-ai/providers/openrouter.models",
              "@earendil-works/pi-ai/providers/openai.models",
              "@earendil-works/pi-ai/providers/mistral.models",
              "@earendil-works/pi-ai/api/anthropic-messages",
              "@earendil-works/pi-ai/api/google-generative-ai",
              "@earendil-works/pi-ai/api/mistral-conversations",
              "@earendil-works/pi-ai/api/openai-completions",
              "@earendil-works/pi-ai/api/openai-responses",
              "@earendil-works/pi-durable",
              "@earendil-works/pi-durable/storage/sqlite/cloudflare",
              "@earendil-works/chord",
              "@earendil-works/chord/context",
              "better-auth/minimal",
              "better-auth/api",
              "better-auth/plugins/organization",
              "better-auth/plugins/organization/access",
              "better-auth/adapters/drizzle",
              "@better-auth/sso",
              "jose",
              "yaml",
              "@earendil-works/pi-schema",
              "@earendil-works/pi-schema/formats",
              "@orama/orama",
              "chat",
              "postal-mime",
              "csv-parse/sync",
            ],
            exclude: ["@opentelemetry/api"],
            rolldownOptions: {
              external: [
                ...builtinModules,
                ...builtinModules.map((name) => `node:${name}`),
              ],
            },
          },
        },
      },
      ...test,
      // Pure logic runs in Node (the root config's `scripts`).
      exclude: [...(test?.exclude ?? defaultExclude), "**/*.node.test.ts"],
      // Setup files one after another, as listed (Vitest's default runs
      // them at once): the check of the runtime reports before
      // start-each-file.ts fails on its `cloudflare:` imports.
      sequence: { ...test?.sequence, setupFiles: "list" },
    },
    // The built-ins the global setup embeds, the tests' own included, in a
    // module of their own: core's build ships dist/blueprints.js. The
    // version of the compiler it builds into the tests' assets likewise,
    // and the tests' own shipped skills (core ships src/release-skills.ts).
    resolve: {
      alias: [
        { find: /^#blueprints$/u, replacement: testBlueprintsModule },
        {
          find: /^#blueprints-digest$/u,
          replacement: digestModuleOf(testBlueprintsModule),
        },
        { find: /^#version$/u, replacement: testVersionModule },
        {
          find: /^#shipped-skills$/u,
          replacement: `${import.meta.dirname}/test/fixtures/skills/skills.ts`,
        },
        ...oxcParseTestConfig.alias,
      ],
    },
    plugins: [
      shippedModelPlugin(model),
      // Read when the pool starts, after the global setup wrote the bundle.
      cloudflareTest(() => ({
        wrangler: { configPath: "./wrangler.jsonc" },
        // Core's test Worker: core as deployed, its Brain's work held.
        main: "./test/core-worker.ts",
        // Tests run fully local, including in CI without Cloudflare credentials.
        miniflare: {
          // The embed package's test model's files as bytes, for the
          // Brain's permission harness (test/brain-surfaces.ts).
          modulesRules: [
            ...oxcParseTestConfig.modulesRules,
            { type: "Data", include: ["**/*.bin"] },
          ],
          // The embed package's breakable embedder of the int8 test model
          // (test/core-worker.ts), which recall by meaning's test puts in
          // EMBEDDER's place (test/brain-meaning.test.ts).
          durableObjects: {
            BREAKABLE_EMBEDDER: {
              className: "BreakableEmbedder",
              useSQLite: true,
            },
          },
          bindings: {
            ROUTER_SECRET: "test-router-secret",
            BETTER_AUTH_SECRET: "test-better-auth-secret-of-32-chars-or-more",
            ADMIN_CALL_SECRET: "test-admin-call-secret-of-32-chars-or-more",
            CAPABILITY_SIGNING_KEY: capabilitySigningKey,
            ERASURE_KEY: "test-erasure-key-of-32-chars-or-more",
            ...testSignIn,
            // The client's Teams bot, so its door is open
            // (src/channels/door.ts).
            TEAMS_BOT_ID: teamsBot.id,
            // The client's Slack app, so its door is open too.
            SLACK_SIGNING_SECRET: slackApp.signingSecret,
            // A live-read budget a test spends in dozens of reads
            // (src/app.ts, test/page-client-load.test.ts).
            LIVE_READ_LIMITS: "50/300",
            // The gateway runs call the model through; tests fake the AI binding.
            // Who core's mail is from (src/mail.ts); tests capture what
            // the EMAIL binding is given (test/mail-capture.ts).
            MAIL_FROM: {
              name: "Stephen at Grasp",
              address: "onboarding@mail.grasp.test",
            },
            // The address the organization receives mail at (src/mail.ts).
            MAIL_INBOX: testInbox,
            // workerd doesn't implement Durable Object jurisdictions.
            DURABLE_OBJECT_JURISDICTION: "none",
            // Plain workerd: no CPU limit on Code Mode's isolates.
            RUNTIME_PROFILE: "workerd",
            // No sandbox supervisor in tests but the on-prem project's: App
            // code is inspected in the test's own workerd, where a busy loop
            // would hold it (src/sandboxed.ts). scripts/workerd-sandbox.test.ts
            // tests the supervisor on plain workerd. The on-prem project
            // accepts it too, for what no sandbox runs yet (the page
            // compiler, App tests, an App's server object): wherever one
            // does, a bound SANDBOX_HOST comes first, so App code still runs
            // in its sessions there.
            SANDBOX_IN_PROCESS: "unbounded",
            // So the test of a call that never ends doesn't wait a minute.
            APP_CALL_TIMEOUT_MS: "10000",
            // The quota limits, the step limit lowered so a test reaches it
            // (src/workflows/quotas.ts); tests of the others set their own.
            TEST_QUOTA_LIMITS: { workflowSteps: testStepLimit },
            // So a run waiting on a held side effect checks again at once.
            WORKFLOW_OFF_WAIT_MS: "250",
            CORE_MIGRATIONS: coreMigrations,
            CONNECT_MIGRATIONS: connectMigrations,
            ...bindings,
          },
          // Connect's database, as CONNECT_DB, so the setup can migrate it.
          d1Databases: { CONNECT_DB: "grasp-os-connect" },
          // The outside systems connect reaches, so tests can plan how
          // they answer and read what they did (test/mail-server.ts).
          serviceBindings: {
            ...services,
            CONNECT_PROVIDERS: "connect-providers",
            DECISION_CONNECT: "decision-connect",
            ...(sandboxSocket === undefined
              ? {}
              : {
                  SANDBOX_HOST: {
                    external: { address: `unix:${sandboxSocket()}`, http: {} },
                  },
                }),
            // The package builder (src/packages/builder.ts): the real one,
            // answered in Node, with what a test sets of it
            // (test/package-builder.ts); on-prem, the supervisor's own.
            PACKAGE_BUILDER:
              builderSocket === undefined
                ? packageBuilderService
                : {
                    external: { address: `unix:${builderSocket()}`, http: {} },
                  },
            PACKAGE_BUILDER_CONTROL: packageBuilderControl,
          },
          // A stand-in frontend and the App compiler, written by the
          // global setup into this run's own directory.
          assets: { directory: testAssets },
          // The real connect Worker behind the CONNECT service binding,
          // bundled by the global setup. Given as its modules, read here: a
          // `scriptPath` fails to start in the test pool.
          workers: [
            {
              name: "grasp-os-connect",
              modulesRoot: connectBundle,
              modules: connectModules(connectBundle),
              compatibilityDate: "2026-09-15",
              compatibilityFlags: [
                "nodejs_compat",
                "global_fetch_strictly_public",
              ],
              bindings: {
                DURABLE_OBJECT_JURISDICTION: "none",
                // Its version metadata, as Cloudflare gives a deployed
                // connect: the version core names for it.
                CF_VERSION_METADATA: connectVersionMetadata,
                CAPABILITY_SIGNING_KEY: capabilitySigningKey,
                TOKEN_ENCRYPTION_KEY: btoa("test-token-key-of-exactly-32-b!!"),
                MICROSOFT_DIRECTORY_CLIENT_ID: directoryClient.id,
                MICROSOFT_DIRECTORY_CLIENT_SECRET: directoryClient.secret,
                MICROSOFT_DOCUMENTS_CLIENT_ID: documentsClient.id,
                MICROSOFT_DOCUMENTS_CLIENT_SECRET: documentsClient.secret,
                // The suites' connectors declare their sign-ins, so their
                // clients are their entries here: Microsoft 365's, which
                // Entra there knows, and Google Workspace's, which the
                // fake Google there knows (Stephen's eval on Google
                // connects through it), and `sample-notes`'s, which signs
                // in with Grasp's app at its vendor and names the page
                // where that app is installed.
                APP_OAUTH_CLIENTS: JSON.stringify({
                  microsoft: connectClient,
                  google: googleConnectClient,
                  "connector:sample-notes": {
                    ...appClients["connector:sample-notes"],
                    install: sampleNotesInstallPage,
                  },
                }),
                // The directory's own Google client (connect's providers.ts).
                GOOGLE_DIRECTORY_CLIENT_ID: googleDirectoryClient.id,
                GOOGLE_DIRECTORY_CLIENT_SECRET: googleDirectoryClient.secret,
                // The client's Teams bot, which Entra and the Bot Connector
                // in test/connect-providers.ts know.
                TEAMS_BOT_ID: teamsBot.id,
                TEAMS_BOT_TENANT_ID: teamsBot.tenant,
                TEAMS_BOT_SECRET: teamsBot.secret,
                // Its Slack app, which the fake Slack there knows.
                SLACK_BOT_TOKEN: slackApp.botToken,
                // Grasp's own keys at OpenAI, Anthropic, Mistral and
                // ElevenLabs for platform features, which the fakes there
                // take once a test plans for them (OpenAI's transcription
                // and Mistral's and ElevenLabs's speech answer unplanned).
                OPENAI_API_KEY: platformOpenAiKey,
                ANTHROPIC_API_KEY: platformAnthropicKey,
                MISTRAL_API_KEY: platformMistralKey,
                ELEVENLABS_API_KEY: platformElevenLabsKey,
                // Grasp's logo.dev key, which the fake logo.dev there takes.
                LOGO_DEV_SECRET_KEY: logoDevTestKey,
              },
              d1Databases: { DB: "grasp-os-connect" },
              // Its clock (connect's src/clock.ts), each sync source's index
              // (connect's src/sync-index.ts), and the writes of each run of
              // a connector that can write (connect's src/call-writes.ts).
              durableObjects: {
                CLOCK: { className: "Clock", useSQLite: true },
                SYNC_INDEX: { className: "SyncIndex", useSQLite: true },
                CALL_WRITES: { className: "CallWrites", useSQLite: true },
              },
              // Its native connectors, each loaded into an isolate of its
              // own per call (connect's src/connectors.ts), as deployed.
              workerLoaders: { LOADER: {} },
              // Entra and the other providers, as connect reaches them
              // (test/connect-providers.ts).
              outboundService: "connect-providers",
            },
            {
              // A separately approved deployment. The ordinary connect
              // Worker above stays on its default (disabled) profile.
              name: "decision-connect",
              modulesRoot: connectBundle,
              modules: connectModules(connectBundle),
              compatibilityDate: "2026-09-15",
              compatibilityFlags: [
                "nodejs_compat",
                "global_fetch_strictly_public",
              ],
              bindings: Object.freeze({
                RUNTIME_PROFILE: "cloudflare",
                DURABLE_OBJECT_JURISDICTION: "none",
                LINKUP_API_KEY: "test-search-key",
                WEB_SEARCH_DAILY_MILLIDOLLARS: "100",
                LINKUP_PROCESSING_POLICY: "standard",
                VERTEX_DECISION_APPROVED: "true",
                VERTEX_DECISION_PROJECT: "approved-project",
                VERTEX_DECISION_SERVICE_ACCOUNT: JSON.stringify({
                  type: "service_account",
                  project_id: "approved-project",
                  client_email: "service@example.test",
                  private_key: generateKeyPairSync("rsa", {
                    modulusLength: 2048,
                  }).privateKey.export({ format: "pem", type: "pkcs8" }),
                }),
                CAPABILITY_SIGNING_KEY: capabilitySigningKey,
                OPENAI_API_KEY: platformOpenAiKey,
                TOKEN_ENCRYPTION_KEY: btoa("test-token-key-of-exactly-32-b!!"),
                APP_OAUTH_CLIENTS: JSON.stringify({
                  google: googleConnectClient,
                }),
              }),
              workerLoaders: { LOADER: {} },
              d1Databases: { DB: "grasp-os-connect" },
              outboundService: "connect-providers",
            },
            {
              name: "connect-providers",
              modules: true,
              script: connectProvidersScript,
              compatibilityDate: "2026-09-15",
              // Linear's MCP server, and the npm registry the package
              // builder reads too, in Node (test/linear-service.ts,
              // test/package-builder-service.ts).
              serviceBindings: { LINEAR: linearService, NPM: npmService },
              // A fake provider sees its sender drop a request: a bridged
              // one its caller going away, any other connect stopping it
              // (test/ai-providers-fake.ts).
              compatibilityFlags: ["enable_request_signal"],
            },
          ],
        },
      })),
    ],
  });

/**
 * Core's build (build-steps.ts): Vite+ runs the steps at once, and
 * `build` last. Not cached: the frontend's build empties what three of
 * them write.
 */
const build = {
  ...Object.fromEntries(
    Object.entries(buildSteps).map(([name, command]) => [
      `build:${name}`,
      { command, cache: false },
    ])
  ),
  build: {
    command: lastBuildStep,
    dependsOn: Object.keys(buildSteps).map((name) => `build:${name}`),
    cache: false,
  },
};

export default {
  ...coreProject({
    exclude: [
      ...defaultExclude,
      ...pageTests,
      // With the sandbox supervisor bound: vite.on-prem.config.ts.
      "test/on-prem/**",
      // The Brain evaluation, on request only: vite.brain-eval.config.ts.
      "test/brain-eval.test.ts",
      "test/brain-eval-turns.test.ts",
      // The Brain evaluation against a real model, which costs money, on
      // request only: vite.brain-eval-model.config.ts.
      "test/brain-eval-model.test.ts",
      // The evaluation of extraction against a real model, which costs
      // money, on request only: vite.brain-eval-extraction.config.ts.
      "test/brain-eval-extraction.test.ts",
      // Stephen's eval, in a group of its own: vite.stephen.config.ts.
      "test/stephen-eval*.test.ts",
      // Stephen's eval against a real model, which costs money, on request
      // only: vite.stephen-model.config.ts.
      "test/stephen-real-model.test.ts",
      // Paid chat quality trials run only with vite.chat-quality.config.ts.
      "test/chat-quality-real-model.test.ts",
    ],
  }),
  run: { tasks: build },
};
