import type { AnyBinding } from "@grasp-os/runtime/app";
import { actionBinding } from "@grasp-os/runtime/host";
import {
  bindingErrors,
  bindingSubjectSchema,
  bindingTargetSchema,
} from "@grasp-os/shared/binding-approvals";
import type {
  BindingOffer,
  BindingSubject,
  DecisionAsks,
  PendingBindings,
} from "@grasp-os/shared/binding-approvals";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { CodedError } from "@grasp-os/shared/errors";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { outOfForce } from "@grasp-os/shared/in-force";
import { errorFields, log } from "@grasp-os/shared/log";
import { requireAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { catalogBindingKinds } from "@grasp-os/shared/workflow-resources";
import type { EventIngressKind } from "@grasp-os/shared/workflow-resources";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { loadRelease } from "./app-releases.ts";
import type { Release } from "./app-releases.ts";
import { findApp } from "./apps.ts";
import type { Acting } from "./auth/identity.ts";
import { labelOf, servesRecordedBinding } from "./binding-approvals.ts";
import type { Declaration } from "./binding-approvals.ts";
import {
  actionsOf,
  appTargetServes,
  longestAsk,
  orgReads,
  requireTargetServes,
} from "./binding-targets.ts";
import type { OrgReads } from "./binding-targets.ts";
import { shownTeamsOf, unreadableTeam } from "./brain/grant-teams.ts";
import { personOf } from "./connection-person.ts";
import {
  bindingApprovals,
  permissions,
  sdkResourceBindings,
  teams,
} from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { asksOf } from "./decisions/asks.ts";
import { unchecked } from "./resource-adapter.ts";
import { contractReader } from "./resource-connector.ts";
import { modelAnswers } from "./resource-model.ts";
import type { PinnedBinding } from "./workflow-definition-checks.ts";
import { requireWorkflowRole } from "./workflow-resources.ts";
import { outsideTypesOf } from "./workflows/event-waits.ts";
import { ingressOf } from "./workflows/run-inboxes.ts";

// The bindings that wait on an admin (`bindingApprovals.pending`, the
// waiting feed's `bindings`): every binding the live version of an App or
// a workflow declares (`sdk_resource_bindings`) that no approval serves,
// so an App's requests through it and a workflow's starts are refused.
// What could go wrong, and what stops it:
//
// - Someone else learning which subjects reach what: the organization's
//   admins only, as for approving one (binding-approvals.ts).
// - Offering a target that wouldn't serve: each offered target is checked
//   as an approval of it is (binding-targets.ts), so approving one the
//   admin was offered passes that same check, read again as it lands.
// - Offering a choice core can't make: a decision's deciders are the
//   admin's to name, so none is offered; the binding is listed without
//   one, and the admin names them as they approve it (checked as any
//   approval is).
//   Whom the workflow's live version asks is told beside it
//   (decisions/asks.ts), never chosen for them.
// - A long or slow read: a connector's candidates are the contracts
//   connect lists for each of the subject's own connection grants (a
//   connector's read from its server), each checked before it is
//   offered. So they are offered on one subject's own read alone, never
//   across subjects, where connectors list without offers. What the
//   organization allows (its models, its event sources) is read once per
//   list, however many bindings wait (`OrgReads`).
// - A waiting binding left out: each kind's live subjects are read a page
//   at a time (`pendingPageSize`, by the kind's own index of live
//   subjects), each page after the last subject the one before read,
//   until one finds no subject past its own; offers are worked out only
//   for the bindings that wait. The Inbox's read so grows by one bounded
//   statement per page of live subjects, the price of listing every
//   waiting binding without a second copy of what the approvals say.

/**
 * The most live subjects of one kind one statement reads: a page, in the
 * order of the kind's index of live subjects, newest first.
 */
const pendingPageSize = 50;

/** Each kind's live subjects: those whose bindings may wait. */
const liveSubjects: Readonly<
  Record<BindingSubject["type"], { table: SQL; live: SQL }>
> = {
  // `workflow_resources_live_idx` holds exactly this condition and the
  // order below: keep both as they are, or the Inbox reads every workflow
  // ever made.
  workflow: {
    table: sql`workflow_resources`,
    live: sql`deleted_at IS NULL AND current_version IS NOT NULL`,
  },
  // `apps_live_idx`, likewise.
  app: {
    table: sql`apps`,
    live: sql`removed_at IS NULL AND current_version IS NOT NULL`,
  },
};

/** Where a page starts: after the last live subject the one before read. */
interface Cursor {
  readonly createdAt: number;
  readonly id: string;
}

/** One row of a page: a binding that waits, or the page's last subject. */
const pageRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  version: z.number(),
  createdAt: z.number(),
  alias: z.string().nullable(),
  kind: z.enum(catalogBindingKinds).nullable(),
  contractId: z.string().nullable(),
  declarationHash: z.string().nullable(),
  /**
   * On the page's last subject's row alone: how many subjects the page
   * found, one past its own if there is one.
   */
  found: z.number().nullable(),
});

