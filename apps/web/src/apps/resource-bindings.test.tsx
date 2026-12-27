// @vitest-environment happy-dom
import type {
  AppBindingApproval,
  BindingApprovalInput,
  BindingSubject,
  DeclaredResource,
  PendingBindings,
} from "@grasp-os/shared/binding-approvals";
import type { ListedConnection } from "@grasp-os/shared/connections";
import {
  appIdSchema,
  connectionIdSchema,
  permissionIdSchema,
} from "@grasp-os/shared/ids";
import type {
  GrantReview,
  Permission,
  PermissionRequest,
} from "@grasp-os/shared/permissions";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ResourceBindings } from "./resource-bindings.tsx";
import type { ResourcesPage } from "./resource-bindings.tsx";

// An App's declared resources in its settings, as an admin approves and
// revokes them and its builder reads them, against core's
// `bindingApprovals` faked at the session: what each approval and revoke
// sends, and the page as core reviews it after. Who may approve and
// revoke, and what a request does with an approval, are core's tests
// (apps/core/test/resource-bindings.test.ts); what waits is offered to
// admins alone (resource-bindings-review.test.ts).

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const app = "app-1";
const subject = { type: "app", id: app } as const;
const model = "mistral/mistral-large-2512";

/** The approval of `ai` to the model, as core lists it. */
const bound: AppBindingApproval = {
  id: "binding-1",
  subject,
  alias: "ai",
  kind: "model",
  target: { kind: "model", model },
  contractId: "ai",
  declarationHash: "h",
  fingerprint: "f",
  reviewedVersion: 1,
  status: "active",
  approvedBy: "admin-1",
  approvedAt: "2026-11-27T09:00:00.000Z",
  revokedBy: null,
  revokedAt: null,
};

/** The App's `ai`, approved or not. */
const aiOf = (approval: AppBindingApproval | null): DeclaredResource => ({
  alias: "ai",
  kind: "model",
  contract: null,
  actions: [],
  operations: [],
  maxOutputTokens: 200,
  state: approval === null ? "unbound" : "served",
  approval:
    approval === null
      ? null
      : { ...approval, label: { connection: null, teams: null } },
});

/** The App's live version while its `ai` waits, as core offers it to an admin. */
const waiting: PendingBindings = {
  subject: { ...subject, name: "Orders" },
  version: 1,
  bindings: [
    {
      alias: "ai",
      kind: "model",
      contractId: "ai",
      offered: [{ target: { kind: "model", model }, label: model }],
    },
  ],
};

const hr = "team-hr";
const finance = "team-finance";

/** The App's `brain`, approved to its grant that reads HR's too. */
const brain: DeclaredResource = {
  alias: "brain",
  kind: "brain",
  contract: null,
  actions: [],
  operations: ["recall"],
  maxOutputTokens: null,
  state: "served",
  approval: {
    ...bound,
    id: "binding-brain",
    alias: "brain",
    kind: "brain",
    target: {
      kind: "brain",
      permissionId: permissionIdSchema.parse("permission-hr"),
    },
    label: { connection: null, teams: [hr] },
  },
};

/** What the page asked core: an approval, or "revoke <ID>". */
type Asked = { subject: BindingSubject; input: BindingApprovalInput } | string;

