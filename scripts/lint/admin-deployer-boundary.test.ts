import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vite-plus/test";

import grasp from "./grasp-plugin.ts";

// grasp/admin-deployer-boundary as oxlint runs it, over the admin's
// source: what it refuses and what it lets through.

// Its cases as Vitest's own: RuleTester takes them through its static
// `describe` and `it`.
Object.assign(RuleTester, { describe, it });

const tester = new RuleTester();

/** Whether `value` is a rule as RuleTester takes it. */
const isRule = (value: unknown): value is Parameters<RuleTester["run"]>[1] =>
  typeof value === "object" && value !== null && "create" in value;

const rule = grasp.rules["admin-deployer-boundary"];
if (!isRule(rule)) {
  throw new Error("grasp/admin-deployer-boundary isn't a rule");
}

/** A file of the admin's, at `path` within its source. */
const admin = (path: string): string => `/repo/apps/admin/src/${path}`;

tester.run("grasp/admin-deployer-boundary", rule, {
  invalid: [
    {
      name: "a screen importing a type of the pipeline's",
      code: 'import type { Rollout } from "../rollout/plan.ts";',
      filename: admin("admin/channel-parts.tsx"),
      errors: [{ messageId: "crossed" }],
    },
    {
      name: "an organization's read importing the pipeline's grid",
      code: 'import { clientGrid } from "./grid.ts";',
      filename: admin("clients/admin.ts"),
      errors: [{ messageId: "crossed" }],
    },
    {
      name: "a page loading a pipeline module when it runs",
      code: 'const progress = await import("../../hosting/progress.ts");',
      filename: admin("routes/platform/index.tsx"),
      errors: [{ messageId: "crossed" }],
    },
    {
      name: "a pipeline module passed on as the admin's",
      code: 'export { drift } from "../rollout/drift.ts";\nexport * from "../deploy/secrets.ts";',
      filename: admin("admin/words.ts"),
      errors: [{ messageId: "crossed" }, { messageId: "crossed" }],
    },
    {
      name: "a screen importing a pipeline act",
      code: 'import { pinClient } from "../rollout/channels.ts";',
      filename: admin("admin/setup-actions.tsx"),
      errors: [{ messageId: "crossed" }],
    },
    {
      name: "the pipeline doing the admin's part of an act",
      code: 'import { setAttioCompany } from "../crm/link.ts";',
      filename: admin("hosting/discard.ts"),
      errors: [{ messageId: "crossedBack" }],
    },
    {
      name: "the pipeline importing a type of the admin's",
      code: 'import type { Staff } from "../access.ts";',
      filename: admin("rollout/channels.ts"),
      errors: [{ messageId: "crossedBack" }],
    },
  ],
  valid: [
    {
      name: "the interface, and the contract's types",
      code: 'import { deployer } from "../deployer.ts";\nimport type { GridRow } from "@grasp-os/shared/deployer/organizations";',
      filename: admin("admin/organization.tsx"),
    },
    {
      name: "what both sides use",
      code: 'import { adminDatabase } from "../db/act.ts";\nimport { storeSecret } from "../secrets-store.ts";',
      filename: admin("billing/billing.ts"),
    },
    {
      name: "the pipeline's own modules, one importing another",
      code: 'import { driftOf } from "../rollout/drift.ts";',
      filename: admin("clients/grid.ts"),
    },
    {
      name: "the pipeline importing what both sides use",
      code: 'import type { Staff } from "../access-token.ts";\nimport type { CoreAddress } from "../core-address.ts";',
      filename: admin("rollout/drift.ts"),
    },
    {
      name: "a file both sides use",
      code: 'import { runRolloutPass } from "./rollout/scheduler.ts";',
      filename: admin("server.ts"),
    },
    {
      name: "a file outside the admin",
      code: 'import { channels } from "../rollout/plan.ts";',
      filename: "/repo/apps/core/src/channels.ts",
    },
  ],
});
