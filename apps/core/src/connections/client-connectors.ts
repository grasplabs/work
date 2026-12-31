import type { Diagnostic } from "@grasp-os/compiler";
import { actorOf } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import {
  clientConnectorErrors,
  clientConnectorFileChangesSchema,
  clientConnectorFiles,
  clientConnectorFromSpecSchema,
  clientConnectorLimits,
  clientConnectorTitleSchema,
  isSpecPath,
  specPathOf,
} from "@grasp-os/shared/client-connectors";
import type {
  ClientConnector,
  ClientConnectorFromSpecAnswer,
  ClientConnectorId,
} from "@grasp-os/shared/client-connectors";
import { clientConnectorIdSchema } from "@grasp-os/shared/connectors";
import { draftCheckMaxProblems, draftErrors } from "@grasp-os/shared/drafts";
import type { Draft, DraftCheck, DraftProblem } from "@grasp-os/shared/drafts";
import { toHex } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import { requireBuilder, roleErrors } from "@grasp-os/shared/roles";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import type { DraftKind } from "../apps/drafts/drafts.ts";
import { eraseDraft } from "../apps/drafts/erasures.ts";
import { filesOfObject, writeToObject } from "../apps/drafts/object-drafts.ts";
import type { Drafted } from "../apps/drafts/object-drafts.ts";
import { targetTypes } from "../apps/drafts/store.ts";
import type { ChatWriter, Live } from "../apps/drafts/store.ts";
import { auditedBatch, outboxedIfChanged } from "../audit/outbox.ts";
import { memberOf } from "../auth/identity.ts";
import type { Acting } from "../auth/identity.ts";
import { activeMember } from "../auth/membership-sql.ts";
import { clientConnectors } from "../db/core/schema.ts";
import { insertWhere } from "../db/insert-where.ts";
import { connectorDraft } from "../platform/durable-objects.ts";
import { pathCollisions } from "../platform/path-collisions.ts";
import { checkConnector, generateConnectorTools } from "./connector-check.ts";

// A client's own connector, built in Grasp for a system no catalogue
// connector covers, seen by that client alone. Its draft is kept in its
// own object (connector-draft.ts, the store apps/drafts/store.ts), as an App's
// and a workflow's are, with the same revisions, conflicts, checkpoints
// and audit; its row in core's database holds only what is read across
// connectors. A draft is checked (`checkConnectorDraft`): type-checked
// against the connector SDK and built, in the sandbox
// (connector-check.ts). Recording answers into it and sealing it come
// later; nothing publishes one yet.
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
//   which holds only its own kind's (apps/drafts/subject-draft-object.ts), and
//   each kind finds its subject only in its own table; a connector's ID is
//   `cc_` and 32 hex digits, refused before anything is read otherwise.
// - A write after the connector was deleted: refused by the check, and
//   its object is erased once the deletion lands (apps/drafts/erasures.ts), the
//   clock's when that fails; a write under way as it was erased writes
//   nothing (apps/drafts/store.ts).
// - Growth: a draft holds at most so many files and characters together
//   (`clientConnectorLimits`), checked against the draft read at the
//   revision a write is over, which the store then lands it on or
//   refuses; a draft over them may still shrink.
// - A hostile spec (huge, nested deep, `$ref` cycles, YAML aliases, a
//   `$ref` to a URL): no larger than a draft may be (2,000,000
//   characters), and read only by the spec reader, in an isolate of its
//   own with no network, whose bounds stop it as the spec's own failure
//   (connector-check.ts). Core parses none of it; it is kept in the draft
//   as text, and only the generator's code is written beside it.
// - Generated or written code that is hostile: checked and built only in
//   the sandbox, its build importing nothing but the connector SDK and its
//   own files; nothing here runs it. What connect will run is decided in
//   connect, never by this check.

/** The audit entry of `action` on connector `id` by `by`. */
const entryOf = (
  by: Acting,
  action: "client_connector.created" | "client_connector.deleted",
  id: string
): AuditEntry => ({
  actor: by.actor ?? actorOf(by),
  action,
  target: { type: targetTypes.connector, id },
});

/** That `by` still builds, as SQL: part of the statement that writes. */
const stillBuilds = (env: Env, by: Acting): SQL =>
  activeMember(env, by.userId, ["admin", "builder"]);

