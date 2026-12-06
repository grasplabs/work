// @vitest-environment happy-dom
import type {
  BindingApproval,
  DeclaredResource,
  ResourceBinding,
} from "@grasp-os/shared/resource-bindings";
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

// An App's declared resources in its settings, as an admin binds and
// revokes them and its builder reads them, against core's
// `resourceBindings` faked at the session: what each approval and revoke
// sends, and the page as core reviews it after. Who may approve and
// revoke, and what a request does with a binding, are core's tests
// (apps/core/test/resource-bindings.test.ts); the review offers choices
// to admins alone (resource-bindings-review.test.ts).

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const app = "app-1";
const model = "mistral/mistral-large-2512";

/** The binding of `ai` to the model, as core lists it. */
const bound: ResourceBinding = {
  id: "binding-1",
  appId: app,
  alias: "ai",
  kind: "model",
  target: { kind: "model", model },
  contractId: "ai",
  fingerprint: "f",
  declarationHash: "h",
  reviewedVersion: 1,
  status: "active",
  approvedBy: "admin-1",
  approvedAt: "2026-11-27T09:00:00.000Z",
  revokedBy: null,
  revokedAt: null,
};

/** The App's `ai`, bound or not, with the choices of an admin (`admin`) or none. */
const aiOf = (
  binding: ResourceBinding | null,
  admin: boolean
): DeclaredResource => ({
  alias: "ai",
  kind: "model",
  contract: null,
  actions: [],
  operations: [],
  maxOutputTokens: 200,
  state: binding === null ? "unbound" : "served",
  binding:
    binding === null ? null : { ...binding, label: { connection: null } },
  choices: admin ? { truncated: false, kind: "model", models: [model] } : null,
});

/** The section for an admin (`admin`) or the App's builder: what core was asked to do. */
const shown = async (
  admin: boolean,
  first: ResourceBinding | null
): Promise<(BindingApproval | string)[]> => {
  const asked: (BindingApproval | string)[] = [];
  let binding = first;
  const session = {
    resourceBindings: {
      approve: async (approval: BindingApproval) => {
        asked.push(approval);
        binding = bound;
        return await Promise.resolve(bound);
      },
      revoke: async (id: string): Promise<ResourceBinding> => {
        asked.push(`revoke ${id}`);
        binding = null;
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
        resources: [aiOf(binding, admin)],
        undeclared: [],
        truncated: false,
      },
      connections: [],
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

const unbound = "The App can't use this until an admin connects it.";

describe("an App's declared resources", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("are bound by an admin to a model, for the version reviewed, and revoked only once confirmed", async () => {
    const asked = await shown(true, null);
    const before = { unbound: said().includes(unbound) };
    await press("Bind ai");
    const afterBind = {
      bound: said().includes("Bound to"),
      unbound: said().includes(unbound),
      replace: buttons().includes("Replace the binding of ai"),
    };
    await press("Revoke the binding of ai");
    const confirming = asked.length;
    await press(
      "Revoke",
      document.querySelector('[role="alertdialog"]') ?? document
    );

    expect({
      before,
      afterBind,
      confirming,
      asked,
      after: {
        unbound: said().includes(unbound),
        bound: said().includes("Bound to"),
      },
    }).toStrictEqual({
      before: { unbound: true },
      afterBind: { bound: true, unbound: false, replace: true },
      // Asked first: nothing revoked until the admin confirms.
      confirming: 1,
      asked: [
        {
          app,
          alias: "ai",
          target: { kind: "model", model },
          reviewed: { version: 1 },
        },
        "revoke binding-1",
      ],
      after: { unbound: true, bound: false },
    });
  });

  it("show the App's builder how each is bound, with nothing to bind or revoke", async () => {
    await shown(false, bound);

    expect({
      bound: said().includes("Bound to"),
      buttons: buttons(),
      forms: document.querySelectorAll('[aria-label="Resources"] form').length,
    }).toStrictEqual({ bound: true, buttons: [], forms: 0 });
  });
});
