// @vitest-environment happy-dom
import type {
  RequestedConnector,
  RequestedConnectorInput,
} from "@grasp-os/shared/connections";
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

import type { Loaded } from "../core/load-from-core.tsx";
import { connectorsOf } from "./connectors.ts";
import { RequestConnectorDialog } from "./request-connector-dialog.tsx";
import { RequestedConnectors } from "./requested-connectors.tsx";

// The Request app dialog against core's connections as the page reaches
// them over RPC (the boundary from the web app), faked: the apps already
// here come first, a name asked for before is refused, and a request ends
// on "Forwarded to our team" having sent exactly what the person gave.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const entry = (id: string, name: string) => ({
  source: "connector" as const,
  id,
  name,
  categories: ["HR"],
  toolCount: 3,
  logo: null,
  description: null,
  group: "Other" as const,
  auth: "managed" as const,
  offered: true,
});

const connectors = connectorsOf(
  [
    entry("firecrawl", "Firecrawl"),
    entry("fireflies", "Fireflies"),
    entry("hubspot", "HubSpot"),
    entry("personio_hr", "Personio HR"),
    // Known also by the products it reaches, as connect sends them.
    {
      ...entry("acme_suite", "Acme Suite"),
      products: ["Inkwell", "Acme Ledger"],
    },
  ],
  []
);

const earlier: RequestedConnector = {
  id: "request-1",
  name: "Twinfield",
  why: null,
  url: null,
  requestedBy: { userId: "u1", name: "Sanne" },
  requestedAt: "2026-10-01T08:00:00.000Z",
  askers: [{ userId: "u1", askedAt: "2026-10-01T08:00:00.000Z" }],
};

