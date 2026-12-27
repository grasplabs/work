import { ValueDefinitionError } from "@grasp-os/runtime/app";
import { schemaFromDescriptor } from "@grasp-os/runtime/host";
import { actorOf } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import type { CatalogSource } from "@grasp-os/shared/connector-catalog";
import type { ConnectorContractAction } from "@grasp-os/shared/connector-contracts";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { canonicalJson } from "@grasp-os/shared/json";
import { lazy } from "@grasp-os/shared/lazy";
import { log } from "@grasp-os/shared/log";
import {
  requireAdmin,
  requireBuilder,
  roleErrors,
} from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WorkflowActionRef } from "@grasp-os/shared/workflow-actions";
import {
  catalogBindingKinds,
  catalogContractSchema,
  eventIngressKinds,
  workflowResourceErrors,
} from "@grasp-os/shared/workflow-resources";
import type {
  CatalogBindingKind,
  CatalogContractDefinition,
  CatalogContractEntry,
} from "@grasp-os/shared/workflow-resources";
import { and, asc, eq, getTableColumns, notLike, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxedIfChanged } from "./audit/outbox.ts";
import type { Acting } from "./auth/identity.ts";
import {
  emailReplyContract,
  emailReplyData,
} from "./builtins/release-contracts.ts";
import { workflowCatalogContracts } from "./db/core/schema.ts";
import { inList, isUniqueViolation } from "./db/d1.ts";
import { insertWhere } from "./db/insert-where.ts";
import { stillAdminSql } from "./organization/admin.ts";
import {
  envelopedSchema,
  envelopedSchemaText,
  forValidation,
  readEnvelope,
} from "./workflows/connector-schemas.ts";
import { takesPageAnswers } from "./workflows/exact-values.ts";

// The host catalog of contracts independent workflows bind (platform
// specification 13.2): connector, model, decision and event contracts, each a
// key and the SDK descriptors of what a call passes and returns, or of each
// event type's data; a connector's operation may instead carry a native
// connector's own JSON Schemas, as connect confirms them
// (connector-schemas.ts). A workflow's validation resolves its bindings'
// contract keys here; an admin's approval (bindings/approvals.ts) then names
// what serves each. Threat model, and how each is closed:
//
// - A contract changing under the versions that pinned it: a key is
//   published once and never changed (the database refuses updates,
//   deletions and any insert over a row it holds, by its key or its rowid,
//   whatever the conflict clause: migrations 0080 and 0101); a new shape
//   is a new key. A version pins a key and its fingerprint, the SHA-256 of
//   the canonical contract.
// - A contract the validator can't hold: a published contract is parsed
//   (`catalogContractSchema`, with its limits and the fields each kind
//   needs) and each of its descriptors compiled by the SDK before it is
//   stored; one refused is never stored.
// - Who publishes: only the organization's admins, re-checked in the
//   statement that stores it, and audited; the release's install, the
//   contracts a built-in blueprint's workflows bind
//   (`ensureReleaseContract`), only under a key nobody has taken; and, for
//   a builder, an app's action as connect describes it
//   (`ensureActionContract`). A builder only says which action: what the
//   contract holds is read from connect by core, its key is its content's
//   hash, so nobody chooses what a key means, and it is audited as theirs.
//   It grants nothing, as no contract does: what serves its binding is
//   still an admin's approval. Its schemas are a native action's, confirmed
//   as an admin's are, or a server's as connect serves it to a shared
//   connection, which holds no pattern (connect's mcp/served-schemas.ts), so
//   core runs none a server wrote (GRA-982). That it only reads is what
//   connect took it for then, checked again as its binding is approved and
//   at every start (bindings/targets.ts), and by connect at every call
//   (workflows/resource-calls.ts).

