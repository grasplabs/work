import type { AnyBinding } from "@grasp-os/runtime/app";
import { actionBinding, actionBindings } from "@grasp-os/runtime/host";
import type {
  AppBindingApproval,
  AppBindingsReview,
  BindingApproval,
  BindingLabel,
  BindingState,
  DeclaredResource,
} from "@grasp-os/shared/binding-approvals";
import type { HeldBinding } from "@grasp-os/shared/capability";
import { functionErrors } from "@grasp-os/shared/functions";
import type { AppId } from "@grasp-os/shared/ids";
import { log } from "@grasp-os/shared/log";
import { bindingSpendListed } from "@grasp-os/shared/models";
import type { ModelSettings } from "@grasp-os/shared/models";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { appFor, findApp } from "./apps/apps.ts";
import type { BoundResource, ResourceBindings } from "./apps/functions/host.ts";
import { loadRelease } from "./apps/versions/releases.ts";
import {
  approvalOf,
  declarationOfApp,
  ofSubject,
  servesVersion,
  approvalServing,
} from "./binding-approvals.ts";
import type { Declaration } from "./binding-approvals.ts";
import { bindWith } from "./binding-targets.ts";
import { shownTeamsOf } from "./brain/grant-teams.ts";
import { personOf } from "./connections.ts";
import {
  apps,
  bindingApprovals,
  permissions,
  sdkResourceBindings,
} from "./db/core/schema.ts";
// Each list bound as one parameter: a review may name more permissions
// than D1's 100 bound parameters.
import { inList } from "./db/d1.ts";
import { bindingKey, bindingSpendOf } from "./model-spend.ts";
import { targetKindOf, unchecked } from "./resource-adapter.ts";
import type {
  BindingCaller,
  ContractAsks,
  ServedBinding,
} from "./resource-adapter.ts";
import { brainByDefault } from "./resource-brain.ts";
import { contractReader } from "./resource-connector.ts";

// Approved resource bindings (spec 12, 16.1, 32.3): what lets an action of
// an App of spec 8's layout reach what its bindings declare: a model
// (`ctx.ai`), a connection (`ctx.connections.<alias>`) and the Brain
// (`ctx.brain`). Threat
// model, and how each is closed:
//
// - A declaration self-grants: a declaration is App code's requirement and
//   nothing more. An alias resolves only through an active approval
//   (binding-approvals.ts), which only an admin of the organization writes
//   (never a builder), re-checked in the writing statement, and audited.
//   No request, manifest or App code names a provider.
// - A binding serves more than was reviewed: an approval is of the exact
//   declaration the admin approved, by its SHA-256 as the reviewed version
//   sealed it (`declarationHash`), and resolves only for a release that
//   declares it so (`servesBinding`). A connector also requires identical
//   executable content. A later version that widens the declaration
//   (another contract, more actions or operations, another output) gets
//   `permission.unavailable` until an admin approves its declaration.
// - A provider's contract drifts: a row pins the contract its target served
//   at approval (`contractId`, `fingerprint`), and each request asks the
//   adapter what the target serves now; any difference, or a target the
//   App may no longer bind (a permission revoked, a model the deployment
//   no longer allows), refuses the request (`permission.unavailable`).
// - Revocation between calls: nothing is resolved once per invocation.
//   Each resource request reads the row and asks its adapter again, and
//   each adapter goes through the live grant (the permission check, the
//   gateway's rules) on every call. So revoking the
//   binding or what it names stops the next request, even within one
//   action.
// - A binding of one App serves another: approvals are found by the
//   release's own App, never by anything the caller sends; the adapter
//   acts for the invocation's authority, the App and the person core
//   resolved.
// - A binding the review misses: a request resolves only an alias the
//   release's manifest declares as a permission an action reaches, which
//   the function host checks first (apps/functions/host.ts). The review lists
//   exactly the manifest's declarations, and every active approval of a
//   declaration it doesn't make as `undeclared`, which serves nothing: no
//   approval reaches a version without being listed with it.
// - A damaged approval: a target that no longer parses fails the review
//   and the request that reads it, loudly, rather than being left out.
//
// A binding is the host's record, never part of a sealed manifest: it is
// approved after the release is sealed and can be revoked at any time, so
// `manifest.bindings` stays empty and the pins above do its work.

/** Why an approval doesn't serve its declaration now. */
type NotServed =
  /** The target can't be bound any more. */
  | "unbindable"
  /** The target serves another contract, or a changed one. */
  | "drift"
  /** A review's limit on asking connect left it unchecked. */
  | "unchecked";

