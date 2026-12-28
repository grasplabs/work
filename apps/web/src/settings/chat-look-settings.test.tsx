// @vitest-environment happy-dom
import type { BackdropKind } from "@grasp-os/shared/backdrop";
import { Toaster } from "@grasp-os/ui/components/toast";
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
import { afterEach, describe, expect, it } from "vite-plus/test";

import { withSessionOn } from "../testing/test-core.ts";
import { ChatLookSettings } from "./chat-look-settings.tsx";

// Settings › Appearance's Chat: one picture of the box at work on the
// chosen background. The background is kept on the person's account (faked
// at the session): it opens on the one the account holds, a press shows at
// once and is kept there, and one core didn't take puts the one before
// back and says why. The working light's colour is kept in this browser for
// that person alone.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/**
 * The settings on a core whose account holds `held`, each keep going as
 * `keep` has it; what was sent to be kept, in turn.
 */
const shown = async (
  held: BackdropKind,
  keep: (backdrop: BackdropKind) => Promise<void> = async () => {
    await Promise.resolve();
  },
  userId = "user-ann"
): Promise<{ sent: BackdropKind[] }> => {
  const sent: BackdropKind[] = [];
  const core = {
    withSession: withSessionOn({
      backdrop: async () => await Promise.resolve(held),
      setBackdrop: async (backdrop: BackdropKind) => {
        sent.push(backdrop);
        await keep(backdrop);
      },
    }),
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <>
          <ChatLookSettings userId={userId} />
          <Toaster />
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
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  await settled();
  return { sent };
};

/** The radios of the group called `name`. */
const radios = (name: string): HTMLInputElement[] => [
  ...document.querySelectorAll<HTMLInputElement>(
    `[role=radiogroup][aria-label="${name}"] input[type=radio]`
  ),
];

/** What a person knows a radio by: its own name, or its label's words. */
const nameOf = (radio: HTMLInputElement): string =>
  radio.getAttribute("aria-label") ?? radio.labels?.[0]?.textContent ?? "";

/** The names shown chosen in the group called `name`. */
const chosen = (name = "Background"): string[] =>
  radios(name)
    .filter((radio) => radio.checked)
    .map(nameOf);

/** The picture of the chat: the background behind it, and where its box stands. */
const picture = () => {
  const stage = document.querySelector<HTMLElement>(
    '[data-slot="chat-look-preview"]'
  );
  return {
    backdrop: stage?.dataset.backdrop,
    box: stage?.querySelector("form")?.dataset.status,
  };
};

const close = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

/** A file dragged over the page, as the browser sends it: whether something kept it from the browser opening the file. */
const fileDragHeld = (): boolean => {
  const event = new Event("dragover", { cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { types: ["Files"] },
  });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

/** Presses the radio a person knows by `name`. */
const press = (name: string): void => {
  const found = [...radios("Background"), ...radios("Working light")].find(
    (radio) => nameOf(radio) === name
  );
  if (found === undefined) {
    throw new TypeError(`No ${name}`);
  }
  act(() => {
    found.click();
  });
};

describe(ChatLookSettings, () => {
  afterEach(() => {
    close();
    localStorage.clear();
  });

  it("opens on the background the person's account holds, with the box at work on it", async () => {
    await shown("dither");

    expect({
      offered: radios("Background").map(nameOf),
      // One name, so the browser gives them one tab stop and the arrow keys.
      groups: new Set(radios("Background").map(({ name }) => name)).size,
      chosen: chosen(),
      picture: picture(),
    }).toStrictEqual({
      offered: ["None", "Mist", "Horizon", "Grid", "Dither"],
      groups: 1,
      chosen: ["Dither"],
      picture: { backdrop: "dither", box: "streaming" },
    });
  });

  it("shows the background pressed before core took it, and keeps it on the account", async () => {
    const taken = Promise.withResolvers<boolean>();
    const { sent } = await shown("none", async () => {
      await taken.promise;
    });
    press("Mist");
    const before = { chosen: chosen(), shown: picture().backdrop };
    await act(async () => {
      taken.resolve(true);
      await taken.promise;
    });
    await settled();

    expect({ before, sent, after: chosen() }).toStrictEqual({
      before: { chosen: ["Mist"], shown: "mist" },
      sent: ["mist"],
      after: ["Mist"],
    });
  });

  it("puts the background before back when core didn't keep the one pressed, and says why", async () => {
    const { sent } = await shown("grid", async () => {
      await Promise.resolve();
      throw Object.assign(new Error("Grasp couldn't keep this."), {
        code: "member.backdrop_invalid",
      });
    });
    press("Horizon");
    await settled();

    expect({
      sent,
      chosen: chosen(),
      said: document.body.textContent.includes("Grasp couldn't keep this."),
    }).toStrictEqual({ sent: ["horizon"], chosen: ["Grid"], said: true });
  });

  it("saves rapid choices in order and returns to the last confirmed background if both fail", async () => {
    const first = Promise.withResolvers<boolean>();
    const { sent } = await shown("grid", async (backdrop) => {
      if (backdrop === "horizon") {
        await first.promise;
      }
      throw new Error("Could not save.");
    });
    press("Horizon");
    press("Mist");
    await settled();
    const waiting = { sent: [...sent], chosen: chosen() };
    await act(async () => {
      first.resolve(true);
      await first.promise;
    });
    await settled();

    expect({ waiting, sent, chosen: chosen() }).toStrictEqual({
      waiting: { sent: ["horizon"], chosen: ["Mist"] },
      sent: ["horizon", "mist"],
      chosen: ["Grid"],
    });
  });

  it("offers the working light as one group of three radios, and keeps the one chosen for that person alone", async () => {
    await shown("none");
    const lights = radios("Working light");
    const before = chosen("Working light");
    press("Lavender working light");
    const after = chosen("Working light");
    close();
    await shown("none");
    const again = chosen("Working light");
    close();
    await shown("none", undefined, "user-bo");

    expect({
      offered: lights.map(nameOf),
      // One name, so the browser gives them one tab stop and the arrow keys.
      groups: new Set(lights.map(({ name }) => name)).size,
      before,
      after,
      again,
      someoneElse: chosen("Working light"),
    }).toStrictEqual({
      offered: [
        "Grasp's working light",
        "Mint working light",
        "Lavender working light",
      ],
      groups: 1,
      before: ["Grasp's working light"],
      after: ["Lavender working light"],
      again: ["Lavender working light"],
      someoneElse: ["Grasp's working light"],
    });
  });

  it("keeps a file dragged over the page from the browser while one of two chat boxes stays, after the other has gone", async () => {
    await shown("none");
    const staying = root;
    await shown("none", undefined, "user-bo");
    act(() => {
      root?.unmount();
    });
    root = staying;
    const oneStays = fileDragHeld();
    close();
    const noneStays = fileDragHeld();

    expect({ oneStays, noneStays }).toStrictEqual({
      oneStays: true,
      noneStays: false,
    });
  });
});
