// The kit's theme and the utilities its demos use, so layouts measure as
// on a page.
import "./kit.css";
import type { ComponentType } from "react";
import { StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import type { Locator } from "vite-plus/test/browser";

import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "../src/components/input-otp.tsx";
import {
  Sidebar,
  SidebarContent,
  SidebarProvider,
  SidebarTrigger,
} from "../src/components/sidebar.tsx";
import { demos } from "./catalog/demos.ts";
import { loadExample } from "./catalog/examples.ts";
import type { ExampleName } from "./catalog/examples.ts";
import {
  componentOverlays,
  desktop,
  exampleOverlays,
  phone,
} from "./catalog/overlays.ts";
import type { Overlay, Target } from "./catalog/overlays.ts";
import { submissionRefused } from "./frame-refusals.ts";

// Every component in the UI kit, and every example of composing them,
// rendered under a page heading in a real Chromium: each has names for its
// controls, a visible focus from the keyboard, no sideways scroll on a
// phone, overlays that open from the keyboard and close with Escape, and a
// dark theme. The list is the kit's demos and examples, which
// test/catalog.test.ts holds to the components directory, so a component
// added to the kit is checked without touching this file.

/**
 * The theme's dark side, through its `dark` class, which an App page's
 * frame sets as the person's theme (@grasp-os/runtime's page-runtime.ts).
 */
const setDark = (dark: boolean): void => {
  document.documentElement.classList.toggle("dark", dark);
};

const pages: {
  name: string;
  heading: string;
  load: () => Promise<ComponentType>;
  overlays: readonly Overlay[];
}[] = [
  ...Object.entries(demos).map(([name, Demo]) => ({
    name,
    heading: name,
    load: async () => await Promise.resolve(Demo),
    overlays: componentOverlays(name),
  })),
  ...Object.keys(loadExample).map((name) => ({
    name: `example ${name}`,
    heading: name,
    overlays: exampleOverlays(name),
    // SAFETY: a key of loadExample.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    load: loadExample[name as ExampleName],
  })),
];

let mounted: Root | undefined;

/** Renders `Content` under a page heading, in the app's providers. */
const render = (heading: string, Content: ComponentType): void => {
  const container = document.createElement("div");
  document.body.append(container);
  mounted = createRoot(container);
  flushSync(() => {
    mounted?.render(
      <StrictMode>
        <main className="mx-auto flex max-w-3xl flex-col gap-6 p-6">
          <h1 className="text-2xl font-semibold tracking-tight">{heading}</h1>
          <div data-catalog-content="" data-testid="catalog-content">
            <Content />
          </div>
        </main>
      </StrictMode>
    );
  });
};

/** The element `target` names (test/catalog/overlays.ts). */
const locate = (target: Target): Locator => {
  if ("text" in target) {
    return page.getByText(target.text);
  }
  const within =
    "inMain" in target && target.inMain === true
      ? page.getByRole("main")
      : page;
  return within.getByRole(target.role, {
    name: target.name,
    exact: "exact" in target ? target.exact : undefined,
  });
};

/** The roles of controls, each of which needs a name. */
const namedRoles = [
  "button",
  "checkbox",
  "combobox",
  "link",
  "listbox",
  "menuitem",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "img",
] as const;

const expectNamedControls = async (within: Locator): Promise<void> => {
  for (const role of namedRoles) {
    for (const control of within.getByRole(role).all()) {
      // oxlint-disable-next-line no-await-in-loop -- one control at a time keeps a failure readable
      await expect.element(control).toHaveAccessibleName(/\S/u);
    }
  }
};

const controlCount = (main: Locator): number =>
  namedRoles.reduce(
    (count, role) => count + main.getByRole(role).elements().length,
    0
  );

/**
 * Help and error text under a field is read out with its control: each
 * one's id is in some control's aria-describedby.
 */
const expectConnectedHints = (main: Locator): void => {
  const root = main.element();
  const loose = [
    ...root.querySelectorAll(
      '[data-slot="field-description"], [data-slot="field-error"]'
    ),
  ]
    .filter(
      (hint) =>
        hint.id === "" ||
        root.querySelector(`[aria-describedby~="${hint.id}"]`) === null
    )
    .map((hint) => hint.textContent);
  expect(loose).toStrictEqual([]);
};

// Polled: content that sizes itself to the viewport, such as a chart,
// re-lays out a frame after the viewport changes.
const expectNoSidewaysScroll = async (): Promise<void> => {
  await expect
    .poll(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth
    )
    .toBeLessThanOrEqual(0);
};

/**
 * What an element and its nearest ancestors look like, once their
 * transitions are done. Read with focus and again without, it shows whether
 * focus is visible, wherever the component draws its ring.
 */
const lookOf = async (node: Element): Promise<string> => {
  await Promise.all(
    document
      .getAnimations()
      .filter((animation) => animation instanceof CSSTransition)
      .map(async (animation) => await animation.finished.catch(() => null))
  );
  const looks: string[] = [];
  let current: Element | null = node;
  for (let depth = 0; current !== null && depth < 4; depth += 1) {
    const style = getComputedStyle(current);
    looks.push(
      [
        style.outlineStyle,
        style.outlineColor,
        style.boxShadow,
        style.borderColor,
        style.backgroundColor,
      ].join(" ")
    );
    current = current.parentElement;
  }
  return looks.join(" | ");
};

/** Whether `node` takes text, which shows its focus with the caret, ring or not. */
const takesText = (node: Element): boolean =>
  node instanceof HTMLTextAreaElement ||
  (node instanceof HTMLInputElement &&
    ![
      "button",
      "checkbox",
      "color",
      "file",
      "radio",
      "range",
      "reset",
      "submit",
    ].includes(node.type)) ||
  (node instanceof HTMLElement && node.isContentEditable);

const expectVisibleKeyboardFocus = async (main: Locator): Promise<void> => {
  const root = main.element();
  const focusable = root.querySelectorAll(
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])'
  ).length;
  await userEvent.keyboard("{Tab}");
  const focused = document.activeElement;
  const inside = focused !== null && root.contains(focused);
  // Nothing to focus, nothing focused; something to focus, focus lands in it.
  expect(inside).toBe(focusable > 0);
  if (!inside || takesText(focused)) {
    return;
  }
  const withFocus = await lookOf(focused);
  if (focused instanceof HTMLElement || focused instanceof SVGElement) {
    focused.blur();
  }
  await expect(lookOf(focused)).resolves.not.toBe(withFocus);
};