/** A binding of a live version that no approval serves. */
interface Waiting extends Declaration {
  readonly subject: BindingSubject & { name: string };
  readonly version: number;
  readonly createdAt: number;
}

/**
 * One page of `type`'s live subjects (of subject `only`, if given), after
 * `after`, newest first: the bindings of their live versions no approval
 * serves (`servesBinding`), the page's last subject, and whether another
 * live subject is past it. One statement: the last subject comes as one
 * more row, so a page where nothing waits still says where the next one
 * starts, and with it how many subjects it found, the page's and one more
 * past them if there is one.
 */
const pageOf = async (
  env: Env,
  type: BindingSubject["type"],
  after: Cursor | undefined,
  only: string | undefined
): Promise<{ waiting: Waiting[]; more: boolean; last: Cursor | undefined }> => {
  const { table, live } = liveSubjects[type];
  const declared = sdkResourceBindings;
  // The contract key the version declared, which `target_id` names too
  // (workflow-versions.ts, `versionBindingsOf`).
  const contractOf = sql`coalesce(${declared.contractId}, ${declared.targetId})`;
  // Joined in this order (`CROSS JOIN`) whatever SQLite knows of the
  // tables: a database never analysed would otherwise start from every
  // binding.
  const rows = await drizzle(env.DB).all(
    sql`WITH found AS (SELECT id, name, current_version AS version, created_at FROM ${table}
        WHERE ${live}
          ${only === undefined ? sql`` : sql`AND id = ${only}`}
          ${after === undefined ? sql`` : sql`AND (created_at, id) < (${after.createdAt}, ${after.id})`}
        ORDER BY created_at DESC, id DESC LIMIT ${pendingPageSize + 1}),
      live AS (SELECT * FROM found ORDER BY created_at DESC, id DESC LIMIT ${pendingPageSize})
      SELECT live.id, live.name, live.version, live.created_at AS createdAt,
        ${declared.alias} AS alias, ${declared.kind} AS kind,
        ${contractOf} AS contractId, ${declared.schemaHash} AS declarationHash,
        NULL AS found
      FROM live CROSS JOIN ${declared}
      WHERE ${declared.resourceId} = live.id AND ${declared.resourceVersion} = live.version
        AND NOT EXISTS (SELECT 1 FROM ${bindingApprovals} WHERE ${servesRecordedBinding(type)})
      UNION ALL
      SELECT * FROM (SELECT id, name, version, created_at, NULL, NULL, NULL, NULL,
          (SELECT COUNT(*) FROM found)
        FROM live ORDER BY created_at, id LIMIT 1)`
  );
  const parsed = z.array(pageRowSchema).parse(rows);
  const waiting: Waiting[] = [];
  let more = false;
  let last: Cursor | undefined;
  for (const row of parsed) {
    if (row.found !== null) {
      more = row.found > pendingPageSize;
      last = { createdAt: row.createdAt, id: row.id };
      continue;
    }
    if (
      row.alias === null ||
      row.kind === null ||
      row.contractId === null ||
      row.declarationHash === null
    ) {
      throw new Error("A waiting binding's row lacks its declaration");
    }
    waiting.push({
      subject: { type, id: row.id, name: row.name },
      version: row.version,
      createdAt: row.createdAt,
      alias: row.alias,
      kind: row.kind,
      contractId: row.contractId,
      declarationHash: row.declarationHash,
    });
  }
  return { waiting, more, last };
};

/**
 * The bindings of `type`'s live versions that no approval serves (of
 * subject `only`, if given), every page of them, each statement after the
 * last subject the one before read, until one finds none past its own.
 */
