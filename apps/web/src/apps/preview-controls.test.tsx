// @vitest-environment happy-dom
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ItemBar, ItemShell } from "../frame/item-shell.tsx";
import type { ReadOnlyShown } from "./app-workspace.tsx";
import {
  PreviewControls,
  usePreviewControls,
  usePreviewWidth,
} from "./preview-controls.tsx";

// The preview's controls in the App's bar (preview-controls.tsx), as a
// builder uses them: the page shown, found by name or by an address typed,
// a page that takes a value, the places gone to, and how wide it is drawn,
// kept in the address; and the pages listed, as the workspace holds them,
// those of the build its frame shows.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** The App's pages, as its build names them. */
const pages = ["/", "/orders", "/orders/$orderId"];

/** What a page asked of core: anything at all. */
const asked: string[] = [];

/** A core that records whatever is asked of it, and answers nothing. */
const core = {
  session: async (): Promise<never> => {
    asked.push("session");
    await Promise.resolve();
    throw new Error("Nothing is asked of core here.");
  },
  withSession: async (): Promise<never> => {
    asked.push("withSession");
    await Promise.resolve();
    throw new Error("Nothing is asked of core here.");
  },
};

/** `Bar`, at `/apps/desk`, over `core`. */
const rendered = async (Bar: () => ReactNode) => {
  const rootRoute = createRootRoute();
  const shell = createRoute({ getParentRoute: () => rootRoute, id: "_shell" });
  const page = createRoute({
    getParentRoute: () => shell,
    path: "apps/$app",
    component: Bar,
    validateSearch: (search: Record<string, unknown>) => ({
      width:
        search.width === "phone" || search.width === "tablet"
          ? search.width
          : undefined,
    }),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: ["/apps/desk"] }),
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
  return router;
};

/** The controls, at `/apps/desk`, over a preview that goes where it is sent. */
const shown = async (given: readonly string[] = pages) => {
  const Bar = () => {
    const [at, setAt] = useState<string>();
    const [served, setServed] = useState(given);
    return (
      <>
        <button
          onClick={() => {
            setServed(["/", "/orders"]);
          }}
          type="button"
        >
          Drop the order page
        </button>
        <PreviewControls
          at={at}
          onPage={setAt}
          onReload={() => {}}
          opens="/apps/desk/draft"
          pages={served}
          width={usePreviewWidth()}
        />
      </>
    );
  };
  return await rendered(Bar);
};

/** Takes the controls down. */
const takenDown = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
  asked.length = 0;
};

/** Lets what was started land. */
const settled = async () => {
  await act(async () => {
    for (let tick = 0; tick < 10; tick += 1) {
      // oxlint-disable-next-line no-await-in-loop -- a microtask at a time
      await Promise.resolve();
    }
  });
};

/** Presses the element. */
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

/** The button whose label starts with `name`. */
const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.getAttribute("aria-label")?.startsWith(name) === true
  );

/** The open list's options, each its text. */
const options = (): string[] =>
  [...document.querySelectorAll('[role="option"]')].map(
    (each) => each.textContent?.trim() ?? ""
  );

/** The option whose text starts with `name`. */
const option = (name: string): Element | undefined =>
  [...document.querySelectorAll('[role="option"]')].find((each) =>
    each.textContent?.trim().startsWith(name)
  );

/** The page field, in the open panel. */
const field = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>('[role="combobox"]');

/** Types `text` into the page field, as a person does. */
const type = async (text: string) => {
  const input = field();
  if (input === null) {
    throw new Error("No page field");
  }
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await settled();
};

/** A button that says `name`, and `does` as it is pressed. */
const says = (name: string, does: () => void) => (
  <button onClick={does} type="button">
    {name}
  </button>
);

/**
 * The workspace's bar over its preview (app-workspace.tsx), as its frame
 * says the pages of the build it shows: the draft's, or a checkpoint's
 * once History shows one.
 */
