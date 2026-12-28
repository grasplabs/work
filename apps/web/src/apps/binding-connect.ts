import { bindingErrors } from "@grasp-os/shared/binding-approvals";
import type {
  AppBindingsReview,
  BindingApproval,
  BindingApprovalInput,
  BindingSubject,
  DeclaredResource,
} from "@grasp-os/shared/binding-approvals";
import type { ListedConnection } from "@grasp-os/shared/connections";
import type {
  CatalogSource,
  OfferedCatalog,
} from "@grasp-os/shared/connector-catalog";
import { urlConnectorIdSchema } from "@grasp-os/shared/connectors";
import { bindingNameSchema } from "@grasp-os/shared/permissions";
import type {
  GrantReview,
  Permission,
  PermissionRequest,
  PermissionSubjectInput,
} from "@grasp-os/shared/permissions";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { grantReviewed } from "../activity/pending.tsx";
import { brands, isBrand, suiteByServer } from "../connections/brands.ts";
import { integrationKey } from "../connections/integrations.ts";
import { timeoutMs, withTimeout } from "../core/core.ts";
import type { Session } from "../core/core.ts";

// Resolving an app's declared connector and Brain bindings in one click:
// parsing a generated connector contract into the catalog provider it
// comes from and the exact tool names its actions need (matching connect's
// connectors/contracts.ts and runtime/connector's manifest.ts), picking a safe
// binding name, and orchestrating request -> grant -> approve for admins
// (or request alone for non-admin builders).

export type CatalogEntry = OfferedCatalog["entries"][number];

/** Minimal session slice needed to request, grant, and approve resource bindings. */
export interface BindingConnectSession {
  permissions: {
    list: (subject: PermissionSubjectInput) => PromiseLike<Permission[]>;
    request: (request: PermissionRequest) => PromiseLike<Permission>;
    grant: (id: string, reviewed: GrantReview) => PromiseLike<Permission>;
  };
  bindingApprovals: {
    review: (app: string) => PromiseLike<AppBindingsReview>;
    approve: (
      subject: BindingSubject,
      approval: BindingApprovalInput
    ) => PromiseLike<BindingApproval>;
  };
}

/** Parsed connector contract: which provider serves it and how its actions map to tool names. */
export interface ParsedConnectorContract {
  contract: string;
  source: CatalogSource;
  provider: string;
  /** Tool family prefix for native contracts (e.g. `gmail.users.messages`); null for MCP connectors. */
  family: string | null;
  /** Catalog or brand ID for `<ProviderMark>`. */
  iconId: string;
  /** Human-friendly fallback display label when no catalog entry or connection names it. */
  label: string;
  /** Route key for `/connectors/$integration`. */
  integrationKey: string;
}

/** Display details for a connector contract: label and optional served logo URL. */
export interface ConnectorDisplay {
  label: string;
  logo: string | null;
}

const clientConnectorPattern = /^cc_[0-9a-f]{32}$/u;

/** Whether `slug` is an ID that says nothing of the app: a connector added by its address, or a client's own. */
export const isUnnamedConnector = (slug: string): boolean =>
  urlConnectorIdSchema.safeParse(slug).success ||
  clientConnectorPattern.test(slug);

/** Turns a connector slug like `google_sheets` or `sample-crm` into readable words. */
const humanizeSlug = (slug: string): string => {
  if (isBrand(slug)) {
    return brands[slug].name;
  }
  if (isUnnamedConnector(slug)) {
    return i18n._(msg`Connector`);
  }
  return slug
    .split(/[-_]+/u)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
};

const contractPattern = /^(?<body>[^@]+)@(?<major>[1-9]\d*)$/u;

/**
 * Parses a generated connector contract ID (`google-workspace.gmail.users.messages@1`,
 * `microsoft-365.mail.messages@1`, `connector.<id>@1`,
 * or another native `<server>.<family>@1`). Returns null for non-generated
 * contract IDs such as workflow catalog contracts (`crm/contacts`).
 */