/** Refuses with `role.forbidden` unless `by` builds now, their role read again. */
const requireStillBuilds = async (env: Env, by: Acting): Promise<void> => {
  requireBuilder((await memberOf(env, by.userId)) ?? { role: "" });
};

const notFound = () => clientConnectorErrors.create("connector.not_found");

/** A new connector's ID: `cc_` and 32 random hex digits. */
const newId = (): ClientConnectorId =>
  clientConnectorIdSchema.parse(
    `cc_${toHex(crypto.getRandomValues(new Uint8Array(16)))}`
  );

/**
 * What is live of a connector whose draft is at `generation`: nothing, as
 * a connector has no version yet.
 */
const liveAt = (generation: number): Live => ({
  version: null,
  madeWith: null,
  generation,
  fromRevision: null,
  by: null,
});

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
  return { id: parsed.data, live: liveAt(row.generation) };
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
 * Refuses a draft of size `after`, once `before`, as `connector.too_large`
 * where it is over `clientConnectorLimits` and grew: a draft over them may
 * still shrink.
 */
const refuseGrowth = (
  before: { files: number; length: number },
  after: { files: number; length: number }
): void => {
  const over =
    after.files > clientConnectorLimits.files ||
    after.length > clientConnectorLimits.totalLength;
  if (over && (after.files > before.files || after.length > before.length)) {
    throw clientConnectorErrors.create("connector.too_large", {
      files: after.files,
      maxFiles: clientConnectorLimits.files,
      length: after.length,
      maxLength: clientConnectorLimits.totalLength,
    });
  }
};

/** A connector's row, as its builders list it. */
const listed = {
  id: clientConnectors.id,
  title: clientConnectors.title,
  createdBy: clientConnectors.createdBy,
  createdAt: clientConnectors.createdAt,
};

/** `row` as its builders read it. */
const connectorOf = (row: {
  id: string;
  title: string;
  createdBy: string;
  createdAt: Date;
}): ClientConnector => ({
  id: clientConnectorIdSchema.parse(row.id),
  title: row.title,
  createdBy: row.createdBy,
  createdAt: row.createdAt.toISOString(),
});

/**
 * The company's connectors not deleted, newest first, for `by`, who must
 * build: all of them, as a company has a few.
 */
export const listClientConnectors = async (
  env: Env,
  by: Acting
): Promise<ClientConnector[]> => {
  requireBuilder(by);
  const rows = await drizzle(env.DB)
    .select(listed)
    .from(clientConnectors)
    .where(isNull(clientConnectors.deletedAt))
    // Of two made in one millisecond, the later made first.
    .orderBy(desc(clientConnectors.createdAt), desc(sql`rowid`));
  return rows.map(connectorOf);
};

/** Connector `input`, not deleted, for `by`, who must build. */
export const readClientConnector = async (
  env: Env,
  by: Acting,
  input: unknown
): Promise<ClientConnector> => {
  requireBuilder(by);
  const id = clientConnectorIdSchema.safeParse(input);
  const row = id.success
    ? await drizzle(env.DB)
        .select(listed)
        .from(clientConnectors)
        .where(
          and(
            eq(clientConnectors.id, id.data),
            isNull(clientConnectors.deletedAt)
          )
        )
        .get()
    : undefined;
  if (row === undefined) {
    throw notFound();
  }
  return connectorOf(row);
};

/**
 * Adds connector `id`, titled `title`, for `by`, while they build as the
 * row lands: the check is part of the insert, so one demoted or removed
 * since their call was let in adds nothing (`role.forbidden`).
 */
const inserted = async (
  env: Env,
  by: Acting,
  id: ClientConnectorId,
  title: string
): Promise<ClientConnector> => {
  const createdAt = new Date();
  const db = drizzle(env.DB);
  const [added] = await auditedBatch(env, db, [
    insertWhere(
      db,
      clientConnectors,
      {
        id,
        title,
        createdBy: by.userId,
        createdAt,
        deletedAt: null,
        deletedBy: null,
        draftGeneration: 0,
        draftErasedAt: null,
        draftEraseTriedAt: null,
      },
      stillBuilds(env, by)
    ).returning({ id: clientConnectors.id }),
    outboxedIfChanged(db, entryOf(by, "client_connector.created", id)),
  ]);
  if (added.length === 0) {
    throw roleErrors.create("role.forbidden");
  }
  return {
    id,
    title,
    createdBy: by.userId,
    createdAt: createdAt.toISOString(),
  };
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
  return await inserted(
    env,
    by,
    newId(),
    clientConnectorErrors.parse(
      "connector.invalid",
      clientConnectorTitleSchema,
      title
    )
  );
};

