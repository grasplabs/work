import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { outcome } from "./sign-in.ts";

// What core's database holds an admin's approvals of bindings to
// (`binding_approvals`), whatever writes them.

/** Approves the same declaration of a new App's or workflow's at versions 1 and 2. */
const approvedTwice = async (
  subject: "app" | "workflow",
  kind: "connector" | "model"
) => {
  const id = crypto.randomUUID();
  const approve = async (version: number) =>
    await outcome(
      env.DB.prepare(
        "INSERT INTO binding_approvals (id, subject_type, subject_id, alias, kind, contract_id, declaration_hash, target, reviewed_version, status, approved_by, approved_at) VALUES (?, ?, ?, 'mail', ?, 'contract', 'hash', '{}', ?, 'active', 'admin', 1)"
      )
        .bind(`${id}-${version}`, subject, id, kind, version)
        .run()
    );
  return [await approve(1), await approve(2)];
};

describe("the database's approvals of bindings", () => {
  it("are one active for a declaration, but one for each version of a workflow's connector", async () => {
    const refused: unknown = expect.stringContaining(
      "UNIQUE constraint failed"
    );
    expect({
      appConnector: await approvedTwice("app", "connector"),
      workflowModel: await approvedTwice("workflow", "model"),
      workflowConnector: await approvedTwice("workflow", "connector"),
    }).toStrictEqual({
      appConnector: ["ok", refused],
      workflowModel: ["ok", refused],
      workflowConnector: ["ok", "ok"],
    });
  });
});