const unapprovedOf = async (
  env: Env,
  type: BindingSubject["type"],
  only?: string
): Promise<Waiting[]> => {
  const waiting: Waiting[] = [];
  let after: Cursor | undefined;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- each page goes on from the last
    const page = await pageOf(env, type, after, only);
    waiting.push(...page.waiting);
    if (!page.more || page.last === undefined) {
      return waiting;
    }
    after = page.last;
  }
};

/**
 * `subject`'s own active permissions on objects of `type`, always in the same
 * order.
 */
const heldOf = async (
  env: Env,
  subject: BindingSubject,
  type: "platform" | "connection"
) =>
  await drizzle(env.DB)
    .select({
      id: permissions.id,
      objectId: permissions.objectId,
      actions: permissions.actions,
      binding: permissions.binding,
      resource: permissions.resource,
      teams: permissions.teams,
    })
    .from(permissions)
    .where(
      and(
        eq(permissions.subjectType, subject.type),
        eq(permissions.subjectId, subject.id),
        eq(permissions.objectType, type),
        eq(permissions.status, "active"),
        isNull(permissions.chatId)
      )
    )
    .orderBy(asc(permissions.id));

/** `subject`'s own permissions to read the Brain, as targets. */
const brainTargets = async (
  env: Env,
  subject: BindingSubject
): Promise<BindingOffer[]> => {
  const held = await heldOf(env, subject, "platform");
  return held
    .filter((row) => actionsOf(row).includes("brain"))
    .map(({ id: permissionId, binding }) => {
      const target = { kind: "brain", permissionId } as const;
      return { target, label: labelOf(target, binding) };
    });
};

/**
 * What an event binding's offer says outsiders may send it, by where
 * from: a run's inbox takes whatever reaches it (run-inboxes.ts); a
 * webhook source's offers name the source (`sourceTargets`).
 */
const ingressLabels = {
  email: "Replies to the run's mail, from anyone it reaches",
  webhook: "Events from a webhook source",
  connector: "Events a connection reports",
} as const satisfies Record<EventIngressKind, string>;

/** Each live event source, as an event binding's target, by its name. */
const sourceTargets = async (org: OrgReads): Promise<BindingOffer[]> => {
  const sources = await org.sources();
  return sources.map(({ id, name }) => ({
    target: { kind: "event", source: id },
    // What approving it lets the workflow see: anything the source sends
    // of the types its contract takes, each run handed what matches it.
    label: `Any event ${name} sends of the types its contract takes, each run handed those matching what it waits for`,
  }));
};

/**
 * Each of workflow `subject`'s own active grants on a connection, as an
 * event binding's target whose events reach it, by its binding name.
 */
const connectionEventTargets = async (
  env: Env,
  subject: BindingSubject
): Promise<BindingOffer[]> => {
  const held = await heldOf(env, subject, "connection");
  return held.map(({ id: permissionId, binding }) => ({
    target: { kind: "event", permissionId },
    // What approving it lets the workflow see: what the connection
    // reports of the types its contract takes, each run handed those
    // matching what it waits for.
    label: `Any event ${binding} reports of the types its contract takes, each run handed those matching what it waits for`,
  }));
};

/**
 * Each contract connect lists for each of workflow `subject`'s own
 * connection permissions, as targets, named by the permission's binding
 * name and the contract. A connection connect can't list now offers none.
 */
const connectorTargets = async (
  env: Env,
  subject: BindingSubject
): Promise<BindingOffer[]> => {
  const offered: BindingOffer[] = [];
  for (const row of await heldOf(env, subject, "connection")) {
    let contracts: string[] = [];
    try {
      // oxlint-disable-next-line no-await-in-loop -- one list per grant, few
      contracts = await env.CONNECT.connectorContracts({
        connectionId: row.objectId,
      });
    } catch (error) {
      if (!isExpectedError(error)) {
        throw error;
      }
    }
    for (const contract of contracts) {
      const target = {
        kind: "connector",
        permissionId: row.id,
        contract,
      } as const;
      offered.push({ target, label: labelOf(target, row.binding) });
    }
  }
  return offered;
};

/**
 * The targets core can pick for workflow `subject`'s `binding`, before
 * they are checked; a connector's, and an event binding's on a
 * connection, only when `everyKind` (one workflow's own read).
 */