/** A stored contract, as a validation resolves it. */
const storedSchema = z.strictObject({
  kind: z.enum(catalogBindingKinds),
  input: z.string().optional(),
  output: z.string().optional(),
  response: z.string().optional(),
  operations: z
    .record(
      z.string(),
      z.strictObject({
        input: z.string(),
        output: z.string(),
        readOnly: z.boolean().optional(),
        answersFile: z.literal(true).optional(),
        takesFiles: z.literal(true).optional(),
      })
    )
    .optional(),
  events: z
    .record(
      z.string(),
      z.strictObject({
        data: z.string(),
        browser: z.boolean(),
        ingress: z.enum(eventIngressKinds).optional(),
      })
    )
    .optional(),
});

/** A stored catalog contract, as a validation resolves it. */
export interface ResolvedCatalogContract {
  key: string;
  kind: CatalogBindingKind;
  fingerprint: string;
  contract: z.infer<typeof storedSchema>;
}

const entryOf = (
  row: Omit<typeof workflowCatalogContracts.$inferSelect, "contract">
) => ({
  key: row.key,
  kind: row.kind,
  fingerprint: row.fingerprint,
  publishedBy: row.publishedBy,
  publishedAt: row.publishedAt.toISOString(),
});

const contractInvalid = (issue: string) =>
  workflowResourceErrors.create("workflow.contract_invalid", {
    issues: [issue],
  });

/** What a native operation's contract records of it, besides its schemas. */
interface Declared {
  readOnly?: boolean;
  answersFile?: true;
  takesFiles?: true;
}

/**
 * Refuses (`workflow.contract_invalid`) an operation whose record of what
 * it is differs from what its connector declares (`confirmed`, as connect
 * confirmed it). Whether it only reads is the connector's to say, not the
 * admin's: a write published as a read would leave the writes a model may
 * steer out of a version's review (GRA-718). A file answer (GRA-886) and
 * attached files (GRA-887) are sealed into the contract the same way, so
 * a call reads them from what was approved, never from connect as it is
 * then.
 */
const requireDeclared = (
  operation: string,
  { readOnly, answersFile, takesFiles }: Declared,
  confirmed: Declared & { readOnly: boolean }
): void => {
  if ((readOnly ?? false) !== confirmed.readOnly) {
    throw contractInvalid(
      `operations.${operation}: readOnly must be what its connector declares (${String(confirmed.readOnly)}).`
    );
  }
  if ((answersFile ?? false) !== (confirmed.answersFile ?? false)) {
    throw contractInvalid(
      `operations.${operation}: answersFile must be what its connector declares.`
    );
  }
  if ((takesFiles ?? false) !== (confirmed.takesFiles ?? false)) {
    throw contractInvalid(
      `operations.${operation}: takesFiles must be what its connector declares.`
    );
  }
};

/**
 * Refuses (`workflow.contract_invalid`) an operation described by JSON
 * Schema (connector-schemas.ts) unless it is a connector contract's, both
 * its input and output are, each is one the allow-list admits, and connect
 * confirms they are exactly a native action of this release by that tool,
 * its `readOnly`, whether it answers a file and whether it attaches files,
 * as the connector declares them.
 * Nothing else may put a pattern where core runs it (GRA-982).
 * No release contract or built-in blueprint has such an operation, so the
 * install at boot never asks connect: shipping one would make it, where
 * connect may not be up yet (and isn't there in the on-prem smoke run).
 */
