import type {
  BindingSubject,
  BindingTarget,
} from "@grasp-os/shared/binding-approvals";
import type { CatalogBindingKind } from "@grasp-os/shared/workflow-resources";
import { env } from "cloudflare:workers";
import { onTestFinished } from "vite-plus/test";

import { unique } from "./sign-in.ts";

/** A binding a version declares, as core keeps it. */
export interface SeededBinding {
  alias: string;
  kind: CatalogBindingKind;
  /** The contract key it declared; null for one only its target names. */
  contract: string | null;
  /** What it resolved to: its contract key, unless said otherwise. */
  target?: string;
  /** Its schema's hash: `h1` unless said otherwise. */
  fingerprint?: string;
  /** The version declaring it: the subject's live one unless said otherwise. */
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
  target: BindingTarget;
  /** The subject it approves for, by its place in the list: its own unless said otherwise. */
  of?: number;
}

/** A workflow or an App, with what its versions declare and what was approved. */
export interface SeededWorkflow {
  /** Its live version, or none: 1 unless said otherwise. */
  live?: number | null;
  /** Deleted, or for an App removed. */
  deleted?: boolean;
  bindings?: SeededBinding[];
  approvals?: SeededApproval[];
  /** Its own active permissions to read the Brain, by binding name. */
  brainGrants?: string[];
}

/**
 * When the first of a test's subjects was made: later than any made
 * through core, so they are the organization's newest, in the order
 * given, newest first.
 */
const seededAt = 4_000_000_000_000;

/** Each kind's table, the column its deletion sets, and its IDs. */
const kinds = {
  workflow: {
    insert:
      "INSERT INTO workflow_resources (id, name, owner_id, current_version, created_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)",
    cleared:
      "UPDATE workflow_resources SET deleted_at = ? WHERE created_at > ? AND deleted_at IS NULL",
    id: () => `wf_${crypto.randomUUID().replaceAll("-", "")}`,
  },
  app: {
    // An App is inserted with nothing live (`apps_inserted_not_current`),
    // and made live after, past the trigger that wants a release its
    // publish tested, as `standInLive` does.
    insert:
      "INSERT INTO apps (id, name, description, owner_id, current_version, created_at, removed_at) VALUES (?, ?, '', ?, NULL, ?, ?)",
    cleared:
      "UPDATE apps SET removed_at = ? WHERE created_at > ? AND removed_at IS NULL",
    id: () => crypto.randomUUID(),
  },
} as const;

/**
 * Makes each seeded App live at its `live` version, past the trigger that
 * wants a release its publish tested, made again as it was; a workflow is
 * inserted live already.
 */
const madeLive = async (
  type: BindingSubject["type"],
  made: readonly { subject: SeededWorkflow; id: string }[]
) => {
  if (type === "workflow") {
    return [];
  }
  const trigger = await env.DB.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'apps_current_published'"
  ).first<string>("sql");
  if (trigger === null) {
    throw new Error("No trigger apps_current_published");
  }
  return [
    env.DB.prepare("DROP TRIGGER apps_current_published"),
    ...made.map(({ subject, id }) =>
      env.DB.prepare("UPDATE apps SET current_version = ? WHERE id = ?").bind(
        subject.live === undefined ? 1 : subject.live,
        id
      )
    ),
    env.DB.prepare(trigger),
  ];
};

/**
 * Writes `subjects` of `type`, of `owner`, straight to the database, as
 * publishing and approving leave them, newest first: many at once, faster
 * than publishing each. Each is deleted again as the test ends, so none of
 * them is among the newest for the next. Answers their IDs and names, and
 * the IDs of their Brain grants by binding name.
 */
const seeded = async (
  type: BindingSubject["type"],
  owner: string,
  subjects: readonly SeededWorkflow[]
) => {
  const kind = kinds[type];
  const made = subjects.map((subject) => ({
    subject,
    id: kind.id(),
    name: `seeded-${unique()}`,
  }));
  const grants = new Map<string, string>();
  const statements = made.flatMap(({ subject, id, name }, index) => {
    const live = subject.live === undefined ? 1 : subject.live;
    return [
      env.DB.prepare(kind.insert).bind(
        id,
        name,
        owner,
        ...(type === "workflow" ? [live] : []),
        seededAt - index,
        subject.deleted === true ? seededAt : null
      ),
      ...(subject.bindings ?? []).map((binding) =>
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
      ...(subject.approvals ?? []).map((approval) =>
        env.DB.prepare(
          "INSERT INTO binding_approvals (id, subject_type, subject_id, alias, kind, contract_id, declaration_hash, target, reviewed_version, status, approved_by, approved_at, revoked_by, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?, ?)"
        ).bind(
          crypto.randomUUID(),
          type,
          made[approval.of ?? index]?.id ?? id,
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
      ...(subject.brainGrants ?? []).map((binding) => {
        const grant = crypto.randomUUID();
        grants.set(binding, grant);
        return env.DB.prepare(
          `INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id,
            actions, binding, status, requested_by, requested_at, granted_by, granted_at)
           VALUES (?, ?, ?, 'platform', 'platform', '["brain"]', ?, 'active', ?, 0, ?, 0)`
        ).bind(grant, type, id, binding, owner, owner);
      }),
    ];
  });
  await env.DB.batch([...statements, ...(await madeLive(type, made))]);
  onTestFinished(async () => {
    await env.DB.prepare(kind.cleared)
      .bind(seededAt, seededAt - made.length)
      .run();
  });
  return {
    subjects: made.map(({ id, name }) => ({ id, name })),
    grants,
  };
};

/** `seeded` workflows (see there). */
export const seededWorkflows = async (
  owner: string,
  workflows: readonly SeededWorkflow[]
) => {
  const { subjects, grants } = await seeded("workflow", owner, workflows);
  return { workflows: subjects, grants };
};

/** `seeded` Apps (see there). */
export const seededApps = async (
  owner: string,
  apps: readonly SeededWorkflow[]
) => {
  const { subjects, grants } = await seeded("app", owner, apps);
  return { apps: subjects, grants };
};