/** How an approval resolves for its declaration now. */
type Resolution =
  | { readonly state: "served"; readonly served: ServedBinding }
  | {
      readonly state: Exclude<BindingState, "served" | "unbound">;
      readonly why: NotServed;
    };

/**
 * Whether `approval`, the active approval of `declaration` of `app`,
 * serves it now: its target still serving exactly the contract it served
 * then. Both a request's resolution and an admin's review read it here,
 * so the review says exactly what the next request will find. It logs
 * nothing: a request does, a review doesn't.
 */
const resolved = async (
  env: Env,
  app: AppId,
  declaration: AnyBinding,
  approval: BindingApproval,
  asks?: ContractAsks
): Promise<Resolution> => {
  const served = await bindWith(env, app, declaration, approval.target, asks);
  // Never served unless checked: a review that ran out of asks says so.
  if (served === unchecked) {
    return { state: "unchecked", why: "unchecked" };
  }
  if (served === undefined) {
    return { state: "grant_lost", why: "unbindable" };
  }
  return served.contractId === approval.contractId &&
    served.fingerprint === approval.fingerprint
    ? { state: "served", served }
    : { state: "contract_changed", why: "drift" };
};

/**
 * The most times one review asks connect what a connection serves, across
 * all its connector bindings: each (connection, contract) is asked once,
 * and what is left past this is left `unchecked`.
 */
const reviewContractAsksMax = 50;

/**
 * How a review names each of `approvals`' own target, for anyone who may
 * read the review, builders included: a connector's connection, as `by`
 * can see it in their own connections (connect lists them a person's
 * personal ones and the shared ones), and a Brain permission's teams,
 * which decide who may use the App. Only the targets approved, never
 * what else the App holds.
 */
const targetLabels = async (
  env: Env,
  by: Identity,
  approvals: readonly BindingApproval[]
): Promise<(approval: BindingApproval) => BindingLabel> => {
  const permissionIds = [
    ...new Set(
      approvals.flatMap(({ target }) =>
        target.kind === "connector" || target.kind === "brain"
          ? [target.permissionId]
          : []
      )
    ),
  ];
  const bound =
    permissionIds.length === 0
      ? []
      : await drizzle(env.DB)
          .select({
            id: permissions.id,
            objectId: permissions.objectId,
            teams: permissions.teams,
          })
          .from(permissions)
          .where(inList(permissions.id, permissionIds));
  const boundOf = new Map(bound.map((row) => [row.id, row]));
  const visible = approvals.some(({ target }) => target.kind === "connector")
    ? await env.CONNECT.listConnections(await personOf(env, by))
    : [];
  return ({ target }) => {
    if (target.kind === "connector") {
      const connectionId = boundOf.get(target.permissionId)?.objectId;
      const connection = visible.find(({ id }) => id === connectionId);
      return {
        connection:
          connection === undefined
            ? null
            : {
                account: connection.accountName,
                name: connection.name,
              },
        teams: null,
      };
    }
    if (target.kind === "brain") {
      const permission = boundOf.get(target.permissionId);
      return {
        connection: null,
        teams: permission === undefined ? null : shownTeamsOf(permission.teams),
      };
    }
    return { connection: null, teams: null };
  };
};

/** What a review says of `declaration`, apart from how it is served. */
const declaredOf = (declaration: AnyBinding) => ({
  alias: declaration.alias,
  kind: targetKindOf(declaration),
  contract:
    declaration["~binding"] === "connectors" ? declaration.contract : null,
  actions:
    declaration["~binding"] === "connectors" ? [...declaration.actions] : [],
  operations:
    declaration["~binding"] === "brain" ? [...declaration.operations] : [],
  maxOutputTokens:
    declaration["~binding"] === "model" ? declaration.maxOutputTokens : null,
});

/** Whether `approval` is of `declared`, as `servesBinding` has it. */
const isOf = (approval: BindingApproval, declared: Declaration): boolean =>
  approval.alias === declared.alias &&
  approval.kind === declared.kind &&
  approval.contractId === declared.contractId &&
  approval.declarationHash === declared.declarationHash;

/**
 * That `approval` is of a kind an App declares, as every App's is
 * (`declarationOfApp`), its target of the same kind (`approveBinding`).
 */
const ofAppKind = (approval: BindingApproval): approval is AppBindingApproval =>
  approval.kind === approval.target.kind &&
  (approval.kind === "model" ||
    approval.kind === "connector" ||
    approval.kind === "brain");