const workspace = async () =>
  await rendered(() => {
    const [point, setPoint] = useState<ReadOnlyShown>();
    const [theirs, setTheirs] = useState(false);
    const [pageless, setPageless] = useState(false);
    const { controls, onPages } = usePreviewControls(
      { id: "desk" },
      { theirs, shown: point, start: undefined, pageless }
    );
    return (
      <>
        {says("Draft built", () => {
          onPages(["/", "/orders", "/orders/$id"]);
        })}
        {says("Show checkpoint 2", () => {
          setPoint({ point: 2 });
        })}
        {says("Checkpoint opened", () => {
          onPages(["/", "/invoices"]);
        })}
        {says("Back to the draft", () => {
          setPoint(undefined);
        })}
        {says("See theirs", () => {
          setTheirs(true);
        })}
        {says("See mine", () => {
          setTheirs(false);
        })}
        {says("Drop all pages", () => {
          setPageless(true);
        })}
        <PreviewControls {...controls} />
      </>
    );
  });

/** Presses the button that says `name`. */
const pressNamed = async (name: string) => {
  await press(
    [...document.querySelectorAll("button")].find(
      (each) => each.textContent?.trim() === name
    )
  );
};

/** The pages the picker lists now, each its name and path. */
const picked = async (): Promise<string[]> => {
  await press(button("Page: "));
  const listed = options();
  await press(button("Page: "));
  return listed;
};

/** Whether `node` sits inside `parent`. */
const inside = (
  parent: Element | null | undefined,
  node: Element | null | undefined
): boolean =>
  parent !== null &&
  parent !== undefined &&
  node !== null &&
  node !== undefined &&
  parent.contains(node);

