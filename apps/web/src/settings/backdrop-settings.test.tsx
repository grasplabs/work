// @vitest-environment happy-dom
import type { BackdropLook } from "@grasp-os/shared/backdrop";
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

import { withSessionOn } from "../test-core.ts";
import { BackdropSettings } from "./backdrop-settings.tsx";

// The chat background, chosen by sight, kept on the person's account
// (faked at the session): it opens on the look the account holds, a tile
// press shows at once and is kept there, for a dither offering its
// patterns and colours; Randomize keeps another look; one core didn't
// take puts the look before back and says why.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The tiles' pictures, which each tile loads once it mounts
// (chat/backdrop/tile.tsx): fetched while this file loads, so no test's page
// is taken down with their load still under way, however busy the machine.
await import("../chat/backdrop/tiles.ts");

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
  held: BackdropLook,
  keep: (look: BackdropLook) => Promise<void> = async () => {
    await Promise.resolve();
  }
): Promise<{ sent: BackdropLook[] }> => {
  const sent: BackdropLook[] = [];
  const core = {
    withSession: withSessionOn({
      backdrop: async () => await Promise.resolve(held),
      setBackdrop: async (look: BackdropLook) => {
        sent.push(look);
        await keep(look);
      },
    }),
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <>
          <BackdropSettings />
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

/** The radio a person knows by `name`. */
const radio = (name: string): HTMLInputElement => {
  const found = [...document.querySelectorAll("label")].find(
    (label) => label.textContent === name
  );
  const input = found?.querySelector("input");
  if (!(input instanceof HTMLInputElement)) {
    throw new TypeError(`No ${name}`);
  }
  return input;
};

/** The backgrounds' names shown chosen. */
const chosen = (): string[] =>
  [...document.querySelectorAll("label")]
    .filter((label) => label.querySelector("input")?.checked === true)
    .map((label) => label.textContent);

/** The rows' names shown. */
const rows = (): string[] =>
  [...document.querySelectorAll("legend")].map(
    (legend) => legend.textContent ?? ""
  );

const press = (name: string): void => {
  act(() => {
    radio(name).click();
  });
};

describe(BackdropSettings, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("opens on the look the person's account holds", async () => {
    await shown({ backdrop: "dusk", pattern: "grid", tone: "lime" });

    expect({ chosen: chosen(), rows: rows() }).toStrictEqual({
      chosen: ["Dusk", "Grid", "Lime"],
      rows: ["Background", "Pattern", "Colour"],
    });
  });

  it("shows the background pressed before core took it, keeps it on the account, and offers a dither's patterns and colours", async () => {
    const taken = Promise.withResolvers<boolean>();
    const { sent } = await shown(
      { backdrop: "sand", pattern: "bayer", tone: "aurora" },
      async () => {
        await taken.promise;
      }
    );
    const before = rows();
    press("Dusk");
    const dusk = { chosen: chosen(), rows: rows() };
    press("Lime");
    const lime = chosen();
    await act(async () => {
      taken.resolve(true);
      await taken.promise;
    });
    await settled();

    expect({ before, dusk, lime, sent, after: chosen() }).toStrictEqual({
      before: ["Background"],
      dusk: {
        chosen: ["Dusk", "Bayer", "Aurora"],
        rows: ["Background", "Pattern", "Colour"],
      },
      lime: ["Dusk", "Bayer", "Lime"],
      sent: [
        { backdrop: "dusk", pattern: "bayer", tone: "aurora" },
        { backdrop: "dusk", pattern: "bayer", tone: "lime" },
      ],
      after: ["Dusk", "Bayer", "Lime"],
    });
  });

  it("puts the look before back when core didn't keep the one pressed, and says why", async () => {
    const { sent } = await shown(
      { backdrop: "cliffs", pattern: "bayer", tone: "aurora" },
      async () => {
        await Promise.resolve();
        throw Object.assign(new Error("Grasp couldn't keep this."), {
          code: "member.backdrop_invalid",
        });
      }
    );
    press("Wave");
    await settled();

    expect({
      sent: sent.map(({ backdrop }) => backdrop),
      chosen: chosen(),
      said: document.body.textContent.includes("Grasp couldn't keep this."),
    }).toStrictEqual({ sent: ["wave"], chosen: ["Cliffs"], said: true });
  });

  it("saves rapid choices in order and returns to the last confirmed background if both fail", async () => {
    const first = Promise.withResolvers<boolean>();
    const { sent } = await shown(
      { backdrop: "cliffs", pattern: "bayer", tone: "aurora" },
      async (look) => {
        if (look.backdrop === "wave") {
          await first.promise;
        }
        throw new Error("Could not save.");
      }
    );
    press("Wave");
    press("Dusk");
    await settled();
    const waiting = {
      sent: sent.map(({ backdrop }) => backdrop),
      chosen: chosen(),
    };
    await act(async () => {
      first.resolve(true);
      await first.promise;
    });
    await settled();

    expect({
      waiting,
      sent: sent.map(({ backdrop }) => backdrop),
      chosen: chosen(),
    }).toStrictEqual({
      waiting: { sent: ["wave"], chosen: ["Dusk", "Bayer", "Aurora"] },
      sent: ["wave", "dusk"],
      chosen: ["Cliffs"],
    });
  });

  it("randomizes to another background, kept on the account", async () => {
    const { sent } = await shown({
      backdrop: "sand",
      pattern: "bayer",
      tone: "aurora",
    });
    const button = [...document.querySelectorAll("button")].find(
      (each) => each.textContent === "Randomize"
    );
    act(() => {
      button?.click();
    });
    await settled();
    const [kept] = sent;

    expect({
      sent: sent.length,
      another: kept !== undefined && !["sand", "none"].includes(kept.backdrop),
    }).toStrictEqual({ sent: 1, another: true });
  });
});