/** Asserts `approval` is of an App kind; a mismatched row fails loudly. */
const requireAppKind = (approval: BindingApproval): AppBindingApproval => {
  if (!ofAppKind(approval)) {
    throw new Error(
      `Binding approval ${approval.id} has unexpected App kind ${approval.kind} for target ${approval.target.kind}`
    );
  }
  return approval;
};

/**
 * What the App's current version declares for its actions, each with the
 * approval of its declaration and whether that serves it now (as the next
 * request would find it): for the organization's admins and the App's
 * builders. What may approve each is the pending list's
 * (binding-requests.ts). Reads only.
 */
export const reviewAppBindings = async (
  env: Env,
  by: Identity,
  app: unknown,
  /** How many times it may ask connect; only a test sets it lower. */
  contractAsksMax = reviewContractAsksMax
): Promise<AppBindingsReview> => {
  const found = isAdmin(by.role)
    ? await findApp(env, app)
    : await appFor(env, by, app, "builder");
  const version = found.currentVersion;
  const rows = await drizzle(env.DB)
    .select({
      approval: bindingApprovals,
      eligible: servesVersion("app", version ?? 0).mapWith(Boolean),
    })
    .from(bindingApprovals)
    .where(
      and(
        ofSubject({ type: "app", id: found.id }),
        eq(bindingApprovals.status, "active")
      )
    )
    .orderBy(asc(bindingApprovals.alias), asc(bindingApprovals.approvedAt));
  const approvals = rows.map(({ approval }) =>
    requireAppKind(approvalOf(approval))
  );
  const release =
    version === null ? undefined : await loadRelease(env, found.id, version);
  const declared = await Promise.all(
    (release === undefined ? [] : actionBindings(release.app)).map(
      async (declaration) => ({
        declaration,
        key: await declarationOfApp(declaration),
      })
    )
  );
  const serving = declared.map(({ key }) =>
    approvals.find(
      (approval, index) => rows[index]?.eligible === true && isOf(approval, key)
    )
  );
  // One reader for the whole review: the approvals it checks ask connect
  // each (connection, contract) once, and no more than the limit in all.
  const contracts = contractReader(env, contractAsksMax);
  const labelOf = await targetLabels(
    env,
    by,
    serving.filter((approval) => approval !== undefined)
  );
  const resources = await Promise.all(
    declared.map(async ({ declaration }, at): Promise<DeclaredResource> => {
      const approval = serving[at];
      const resolution =
        approval === undefined
          ? undefined
          : await resolved(env, found.id, declaration, approval, contracts);
      return {
        ...declaredOf(declaration),
        state: resolution?.state ?? "unbound",
        approval:
          approval === undefined
            ? null
            : { ...approval, label: labelOf(approval) },
      };
    })
  );
  return {
    app: found.id,
    version,
    resources,
    undeclared: approvals.filter((approval) => !serving.includes(approval)),
  };
};

/**
 * How core binds `app`'s declared resources for one invocation, for
 * `caller` (see the header): on every request, the active approval of
 * exactly this declaration, if its target still serves exactly the
 * contract it served then; undefined otherwise, which the function host
 * answers as `permission.unavailable`.
 */
export const resourceBindingsFor =
  (env: Env, caller: BindingCaller): ResourceBindings =>
  async (
    declaration: AnyBinding,
    byDefault: boolean
  ): Promise<BoundResource | undefined> => {
    // The Brain's reads of an App that declares none: no binding to find.
    if (byDefault) {
      return brainByDefault(env, caller);
    }
    const version = caller.authority.appVersion;
    if (version === undefined) {
      return undefined;
    }
    const approval = await approvalServing(
      env,
      { type: "app", id: caller.app },
      await declarationOfApp(declaration),
      version
    );
    if (approval === undefined) {
      return undefined;
    }
    const resolution = await resolved(env, caller.app, declaration, approval);
    if (resolution.state !== "served") {
      log.warn("resource_binding.not_served", {
        binding: approval.id,
        contractId: approval.contractId,
        state: resolution.state,
      });
      return undefined;
    }
    const { served } = resolution;
    return {
      kind: declaration["~binding"],
      contract:
        declaration["~binding"] === "connectors" ? declaration.contract : null,
      call: async (method, args, context) =>
        await served.call(
          caller,
          { method, args },
          context,
          {
            id: approval.id,
            declarationHash: approval.declarationHash,
            fingerprint: served.fingerprint,
          },
          { alias: approval.alias }
        ),
    };
  };

/** A held call its binding no longer serves. */
const notServed = () => functionErrors.create("permission.unavailable");

