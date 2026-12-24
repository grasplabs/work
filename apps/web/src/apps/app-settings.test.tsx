// @vitest-environment happy-dom
import { appErrors } from "@grasp-os/shared/apps";
import type { App, ViewedApp } from "@grasp-os/shared/apps";
import type {
  AppBindingsReview,
  PendingBindings,
} from "@grasp-os/shared/binding-approvals";
import type { ListedConnection } from "@grasp-os/shared/connect";
import {
  appIdSchema,
  connectionIdSchema,
  permissionIdSchema,
} from "@grasp-os/shared/ids";
import type { Permission } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import type { SubjectMember } from "@grasp-os/shared/subject-members";
import { Button } from "@grasp-os/ui/components/button";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { Route as settingsRoute } from "../routes/_shell.apps.$app_.settings.tsx";
import { AppSettings } from "./app-settings.tsx";
import type { AppSettingsSection } from "./settings-sections.ts";

// An App's settings against core's `apps` and `pages` as the page
// reaches them over RPC (the boundary from the web app), faked: the
// sections each viewer sees, linked where they stand (the workspace or the
// settings page), and General, which only its builders change, archiving
// the App only once they confirm.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
await settingsRoute.options.component?.preload?.();

/** A shared connection to a connector an admin added by its URL. */
const billing: ListedConnection = {
  id: "connection-billing",
  source: "connector",
  provider: "mcp_779f118c28fe4d5abc44822751adce18",
  name: "Billing tracker",
  scope: "shared",
  status: "active",
  ownerUserId: null,
  connectedBy: "admin",
  connectedByName: "Admin",
  accountName: null,
  createdAt: "2026-11-01T09:00:00.000Z",
};