/** Waits until `locator` shows nothing: gone, or there but not visible. */
const expectHidden = async (locator: Locator): Promise<void> => {
  await expect
    .poll(() => locator.query()?.checkVisibility() ?? false)
    .toBe(false);
};

const openOverlay = async (
  trigger: Locator,
  open: Overlay["open"]
): Promise<void> => {
  if (open === "hover") {
    await userEvent.hover(trigger);
  } else if (open === "right click") {
    await userEvent.click(trigger, { button: "right" });
  } else {
    const element = trigger.element();
    if (element instanceof HTMLElement) {
      element.focus();
    }
    if (open === "focus") {
      // Focus from the keyboard, which is what opens a tooltip: away and back.
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      await userEvent.keyboard("{Tab}");
    } else {
      await userEvent.keyboard(`{${open}}`);
    }
  }
};

const expectOverlayOpensAndCloses = async (overlay: Overlay): Promise<void> => {
  if (overlay.viewport !== undefined) {
    await page.viewport(overlay.viewport.width, overlay.viewport.height);
  }
  const trigger = locate(overlay.trigger);
  await openOverlay(trigger, overlay.open);
  const opened = locate(overlay.opened);
  await expect.element(opened).toBeVisible();
  await expectNamedControls(opened);
  await userEvent.keyboard("{Escape}");
  await expectHidden(opened);
  // Opened from the keyboard, focus goes back where it was.
  if (overlay.open !== "hover" && overlay.open !== "right click") {
    await expect.element(trigger).toHaveFocus();
  }
  if (overlay.viewport !== undefined) {
    await page.viewport(desktop.width, desktop.height);
  }
};