/** The section for an admin (`admin`) or the App's builder: what core was asked to do. */
const shown = async (
  admin: boolean,
  first: AppBindingApproval | null,
  others: DeclaredResource[] = []
): Promise<Asked[]> => {
  const asked: Asked[] = [];
  let approval = first;
  const session = {
    bindingApprovals: {
      approve: async (
        to: BindingSubject,
        input: BindingApprovalInput
      ): Promise<AppBindingApproval> => {
        asked.push({ subject: to, input });
        approval = bound;
        return await Promise.resolve(bound);
      },
      revoke: async (
        _of: BindingSubject,
        id: string
      ): Promise<AppBindingApproval> => {
        asked.push(`revoke ${id}`);
        approval = null;
        return await Promise.resolve({
          ...bound,
          status: "revoked",
          revokedBy: "admin-1",
          revokedAt: "2026-11-27T10:00:00.000Z",
        });
      },
    },
  };
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const page = createRootRoute({
    // Core's review, read again after each change.
    loader: (): ResourcesPage => ({
      review: {
        app,
        version: 1,
        resources: [aiOf(approval), ...others],
        undeclared: [],
      },
      pending: admin && approval === null ? [waiting] : [],
      teams: new Map([
        [hr, "HR"],
        [finance, "Finance"],
      ]),
    }),
    component: () => (
      <ResourceBindings decides={admin} page={page.useLoaderData()} />
    ),
  });
  const router = createRouter({
    routeTree: page,
    history: createMemoryHistory(),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  return asked;
};

/** What the `ai` resource's part says. */
const said = (): string =>
  document.querySelector('[aria-label="Resources"]')?.textContent ?? "";

/** The section's buttons that act on its resources, by their names or words. */
const buttons = (): string[] =>
  [...document.querySelectorAll('[aria-label="Resources"] button')]
    .map((each) => each.getAttribute("aria-label") ?? each.textContent.trim())
    .filter((name) => name !== "More about this section");

/** Presses the button named, or saying, `name`, in `within`. */
const press = async (name: string, within: ParentNode = document) => {
  await act(async () => {
    [...within.querySelectorAll("button")]
      .find(
        (each) =>
          each.getAttribute("aria-label") === name ||
          each.textContent.trim() === name
      )
      ?.click();
    await Promise.resolve();
  });
};

const unboundAdmin = "Connect this before this app can use it.";
const unboundViewer = "This app can't use this until access is approved.";

const googleConnection = (
  id: string,
  accountName: string,
  scope: ListedConnection["scope"] = "shared"
): ListedConnection => ({
  id,
  source: "native",
  provider: "google",
  name: "Google Workspace",
  scope,
  status: "active",
  ownerUserId: scope === "personal" ? "user-1" : null,
  connectedBy: "admin-1",
  connectedByName: "Ada",
  accountName,
  createdAt: "2026-11-27T09:00:00.000Z",
});

const mailResource: DeclaredResource = {
  alias: "mail",
  kind: "connector",
  contract: "google-workspace.gmail.users.messages@1",
  actions: ["list", "get"],
  operations: [],
  maxOutputTokens: null,
  state: "unbound",
  approval: null,
};

const pendingMail: PendingBindings = {
  subject: { ...subject, name: "Top 5 Emails" },
  version: 1,
  bindings: [
    {
      alias: "mail",
      kind: "connector",
      contractId: "google-workspace.gmail.users.messages@1",
      offered: [],
    },
  ],
};

/** Renders ResourceBindings with full permissions + bindingApprovals fake session. */
const shownConnector = async ({
  decides,
  builds = false,
  connections,
  pending = [],
}: {
  decides: boolean;
  builds?: boolean;
  connections: ListedConnection[];
  pending?: PendingBindings[];
}) => {
  const recorded: {
    requests: PermissionRequest[];
    grants: { id: string; reviewed: GrantReview }[];
    approvals: { subject: BindingSubject; input: BindingApprovalInput }[];
  } = { requests: [], grants: [], approvals: [] };
  const permissions: Permission[] = [];
  let connected = false;
  const reviewNow = (): ResourcesPage["review"] => ({
    app,
    version: 1,
    resources: [
      connected
        ? {
            ...mailResource,
            state: "served",
            approval: {
              ...bound,
              id: "binding-mail",
              alias: "mail",
              kind: "connector",
              target: {
                kind: "connector",
                permissionId: permissionIdSchema.parse("perm-1"),
                contract: "google-workspace.gmail.users.messages@1",
              },
              label: {
                connection: {
                  name: "Google Workspace",
                  account: connections[0]?.accountName ?? null,
                },
                teams: null,
              },
            },
          }
        : mailResource,
    ],
    undeclared: [],
  });
  const session = {
    permissions: {
      list: async () => await Promise.resolve([...permissions]),
      request: async (request: PermissionRequest): Promise<Permission> => {
        recorded.requests.push(request);
        const created: Permission = {
          id: permissionIdSchema.parse(`perm-${permissions.length + 1}`),
          subject: { type: "app", appId: appIdSchema.parse(app) },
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
          requestedBy: "user-1",
          requestedAt: "2026-11-27T09:00:00.000Z",
          grantedBy: null,
          grantedAt: null,
          revokedBy: null,
          revokedAt: null,
          requestedVia: null,
          chat: null,
        };
        permissions.push(created);
        return await Promise.resolve(created);
      },
      grant: async (id: string, reviewed: GrantReview): Promise<Permission> => {
        recorded.grants.push({ id, reviewed });
        const found = permissions.find((each) => each.id === id);
        if (found === undefined) {
          throw new Error(`Missing permission ${id}`);
        }
        found.status = "active";
        return await Promise.resolve(found);
      },
    },
    bindingApprovals: {
      review: async () => await Promise.resolve(reviewNow()),
      approve: async (
        to: BindingSubject,
        input: BindingApprovalInput
      ): Promise<AppBindingApproval> => {
        recorded.approvals.push({ subject: to, input });
        connected = true;
        return await Promise.resolve({
          ...bound,
          id: "binding-mail",
          alias: input.alias,
          kind: "connector",
          target:
            input.target.kind === "connector"
              ? input.target
              : {
                  kind: "connector",
                  permissionId: permissionIdSchema.parse("perm-1"),
                  contract: "google-workspace.gmail.users.messages@1",
                },
        });
      },
      revoke: async () => await Promise.resolve(bound),
    },
  };
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const page = createRootRoute({
    loader: (): ResourcesPage => ({
      review: reviewNow(),
      pending: connected ? [] : pending,
      teams: new Map(),
      connections,
      catalog: null,
    }),
    component: () => (
      <ResourceBindings
        builds={builds}
        decides={decides}
        page={page.useLoaderData()}
      />
    ),
  });
  const router = createRouter({
    routeTree: page,
    history: createMemoryHistory(),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  return recorded;
};

describe("an App's declared resources", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("are approved by an admin, for the version reviewed, from what waits, and revoked only once confirmed", async () => {
    const asked = await shown(true, null);
    const before = {
      unbound: said().includes(unboundAdmin),
      mentionsAdmin: said().includes("until an admin connects"),
      waiting: said().includes("Waiting for your approval"),
    };
    await press("Approve permission for ai");
    const afterApproving = {
      bound: said().includes("Bound to"),
      unbound: said().includes(unboundAdmin),
      waiting: said().includes("Waiting for your approval"),
    };
    await press("Revoke the binding of ai");
    const confirming = asked.length;
    await press(
      "Revoke",
      document.querySelector('[role="alertdialog"]') ?? document
    );

    expect({
      before,
      afterApproving,
      confirming,
      asked,
      after: {
        unbound: said().includes(unboundAdmin),
        bound: said().includes("Bound to"),
      },
    }).toStrictEqual({
      before: { unbound: true, mentionsAdmin: false, waiting: true },
      afterApproving: { bound: true, unbound: false, waiting: false },
      // Asked first: nothing revoked until the admin confirms.
      confirming: 1,
      asked: [
        {
          subject,
          input: {
            alias: "ai",
            target: { kind: "model", model },
            reviewed: { version: 1, approval: null },
          },
        },
        "revoke binding-1",
      ],
      after: { unbound: true, bound: false },
    });
  });

  it("lets an admin grant & connect an unbound connector in one click when one eligible account is active", async () => {
    const recorded = await shownConnector({
      decides: true,
      connections: [googleConnection("conn-1", "ruben@acme.test")],
      pending: [pendingMail],
    });

    expect(
      document.querySelector(
        '[aria-label="Resources"] img[src*="/connectors/google-workspace/logo.png"]'
      )
    ).not.toBeNull();
    expect(said()).toContain("Google Workspace");
    expect(said()).not.toContain("Nothing this App has access to");

    await press("Connect ruben@acme.test");

    expect(recorded).toStrictEqual({
      requests: [
        {
          subject: { type: "app", appId: app },
          object: { type: "connection", connectionId: "conn-1" },
          actions: ["gmail.users.messages.list", "gmail.users.messages.get"],
          binding: "MAIL",
        },
      ],
      grants: [{ id: "perm-1", reviewed: { version: 1 } }],
      approvals: [
        {
          subject,
          input: {
            alias: "mail",
            target: {
              kind: "connector",
              permissionId: "perm-1",
              contract: "google-workspace.gmail.users.messages@1",
            },
            reviewed: { version: 1, approval: null },
          },
        },
      ],
    });
    expect(said()).toContain("Bound to");
  });

  it("offers an account picker for an admin when two eligible connections exist, and a Connectors link when none exist", async () => {
    const recorded = await shownConnector({
      decides: true,
      connections: [
        googleConnection("conn-shared", "team@acme.test", "shared"),
        googleConnection("conn-personal", "ruben@acme.test", "personal"),
      ],
      pending: [pendingMail],
    });

    await press("Choose a Google Workspace account");
    const option = [...document.querySelectorAll('[role="option"]')].find(
      (each) => each.textContent?.includes("ruben@acme.test")
    );
    await act(async () => {
      if (option instanceof HTMLElement) {
        option.click();
      }
      await Promise.resolve();
    });
    // Personal connection scope warning is disclosed plainly once selected.
    const personalDisclosed = said().includes(
      "Personal connection — works only for you."
    );
    await press("Connect");

    expect({
      personalDisclosed,
      object: recorded.requests[0]?.object,
    }).toStrictEqual({
      personalDisclosed: true,
      object: {
        type: "connection",
        connectionId: "conn-personal",
      },
    });

    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();

    await shownConnector({
      decides: true,
      connections: [
        googleConnection("conn-only-personal", "me@acme.test", "personal"),
      ],
      pending: [pendingMail],
    });
    expect(said()).toContain("Personal connection — works only for you.");

    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();

    await shownConnector({
      decides: true,
      connections: [],
      pending: [pendingMail],
    });
    const link = document.querySelector(
      '[aria-label="Resources"] a[href="/connectors/native%3Agoogle"]'
    );
    expect(link?.textContent?.trim()).toBe("Connect Google Workspace");
  });

  it("lets a non-admin builder request access in one click with exact derived tools and actor-free alert wording", async () => {
    const recorded = await shownConnector({
      decides: false,
      builds: true,
      connections: [googleConnection("conn-1", "ruben@acme.test")],
    });

    expect(said()).toContain(unboundViewer);
    expect(said()).not.toContain("until an admin connects");

    await press("Request access");

    expect(recorded.requests).toStrictEqual([
      {
        subject: { type: "app", appId: app },
        object: { type: "connection", connectionId: "conn-1" },
        actions: ["gmail.users.messages.list", "gmail.users.messages.get"],
        binding: "MAIL",
      },
    ]);
    expect(recorded.grants).toStrictEqual([]);
    expect(recorded.approvals).toStrictEqual([]);
  });

  it("name a Brain grant approved by its teams' names, never by its ID", async () => {
    await shown(true, bound, [brain]);

    expect({
      bound: said().includes("Bound toThe company's Brain and HR"),
      // Never as "Permission <ID>", which says nothing of what it reads.
      ids: said().includes("Permission permission-"),
    }).toStrictEqual({ bound: true, ids: false });
  });

  it("show the App's builder how each is bound, with nothing to approve or revoke", async () => {
    await shown(false, bound);

    expect({
      bound: said().includes("Bound to"),
      buttons: buttons(),
      forms: document.querySelectorAll('[aria-label="Resources"] form').length,
    }).toStrictEqual({ bound: true, buttons: [], forms: 0 });
  });
});
