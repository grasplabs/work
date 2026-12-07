// @vitest-environment happy-dom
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
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { PreviewControls, usePreviewWidth } from "./preview-controls.tsx";

// The preview's controls in the App's bar (preview-controls.tsx), as a
// builder uses them: the page shown, found by name or by an address typed,
// a page that takes a value, the places gone to, and how wide it is drawn,
// kept in the address.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** The App's pages, as its route files name them. */
const pages = ["/", "/orders", "/orders/$orderId"];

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

/** Takes the controls down. */
const takenDown = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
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

  it("says no page has what was typed, and lists nothing for an App with no pages", async () => {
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

    expect({
      typed,
      none: {
        name: button("Page: ")?.getAttribute("aria-label"),
        options: options(),
        empty: document.body.textContent.includes(
          "No page has that name or address"
        ),
      },
    }).toStrictEqual({
      typed: { options: [], empty: true },
      none: { name: "Page: Home", options: [], empty: true },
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
});
