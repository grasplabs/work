import type { AppDefinition } from "@grasp-os/runtime/definition";
import { declaredBinding, descriptorFromText } from "@grasp-os/runtime/host";
import type {
  AppManifest,
  BoundWorkflowDecision,
  BoundWorkflowEvent,
  WorkflowBindingExtras,
  WorkflowEventContract,
} from "@grasp-os/runtime/host";
import { resourceAliasPattern } from "@grasp-os/shared/function-limits";
import { errorFields, log } from "@grasp-os/shared/log";
import { and, asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { sdkResourceBindings } from "../db/core/schema.ts";
import type { StoredContract } from "../versions/versions.ts";
import { resolveCatalogKeys } from "../workflows/catalog.ts";
import type { ResolvedCatalogContract } from "../workflows/catalog.ts";

// What the host resolves of the workflows an App declares. A release
// seals the workflow each declared alias is bound to once its version is
// current (`sealedWorkflowBindings`, below): what its pages start, at the
// workflow's live version, and whose runs they read, each at the version
// it is of. The events, listen tasks and decisions the App's references
// name are the App's own declaration (`binding.workflow`), never resolved
// from the binding.
//
// What a version has of them (`versionEventContract`) is read for binding
// it: each decision binding read from the catalog contract the version
// pinned by fingerprint (workflows/catalog.ts), and its event bindings and
// listen tasks the same way, as browser references (`boundEventsOf`).
// Binding a version that doesn't give what the App declares is refused
// (apps/workflow-bindings.ts), so what a page names a run takes.
//
// Only the builders' view counts: a binding is written by a builder of
// the App with a role in the workflow, a version's bindings at its
// publication, a catalog contract by an admin, and never anything App
// code says.

// The events of a workflow an App binds, as its references carry them
// (spec 10.4.6): `workflows.<wf>.events.<alias>` and the event waits of
// its listen tasks. Only events a person's page may send become
// references: an event binding whose contract admits a browser-callable
// type (at most one, the catalog refuses more) is that type and its data's
// descriptor; any other event binding (a webhook's, a connector's, another
// workflow's emit) is no browser reference. A listen task becomes one of
// the App's event waits only when every type its filters name is its
// binding's browser-callable type: one waiting on another type of the same
// contract (a timeout beside a completion), alone or among others in an
// `any` or `all`, is left out, so no wait is typed by a descriptor that
// isn't the data it waits for. A type is never admitted without its data's
// contract, so no reference carries an untyped payload.

/** An event binding of a pinned version: its alias and its contract's types. */
export interface PinnedEventBinding {
  readonly alias: string;
  readonly events: Readonly<
    Record<string, { readonly data: string; readonly browser: boolean }>
  >;
}

/** A listen task as a version records it: its binding and its filters' types. */
export interface RecordedListen {
  readonly alias: string;
  readonly types: readonly string[];
}

/** What an App's reference carries of a bound workflow's events. */
export interface BoundEvents {
  readonly events: Record<string, BoundWorkflowEvent>;
  readonly listens: Record<string, string[]>;
}

/**
 * The events and listen tasks of a bound workflow version, from its event
 * bindings (`bindings`, each with its pinned catalog contract's types) and
 * the listen tasks its contract records (`listens`, task ID to binding and
 * filter types): browser-callable events only, and only the listen tasks
 * waiting on nothing but them.
 */
export const boundEventsOf = (
  bindings: readonly PinnedEventBinding[],
  listens: Readonly<Record<string, RecordedListen>>
): BoundEvents => {
  const events: Record<string, BoundWorkflowEvent> = {};
  for (const binding of bindings) {
    const sent = Object.entries(binding.events).filter(
      ([, event]) => event.browser
    );
    if (sent.length > 1) {
      // The catalog refuses this contract: one here is corrupt data.
      throw new Error(
        `Event binding ${binding.alias} admits more than one type a page sends.`
      );
    }
    const [first] = sent;
    if (first !== undefined) {
      const [type, event] = first;
      events[binding.alias] = {
        type,
        data: descriptorFromText(event.data),
      };
    }
  }
  const tasks: Record<string, string[]> = {};
  for (const [task, listen] of Object.entries(listens)) {
    const sent = events[listen.alias]?.type;
    if (
      sent !== undefined &&
      listen.types.length > 0 &&
      listen.types.every((type) => type === sent)
    ) {
      tasks[task] = [listen.alias];
    }
  }
  return { events, listens: tasks };
};

/**
 * The decision `contract` describes for a version that pinned it with
 * `fingerprint`; undefined when the catalog no longer holds that exact
 * contract, or it isn't a decision's, so no reference names a shape no
 * one approved.
 */
const decisionOf = (
  contract: ResolvedCatalogContract | undefined,
  fingerprint: string
): BoundWorkflowDecision | undefined => {
  if (
    contract === undefined ||
    contract.kind !== "decision" ||
    contract.fingerprint !== fingerprint ||
    contract.contract.input === undefined ||
    contract.contract.response === undefined
  ) {
    return undefined;
  }
  return {
    value: descriptorFromText(contract.contract.response),
    context: descriptorFromText(contract.contract.input),
  };
};

/**
 * The listen tasks version `version` of workflow `workflow` records, read
 * from its stored contract checked against its hash, as a start reads it
 * (workflows/versions.ts, `versionContract`); none for no such version.
 * Throws for a contract that no longer hashes.
 */
const recordedListens = async (
  env: Env,
  workflow: string,
  version: number
): Promise<StoredContract["listens"]> => {
  // Imported here, not at the top: workflow versions reach back into
  // this module through App releases.
  const { versionContract } = await import("../workflows/versions.ts");
  const contract = await versionContract(env, workflow, version);
  return contract?.listens ?? {};
};

/**
 * The event binding `contract` describes for a version that pinned it
 * with `fingerprint`, as `alias`; undefined as for a decision.
 */
const eventBindingOf = (
  alias: string,
  contract: ResolvedCatalogContract | undefined,
  fingerprint: string
): PinnedEventBinding | undefined =>
  contract === undefined ||
  contract.kind !== "event" ||
  contract.fingerprint !== fingerprint ||
  contract.contract.events === undefined
    ? undefined
    : { alias, events: contract.contract.events };

/**
 * What `versionEventContract` read of a version: its contract, and
 * whether all of it read (`complete`).
 */
export interface VersionEventContract extends WorkflowEventContract {
  readonly complete: boolean;
}

/** A binding a version pins: its alias, kind, contract key and fingerprint. */
export interface PinnedContract {
  readonly alias: string;
  readonly kind: string;
  readonly contractId: string | null;
  readonly fingerprint: string;
}

/**
 * The events, listen tasks and decisions a version of workflow
 * `workflow` has, as a page may send and answer them: of its pinned
 * bindings (`pinned`), its decisions and its browser-callable events by
 * their binding's alias, with the listen tasks (`listens`, read only when
 * it binds an event) waiting on those events. One its pinned catalog
 * contract no longer resolves is left out, logged; corrupt data (a
 * contract the catalog refuses, a stored contract that no longer hashes)
 * leaves its events out, logged too, so it differs from any declaration
 * naming them. Either makes it not `complete`. `version` is the version's
 * number for the logs, while it has one: a build not yet stored has none.
 */
export const readEventContract = async (
  env: Env,
  workflow: string,
  version: number | undefined,
  pinned: readonly PinnedContract[],
  listens: () => Promise<Readonly<Record<string, RecordedListen>>>
): Promise<VersionEventContract> => {
  const rows = pinned.filter(
    ({ kind }) => kind === "decision" || kind === "event"
  );
  const contracts = await resolveCatalogKeys(env, [
    ...new Set(rows.flatMap(({ contractId }) => contractId ?? [])),
  ]);
  const decisions: Record<string, BoundWorkflowDecision> = {};
  const eventBindings: PinnedEventBinding[] = [];
  let complete = true;
  for (const row of rows) {
    // What the App's generated references name: plain identifiers.
    if (!resourceAliasPattern.test(row.alias)) {
      // No reference can name it: the App can't declare it.
      complete = false;
      continue;
    }
    const contract = contracts.get(row.contractId ?? "");
    if (row.kind === "event") {
      const bound = eventBindingOf(row.alias, contract, row.fingerprint);
      if (bound === undefined) {
        complete = false;
        log.warn("app.workflow_event_unresolved", {
          workflowId: workflow,
          version,
          event: row.alias,
        });
      } else {
        eventBindings.push(bound);
      }
      continue;
    }
    try {
      const decision = decisionOf(contract, row.fingerprint);
      if (decision === undefined) {
        complete = false;
        log.warn("app.workflow_decision_unresolved", {
          workflowId: workflow,
          version,
          decision: row.alias,
        });
      } else {
        decisions[row.alias] = decision;
      }
    } catch (error) {
      // Published through the catalog's own reader, so a descriptor it
      // took and this one refuses is the platform's error, never the App's.
      complete = false;
      log.error("app.workflow_decision_unreadable", {
        workflowId: workflow,
        version,
        decision: row.alias,
        ...errorFields(error),
      });
    }
  }
  if (eventBindings.length === 0) {
    return { events: {}, listens: {}, decisions, complete };
  }
  try {
    const sent = boundEventsOf(eventBindings, await listens());
    return { events: sent.events, listens: sent.listens, decisions, complete };
  } catch (error) {
    log.error("app.workflow_events_unreadable", {
      workflowId: workflow,
      version,
      ...errorFields(error),
    });
    return { events: {}, listens: {}, decisions, complete: false };
  }
};

/**
 * What version `version` of workflow `workflow` has (`readEventContract`),
 * of the bindings it stored and the listen tasks its stored contract
 * records.
 */
export const versionEventContract = async (
  env: Env,
  workflow: string,
  version: number
): Promise<VersionEventContract> => {
  const pinned = await drizzle(env.DB)
    .select({
      alias: sdkResourceBindings.alias,
      kind: sdkResourceBindings.kind,
      contractId: sdkResourceBindings.contractId,
      fingerprint: sdkResourceBindings.schemaHash,
    })
    .from(sdkResourceBindings)
    .where(
      and(
        eq(sdkResourceBindings.resourceId, workflow),
        eq(sdkResourceBindings.resourceVersion, version)
      )
    )
    .orderBy(asc(sdkResourceBindings.alias));
  return await readEventContract(
    env,
    workflow,
    version,
    pinned,
    async () => await recordedListens(env, workflow, version)
  );
};

/**
 * Each workflow `definition` binds, by alias in order: the ID its
 * workflow binding records (`bindings.workflows.<alias>.workflow`, written
 * by the draft's `bindWorkflow`). None for an alias that binds nothing.
 */
export const boundWorkflowsOf = (
  definition: AppDefinition
): WorkflowBindingExtras[] =>
  Object.entries(definition.bindings.workflows ?? {})
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([alias, { workflow }]) =>
      workflow === undefined ? [] : [{ alias, workflowId: workflow }]
    );

/**
 * The workflow each workflow `manifest` declares is bound to once the
 * version whose definition is `definition` is current, by alias, for its
 * seal: what the definition records (`boundWorkflowsOf`). A declared
 * alias it binds nothing under, and a binding the App's code doesn't
 * declare, resolve to nothing. A claim until the version is made current,
 * which checks each again (apps/workflow-bindings.ts,
 * `versionBindingChanges`).
 */
export const sealedWorkflowBindings = (
  manifest: AppManifest,
  definition: AppDefinition
): WorkflowBindingExtras[] =>
  boundWorkflowsOf(definition).filter(
    ({ alias }) => declaredBinding(manifest, alias, "workflows") !== undefined
  );
