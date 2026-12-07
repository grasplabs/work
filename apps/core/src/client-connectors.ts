import { actorOf } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import {
  clientConnectorErrors,
  clientConnectorFileChangesSchema,
  clientConnectorLimits,
  clientConnectorTitleSchema,
} from "@grasp-os/shared/client-connectors";
import type { ClientConnectorId } from "@grasp-os/shared/client-connectors";
import { clientConnectorIdSchema } from "@grasp-os/shared/connect";
import { draftErrors } from "@grasp-os/shared/drafts";
import type { Draft } from "@grasp-os/shared/drafts";
import { toHex } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import { requireBuilder } from "@grasp-os/shared/roles";
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { auditedBatch, outboxed, outboxedIfChanged } from "./audit-outbox.ts";
import type { Acting } from "./auth/identity.ts";
import { clientConnectors } from "./db/core/schema.ts";
import { eraseDraft } from "./draft-erasures.ts";
import { targetTypes } from "./draft-store.ts";
import type { Live } from "./draft-store.ts";
import type { DraftKind } from "./drafts.ts";
import { connectorDraft } from "./durable-objects.ts";
import { filesOfObject, writeToObject } from "./object-drafts.ts";
import type { Drafted } from "./object-drafts.ts";
import { pathCollisions } from "./path-collisions.ts";

// A client's own connector, built in Grasp for a system no catalogue
// connector covers, seen by that client alone. Its draft is kept in its
// own object (connector-draft.ts, the store draft-store.ts), as an App's
// and a workflow's are, with the same revisions, conflicts, checkpoints
// and audit; its row in core's database holds only what is read across
// connectors. Checking a draft, recording answers into it and sealing it
// come later; nothing publishes one yet.
//
// Threat model, and how each is closed:
//
// - Someone who doesn't build writes or reads a connector's source: any
//   admin or builder of the company reads and writes every connector's
//   draft, as they may make Apps (`canBuild`, the role read for this
//   call); nobody else reads it, which matters as its source can name the
//   company's internal hosts. Checked once per call, right before its
//   object is called (`connectorDrafted`).
// - A call that names another kind's draft: an App's, a workflow's and a
//   connector's drafts are kept in objects of different classes, each of
//   which holds only its own kind's (subject-draft-object.ts), and each
//   kind finds its subject only in its own table; a connector's ID is
//   `cc_` and 32 hex digits, refused before anything is read otherwise.
// - A write after the connector was deleted: refused by the check, and
//   its object is erased once the deletion lands (draft-erasures.ts), the
//   clock's when that fails; a write under way as it was erased writes
//   nothing (draft-store.ts).
// - Growth: a draft holds at most so many files and characters together
//   (`clientConnectorLimits`), checked against the draft read at the
//   revision a write is over, which the store then lands it on or
//   refuses; a draft over them may still shrink.

/** A client connector as its builders see it. */
export interface ClientConnector {
  id: ClientConnectorId;
  title: string;
  createdAt: string;
}

/** The audit entry of `action` on connector `id` by `by`. */
const entryOf = (
  by: Acting,
  action: "client_connector.created" | "client_connector.deleted",
  id: string,
  detail: AuditEntry["detail"] = {}
): AuditEntry => ({
  actor: by.actor ?? actorOf(by),
  action,
  target: { type: targetTypes.connector, id },
  detail,
});

const notFound = () => clientConnectorErrors.create("connector.not_found");

/** A new connector's ID: `cc_` and 32 random hex digits. */
const newId = (): ClientConnectorId =>
  clientConnectorIdSchema.parse(
    `cc_${toHex(crypto.getRandomValues(new Uint8Array(16)))}`
  );

/**
 * Connector `input`, live, for `by`, who must build (`requireBuilder`):
 * what is live of it, as its draft's object follows it (`Live`). One with
 * no source written is over nothing: a connector has no version yet.
 */
const liveFor = async (
  env: Env,
  by: Acting,
  input: unknown
): Promise<{ id: ClientConnectorId; live: Live }> => {
  requireBuilder(by);
  const parsed = clientConnectorIdSchema.safeParse(input);
  if (!parsed.success) {
    throw notFound();
  }
  const row = await drizzle(env.DB)
    .select({ generation: clientConnectors.draftGeneration })
    .from(clientConnectors)
    .where(
      and(
        eq(clientConnectors.id, parsed.data),
        isNull(clientConnectors.deletedAt)
      )
    )
    .get();
  if (row === undefined) {
    throw notFound();
  }
  return {
    id: parsed.data,
    live: {
      version: null,
      madeWith: null,
      generation: row.generation,
      fromRevision: null,
      by: null,
    },
  };
};

/**
 * The connector `input` names, whose draft `by` may read and write: one
 * that isn't deleted, for one of the company's builders, with what is
 * live of it, checked once per call, right before its draft is read or
 * written.
 */
export const connectorDrafted = async (
  env: Env,
  by: Acting,
  input: unknown
): Promise<Drafted> => {
  const { id, live } = await liveFor(env, by, input);
  const subject = { kind: "connector" as const, id };
  return { subject, live, object: () => connectorDraft(env, id) };
};