const requireNativeOperations = async (
  env: Env,
  contract: {
    kind: CatalogBindingKind;
    operations?: Record<
      string,
      {
        input: string;
        output: string;
        readOnly?: boolean;
        answersFile?: true;
        takesFiles?: true;
      }
    >;
  }
): Promise<void> => {
  for (const [
    operation,
    { input, output, readOnly, answersFile, takesFiles },
  ] of Object.entries(contract.operations ?? {})) {
    const enveloped = [input, output].filter(
      (text) => envelopedSchema(text) !== undefined
    ).length;
    if (enveloped === 0) {
      // A file answer is a native connector's to declare, confirmed below.
      if (answersFile === true) {
        throw contractInvalid(
          `operations.${operation}: Only an operation described by its native connector's JSON Schemas answers a file.`
        );
      }
      // So is attaching files (GRA-887).
      if (takesFiles === true) {
        throw contractInvalid(
          `operations.${operation}: Only an operation described by its native connector's JSON Schemas attaches files.`
        );
      }
      continue;
    }
    if (contract.kind !== "connector" || enveloped !== 2) {
      throw contractInvalid(
        `operations.${operation}: Only a connector's operation is described by JSON Schema, its input and output both.`
      );
    }
    const inputSchema = envelopedSchemaText(input);
    const outputSchema = envelopedSchemaText(output);
    if (
      readEnvelope(input) === undefined ||
      readEnvelope(output) === undefined ||
      inputSchema === undefined ||
      outputSchema === undefined
    ) {
      throw contractInvalid(
        `operations.${operation}: Its JSON Schema uses something a connector call's check doesn't enforce.`
      );
    }
    let confirmed: Declared & { readOnly: boolean };
    try {
      // oxlint-disable-next-line no-await-in-loop -- one confirmation per operation, each bounded
      confirmed = await env.CONNECT.nativeOperation({
        tool: operation,
        input: inputSchema,
        output: outputSchema,
      });
    } catch (error) {
      if (isExpectedError(error)) {
        throw contractInvalid(
          `operations.${operation}: Its JSON Schemas aren't exactly a native connector action's of this release.`
        );
      }
      throw error;
    }
    requireDeclared(
      operation,
      { readOnly, answersFile, takesFiles },
      confirmed
    );
  }
};

/** The platform's reply data, canonical, as an `email` type's must be. */
const emailReplyText = lazy(() =>
  canonicalJson(z.json().parse(JSON.parse(emailReplyData)))
);

/**
 * Refuses (`workflow.contract_invalid`) an `email` type whose data isn't
 * exactly the platform's reply (`emailReplyData`), compared canonically:
 * a reply is admitted as core reads it off the message, never as an admin
 * might shape it, so a type taking anything else would refuse every one.
 */
const requireEmailReplies = (
  events: Readonly<Record<string, { data: string; ingress?: string }>> = {}
): void => {
  for (const [type, { data, ingress }] of Object.entries(events)) {
    if (ingress !== "email") {
      continue;
    }
    let text: string | undefined;
    try {
      text = canonicalJson(z.json().parse(JSON.parse(data)));
    } catch {
      text = undefined;
    }
    if (text !== emailReplyText()) {
      throw contractInvalid(
        `events.${type}: An email type's data is the platform's reply (${emailReplyContract}'s).`
      );
    }
  }
};

/**
 * Refuses (`workflow.contract_invalid`) a contract with a descriptor the
 * SDK can't compile, as a workflow's validation reads it (`forValidation`).
 */
const requireDescriptors = (
  contract: Omit<CatalogContractDefinition, "key">
): void => {
  const {
    input,
    response,
    operations = {},
    events = {},
  } = forValidation(contract);
  const descriptors: [string, string | undefined][] = [
    ["input", input],
    ["response", response],
    ...Object.entries(operations).flatMap(
      ([name, operation]): [string, string][] => [
        [`operations.${name}.input`, operation.input],
        [`operations.${name}.output`, operation.output],
      ]
    ),
    ...Object.entries(events).map(([type, { data }]): [string, string] => [
      `events.${type}.data`,
      data,
    ]),
  ];
  for (const [path, text] of descriptors) {
    if (text === undefined) {
      continue;
    }
    try {
      schemaFromDescriptor(text);
    } catch (error) {
      if (error instanceof ValueDefinitionError) {
        throw contractInvalid(`${path}: ${error.message}`);
      }
      throw error;
    }
  }
};

/**
 * `input` as the catalog stores it: refused unless each of its descriptors
 * compiles, and a decision contract's response schema takes what a person
 * can answer (`workflow.contract_invalid`).
 */
