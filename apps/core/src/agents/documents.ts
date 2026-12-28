import { agentErrors } from "@grasp-os/shared/agent";
import type { AgentDocument } from "@grasp-os/shared/agents";
import { actorOf } from "@grasp-os/shared/audit";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxedIfChanged } from "../audit/outbox.ts";
import { activeMember } from "../auth/membership-sql.ts";
import { agentDocuments, agents } from "../db/core/schema.ts";
import { changeableAgent, firstAgentId } from "./agents.ts";

// A guessed ID must not reveal a filename or allow deletion, even to an
// admin looking at another person's files. Never read the extracted text.
/** A document's ID, as core makes them. */
const documentIdSchema = z.uuid();

const card = {
  id: agentDocuments.id,
  name: agentDocuments.name,
  type: agentDocuments.type,
  bytes: agentDocuments.bytes,
  addedAt: agentDocuments.addedAt,
};

const documentOf = (row: {
  id: string;
  name: string;
  type: AgentDocument["type"];
  bytes: number;
  addedAt: Date;
}): AgentDocument => ({
  id: row.id,
  name: row.name,
  type: row.type,
  bytes: row.bytes,
  addedAt: row.addedAt.toISOString(),
});

export const listAgentDocuments = async (
  env: Env,
  identity: Identity,
  agentId: unknown
): Promise<AgentDocument[]> => {
  const { id } = await changeableAgent(env, identity, agentId);
  const rows = await drizzle(env.DB)
    .select(card)
    .from(agentDocuments)
    .where(eq(agentDocuments.agentId, id))
    .orderBy(asc(agentDocuments.addedAt), asc(agentDocuments.id));
  return rows.map(documentOf);
};

/**
 * One of the agent's documents without its text, or undefined when the agent
 * with this ID has none by `documentId`: another agent's document is
 * never handed over, whatever ID is asked for.
 */
const readAgentDocument = async (
  env: Pick<Env, "DB">,
  agentId: string,
  documentId: unknown
): Promise<AgentDocument | undefined> => {
  const id = documentIdSchema.safeParse(documentId);
  if (!id.success) {
    return undefined;
  }
  const row = await drizzle(env.DB)
    .select(card)
    .from(agentDocuments)
    .where(
      and(eq(agentDocuments.agentId, agentId), eq(agentDocuments.id, id.data))
    )
    .get();
  return row === undefined ? undefined : documentOf(row);
};

// Check both membership and ownership again in the delete. The first
// agent is the company's even when it has no stored row.
const stillWhose = (
  env: Env,
  userId: string,
  id: string,
  ownerId: string | null
) =>
  and(
    activeMember(env, userId, ownerId === null ? ["admin"] : undefined),
    sql`(EXISTS (SELECT 1 FROM ${agents} WHERE ${agents.id} = ${id} AND ${agents.state} <> 'deleted' AND ${agents.ownerId} IS ${ownerId})
    OR (${id} = ${firstAgentId} AND ${ownerId} IS NULL AND NOT EXISTS (SELECT 1 FROM ${agents} WHERE ${agents.id} = ${id})))`
  );

export const deleteAgentDocument = async (
  env: Env,
  identity: Identity,
  agentId: unknown,
  documentId: unknown
): Promise<void> => {
  const { id, ownerId } = await changeableAgent(env, identity, agentId);
  const document = await readAgentDocument(env, id, documentId);
  if (document === undefined) {
    throw agentErrors.create("agent.document_not_found");
  }
  const db = drizzle(env.DB);
  const [removed] = await auditedBatch(env, db, [
    db
      .delete(agentDocuments)
      .where(
        and(
          eq(agentDocuments.agentId, id),
          eq(agentDocuments.id, document.id),
          stillWhose(env, identity.userId, id, ownerId)
        )
      ),
    // Recorded only if this removed it: removed twice at once, once.
    outboxedIfChanged(db, {
      actor: actorOf(identity),
      action: "agent.document.removed",
      target: { type: "agent", id },
      detail: {
        documentId: document.id,
        type: document.type,
        bytes: document.bytes,
      },
    }),
  ]);
  if (removed.meta.changes === 0) {
    // Still there: the agent is no longer whose it was. Gone: removed
    // by another call since it was read.
    const kept = await readAgentDocument(env, id, document.id);
    throw agentErrors.create(
      kept === undefined ? "agent.document_not_found" : "agent.not_found"
    );
  }
};
