// @vitest-environment happy-dom

import type { ChatQuestionCredential } from "@grasp-os/shared/models";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSpeechButton,
  PromptInputTextarea,
} from "@grasp-os/ui/components/prompt-input";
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

import { withSessionOn } from "../../testing/test-core.ts";
import { Composer } from "./composer.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const nothing = () => {
  // Nothing is typed or sent here.
};

/** The names of the box's controls, in their order, by the side they stand at. */
const controlsOf = async (text: string) => {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <Composer
          busy={false}
          model="openai/gpt-5"
          models={["openai/gpt-5"]}
          onAttach={nothing}
          onModel={nothing}
          onSend={nothing}
          onText={nothing}
          plan={{ on: false, disabled: false, onToggle: nothing }}
          text={text}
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
  return [...host.querySelectorAll('[data-slot="prompt-input-tools"]')].map(
    (side) =>
      [...side.querySelectorAll("button")].map(
        (button) => button.getAttribute("aria-label") ?? button.textContent
      )
  );
};

describe("the box's controls", () => {
  it("leave what answers out while nothing is typed", async () => {
    await expect(controlsOf("")).resolves.toStrictEqual([
      ["Add", "Build"],
      ["Dictate", "Send"],
    ]);
  });

  it("have what answers and the microphone by Send once something is", async () => {
    await expect(controlsOf("Hi")).resolves.toStrictEqual([
      ["Add", "Build"],
      ["Model: GPT-5. Change model", "Dictate", "Send"],
    ]);
  });

  it("groups Personal AI and the company's AI models separately and reports the picked payer", async () => {
    const picked: [string, ChatQuestionCredential | undefined][] = [];
    const onModel = vi.fn<
      (chosen: string, credential?: ChatQuestionCredential) => void
    >((chosen, credential) => {
      picked.push([chosen, credential]);
    });
    const shared = "anthropic/claude-sonnet-5-5";
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <Composer
            busy={false}
            credential="personal"
            model={shared}
            models={[shared]}
            onAttach={nothing}
            onModel={onModel}
            onSend={nothing}
            onText={nothing}
            organizationModels={[shared, "openai/gpt-5"]}
            personalModels={[shared]}
            plan={{ on: false, disabled: false, onToggle: nothing }}
            text="Hi"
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
    const trigger = host.querySelector(
      'button[aria-label="Model: Sonnet 5.5 (My AI). Change model"]'
    );
    expect(trigger?.textContent).toBe("Sonnet 5.5 · My AI");
    await act(async () => {
      if (trigger instanceof HTMLButtonElement) {
        trigger.click();
      }
      await Promise.resolve();
    });
    const items = [...document.body.querySelectorAll('[role="menuitemradio"]')];
    expect(items.map((item) => item.textContent)).toStrictEqual([
      "Sonnet 5.5",
      "Sonnet 5.5",
      "GPT-5",
    ]);
    const [, orgSonnet] = items;
    await act(async () => {
      if (orgSonnet instanceof HTMLElement) {
        orgSonnet.click();
      }
      await Promise.resolve();
    });
    expect(picked).toStrictEqual([[shared, "organization"]]);
  });

  it("shows the crossed-out microphone and switches to Unmute while dictation is muted", async () => {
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
        <PromptInput compact>
          <PromptInputBody>
            <PromptInputTextarea aria-label="Your question" />
          </PromptInputBody>
          <PromptInputFooter>
            <PromptInputSpeechButton listening />
          </PromptInputFooter>
        </PromptInput>
      );
      await Promise.resolve();
    });
    const mute = () =>
      host.querySelector<HTMLButtonElement>(
        '[data-slot="prompt-input-dictation-mute"]'
      );
    const iconOf = () => mute()?.querySelector("svg")?.innerHTML ?? "";
    const before = {
      label: mute()?.getAttribute("aria-label"),
      pressed: mute()?.getAttribute("aria-pressed"),
      icon: iconOf(),
    };
    await act(async () => {
      mute()?.click();
      await Promise.resolve();
    });
    const muted = {
      label: mute()?.getAttribute("aria-label"),
      pressed: mute()?.getAttribute("aria-pressed"),
      icon: iconOf(),
    };
    await act(async () => {
      mute()?.click();
      await Promise.resolve();
    });
    const after = {
      label: mute()?.getAttribute("aria-label"),
      pressed: mute()?.getAttribute("aria-pressed"),
      icon: iconOf(),
    };

    expect({
      beforeLabel: before.label,
      beforePressed: before.pressed,
      mutedLabel: muted.label,
      mutedPressed: muted.pressed,
      changedIcon: before.icon !== "" && muted.icon !== before.icon,
      restoredLabel: after.label,
      restoredPressed: after.pressed,
      restoredIcon: after.icon === before.icon,
    }).toStrictEqual({
      beforeLabel: "Mute",
      beforePressed: null,
      mutedLabel: "Unmute",
      mutedPressed: null,
      changedIcon: true,
      restoredLabel: "Mute",
      restoredPressed: null,
      restoredIcon: true,
    });
  });
});
