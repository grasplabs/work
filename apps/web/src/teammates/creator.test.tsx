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
import { act, StrictMode, useEffectEvent, useLayoutEffect } from "react";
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
import { tabOn } from "../testing/test-core.ts";
import { Creator } from "./creator.tsx";
import type { ReadySoulId } from "./ready-souls.ts";
import { readyPlace } from "./told.ts";
import type { Told } from "./told.ts";
import { keep, keptAs } from "./unsent-drafts.ts";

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
const press = async (button: string) => {
  await act(async () => {
    [...document.querySelectorAll("button")]
      .find(({ textContent }) => textContent === button)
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
  await press("Add to my Souls");
};

interface MadeSoul {
  teammateId: string;
  name: string;
  rights: readonly string[];
}

/** Runs `run` after render and before passive effects. */
const BeforePassive = ({ run }: { run: () => void }) => {
  const once = useEffectEvent(run);
  useLayoutEffect(() => {
    once();
  }, []);
  return null;
};

/** New Soul mounted in Strict Mode with `told` already kept under `place`. */
const opensStrict = async (
  place: string,
  told: Told,
  ready?: ReadySoulId,
  beforePassive?: (core: ReturnType<typeof tabOn>) => void
) => {
  const making = Promise.withResolvers<MadeSoul>();
  const keys: string[] = [];
  const get = vi.fn<
    () => Promise<{
      generation: number;
      rights: readonly string[];
      role: string;
    }>
  >(
    async () =>
      await Promise.resolve({
        generation: 1,
        rights: [],
        role: "Answer my mail",
      })
  );
  const core = tabOn({
    teammates: {
      create: async ({ key }: { key: string }) => {
        keys.push(key);
        return await making.promise;
      },
      get,
      suggest,
    },
  });
  keep(core, place, told);
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <>
          <Creator owner={undefined} ready={ready} you="user_1" />
          {beforePassive === undefined ? null : (
            <BeforePassive
              run={() => {
                beforePassive(core);
              }}
            />
          )}
        </>
      ),
    }),
    history: createMemoryHistory(),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <StrictMode>
        <I18nProvider i18n={i18n}>
          <SidebarProvider>
            <RouterProvider router={router} />
          </SidebarProvider>
        </I18nProvider>
      </StrictMode>
    );
    await router.load();
  });
  return { making, keys, get, core };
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

  it("reads how a ready-made Soul starts and greets once when the page mounts twice", async () => {
    const { making, keys, get } = await opensStrict(
      readyPlace("user_1", "customer-questions"),
      {
        answers: ["Mila", "Answer my mail", "Short and warm", "About money"],
        talk: [],
        ready: {
          role: "Customer questions",
          starter: "answers",
          about: "I answer customers.",
          first: "Give me a question.",
        },
        asked: "waits",
        key: "ready-key",
      },
      "customer-questions"
    );

    const soul: MadeSoul = { teammateId: "tm_1", name: "Mila", rights: [] };
    making.resolve(soul);
    // Its own chat takes the place of this talk once that has faded.
    await goes(90, () => page().includes("What I do: Answer my mail."));

    // Both mounts wait for the same one.
    expect(keys).toStrictEqual(["ready-key"]);
    expect(get).toHaveBeenCalledOnce();
    expect(page()).toContain("Hi, I’m Mila 👋What I do: Answer my mail.");
  });

  it("says a resumed Soul's hello once, after what is being said", async () => {
    const { making, keys, get } = await opensStrict("new user_1", {
      answers: ["Mila", "Answer my mail", "Short and warm", "About money"],
      talk: [],
      asked: "waits",
      key: "resumed-key",
    });

    const soul: MadeSoul = { teammateId: "tm_1", name: "Mila", rights: [] };
    making.resolve(soul);
    await goes(10);
    const early = {
      writing: page().includes(
        "I’m writing down how Mila will work. One moment."
      ),
      greeted: page().includes("Hi, I’m Mila 👋"),
    };

    await goes(90);

    expect(keys).toStrictEqual(["resumed-key"]);
    expect(early).toStrictEqual({ writing: true, greeted: false });
    expect(get).toHaveBeenCalledOnce();
    expect(page()).toContain("Hi, I’m Mila 👋What I do: Answer my mail.");
  });

  it.each([
    { asked: undefined, button: "Add to my Souls" },
    { asked: "fails" as const, button: "Try again" },
  ])(
    'reads nothing for a page they left after "$button"',
    async ({ asked, button }) => {
      const { making, keys, get } = await opensStrict("new user_1", {
        answers: ["Mila", "Answer my mail", "Short and warm", "About money"],
        talk: [],
        ...(asked === undefined ? {} : { asked }),
        key: "left-key",
      });
      await press(button);
      act(() => {
        root?.unmount();
        root = undefined;
      });
      making.resolve({ teammateId: "tm_1", name: "Mila", rights: [] });
      await goes(90);

      expect(keys).toStrictEqual(["left-key"]);
      expect(get).not.toHaveBeenCalled();
    }
  );

  it("leaves trying again to the person when a pending creation fails before the page resumes it", async () => {
    const place = "new user_1";
    const told: Told = {
      answers: ["Mila", "Answer my mail", "Short and warm", "About money"],
      talk: [],
      asked: "waits",
      key: "failed-key",
    };
    const { making, keys, get, core } = await opensStrict(
      place,
      told,
      undefined,
      (tab) => {
        keep(tab, place, { ...told, asked: "fails" });
      }
    );

    const before = {
      keys: [...keys],
      kept: keptAs(core, place),
      failed: page().includes("That didn’t work. Shall we try again?"),
      retry: page().includes("Try again"),
    };

    await press("Try again");
    making.resolve({ teammateId: "tm_1", name: "Mila", rights: [] });
    await goes(90, () => page().includes("What I do: Answer my mail."));

    expect(before).toStrictEqual({
      keys: [],
      kept: { ...told, asked: "fails" },
      failed: true,
      retry: true,
    });
    expect(keys).toStrictEqual(["failed-key"]);
    expect(get).toHaveBeenCalledOnce();
    expect(page()).toContain("Hi, I’m Mila 👋What I do: Answer my mail.");
  });
});