const workflowCandidates = async (
  env: Env,
  org: OrgReads,
  subject: BindingSubject,
  binding: PinnedBinding,
  everyKind: boolean
): Promise<BindingOffer[]> => {
  switch (binding.kind) {
    case "model": {
      const models = await org.models();
      return models.map((model) => {
        const target = { kind: "model", model } as const;
        return { target, label: labelOf(target) };
      });
    }
    // Who sends its events from outside, when its contract takes any
    // (run-inboxes.ts, event-waits.ts): what approving it lets outsiders
    // do. One taking a webhook source's types is offered each live
    // source, as the one whose events reach it; one taking a connection's
    // events the workflow's own grants on connections, each checked
    // against connect, so only on one workflow's own read, as a
    // connector's.
    case "event": {
      const outside = await outsideTypesOf(env, binding);
      if (outside?.ingress === "webhook") {
        return await sourceTargets(org);
      }
      if (outside?.ingress === "connector") {
        return everyKind ? await connectionEventTargets(env, subject) : [];
      }
      const ingress = await ingressOf(env, binding);
      return [
        {
          target: { kind: "event" },
          label: ingress === undefined ? "" : ingressLabels[ingress],
        },
      ];
    }
    case "files": {
      return [{ target: { kind: "files" }, label: "" }];
    }
    case "brain": {
      return await brainTargets(env, subject);
    }
    case "connector": {
      return everyKind ? await connectorTargets(env, subject) : [];
    }
    // Who answers is the admin's to name, as they approve it.
    case "decision": {
      return [];
    }
    default: {
      return binding.kind satisfies never;
    }
  }
};

/** Those of `candidates` `check` doesn't refuse. */
const serving = async (
  candidates: readonly BindingOffer[],
  check: (offer: BindingOffer) => Promise<boolean>
): Promise<BindingOffer[]> => {
  const offered: BindingOffer[] = [];
  for (const candidate of candidates) {
    // One an approval couldn't take as written is never offered.
    if (!bindingTargetSchema.safeParse(candidate.target).success) {
      continue;
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one check per candidate, few
      if (await check(candidate)) {
        offered.push(candidate);
      }
    } catch (error) {
      if (!isExpectedError(error)) {
        throw error;
      }
    }
  }
  return offered;
};

/** What core offers for each binding of one waiting subject, by alias. */
type OffersOf = (binding: Waiting) => Promise<BindingOffer[]>;

/**
 * The offers for workflow `subject`'s waiting bindings: those of its
 * candidates that would serve each (`requireTargetServes`), worked out
 * once per kind and contract, the same for each of its versions.
 */
const workflowOffers = (
  env: Env,
  org: OrgReads,
  subject: BindingSubject,
  everyKind: boolean
): OffersOf => {
  const known = new Map<string, Promise<BindingOffer[]>>();
  return async (waiting) => {
    const binding: PinnedBinding = {
      alias: waiting.alias,
      kind: waiting.kind,
      contractId: waiting.contractId,
      fingerprint: waiting.declarationHash,
    };
    const key = `${binding.kind}:${binding.contractId}`;
    const offers =
      known.get(key) ??
      (async () =>
        await serving(
          await workflowCandidates(env, org, subject, binding, everyKind),
          async ({ target }) => {
            await requireTargetServes(env, org, subject.id, binding, target);
            return true;
          }
        ))();
    known.set(key, offers);
    return await offers;
  };
};

/**
 * The most times one App's own read asks connect what its connections
 * serve, for every connector binding it offers targets for.
 */
const appContractAsksMax = 50;

/** App Brain grants with their team scope named so an admin sees what is granted. */
const appBrainTargets = async (
  env: Env,
  subject: BindingSubject
): Promise<BindingOffer[]> => {
  const platformRows = await heldOf(env, subject, "platform");
  const held = platformRows.filter((row) => actionsOf(row).includes("brain"));
  const byRow = held.map((row) => ({ row, teams: shownTeamsOf(row.teams) }));
  const teamIds = [
    ...new Set(
      byRow.flatMap(({ teams: ids }) =>
        ids.filter((id) => id !== unreadableTeam)
      )
    ),
  ];
  const teamRows =
    teamIds.length === 0
      ? []
      : await drizzle(env.DB)
          .select({ id: teams.id, name: teams.name })
          .from(teams)
          .where(inList(teams.id, teamIds));
  const named = new Map(teamRows.map(({ id, name }) => [id, name]));
  return byRow.map(({ row, teams: ids }) => {
    const target = { kind: "brain", permissionId: row.id } as const;
    const base = labelOf(target, row.binding);
    const scope =
      ids.length === 0
        ? "Company"
        : ids
            .map((id) =>
              id === unreadableTeam ? "unreadable team" : (named.get(id) ?? id)
            )
            .join(", ");
    return { target, label: `${base} (${scope})` };
  });
};

