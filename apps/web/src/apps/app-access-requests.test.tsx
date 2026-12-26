// @vitest-environment happy-dom
import type { ViewedApp } from "@grasp-os/shared/apps";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { PermissionRequest } from "@grasp-os/shared/permissions";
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

import { AppAccessRequests } from "./app-access-requests.tsx";
import { readAccessNames, readAppAccess } from "./app-access.ts";
import { Read } from "./app-read.tsx";
import { useAppRead } from "./use-app-read.ts";

// Asking for access for an App's App on its Integrations tab, against
// core's permissions and connections as the page reaches them over RPC
// (the boundary from the web app), faked: it keeps the App's requests,
// each waiting for an admin, and refuses one as core does when asked to.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const appId = appIdSchema.parse("app-1");

const crm: ViewedApp = {
  id: appId,
  name: "Pipeline",
  description: "",
  owner: "user-owner",
  responsible: "user-owner",
  audience: null,
  blueprint: null,
  currentVersion: 1,
  liveLabel: "26.11.1",
  archived: false,
  process: null,
  createdAt: "2026-10-01T09:00:00.000Z",
  role: "builder",
  link: null,
};

const hubspot = {
  id: "connection-1",
  source: "connector",
  provider: "hubspot",
  // Connect's name for it, which the page shows where the catalog has none.
  name: "HubSpot",
  scope: "shared",
  status: "active",
  ownerUserId: null,
  connectedBy: "user-admin",
  connectedByName: "Ada",
  accountName: "sales@acme.test",
  createdAt: "2026-10-01T09:00:00.000Z",
  tools: ["HUBSPOT_LIST_DEALS", "HUBSPOT_CREATE_DEAL", "HUBSPOT_DELETE_DEAL"],
  // Grasp classed only these two: the third is never offered.
  offeredTools: ["HUBSPOT_LIST_DEALS", "HUBSPOT_CREATE_DEAL"],
};

