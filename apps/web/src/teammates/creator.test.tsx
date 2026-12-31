import type { Suggested } from "@grasp-os/shared/teammates";
// @vitest-environment happy-dom
import { closePage, openPage, pass } from "@grasp-os/souls/testing";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { typeInPrompt } from "../chat/test-typing.ts";
import { Creator } from "./creator.tsx";

// The talk in which a Soul is made, on a graphics card that takes everything
// and draws nothing.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Loaded before the first one renders: the test is the clock.
await import("@grasp-os/souls/draw");
await import("@grasp-os/souls/loop");

let root: Root | undefined;
const letsGo = vi.fn<() => void>();
const keepAlive = vi.fn<() => () => void>(() => letsGo);

const suggest = vi.fn<(input: { said: string }) => Promise<Suggested | null>>();

/** New Soul, in which `rights` are what who makes it may do with it; where the page is. */
const opens = async (rights: readonly string[] = []) => {
  const soul = { teammateId: "tm_1", name: "Mila", rights };
  const teammates = {
    create: async () => await Promise.resolve(soul),
    suggest,
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <Creator owner={undefined} you="user_1" />,
    }),
    history: createMemoryHistory(),
    context: {
      core: {
        keepAlive,
        withSession: async (call: (session: unknown) => Promise<unknown>) =>
          await call({ teammates }),
      },
    },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <SidebarProvider>
          <RouterProvider router={router} />
        </SidebarProvider>
      </I18nProvider>
    );
    await router.load();
  });
  return () => router.state.location.pathname;
};
const goes = async (frames: number, until?: () => boolean) => {
  await act(async () => {
    await pass(frames, until === undefined ? {} : { until });
  });
};
const box = () => document.querySelector('[role="textbox"]');
const says = async (words: string) => {
  await act(async () => {
    const into = box();
    if (into !== null) {
      typeInPrompt(into, words);
    }
    await Promise.resolve();
  });
  await act(async () => {
    box()?.closest("form")?.requestSubmit();
    await Promise.resolve();
  });
  await goes(90);
};
const page = () => document.body.textContent;
/** What the box is called, as a screen reader says it. */
const boxName = () => box()?.getAttribute("aria-label");
const add = async () => {
  await act(async () => {
    [...document.querySelectorAll("button")]
      .find(({ textContent }) => textContent === "Add to my Souls")
      ?.click();
    await Promise.resolve();
  });
};
/** All that is asked, answered, and the Soul added. */
const saysAll = async () => {
  await says("Mila");
  await says("Answer my mail");
  await says("Short and warm");
  await says("About money");
  await add();
};

describe("making a Soul", () => {
  beforeEach(() => {
    openPage();
    suggest
      .mockReset()
      .mockImplementation(
        async ({ said }) =>
          await Promise.resolve({ question: null, changes: {}, answer: said })
      );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  });
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    closePage();
  });

  it("asks one question at a time: the one that fits what was said, and for their words once more where that takes too long", async () => {
    const which = "Which mails: from customers, or your own inbox?";
    const fits = Promise.withResolvers<Suggested>();
    const late = Promise.withResolvers<Suggested>();
    suggest.mockReturnValueOnce(fits.promise).mockReturnValueOnce(late.promise);
    await opens();
    await says("Mila");
    await says("mail");
    await goes(60);
    const waiting = page();
    fits.resolve({ question: which, changes: {}, answer: "mail" });
    await goes(60);
    const asked = page();
    await says("My own");
    await goes(15 * 60);
    late.resolve({
      question: "Who decides on a refund?",
      changes: {},
      answer: "My own",
    });
    await goes(90);

    expect(waiting).not.toContain("How do you do that today?");
    expect(asked).toContain(which);
    expect(page()).not.toContain("How do you do that today?");
    expect(page()).toContain("Can you send it once more?");
    expect(page()).not.toContain("Who decides on a refund?");
  });

  it("names the box by a question only once that is asked, as nothing can be sent before", async () => {
    const nothing = Promise.withResolvers<Suggested>();
    suggest.mockReturnValueOnce(nothing.promise);
    await opens();
    await says("Mila");
    await says("mail");
    const waiting = boxName();
    nothing.resolve({ question: null, changes: {}, answer: "mail" });
    await goes(60);

    expect(waiting).toBe("Tell Stephen");
    expect(boxName()).toBe(
      "How do you do that today? Tell it as you would to a new colleague."
    );
  });

  it("lets the Soul say hello once it is made, and only then calls the chat its own", async () => {
    const address = await opens(["assign"]);
    await saysAll();
    await goes(3 * 60, () => page().includes("Hi, I’m Mila 👋"));

    expect(page()).toContain("Hi, I’m Mila 👋");
    expect(page()).not.toContain("What shall we call your new Soul?");
    expect(address()).toBe("/");

    await goes(10 * 60, () => address() !== "/");

    expect(address()).toMatch(/^\/chats\//u);
  });

  it("stays where it is made for somebody who may not give it work", async () => {
    const address = await opens();
    await saysAll();
    await goes(10 * 60);

    expect(page()).toContain("Hi, I’m Mila 👋");
    expect(address()).toBe("/");
    // The connection was checked for as long as core had something to answer.
    expect(keepAlive).toHaveBeenCalledOnce();
    expect(letsGo).toHaveBeenCalledOnce();
  });
});