/** Whose share of the sandbox a builder's connector work is. */
const whoseOf = (by: Acting): string => `connector:${by.userId}`;

/** The errors of `diagnostics`, as a builder reads them: warnings never fail. */
const problemsOf = (diagnostics: readonly Diagnostic[]): DraftProblem[] =>
  diagnostics
    .filter(({ severity }) => severity === "error")
    .map(({ file, line, message }) => ({
      at: file ?? null,
      line: line ?? null,
      message,
    }));

/**
 * How a chat's agent writes a connector's draft: as the turn and code
 * step `chat` names, from the run's own record, and admitted by `admit`
 * right before the write is sent, after every read and the slow work
 * before it: a run that ended or was revoked meanwhile writes nothing.
 */
export interface AgentWrite {
  chat?: () => Promise<ChatWriter>;
  admit?: () => Promise<void>;
}

/**
 * Creates a connector from its vendor's OpenAPI spec for `by`, who must
 * build (`ClientConnectorsApi.createFromSpec`): its tools generated from
 * the spec in the sandbox (connector-check.ts), then the connector made
 * with the spec and those tools as its draft's first files. The module
 * that exports it (`clientConnectorFiles.entry`) is its builders' to
 * write: no spec says whose account a key is. Nothing is created when the
 * spec gives no tools, or it and they are more than a draft holds, nor
 * for one who no longer builds once they are generated (their role read
 * again then). A chat's agent's (`AgentWrite`) is admitted right before
 * its draft is written, after the tools were generated, as its turn's,
 * and again right before its row lands.
 */
export const createClientConnectorFromSpec = async (
  env: Env,
  by: Acting,
  input: unknown,
  { chat, admit }: AgentWrite = {}
): Promise<ClientConnectorFromSpecAnswer> => {
  requireBuilder(by);
  const { title, spec, url, scheme, reach } = clientConnectorErrors.parse(
    "connector.invalid",
    clientConnectorFromSpecSchema,
    input
  );
  const answer = await generateConnectorTools(
    env,
    whoseOf(by),
    new TextEncoder().encode(spec),
    url,
    {
      ...(scheme === undefined ? {} : { scheme }),
      ...(reach === undefined ? {} : { reach }),
    }
  );
  if (!answer.ok) {
    return { ok: false, problems: problemsOf(answer.diagnostics) };
  }
  const files = new Map([
    [specPathOf(spec), spec],
    [clientConnectorFiles.tools, answer.source],
  ]);
  refuseGrowth({ files: 0, length: 0 }, sizeOf(files));
  // The chat's agent's turn and code step, before `admit`, which stays
  // the last check of the run before the write.
  const writer = await chat?.();
  // Read again after the generation, which may take a minute: one who no
  // longer builds, or left, creates nothing.
  await requireStillBuilds(env, by);
  await admit?.();
  // Its draft first, in an object no row names yet and nobody reaches but
  // through one, then its row: a write that fails leaves nothing anyone
  // sees, and one past it leaves the connector whole. Its draft is at the
  // generation a new row starts at. An insert that fails for any other
  // reason than the role (the database away) leaves a draft object no row
  // names and a `draft.saved` event of a connector that never was: nobody
  // reaches either. That is accepted over a row hidden until its draft is
  // written, which would take a migration.
  const id = newId();
  await writeToObject(
    {
      subject: { kind: "connector", id },
      live: liveAt(0),
      object: () => connectorDraft(env, id),
    },
    by,
    {
      revision: 0,
      changes: Object.fromEntries(files),
      detail: { files: files.size },
      ...(writer === undefined ? {} : { chat: writer }),
    }
  );
  let connector: ClientConnector;
  let admitted = false;
  try {
    // Admitted again right before the row lands, after the draft's write:
    // a run that ended, was revoked or whose approval was paused meanwhile
    // makes nothing anyone sees.
    await admit?.();
    admitted = true;
    connector = await inserted(env, by, id, title);
  } catch (error) {
    // Not admitted, or no longer one who builds as the row would land:
    // its draft goes too, so nothing of the creation is left.
    if (!admitted || roleErrors.codeOf(error) === "role.forbidden") {
      await eraseDraft(env, "connector", id).catch((error_: unknown) => {
        // Unreachable all the same: no row names it.
        log.warn("draft.unerased", {
          kind: "connector",
          id,
          ...errorFields(error_),
        });
      });
    }
    throw error;
  }
  return {
    ok: true,
    connector,
    tools: answer.tools,
    skipped: [...answer.skipped],
    moreSkipped: answer.moreSkipped,
  };
};