export const parseConnectorContract = (
  contract: string | null | undefined
): ParsedConnectorContract | null => {
  if (contract === null || contract === undefined) {
    return null;
  }
  const match = contractPattern.exec(contract);
  const body = match?.groups?.body;
  if (body === undefined) {
    return null;
  }
  const dot = body.indexOf(".");
  if (dot <= 0 || dot === body.length - 1) {
    return null;
  }
  const head = body.slice(0, dot);
  const rest = body.slice(dot + 1);
  if (head === "connector") {
    return {
      contract,
      source: "connector",
      provider: rest,
      family: null,
      iconId: rest,
      label: humanizeSlug(rest),
      integrationKey: integrationKey("connector", rest),
    };
  }
  const suite = suiteByServer.get(head);
  const provider = suite?.provider ?? head;
  const label = suite?.label ?? humanizeSlug(provider);
  return {
    contract,
    source: "native",
    provider,
    family: rest,
    iconId: provider,
    label,
    integrationKey: integrationKey("native", provider),
  };
};

/**
 * Resolves the human-friendly name and served logo URL for `parsed` from the
 * catalog and connections when available, falling back to `parsed.label`.
 */
export const connectorDisplay = (
  parsed: ParsedConnectorContract,
  catalog?: readonly CatalogEntry[] | null,
  connections?: readonly ListedConnection[]
): ConnectorDisplay => {
  const entry = catalog?.find(
    (each) => each.source === parsed.source && each.id === parsed.provider
  );
  if (entry !== undefined) {
    return { label: entry.name, logo: entry.logo };
  }
  const connection = connections?.find(
    (each) =>
      each.source === parsed.source &&
      each.provider === parsed.provider &&
      each.name !== "" &&
      !urlConnectorIdSchema.safeParse(each.name).success
  );
  if (connection !== undefined) {
    return { label: connection.name, logo: null };
  }
  return { label: parsed.label, logo: null };
};

/**
 * Exact connector tool names required by `actions` under `parsed`, matching
 * `generatedContracts` in `@grasp-os/runtime/connector`: native contracts
 * prefix each action with `${family}.`, while MCP connectors use action
 * names directly.
 */
export const toolNamesForContract = (
  parsed: ParsedConnectorContract,
  actions: readonly string[]
): string[] => {
  const names =
    parsed.family === null
      ? actions
      : actions.map((action) => `${parsed.family}.${action}`);
  return [...new Set(names)];
};

/**
 * Active connections that can serve `parsed`, shared connections first and
 * newest first within each scope.
 */
export const eligibleConnections = (
  parsed: ParsedConnectorContract,
  connections: readonly ListedConnection[]
): ListedConnection[] =>
  connections
    .filter(
      (connection) =>
        connection.status === "active" &&
        connection.source === parsed.source &&
        connection.provider === parsed.provider
    )
    .toSorted((one, other) => {
      if (one.scope !== other.scope) {
        return one.scope === "shared" ? -1 : 1;
      }
      return other.createdAt.localeCompare(one.createdAt);
    });

/** Whether a declared Brain resource only reads (no `remember` or `forget` writes). */
export const isReadOnlyBrainResource = (
  resource: Pick<DeclaredResource, "kind" | "operations">
): boolean =>
  resource.kind === "brain" &&
  !resource.operations.some(
    (operation) => operation === "remember" || operation === "forget"
  );

/** The viewer's connections, or empty when they can't be read in time. */
export const connectionsOrEmpty = async (
  session: Session
): Promise<ListedConnection[]> => {
  try {
    return await withTimeout(session.connections.list(), timeoutMs / 2);
  } catch {
    return [];
  }
};

/** The catalog's entries, or null when it can't be read in time. */
export const catalogOrNone = async (
  session: Session
): Promise<CatalogEntry[] | null> => {
  try {
    const { entries } = await withTimeout(
      session.connections.catalog(),
      timeoutMs / 2
    );
    return entries;
  } catch {
    return null;
  }
};

const nonName = /[^A-Z0-9_]+/gu;
const nameEnds = /^_+|_+$/gu;
const leadingDigits = /^[0-9_]+/u;

/**
 * Derives a valid, non-colliding `ALL_CAPS` permission binding name from
 * `alias`, avoiding existing non-revoked permissions and reserved platform
 * binding names (`bindingNameSchema`).
 */