/**
 * Creates a connector titled `title` for `by`, who must build, with an
 * empty draft: its ID, minted here, is its connector's name and provider
 * too.
 */
export const createClientConnector = async (
  env: Env,
  by: Acting,
  title: unknown
): Promise<ClientConnector> => {
  requireBuilder(by);
  const parsed = clientConnectorErrors.parse(
    "connector.invalid",
    clientConnectorTitleSchema,
    title
  );
  const id = newId();
  const createdAt = new Date();
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db.insert(clientConnectors).values({
      id,
      title: parsed,
      createdBy: by.userId,
      createdAt,
    }),
    outboxed(
      db,
      entryOf(by, "client_connector.created", id, { title: parsed })
    ),
  ]);
  return { id, title: parsed, createdAt: createdAt.toISOString() };
};

/** How large a draft's files are, against `clientConnectorLimits`. */
const sizeOf = (
  files: ReadonlyMap<string, string>
): { files: number; length: number } => {
  let length = 0;
  for (const content of files.values()) {
    length += content.length;
  }
  return { files: files.size, length };
};

/**
 * Writes `changes` into connector `input`'s draft over `revision`, the one
 * `by` read, as their own checkpoint: only while they build and it isn't
 * deleted. `draft.conflict` once another change landed; `connector.too_large`
 * when it would grow the draft past `clientConnectorLimits`;
 * `connector.invalid` when a path it adds can't exist on a disk beside
 * another (`pathCollisions`).
 */
export const writeConnectorDraft = async (
  env: Env,
  by: Acting,
  input: unknown,
  revision: number,
  changes: unknown
): Promise<Draft> => {
  requireBuilder(by);
  const parsed = clientConnectorErrors.parse(
    "connector.invalid",
    clientConnectorFileChangesSchema,
    changes
  );
  const drafted = await connectorDrafted(env, by, input);
  const read = await filesOfObject(drafted);
  if (read.revision !== revision) {
    throw draftErrors.create("draft.conflict");
  }
  const files = new Map(Object.entries(read.files));
  const before = sizeOf(files);
  const added = new Set(
    Object.entries(parsed).flatMap(([path, content]) =>
      content === null || files.has(path) ? [] : [path]
    )
  );
  for (const [path, content] of Object.entries(parsed)) {
    if (content === null) {
      files.delete(path);
    } else {
      files.set(path, content);
    }
  }
  const after = sizeOf(files);
  const over =
    after.files > clientConnectorLimits.files ||
    after.length > clientConnectorLimits.totalLength;
  // Only growth is refused: a draft over the limits may still shrink.
  if (over && (after.files > before.files || after.length > before.length)) {
    throw clientConnectorErrors.create("connector.too_large", {
      files: after.files,
      maxFiles: clientConnectorLimits.files,
      length: after.length,
      maxLength: clientConnectorLimits.totalLength,
    });
  }
  // Paths only a case-sensitive disk tells apart, or a file where another
  // path makes a folder: as an App's are (apps.ts `checkPaths`).
  const collisions = pathCollisions(files.keys(), added);
  if (collisions.length > 0) {
    throw clientConnectorErrors.create("connector.invalid", {
      issues: collisions,
    });
  }
  return await writeToObject(drafted, by, {
    revision,
    changes: parsed,
    detail: { files: Object.keys(parsed).length },
  });
};

/**
 * Deletes connector `input` for `by`, who must build, and erases its
 * draft: the clock's (draft-erasures.ts) should its object fail now.
 */
export const deleteClientConnector = async (
  env: Env,
  by: Acting,
  input: unknown
): Promise<void> => {
  const { id } = await liveFor(env, by, input);
  const db = drizzle(env.DB);
  const [deleted] = await auditedBatch(env, db, [
    db
      .update(clientConnectors)
      .set({ deletedAt: new Date(), deletedBy: by.userId })
      .where(
        and(eq(clientConnectors.id, id), isNull(clientConnectors.deletedAt))
      )
      .returning({ id: clientConnectors.id }),
    outboxedIfChanged(db, entryOf(by, "client_connector.deleted", id)),
  ]);
  if (deleted.length === 0) {
    throw notFound();
  }
  try {
    await eraseDraft(env, "connector", id);
  } catch (error) {
    log.warn("draft.unerased", {
      kind: "connector",
      id,
      ...errorFields(error),
    });
  }
};

/**
 * A client connector as drafts see it (drafts.ts): its draft, written by
 * the company's builders while it isn't deleted. It has no versions yet:
 * sealing one comes with its check.
 */
export const connectorKind: DraftKind = {
  kind: "connector",
  readable: async (env, by, input) => {
    const { id } = await liveFor(env, by, input);
    return id;
  },
  editable: async (env, by, input) => {
    const { id } = await liveFor(env, by, input);
    return id;
  },
  currentVersion: async () => await Promise.resolve(null),
  versionFiles: async () =>
    await Promise.reject(
      clientConnectorErrors.create("connector.version_not_found")
    ),
  versionDefinition: async () => await Promise.resolve(null),
  versions: {
    list: async (env, by, input) => {
      await liveFor(env, by, input);
      return [];
    },
    get: async (env, by, input) => {
      await liveFor(env, by, input);
      throw clientConnectorErrors.create("connector.version_not_found");
    },
  },
};
