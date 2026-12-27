import { appErrors } from "@grasp-os/shared/apps";
import type {
  AppBindingsReview,
  BindingApproval,
  BindingApprovalInput,
  BindingSubject,
  DeclaredResource,
} from "@grasp-os/shared/binding-approvals";
import type { ListedConnection } from "@grasp-os/shared/connections";
import type { OfferedCatalog } from "@grasp-os/shared/connector-catalog";
import {
  appIdSchema,
  connectionIdSchema,
  permissionIdSchema,
  teamIdSchema,
} from "@grasp-os/shared/ids";
import type {
  GrantReview,
  Permission,
  PermissionRequest,
} from "@grasp-os/shared/permissions";
import { describe, expect, it } from "vite-plus/test";

import type { BindingConnectSession } from "./binding-connect.ts";
import {
  connectBrainResource,
  connectConnectorResource,
  connectorDisplay,
  eligibleConnections,
  isReadOnlyBrainResource,
  nextBindingName,
  parseConnectorContract,
  requestBrainResource,
  requestConnectorResource,
  toolNamesForContract,
} from "./binding-connect.ts";

type CatalogEntry = OfferedCatalog["entries"][number];

const connectionOf = (
  overrides: Partial<ListedConnection>
): ListedConnection => ({
  id: "connection-1",
  source: "native",
  provider: "google",
  name: "Google Workspace",
  scope: "shared",
  status: "active",
  ownerUserId: null,
  connectedBy: "user-admin",
  connectedByName: "Ada",
  accountName: "ruben@acme.test",
  createdAt: "2026-11-01T09:00:00.000Z",
  ...overrides,
});

const permissionOf = (overrides: Partial<Permission>): Permission => ({
  id: permissionIdSchema.parse("perm-1"),
  subject: { type: "app", appId: appIdSchema.parse("app-1") },
  object: {
    type: "connection",
    connectionId: connectionIdSchema.parse("connection-1"),
  },
  actions: ["gmail.users.messages.list"],
  binding: "MAIL",
  status: "active",
  requestedBy: "user-admin",
  requestedAt: "2026-11-01T09:00:00.000Z",
  grantedBy: "user-admin",
  grantedAt: "2026-11-01T09:00:00.000Z",
  revokedBy: null,
  revokedAt: null,
  requestedVia: null,
  chat: null,
  ...overrides,
});

/** The App's `mail`, lost to the approval `id`. */
const mailServedBy = (id: string): DeclaredResource => ({
  alias: "mail",
  kind: "connector",
  contract: "google-workspace.gmail.users.messages@1",
  actions: ["list", "get"],
  operations: [],
  maxOutputTokens: null,
  state: "grant_lost",
  approval: {
    id,
    subject: { type: "app", id: "app-1" },
    alias: "mail",
    kind: "connector",
    contractId: "google-workspace.gmail.users.messages@1",
    declarationHash: "hash",
    fingerprint: "fp",
    target: {
      kind: "connector",
      permissionId: permissionIdSchema.parse("perm-lost"),
      contract: "google-workspace.gmail.users.messages@1",
    },
    reviewedVersion: 1,
    status: "active",
    approvedBy: "user-admin",
    approvedAt: "2026-11-02T09:00:00.000Z",
    revokedBy: null,
    revokedAt: null,
    label: { connection: null, teams: null },
  },
});