export const nextBindingName = (
  alias: string,
  existing: readonly Pick<Permission, "binding" | "status">[]
): string => {
  const taken = new Set(
    existing
      .filter(({ status }) => status !== "revoked")
      .map(({ binding }) => binding)
  );
  const cleaned = alias
    .toUpperCase()
    .replaceAll(nonName, "_")
    .replaceAll(nameEnds, "")
    .replace(leadingDigits, "")
    .slice(0, 64);
  const base = cleaned === "" ? "ACCESS" : cleaned;
  if (!taken.has(base) && bindingNameSchema.safeParse(base).success) {
    return base;
  }
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const tag = `_${suffix}`;
    const candidate = `${base.slice(0, 64 - tag.length)}${tag}`;
    if (
      !taken.has(candidate) &&
      bindingNameSchema.safeParse(candidate).success
    ) {
      return candidate;
    }
  }
  throw new Error(`No available binding name for ${alias}`);
};

/** Whether `held` contains exactly the tool names in `declared` (no extra tools). */
const hasExactTools = (
  held: readonly string[],
  declared: readonly string[]
): boolean => {
  const heldSet = new Set(held);
  const declaredSet = new Set(declared);
  return (
    heldSet.size === declaredSet.size &&
    [...declaredSet].every((tool) => heldSet.has(tool))
  );
};

/**
 * Finds an existing non-chat permission on `connectionId` covering `toolNames`.
 * Active permissions may be a superset of `toolNames`; requested permissions
 * must match `toolNames` exactly so one-click never grants undeclared tools.
 */
export const findMatchingConnectorPermission = (
  existing: readonly Permission[],
  connectionId: string,
  toolNames: readonly string[]
): Permission | undefined => {
  const sameConnection = existing.filter(
    (permission) =>
      permission.chat === null &&
      permission.object.type === "connection" &&
      permission.object.connectionId === connectionId &&
      permission.object.resource === undefined
  );
  const active = sameConnection.find(
    (permission) =>
      permission.status === "active" &&
      toolNames.every((tool) => permission.actions.includes(tool))
  );
  if (active !== undefined) {
    return active;
  }
  return sameConnection.find(
    (permission) =>
      permission.status === "requested" &&
      hasExactTools(permission.actions, toolNames)
  );
};

/**
 * Finds an existing non-chat company-wide permission to read the Brain
 * (never a team-scoped grant, which would narrow who can use the app),
 * preferring an active permission over a requested one.
 */
export const findMatchingBrainPermission = (
  existing: readonly Permission[]
): Permission | undefined => {
  const matches = existing.filter(
    (permission) =>
      (permission.status === "active" || permission.status === "requested") &&
      permission.chat === null &&
      permission.object.type === "platform" &&
      permission.object.teams === undefined &&
      permission.actions.includes("brain")
  );
  return matches.find(({ status }) => status === "active") ?? matches[0];
};

/**
 * Refuses, as the approval itself would (`binding.conflict`), once another
 * than the one shown serves `alias`: before a permission is granted, which
 * would stay with the App though nothing it declares uses it. Granting and
 * approving are two writes, so one approved between them is still refused
 * by core, and the grant stays, for an admin to see and revoke: taking it
 * back here could take it from the approval that came between.
 */
const requireAsShown = async (
  session: BindingConnectSession,
  { appId, alias, approval }: ConnectBrainParams
): Promise<void> => {
  const { resources } = await session.bindingApprovals.review(appId);
  const now = resources.find((resource) => resource.alias === alias);
  if ((now?.approval?.id ?? null) !== approval) {
    throw bindingErrors.create("binding.conflict");
  }
};

/** Parameters for 1-click admin Grant & Bind of a connector resource. */
export interface ConnectConnectorParams {
  appId: string;
  version: number;
  alias: string;
  contract: string;
  actions: readonly string[];
  connectionId: string;
  /** The approval the page showed; null for none (`bindingApprovalSchema`). */
  approval: string | null;
}

/**
 * 1-click Admin Grant & Bind for a connector resource: reuses a matching
 * active or exact-scope requested permission or requests one, grants it via
 * `grantReviewed` if still requested, and approves the app's binding for `version`.
 */