/**
 * Whether an App's live release can't be loaded, whoever asks and however
 * often: out of force, not sealed, or its stored files damaged. Its waiting
 * bindings are then left out, rather than hide everyone else's approvals
 * in the Inbox.
 */
const cannotLoad = (error: unknown): error is CodedError =>
  isExpectedError(error) &&
  (outOfForce(error.code) || error.code.startsWith("version."));

/** Caller fields needed to list connections visible to them. */
type OfferCaller = Pick<Identity, "userId" | "role" | "staff"> & {
  email?: string;
};

/**
 * The offers for App `app`'s waiting bindings of its live `release`, each
 * checked as its adapter binds it (`appTargetServes`): a model the
 * deployment allows that can give the declaration's longest request, the
 * App's own permissions to read the Brain (with their team scope), and on
 * its own read (`everyKind`) its own connection permissions (with
 * connection account name and resource scope), the declared contract each.
 */
const appOffers = (
  env: Env,
  by: OfferCaller,
  org: OrgReads,
  app: AppId,
  release: Release,
  everyKind: boolean
): OffersOf => {
  const subject: BindingSubject = { type: "app", id: app };
  const contracts = contractReader(env, appContractAsksMax);
  let visibleConnections:
    | Promise<Awaited<ReturnType<Env["CONNECT"]["listConnections"]>>>
    | undefined;
  const connectionsOf = async () => {
    visibleConnections ??= (async () =>
      await env.CONNECT.listConnections(
        await personOf(env, {
          userId: by.userId,
          role: by.role,
          staff: by.staff,
          email: by.email ?? "",
        })
      ))();
    return await visibleConnections;
  };
  const servedBy =
    (declaration: AnyBinding) =>
    async ({ target }: BindingOffer): Promise<boolean> =>
      (await appTargetServes(env, app, declaration, target, contracts)) !==
      unchecked;
  return async (waiting) => {
    const declaration = actionBinding(release.app, waiting.alias);
    if (declaration === undefined) {
      return [];
    }
    switch (declaration["~binding"]) {
      case "model": {
        const maxTokens = longestAsk(declaration);
        const models = await org.models();
        return models
          .filter((model) => modelAnswers(model, maxTokens))
          .map((model) => {
            const target = { kind: "model", model } as const;
            return { target, label: labelOf(target) };
          });
      }
      case "brain": {
        return await serving(
          await appBrainTargets(env, subject),
          servedBy(declaration)
        );
      }
      case "connectors": {
        if (!everyKind) {
          return [];
        }
        const { contract } = declaration;
        const held = await heldOf(env, subject, "connection");
        const visible = held.length === 0 ? [] : await connectionsOf();
        const candidates = held.map(
          ({ id: permissionId, objectId, binding, resource }) => {
            const target = {
              kind: "connector",
              permissionId,
              contract,
            } as const;
            const connection = visible.find(({ id }) => id === objectId);
            const details: string[] = [];
            if (connection !== undefined) {
              details.push(
                connection.accountName !== null && connection.accountName !== ""
                  ? `${connection.accountName} on ${connection.name}`
                  : connection.name
              );
            }
            if (resource !== null && resource !== "") {
              details.push(resource);
            }
            const base = labelOf(target, binding);
            return {
              target,
              label:
                details.length === 0
                  ? base
                  : `${base} (${details.join(" · ")})`,
            };
          }
        );
        return await serving(candidates, servedBy(declaration));
      }
      default: {
        return [];
      }
    }
  };
};

/**
 * Whom live version `version` of workflow `id` asks through each of its
 * decisions that wait among `bindings`, by alias. It only helps the admin
 * choose: when it can't be read, they still approve what waits.
 */