describe("the preview's controls", () => {
  afterEach(takenDown);

  it("goes to an address typed, by its page's name, and lists a place with a value it went to", async () => {
    await shown();
    await press(button("Page: "));
    const listed = options();

    // A page that takes a value: picked, the field takes the path before
    // it, for the person to type which.
    await press(option("Orders/orders/…"));
    const before = field()?.value;
    await type("/orders/12");
    const offered = options();
    await press(option("Go to Orders"));
    const now = button("Page: ")?.getAttribute("aria-label");

    await press(button("Page: "));
    const group = document.querySelector(
      '[data-slot="command-group"]'
    )?.textContent;

    expect({ listed, before, offered, now, group }).toStrictEqual({
      listed: ["Home/", "Orders/orders", "Orders/orders/…"],
      before: "/orders/",
      offered: ["Go to Orders/orders/12", "Orders/orders/…"],
      now: "Page: Orders",
      group: "OpenedOrders/orders/12",
    });
  });

  it("says no page has what was typed, and lists Home with nothing typed, before the frame named any page", async () => {
    await shown(["/", "/orders"]);
    await press(button("Page: "));
    await type("/nowhere");
    const typed = {
      options: options(),
      empty: document.body.textContent.includes(
        "No page has that name or address"
      ),
    };
    takenDown();

    await shown([]);
    await press(button("Page: "));
    const untyped = {
      name: button("Page: ")?.getAttribute("aria-label"),
      options: options(),
      empty: document.body.textContent.includes(
        "No page has that name or address"
      ),
    };
    await type("/nowhere");

    expect({
      typed,
      untyped,
      none: {
        options: options(),
        empty: document.body.textContent.includes(
          "No page has that name or address"
        ),
      },
    }).toStrictEqual({
      typed: { options: [], empty: true },
      untyped: { name: "Page: Home", options: ["Home/"], empty: false },
      none: { options: [], empty: true },
    });
  });

  it("offers a page whose first segment is a value only by what was typed, not for every text", async () => {
    await shown(["/", "/orders", "/$slug"]);
    await press(button("Page: "));
    await type("ord");

    expect(options()).toStrictEqual(["Go to Home/ord", "Orders/orders"]);
  });

  it("lists a place gone to only while a page of the App serves it", async () => {
    await shown();
    await press(button("Page: "));
    await type("/orders/12");
    await press(option("Go to Orders"));

    await press(
      [...document.querySelectorAll("button")].find(
        (each) => each.textContent?.trim() === "Drop the order page"
      )
    );
    await press(button("Page: "));

    expect(document.querySelector('[data-slot="command-group"]')).toBeNull();
  });

  it("lists the pages of the build its frame shows, a checkpoint's while one shows, and asks core for nothing", async () => {
    await workspace();
    const before = await picked();
    await pressNamed("Draft built");
    const draft = await picked();
    await pressNamed("Show checkpoint 2");
    const opening = await picked();
    await pressNamed("Checkpoint opened");
    const checkpoint = await picked();
    await pressNamed("Back to the draft");
    const back = await picked();

    expect({ before, draft, opening, checkpoint, back, asked }).toStrictEqual({
      // Until the frame names its build's pages, its `/` alone.
      before: ["Home/"],
      draft: ["Home/", "Orders/orders", "Orders/orders/…"],
      // Never the draft's pages under a checkpoint, while it opens.
      opening: ["Home/"],
      checkpoint: ["Home/", "Invoices/invoices"],
      back: ["Home/"],
      // The pages come with the build: no file of the App is read.
      asked: [],
    });
  });

  it("clears stale pages across live toggles, quick switches, reloads and pageless drafts", async () => {
    await workspace();
    await pressNamed("Draft built");
    await pressNamed("See theirs");
    await pressNamed("See mine");
    const afterTheirs = await picked();

    await pressNamed("Draft built");
    await pressNamed("Show checkpoint 2");
    await pressNamed("Back to the draft");
    const afterQuickSwitch = await picked();

    await pressNamed("Draft built");
    await press(button("Reload"));
    const afterReload = await picked();

    await pressNamed("Draft built");
    await pressNamed("Drop all pages");
    const afterPageless = await picked();

    expect({
      afterTheirs,
      afterQuickSwitch,
      afterReload,
      afterPageless,
    }).toStrictEqual({
      afterTheirs: ["Home/"],
      afterQuickSwitch: ["Home/"],
      afterReload: ["Home/"],
      afterPageless: ["Home/"],
    });
  });

  it("places device width and open in a new tab outside the center pill holding reload and the page picker", async () => {
    let reloads = 0;
    await rendered(() => (
      <PreviewControls
        at="/orders"
        onPage={() => {}}
        onReload={() => {
          reloads += 1;
        }}
        opens="/apps/desk/draft"
        pages={pages}
        width="desktop"
      />
    ));

    const group = document.querySelector('fieldset[aria-label="Preview"]');
    const pill = group?.querySelector('[data-slot="button-group"]');
    const width = button("Preview width");
    const reload = button("Reload");
    const page = button("Page: ");
    const open = group?.querySelector('a[aria-label="Open in a new tab"]');

    await press(reload);

    expect({
      widthInGroup: inside(group, width),
      widthInPill: inside(pill, width),
      reloadInPill: inside(pill, reload),
      pageInPill: inside(pill, page),
      separateButtons: !inside(reload, page) && !inside(page, reload),
      pillChildren: [...(pill?.children ?? [])].map((child) =>
        child.getAttribute("aria-label")
      ),
      separators: group?.querySelectorAll(
        '[data-slot="button-group-separator"]'
      ).length,
      openInGroup: inside(group, open),
      openInPill: inside(pill, open),
      openHref: open?.getAttribute("href"),
      reloads,
    }).toStrictEqual({
      widthInGroup: true,
      widthInPill: false,
      reloadInPill: true,
      pageInPill: true,
      separateButtons: true,
      pillChildren: ["Reload", "Page: Orders"],
      separators: 0,
      openInGroup: true,
      openInPill: false,
      openHref: "/apps/desk/draft/orders",
      reloads: 1,
    });
  });

  it("draws the preview as wide as picked, kept in the address", async () => {
    const router = await shown();
    await press(button("Preview width"));
    await press(
      [...document.querySelectorAll('[role="menuitemradio"]')].find(
        (each) => each.textContent?.trim() === "Phone"
      )
    );

    expect({
      shown: button("Preview width")?.getAttribute("aria-label"),
      address: router.state.location.search.width,
    }).toStrictEqual({
      shown: "Preview width: Phone",
      address: "phone",
    });
  });

  it("places preview controls in the dedicated centered header slot separate from the way back and the actions", async () => {
    await rendered(() => (
      <SidebarProvider defaultOpen>
        <ItemShell
          bar={
            <ItemBar
              actions={
                <>
                  <button type="button">Share</button>
                  <button type="button">Publish</button>
                </>
              }
              back={{ label: "Apps", to: "/apps" }}
              middle={
                <PreviewControls
                  at="/"
                  onPage={() => {}}
                  onReload={() => {}}
                  opens="/apps/desk/draft"
                  pages={pages}
                  width="desktop"
                />
              }
              name="Blockworld"
              state={<span>Test data</span>}
              status={<output>Updating…</output>}
            />
          }
        >
          <div />
        </ItemShell>
      </SidebarProvider>
    ));

    const header = document.querySelector<HTMLElement>(
      '[data-slot="app-shell-header"]'
    );
    const start = header?.querySelector('[data-slot="site-header-start"]');
    const center = header?.querySelector('[data-slot="site-header-center"]');
    const end = header?.querySelector('[data-slot="site-header-end"]');
    const back = header?.querySelector('a[aria-label="Back to Apps"]');
    const group = header?.querySelector('fieldset[aria-label="Preview"]');
    const status = header?.querySelector("output");
    const publish = [...(header?.querySelectorAll("button") ?? [])].find(
      (each) => each.textContent?.trim() === "Publish"
    );

    expect({
      slots: [...(header?.children ?? [])].map((child) =>
        child instanceof HTMLElement ? child.dataset.slot : undefined
      ),
      backInStart: inside(start, back),
      testDataInStart: start?.textContent?.includes("Test data") ?? false,
      controlsInStart: inside(start, group),
      controlsInCenter: inside(center, group),
      statusInEnd: inside(end, status),
      publishInEnd: inside(end, publish),
    }).toStrictEqual({
      slots: ["site-header-start", "site-header-center", "site-header-end"],
      backInStart: true,
      testDataInStart: true,
      controlsInStart: false,
      controlsInCenter: true,
      statusInEnd: true,
      publishInEnd: true,
    });
  });

  it("balances centered bars without actions, keeps collapsed sidebar triggers reachable, and places uncentered status after the way back", async () => {
    await rendered(() => (
      <SidebarProvider defaultOpen={false}>
        <ItemShell
          bar={
            <ItemBar
              back={{ label: "Apps", to: "/apps" }}
              middle={
                <PreviewControls
                  at="/"
                  onPage={() => {}}
                  onReload={() => {}}
                  opens="/apps/desk/draft"
                  pages={pages}
                  width="desktop"
                />
              }
              name="Blockworld"
            />
          }
        >
          <div />
        </ItemShell>
      </SidebarProvider>
    ));

    const centeredHeader = document.querySelector<HTMLElement>(
      '[data-slot="app-shell-header"]'
    );
    const centeredStart = centeredHeader?.querySelector(
      '[data-slot="site-header-start"]'
    );
    const trigger = centeredHeader?.querySelector(
      '[data-slot="sidebar-trigger"]'
    );
    const centeredOnly = {
      slots: [...(centeredHeader?.children ?? [])].map((child) =>
        child instanceof HTMLElement ? child.dataset.slot : undefined
      ),
      triggerReachable:
        inside(centeredStart, trigger) && trigger?.closest("[inert]") === null,
    };

    takenDown();

    await rendered(() => (
      <SidebarProvider defaultOpen>
        <ItemShell
          bar={
            <ItemBar
              actions={<button type="button">Settings</button>}
              back={{ label: "Apps", to: "/apps" }}
              name="Blockworld"
              status={<output>Updating…</output>}
            />
          }
        >
          <div />
        </ItemShell>
      </SidebarProvider>
    ));

    const uncenteredHeader = document.querySelector<HTMLElement>(
      '[data-slot="app-shell-header"]'
    );
    const uncenteredStart = uncenteredHeader?.querySelector(
      '[data-slot="site-header-start"]'
    );
    const uncenteredEnd = uncenteredHeader?.querySelector(
      '[data-slot="site-header-end"]'
    );
    const status = uncenteredHeader?.querySelector("output");

    expect({
      centeredOnly,
      statusWithoutCenter: {
        slots: [...(uncenteredHeader?.children ?? [])].map((child) =>
          child instanceof HTMLElement ? child.dataset.slot : undefined
        ),
        statusInStart: inside(uncenteredStart, status),
        statusInEnd: inside(uncenteredEnd, status),
      },
    }).toStrictEqual({
      centeredOnly: {
        slots: ["site-header-start", "site-header-center", "site-header-end"],
        triggerReachable: true,
      },
      statusWithoutCenter: {
        slots: ["site-header-start", "site-header-end"],
        statusInStart: true,
        statusInEnd: false,
      },
    });
  });
});