export const connectConnectorResource = async (
  session: BindingConnectSession,
  params: ConnectConnectorParams
): Promise<{ permission: Permission; approval: BindingApproval }> => {
  const { appId, version, alias, contract, actions, connectionId, approval } =
    params;
  const parsed = parseConnectorContract(contract);
  if (parsed === null) {
    throw new Error(`Unsupported connector contract: ${contract}`);
  }
  const toolNames = toolNamesForContract(parsed, actions);
  if (toolNames.length === 0) {
    throw new Error(`No declared actions for ${alias}`);
  }
  await requireAsShown(session, params);
  const existing = await session.permissions.list({ type: "app", appId });
  let permission = findMatchingConnectorPermission(
    existing,
    connectionId,
    toolNames
  );
  if (permission === undefined) {
    const binding = nextBindingName(alias, existing);
    permission = await session.permissions.request({
      subject: { type: "app", appId },
      object: { type: "connection", connectionId },
      actions: toolNames,
      binding,
    });
  }
  if (permission.status !== "active") {
    permission = await grantReviewed(session.permissions, permission, version);
  }
  const approved = await session.bindingApprovals.approve(
    { type: "app", id: appId },
    {
      alias,
      target: {
        kind: "connector",
        permissionId: permission.id,
        contract,
      },
      reviewed: { version, approval },
    }
  );
  return { permission, approval: approved };
};

/** Parameters for 1-click admin Grant & Bind of a Brain resource. */
export interface ConnectBrainParams {
  appId: string;
  version: number;
  alias: string;
  /** The approval the page showed; null for none (`bindingApprovalSchema`). */
  approval: string | null;
}

/**
 * 1-click Admin Grant & Bind for a Brain resource: reuses or requests a
 * company-wide Brain read permission, grants it via `grantReviewed` if needed,
 * and approves the binding.
 */
export const connectBrainResource = async (
  session: BindingConnectSession,
  params: ConnectBrainParams
): Promise<{ permission: Permission; approval: BindingApproval }> => {
  const { appId, version, alias, approval } = params;
  await requireAsShown(session, params);
  const existing = await session.permissions.list({ type: "app", appId });
  let permission = findMatchingBrainPermission(existing);
  if (permission === undefined) {
    const binding = nextBindingName(alias, existing);
    permission = await session.permissions.request({
      subject: { type: "app", appId },
      object: { type: "platform" },
      actions: ["brain"],
      binding,
    });
  }
  if (permission.status !== "active") {
    permission = await grantReviewed(session.permissions, permission, version);
  }
  const approved = await session.bindingApprovals.approve(
    { type: "app", id: appId },
    {
      alias,
      target: { kind: "brain", permissionId: permission.id },
      reviewed: { version, approval },
    }
  );
  return { permission, approval: approved };
};

/** Parameters for 1-click non-admin builder access request on a connector. */
export interface RequestConnectorParams {
  appId: string;
  alias: string;
  contract: string;
  actions: readonly string[];
  connectionId: string;
}

/**
 * 1-click Non-Admin Builder request for a connector resource: creates a
 * permission request with the exact derived tool names unless one already exists.
 */
export const requestConnectorResource = async (
  session: BindingConnectSession,
  params: RequestConnectorParams
): Promise<{ permission: Permission; alreadyExists: boolean }> => {
  const { appId, alias, contract, actions, connectionId } = params;
  const parsed = parseConnectorContract(contract);
  if (parsed === null) {
    throw new Error(`Unsupported connector contract: ${contract}`);
  }
  const toolNames = toolNamesForContract(parsed, actions);
  if (toolNames.length === 0) {
    throw new Error(`No declared actions for ${alias}`);
  }
  const existing = await session.permissions.list({ type: "app", appId });
  const match = findMatchingConnectorPermission(
    existing,
    connectionId,
    toolNames
  );
  if (match !== undefined) {
    return { permission: match, alreadyExists: true };
  }
  const binding = nextBindingName(alias, existing);
  const permission = await session.permissions.request({
    subject: { type: "app", appId },
    object: { type: "connection", connectionId },
    actions: toolNames,
    binding,
  });
  return { permission, alreadyExists: false };
};

/**
 * 1-click Non-Admin Builder request for a Brain resource: requests company-wide
 * Brain read access unless one already exists.
 */
export const requestBrainResource = async (
  session: BindingConnectSession,
  params: { appId: string; alias: string }
): Promise<{ permission: Permission; alreadyExists: boolean }> => {
  const { appId, alias } = params;
  const existing = await session.permissions.list({ type: "app", appId });
  const match = findMatchingBrainPermission(existing);
  if (match !== undefined) {
    return { permission: match, alreadyExists: true };
  }
  const binding = nextBindingName(alias, existing);
  const permission = await session.permissions.request({
    subject: { type: "app", appId },
    object: { type: "platform" },
    actions: ["brain"],
    binding,
  });
  return { permission, alreadyExists: false };
};
