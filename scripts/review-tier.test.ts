/**
 * How much review a pull request gets (review-tier.ts): its complexity
 * from its size and spread, and the Security floor from what it touches.
 */
import { describe, expect, it } from "vite-plus/test";

import { assess, parseFiles } from "./review-tier.ts";
import type { ChangedFile } from "./review-tier.ts";

const changed = (filename: string, lines: number): ChangedFile => ({
  filename,
  additions: lines,
  deletions: 0,
});

const withTests = (testLines: number): string =>
  assess([
    changed("apps/core/src/chat/messages.ts", 40),
    changed("apps/core/test/chat-messages.test.ts", testLines),
  ]).complexity;

describe("ranking a pull request's complexity", () => {
  it("calls a small change in one place Low", () => {
    expect(
      assess([changed("apps/core/src/chat/messages.ts", 40)]).complexity
    ).toBe("Low");
  });

  it("calls a small change across two apps Medium", () => {
    expect(
      assess([
        changed("apps/core/src/chat/messages.ts", 20),
        changed("apps/web/src/chat/thread/thread.tsx", 20),
      ]).complexity
    ).toBe("Medium");
  });

  it("calls a large change High", () => {
    expect(
      assess([changed("apps/core/src/workflows/engine.ts", 1001)]).complexity
    ).toBe("High");
  });

  it("calls a change across four apps or packages High, however small", () => {
    expect(
      assess(
        ["apps/core", "apps/web", "packages/runtime", "packages/app-kit"].map(
          (area) => changed(`${area}/src/name.ts`, 2)
        )
      ).complexity
    ).toBe("High");
  });

  it("counts each connector as a workspace of its own", () => {
    expect(
      assess(
        [
          "apps/connect/src/calls/call.ts",
          "packages/runtime/src/connector/manifest.ts",
          "packages/connectors/microsoft-365/src/mail.ts",
          "packages/connectors/hubspot/src/deals.ts",
        ].map((filename) => changed(filename, 2))
      ).complexity
    ).toBe("High");
  });

  it("weighs a test line a quarter of a code line", () => {
    expect(withTests(160)).toBe("Low");
    expect(withTests(164)).toBe("Medium");
  });

  it("weighs a line of core's measurements as a test line", () => {
    expect(
      assess([
        changed("apps/core/src/chat/messages.ts", 40),
        changed("apps/core/evals/brain-reader.ts", 160),
      ]).complexity
    ).toBe("Low");
  });

  it("leaves generated files out of the count", () => {
    expect(
      assess([
        changed("apps/core/src/chat/messages.ts", 10),
        changed("pnpm-lock.yaml", 5000),
        changed("apps/core/worker-configuration.d.ts", 3000),
        changed("apps/web/src/routeTree.gen.ts", 400),
        changed("apps/web/src/locales/de/messages.po", 300),
        changed(
          "apps/core/src/db/core/migrations/meta/0042_snapshot.json",
          9000
        ),
        changed("scripts/test-runs/test-durations.json", 800),
      ]).complexity
    ).toBe("Low");
  });
});