/** Core as an App's settings read it, for someone with `role` in the App. */
const fakeCore = (role: ViewedApp["role"], owner = "user-1") => {
  const calls: string[] = [];
  /** Reads can lose their connection or their access to the App. */
  const state = {
    unreachable: false,
    unreadable: false,
    noConnections: false,
    /** Asks for the billing connection, for what its version declares. */
    asks: false,
    candidateReads: 0,
  };
  let invoicesGranted = false;
  let invoicesBound = false;
  let members: SubjectMember[] = [
    {
      type: "person",
      id: "user-ann",
      name: "Ann",
      role: "user",
      addedBy: "user-1",
      addedAt: "2026-10-30T09:00:00.000Z",
    },
  ];
  let app: ViewedApp = {
    id: appIdSchema.parse("invoice-desk"),
    name: "Invoices",
    description: "Open invoices, by due date",
    owner,
    responsible: "user-1",
    audience: null,
    process: null,
    blueprint: null,
    currentVersion: 1,
    liveLabel: "26.11.1",
    archived: false,
    link: null,
    createdAt: "2026-10-20T08:00:00.000Z",
    role,
  };
  return {
    calls,
    state,
    apps: {
      list: async () => await Promise.resolve([app]),
      get: async (): Promise<ViewedApp> => {
        await Promise.resolve();
        if (state.unreadable) {
          throw appErrors.create("app.unreadable");
        }
        return app;
      },
      archive: async (): Promise<App> => {
        calls.push("archive");
        await Promise.resolve();
        app = { ...app, archived: true };
        return app;
      },
      restore: async (): Promise<App> => {
        calls.push("restore");
        await Promise.resolve();
        app = { ...app, archived: false };
        return app;
      },
      integrations: { list: async () => await Promise.resolve([]) },
      answerers: async () =>
        await Promise.resolve([{ id: "user-1", name: "Ada" }]),
      members: {
        candidates: async () => {
          state.candidateReads += 1;
          return await Promise.resolve({ people: [], teams: [] });
        },
        list: async () => {
          await Promise.resolve();
          if (state.unreachable) {
            throw new Error("Grasp can't be reached right now.");
          }
          return members;
        },
        remove: async (_app: string, ref: { id: string }) => {
          calls.push(`unshare ${ref.id}`);
          await Promise.resolve();
          members = members.filter(({ id }) => id !== ref.id);
        },
      },
    },
    // The App may use one connection, which no catalog entry lists, or,
    // with `asks`, asked to.
    permissions: {
      list: async (): Promise<Permission[]> =>
        await Promise.resolve([
          {
            id: permissionIdSchema.parse("permission-billing"),
            subject: { type: "app", appId: app.id },
            object: {
              type: "connection",
              connectionId: connectionIdSchema.parse(billing.id),
            },
            actions: ["list_invoices"],
            binding: "INVOICES",
            status: state.asks && !invoicesGranted ? "requested" : "active",
            requestedBy: "user-1",
            requestedAt: "2026-11-01T09:00:00.000Z",
            requestedVia: null,
            grantedBy: null,
            grantedAt: null,
            revokedBy: null,
            revokedAt: null,
            chat: null,
          },
        ]),
      grant: async () => {
        calls.push("grant");
        invoicesGranted = true;
        await Promise.resolve();
        return { id: "permission-billing", status: "active" };
      },
    },
    connections: {
      list: async (): Promise<ListedConnection[]> => {
        await Promise.resolve();
        if (state.noConnections) {
          throw new Error("Grasp can't be reached right now.");
        }
        return [billing];
      },
      catalog: async () => await Promise.resolve({ entries: [] }),
    },
    organization: {
      teams: async () => await Promise.resolve([]),
    },
    // Its current version declares `ai`, approved for nothing yet.
    bindingApprovals: {
      review: async (): Promise<AppBindingsReview> =>
        await Promise.resolve({
          app: app.id,
          version: 1,
          resources: [
            {
              alias: "ai",
              kind: "model",
              contract: null,
              actions: [],
              operations: [],
              maxOutputTokens: 200,
              state: "unbound",
              approval: null,
            },
            ...(state.asks
              ? [
                  {
                    alias: "invoices",
                    kind: "connector" as const,
                    contract: `connector.${billing.provider}@1`,
                    actions: ["list_invoices"],
                    operations: [],
                    maxOutputTokens: null,
                    state: invoicesBound
                      ? ("served" as const)
                      : ("unbound" as const),
                    approval: null,
                  },
                ]
              : []),
          ],
          undeclared: [],
        }),
      approve: async () => {
        calls.push("approve");
        invoicesBound = true;
        await Promise.resolve();
        return { id: "approval-invoices" };
      },
      pendingOf: async (): Promise<PendingBindings[]> =>
        await Promise.resolve([]),
    },
    workflowResources: {
      appBindings: async () => await Promise.resolve([]),
      list: async () => await Promise.resolve([]),
    },
  };
};

const identityOf = (role: Identity["role"] = "user"): Identity => ({
  userId: "user-2",
  email: "user-2@acme.test",
  name: "user-2",
  role,
  teams: [],
  staff: false,
  expiresAt: "2026-11-01T09:00:00.000Z",
});

let root: Root | undefined;

