import { compilerVersion } from "@grasp-os/compiler";
import { definitionText } from "@grasp-os/runtime/definition";
import type { AppDefinition } from "@grasp-os/runtime/definition";
import { appErrors, fromBlueprintSchema } from "@grasp-os/shared/apps";
import type {
  AppBlueprintsApi,
  Blueprint,
  CreatedFromBlueprint,
  FromBlueprint,
} from "@grasp-os/shared/apps";
import { actorOf } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { appIdSchema, blueprintIdSchema } from "@grasp-os/shared/ids";
import type { AppId, BlueprintId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { blueprintWorkflowSchema } from "@grasp-os/shared/permissions";
import type { BlueprintWorkflow } from "@grasp-os/shared/permissions";
import { canBuild, requireBuilder, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { and, asc, desc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import type { BuiltinBlueprint } from "#blueprints";

import { auditedBatch, outboxed, outboxedIfChanged } from "../audit/outbox.ts";
import { actingNow } from "../auth/identity.ts";
import type { Acting } from "../auth/identity.ts";
import { activeMember } from "../auth/membership-sql.ts";
import {
  apps,
  appVersions,
  appWorkflowBindings,
  blueprints,
  permissions,
} from "../db/core/schema.ts";
import { insertWhere } from "../db/insert-where.ts";
import {
  declarableOf,
  declaredRequests,
  toPermission,
  workflowStartRequests,
} from "../permissions/permissions.ts";
import { withPerson } from "../rpc/session-check.ts";
import type { SessionCheck } from "../rpc/session-check.ts";
import { CoreRpcTarget } from "../rpc/target.ts";
import { readAppVersion, readStored } from "../versions/versions.ts";
import type { AppVersionRow } from "../versions/versions.ts";
import { ensureReleaseContract } from "../workflows/catalog.ts";
import { deleteWorkflowResource } from "../workflows/deletion.ts";
import { workflowSteps } from "../workflows/publish.ts";
import { createWorkflowResource } from "../workflows/resources.ts";
import { definitionProblems } from "../workflows/versions.ts";
import { appsFoundBy, stillOpenTo } from "./access.ts";
import {
  appFor,
  blueprintFiles,
  changeEntry,
  deleteOtherBlueprintTrees,
  editableApp,
  stillEditableSql,
  storeBlueprintTree,
  storeTree,
  hasPages,
  toApp,
  toVersion,
  versionTree,
} from "./apps.ts";
import { withGeneratedCode } from "./definition.ts";
import { refuseAppWorkflows } from "./no-workflows.ts";
import { storedVersion } from "./versions/commit.ts";

// Blueprints: code to create Apps from, each its own record. A builder of
// an App marks one of its versions as a blueprint, which whoever has a
// role in the App (access.ts) and builds (an admin or builder in the
// organization) creates an App of their own from. The release ships
// others, the built-ins (apps/core/blueprints/, builtins/builtins.ts), which
// everyone who builds creates from, and which only the install changes.
// Either way the new App is theirs, with a fresh ID, labelled with the
// blueprint it came from (`apps.blueprint`), which grants nothing. Its
// first version is the blueprint's code, and it asks for what the blueprint
// declares, each request waiting for an admin: a built-in's
// `blueprint.json`, or what the App asked for or was given as the version
// was marked, of the kinds that name the same thing for whoever creates
// from it (`declarableOf` in permissions/permissions.ts). Its builders ask for
// the rest themselves. Nothing else
// comes with it: none of the App's data (its storage, its workflows'
// state, its runs), settings (parameter values), members or error log.
// A marked blueprint's code is its version's tree, which never changes.
//
// The copy doesn't inherit what its source may have read
// (provenance.ts): it has no sources until an admin grants its
// requests, so whoever it is shared with meanwhile passes the check.
// Every file a builder stored in the code is copied as it is, taken to
// hold no data: builders must not put data into code. What chats about
// the App start with is its instruction file in the Brain, the source's
// own, which is never copied (skills/instruction-files.ts).
//
// A built-in may also ship independent workflows (`workflows`, from the
// release's `blueprint.json`): each App created from it gets one of each,
// bound to it under the workflow's alias. Neither installing a built-in
// nor creating from it grants authority (GRA-402). Threat model, and how
// each is closed:
//
// - Authority copied with the code: each workflow is created fresh, the
//   creator's own, its ID minted here, and its first version published
//   from the release's definition as the creator's own publication. It
//   holds no approval: each catalog binding it declares (a model, a
//   connector) serves nothing until an admin approves it for that very
//   version (bindings/approvals.ts). The App's permission to start it is
//   a request that waits for an admin, as any other. Nothing is copied
//   from another App or workflow, and no approval, grant or run written.
// - The definition naming another workflow: a workflow/1 document names none,
//   and what it binds resolves as any publication of the creator's would.
// - The App's binding as a grant: it pins the version and nothing more
//   (workflow-bindings.ts), and lands in the batch that creates the
//   App, so the App is never seen without it.
// - A marked blueprint carrying its App's workflows: it ships none; a
//   copy's builders bind the workflows they want themselves.
// - Workflows made in bulk or without trace: each counts toward the
//   creator's quota (`workflowResourcesPerPerson`), and is audited as
//   any creation and publication; its name is the blueprint's and the
//   alias's with a random suffix, so copies never collide.
// - A failure halfway: every definition is checked as publication checks
//   it before any workflow is made, so a definition that wouldn't publish
//   makes none. The workflows are created and published before the App's
//   batch; if one of them fails, or the batch is refused, those made are
//   deleted (`discardShipped`), and one a deletion misses stays the
//   creator's own, bound to nothing and allowed nothing. Either way each counts toward the creator's
//   quota, which deleted workflows do too.
//
// A built-in changes with the release; an App created from it keeps the
// code it was created with.
//
// Marking, unmarking, installing, creating and removing are audited, each
// in the same batch as its change.

// A teammate also has no app_id. Only an App can be a built-in.
const appKind = isNull(blueprints.teammateId);
const builtinKind = and(appKind, isNull(blueprints.appId));

// Narrow the nullable columns guaranteed by the blueprints_kind check.
const appData = (row: typeof blueprints.$inferSelect) => {
  const { name, description, tree, permissions: declared, workflows } = row;
  if (
    row.teammateId !== null ||
    name === null ||
    description === null ||
    tree === null ||
    declared === null ||
    workflows === null
  ) {
    throw appErrors.create("app.blueprint_not_found");
  }
  return { ...row, name, description, tree, permissions: declared, workflows };
};
type Row = ReturnType<typeof appData>;

/** Random hex characters a shipped workflow's name ends with. */
const workflowSuffixLength = 8;

/** Longest workflow name (`workflowNameSchema`). */
const workflowNameMax = 63;

/**
 * The name of the workflow a copy of blueprint `blueprint` gets for its
 * workflow `alias`: both, and a random suffix, as no name is ever given
 * to two workflows.
 */
const shippedWorkflowName = (blueprint: string, alias: string): string => {
  const suffix = crypto
    .randomUUID()
    .replaceAll("-", "")
    .slice(0, workflowSuffixLength);
  const prefix = `${blueprint}-${alias}`.slice(
    0,
    workflowNameMax - workflowSuffixLength - 1
  );
  return `${prefix}-${suffix}`;
};

/** A workflow a copy got, created and published for it. */
interface ShippedWorkflow {
  alias: string;
  binding: string;
  workflowId: string;
  version: number;
}

/**
 * Deletes the workflows made for a copy that was refused, before or at
 * its batch, which nothing binds and nothing may start: best-effort, as
 * its creator, or an admin where they no longer build it, may delete one
 * left behind. Each still counts toward their quota, as any deleted
 * workflow does.
 */
const discardShipped = async (
  env: Env,
  by: Acting,
  workflows: readonly Pick<ShippedWorkflow, "workflowId">[]
): Promise<void> => {
  for (const { workflowId } of workflows) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- a few, one at a time
      await deleteWorkflowResource(env, by, workflowId);
    } catch (error) {
      log.warn("blueprints.workflow_discard_failed", {
        workflowId,
        ...errorFields(error),
      });
    }
  }
};

/**
 * Creates and publishes, for `by`, a workflow of their own of each one
 * `shipped` lists (see above): created and published one at a time, as
 * `by` would themselves.
 */
const createShippedWorkflows = async (
  env: Env,
  by: Acting & Identity,
  blueprint: string,
  shipped: readonly BlueprintWorkflow[]
): Promise<ShippedWorkflow[]> => {
  // A workflow/1 document names no workflow: each copy's is
  // published as the release wrote it, under a name of its own.
  const named = shipped.map(({ alias, binding, definition }) => ({
    alias,
    binding,
    name: shippedWorkflowName(blueprint, alias),
    definition,
  }));
  // Every definition checked as its publication will check it, before any
  // workflow is made: a creation counts toward the creator's quota for
  // good, deleted or not, so none is made for a definition that wouldn't
  // publish.
  for (const { definition } of named) {
    // oxlint-disable-next-line no-await-in-loop -- a few, one at a time
    const { problems } = await definitionProblems(
      env,
      undefined,
      definition,
      `blueprint:${blueprint}`,
      { requireSteps: true }
    );
    if (problems.length > 0) {
      throw workflowResourceErrors.create("workflow.definition_invalid", {
        // Each a code, a pointer and fixed text, as publication refuses it.
        problems: problems.map((problem) => ({ ...problem })),
      });
    }
  }
  const created: ShippedWorkflow[] = [];
  // Every workflow made so far, published or not: deleted if a later one
  // fails (`discardShipped`).
  const made: { workflowId: string }[] = [];
  try {
    for (const { alias, binding, name, definition } of named) {
      // oxlint-disable-next-line no-await-in-loop -- a few, one at a time
      const workflow = await createWorkflowResource(env, by, name);
      made.push({ workflowId: workflow.id });
      // Its first version, built and made live as a publish of its draft
      // would (workflows/publish.ts), with no draft to empty.
      // oxlint-disable-next-line no-await-in-loop -- after its creation
      const version = await workflowSteps.build(env, by, workflow.id, {
        draft: { base: null, changes: {}, definition, revision: 0 },
        files: new Map(),
        outdated: false,
      });
      // oxlint-disable-next-line no-await-in-loop -- after it is built
      await workflowSteps.activate(env, by, workflow.id, {
        version,
        basedOn: null,
        made: null,
      });
      created.push({ alias, binding, workflowId: workflow.id, version });
    }
  } catch (error) {
    await discardShipped(env, by, made);
    throw error;
  }
  return created;
};

const toBlueprint = (row: Row): Blueprint => ({
  id: blueprintIdSchema.parse(row.id),
  name: row.name,
  description: row.description,
  app: row.appId === null ? null : appIdSchema.parse(row.appId),
  version: row.version,
  markedBy: row.markedBy,
  markedAt: row.markedAt.toISOString(),
  permissions: row.permissions,
});

/** The blueprint `id`, if there is one. */
const blueprintRow = async (
  env: Env,
  id: BlueprintId
): Promise<Row | undefined> => {
  const row = await drizzle(env.DB)
    .select()
    .from(blueprints)
    .where(and(appKind, eq(blueprints.id, id)))
    .get();
  return row && appData(row);
};

/**
 * The blueprints `by` may see, newest first: those of the Apps they have
 * a role in, and, if they build, the built-ins.
 */
export const listBlueprints = async (
  env: Env,
  by: Acting
): Promise<Blueprint[]> => {
  const rows = await drizzle(env.DB)
    .select({ blueprint: blueprints })
    .from(blueprints)
    .leftJoin(apps, eq(apps.id, blueprints.appId))
    .where(
      and(
        appKind,
        or(
          canBuild(by.role) ? isNull(blueprints.appId) : undefined,
          and(isNotNull(blueprints.appId), appsFoundBy(env, by))
        )
      )
    )
    .orderBy(desc(blueprints.markedAt), asc(blueprints.id));
  return rows.map(({ blueprint }) => toBlueprint(appData(blueprint)));
};

/**
 * Marks a version as a blueprint: its tree, its App's name and
 * description, and what its App asks for or was given that each App
 * created from it asks for too (`declarableOf`). Marking it again changes
 * nothing.
 */
export const markBlueprint = async (
  env: Env,
  by: Identity,
  app: unknown,
  version: unknown
): Promise<Blueprint> => {
  const found = await editableApp(env, by, app);
  const { row, definition: versionDefinition } = await readAppVersion(
    env,
    found.id,
    version
  );
  // Without the workflows it binds: each App created from it binds
  // workflows of its own (`BlueprintWorkflow`), never this App's.
  const held = versionDefinition.definition;
  const definition: AppDefinition =
    held.bindings.workflows === undefined
      ? held
      : {
          ...held,
          bindings: {
            ...held.bindings,
            workflows: Object.fromEntries(
              Object.entries(held.bindings.workflows).map(
                ([alias, { workflow: _bound, ...declared }]) => [
                  alias,
                  declared,
                ]
              )
            ),
          },
        };
  const db = drizzle(env.DB);
  const marked = async () =>
    await db
      .select()
      .from(blueprints)
      .where(
        and(
          appKind,
          eq(blueprints.appId, found.id),
          eq(blueprints.version, row.version)
        )
      )
      .get();
  const already = await marked();
  if (already) {
    return toBlueprint(appData(already));
  }
  const id = blueprintIdSchema.parse(crypto.randomUUID());
  // Its code is the version's tree, already stored under the App and never
  // deleted: nothing is copied, so marking and unmarking leave nothing
  // behind in storage.
  await auditedBatch(env, db, [
    insertWhere(
      db,
      blueprints,
      {
        id,
        name: found.name,
        description: found.description,
        tree: row.tree,
        definition: definitionText(definition),
        definitionHash: null,
        teammateId: null,
        appId: found.id,
        version: row.version,
        permissions: await declarableOf(env, found.id),
        workflows: [],
        markedBy: by.userId,
        markedAt: new Date(),
      },
      stillEditableSql(env, found.id, by)
    ).onConflictDoNothing(),
    outboxedIfChanged(
      db,
      changeEntry(by, "app.blueprint.marked", found.id, {
        version: row.version,
        blueprint: id,
      })
    ),
  ]);
  const stored = await marked();
  // Unmarked since the batch above, or never marked: archived, or their
  // role taken away, since it was read.
  if (!stored) {
    await editableApp(env, await actingNow(env, by), found.id);
    throw appErrors.create("app.conflict");
  }
  return toBlueprint(appData(stored));
};

/**
 * Stops offering a blueprint; unmarking one that isn't there changes
 * nothing. Apps already created from it stay as they are. A built-in has
 * no App to be a builder of: only the release changes it.
 */
export const unmarkBlueprint = async (
  env: Env,
  by: Identity,
  id: unknown
): Promise<void> => {
  const parsed = blueprintIdSchema.safeParse(id);
  const row = parsed.success ? await blueprintRow(env, parsed.data) : undefined;
  if (!row) {
    return;
  }
  if (row.appId === null) {
    throw roleErrors.create("role.forbidden");
  }
  const found = await editableApp(env, by, row.appId);
  const db = drizzle(env.DB);
  const [unmarked] = await auditedBatch(env, db, [
    db
      .delete(blueprints)
      .where(
        and(
          appKind,
          eq(blueprints.id, row.id),
          stillEditableSql(env, found.id, by)
        )
      )
      .returning({ id: blueprints.id }),
    outboxedIfChanged(
      db,
      changeEntry(by, "app.blueprint.unmarked", found.id, {
        version: row.version,
        blueprint: row.id,
      })
    ),
  ]);
  if (unmarked.length === 0) {
    // Archived, or their role taken away, since it was read.
    await editableApp(env, await actingNow(env, by), found.id);
  }
};

/**
 * The code of `blueprint`, read for a create: refused as gone when a
 * removal (`removeBuiltinBlueprint`) deleted its row and its trees since
 * the row was read, rather than failing on the missing tree.
 */
const readBlueprintCode = async (
  env: Env,
  blueprint: Row,
  appId: AppId | null
): Promise<Map<string, string>> => {
  const id = blueprintIdSchema.parse(blueprint.id);
  try {
    return await blueprintFiles(env, { id, appId, tree: blueprint.tree });
  } catch (error) {
    if (!(await blueprintRow(env, id))) {
      throw appErrors.create("app.blueprint_not_found");
    }
    throw error;
  }
};

/**
 * Creates an App of `by`'s own from the blueprint `from`: its code as the
 * App's first version, and requests for what it
 * declares. All of it lands in one batch, or none of it (the files,
 * stored first, are only named once it lands), and only while the
 * blueprint is still there, `by` still builds and, for a marked one,
 * still has a role in its App.
 *
 * `by` passes that App's check once, before anything is read, what it
 * read included (`appFor`). The batch's guard repeats the role, not what
 * it read, which SQL can't express; nor does it need to: the copy holds
 * only code (above) and requests that wait for an
 * admin, declared as the version was marked, so an App that reads more
 * after the check adds nothing to the copy.
 */
export const createFromBlueprint = async (
  env: Env,
  by: Acting & Identity,
  from: unknown,
  input: unknown,
  /** Admits the write, called right before it is committed: throws to refuse it. */
  admit?: () => Promise<void>,
  /** Its ID, where one was kept for it before (chat/binding.ts `parts`). */
  id: string = crypto.randomUUID()
): Promise<CreatedFromBlueprint> => {
  requireBuilder(by);
  const parsed = blueprintIdSchema.safeParse(from);
  const blueprint = parsed.success
    ? await blueprintRow(env, parsed.data)
    : undefined;
  if (!blueprint) {
    throw appErrors.create("app.blueprint_not_found");
  }
  const source =
    blueprint.appId === null
      ? undefined
      : await appFor(env, by, blueprint.appId, "user");
  const { name, description } = appErrors.parse(
    "app.invalid",
    fromBlueprintSchema,
    input
  );
  const { definition } = await readStored({ definition: blueprint.definition });
  const files = await readBlueprintCode(env, blueprint, source?.id ?? null);
  // Its code as its definition generates it, as every version's is: what
  // the blueprint holds already (its version's, or a built-in's, which
  // its build checks).
  withGeneratedCode(files, definition);
  const app = appIdSchema.parse(id);
  // Its requests checked before anything is stored: one the blueprint may
  // no longer declare refuses the copy with nothing left behind in R2.
  const requests = declaredRequests(
    by,
    app,
    blueprint.permissions,
    blueprint.id
  );
  refuseAppWorkflows(files.keys());
  // What the blueprint ships, as the release stored it: refused whole if
  // any of it isn't, with nothing made.
  const shipped = blueprintWorkflowSchema.array().parse(blueprint.workflows);
  if (shipped.length > 0) {
    // Admitted before anything is made for the copy, as again below.
    await admit?.();
  }
  const workflows = await createShippedWorkflows(
    env,
    by,
    blueprint.id,
    shipped
  );
  // The copy's first version binds each workflow it got that its code
  // declares, as a version binds one (`bindings.workflows.<alias>.workflow`):
  // what its activation binds, and keeps bound (workflow-bindings.ts).
  const declared = definition.bindings.workflows ?? {};
  const got = workflows.filter(({ alias }) => Object.hasOwn(declared, alias));
  const bound: AppDefinition =
    got.length === 0
      ? definition
      : {
          ...definition,
          bindings: {
            ...definition.bindings,
            workflows: Object.fromEntries(
              Object.entries(declared).map(([alias, held]) => {
                const copy = got.find((workflow) => workflow.alias === alias);
                return [
                  alias,
                  copy === undefined
                    ? held
                    : { ...held, workflow: copy.workflowId },
                ];
              })
            ),
          },
        };
  let tree: Awaited<ReturnType<typeof storedVersion>>;
  try {
    tree = await storedVersion(env, app, files, bound);
    await storeTree(env, app, tree);
  } catch (error) {
    await discardShipped(env, by, workflows);
    throw error;
  }
  const starts = workflowStartRequests(by, app, workflows, blueprint.id);

  const createdAt = new Date();
  const appRow: typeof apps.$inferSelect = {
    id: app,
    name,
    description,
    ownerId: by.userId,
    responsibleId: null,
    audienceType: null,
    audienceId: null,
    process: null,
    blueprint: blueprint.id,
    // Not live, as any new App, until its builders publish it.
    currentVersion: null,
    archivedAt: null,
    archivedBy: null,
    createdAt,
    link: null,
    removedAt: null,
    removedBy: null,
    draftGeneration: 0,
    draftFromRevision: null,
    draftMadeLiveBy: null,
    draftErasedAt: null,
    draftEraseTriedAt: null,
    guestSharedAt: null,
  };
  const versionRow: AppVersionRow = {
    appId: app,
    version: 1,
    parent: null,
    tree: tree.tree,
    definition: tree.definition.text,
    definitionHash: tree.definition.hash,
    files: files.size,
    authorId: by.userId,
    createdAt,
    pages: hasPages(files),
    label: null,
    publishedManifestHash: null,
    picture: null,
  };
  const db = drizzle(env.DB);
  // The App, only while the blueprint is still there, `by` still builds
  // and, for a marked one, still has a role in its App (`stillOpenTo`),
  // selected from its row: unmarked, demoted or unshared since they were
  // read above, nothing is inserted, the version's row can't name an App
  // that isn't there, and the whole batch is refused.
  // The insert names its columns, and drizzle refuses fields that aren't
  // the table's, by name and in order.
  const appFromBlueprint = db
    .select({
      id: sql<string>`${appRow.id}`.as("id"),
      name: sql<string>`${appRow.name}`.as("name"),
      description: sql<string>`${appRow.description}`.as("description"),
      ownerId: sql<string>`${appRow.ownerId}`.as("owner_id"),
      responsibleId: sql<string | null>`NULL`.as("responsible_id"),
      audienceType: sql<"person" | "team" | null>`NULL`.as("audience_type"),
      audienceId: sql<string | null>`NULL`.as("audience_id"),
      process: sql<string | null>`NULL`.as("process"),
      blueprint: sql<string | null>`${appRow.blueprint}`.as("blueprint"),
      currentVersion: sql<number | null>`${appRow.currentVersion}`.as(
        "current_version"
      ),
      archivedAt: sql<Date | null>`NULL`.as("archived_at"),
      archivedBy: sql<null>`NULL`.as("archived_by"),
      createdAt: sql<Date>`${appRow.createdAt.getTime()}`.as("created_at"),
      link: sql<string | null>`NULL`.as("link"),
      removedAt: sql<Date | null>`NULL`.as("removed_at"),
      removedBy: sql<string | null>`NULL`.as("removed_by"),
      draftGeneration: sql<number>`0`.as("draft_generation"),
      draftFromRevision: sql<number | null>`NULL`.as("draft_from_revision"),
      draftMadeLiveBy: sql<null>`NULL`.as("draft_made_live_by"),
      draftErasedAt: sql<null>`NULL`.as("draft_erased_at"),
      draftEraseTriedAt: sql<null>`NULL`.as("draft_erase_tried_at"),
      guestSharedAt: sql<null>`NULL`.as("guest_shared_at"),
    })
    .from(blueprints)
    .where(
      and(
        appKind,
        eq(blueprints.id, blueprint.id),
        activeMember(env, by.userId, ["builder", "admin"]),
        source ? stillOpenTo(env, by, source.id) : undefined
      )
    );
  const statements = [
    db.insert(apps).select(appFromBlueprint),
    outboxed(
      db,
      changeEntry(by, "app.created", app, {
        blueprint: blueprint.id,
        fromApp: blueprint.appId,
        fromVersion: blueprint.version,
        fromTree: blueprint.tree,
      })
    ),
    db.insert(appVersions).values(versionRow),
    outboxed(
      db,
      changeEntry(by, "app.committed", app, {
        version: 1,
        parent: null,
        tree: tree.tree,
        definition: tree.definition.hash,
        files: files.size,
      })
    ),
    // One statement each: D1 binds at most 100 values to one.
    ...requests.rows.map((row) => db.insert(permissions).values(row)),
    ...requests.entries.map((entry) => outboxed(db, entry)),
    // Each workflow the copy got, bound under its alias, and the request
    // to start it, which waits for an admin.
    ...workflows.flatMap(({ alias, workflowId, version }) => {
      const binding = crypto.randomUUID();
      return [
        db.insert(appWorkflowBindings).values({
          id: binding,
          appId: app,
          alias,
          // Only while the workflow is live, as any binding: otherwise
          // NULL, which fails the batch.
          workflowResourceId: sql`(SELECT id FROM workflow_resources
            WHERE id = ${workflowId} AND deleted_at IS NULL)`,
          workflowResourceVersion: version,
          status: "active",
          boundBy: by.userId,
          boundAt: createdAt,
          removedBy: null,
          removedAt: null,
        }),
        outboxed(db, {
          actor: by.actor ?? actorOf(by),
          action: "workflow.app_binding.bound",
          target: { type: "app", id: app },
          detail: { binding, alias, workflowId, version },
        }),
      ];
    }),
    ...starts.rows.map((row) => db.insert(permissions).values(row)),
    ...starts.entries.map((entry) => outboxed(db, entry)),
  ] as const;
  try {
    // Admitted last, with nothing slow left before the write.
    await admit?.();
    await auditedBatch(env, db, statements);
  } catch (error) {
    await discardShipped(env, by, workflows);
    if (!(await blueprintRow(env, blueprintIdSchema.parse(blueprint.id)))) {
      throw appErrors.create("app.blueprint_not_found");
    }
    // Refused, as for any call, when they no longer build, or lost their
    // role in the App.
    const now = await actingNow(env, by);
    requireBuilder(now);
    if (source) {
      await appFor(env, now, source.id, "user");
    }
    throw error;
  }
  return {
    app: toApp({ ...appRow, liveLabel: null }),
    version: toVersion(versionRow),
    permissions: [...requests.rows, ...starts.rows].map(toPermission),
  };
};

/** An audit entry of the release's install: Grasp, with no person. */
const installEntry = (
  action: string,
  blueprint: string,
  detail: AuditEntry["detail"]
): AuditEntry => ({
  actor: { type: "system" },
  action,
  target: { type: "blueprint", id: blueprint },
  detail,
});

/**
 * Deletes the trees of the built-in `id`'s earlier releases, now that its
 * row names `kept`: best-effort, since nothing reads them. One that isn't
 * deleted is only logged, and deleted by the next install, which deletes
 * every tree but the one its row names. Installs run one at a time (the
 * `Builtins` singleton, builtins/builtins.ts), so none deletes a tree another
 * is about to name. A person creating an App from the built-in just as its
 * tree is replaced may see that create fail; trying again creates it from
 * the new one.
 */
const deleteReplacedTrees = async (
  env: Env,
  id: BlueprintId,
  kept: string
): Promise<void> => {
  try {
    await deleteOtherBlueprintTrees(env, id, kept);
  } catch (error) {
    log.warn("builtins.tree_delete_failed", {
      blueprint: id,
      ...errorFields(error),
    });
  }
};

/**
 * Installs the release's built-in blueprint as a blueprint like any
 * other, under its folder's name, which never changes: created if it
 * isn't there, or changed if its name, description, code or what it
 * declares each App created from it asks for differ from what's stored,
 * in one audited batch, so installing it again writes nothing. The
 * catalog contracts its workflows bind are published first, each only if
 * its key isn't taken yet, and audited only then. Apps created
 * from it earlier keep their code and their permissions. The trees of its
 * earlier releases are deleted once its row names the new one.
 *
 * Two installs at once write the same row: the second changes nothing,
 * and records nothing.
 */
export const installBuiltinBlueprint = async (
  env: Env,
  builtin: BuiltinBlueprint
): Promise<void> => {
  const id = blueprintIdSchema.parse(builtin.id);
  const { name, description } = appErrors.parse(
    "app.invalid",
    fromBlueprintSchema,
    { name: builtin.name, description: builtin.description }
  );
  const files = new Map(Object.entries(builtin.files));
  const tree = await versionTree(files);
  // Checked, and as a version stores it: its build checked it too.
  const definition = await readStored(builtin);
  const declared = [...builtin.permissions];
  const shipped = blueprintWorkflowSchema.array().parse(builtin.workflows);
  const stored = await blueprintRow(env, id);
  const differs =
    stored !== undefined &&
    (stored.name !== name ||
      stored.description !== description ||
      stored.tree !== tree.tree ||
      stored.definition !== definition.text ||
      JSON.stringify(stored.permissions) !== JSON.stringify(declared) ||
      JSON.stringify(stored.workflows) !== JSON.stringify(shipped));
  if (stored === undefined || stored.tree !== tree.tree) {
    await storeBlueprintTree(env, id, tree);
  }
  const now = new Date();
  const db = drizzle(env.DB);
  const created =
    stored === undefined
      ? [
          db
            .insert(blueprints)
            .values({
              id,
              name,
              description,
              tree: tree.tree,
              definition: definition.text,
              appId: null,
              version: null,
              permissions: declared,
              workflows: shipped,
              markedBy: null,
              markedAt: now,
            })
            .onConflictDoNothing(),
          outboxedIfChanged(
            db,
            installEntry("blueprint.installed", id, {
              tree: tree.tree,
              definition: definition.hash,
              release: compilerVersion,
            })
          ),
        ]
      : [];
  const changed = differs
    ? [
        db
          .update(blueprints)
          .set({
            name,
            description,
            tree: tree.tree,
            definition: definition.text,
            permissions: declared,
            workflows: shipped,
            markedAt: now,
          })
          .where(
            and(
              builtinKind,
              eq(blueprints.id, id),
              sql`(${blueprints.name} IS NOT ${name} OR ${blueprints.description} IS NOT ${description} OR ${blueprints.tree} IS NOT ${tree.tree} OR ${blueprints.definition} IS NOT ${definition.text} OR ${blueprints.permissions} IS NOT ${JSON.stringify(declared)} OR ${blueprints.workflows} IS NOT ${JSON.stringify(shipped)})`
            )
          ),
        outboxedIfChanged(
          db,
          installEntry("blueprint.changed", id, {
            name,
            // Content, not an identifier, so by its SHA-256, as the audit
            // log keeps identifier-sized values only.
            description: await sha256Hex(description),
            tree: tree.tree,
            definition: definition.hash,
            release: compilerVersion,
            // What copies ask for and get, by the SHA-256 of each as stored.
            permissions: await sha256Hex(JSON.stringify(declared)),
            workflows: await sha256Hex(JSON.stringify(shipped)),
          })
        ),
      ]
    : [];
  // The contracts its workflows bind, before any copy publishes one: each
  // published once, by the first install that ships it, and never changed.
  for (const contract of builtin.contracts) {
    // oxlint-disable-next-line no-await-in-loop -- a few, one at a time
    await ensureReleaseContract(env, contract, { builtin: builtin.id });
  }
  const [first, ...rest] = [...created, ...changed];
  if (first !== undefined) {
    await auditedBatch(env, db, [first, ...rest]);
  }
  await deleteReplacedTrees(env, id, tree.tree);
};

/**
 * The built-ins an earlier release installed that `shipped` (the ids of
 * the release's own) doesn't hold: those the release no longer ships.
 */
export const unshippedBuiltins = async (
  env: Env,
  shipped: readonly string[]
): Promise<BlueprintId[]> => {
  const rows = await drizzle(env.DB)
    .select({ id: blueprints.id })
    .from(blueprints)
    .where(builtinKind)
    .orderBy(asc(blueprints.id));
  return rows
    .filter(({ id }) => !shipped.includes(id))
    .map(({ id }) => blueprintIdSchema.parse(id));
};

/**
 * Removes the built-in `id`, which the release no longer ships: its row,
 * in one audited batch. Apps created from it keep their code, their
 * versions and their label (`apps.blueprint`). No later release ships
 * another built-in under its id (`ids.json`, build-blueprints.ts). Then
 * its trees. A row never names a tree that is gone, so a release that
 * ships it again (a rollback) finds it whole; a failed batch leaves all
 * of it for the next install to remove. A tree whose delete fails is only
 * logged and stays in R2, holding the built-in's code as the release
 * shipped it and no client data: nothing reads it once the row is gone.
 * It goes only if a rollback installs the built-in again, whose install
 * deletes every tree of the id but its own (`deleteReplacedTrees`);
 * otherwise it stays, a few KB per failed delete. A create that races
 * the removal is refused as for any blueprint that is gone
 * (`createFromBlueprint`). Removing one that is gone already writes
 * nothing, and records nothing.
 */
export const removeBuiltinBlueprint = async (
  env: Env,
  id: BlueprintId
): Promise<void> => {
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db.delete(blueprints).where(and(builtinKind, eq(blueprints.id, id))),
    outboxedIfChanged(
      db,
      installEntry("blueprint.removed", id, { release: compilerVersion })
    ),
  ]);
  try {
    await deleteOtherBlueprintTrees(env, id);
  } catch (error) {
    log.warn("builtins.tree_delete_failed", {
      blueprint: id,
      ...errorFields(error),
    });
  }
};

/** A signed-in person's `apps.blueprints`. */
export class AppBlueprintsRpc
  extends CoreRpcTarget
  implements AppBlueprintsApi
{
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(): Promise<Blueprint[]> {
    return await withPerson(
      this.#check,
      async (by) => await listBlueprints(this.#env, by)
    );
  }

  async mark(app: string, version: number): Promise<Blueprint> {
    return await withPerson(
      this.#check,
      async (by) => await markBlueprint(this.#env, by, app, version)
    );
  }

  async unmark(blueprint: string): Promise<void> {
    await withPerson(this.#check, async (by) => {
      await unmarkBlueprint(this.#env, by, blueprint);
    });
  }

  async create(
    blueprint: string,
    input: FromBlueprint
  ): Promise<CreatedFromBlueprint> {
    return await withPerson(
      this.#check,
      async (by) => await createFromBlueprint(this.#env, by, blueprint, input)
    );
  }
}
