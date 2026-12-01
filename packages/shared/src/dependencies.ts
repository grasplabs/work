import { z } from "zod";

import { defineErrorFamily } from "./errors.ts";
import { appIdSchema, identifierMaxLength } from "./ids.ts";
import type { GraspLock } from "./packages.ts";
import { platformLimits } from "./platform-limits.ts";

// npm packages an App asks for, and its builder's decision on them. The
// chat's agent (or a builder) asks core to resolve what the source names;
// core resolves one exact graph from the registry and proposes it as a
// request, which allows nothing. A builder of the App approves or denies
// it, in their own session. A package's own words (a licence, an
// advisory's title) are shown as text, never followed.

/** Whose packages a request is: an App's. An approval is its App's alone. */
export interface DependencySubject {
  type: "app";
  id: string;
}

/** A subject as a caller names it: `{ app }`. */
export const dependencySubjectRefSchema = z.strictObject({ app: appIdSchema });
export type DependencySubjectRef = z.input<typeof dependencySubjectRefSchema>;

/** The subject a caller's `{ app }` names. */
export const subjectOfRef = (ref: { app: string }): DependencySubject => ({
  type: "app",
  id: ref.app,
});

/** A subject as the API shows it: what it is, and its name now. */
export interface NamedDependencySubject {
  type: DependencySubject["type"];
  id: string;
  name: string;
}

/** The one registry packages come from. No git, file or tarball sources. */
export const npmRegistryOrigin = "https://registry.npmjs.org";

/** Most packages one graph names: what one OSV.dev batch reads (spec 18.1). */
export const dependencyMaxPackages = platformLimits.dependencyPackages;

/** Most findings one request keeps, gravest first. */
export const dependencyMaxFindings = 200;

/** An npm package name, scoped or not, as the registry allows them. */
export const packageNameSchema = z
  .string()
  .max(214)
  .regex(
    /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u,
    "an npm package name"
  );

/** One exact version: never a range, a tag or a URL. */
export const exactVersionSchema = z
  .string()
  .max(128)
  .regex(
    /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u,
    "an exact version"
  );

/**
 * The registry's SHA-512 of a tarball, as npm writes it (Subresource
 * Integrity): which bytes, not whether they are safe.
 */
export const integritySchema = z
  .string()
  .regex(/^sha512-[A-Za-z0-9+/]{86}==$/u, "a sha512 integrity hash");

/** One package, by name and exact version. */
export interface DependencyPackageRef {
  name: string;
  version: string;
}

/** A package as one key: `name@version`. */
export const packageKey = ({ name, version }: DependencyPackageRef): string =>
  `${name}@${version}`;

/**
 * Something reported about a package, for the person who decides: named
 * like a popular package (`lookalike`), or a known vulnerability
 * (`security`, an advisory by its ID). Evidence, not proof: a graph
 * without findings isn't shown to be safe.
 */
export interface DependencyFinding {
  kind: "security" | "lookalike";
  package: DependencyPackageRef;
  severity: "info" | "low" | "moderate" | "high" | "critical";
  /** What names it elsewhere: an advisory's ID; null for a lookalike. */
  id: string | null;
  summary: string;
}

/** How grave each severity is: findings are shown, and kept, gravest first. */
export const findingGravity: Readonly<
  Record<DependencyFinding["severity"], number>
> = { critical: 4, high: 3, moderate: 2, low: 1, info: 0 };

/**
 * Where a request stands. Pending: asked, allows nothing. Approved: a
 * builder approved exactly this graph for this App. Denied:
 * a builder refused it. Revoked: core found it reported as malware after
 * it was approved; nothing of it runs or is built any more. A pending
 * request another one replaces is gone: only the audit log keeps it.
 */
export type DependencyRequestStatus =
  | "pending"
  | "approved"
  | "denied"
  | "revoked";