/** Lets every pending promise and render settle, the page's reload too. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 10);
    await promise;
  });
};

/** The App's settings, from `fake`, `within` the workspace or the page. */
const opened = async (
  fake: ReturnType<typeof fakeCore>,
  within: "workspace" | "page" = "page",
  section?: AppSettingsSection,
  role: Identity["role"] = "user"
) => {
  const {
    apps,
    permissions,
    connections,
    organization,
    bindingApprovals,
    workflowResources,
  } = fake;
  const core = {
    withSession: async <T,>(
      action: (session: {
        apps: typeof apps;
        permissions: typeof permissions;
        connections: typeof connections;
        organization: typeof organization;
        bindingApprovals: typeof bindingApprovals;
        workflowResources: typeof workflowResources;
      }) => Promise<T>
    ): Promise<T> =>
      await action({
        apps,
        permissions,
        connections,
        organization,
        bindingApprovals,
        workflowResources,
      }),
    // A section that didn't load reads again once core is back: never, here.
    connected: false,
    onConnected: () => () => {},
  };
  const rootRoute = createRootRoute();
  const shell = createRoute({
    id: "_shell",
    getParentRoute: () => rootRoute,
    beforeLoad: () => ({ identity: identityOf(role) }),
  });
  const workspace = createRoute({
    getParentRoute: () => shell,
    path: "/",
    loader: async () => await apps.get(),
    component: () => (
      <AppSettings
        app={workspace.useLoaderData()}
        identity={identityOf(role)}
        section={section}
        within="workspace"
      />
    ),
  });
  // The settings route in its place in the generated tree.
  const pageAt = {
    ...settingsRoute.options,
    id: "/apps/$app_/settings",
    path: "/apps/$app/settings",
    getParentRoute: () => shell,
  };
  const page = settingsRoute.update(pageAt);
  const search = section === undefined ? "" : `?section=${section}`;
  const start =
    within === "page" ? `/apps/invoice-desk/settings${search}` : "/";
  const router = createRouter({
    routeTree: rootRoute.addChildren([shell.addChildren([workspace, page])]),
    history: createMemoryHistory({ initialEntries: [start] }),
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
  return router;
};

/** The App's name field, in General. */
/** The field its label names `label`, as a person finds it. */
const fieldLabelled = (label: string): HTMLInputElement | null => {
  const named = [...document.querySelectorAll("label")].find(
    (each) => each.firstChild?.textContent?.trim() === label
  );
  const id = named?.htmlFor;
  return id === undefined || id === ""
    ? null
    : document.querySelector<HTMLInputElement>(`[id="${id}"]`);
};

const nameField = (): HTMLInputElement | null => fieldLabelled("Name");

/** What an element says, without a button's hidden words for working or failed. */
const nameOf = (element: HTMLElement): string => {
  const copy = element.cloneNode(true);
  if (copy instanceof HTMLElement) {
    for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
      hidden.remove();
    }
  }
  return copy.textContent?.trim() ?? "";
};

const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => nameOf(each) === name || each.getAttribute("aria-label") === name
  );

const press = async (name: string): Promise<void> => {
  const found = button(name);
  if (found === undefined) {
    throw new Error(`No button ${name}`);
  }
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
  await settled();
};

/** How many requests for access wait for an admin. */
const waiting = (): number =>
  document.querySelectorAll(
    '[aria-label="Access waiting for an admin"] tbody tr'
  ).length;

/** The sections listed, each with where it links. */
const sections = () =>
  [...document.querySelectorAll('nav[aria-label="Settings sections"] a')].map(
    (link) => ({
      name: link.textContent,
      to: link.getAttribute("href"),
      open: link.getAttribute("aria-current") === "page",
    })
  );

/** Whether a section says its latest re-read failed. */
const note = (): boolean =>
  document.body.textContent.includes("Couldn't refresh");