const makeSession = (
  initialPermissions: Permission[] = [],
  approval: string | null = null
) => {
  const permissions = [...initialPermissions];
  const calls: {
    requests: PermissionRequest[];
    grants: { id: string; reviewed: GrantReview }[];
    approvals: { subject: BindingSubject; input: BindingApprovalInput }[];
  } = { requests: [], grants: [], approvals: [] };
  const session: BindingConnectSession = {
    permissions: {
      list: async () => await Promise.resolve([...permissions]),
      request: async (request: PermissionRequest): Promise<Permission> => {
        calls.requests.push(request);
        const created = permissionOf({
          id: permissionIdSchema.parse(`perm-${permissions.length + 1}`),
          object:
            request.object.type === "connection"
              ? {
                  type: "connection",
                  connectionId: connectionIdSchema.parse(
                    request.object.connectionId
                  ),
                }
              : { type: "platform" },
          actions: [...request.actions],
          binding: request.binding,
          status: "requested",
          grantedBy: null,
          grantedAt: null,
        });
        permissions.push(created);
        return await Promise.resolve(created);
      },
      grant: async (id: string, reviewed: GrantReview): Promise<Permission> => {
        calls.grants.push({ id, reviewed });
        const index = permissions.findIndex((each) => each.id === id);
        const existing = permissions[index];
        if (existing === undefined) {
          throw new Error(`Unknown permission ${id}`);
        }
        const active: Permission = {
          ...existing,
          status: "active",
          grantedBy: "user-admin",
          grantedAt: "2026-11-02T09:00:00.000Z",
        };
        permissions[index] = active;
        return await Promise.resolve(active);
      },
    },
    bindingApprovals: {
      // What the App's `mail` is served by now, if anything.
      review: async (app: string): Promise<AppBindingsReview> =>
        await Promise.resolve({
          app: appIdSchema.parse(app),
          version: 1,
          resources: approval === null ? [] : [mailServedBy(approval)],
          undeclared: [],
        }),
      approve: async (
        subject: BindingSubject,
        input: BindingApprovalInput
      ): Promise<BindingApproval> => {
        calls.approvals.push({ subject, input });
        return await Promise.resolve({
          id: "approval-1",
          subject,
          alias: input.alias,
          kind: input.target.kind,
          contractId:
            input.target.kind === "connector" ? input.target.contract : "brain",
          declarationHash: "hash",
          fingerprint: "fp",
          target: input.target,
          reviewedVersion: input.reviewed.version,
          status: "active",
          approvedBy: "user-admin",
          approvedAt: "2026-11-02T09:00:00.000Z",
          revokedBy: null,
          revokedAt: null,
        });
      },
    },
  };
  return { session, calls };
};

describe("parseConnectorContract and tool mapping", () => {
  it("parses Google Workspace and Microsoft 365 native contracts and prefixes actions with their family", () => {
    const google = parseConnectorContract(
      "google-workspace.gmail.users.messages@1"
    );
    const microsoft = parseConnectorContract("microsoft-365.mail.messages@1");

    expect(google).toStrictEqual({
      contract: "google-workspace.gmail.users.messages@1",
      source: "native",
      provider: "google",
      family: "gmail.users.messages",
      iconId: "google",
      label: "Google Workspace",
      integrationKey: "native:google",
    });
    expect(microsoft).toStrictEqual({
      contract: "microsoft-365.mail.messages@1",
      source: "native",
      provider: "microsoft",
      family: "mail.messages",
      iconId: "microsoft",
      label: "Microsoft 365",
      integrationKey: "native:microsoft",
    });
    expect(
      google === null
        ? []
        : toolNamesForContract(google, ["list", "get", "list"])
    ).toStrictEqual(["gmail.users.messages.list", "gmail.users.messages.get"]);
  });

  it("parses MCP connector and other native contracts", () => {
    const mcp = parseConnectorContract("connector.linear@1");
    const urlMcp = parseConnectorContract(
      "connector.mcp_779f118c28fe4d5abc44822751adce18@1"
    );
    const custom = parseConnectorContract("sample-crm.deals.followers@1");

    expect({
      mcp: mcp && {
        source: mcp.source,
        provider: mcp.provider,
        family: mcp.family,
        iconId: mcp.iconId,
        label: mcp.label,
        integrationKey: mcp.integrationKey,
        tools: toolNamesForContract(mcp, ["list_issues"]),
      },
      urlMcp: urlMcp && {
        source: urlMcp.source,
        provider: urlMcp.provider,
        label: urlMcp.label,
      },
      custom: custom && {
        source: custom.source,
        provider: custom.provider,
        family: custom.family,
        label: custom.label,
        tools: toolNamesForContract(custom, ["list"]),
      },
    }).toStrictEqual({
      mcp: {
        source: "connector",
        provider: "linear",
        family: null,
        iconId: "linear",
        label: "Linear",
        integrationKey: "connector:linear",
        tools: ["list_issues"],
      },
      urlMcp: {
        source: "connector",
        provider: "mcp_779f118c28fe4d5abc44822751adce18",
        label: "Connector",
      },
      custom: {
        source: "native",
        provider: "sample-crm",
        family: "deals.followers",
        label: "Sample Crm",
        tools: ["deals.followers.list"],
      },
    });
  });

  it("returns null for non-generated contract IDs", () => {
    expect([
      parseConnectorContract(null),
      parseConnectorContract("crm/contacts"),
      parseConnectorContract("ai"),
      parseConnectorContract("no-dot@1"),
    ]).toStrictEqual([null, null, null, null]);
  });

  it("resolves catalog name and logo over connection name and fallback label", () => {
    const parsed = parseConnectorContract("connector.hubspot@1");
    if (parsed === null) {
      throw new Error("Expected parsed contract");
    }
    const entry: CatalogEntry = {
      source: "connector",
      id: "hubspot",
      name: "HubSpot CRM",
      categories: [],
      toolCount: 5,
      logo: "/api/logos/hubspot.svg",
      group: "CRM",
      auth: "managed",
      offered: true,
    };

    expect(connectorDisplay(parsed, [entry])).toStrictEqual({
      label: "HubSpot CRM",
      logo: "/api/logos/hubspot.svg",
    });
    expect(
      connectorDisplay(parsed, null, [
        connectionOf({
          source: "connector",
          provider: "hubspot",
          name: "HubSpot",
        }),
      ])
    ).toStrictEqual({ label: "HubSpot", logo: null });
  });
});

