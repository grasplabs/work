import type { Suggested } from "@grasp-os/shared/teammates";
// @vitest-environment happy-dom
import {
  closePage,
  comeIntoView,
  openPage,
  pass,
} from "@grasp-os/souls/testing";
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

// The film in which a Soul is made, on a graphics card that takes everything
// and draws nothing: whoever is made never waits for it for long.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Loaded before the first one renders: the test is the clock.
await import("@grasp-os/souls/making");
await import("@grasp-os/souls/draw");
await import("@grasp-os/souls/loop");

let root: Root | undefined;
const letsGo = vi.fn<() => void>();
const keepAlive = vi.fn<() => () => void>(() => letsGo);

const suggest = vi.fn<() => Promise<Suggested | null>>();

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
/** New Soul from the first picture of its film on. */
const opensDark = async (rights?: readonly string[]) => {
  const address = await opens(rights);
  await goes(30);
  comeIntoView();
  // It is dark once the film has its first picture.
  await goes(300, () => document.querySelector("[data-night]") !== null);
  return address;
};
/** All that is asked, answered. */
const saysAll = async () => {
  await says("Mila");
  await says("Answer my mail");
  await says("Short and warm");
  await says("About money");
};

describe("making a Soul", () => {
  beforeEach(() => {
    openPage();
    suggest.mockReset().mockResolvedValue(null);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  });
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    closePage();
  });

  it("asks one question at a time: the one that fits what was said, or the one everybody gets where that takes too long", async () => {
    const which = "Which mails: from customers, or your own inbox?";
    const fits = Promise.withResolvers<Suggested>();
    const late = Promise.withResolvers<Suggested>();
    suggest.mockReturnValueOnce(fits.promise).mockReturnValueOnce(late.promise);
    await opensDark();
    await says("Mila");
    await says("mail");
    await goes(60);
    const waiting = page();
    fits.resolve({ question: which, suggestions: ["My own"] });
    await goes(60);
    const asked = page();
    await says("My own");
    await goes(5 * 60);
    late.resolve({ question: "Who decides on a refund?", suggestions: [] });
    await goes(90);

    expect(waiting).not.toContain("How do you do that today?");
    expect(asked).toContain(which);
    expect(page()).not.toContain("How do you do that today?");
    expect(page()).toContain("When should Mila ask you first?");
    expect(page()).not.toContain("Who decides on a refund?");
  });

  it("names the box by a question only once that is asked, as nothing can be sent before", async () => {
    const nothing = Promise.withResolvers<null>();
    suggest.mockReturnValueOnce(nothing.promise);
    await opensDark();
    await says("Mila");
    await says("mail");
    const waiting = boxName();
    nothing.resolve(null);
    await goes(60);

    expect(waiting).toBe("Tell Stephen");
    expect(boxName()).toBe(
      "How do you do that today? Tell it as you would to a new colleague."
    );
  });

  it("goes on within seconds of its last answer, though no frame of the film comes any more", async () => {
    await opensDark();
    // As in a tab nobody looks at.
    vi.stubGlobal("requestAnimationFrame", () => 0);
    await saysAll();
    expect(document.querySelector("[data-night]")?.textContent).toContain(
      "Mila, are you ready?"
    );
    expect(page()).not.toContain("Hi, I’m Mila.");
    await goes(26 * 60);
    expect(page()).toContain("Hi, I’m Mila.");
    // The connection was checked for as long as core had something to answer.
    expect(keepAlive).toHaveBeenCalledOnce();
    expect(letsGo).toHaveBeenCalledOnce();
  });

  it("goes on to its own chat, though its film stands still once it was born", async () => {
    const address = await opensDark(["assign"]);
    await saysAll();
    await goes(25 * 60, () => page().includes("Hi, I’m Mila."));
    expect(address()).toBe("/");
    vi.stubGlobal("requestAnimationFrame", () => 0);
    await goes(10 * 60, () => address() !== "/");
    expect(address()).toMatch(/^\/chats\//u);
  });
});
