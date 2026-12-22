// @vitest-environment happy-dom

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
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { withSessionOn } from "../test-core.ts";
import { Composer } from "./composer.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const nothing = () => {
  // Nothing is typed or sent here.
};

/** The box, on a page of its own. */
const boxOf = async (compact: boolean): Promise<HTMLElement> => {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <Composer
          busy={false}
          compact={compact}
          model="openai/gpt-5"
          models={["openai/gpt-5"]}
          onAttach={nothing}
          onModel={nothing}
          onSend={nothing}
          onText={nothing}
          plan={{ on: false, disabled: false, onToggle: nothing }}
          text=""
        />
      ),
    }),
    history: createMemoryHistory(),
    // SAFETY: the box reads nothing else of the connection.
    context: { core: { withSession: withSessionOn({}) } },
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  await act(async () => {
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  return host;
};

/** What the open tooltip says, if one is open. */
const told = () =>
  document.querySelector('[role="tooltip"][data-open]')?.textContent;

/** The names of the box's controls, in their order, by the side they stand at. */
const controlsOf = async (compact: boolean) => {
  const host = await boxOf(compact);
  return [...host.querySelectorAll('[data-slot="prompt-input-tools"]')].map(
    (side) =>
      [...side.querySelectorAll("button")].map(
        (button) => button.getAttribute("aria-label") ?? button.textContent
      )
  );
};

describe("the box's controls", () => {
  it("stand together at the start of their own row, with Send alone at its end", async () => {
    await expect(controlsOf(false)).resolves.toStrictEqual([
      ["Add", "Build", "Model: GPT-5. Change model", "Dictate"],
      ["Send"],
    ]);
  });

  it("keep what answers and the microphone by Send in one row with the words", async () => {
    await expect(controlsOf(true)).resolves.toStrictEqual([
      ["Add", "Build"],
      ["Model: GPT-5. Change model", "Dictate", "Send"],
    ]);
  });

  it.each([
    ["in one row", true],
    ["in a row of their own", false],
  ])(
    "tell the model's name on focus only while a narrow box folds it away, %s",
    async (_, compact) => {
      const host = await boxOf(compact);
      const model = host.querySelector<HTMLElement>(
        'button[aria-label^="Model: "]'
      );
      const name = [...(model?.querySelectorAll("span") ?? [])].find(
        (part) => part.childElementCount === 0 && part.textContent === "GPT-5"
      );
      const focus = () => {
        act(() => {
          document.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
          );
          model?.focus();
        });
      };

      // Keyboard focus opens a tooltip at once, so none now is none at all.
      focus();
      expect(told()).toBeUndefined();
      act(() => {
        model?.blur();
      });
      name?.style.setProperty("display", "none");
      focus();

      await vi.waitFor(() => {
        expect(told()).toBe("GPT-5");
      });
    }
  );
});