describe("eligibleConnections and nextBindingName", () => {
  it("filters active connections for the provider and sorts shared before personal, newest first", () => {
    const parsed = parseConnectorContract(
      "google-workspace.gmail.users.messages@1"
    );
    if (parsed === null) {
      throw new Error("Expected parsed contract");
    }
    const connections = [
      connectionOf({
        id: "personal-new",
        scope: "personal",
        createdAt: "2026-11-05T09:00:00.000Z",
      }),
      connectionOf({
        id: "shared-old",
        scope: "shared",
        createdAt: "2026-11-01T09:00:00.000Z",
      }),
      connectionOf({
        id: "shared-new",
        scope: "shared",
        createdAt: "2026-11-04T09:00:00.000Z",
      }),
      connectionOf({ id: "lapsed", status: "needs_reauth" }),
      connectionOf({ id: "ms", provider: "microsoft" }),
    ];

    expect(
      eligibleConnections(parsed, connections).map(({ id }) => id)
    ).toStrictEqual(["shared-new", "shared-old", "personal-new"]);
  });

  it("derives valid non-colliding ALL_CAPS binding names avoiding reserved platform names", () => {
    expect(nextBindingName("mail", [])).toBe("MAIL");
    expect(
      nextBindingName("mail", [
        { binding: "MAIL", status: "active" },
        { binding: "MAIL_2", status: "requested" },
        { binding: "MAIL_3", status: "revoked" },
      ])
    ).toBe("MAIL_3");
    // "EMAIL" is a reserved platform binding name (`bindingNameSchema`).
    expect(nextBindingName("email", [])).toBe("EMAIL_2");
    expect(nextBindingName("123-inbox", [])).toBe("INBOX");
  });
});