/** Focuses `locator`'s element, as a person's Tab would reach it. */
const focus = (locator: Locator): void => {
  const element = locator.element();
  if (element instanceof HTMLElement) {
    element.focus();
  }
};

/** The day the focused calendar button stands for. */
const focusedDay = (): string | undefined =>
  document.activeElement instanceof HTMLElement
    ? document.activeElement.dataset.day
    : undefined;

/** Keyboard behaviour particular to a component, checked on its page. */
const keyboardChecks: Record<string, () => Promise<void>> = {
  // A vertical group moves with the up and down arrows, which only works
  // when the orientation reaches Base UI, not just the styles.
  "toggle-group": async () => {
    const alignment = page.getByRole("group", { name: "Alignment" });
    focus(alignment.getByRole("button", { name: "Left" }));
    await userEvent.keyboard("{ArrowDown}");
    await expect
      .element(alignment.getByRole("button", { name: "Center" }))
      .toHaveFocus();
  },
  // The arrow keys move the focus from day to day: the day button has the
  // ref its focus effect needs.
  calendar: async () => {
    const days = page.getByRole("grid").getByRole("button");
    focus(days.nth(10));
    const from = focusedDay();
    await userEvent.keyboard("{ArrowRight}");
    await expect.poll(focusedDay).not.toBe(from);
  },
  // A single value is one thumb.
  slider: async () => {
    await expect
      .poll(() => page.getByRole("main").getByRole("slider").elements().length)
      .toBe(1);
  },
};

/** The chart demo's first bar. */
const chartBar = (): Element | null =>
  document.querySelector("[data-slot=chart] .recharts-bar-rectangle path");

/** What an App page's frame does on any read or write of document.cookie. */
const cookieRefused = (): never => {
  throw new DOMException(
    "The document is sandboxed and lacks the 'allow-same-origin' flag.",
    "SecurityError"
  );
};

/** Whether the sidebar is expanded or collapsed. */
const sidebarState = (): string | undefined => {
  const sidebar = document.querySelector("[data-slot=sidebar][data-state]");
  return sidebar instanceof HTMLElement ? sidebar.dataset.state : undefined;
};

const bodyBackground = (): string =>
  getComputedStyle(document.body).backgroundColor;

/** The theme's five chart colours as the page draws them: red, green and blue of each, drawn on a canvas. */
const chartColours = (): [number, number, number][] => {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  return [1, 2, 3, 4, 5].map((at) => {
    const probe = document.createElement("span");
    probe.style.color = `var(--chart-${at})`;
    document.body.append(probe);
    if (context === null) {
      return [0, 0, 0];
    }
    context.fillStyle = getComputedStyle(probe).color;
    context.fillRect(0, 0, 1, 1);
    const [red = 0, green = 0, blue = 0] = context.getImageData(
      0,
      0,
      1,
      1
    ).data;
    probe.remove();
    return [red, green, blue];
  });
};

