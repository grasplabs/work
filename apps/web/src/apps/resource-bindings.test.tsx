// @vitest-environment happy-dom
import type {
  AppBindingApproval,
  BindingApprovalInput,
  BindingSubject,
  DeclaredResource,
  PendingBindings,
} from "@grasp-os/shared/binding-approvals";
import { permissionIdSchema } from "@grasp-os/shared/ids";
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

const unbound = "The app can't use this until an admin connects it.";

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
      unbound: said().includes(unbound),
      waiting: said().includes("Waiting for your approval"),
    };
    await press("Approve ai");
    const afterApproving = {
      bound: said().includes("Bound to"),
      unbound: said().includes(unbound),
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
        unbound: said().includes(unbound),
        bound: said().includes("Bound to"),
      },
    }).toStrictEqual({
      before: { unbound: true, waiting: true },
      afterApproving: { bound: true, unbound: false, waiting: false },
      // Asked first: nothing revoked until the admin confirms.
      confirming: 1,
      asked: [
        {
          subject,
          input: {
            alias: "ai",
            target: { kind: "model", model },
            reviewed: { version: 1 },
          },
        },
        "revoke binding-1",
      ],
      after: { unbound: true, bound: false },
    });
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