/**
 * Refuses a held call of App `app` through approval `pin` unless it would
 * still serve it now, exactly as a live request of the App's current
 * version would resolve it (`resourceBindingsFor`): the approval is the
 * same one and still active, of exactly what the current release
 * declares, its target serving exactly the contract pinned, and that
 * contract still names the call's tool. An approval revoked or replaced
 * since, a version that widened the declaration, a drifted contract or a
 * lost grant: `permission.unavailable`, and nothing runs.
 */
export const requireHeldBinding = async (
  env: Env,
  app: AppId,
  version: number,
  pin: HeldBinding,
  tool: string
): Promise<void> => {
  const row = await drizzle(env.DB)
    .select({ alias: bindingApprovals.alias })
    .from(bindingApprovals)
    .where(
      and(
        eq(bindingApprovals.id, pin.id),
        servesVersion("app", version),
        ofSubject({ type: "app", id: app }),
        eq(bindingApprovals.status, "active")
      )
    )
    .get();
  const found = row === undefined ? undefined : await findApp(env, app);
  if (
    row === undefined ||
    found === undefined ||
    found.currentVersion === null
  ) {
    throw notServed();
  }
  const release = await loadRelease(env, found.id, found.currentVersion);
  // As a live request needs: the current release declares it, and this
  // very approval serves its declaration.
  const declaration = actionBinding(release.app, row.alias);
  const approval =
    declaration === undefined
      ? undefined
      : await approvalServing(
          env,
          { type: "app", id: found.id },
          await declarationOfApp(declaration),
          found.currentVersion
        );
  if (
    declaration === undefined ||
    approval?.id !== pin.id ||
    approval.declarationHash !== pin.declarationHash ||
    approval.fingerprint !== pin.fingerprint
  ) {
    throw notServed();
  }
  // Resolved as a live request resolves it (`resolved`): its target and
  // contract, as now. Then what only a held call needs: its contract
  // still names the call's tool.
  const resolution = await resolved(env, found.id, declaration, approval);
  if (
    resolution.state !== "served" ||
    resolution.served.tools?.includes(tool) !== true
  ) {
    throw notServed();
  }
};

/**
 * The model approvals that serve the Apps' current versions, by App name
 * and alias (at most `bindingSpendListed`, and whether more are), each
 * with what its requests spent in `month`: for admins to read
 * (models-rpc.ts), who core checks. Spend is read by App and alias
 * (`bindingKey`), never the approval's row, so approving the alias again
 * keeps it.
 */
export const modelBindingSpend = async (
  env: Pick<Env, "DB">,
  month: string
): Promise<ModelSettings["bindings"]> => {
  const declared = sdkResourceBindings;
  // One more than are listed, to tell whether any are left out.
  const rows = await drizzle(env.DB)
    .select({ row: bindingApprovals, appName: apps.name })
    .from(bindingApprovals)
    .innerJoin(apps, eq(apps.id, bindingApprovals.subjectId))
    .where(
      and(
        eq(bindingApprovals.subjectType, "app"),
        eq(bindingApprovals.status, "active"),
        eq(bindingApprovals.kind, "model"),
        // Of the declaration the App's current version makes.
        sql`EXISTS (SELECT 1 FROM ${declared}
          WHERE ${declared.resourceId} = ${bindingApprovals.subjectId}
            AND ${declared.resourceVersion} = ${apps.currentVersion}
            AND ${declared.alias} = ${bindingApprovals.alias}
            AND ${declared.contractId} = ${bindingApprovals.contractId}
            AND ${declared.schemaHash} = ${bindingApprovals.declarationHash})`
      )
    )
    .orderBy(
      asc(apps.name),
      asc(bindingApprovals.alias),
      asc(bindingApprovals.subjectId)
    )
    .limit(bindingSpendListed + 1);
  const listed = rows.slice(0, bindingSpendListed).map(({ row, appName }) => ({
    approval: approvalOf(row),
    appName,
    key: bindingKey({ app: row.subjectId, alias: row.alias }),
  }));
  const spentByKey = await bindingSpendOf(
    env,
    month,
    listed.map(({ approval }) => ({
      app: approval.subject.id,
      alias: approval.alias,
    }))
  );
  return {
    listed: listed.map(
      ({ approval: { subject, alias, target }, appName, key }) => ({
        appId: subject.id,
        appName,
        alias,
        model: target.kind === "model" ? target.model : null,
        thisMonth: spentByKey.get(key) ?? 0,
      })
    ),
    more: rows.length > bindingSpendListed,
  };
};