describe("1-click admin connect and builder request flows", () => {
  it("requests, grants, and approves a connector binding in one flow when no permission exists", async () => {
    const { session, calls } = makeSession([], "approval-lost");
    await connectConnectorResource(session, {
      appId: "app-1",
      version: 2,
      alias: "mail",
      contract: "google-workspace.gmail.users.messages@1",
      actions: ["list", "get"],
      connectionId: "connection-1",
      approval: "approval-lost",
    });

    expect(calls).toStrictEqual({
      requests: [
        {
          subject: { type: "app", appId: "app-1" },
          object: { type: "connection", connectionId: "connection-1" },
          actions: ["gmail.users.messages.list", "gmail.users.messages.get"],
          binding: "MAIL",
        },
      ],
      grants: [{ id: "perm-1", reviewed: { version: 2 } }],
      approvals: [
        {
          subject: { type: "app", id: "app-1" },
          input: {
            alias: "mail",
            target: {
              kind: "connector",
              permissionId: "perm-1",
              contract: "google-workspace.gmail.users.messages@1",
            },
            // Only over the one the page showed, never over a newer.
            reviewed: { version: 2, approval: "approval-lost" },
          },
        },
      ],
    });
  });

  it("reuses an existing active permission without requesting or granting again", async () => {
    const active = permissionOf({
      id: permissionIdSchema.parse("perm-existing"),
      actions: [
        "gmail.users.messages.list",
        "gmail.users.messages.get",
        "gmail.users.messages.send",
      ],
      status: "active",
    });
    const { session, calls } = makeSession([active]);
    await connectConnectorResource(session, {
      appId: "app-1",
      version: 1,
      alias: "mail",
      contract: "google-workspace.gmail.users.messages@1",
      actions: ["list", "get"],
      connectionId: "connection-1",
      approval: null,
    });

    expect(calls.requests).toStrictEqual([]);
    expect(calls.grants).toStrictEqual([]);
    expect(calls.approvals).toHaveLength(1);
    expect(calls.approvals[0]?.input.target).toStrictEqual({
      kind: "connector",
      permissionId: "perm-existing",
      contract: "google-workspace.gmail.users.messages@1",
    });
  });

  it("grants an existing requested permission when its tools match exactly, and requests a fresh permission instead of granting a wider requested superset", async () => {
    const exactRequested = permissionOf({
      id: permissionIdSchema.parse("perm-exact"),
      actions: ["gmail.users.messages.list"],
      status: "requested",
    });
    const exactRun = makeSession([exactRequested]);
    await connectConnectorResource(exactRun.session, {
      appId: "app-1",
      version: 3,
      alias: "mail",
      contract: "google-workspace.gmail.users.messages@1",
      actions: ["list"],
      connectionId: "connection-1",
      approval: null,
    });

    const widerRequested = permissionOf({
      id: permissionIdSchema.parse("perm-wider"),
      actions: ["gmail.users.messages.list", "gmail.users.messages.send"],
      status: "requested",
      binding: "MAIL",
    });
    const widerRun = makeSession([widerRequested]);
    await connectConnectorResource(widerRun.session, {
      appId: "app-1",
      version: 3,
      alias: "mail",
      contract: "google-workspace.gmail.users.messages@1",
      actions: ["list"],
      connectionId: "connection-1",
      approval: null,
    });

    expect({
      exactRequests: exactRun.calls.requests,
      exactGrants: exactRun.calls.grants,
      widerRequests: widerRun.calls.requests,
      widerGrants: widerRun.calls.grants,
    }).toStrictEqual({
      exactRequests: [],
      exactGrants: [{ id: "perm-exact", reviewed: { version: 3 } }],
      widerRequests: [
        {
          subject: { type: "app", appId: "app-1" },
          object: { type: "connection", connectionId: "connection-1" },
          actions: ["gmail.users.messages.list"],
          binding: "MAIL_2",
        },
      ],
      widerGrants: [{ id: "perm-2", reviewed: { version: 3 } }],
    });
  });

  it("ignores team-scoped Brain grants when connecting company-wide Brain access and distinguishes read-only Brain declarations", async () => {
    const teamScoped = permissionOf({
      id: permissionIdSchema.parse("perm-team-brain"),
      object: { type: "platform", teams: [teamIdSchema.parse("team-hr")] },
      actions: ["brain"],
      binding: "BRAIN",
      status: "active",
    });
    const { session, calls } = makeSession([teamScoped]);
    await connectBrainResource(session, {
      appId: "app-1",
      version: 1,
      alias: "brain",
      approval: null,
    });

    expect({
      requests: calls.requests,
      grants: calls.grants,
      readOnlyRecall: isReadOnlyBrainResource({
        kind: "brain",
        operations: ["recall"],
      }),
      writeRemember: isReadOnlyBrainResource({
        kind: "brain",
        operations: ["recall", "remember"],
      }),
      writeForget: isReadOnlyBrainResource({
        kind: "brain",
        operations: ["forget"],
      }),
    }).toStrictEqual({
      requests: [
        {
          subject: { type: "app", appId: "app-1" },
          object: { type: "platform" },
          actions: ["brain"],
          binding: "BRAIN_2",
        },
      ],
      grants: [{ id: "perm-2", reviewed: { version: 1 } }],
      readOnlyRecall: true,
      writeRemember: false,
      writeForget: false,
    });
  });

  it("translates app.conflict during grant into plain words via grantReviewed", async () => {
    const { session } = makeSession();
    session.permissions.grant = async () =>
      await Promise.reject(appErrors.create("app.conflict"));

    await expect(
      connectConnectorResource(session, {
        appId: "app-1",
        version: 1,
        alias: "mail",
        contract: "google-workspace.gmail.users.messages@1",
        actions: ["list"],
        connectionId: "connection-1",
        approval: null,
      })
    ).rejects.toThrow("Another version of this App was published");
  });

  it("grants nothing once another than the shown approval serves the binding", async () => {
    const { session, calls } = makeSession([], "approval-newer");

    await expect(
      connectConnectorResource(session, {
        appId: "app-1",
        version: 1,
        alias: "mail",
        contract: "google-workspace.gmail.users.messages@1",
        actions: ["list"],
        connectionId: "connection-1",
        approval: null,
      })
    ).rejects.toThrow("Someone else changed this at the same time.");
    expect(calls).toStrictEqual({ requests: [], grants: [], approvals: [] });
  });

  it("connects a Brain resource in one flow", async () => {
    const { session, calls } = makeSession();
    await connectBrainResource(session, {
      appId: "app-1",
      version: 1,
      alias: "brain",
      approval: null,
    });

    expect(calls).toStrictEqual({
      requests: [
        {
          subject: { type: "app", appId: "app-1" },
          object: { type: "platform" },
          actions: ["brain"],
          binding: "BRAIN",
        },
      ],
      grants: [{ id: "perm-1", reviewed: { version: 1 } }],
      approvals: [
        {
          subject: { type: "app", id: "app-1" },
          input: {
            alias: "brain",
            target: { kind: "brain", permissionId: "perm-1" },
            reviewed: { version: 1, approval: null },
          },
        },
      ],
    });
  });

  it("creates a non-admin builder request with derived tools and avoids duplicates", async () => {
    const { session, calls } = makeSession();
    const first = await requestConnectorResource(session, {
      appId: "app-1",
      alias: "mail",
      contract: "google-workspace.gmail.users.messages@1",
      actions: ["list", "get"],
      connectionId: "connection-1",
    });
    const second = await requestConnectorResource(session, {
      appId: "app-1",
      alias: "mail",
      contract: "google-workspace.gmail.users.messages@1",
      actions: ["list", "get"],
      connectionId: "connection-1",
    });

    expect({
      firstExists: first.alreadyExists,
      secondExists: second.alreadyExists,
      requests: calls.requests.length,
      grants: calls.grants,
      approvals: calls.approvals,
    }).toStrictEqual({
      firstExists: false,
      secondExists: true,
      requests: 1,
      grants: [],
      approvals: [],
    });
  });

  it("creates a non-admin builder Brain request and avoids duplicates", async () => {
    const { session, calls } = makeSession();
    const first = await requestBrainResource(session, {
      appId: "app-1",
      alias: "brain",
    });
    const second = await requestBrainResource(session, {
      appId: "app-1",
      alias: "brain",
    });

    expect({
      firstExists: first.alreadyExists,
      secondExists: second.alreadyExists,
      requests: calls.requests,
    }).toStrictEqual({
      firstExists: false,
      secondExists: true,
      requests: [
        {
          subject: { type: "app", appId: "app-1" },
          object: { type: "platform" },
          actions: ["brain"],
          binding: "BRAIN",
        },
      ],
    });
  });
});
