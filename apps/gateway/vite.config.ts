import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defaultExclude, defineProject } from "vite-plus";

import { connectStandInScript } from "./test/connect-stand-in.ts";

export default defineProject({
  test: {
    // No module cache on disk: the root vite.config.ts says why.
    fsModuleCache: false,
    // Fails the suite when it isn't running in workerd.
    setupFiles: ["../../scripts/assert-workerd.ts"],
    // Pure logic runs in Node (the root config's `scripts`).
    exclude: [...defaultExclude, "**/*.node.test.ts"],
  },
  plugins: [
    cloudflareTest({
      // No dispatch namespace runs locally: the tests give the gateway a
      // stand-in for it (test/gateway.test.ts). The mail's bindings are
      // local ones (test/mail.test.ts): Email Sending keeps what it
      // is given, and the rate limit lets one mail a minute through; the
      // builds' limit is production's (test/builder.test.ts stands in for
      // it where it counts).
      miniflare: {
        compatibilityDate: "2026-09-15",
        compatibilityFlags: ["enable_request_signal"],
        // workerd has no jurisdictions (src/mail-quota.ts); the builder's
        // version is its deploy's (deploy-platform).
        bindings: {
          STAGE: "staging",
          DURABLE_OBJECT_JURISDICTION: "none",
          BUILDER_VERSION: "the builder's version",
        },
        // The package builder's bucket and objects; no container runs
        // locally, so its tests stop at the objects (test/builder.test.ts).
        r2Buckets: ["PACKAGES"],
        durableObjects: {
          MAIL_QUOTA: { className: "MailQuota", useSQLite: true },
          BUILDERS: { className: "BuilderInstance", useSQLite: true },
        },
        // A connect the gateway reaches over real RPC
        // (test/connect-stand-in.ts), behind the tests' stand-in namespace.
        serviceBindings: { CONNECT_STAND_IN: "connect-stand-in" },
        workers: [
          {
            name: "connect-stand-in",
            modules: true,
            script: connectStandInScript,
            compatibilityDate: "2026-09-15",
          },
        ],
        ratelimits: {
          MAIL_LIMIT: { namespace_id: "1", simple: { limit: 1, period: 60 } },
          BUILD_LIMIT: { namespace_id: "2", simple: { limit: 20, period: 60 } },
        },
        email: {
          send_email: [
            {
              name: "MAIL",
              allowed_sender_addresses: [
                "onboarding@mail.staging.joingrasp.app",
              ],
            },
            {
              name: "TEAMMATE_MAIL",
            },
          ],
        },
      },
      main: "./src/index.ts",
    }),
  ],
});