/** A request, as the API shows it: everything its decision needs. */
export interface DependencyRequest {
  id: string;
  subject: NamedDependencySubject;
  status: DependencyRequestStatus;
  /** Why the packages are needed, in the asker's words. */
  purpose: string;
  /** The hash of `lock`, which a decision names (`graspLockHash`). */
  graphHash: string;
  lock: GraspLock;
  /** The packages it takes out of the approved set, by name: the lock is without them. */
  removed: string[];
  /** The gravest findings, at most {@link dependencyMaxFindings}. */
  findings: DependencyFinding[];
  requestedBy: { userId: string; name: string };
  /** When (ISO 8601). */
  requestedAt: string;
  /** Who decided, when and why if they said; only once approved or denied. */
  decided?: {
    by: { userId: string; name: string };
    at: string;
    reason: string | null;
  };
  /** When core revoked it, and why; only once it did. */
  revoked?: { at: string; reason: string };
}

/**
 * A note for the agent returned alongside a resolved dependency request
 * (never stored in the approval request or shown to people):
 * - `kit`: a non-kit package's peer range on a kit-provided package (`kitPeers`)
 *   excludes the version App pages ship with.
 * - `lowered`: unification or a peer lowered a directly requested package below
 *   the newest mature version its own range allowed.
 */
export type PeerNote =
  | {
      kind: "kit";
      /** The package declaring the peer range, as `name@version`. */
      package: string;
      /** The kit-provided peer package name. */
      peer: string;
      /** The peer range the package declared. */
      range: string;
      /** The exact version the platform's kit provides to App pages. */
      provided: string;
    }
  | {
      kind: "lowered";
      /** The directly requested package name. */
      package: string;
      /** The range the App asked for. */
      requested: string;
      /** The newest mature version the App's own range allowed. */
      newest: string;
      /** The version resolved to instead. */
      resolved: string;
      /** Packages whose range required the lower version, as `name@version`. */
      requiredBy: { package: string; range: string }[];
    };

/** What resolving dependencies returns to the caller (agent). */
export interface ResolvedDependencyRequest extends DependencyRequest {
  /**
   * Present when a non-kit peer range excludes a kit-provided version, or
   * when a directly requested package was lowered below the newest version
   * its own range allows.
   */
  peerNotes?: PeerNote[];
}

/** How an App's packages stand, for its builders. */
export interface DependencyStatus {
  /** The request waiting for a decision, if any. */
  pending: DependencyRequest | null;
  /** The approval it got last, if any. */
  approved: DependencyRequest | null;
}

/** A builder's decision, and the graph they reviewed as they made it. */
export const dependencyDecisionSchema = z.strictObject({
  approved: z.boolean(),
  graphHash: z.string().regex(/^[0-9a-f]{64}$/u),
  reason: z.string().trim().min(1).max(identifierMaxLength).optional(),
});
export type DependencyDecision = z.input<typeof dependencyDecisionSchema>;

/** Why a dependency call was refused. */
export const dependencyErrors = defineErrorFamily({
  "dependency.invalid": "That isn't a valid dependency request.",
  "dependency.not_found": "This request no longer exists. Reload the page.",
  "dependency.forbidden":
    "Only someone who builds this App can decide on this.",
  "dependency.stale":
    "This request changed since you opened it. Reload the page, then decide.",
  "dependency.approval_required":
    "This App uses code packages nobody has approved yet. Someone who builds the App can approve them in the chat.",
  "dependency.malware":
    "One of these code packages is known to be harmful, so Grasp blocks it. Ask Grasp in the chat to build this without it.",
  "dependency.revoked":
    "A code package this App uses was found to be harmful and is now blocked. Ask Grasp in the chat to replace it.",
  // Said of one package (packages/build.ts): "{name} is too large to use
  // in an App.", or "{name} can't be added: the App's packages are too
  // large together.", then what to do; the limit and its fact in details.
  "dependency.too_large": "A package is too large to use in an App.",
  "dependency.unchecked":
    "The packages couldn't be checked right now. Try again in a minute.",
});

/**
 * A signed-in person's packages, over `/rpc`: every call checks the
 * session, and who the person is now. Nothing here is offered to an
 * agent, a workflow or App code.
 */
export interface DependenciesApi {
  /** How an App's packages stand, for its builders. */
  status: (subject: DependencySubjectRef) => Promise<DependencyStatus>;
  /**
   * Approves or denies a pending request, once, as a builder of its App,
   * never Grasp staff or an agent. Refused with
   * `dependency.stale` when the request is no longer the one reviewed.
   */
  decide: (
    request: string,
    decision: DependencyDecision
  ) => Promise<DependencyRequest>;
}
