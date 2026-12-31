import { env } from "cloudflare:workers";

/**
 * A permission stored as it is, past the checks a request and a grant
 * make, as a bug or an old record could leave one, or as a grant writes
 * one the request path would refuse here only for lack of the other
 * resources it checks (a workflow's builders): active by default, for
 * the reads and calls to refuse what it shouldn't allow on their own, or
 * requested, for a grant to refuse. Returns its ID.
 */
export const storedGrant = async (
  subject: { type: "app" | "agent" | "workflow" | "trigger"; id: string },
  object: { type: "connection" | "platform" | "workflow" | "app"; id: string },
  actions: string[],
  binding: string,
  status: "active" | "requested" = "active"
): Promise<string> => {
  const id = crypto.randomUUID();
  const grantedBy = status === "active" ? "test" : null;
  const grantedAt = status === "active" ? 0 : null;
  await env.DB.prepare(
    `INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id,
      actions, binding, status, requested_by, requested_at, granted_by, granted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'test', 0, ?, ?)`
  )
    .bind(
      id,
      subject.type,
      subject.id,
      object.type,
      object.id,
      JSON.stringify(actions),
      binding,
      status,
      grantedBy,
      grantedAt
    )
    .run();
  return id;
};

/**
 * A trigger of `kind` stored as it is, as `storedGrant` stores a grant:
 * on no workflow of its own, for the walk of what a workflow its grant
 * starts holds (apps/provenance.ts). Returns its ID.
 */
export const storedTrigger = async (
  kind: "connector" | "webhook" | "schedule" | "email"
): Promise<string> => {
  const id = `trigger_${crypto.randomUUID().replaceAll("-", "")}`;
  await env.DB.prepare(
    "INSERT INTO trigger_resources (id, owner_id, kind, enabled, created_at) VALUES (?, 'test', ?, 1, 0)"
  )
    .bind(id, kind)
    .run();
  return id;
};