let root: Root | undefined;

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** The dialog open against core's connections, recording what it asked for. */
const opened = async (
  previous: RequestedConnector = earlier
): Promise<RequestedConnectorInput[]> => {
  const sent: RequestedConnectorInput[] = [];
  // What core keeps: the requests so far, latest first.
  const asked: RequestedConnector[] = [previous];
  const connections = {
    requestedConnectors: async (): Promise<RequestedConnector[]> =>
      await Promise.resolve([...asked]),
    requestConnector: async (
      request: RequestedConnectorInput
    ): Promise<RequestedConnector> => {
      sent.push(request);
      const saved: RequestedConnector = {
        ...earlier,
        id: `request-${asked.length + 1}`,
        name: request.name,
        why: request.why ?? null,
        url: request.url ?? null,
      };
      asked.unshift(saved);
      return await Promise.resolve(saved);
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { connections: typeof connections }) => Promise<T>
    ): Promise<T> => await action({ connections }),
  };
  // The dialog beside the Requested apps button, both reading core as the
  // Connectors page does (its loader reads the requests on their own).
  const readRequests = async (): Promise<Loaded<RequestedConnector[]>> => ({
    state: "ready",
    data: await connections.requestedConnectors(),
  });
  const rootRoute = createRootRoute({
    loader: (): { requests: Promise<Loaded<RequestedConnector[]>> } => ({
      requests: readRequests(),
    }),
    component: () => {
      const { requests }: { requests: Promise<Loaded<RequestedConnector[]>> } =
        rootRoute.useLoaderData();
      return (
        <>
          <RequestConnectorDialog
            connectors={connectors}
            onOpenChange={() => {
              // The test reads what was sent, not the dialog closing.
            }}
            open
          />
          <RequestedConnectors requests={requests} />
        </>
      );
    },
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
  return sent;
};

const field = (id: string): HTMLInputElement | HTMLTextAreaElement => {
  const found = document.querySelector(`#${id}`);
  if (!(
    found instanceof HTMLInputElement || found instanceof HTMLTextAreaElement
  )) {
    throw new TypeError(`No field ${id}`);
  }
  return found;
};

/** Types `value` into `element`, as React hears a person type. */
const type = async (
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string
): Promise<void> => {
  await act(async () => {
    const prototype = Reflect.getPrototypeOf(element) ?? {};
    Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      element,
      value
    );
    element.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === name
  );

const click = async (name: string): Promise<void> => {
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

const requestedRows = async (label: string) => {
  const requested = document.querySelector<HTMLElement>(
    `button[aria-label="${label}"]`
  );
  await act(async () => {
    requested?.click();
    await Promise.resolve();
  });
  return [
    ...document.querySelectorAll(
      'ul[aria-label="Requested apps"] [data-slot="item"]'
    ),
  ];
};

describe("requesting an app", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("shows matching apps already here before asking for the link and reason", async () => {
    await opened();
    await type(field("request-name"), "Firecra");
    expect(document.body.textContent).toContain(
      "Already here, in case you mean one of these"
    );
    expect(document.body.textContent).toContain("Firecrawl");
    expect(button("It is not one of these")).toBeDefined();
    expect(document.querySelector("#request-url")).toBeNull();
    expect(document.querySelector("#request-why")).toBeNull();
  });

  it("hides the matching apps and moves focus to the link field once none of them is meant", async () => {
    await opened();
    await type(field("request-name"), "Firecra");
    await click("It is not one of these");
    expect(document.body.textContent).not.toContain("Firecrawl");
    expect(document.body.textContent).not.toContain(
      "Already here, in case you mean one of these"
    );
    expect(document.querySelector("#request-url")).not.toBeNull();
    expect(document.querySelector("#request-why")).not.toBeNull();
    expect(document.activeElement).toBe(field("request-url"));
  });

  it("shows new matches again when the app name changes after dismissing earlier ones", async () => {
    await opened();
    await type(field("request-name"), "Firecra");
    await click("It is not one of these");
    await type(field("request-name"), "hubs");
    expect(document.body.textContent).toContain("HubSpot");
    expect(document.body.textContent).toContain(
      "Already here, in case you mean one of these"
    );
    expect(button("It is not one of these")).toBeDefined();
    expect(document.querySelector("#request-url")).toBeNull();
    expect(document.querySelector("#request-why")).toBeNull();
  });

  it("offers the app a product it reaches names, and no request for one already here", async () => {
    await opened();
    await type(field("request-name"), "inkwell");
    expect(document.body.textContent).toContain("Acme Suite");
    expect(button("It is not one of these")).toBeUndefined();
    expect(document.querySelector("#request-url")).toBeNull();
  });

  it("offers the app whose product holds the name typed, and still lets it be asked for", async () => {
    await opened();
    // "Ledger" is a word of the product Acme Ledger, not its name.
    await type(field("request-name"), "ledger");
    expect(document.body.textContent).toContain("Acme Suite");
    expect(button("It is not one of these")).toBeDefined();
  });

  it("draws one separator between two matching apps", async () => {
    await opened();
    await type(field("request-name"), "fire");
    expect(document.body.textContent).toContain("Firecrawl");
    expect(document.body.textContent).toContain("Fireflies");
    expect(
      document.querySelectorAll('[data-slot="item-separator"]')
    ).toHaveLength(1);
  });

  it("keeps the details open and focus on the app field across whitespace or case-only edits after dismissal", async () => {
    await opened();
    const nameInput = field("request-name");
    await type(nameInput, "Firecra");
    await click("It is not one of these");
    act(() => {
      nameInput.focus();
    });
    await type(nameInput, "firecra ");
    expect(document.body.textContent).not.toContain("Firecrawl");
    expect(document.querySelector("#request-url")).not.toBeNull();
    expect(document.activeElement).toBe(nameInput);
  });

  it("sends the request after dismissing matches and filling in the link and reason", async () => {
    const sent = await opened();
    await type(field("request-name"), "Firecra");
    await click("It is not one of these");
    await type(field("request-url"), "https://firecra.example");
    await type(field("request-why"), "Crawl release notes");
    await click("Send request");
    expect(sent).toStrictEqual([
      {
        name: "Firecra",
        url: "https://firecra.example",
        why: "Crawl release notes",
      },
    ]);
    expect(document.body.textContent).toContain("Forwarded to our team");
  });

  it("keeps focus on the app field when an unmatched name reveals the details", async () => {
    await opened();
    const nameInput = field("request-name");
    act(() => {
      nameInput.focus();
    });
    await type(nameInput, "Exact Online");
    expect(document.querySelector("#request-url")).not.toBeNull();
    expect(document.activeElement).toBe(nameInput);
  });

  it("refuses a name that was asked for before, saying who asked", async () => {
    const sent = await opened();
    await type(field("request-name"), "twinfield");
    expect(document.body.textContent).toContain("Sanne already asked for it");
    expect(button("Send request")?.disabled).toBeTruthy();
    expect(sent).toStrictEqual([]);
  });

  it("sends the name, link and reason, then says it was forwarded", async () => {
    const sent = await opened();
    await type(field("request-name"), "Exact Online");
    await type(field("request-url"), "https://exact.example");
    await type(field("request-why"), "Read invoices");
    await click("Send request");
    expect(sent).toStrictEqual([
      {
        name: "Exact Online",
        url: "https://exact.example",
        why: "Read invoices",
      },
    ]);
    expect(document.body.textContent).toContain("Forwarded to our team");
  });

  it("shows a known app logo and credits a former member when the only request has no note", async () => {
    await opened({
      ...earlier,
      name: "Notion",
      requestedBy: { ...earlier.requestedBy, name: null },
    });
    const [row] = await requestedRows("1 requested app");
    expect(row?.textContent).toMatch(
      /Notion.*Asked by a former member.*Requested .*Oct/u
    );
    expect(
      row?.querySelector('[data-slot="item-media"] img')?.getAttribute("src")
    ).toMatch(/\/connectors\/notion\/logo\.png/u);
  });

  it("shows the logo the web app ships for an app asked for by a built-in's name", async () => {
    await opened({ ...earlier, name: "Miro" });
    const [row] = await requestedRows("1 requested app");
    expect(row?.querySelector("img")?.getAttribute("src")).toMatch(
      /\/connectors\/miro\/logo\.png/u
    );
  });

  it("shows the request it sent under Requested apps, with who asked and when", async () => {
    await opened();
    await type(field("request-name"), "Exact Online");
    await type(field("request-why"), "Read invoices");
    await click("Send request");
    const rows = await requestedRows("2 requested apps");
    expect(rows.map((row) => row.textContent)).toStrictEqual([
      expect.stringMatching(
        /Exact Online.*Asked by Sanne.*Requested .*Oct.*Read invoices/u
      ),
      expect.stringMatching(/Twinfield.*Asked by Sanne.*Requested .*Oct/u),
    ]);
    expect(
      rows.map(
        (row) => row.querySelector('[data-slot="item-media"]')?.textContent
      )
    ).toStrictEqual(["E", "T"]);
    expect(
      rows.map(
        (row) => row.querySelector('[data-slot="item-footer"]')?.textContent
      )
    ).toStrictEqual(["Read invoices", undefined]);
  });

  it("does not send a link that is not a web address", async () => {
    const sent = await opened();
    await type(field("request-name"), "Exact Online");
    await type(field("request-url"), "exact");
    expect(button("Send request")?.disabled).toBeTruthy();
    expect(sent).toStrictEqual([]);
  });
});

const trigger = (): HTMLButtonElement | null =>
  document.querySelector('button[aria-label="Requested apps"]');

describe("the requested apps button", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("says why the requests didn't load, and stays open when trying again finds none", async () => {
    const reads: Loaded<RequestedConnector[]>[] = [
      { state: "refused", message: "The requests are out of reach." },
      { state: "ready", data: [] },
    ];
    const rootRoute = createRootRoute({
      loader: (): { requests: Promise<Loaded<RequestedConnector[]>> } => ({
        requests: Promise.resolve(reads.shift() ?? { state: "offline" }),
      }),
      component: () => {
        const {
          requests,
        }: { requests: Promise<Loaded<RequestedConnector[]>> } =
          rootRoute.useLoaderData();
        return <RequestedConnectors requests={requests} />;
      },
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory(),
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

    await act(async () => {
      trigger()?.click();
      await Promise.resolve();
    });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "The requests are out of reach."
    );

    await act(async () => {
      document
        .querySelector<HTMLElement>('[data-slot="part-failed"] button')
        ?.click();
      await Promise.resolve();
    });
    await settled();
    expect(
      document.querySelector('[role="dialog"] [data-slot="empty-title"]')
        ?.textContent
    ).toBe("No requested apps right now.");

    await click("Close");
    expect(trigger()).toBeNull();
  });
});
