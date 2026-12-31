import type { ActionBindingKind, AnyBinding } from "@grasp-os/runtime/app";
import type { AuditActor } from "@grasp-os/shared/audit";
import type {
  BindingTarget,
  DeclaredResource,
} from "@grasp-os/shared/binding-approvals";
import type { HeldBinding } from "@grasp-os/shared/capability";
import type { ConnectorContract } from "@grasp-os/shared/connector-contracts";
import { functionErrors } from "@grasp-os/shared/functions";
import type { AppId, ConnectionId } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import type { Authority, WorkContext } from "@grasp-os/shared/permissions";

// How a resource binding reaches its provider (resource-bindings.ts): one
// adapter per kind of target a permission binds to. An adapter runs in
// core, never in App code, and reaches its provider only through the
// platform's own way out: the model gateway, connect, the Brain's delegate
// reads, the platform's own reads. Whatever it answers is checked again
// by the function host against the declaration's contract before App
// code sees it.

/** What a resource's adapter is told of the request it serves. */
export interface ResourceContext {
  readonly requestId: string;
  /** When the call must end, in milliseconds since the epoch. */
  readonly deadline: number;
  /**
   * The request's own key, derived from the action's call key and its
   * place among the action's requests: the same each time the same call
   * is made again, so an idempotent provider contract never repeats an
   * effect, and never one App code chose.
   */
  readonly idempotencyKey: string;
}

/**
 * A resource as core bound it for an invocation: an approved resource of
 * the kind declared, the contract it serves, and its adapter, which
 * reaches the provider (connect, the model gateway, knowledge) and never
 * hands App code a key, token or unrestricted fetch.
 */
export interface BoundResource {
  readonly kind: ActionBindingKind;
  /** The contract a connection's binding serves; null otherwise. */
  readonly contract: string | null;
  readonly call: (
    method: string,
    args: readonly Json[],
    context: ResourceContext
  ) => Promise<unknown>;
}

/**
 * How core binds a declared resource for an invocation, under the App's
 * grants: the bound resource, or undefined when there is no approved
 * binding. A declaration alone grants nothing. `byDefault`: the Brain's
 * reads an App that declares no `brain` permission reaches with no
 * binding (`defaultBinding`, GRA-2218), never anything it declares.
 */
export type ResourceBindings = (
  declaration: AnyBinding,
  byDefault: boolean
) => Promise<BoundResource | undefined>;

/**
 * Where what an invocation read through its resources comes from: each
 * connection it read from with the resources (messages, files) that
 * connection's connector named; and each connection whose data the Brain
 * kept that its Brain reads handed it (`recalled`: brain/source-connections.ts
 * `connectionOfSource`), `null` for such data kept under a key that names
 * none. It goes back to the caller with the answer.
 */
export interface InvocationProvenance {
  readonly connections: readonly {
    readonly connectionId: string;
    readonly resources: readonly string[];
  }[];
  readonly recalled: readonly (string | null)[];
  /**
   * Some connection resources read were left out: past
   * `provenanceMaxResources`, only the connection is named.
   */
  readonly truncated: boolean;
}

/** The most connection resources one invocation's provenance names. */
export const provenanceMaxResources = 1000;

/**
 * What an invocation has read so far, from every source it read through
 * its resources. It is the provenance of the invocation's next model
 * request, and goes back to the caller with the
 * answer.
 */
export interface InvocationSources {
  readonly snapshot: () => InvocationProvenance;
  /** Notes that data of connection `id`, from `resources`, reached it. */
  readonly noteConnection: (id: string, resources: readonly string[]) => void;
  /** Notes that what the Brain kept of connection `id` reached it (`recalled`). */
  readonly noteRecalled: (id: string | null) => void;
}

/** A new invocation's sources: nothing read yet. */
export const invocationSources = (): InvocationSources => {
  const connections = new Map<string, Set<string>>();
  const recalled = new Set<string | null>();
  let resourceCount = 0;
  let truncated = false;
  return {
    snapshot: () => ({
      connections: [...connections]
        .toSorted(([one], [other]) => one.localeCompare(other))
        .map(([connectionId, resources]) => ({
          connectionId,
          resources: [...resources].toSorted(),
        })),
      recalled: [
        ...[...recalled]
          .filter((id): id is string => id !== null)
          .toSorted((one, other) => one.localeCompare(other)),
        ...(recalled.has(null) ? [null] : []),
      ],
      truncated,
    }),
    noteRecalled: (id) => {
      recalled.add(id);
    },
    noteConnection: (id, resources) => {
      const known = connections.get(id) ?? new Set<string>();
      connections.set(id, known);
      // Bounded: the connection is always named, its resources up to a
      // limit across the invocation.
      for (const resource of resources) {
        if (known.has(resource)) {
          continue;
        }
        if (resourceCount < provenanceMaxResources) {
          known.add(resource);
          resourceCount += 1;
        } else {
          truncated = true;
        }
      }
    },
  };
};

/**
 * A target's provider couldn't be reached to say what it serves now (a
 * connector's server that didn't answer): `permission.unavailable` for this
 * request, but nothing is known to have changed, so a held call of the
 * binding keeps waiting instead of being dropped as stale
 * (`isProviderUnreachable`).
 */
export const providerUnreachable = () =>
  functionErrors.create("permission.unavailable", { transient: true });