const checkedCatalogContract = async (
  env: Env,
  input: unknown,
  /** Its operations are a connector's server's, as connect served them to core. */
  served = false
) => {
  const { key, ...contract } = workflowResourceErrors.parse(
    "workflow.contract_invalid",
    catalogContractSchema,
    input
  );
  if (!served) {
    await requireNativeOperations(env, contract);
  }
  requireDescriptors(contract);
  // A decision is answered on its page, with no payload or a comment: a
  // response schema taking neither could never be answered.
  if (
    contract.kind === "decision" &&
    contract.response !== undefined &&
    !takesPageAnswers(contract.response)
  ) {
    throw workflowResourceErrors.create("workflow.contract_invalid", {
      issues: [
        "response: A person answers a decision with no payload or with { comment }: take one of them.",
      ],
    });
  }
  requireEmailReplies(contract.events);
  const text = canonicalJson(contract);
  return { key, kind: contract.kind, text, fingerprint: await sha256Hex(text) };
};

/**
 * Publishes a contract to the catalog for `by`, one of the organization's own
 * admins: refused unless it is a contract the catalog takes
 * (`checkedCatalogContract`), and once its key is taken
 * (`workflow.contract_exists`).
 */
export const publishCatalogContract = async (
  env: Env,
  by: Identity,
  input: unknown
): Promise<CatalogContractEntry> => {
  requireAdmin(by);
  const { key, kind, text, fingerprint } = await checkedCatalogContract(
    env,
    input
  );
  const publishedAt = new Date();
  const db = drizzle(env.DB);
  let stored: { key: string }[];
  try {
    [stored] = await auditedBatch(env, db, [
      insertWhere(
        db,
        workflowCatalogContracts,
        {
          key,
          kind,
          contract: text,
          fingerprint,
          publishedBy: by.userId,
          publishedAt,
        },
        stillAdminSql(env, by)
      ).returning({ key: workflowCatalogContracts.key }),
      outboxedIfChanged(db, {
        actor: actorOf(by),
        action: "workflow.contract.published",
        target: { type: "workflow_contract", id: key },
        detail: { kind, fingerprint },
      }),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw workflowResourceErrors.create("workflow.contract_exists");
    }
    throw error;
  }
  if (stored.length === 0) {
    // No longer an admin as the statement ran.
    throw roleErrors.create("role.forbidden");
  }
  return {
    key,
    kind,
    fingerprint,
    publishedBy: by.userId,
    publishedAt: publishedAt.toISOString(),
  };
};

/** Who the catalog names as publishing what no admin wrote. */
const releasePublisher = "grasp";

type CheckedContract = Awaited<ReturnType<typeof checkedCatalogContract>>;

/**
 * Stores `checked` as published by Grasp unless its key is taken, audited
 * by `entry` only when it is stored: the fingerprint the catalog has under
 * its key, whoever published it. A key is never changed once published.
 */
const ensureContract = async (
  env: Env,
  { key, kind, text, fingerprint }: CheckedContract,
  entry: Pick<AuditEntry, "actor" | "detail">
): Promise<string | undefined> => {
  const db = drizzle(env.DB);
  // Not an insert over the key's row, which the database refuses whatever
  // the conflict clause (migrations 0080 and 0101): one only while there is
  // none.
  await auditedBatch(env, db, [
    insertWhere(
      db,
      workflowCatalogContracts,
      {
        key,
        kind,
        contract: text,
        fingerprint,
        publishedBy: releasePublisher,
        publishedAt: new Date(),
      },
      sql`NOT EXISTS (SELECT 1 FROM workflow_catalog_contracts WHERE key = ${key})`
    ),
    outboxedIfChanged(db, {
      actor: entry.actor,
      action: "workflow.contract.published",
      target: { type: "workflow_contract", id: key },
      detail: { kind, fingerprint, ...entry.detail },
    }),
  ]);
  const stored = await db
    .select({ fingerprint: workflowCatalogContracts.fingerprint })
    .from(workflowCatalogContracts)
    .where(eq(workflowCatalogContracts.key, key))
    .get();
  return stored?.fingerprint;
};

/**
 * Publishes `input`, a contract a built-in blueprint ships, as the
 * release's install (app-blueprints.ts): checked as an admin's is, and
 * stored only while its key isn't taken, audited only then. One taken
 * already, by an earlier install or by an admin, stays as it is: a
 * different contract under it is logged, and a definition binding the key
 * is checked against the contract stored, as any is. A contract grants
 * nothing: what serves its binding is still an admin's approval.
 */
export const ensureReleaseContract = async (
  env: Env,
  input: unknown,
  /** What the audit event names it shipped with: the built-in. */
  detail: Readonly<Record<string, string>>
): Promise<void> => {
  const checked = await checkedCatalogContract(env, input);
  const stored = await ensureContract(env, checked, {
    actor: { type: "system" },
    detail,
  });
  if (stored !== checked.fingerprint) {
    log.warn("builtins.contract_differs", { key: checked.key, ...detail });
  }
};

/** What starts the key of a contract made of an app's action, by who describes it. */
export const actionKeyPrefix: Readonly<Record<CatalogSource, string>> = {
  native: "native/",
  connector: "connector/",
};

/** `text` as part of a catalog key, at most `max` characters: a label, never what tells two apart. */
const keyPart = (text: string, max: number): string =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9.-]+/gu, "-")
    .replace(/^[.-]+/u, "")
    .slice(0, max);