/**
 * Connector `input`'s draft checked for `by`, who must build: its code
 * (every file but its spec, `isSpecPath`) type-checked against the
 * connector SDK and built from its entry, in the sandbox
 * (`checkConnector`). It passes once both do; its first
 * `draftCheckMaxProblems` problems are listed. Throws as the sandbox does
 * when it had no room: no verdict on the draft.
 */
export const checkConnectorDraft = async (
  env: Env,
  by: Acting,
  input: unknown
): Promise<DraftCheck> => {
  const drafted = await connectorDrafted(env, by, input);
  const read = await filesOfObject(drafted);
  const checked = await checkConnector(env, whoseOf(by), {
    files: Object.fromEntries(
      Object.entries(read.files).filter(([path]) => !isSpecPath(path))
    ),
    entry: clientConnectorFiles.entry,
  });
  return {
    revision: read.revision,
    passed: checked.code !== undefined,
    problems: problemsOf(checked.diagnostics).slice(0, draftCheckMaxProblems),
  };
};

/**
 * Writes `changes` into connector `input`'s draft over `revision`, the one
 * `by` read, as their own checkpoint or their chat's agent's turn
 * (`AgentWrite`, admitted after the draft is read): only while they build
 * and it isn't deleted. `draft.conflict` once another change landed; `connector.too_large`
 * when it would grow the draft past `clientConnectorLimits`;
 * `connector.invalid` when a path it adds can't exist on a disk beside
 * another (`pathCollisions`).
 */
export const writeConnectorDraft = async (
  env: Env,
  by: Acting,
  input: unknown,
  revision: number,
  changes: unknown,
  { chat, admit }: AgentWrite = {}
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
  refuseGrowth(before, sizeOf(files));
  // Paths only a case-sensitive disk tells apart, or a file where another
  // path makes a folder: as an App's are (apps/apps.ts `checkPaths`).
  const collisions = pathCollisions(files.keys(), added);
  if (collisions.length > 0) {
    throw clientConnectorErrors.create("connector.invalid", {
      issues: collisions,
    });
  }
  const writer = await chat?.();
  // Checked again right before the write: a connector deleted meanwhile,
  // or a person who no longer builds, writes nothing; and the run's
  // admission last, after every lookup, so a run that ended, was revoked
  // or whose approval was paused meanwhile writes nothing either.
  const writable = await connectorDrafted(env, by, drafted.subject.id);
  await requireStillBuilds(env, by);
  await admit?.();
  return await writeToObject(writable, by, {
    revision,
    changes: parsed,
    detail: { files: Object.keys(parsed).length },
    ...(writer === undefined ? {} : { chat: writer }),
  });
};

/**
 * Deletes connector `input` for `by`, while they build, and erases its
 * draft: the clock's (apps/drafts/erasures.ts) should its object fail now.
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
        and(
          eq(clientConnectors.id, id),
          isNull(clientConnectors.deletedAt),
          stillBuilds(env, by)
        )
      )
      .returning({ id: clientConnectors.id }),
    outboxedIfChanged(db, entryOf(by, "client_connector.deleted", id)),
  ]);
  if (deleted.length === 0) {
    await requireStillBuilds(env, by);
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
 * A client connector as drafts see it (apps/drafts/drafts.ts): its draft,
 * written by the company's builders while it isn't deleted. It has no versions
 * yet: sealing one comes with proposing it.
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