describe(AppSettings, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("lists to its builders the sections only they read", async () => {
    await opened(fakeCore("builder"));
    const builder = sections();
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await opened(fakeCore("user"));

    expect({ builder, user: sections() }).toStrictEqual({
      builder: [
        {
          name: "General",
          to: "/apps/invoice-desk/settings?section=general",
          open: true,
        },
        {
          name: "Sharing",
          to: "/apps/invoice-desk/settings?section=sharing",
          open: false,
        },
        {
          name: "History",
          to: "/apps/invoice-desk/settings?section=history",
          open: false,
        },
        {
          name: "Webhooks",
          to: "/apps/invoice-desk/settings?section=webhooks",
          open: false,
        },
      ],
      user: [
        {
          name: "General",
          to: "/apps/invoice-desk/settings?section=general",
          open: true,
        },
        {
          name: "Sharing",
          to: "/apps/invoice-desk/settings?section=sharing",
          open: false,
        },
      ],
    });
  });

  it("keeps each title's and label's name its own words, what it means said beneath it", async () => {
    await opened(fakeCore("builder"));

    // A heading's or a label's name is every word in it: what it means is
    // said beside it, never joined into it ("Owner More about the owner").
    expect({
      madeFor: [...document.querySelectorAll("label")].some(
        (each) => each.textContent.trim() === "Made for"
      ),
      instructions: document.body.textContent.includes(
        "What a builder’s chat about this App starts with."
      ),
    }).toStrictEqual({ madeFor: true, instructions: true });
  });

  it("says in General who has access and where it stands, and leads to Sharing keeping the chat, environment and width", async () => {
    const router = await opened(fakeCore("builder"), "workspace");
    await act(async () => {
      router.history.push("/?chat=chat-1&env=live&width=tablet&view=settings");
      await router.load();
    });
    await settled();

    const manage = [...document.querySelectorAll("a")].find(
      (each) => each.textContent.trim() === "Manage"
    );
    expect({
      said: document.body.textContent.includes("AccessEven owners and admins"),
      shared: manage?.parentElement?.textContent,
      to: manage?.getAttribute("href"),
    }).toStrictEqual({
      said: true,
      shared: "Ann uses itManage",
      to: "/apps/invoice-desk?chat=chat-1&env=live&width=tablet&view=settings&section=sharing",
    });
  });

  it("shows someone who uses the App its settings to read, and nothing to change", async () => {
    await opened(fakeCore("user"));

    const name = nameField();
    expect({
      name: name?.value,
      readOnly: name?.readOnly,
      archive: button("Archive and take offline"),
      said: document.body.textContent.includes(
        "Only its builders change these settings."
      ),
    }).toStrictEqual({
      name: "Invoices",
      readOnly: true,
      archive: undefined,
      said: true,
    });
  });

  it("replaces the owner's open settings with sharing and archive controls when source access ends", async () => {
    const fake = fakeCore("builder", "user-2");
    const router = await opened(fake, "page", "general", "builder");
    expect(nameField()?.value).toBe("Invoices");
    fake.state.unreadable = true;
    await act(async () => {
      await router.invalidate({ sync: true });
    });
    await settled();

    expect({
      back: document.querySelector("a")?.getAttribute("href"),
      warning: document.body.textContent.includes("You can manage this App"),
      remove: button("Remove Ann") !== undefined,
      changeRole: button("Access for Ann"),
      add: button("Add"),
      section: sections(),
      name: nameField(),
      reset: button("Reset data"),
    }).toStrictEqual({
      back: "/apps",
      warning: true,
      remove: true,
      changeRole: undefined,
      add: undefined,
      section: [],
      name: null,
      reset: undefined,
    });

    await press("Archive and take offline");
    await press("Archive");
    expect(document.body.textContent).toContain(
      "Restoring brings the published version back online"
    );
    expect(button("Delete")).toBeDefined();
    await press("Remove Ann");
    await press("Stop sharing");
    await press("Restore");
    expect({
      calls: fake.calls,
      empty: document.body.textContent.includes("It isn’t shared with anyone."),
      candidateReads: fake.state.candidateReads,
      warning: document.body.textContent.includes("You can manage this App"),
    }).toStrictEqual({
      calls: ["archive", "unshare user-ann", "restore"],
      empty: true,
      candidateReads: 0,
      warning: true,
    });
  });

  it("reopens the requested section on Try again once the owner can read the App", async () => {
    const fake = fakeCore("builder", "user-2");
    fake.state.unreadable = true;
    await opened(fake, "page", "sharing", "builder");
    await press("Try again");
    expect(button("Remove Ann")).toBeDefined();
    expect(fake.state.candidateReads).toBe(0);

    fake.state.unreadable = false;
    await press("Try again");
    expect(sections().find((section) => section.open)?.name).toBe("Sharing");
    expect(button("Access for Ann")).toBeDefined();
    expect(fake.state.candidateReads).toBe(1);
  });

  it("offers an admin a confirmed reset instead of opening a link to unreadable history", async () => {
    const fake = fakeCore("builder");
    fake.state.unreadable = true;
    await opened(fake, "page", "history", "admin");
    await press("Reset data");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Type Invoices to confirm"
    );
  });

  it("directs a shared builder without source access to the owner", async () => {
    const fake = fakeCore("builder");
    fake.state.unreadable = true;
    await opened(fake, "page", "sharing", "builder");
    expect(document.body.textContent).toContain(
      "Try again or ask the owner for help."
    );
  });

  it("lets a builder revoke a share on a readable archived App without restoring it", async () => {
    const fake = fakeCore("builder");
    await fake.apps.archive();
    await opened(fake, "page", "sharing", "builder");
    expect(button("Add")).toBeUndefined();
    expect(button("Access for Ann")).toBeUndefined();
    await press("Remove Ann");
    await press("Stop sharing");
    expect(fake.calls).toStrictEqual(["archive", "unshare user-ann"]);
    expect(document.body.textContent).toContain("It isn’t shared with anyone.");
  });

  it("archives the App for a builder only once they confirm", async () => {
    const fake = fakeCore("builder");
    await opened(fake);

    await press("Archive and take offline");
    await press("Cancel");
    const afterCancel = [...fake.calls];
    await press("Archive and take offline");
    await press("Archive");

    expect({
      afterCancel,
      calls: fake.calls,
      restore: button("Restore") !== undefined,
    }).toStrictEqual({ afterCancel: [], calls: ["archive"], restore: true });
  });

  it("sets the App's link in a dialog drawn by Damsko's own parts: its title over the field, the address before it, its actions one height, the design system's default for a footer", async () => {
    await opened(fakeCore("builder"));
    await press("Set the link");

    // Each part takes its look from the part round it: the title's and the
    // description's inset (clear of the close button) from the header, the
    // address's padding and single line from the addon. Outside them they
    // ran under the close button and broke the address over two lines.
    const dialog = document.querySelector("[role=dialog]");
    const header = dialog?.querySelector("[data-slot=dialog-header]");
    const addon = dialog?.querySelector("[data-slot=input-group-addon]");
    // A footer's actions stand the same height: each the design system's
    // default for a footer, none sized by hand. Damsko draws a Button that
    // names no size as `sm` there, as its DialogClose is by default. An
    // action's height is the size whose own classes it carries, read from
    // Buttons drawn beside the dialog, one of each size and one of none.
    const host = document.createElement("div");
    document.body.append(host);
    const sample = createRoot(host);
    const sizes = [undefined, "xs", "sm", "default", "lg"] as const;
    act(() => {
      sample.render(
        <>
          {sizes.map((size) => (
            <Button key={size ?? "none"} size={size}>
              {size ?? "none"}
            </Button>
          ))}
        </>
      );
    });
    const drawn = [...host.querySelectorAll("button")].map(
      (each) => new Set(each.classList)
    );
    // The classes only a Button of each size, or of none, has.
    const own = drawn.map((classes, index) =>
      [...classes].filter((name) =>
        drawn.every((other, at) => at === index || !other.has(name))
      )
    );
    act(() => {
      sample.unmount();
    });
    // Named none, a footer's own action is `sm`.
    const heightOf = (action: HTMLElement) => {
      const index = own.findIndex(
        (classes) =>
          classes.length > 0 &&
          classes.every((name) => action.classList.contains(name))
      );
      return index === -1 ? undefined : (sizes[index] ?? "sm");
    };
    const actions = [
      ...(dialog?.querySelectorAll<HTMLElement>(
        "[data-slot=dialog-footer] > button"
      ) ?? []),
    ];
    const heights = actions.map(heightOf);
    expect({
      header: [
        header?.querySelector("h2")?.textContent,
        header?.querySelector("p")?.textContent,
      ],
      address: addon?.textContent,
      actions: actions.map(nameOf),
      oneHeight: new Set(heights).size === 1 && !heights.includes(undefined),
    }).toStrictEqual({
      header: [
        "Link to Invoices",
        "Opens the App for the workspace's members who may use it, while it is published.",
      ],
      address: `${window.location.host}/`,
      actions: ["Cancel", "Save link"],
      oneHeight: true,
    });
  });

  it("shows a change made in a section, read again with the page", async () => {
    const fake = fakeCore("builder");
    await opened(fake, "page", "sharing");
    const before = document.body.textContent.includes("Ann");

    // Taking Ann off, from the role at her row's end, asks first.
    await press("Access for Ann");
    const remove = [...document.querySelectorAll("[role=option]")].find(
      (each) => each.textContent.trim() === "Remove"
    );
    await act(async () => {
      if (remove instanceof HTMLElement) {
        remove.click();
      }
      await Promise.resolve();
    });
    await settled();
    await press("Stop sharing");

    expect({
      before,
      calls: fake.calls,
      after: document.body.textContent.includes("Ann"),
      said: document.body.textContent.includes("It isn’t shared with anyone."),
    }).toStrictEqual({
      before: true,
      calls: ["unshare user-ann"],
      after: false,
      said: true,
    });
  });

  it("lists a connection the App uses among its connections in use, though no catalog entry lists it", async () => {
    await opened(fakeCore("builder"), "workspace", "connections", "builder");

    const used = document.querySelector(
      '[aria-label="Connected accounts in use"]'
    );
    expect({
      listed: used?.textContent.includes("Billing tracker"),
      none: used?.textContent.includes("doesn't use a connection yet"),
    }).toStrictEqual({ listed: true, none: false });
  });

  it("keeps the rest of Connections, and what may be added, when the connections can't be read", async () => {
    const fake = fakeCore("builder");
    fake.state.noConnections = true;
    await opened(fake, "workspace", "connections", "builder");
    const text = document.body.textContent;

    expect({
      refused: text.includes("Grasp can't be reached right now."),
      catalog: text.includes("The catalog can’t be read right now"),
      resources: document.querySelector('[aria-label="Resources"] h4')
        ?.textContent,
    }).toStrictEqual({ refused: true, catalog: false, resources: "ai" });
  });

  it("shows the App's workflows while the names of the rest are on their way", async () => {
    const fake = fakeCore("builder");
    fake.organization.teams = async () => {
      const { promise } = Promise.withResolvers<never>();
      return await promise;
    };
    await opened(fake, "workspace", "connections", "builder");

    expect(
      ["Workflows the App starts", "Resources"].map(
        (name) =>
          document.querySelector(`section[aria-label="${name}"]`) !== null
      )
    ).toStrictEqual([true, false]);
  });

  it("takes a request off those waiting once its resource is connected beside it", async () => {
    const fake = fakeCore("builder");
    fake.state.asks = true;
    await opened(fake, "workspace", "connections", "admin");
    const before = waiting();

    await press("Connect Billing tracker");

    expect({ before, calls: fake.calls, after: waiting() }).toStrictEqual({
      before: 1,
      calls: ["grant", "approve"],
      after: 0,
    });
  });

  it("offers a builder to save the App's version as a blueprint in General, and lists what it declares under Connections", async () => {
    await opened(fakeCore("builder"), "page", "general", "builder");
    const general = button("Save as blueprint") !== undefined;
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await opened(fakeCore("builder"), "page", "connections", "builder");
    const resources = document.querySelector('[aria-label="Resources"]');

    expect({
      general,
      resources: resources?.textContent.includes(
        "This app can't use this until access is approved."
      ),
      ai: resources?.querySelector("h4")?.textContent,
    }).toStrictEqual({ general: true, resources: true, ai: "ai" });
  });

  it("keeps what General showed, and what is typed in it, when a re-read can't reach core", async () => {
    const fake = fakeCore("builder");
    const router = await opened(fake);
    const field = nameField();
    if (field === null) {
      throw new Error("No name field");
    }
    await act(async () => {
      const prototype = Reflect.getPrototypeOf(field) ?? {};
      Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
        field,
        "Invoice desk"
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });

    fake.state.unreachable = true;
    await act(async () => {
      await router.invalidate();
    });
    await settled();

    expect(nameField()?.value).toBe("Invoice desk");
  });

  it("says a re-read failed over what it still shows, and reads again on Try again", async () => {
    const fake = fakeCore("builder");
    const router = await opened(fake);
    const before = note();

    fake.state.unreachable = true;
    await act(async () => {
      await router.invalidate();
    });
    await settled();
    const failed = {
      note: note(),
      why: document.body.textContent.includes(
        "Grasp can't be reached right now."
      ),
      name: nameField()?.value,
    };
    fake.state.unreachable = false;
    await press("Try again");
    await settled();

    expect({ before, failed, after: note() }).toStrictEqual({
      before: false,
      failed: { note: true, why: true, name: "Invoices" },
      after: false,
    });
  });
});