/** A connector's JSON Schema text as a contract stores it (connector-schemas.ts), canonically. */
const enveloped = (schema: string): string =>
  canonicalJson({
    format: "json",
    document: z.json().parse(JSON.parse(schema)),
  });

/**
 * Has the catalog hold the contract of one action of an app alone, as
 * connect `served` it, for builder `by`: its key, which its content's hash tells
 * apart, so the same action is the same key every time and a changed one
 * another. Audited as `by`'s when it is new.
 */
export const ensureActionContract = async (
  env: Env,
  by: Acting,
  { source, connector }: Pick<WorkflowActionRef, "source" | "connector">,
  served: ConnectorContractAction
): Promise<string> => {
  requireBuilder(by);
  const contract = {
    kind: "connector",
    operations: {
      [served.tool]: {
        input: enveloped(served.input),
        output: enveloped(served.output),
        readOnly: served.readOnly,
        ...(served.answersFile === true ? { answersFile: true } : {}),
        ...(served.takesFiles === true ? { takesFiles: true } : {}),
      },
    },
  };
  const hash = await sha256Hex(canonicalJson(contract));
  const key = `${actionKeyPrefix[source]}${keyPart(connector, 40)}/${keyPart(served.tool, 50)}.${hash.slice(0, 16)}`;
  const checked = await checkedCatalogContract(
    env,
    { key, ...contract },
    source === "connector"
  );
  const stored = await ensureContract(env, checked, {
    actor: by.actor ?? actorOf(by),
    detail: { source, connector, action: served.tool },
  });
  if (stored !== checked.fingerprint) {
    // An admin published something else under this very key.
    throw workflowResourceErrors.create("workflow.contract_exists");
  }
  return key;
};

/** The catalog's contracts, by key, for builders. */
export const catalogContracts = async (
  env: Env,
  by: Pick<Identity, "role">
): Promise<CatalogContractEntry[]> => {
  requireBuilder(by);
  const { contract: _contract, ...listed } = getTableColumns(
    workflowCatalogContracts
  );
  const rows = await drizzle(env.DB)
    .select(listed)
    .from(workflowCatalogContracts)
    .orderBy(asc(workflowCatalogContracts.key));
  return rows.map(entryOf);
};

/**
 * `row`, a stored catalog contract, checked against its fingerprint:
 * undefined for one that no longer hashes to it, left out so nothing
 * validates against it.
 */