describe("the Security floor", () => {
  it("marks sign-in, everything under .github, patched dependencies, the scripts that release, deploy, hold secrets or guard on-prem, each Worker's config, what's installed and this classifier as Security", () => {
    for (const filename of [
      "apps/core/src/auth/claims.ts",
      ".github/workflows/ci.yml",
      ".github/actions/setup/action.yml",
      ".github/actions/load-1password/action.yml",
      "scripts/release/upload-release.ts",
      ".github/rulesets/main.json",
      ".github/environments/production.json",
      ".github/renovate.json5",
      "patches/esbuild-wasm@0.28.2.patch",
      "scripts/deploy/cf-deploy.ts",
      "scripts/deploy/cf-worker.ts",
      "scripts/deploy/store-secrets.ts",
      "scripts/deploy/store-secrets-lib.ts",
      "scripts/deploy/wrangler-deploy.ts",
      "scripts/deploy/wrangler-deploy-config.ts",
      "scripts/deploy/platform-names.ts",
      "scripts/deploy/platform-artifact.ts",
      "scripts/deploy/optional-secrets.ts",
      "scripts/jsonc.ts",
      "scripts/deploy/builder-smoke.ts",
      "scripts/model-files.ts",
      "scripts/github-setup.ts",
      "scripts/deploy/stored-secrets.sh",
      "scripts/deploy/research-storage.sh",
      "scripts/deploy/relay-signing-key.ts",
      "scripts/deploy/wrangler-config-rules.ts",
      "scripts/workerd/workerd-connect-networks.ts",
      "packages/sandbox/src/supervisor.ts",
      "packages/sandbox/src/usage.ts",
      "packages/sandbox/src/store.ts",
      "apps/admin/wrangler.jsonc",
      "apps/admin/cloudflare.config.ts",
      ".github/CODEOWNERS",
      "pnpm-workspace.yaml",
      "pnpm-lock.yaml",
      ".npmrc",
      "scripts/review-tier.ts",
    ]) {
      expect(assess([changed(filename, 1)]).security).toBeTruthy();
    }
  });

  it("marks server code that guards something as Security, by its name", () => {
    for (const filename of [
      "apps/core/src/permissions/permissions.ts",
      "apps/core/src/sandbox/session.ts",
      "apps/connect/src/credentials/tokens.ts",
      "apps/connect/src/credentials/oauth-client.ts",
      "apps/connect/src/network/egress.ts",
      "apps/connect/src/credentials/provider-rights.ts",
      "apps/core/src/knowledge/recall-grants.ts",
      "apps/core/src/audit/chain.ts",
      "apps/deployer/src/deploy/sealed-secrets.ts",
      "packages/shared/src/permissions.ts",
      "packages/connectors/microsoft-365/src/oauth.ts",
      "packages/brain/src/authorize.ts",
      "packages/compiler/src/authority.ts",
      "apps/core/src/knowledge/access.ts",
      "apps/connect/src/calls/policy.ts",
      "apps/core/src/oauth_tokens.ts",
      "apps/connect/src/credentials/vault.ts",
      "apps/connect/src/credentials/credential.ts",
      "apps/connect/src/credentials/revocations.ts",
      "apps/connect/src/mcp/mcp-discovery.ts",
      "apps/connect/src/network/company-network.ts",
      "apps/connect/src/credentials/session-login.ts",
      "apps/router/src/sign-in-broker.ts",
      "apps/core/src/apps/drafts/seals.ts",
      "apps/connect/src/ai/ai-endpoint-guard.ts",
      "apps/core/src/apps/functions/host.ts",
      "apps/core/src/apps/pages/frame/document.ts",
      "apps/core/src/apps/pages/address-route.ts",
      "apps/core/src/apps/pages/frame-codes.ts",
      "apps/core/src/chat/private-reads.ts",
      "apps/core/src/apps/functions/call-admission.ts",
      "apps/core/src/organization/sharing.ts",
      "apps/core/src/apps/roles-sql.ts",
      "apps/core/src/bindings/approvals.ts",
      "apps/core/src/http/console-signed.ts",
      "apps/core/src/brain/readers.ts",
    ]) {
      expect(assess([changed(filename, 1)]).security).toBeTruthy();
    }
  });

  it("leaves the theme's tokens, the frontend, tests and ordinary code alone", () => {
    for (const filename of [
      "packages/app-kit/src/styles/tokens.css",
      "packages/ui/src/lib/tokens.stylex.ts",
      "apps/web/src/brain/brain.ts",
      "apps/core/test/permission-probing.ts",
      "apps/core/test/permissions.test.ts",
      "apps/core/src/chat/messages.ts",
      "packages/shared/src/audit-log.ts",
      "scripts/dev/dev.ts",
      "scripts/release/upload-release.test.ts",
      "scripts/deploy/platform-artifact.test.ts",
      "packages/sandbox/test/supervisor.test.ts",
      "apps/web/vite.config.ts",
    ]) {
      expect(assess([changed(filename, 1)]).security).toBeFalsy();
    }
  });

  it("judges a renamed file by where it was too", () => {
    const moved = {
      filename: "apps/core/src/lib/moved.ts",
      previous_filename: "apps/core/src/auth/guard.ts",
      additions: 0,
      deletions: 0,
    };

    expect(assess([moved]).security).toBeTruthy();
  });

  it("says why, naming the files", () => {
    expect(
      assess([
        changed("apps/core/src/permissions/permissions.ts", 30),
        changed("apps/core/test/permissions.test.ts", 40),
      ]).reasons
    ).toStrictEqual([
      "30 code lines, 40 weighted with tests, in 1 area",
      "security: apps/core/src/permissions/permissions.ts",
    ]);
  });
});

describe("reading the changed files", () => {
  it("reads one file per line, as gh prints them across pages", () => {
    expect(
      parseFiles(
        '{"filename":"a.ts","additions":1,"deletions":2}\n\n{"filename":"b.ts","additions":3,"deletions":0}\n'
      )
    ).toStrictEqual([
      { filename: "a.ts", additions: 1, deletions: 2 },
      { filename: "b.ts", additions: 3, deletions: 0 },
    ]);
  });

  it("reads a rename's old path, and a null one as none", () => {
    expect(
      parseFiles(
        '{"filename":"b.ts","previous_filename":"a.ts","additions":0,"deletions":0}\n{"filename":"c.ts","previous_filename":null,"additions":1,"deletions":0}'
      )
    ).toStrictEqual([
      {
        filename: "b.ts",
        previous_filename: "a.ts",
        additions: 0,
        deletions: 0,
      },
      {
        filename: "c.ts",
        additions: 1,
        deletions: 0,
      },
    ]);
  });

  it("refuses an empty listing rather than calling it Low", () => {
    expect(() => parseFiles("\n")).toThrow("listing failed");
  });

  it("refuses a line that isn't a changed file", () => {
    expect(() => parseFiles('{"filename":"a.ts"}')).toThrow(
      "Not a changed file"
    );
  });
});