describe("the UI kit", () => {
  afterEach(() => {
    mounted?.unmount();
    mounted = undefined;
    document.body.replaceChildren();
    setDark(false);
  });

  it.each(pages.map((shown) => [shown.name, shown] as const))(
    "%s is accessible in light and dark, on a phone and a desktop",
    async (name, { heading, load, overlays }) => {
      setDark(false);
      await page.viewport(phone.width, phone.height);
      render(heading, await load());
      const main = page.getByRole("main");
      await expect
        .element(
          main.getByRole("heading", { level: 1, name: heading, exact: true })
        )
        .toBeVisible();
      // The demo or example itself, which on an example page loads after
      // the heading: every check below reads it.
      await expect.element(page.getByTestId("catalog-content")).toBeVisible();
      // An example composes controls; a component's demo may show none.
      expect(
        controlCount(main) > 0 || !name.startsWith("example ")
      ).toBeTruthy();
      await expectNoSidewaysScroll();
      await expectNamedControls(main);
      expectConnectedHints(main);

      await page.viewport(desktop.width, desktop.height);
      await expectNoSidewaysScroll();
      await expectVisibleKeyboardFocus(main);
      for (const overlay of overlays) {
        // oxlint-disable-next-line no-await-in-loop -- one overlay open at a time
        await expectOverlayOpensAndCloses(overlay);
      }
      await keyboardChecks[name]?.();

      const light = bodyBackground();
      setDark(true);
      await expect.poll(bodyBackground).not.toBe(light);
      await expectNamedControls(main);
      await page.viewport(phone.width, phone.height);
      await expectNoSidewaysScroll();
    }
  );

  it("data-table narrows its rows by the search and the team filter, as its query is asked", async () => {
    await page.viewport(desktop.width, desktop.height);
    const { "data-table": DataTable } = demos;
    if (DataTable === undefined) {
      throw new Error("No data-table demo");
    }
    render("data-table", DataTable);
    const main = page.getByRole("main");
    const shown = (name: string) =>
      main.getByRole("cell", { name, exact: true }).elements().length > 0;
    await expect.poll(() => shown("Ada")).toBeTruthy();

    await userEvent.fill(main.getByRole("searchbox"), "gr");
    await expect
      .poll(() => ({ ada: shown("Ada"), grace: shown("Grace") }))
      .toStrictEqual({ ada: false, grace: true });

    await userEvent.clear(main.getByRole("searchbox"));
    await userEvent.selectOptions(main.getByRole("combobox"), "support");
    await expect
      .poll(() => ({ ada: shown("Ada"), grace: shown("Grace") }))
      .toStrictEqual({ ada: false, grace: true });
  });

  // What an App page's frame refuses (core's http/security-headers.ts,
  // pageFramePolicy): innerHTML, under Trusted Types with no policy, and
  // cookies, in its opaque origin. Each refusal is made here as the frame
  // makes it, a throw, around the kit's changes that avoid it
  // (packages/app-kit/local-changes.json).
  it("chart colours its series from its config without innerHTML, as an App's frame allows", async () => {
    const innerHtml = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "innerHTML"
    );
    Object.defineProperty(Element.prototype, "innerHTML", {
      configurable: true,
      get(this: Element): string {
        const read: unknown = innerHtml?.get?.call(this);
        return typeof read === "string" ? read : "";
      },
      set: () => {
        throw new TypeError("This document requires 'TrustedHTML' assignment.");
      },
    });
    try {
      await page.viewport(desktop.width, desktop.height);
      const { chart: Chart } = demos;
      if (Chart === undefined) {
        throw new Error("No chart demo");
      }
      render("chart", Chart);
      await expect.poll(chartBar).not.toBeNull();
      const probe = document.createElement("span");
      probe.style.color = "var(--chart-1)";
      document.body.append(probe);
      const expected = getComputedStyle(probe).color;
      const element = chartBar();
      expect(element === null ? "" : getComputedStyle(element).fill).toBe(
        expected
      );
    } finally {
      if (innerHtml !== undefined) {
        Object.defineProperty(Element.prototype, "innerHTML", innerHtml);
      }
    }
  });

  // The registry's neutral base colour makes its five chart colours five
  // greys, which tell a chart's series apart by lightness alone; the kit's
  // are the registry's chromatic chart palette
  // (packages/app-kit/local-changes.json).
  it("charts tell their five series apart by colour, in the light theme and the dark", () => {
    const themes = [false, true].map((dark) => {
      setDark(dark);
      const colours = chartColours();
      return {
        distinct: new Set(colours.map((colour) => colour.join(","))).size,
        // Each a hue, not a grey: its channels apart.
        hued: colours.every(
          (colour) => Math.max(...colour) - Math.min(...colour) >= 48
        ),
      };
    });
    setDark(false);

    expect(themes).toStrictEqual([
      { distinct: 5, hued: true },
      { distinct: 5, hued: true },
    ]);
  });

  it("sidebar opens and closes without a cookie, as an App's frame allows", async () => {
    const cookie = Object.getOwnPropertyDescriptor(
      Document.prototype,
      "cookie"
    );
    Object.defineProperty(Document.prototype, "cookie", {
      configurable: true,
      get: cookieRefused,
      set: cookieRefused,
    });
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => {
      errors.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", onError);
    try {
      await page.viewport(desktop.width, desktop.height);
      render("sidebar", () => (
        <SidebarProvider>
          <Sidebar collapsible="offcanvas">
            <SidebarContent>Pages</SidebarContent>
          </Sidebar>
          <SidebarTrigger />
        </SidebarProvider>
      ));
      expect(sidebarState()).toBe("expanded");
      await userEvent.click(
        page.getByRole("button", { name: "Toggle Sidebar" })
      );
      await expect.poll(sidebarState).toBe("collapsed");
      expect(errors).toStrictEqual([]);
    } finally {
      window.removeEventListener("error", onError);
      if (cookie !== undefined) {
        Object.defineProperty(Document.prototype, "cookie", cookie);
      }
    }
  });

  // input-otp widens its input 40 px past the field's row for a password
  // manager's badge as the field takes focus (and 2 and 5 s later),
  // wherever the page has 40 px of room beside it: its check for a badge
  // finds one on any page, badge or not, as the field lets the pointer
  // through to its input. The kit's field never widens: widened on a
  // desktop, it scrolled a phone-width page sideways once the page
  // narrowed, until input-otp's next check.
  it("input-otp stays inside its row after focus, and inside a phone's page", async () => {
    await page.viewport(desktop.width, desktop.height);
    // input-otp's timers from its mount on, on the test's clock.
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
    let widened: number;
    try {
      render("input-otp", () => (
        <InputOTP maxLength={6} aria-label="Code">
          <InputOTPGroup>
            {[0, 1, 2, 3, 4, 5].map((index) => (
              <InputOTPSlot key={index} index={index} />
            ))}
          </InputOTPGroup>
        </InputOTP>
      ));
      const input = page.getByRole("textbox", { name: "Code" }).element();
      if (input instanceof HTMLElement) {
        input.focus();
      }
      expect(document.activeElement).toBe(input);
      await vi.advanceTimersByTimeAsync(6000);
      const fieldRight =
        input.parentElement?.getBoundingClientRect().right ?? 0;
      widened = input.getBoundingClientRect().right - fieldRight;
    } finally {
      vi.useRealTimers();
    }
    await page.viewport(phone.width, phone.height);
    expect({
      widened,
      sideways:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    }).toStrictEqual({ widened: 0, sideways: 0 });
  });

  it("questionnaire finishes with its onSubmit though nothing submits a form, as in an App's frame", async () => {
    window.addEventListener("submit", submissionRefused, true);
    try {
      await page.viewport(desktop.width, desktop.height);
      const { questionnaire: Questionnaire } = demos;
      if (Questionnaire === undefined) {
        throw new Error("No questionnaire demo");
      }
      render("questionnaire", Questionnaire);
      await userEvent.click(page.getByRole("radio", { name: "Cost" }));
      await userEvent.click(page.getByRole("button", { name: "Save answer" }));
      await expect
        .element(page.getByRole("status", { name: "Answer" }))
        .toHaveTextContent("cost");
    } finally {
      window.removeEventListener("submit", submissionRefused, true);
    }
  });

  it("questionnaire keeps its onSubmit from running while a required question is unanswered", async () => {
    window.addEventListener("submit", submissionRefused, true);
    try {
      await page.viewport(desktop.width, desktop.height);
      const { questionnaire: Questionnaire } = demos;
      if (Questionnaire === undefined) {
        throw new Error("No questionnaire demo");
      }
      render("questionnaire", Questionnaire);
      await userEvent.click(page.getByRole("button", { name: "Save answer" }));
      // Its own checks ran (the error shows), and its onSubmit didn't.
      await expect
        .element(page.getByText("Choose an answer to continue."))
        .toBeVisible();
      await expect
        .element(page.getByRole("status", { name: "Answer" }))
        .toHaveTextContent("Not answered");
    } finally {
      window.removeEventListener("submit", submissionRefused, true);
    }
  });
});