const intactContract = async (
  row: typeof workflowCatalogContracts.$inferSelect
): Promise<ResolvedCatalogContract | undefined> =>
  (await sha256Hex(row.contract)) === row.fingerprint
    ? {
        key: row.key,
        kind: row.kind,
        fingerprint: row.fingerprint,
        contract: storedSchema.parse(JSON.parse(row.contract)),
      }
    : undefined;

/**
 * The catalog contracts `keys` name, those there are and intact
 * (`intactContract`).
 */
export const resolveCatalogKeys = async (
  env: Env,
  keys: readonly string[]
): Promise<Map<string, ResolvedCatalogContract>> => {
  const found = new Map<string, ResolvedCatalogContract>();
  if (keys.length === 0) {
    return found;
  }
  const rows = await drizzle(env.DB)
    .select()
    .from(workflowCatalogContracts)
    // As one bound parameter: a version names at most 64, but an App's
    // bound workflows together may name more than D1's 100.
    .where(inList(workflowCatalogContracts.key, keys));
  for (const row of rows) {
    // oxlint-disable-next-line no-await-in-loop -- one hash per named contract
    const contract = await intactContract(row);
    if (contract !== undefined) {
      found.set(row.key, contract);
    }
  }
  return found;
};

/** A descriptor's JSON text, read back as JSON for whoever binds it. */
const descriptorOf = (text: string | undefined): unknown =>
  text === undefined ? undefined : JSON.parse(text);

/**
 * A catalog contract as someone writing a definition binds it: its key,
 * kind, and what a call passes and gets back, each descriptor as JSON.
 */
export interface CatalogContractTerms {
  key: string;
  kind: CatalogBindingKind;
  input?: unknown;
  output?: unknown;
  response?: unknown;
  operations?: Record<
    string,
    { input: unknown; output: unknown; readOnly: boolean }
  >;
  events?: Record<string, { data: unknown }>;
}

const termsOf = ({
  key,
  kind,
  contract,
}: ResolvedCatalogContract): CatalogContractTerms => {
  const { input, output, response, operations, events } = contract;
  const terms: CatalogContractTerms = { key, kind };
  if (input !== undefined) {
    terms.input = descriptorOf(input);
  }
  if (output !== undefined) {
    terms.output = descriptorOf(output);
  }
  if (response !== undefined) {
    terms.response = descriptorOf(response);
  }
  if (operations !== undefined) {
    terms.operations = Object.fromEntries(
      Object.entries(operations).map(([name, operation]) => [
        name,
        {
          input: descriptorOf(operation.input),
          output: descriptorOf(operation.output),
          readOnly: operation.readOnly ?? false,
        },
      ])
    );
  }
  if (events !== undefined) {
    terms.events = Object.fromEntries(
      Object.entries(events).map(([type, event]) => [
        type,
        { data: descriptorOf(event.data) },
      ])
    );
  }
  return terms;
};

/**
 * The catalog's contracts with their terms, for builders, but those made
 * of an app's action (`ensureActionContract`), which workflow-actions.ts
 * lists as its app offers them now. Only those intact, as validation
 * resolves them (`intactContract`), read once.
 */
export const catalogContractTerms = async (
  env: Env,
  by: Pick<Identity, "role">
): Promise<CatalogContractTerms[]> => {
  requireBuilder(by);
  const rows = await drizzle(env.DB)
    .select()
    .from(workflowCatalogContracts)
    .where(
      and(
        ...Object.values(actionKeyPrefix).map((prefix) =>
          notLike(workflowCatalogContracts.key, `${prefix}%`)
        )
      )
    )
    .orderBy(asc(workflowCatalogContracts.key));
  const terms: CatalogContractTerms[] = [];
  for (const row of rows) {
    // oxlint-disable-next-line no-await-in-loop -- one hash per contract
    const contract = await intactContract(row);
    if (contract !== undefined) {
      terms.push(termsOf(contract));
    }
  }
  return terms;
};