const waitingAsks = async (
  env: Env,
  id: string,
  version: number,
  bindings: readonly Waiting[]
): Promise<ReadonlyMap<string, DecisionAsks>> => {
  const decisions = bindings.filter(({ kind }) => kind === "decision");
  try {
    const asks = await asksOf(
      env,
      id,
      version,
      new Map(decisions.map(({ alias }) => [alias, []]))
    );
    return new Map(asks.map((each) => [each.alias, each]));
  } catch (error) {
    log.warn("binding.asks_unread", errorFields(error));
    return new Map();
  }
};

/**
 * The live versions `waiting` holds bindings of, each binding with the
 * targets core offers for it; every kind offered targets when
 * `everyKind`. Only the subjects that wait are offered anything, each
 * read at once, of what `org` read once for them all. An App whose
 * current release can't be loaded (`cannotLoad`) is left out.
 */
const pendingOf = async (
  env: Env,
  by: OfferCaller,
  waiting: readonly Waiting[],
  everyKind: boolean
): Promise<PendingBindings[]> => {
  const org = orgReads(env);
  const bySubject = new Map<
    string,
    Pick<Waiting, "subject" | "version"> & { bindings: Waiting[] }
  >();
  for (const binding of waiting) {
    const key = `${binding.subject.type}:${binding.subject.id}`;
    const { subject, version } = binding;
    const listed = bySubject.get(key) ?? { subject, version, bindings: [] };
    listed.bindings.push(binding);
    bySubject.set(key, listed);
  }
  const results = await Promise.all(
    [...bySubject.values()].map(async ({ subject, version, bindings }) => {
      // Offers are a subject's own: its grants are what serve it.
      let offersOf: OffersOf;
      if (subject.type === "app") {
        const appId = appIdSchema.parse(subject.id);
        let release: Release;
        try {
          release = await loadRelease(env, appId, version);
        } catch (error) {
          if (cannotLoad(error)) {
            if (!outOfForce(error.code)) {
              log.warn("binding.release_unloadable", {
                app: appId,
                version,
                code: error.code,
              });
            }
            return null;
          }
          throw error;
        }
        offersOf = appOffers(env, by, org, appId, release, everyKind);
      } else {
        offersOf = workflowOffers(env, org, subject, everyKind);
      }
      const asks =
        subject.type === "workflow"
          ? await waitingAsks(env, subject.id, version, bindings)
          : undefined;
      return {
        subject,
        version,
        bindings: await Promise.all(
          bindings
            .toSorted((one, other) => one.alias.localeCompare(other.alias))
            .map(async (binding) => ({
              alias: binding.alias,
              kind: binding.kind,
              contractId: binding.contractId,
              offered: await offersOf(binding),
              ...(asks?.has(binding.alias) === true
                ? { asks: asks.get(binding.alias) }
                : {}),
            }))
        ),
      };
    })
  );
  return results.filter((entry) => entry !== null);
};

/** Newest first, as each kind's pages read them. */
const newestFirst = (one: Waiting, other: Waiting): number => {
  const byTime = other.createdAt - one.createdAt;
  if (byTime !== 0) {
    return byTime;
  }
  if (other.subject.id === one.subject.id) {
    return 0;
  }
  return other.subject.id < one.subject.id ? -1 : 1;
};

/**
 * The live versions of Apps and workflows whose bindings no approval
 * serves, every one, for `by`, one of the organization's own admins: each
 * kind read on its own, a page at a time, and the two joined here.
 */
export const pendingBindings = async (
  env: Env,
  by: Identity
): Promise<PendingBindings[]> => {
  requireAdmin(by);
  const [workflows, apps] = await Promise.all([
    unapprovedOf(env, "workflow"),
    unapprovedOf(env, "app"),
  ]);
  return await pendingOf(
    env,
    by,
    [...workflows, ...apps].toSorted(newestFirst),
    false
  );
};

/**
 * `subject`'s live version, when its bindings no approval serves, for
 * `by`, one of the organization's own admins, to approve on its page,
 * each kind offered targets.
 */
export const pendingBindingsOf = async (
  env: Env,
  by: Acting,
  subjectInput: unknown
): Promise<PendingBindings[]> => {
  requireAdmin(by);
  const subject = bindingErrors.parse(
    "binding.invalid",
    bindingSubjectSchema,
    subjectInput
  );
  const { id } =
    subject.type === "app"
      ? await findApp(env, subject.id)
      : await requireWorkflowRole(env, by, subject.id, "user");
  return await pendingOf(
    env,
    by,
    await unapprovedOf(env, subject.type, id),
    true
  );
};
