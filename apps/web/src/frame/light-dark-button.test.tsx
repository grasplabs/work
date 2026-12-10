// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { LightDarkButton } from "./light-dark-button.tsx";
import { readTheme } from "./theme.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const mount = (systemDark: boolean) => {
  const media = Object.assign(new EventTarget(), { matches: systemDark });
  vi.stubGlobal("matchMedia", () => media);
  localStorage.clear();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      <I18nProvider i18n={i18n}>
        <LightDarkButton owner="interview" />
      </I18nProvider>
    );
  });
  return {
    button: () => {
      const found = host.querySelector("button");
      if (found === null) {
        throw new Error("Expected light/dark button");
      }
      return found;
    },
    setSystemDark: (next: boolean) => {
      act(() => {
        media.matches = next;
        media.dispatchEvent(new Event("change"));
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
};

describe("the onboarding and interview light/dark button", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("flips straight between light and dark without a system state", () => {
    const view = mount(false);
    expect(view.button().getAttribute("aria-label")).toBe("Switch to dark");
    act(() => {
      view.button().click();
    });
    expect(readTheme("interview")).toBe("dark");
    expect(view.button().getAttribute("aria-label")).toBe("Switch to light");
    act(() => {
      view.button().click();
    });
    expect(readTheme("interview")).toBe("light");
    expect(view.button().getAttribute("aria-label")).toBe("Switch to dark");
    view.unmount();
  });

  it("starts from a dark system preference and switches straight to light on first press", () => {
    const view = mount(true);
    expect(view.button().getAttribute("aria-label")).toBe("Switch to light");
    act(() => {
      view.button().click();
    });
    expect(readTheme("interview")).toBe("light");
    expect(view.button().getAttribute("aria-label")).toBe("Switch to dark");
    view.unmount();
  });

  it("follows system colour scheme changes until the person chooses", () => {
    const view = mount(false);
    expect(view.button().getAttribute("aria-label")).toBe("Switch to dark");
    view.setSystemDark(true);
    expect(view.button().getAttribute("aria-label")).toBe("Switch to light");
    view.unmount();
  });
});
