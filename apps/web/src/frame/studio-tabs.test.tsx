// @vitest-environment happy-dom
import { CodeIcon, EyeIcon } from "@grasp-os/ui/lib/icons";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { StudioTabs } from "./studio-tabs.tsx";

// A studio's views, whose words give way to their icons where the bar is
// narrow: each is still named, and says its name under a pointer and on
// keyboard focus.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** The views' buttons, `view` shown, `waiting` things in Code. */
const shown = async ({
  view = "preview",
  waiting,
  onPick = () => {},
}: {
  view?: "preview" | "code" | "none";
  waiting?: number;
  onPick?: (view: "preview" | "code") => void;
} = {}): Promise<HTMLElement[]> => {
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <StudioTabs
          icons={{ preview: EyeIcon, code: CodeIcon }}
          names={{ preview: "Preview", code: "Code" }}
          onPick={onPick}
          order={["preview", "code"]}
          view={view === "none" ? undefined : view}
          waiting={
            waiting === undefined
              ? undefined
              : { view: "code", count: waiting, label: "Code, some waiting" }
          }
        />
      </I18nProvider>
    );
    await Promise.resolve();
  });
  return [
    ...document.querySelectorAll<HTMLElement>(
      "[data-slot='toggle-group'] button"
    ),
  ];
};

describe("a studio's views", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("names each view, and says its name on keyboard focus", async () => {
    const views = await shown();
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
      );
      views[1]?.focus();
      await Promise.resolve();
    });

    expect({
      named: views.map((each) => each.getAttribute("aria-label")),
      said: document.querySelector('[role="tooltip"][data-open]')?.textContent,
    }).toStrictEqual({ named: ["Preview", "Code"], said: "Code" });
  });

  it("presses none of them where the page shows something else, each still a press or an arrow key away", async () => {
    const warned = vi.spyOn(console, "warn");
    const picked: string[] = [];
    const views = await shown({
      view: "none",
      onPick: (view) => {
        picked.push(view);
      },
    });
    const pressed = views.map((each) => each.getAttribute("aria-pressed"));
    const stops = views.map((each) => each.tabIndex);
    await act(async () => {
      views[0]?.focus();
      views[0]?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
      );
      await Promise.resolve();
    });
    const focused = document.activeElement?.getAttribute("aria-label");
    await act(async () => {
      for (const each of views) {
        each.click();
      }
      await Promise.resolve();
    });

    // UI SDK says there what a control or its tooltip is short of.
    const warnings = warned.mock.calls.flat();
    warned.mockRestore();

    expect({ pressed, stops, focused, picked, warnings }).toStrictEqual({
      pressed: ["false", "false"],
      stops: [0, -1],
      focused: "Code",
      picked: ["preview", "code"],
      warnings: [],
    });
  });

  it.each([
    [2, "Code, some waiting", "Code2"],
    [0, "Code", "Code"],
  ])(
    "counts the %i things that wait in a view, and names it so",
    async (count, name, words) => {
      const [preview, code] = await shown({ waiting: count });

      expect({
        preview: preview?.getAttribute("aria-label"),
        code: code?.getAttribute("aria-label"),
        words: code?.textContent,
      }).toStrictEqual({ preview: "Preview", code: name, words });
    }
  );
});
