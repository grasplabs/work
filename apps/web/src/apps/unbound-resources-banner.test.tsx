// @vitest-environment happy-dom
import type { ViewedApp } from "@grasp-os/shared/apps";
import type {
  AppBindingsReview,
  BindingApproval,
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
import type { Identity } from "@grasp-os/shared/rpc";
import { Toaster } from "@grasp-os/ui/components/toast";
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
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { UnboundResourcesBanner } from "./unbound-resources-banner.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const appId = appIdSchema.parse("app-mail");

const appOf = (overrides: Partial<ViewedApp> = {}): ViewedApp => ({
  id: appId,
  name: "Top 5 Emails to Answer",
  description: "",
  owner: "user-1",
  responsible: "user-1",
  audience: null,
  process: null,
  blueprint: null,
  currentVersion: 1,
  liveLabel: "26.12.1",
  archived: false,
  link: null,
  createdAt: "2026-12-01T09:00:00.000Z",
  role: "builder",
  ...overrides,
});

const identityOf = (role: Identity["role"]): Identity => ({
  userId: "user-1",
  email: "ruben@acme.test",
  name: "Ruben",
  role,
  teams: [],
  staff: false,
  expiresAt: "2026-12-31T09:00:00.000Z",
});

const googleConnection: ListedConnection = {
  id: "connection-google",
  source: "native",
  provider: "google",
  name: "Google Workspace",
  scope: "shared",
  status: "active",
  ownerUserId: null,
  connectedBy: "user-1",
  connectedByName: "Ruben",
  accountName: "ruben@acme.test",
  createdAt: "2026-12-01T09:00:00.000Z",
};

const unboundMail: DeclaredResource = {
  alias: "mail",
  kind: "connector",
  contract: "google-workspace.gmail.users.messages@1",
  actions: ["list", "get"],
  operations: [],
  maxOutputTokens: null,
  state: "unbound",
  approval: null,
};

let root: Root | undefined;

const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

const openBanner = async ({
  app = appOf(),
  identity = identityOf("admin"),
  resources = [unboundMail],
  connections = [googleConnection],
  pending = [],
  failReview = false,
  within = "page",
}: {
  app?: ViewedApp;
  identity?: Identity;
  resources?: DeclaredResource[];
  connections?: ListedConnection[];
  pending?: PendingBindings[];
  failReview?: boolean;
  within?: "workspace" | "page";
} = {}) => {
  let currentResources = [...resources];
  const calls: {
    reviewCount: number;
    requests: PermissionRequest[];
    grants: { id: string; reviewed: GrantReview }[];
    approvals: { subject: BindingSubject; input: BindingApprovalInput }[];
    reloaded: number;
  } = {
    reviewCount: 0,
    requests: [],
    grants: [],
    approvals: [],
    reloaded: 0,
  };
  const permissions: Permission[] = [];
  const session = {
    connections: {
      list: async () => await Promise.resolve(connections),
      catalog: async () => await Promise.resolve({ entries: [] }),
    },
    permissions: {
      list: async () => await Promise.resolve([...permissions]),
      request: async (request: PermissionRequest): Promise<Permission> => {
        calls.requests.push(request);
        const created: Permission = {
          id: permissionIdSchema.parse(`perm-${permissions.length + 1}`),
          subject: { type: "app", appId },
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
          requestedBy: identity.userId,
          requestedAt: "2026-12-02T09:00:00.000Z",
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
        calls.grants.push({ id, reviewed });
        const found = permissions.find((each) => each.id === id);
        if (found === undefined) {
          throw new Error(`Missing permission ${id}`);
        }
        found.status = "active";
        return await Promise.resolve(found);
      },
    },
    bindingApprovals: {
      review: async (): Promise<AppBindingsReview> => {
        calls.reviewCount += 1;
        if (failReview) {
          throw new Error("boom");
        }
        return await Promise.resolve({
          app: app.id,
          version: app.currentVersion,
          resources: currentResources,
          undeclared: [],
        });
      },
      pendingOf: async (): Promise<PendingBindings[]> =>
        await Promise.resolve(pending),
      approve: async (
        subject: BindingSubject,
        input: BindingApprovalInput
      ): Promise<BindingApproval> => {
        calls.approvals.push({ subject, input });
        currentResources = currentResources.map((each) =>
          each.alias === input.alias ? { ...each, state: "served" } : each
        );
        return await Promise.resolve({
          id: "approval-1",
          subject,
          alias: input.alias,
          kind: input.target.kind,
          contractId:
            input.target.kind === "connector" ? input.target.contract : "ai",
          declarationHash: "h",
          fingerprint: "f",
          target: input.target,
          reviewedVersion: input.reviewed.version,
          status: "active",
          approvedBy: identity.userId,
          approvedAt: "2026-12-02T09:00:00.000Z",
          revokedBy: null,
          revokedAt: null,
        });
      },
    },
  };
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <Toaster />
        <UnboundResourcesBanner
          app={app}
          identity={identity}
          onConnected={() => {
            calls.reloaded += 1;
          }}
          within={within}
        />
      </>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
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
  await settled();
  return calls;
};

describe(UnboundResourcesBanner, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("lets an admin grant, bind, and reload the frame in one click when one eligible connection exists", async () => {
    const calls = await openBanner();

    const bannerText = document.body.textContent ?? "";
    const connectButton = [...document.querySelectorAll("button")].find(
      (each) => each.textContent?.trim() === "Connect Google Workspace"
    );

    await act(async () => {
      connectButton?.click();
      await Promise.resolve();
    });
    await settled();
    await vi.waitFor(() => {
      expect(calls.reloaded).toBe(1);
    });

    expect({
      bannerText: bannerText.includes(
        "This app needs access to Google Workspace before it can run."
      ),
      actions: calls.requests[0]?.actions,
      grants: calls.grants,
      approvals: calls.approvals.length,
      cleared: document.querySelector('[role="alert"]') === null,
    }).toStrictEqual({
      bannerText: true,
      actions: ["gmail.users.messages.list", "gmail.users.messages.get"],
      grants: [{ id: "perm-1", reviewed: { version: 1 } }],
      approvals: 1,
      cleared: true,
    });
  });

  it("renders no banner for unchecked resources and shows only Review access for contract_changed", async () => {
    await openBanner({
      resources: [{ ...unboundMail, state: "unchecked" }],
    });
    const uncheckedAlert = document.querySelector('[role="alert"]');

    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();

    const calls = await openBanner({
      resources: [{ ...unboundMail, state: "contract_changed" }],
    });
    const buttons = [...document.querySelectorAll("button")].map((each) =>
      each.textContent?.trim()
    );
    const links = [...document.querySelectorAll("a")].map((each) =>
      each.textContent?.trim()
    );

    expect({
      uncheckedAlert,
      text: document.body.textContent?.includes(
        "Access to Google Workspace needs review after an update before this app can use it."
      ),
      buttons,
      links,
      approvals: calls.approvals,
    }).toStrictEqual({
      uncheckedAlert: null,
      text: true,
      buttons: [],
      links: ["Review access"],
      approvals: [],
    });
  });

  it("never silently binds a single personal connection from the banner, sending the admin to Review access", async () => {
    await openBanner({
      connections: [{ ...googleConnection, scope: "personal" }],
    });
    const buttons = [...document.querySelectorAll("button")].map((each) =>
      each.textContent?.trim()
    );
    const links = [...document.querySelectorAll("a")].map((each) =>
      each.textContent?.trim()
    );

    expect({ buttons, links }).toStrictEqual({
      buttons: [],
      links: ["Review access"],
    });
  });

  it("offers one-click Connect the Brain only for read-only Brain declarations, never for writes", async () => {
    const brainRead: DeclaredResource = {
      alias: "brain",
      kind: "brain",
      contract: null,
      actions: [],
      operations: ["recall"],
      maxOutputTokens: null,
      state: "unbound",
      approval: null,
    };
    const brainWrite: DeclaredResource = {
      ...brainRead,
      operations: ["recall", "remember"],
    };

    await openBanner({ resources: [brainWrite] });
    const writeButtons = [...document.querySelectorAll("button")].map((each) =>
      each.textContent?.trim()
    );
    const writeLinks = [...document.querySelectorAll("a")].map((each) =>
      each.textContent?.trim()
    );

    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();

    await openBanner({ resources: [brainRead] });
    const readButtons = [...document.querySelectorAll("button")].map((each) =>
      each.textContent?.trim()
    );

    expect({ writeButtons, writeLinks, readButtons }).toStrictEqual({
      writeButtons: [],
      writeLinks: ["Review access"],
      readButtons: ["Connect the Brain"],
    });
  });

  it("links an admin straight to the provider's Connectors page when no active connection exists", async () => {
    await openBanner({ connections: [] });
    const links = [...document.querySelectorAll("a")].map((each) => ({
      text: each.textContent?.trim(),
      href: each.getAttribute("href"),
    }));

    expect(links).toStrictEqual([
      { text: "Connect Google Workspace", href: "/connectors/native%3Agoogle" },
      {
        text: "Review access",
        href: `/apps/${appId}/settings?section=connections`,
      },
    ]);
  });

  it("links a non-admin builder to Connections and lets them request access in one click", async () => {
    const calls = await openBanner({
      identity: identityOf("builder"),
      within: "workspace",
    });
    const requestButton = [...document.querySelectorAll("button")].find(
      (each) => each.textContent?.trim() === "Request access"
    );

    await act(async () => {
      requestButton?.click();
      await Promise.resolve();
    });
    await settled();

    const openLink = [...document.querySelectorAll("a")].find(
      (each) => each.textContent?.trim() === "Open Connections"
    );
    expect({
      requests: calls.requests.length,
      grants: calls.grants,
      approvals: calls.approvals,
      reloaded: calls.reloaded,
      linksToConnections:
        openLink?.getAttribute("href")?.includes("section=connections") ??
        false,
    }).toStrictEqual({
      requests: 1,
      grants: [],
      approvals: [],
      reloaded: 0,
      linksToConnections: true,
    });
  });

  it("renders nothing and skips review for a regular viewer who neither builds nor administers", async () => {
    const calls = await openBanner({
      app: appOf({ role: "user" }),
      identity: identityOf("user"),
    });

    expect(calls.reviewCount).toBe(0);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("stays silent and non-fatal if bindingApprovals.review fails", async () => {
    const calls = await openBanner({ failReview: true });

    expect(calls.reviewCount).toBe(1);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
});