/** Core for one App, its requests (`waiting` at first), and each request asked. */
const fakeCore = ({
  refusing,
  waiting = [],
}: { refusing?: string; waiting?: unknown[] } = {}) => {
  const asked: PermissionRequest[] = [];
  const granted: { id: string; reviewed: unknown }[] = [];
  const requested: unknown[] = [...waiting];
  const session = {
    organization: {
      teams: async () => {
        await Promise.resolve();
        return [{ id: "team-hr", name: "HR" }];
      },
    },
    permissions: {
      list: async (subject: unknown) => {
        await Promise.resolve();
        expect(subject).toStrictEqual({ type: "app", appId: "app-1" });
        return [...requested];
      },
      grant: async (id: string, reviewed: unknown) => {
        await Promise.resolve();
        granted.push({ id, reviewed });
        const index = requested.findIndex(
          (each) =>
            typeof each === "object" &&
            each !== null &&
            Reflect.get(each, "id") === id
        );
        if (index !== -1) {
          requested.splice(index, 1);
        }
        return { id, status: "active" };
      },
      request: async (request: PermissionRequest) => {
        await Promise.resolve();
        asked.push(request);
        if (refusing !== undefined) {
          throw new Error(refusing);
        }
        const permission = {
          id: `permission-${requested.length + 1}`,
          ...request,
          status: "requested",
          requestedBy: "user-owner",
          requestedAt: "2026-10-30T09:00:00.000Z",
        };
        requested.push(permission);
        return permission;
      },
    },
    connections: {
      list: async () => {
        await Promise.resolve();
        return [hubspot];
      },
      catalog: async () => {
        await Promise.resolve();
        return { entries: [] };
      },
      catalogTools: async (source: string, id: string) => {
        await Promise.resolve();
        expect([source, id]).toStrictEqual(["connector", "hubspot"]);
        return hubspot.tools.map((name) => ({
          name,
          description: null,
          inputs: [],
        }));
      },
    },
  };
  return { session, asked, granted };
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

const Requests = ({ app, decides }: { app: ViewedApp; decides: boolean }) => {
  const access = useAppRead(app.id, readAppAccess);
  const names = useAppRead(app.id, readAccessNames);
  if (names?.state !== "ready") {
    return null;
  }
  return (
    <Read part="connections" read={access}>
      {(held) => (
        <AppAccessRequests
          access={held}
          app={app}
          decides={decides}
          names={names.data}
        />
      )}
    </Read>
  );
};

const shown = async (
  session: ReturnType<typeof fakeCore>["session"],
  { app = crm, decides = false } = {}
): Promise<void> => {
  const core = {
    withSession: async <T,>(
      run: (reached: typeof session) => Promise<T>
    ): Promise<T> => await run(session),
  };
  const rootRoute = createRootRoute({
    component: () => <Requests app={app} decides={decides} />,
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
};

const unmount = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.innerHTML = "";
};

const press = async (element: Element | undefined) => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** The button named `name`: its words come first, what it says once done or failed follows. */
const button = (name: string) =>
  [...document.querySelectorAll("button")].findLast((each) =>
    each.textContent?.trim().startsWith(name)
  );

/** A label's words, without the mark a required field shows after them. */
const words = (label: Element): string =>
  label.textContent?.trim().replace(/\*$/u, "") ?? "";

/** The control the label reading `label` names. */
const labelled = (label: string): HTMLElement | undefined => {
  const named = [...document.querySelectorAll("label")].find(
    (each) => words(each) === label
  );
  const control =
    named === undefined
      ? null
      : document.querySelector<HTMLElement>(`[id="${named.htmlFor}"]`);
  return control ?? undefined;
};

/** Chooses `option` in the select labelled `label`. */
const choose = async (label: string, option: string): Promise<void> => {
  await press(labelled(label));
  await press(
    [...document.querySelectorAll('[role="option"]')].find(
      (each) => each.textContent?.trim() === option
    )
  );
};

/** Ticks the tool `name`, or picks the choice `name`. */
const tick = async (name: string): Promise<void> => {
  await press(labelled(name));
};

/** The name of a box, from the label it is labelled by. */
const nameOf = (box: Element): string =>
  document.querySelector(`[id="${box.getAttribute("aria-labelledby") ?? ""}"]`)
    ?.textContent ?? "";

/** The tools offered to tick. */
const offered = (): string[] =>
  [...document.querySelectorAll('[role="checkbox"]')].map((each) =>
    nameOf(each)
  );

/** Each request listed: what (its row's head), which actions, under which name. */
const listed = (): string[][] =>
  [...document.querySelectorAll("tbody tr")].map((row) =>
    [...row.querySelectorAll("th, td")]
      .slice(0, 3)
      .map((cell) => cell.textContent?.trim() ?? "")
  );

const bindingOf = (): string | undefined => {
  const box = labelled("Name of this access");
  return box instanceof HTMLInputElement ? box.value : undefined;
};

/** A request of the App's waiting for an admin, for `object`. */
const waitingFor = (
  id: string,
  object: object,
  actions: string[],
  extra: object = {}
) => ({
  id,
  subject: { type: "app", appId: "app-1" },
  object,
  actions,
  binding: id.toUpperCase(),
  status: "requested",
  requestedBy: "user-owner",
  requestedAt: "2026-10-30T09:00:00.000Z",
  ...extra,
});

/** Whether the page has its part for the App's requests. */
const listsRequests = (): boolean =>
  document.querySelector('[aria-label="Access waiting for an admin"]') !== null;

describe("Asking for access for an App, for its builders", () => {
  afterEach(() => {
    unmount();
  });

  it("asks for the connection's offered tools it ticks, under a name, and lists the request as waiting", async () => {
    const { session, asked } = fakeCore();
    await shown(session);
    const before = listed();

    await press(button("Ask for access"));
    await choose("Connection", "HubSpot · sales@acme.test");
    const tools = offered();
    const suggested = bindingOf();
    await tick("HUBSPOT_LIST_DEALS");
    await press(button("Ask an admin"));

    expect({ before, tools, suggested, asked, listed: listed() }).toStrictEqual(
      {
        before: [],
        tools: [
          "HUBSPOT_LIST_DEALS",
          "HUBSPOT_CREATE_DEAL",
          "HUBSPOT_DELETE_DEAL",
        ],
        suggested: "HUBSPOT_SALES_ACME_TEST",
        asked: [
          {
            subject: { type: "app", appId: "app-1" },
            object: { type: "connection", connectionId: "connection-1" },
            actions: ["HUBSPOT_LIST_DEALS"],
            binding: "HUBSPOT_SALES_ACME_TEST",
          },
        ],
        listed: [
          [
            "HubSpot · sales@acme.test",
            "HUBSPOT_LIST_DEALS",
            "HUBSPOT_SALES_ACME_TEST",
          ],
        ],
      }
    );
  });

  it("suggests a name the App has no other access under", async () => {
    const { session } = fakeCore({
      waiting: [
        waitingFor(
          "hubspot_sales_acme_test",
          { type: "connection", connectionId: "connection-1" },
          ["HUBSPOT_LIST_DEALS"]
        ),
      ],
    });
    await shown(session);

    await press(button("Ask for access"));
    await choose("Connection", "HubSpot · sales@acme.test");

    expect(bindingOf()).toBe("HUBSPOT_SALES_ACME_TEST_2");
  });

  it("lists a request for the Brain or a workflow by what it reaches, never by its type", async () => {
    const { session } = fakeCore({
      waiting: [
        waitingFor("brain", { type: "platform", teams: ["team-hr"] }, [
          "brain",
        ]),
        waitingFor("company", { type: "platform" }, ["brain"]),
        waitingFor(
          "invoices",
          { type: "workflow", workflowId: "workflow-1" },
          ["start"],
          { workflowNames: { "workflow-1": "Invoice approval" } }
        ),
      ],
    });
    await shown(session);

    expect(listed().map(([what]) => what)).toStrictEqual([
      "The company's Brain and HR",
      "The company's Brain",
      "Workflow Invoice approval",
    ]);
  });

  it("says why core refused, and keeps the request to change", async () => {
    const { session } = fakeCore({
      refusing: "This connection isn't there any more.",
    });
    await shown(session);

    await press(button("Ask for access"));
    await choose("Connection", "HubSpot · sales@acme.test");
    await tick("HUBSPOT_LIST_DEALS");
    await press(button("Ask an admin"));

    expect({
      told: document.body.textContent?.includes(
        "This connection isn't there any more."
      ),
      open: button("Ask an admin") !== undefined,
    }).toStrictEqual({ told: true, open: true });
  });

  it("lets an admin approve a waiting request inline without leaving the App", async () => {
    const { session, granted } = fakeCore({
      waiting: [
        waitingFor(
          "perm-mail",
          { type: "connection", connectionId: "connection-1" },
          ["HUBSPOT_LIST_DEALS"]
        ),
      ],
    });
    await shown(session, { decides: true });
    expect(listed()).toHaveLength(1);

    const approveButton = [...document.querySelectorAll("button")].find(
      (each) => each.getAttribute("aria-label") === "Approve PERM-MAIL"
    );
    await press(approveButton);

    expect(granted).toStrictEqual([
      { id: "perm-mail", reviewed: { version: 1 } },
    ]);
    expect(listed()).toStrictEqual([]);
  });

  it("is not offered on an archived App, and shows nothing to who doesn't build it", async () => {
    const archived = fakeCore();
    await shown(archived.session, { app: { ...crm, archived: true } });
    const archivedAsks = button("Ask for access") !== undefined;
    unmount();
    await shown(fakeCore().session, { app: { ...crm, role: "user" } });

    expect({ archivedAsks, user: listsRequests() }).toStrictEqual({
      archivedAsks: false,
      user: false,
    });
  });
});
