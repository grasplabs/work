// @vitest-environment happy-dom
import type {
  BrainForgetPreview,
  BrainForgetTarget,
} from "@grasp-os/shared/brain";
import { brainErrors } from "@grasp-os/shared/brain";
import { toast, Toaster } from "@grasp-os/ui/components/toast";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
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

import { ForgetProvider, useForget } from "./forget.tsx";

// Taking something out of the brain: asked first, then five seconds to take
// it back, on whichever page of the Brain the person goes on to; and what
// they see once core did it, or didn't.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** A source's page, with the way to take it out. */
const SourcePage = () => {
  const { noteId = "" } = useParams({ strict: false });
  const forget = useForget();
  return (
    <button
      onClick={() => {
        forget({ source: noteId }, noteId);
      }}
      type="button"
    >
      Remove
    </button>
  );
};

/** The Brain on source `one`'s page, over a core that answers each removal with `forget`. */
const brainOn = async (
  forget: () => Promise<void> = async () => {
    await Promise.resolve();
  }
) => {
  const forgotten: BrainForgetTarget[] = [];
  const session = {
    brain: {
      forgetPreview: async (): Promise<BrainForgetPreview> =>
        await Promise.resolve({ source: "one", statements: ["st-1", "st-2"] }),
      forget: async (target: BrainForgetTarget) => {
        forgotten.push(target);
        await forget();
      },
    },
  };
  const top = createRootRoute();
  const shell = createRoute({ getParentRoute: () => top, id: "_shell" });
  const home = createRoute({ getParentRoute: () => shell, path: "home" });
  const brain = createRoute({
    getParentRoute: () => shell,
    path: "brain",
    component: () => (
      <ForgetProvider>
        <Outlet />
      </ForgetProvider>
    ),
  });
  const source = createRoute({
    getParentRoute: () => brain,
    path: "$noteId",
    component: SourcePage,
  });
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([home, brain.addChildren([source])]),
    ]),
    history: createMemoryHistory({ initialEntries: ["/brain/one"] }),
    context: {
      core: {
        withSession: async <T,>(
          action: (reached: typeof session) => Promise<T>
        ): Promise<T> => await action(session),
      },
    },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
        <Toaster />
      </I18nProvider>
    );
    await router.load();
  });
  return {
    forgotten,
    go: async (to: string) => {
      await act(async () => {
        await router.navigate({ to });
      });
    },
    at: () => router.state.location.pathname,
  };
};

const press = async (name: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    ({ textContent }) => textContent === name
  );
  if (button === undefined) {
    throw new Error(`No button ${name}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
};

/** Asks to take the open source out, and says yes. */
const remove = async (): Promise<void> => {
  await press("Remove");
  await press("Remove it");
};

const seconds = async (count: number): Promise<void> => {
  for (let second = 0; second < count; second += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one second after another
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  }
};

const shown = (): string => document.body.textContent;

describe("taking a source out of the brain", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });

  afterEach(() => {
    act(() => {
      toast.dismiss();
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("says what goes with it, waits five seconds, then takes it out and goes back to the brain", async () => {
    const { forgotten, at } = await brainOn();
    await press("Remove");
    expect(shown()).toContain("2 things that were said in it go with it.");
    await press("Remove it");
    await seconds(4);
    const waiting = { sent: forgotten.length, at: at() };
    await seconds(1);

    expect({ waiting, forgotten, at: at() }).toStrictEqual({
      waiting: { sent: 0, at: "/brain/one" },
      forgotten: [{ source: "one" }],
      at: "/brain",
    });
  });

  it("takes the question away with the page it was asked on", async () => {
    const { forgotten, go } = await brainOn();
    await press("Remove");
    await go("/brain/two");
    await seconds(5);

    expect({
      asked: shown().includes("from the brain?"),
      forgotten,
    }).toStrictEqual({ asked: false, forgotten: [] });
  });

  it("leaves it where it was when the person takes it back in time", async () => {
    const { forgotten, go, at } = await brainOn();
    await remove();
    await seconds(3);
    await press("Undo");
    await seconds(5);
    await go("/home");

    expect({ forgotten, at: at() }).toStrictEqual({
      forgotten: [],
      at: "/home",
    });
  });

  it("counts on as the person reads another page of the brain, and leaves them there", async () => {
    const { forgotten, go, at } = await brainOn();
    await remove();
    await seconds(2);
    await go("/brain/two");
    const waiting = { sent: forgotten.length, undo: shown().includes("Undo") };
    await seconds(3);

    expect({ waiting, forgotten, at: at() }).toStrictEqual({
      waiting: { sent: 0, undo: true },
      forgotten: [{ source: "one" }],
      at: "/brain/two",
    });
  });

  it("takes it out at once, and only once, when they leave the brain or remove something else", async () => {
    const { forgotten, go } = await brainOn();
    await remove();
    await go("/brain/two");
    await remove();
    const second = [...forgotten];
    await go("/home");
    await seconds(5);

    expect({ second, forgotten }).toStrictEqual({
      second: [{ source: "one" }],
      forgotten: [{ source: "one" }, { source: "two" }],
    });
  });

  it("counts anew when they say yes to the same again, so Undo still takes it back", async () => {
    const { forgotten } = await brainOn();
    await remove();
    await seconds(2);
    await remove();
    await seconds(4);
    await press("Undo");
    await seconds(5);

    expect(forgotten).toStrictEqual([]);
  });

  it("takes it out as the tab is closed or reloaded, the browser asking first", async () => {
    const { forgotten } = await brainOn();
    await remove();
    const leaving = new Event("beforeunload", { cancelable: true });
    await act(async () => {
      window.dispatchEvent(leaving);
      await Promise.resolve();
    });

    expect({ forgotten, asks: leaving.defaultPrevented }).toStrictEqual({
      forgotten: [{ source: "one" }],
      asks: true,
    });
  });

  it.each(["/brain/one", "/home"])(
    "says so on %s when core refuses",
    async (page) => {
      const { at, go } = await brainOn(async () => {
        await Promise.resolve();
        throw brainErrors.create("brain.forget_missing");
      });
      await remove();
      await go(page);
      await seconds(5);

      expect({
        at: at(),
        told: shown().includes("This is no longer in the Brain."),
      }).toStrictEqual({ at: page, told: true });
    }
  );
});
