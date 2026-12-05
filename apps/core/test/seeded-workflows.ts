import type {
  CatalogBindingKind,
  WorkflowBindingTarget,
} from "@grasp-os/shared/workflow-resources";
import { env } from "cloudflare:workers";
import { onTestFinished } from "vite-plus/test";

import { unique } from "./sign-in.ts";

/** A binding a workflow's version declares, as core keeps it. */
export interface SeededBinding {
  alias: string;
  /** A catalog binding's, or an App's store's, which is none. */
  kind: CatalogBindingKind | "store";
  /** The contract key it declared; null for one only its target names. */
  contract: string | null;
  /** What it resolved to: its contract key, unless said otherwise. */
  target?: string;
  /** Its schema's hash: `h1` unless said otherwise. */
  fingerprint?: string;
  /** The version declaring it: the workflow's live one unless said otherwise. */
  version?: number;
}

/** An approval of a binding, as core keeps it. */
export interface SeededApproval {
  alias: string;
  kind: CatalogBindingKind;
  contract: string;
  /** `h1` unless said otherwise. */
  fingerprint?: string;
  /** Active unless said otherwise. */
  status?: "active" | "revoked";
  target: WorkflowBindingTarget;
  /** The workflow it approves for, by its place in the list: its own unless said otherwise. */
  of?: number;
}

/** A workflow, with what its versions declare and what was approved. */
export interface SeededWorkflow {
  /** Its live version, or none: 1 unless said otherwise. */
  live?: number | null;
  deleted?: boolean;
  bindings?: SeededBinding[];
  approvals?: SeededApproval[];
  /** Its own active permissions to read the Brain, by binding name. */
  brainGrants?: string[];
}

/**
 * When the first of a test's workflows was made: later than any made
 * through core, so they are the organization's newest, in the order
 * given, newest first.
 */
const seededAt = 4_000_000_000_000;

/**
 * Writes `workflows` of `owner` straight to the database, as publishing
 * and approving leave them, newest first: many at once, faster than
 * publishing each. Each is deleted again as the test ends, so none of them
 * is among the newest for the next. Answers their IDs and names, and the
 * IDs of their Brain grants by binding name.
 */
export const seededWorkflows = async (
  owner: string,
  workflows: readonly SeededWorkflow[]
) => {
  const seeded = workflows.map((workflow) => ({
    workflow,
    id: `wf_${crypto.randomUUID().replaceAll("-", "")}`,
    name: `seeded-${unique()}`,
  }));
  const grants = new Map<string, string>();
  const statements = seeded.flatMap(({ workflow, id, name }, index) => {
    const live = workflow.live === undefined ? 1 : workflow.live;
    return [
      env.DB.prepare(
        "INSERT INTO workflow_resources (id, name, owner_id, current_version, created_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(
        id,
        name,
        owner,
        live,
        seededAt - index,
        workflow.deleted === true ? seededAt : null
      ),
      ...(workflow.bindings ?? []).map((binding) =>
        env.DB.prepare(
          "INSERT INTO sdk_resource_bindings (resource_id, resource_version, alias, kind, target_id, schema_hash, manifest_hash, contract_id) VALUES (?, ?, ?, ?, ?, ?, 'manifest', ?)"
        ).bind(
          id,
          binding.version ?? live ?? 1,
          binding.alias,
          binding.kind,
          binding.target ?? binding.contract ?? "",
          binding.fingerprint ?? "h1",
          binding.contract
        )
      ),
      ...(workflow.approvals ?? []).map((approval) =>
        env.DB.prepare(
          "INSERT INTO workflow_binding_approvals (id, workflow_resource_id, alias, kind, contract_id, fingerprint, target, reviewed_version, status, approved_by, approved_at, revoked_by, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?, ?)"
        ).bind(
          crypto.randomUUID(),
          seeded[approval.of ?? index]?.id ?? id,
          approval.alias,
          approval.kind,
          approval.contract,
          approval.fingerprint ?? "h1",
          JSON.stringify(approval.target),
          approval.status ?? "active",
          owner,
          approval.status === "revoked" ? owner : null,
          approval.status === "revoked" ? 0 : null
        )
      ),
      ...(workflow.brainGrants ?? []).map((binding) => {
        const grant = crypto.randomUUID();
        grants.set(binding, grant);
        return env.DB.prepare(
          `INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id,
            actions, binding, status, requested_by, requested_at, granted_by, granted_at)
           VALUES (?, 'workflow', ?, 'platform', 'platform', '["brain"]', ?, 'active', ?, 0, ?, 0)`
        ).bind(grant, id, binding, owner, owner);
      }),
    ];
  });
  await env.DB.batch(statements);
  onTestFinished(async () => {
    await env.DB.prepare(
      "UPDATE workflow_resources SET deleted_at = ? WHERE created_at > ? AND deleted_at IS NULL"
    )
      .bind(seededAt, seededAt - seeded.length)
      .run();
  });
  return {
    workflows: seeded.map(({ id, name }) => ({ id, name })),
    grants,
  };
};