/** Whether `error` is {@link providerUnreachable}'s. */
export const isProviderUnreachable = (error: unknown): boolean =>
  functionErrors.codeOf(error) === "permission.unavailable" &&
  typeof error === "object" &&
  error !== null &&
  "details" in error &&
  typeof error.details === "object" &&
  error.details !== null &&
  "transient" in error.details &&
  error.details.transient === true;

/**
 * Where an App's invocation comes from, as core resolved it
 * (apps/functions/functions.ts), never as App code or a request says: a
 * person's own call on the App's page (`page`: a page's call, a page's action,
 * a live query it follows), and every function that call runs nested; a chat's
 * agent (`agent`); a Code Mode run (`code_mode`); a workflow's step
 * calling the App (`workflow`).
 */
export type InvocationOrigin = "page" | "agent" | "code_mode" | "workflow";

/** Who an invocation acts for, as core resolved it, and where it works. */
export interface BindingCaller {
  readonly app: AppId;
  /**
   * Where the invocation comes from (`InvocationOrigin`): only a page's
   * call writes to the Brain (resource-brain.ts).
   */
  readonly origin: InvocationOrigin;
  /**
   * Whether any admission of this invocation so far (`admit`) gave the
   * person the App's builder role: what a builder read while they built
   * it stays read once they no longer do.
   */
  readonly builtInCall: () => boolean;
  /** Shared by all nested calls and retries of this page action. */
  readonly writerEpoch: () => number | undefined;
  readonly authority: Authority;
  readonly context: WorkContext;
  readonly sources: InvocationSources;
  /**
   * Who the audit log names as making each request, and whose spend a
   * model request counts in besides the binding's own: the App, for a
   * page's or an agent's call (`delegateActorOf`).
   */
  readonly actor: AuditActor;
  /**
   * For a workflow run's call: throws, synchronously, once the run's
   * step attempt no longer holds its lease. An adapter runs it last
   * before its side effect leaves core (connect's call, the provider
   * request), with nothing awaited in between, so a cancel landing while
   * it prepared the request stops it. A page's or agent's call has its
   * gate (`authorize`) only.
   */
  readonly requireHolds?: () => void;
}

/** The kinds of target an App's declarations bind to. */
export type AppTargetKind = DeclaredResource["kind"];

/** The permission each kind of binding target serves. */
interface DeclarationKindOf {
  readonly model: "model";
  readonly connector: "connectors";
  readonly brain: "brain";
}

/** The declaration a target of `Kind` serves, as its adapter is given it. */
export type DeclarationOf<Kind extends AppTargetKind> = Extract<
  AnyBinding,
  { "~binding": DeclarationKindOf[Kind] }
>;

/**
 * The kind of target `declaration` binds to: a model to a model, a
 * connector to a connection permission, and the Brain to the platform's
 * brain permission.
 */
export const targetKindOf = (declaration: AnyBinding): AppTargetKind => {
  const kind = declaration["~binding"];
  return kind === "connectors" ? "connector" : kind;
};

/** A binding target of one kind. */
export type TargetOf<Kind extends AppTargetKind> = Extract<
  BindingTarget,
  { kind: Kind }
>;

/** The contract a binding serves, as its provider describes it now. */
export interface ServedContract {
  readonly contractId: string;
  /** The SHA-256 of the contract's canonical description. */
  readonly fingerprint: string;
}

/**
 * What the binding's row says beyond its pin, as read for this request:
 * the alias it binds.
 */
export interface BindingRecord {
  readonly alias: string;
}

/** A target bound for a request: what it serves now, and how to call it. */
export interface ServedBinding extends ServedContract {
  /**
   * One request through the target, for `caller`. The function host
   * checked the method and arguments against the declaration already
   * (`allowedRequest`), and checks the answer after.
   */
  readonly call: (
    caller: BindingCaller,
    request: { method: string; args: readonly Json[] },
    context: ResourceContext,
    pin: HeldBinding,
    record: BindingRecord
  ) => Promise<unknown>;
  /**
   * For a connector: the connector tools the bound actions name, the only
   * ones a held call of the binding may be confirmed for.
   */
  readonly tools?: readonly string[];
}

/**
 * How one review of an App's resources asks connect what connections
 * serve: each (connection, contract) once, across every binding and
 * choice it checks, and no more than its limit. A request never uses it:
 * it asks connect live, every time.
 */
export interface ContractAsks {
  /**
   * What connection `connectionId` serves of `contract` (undefined when it
   * serves none), or `unchecked` once the review's limit is spent.
   */
  readonly contractOf: (
    connectionId: ConnectionId,
    contract: string
  ) => Promise<ConnectorContract | undefined | typeof unchecked>;
}

/**
 * What a review's bind answers for a target it couldn't check within its
 * limit: never served, and said to be unchecked.
 */
export const unchecked = "unchecked";

/** One kind's adapter. */
export interface ResourceAdapter<Kind extends AppTargetKind> {
  /**
   * `target` for `declaration`, if `app` may bind it now: the App's own
   * active grant, a model the deployment allows; with the contract it
   * serves now.
   * Undefined otherwise. Asked as an admin approves the binding, and
   * again for every request, so a drifted contract or a lost grant stops
   * it. A review passes its `asks`, so what it asks connect is shared and
   * bounded; then a target it couldn't check is `unchecked`.
   */
  readonly bind: (
    env: Env,
    app: AppId,
    declaration: DeclarationOf<Kind>,
    target: TargetOf<Kind>,
    asks?: ContractAsks
  ) => Promise<ServedBinding | undefined | typeof unchecked>;
}
