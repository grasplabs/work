// @vitest-environment happy-dom
import type { Organization } from "@grasp-os/shared/organization";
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

import { droppedUnder, withSessionOn } from "../testing/test-core.ts";
import { TimeZoneField } from "./time-zone-field.tsx";

// Settings › Company's time zone, saved as it is chosen, against core's
// organization faked at the session: a save whose connection drops may
// have gone through, and the row says that alone, never also its own
// words that it didn't save.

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

const press = async (element: Element | null | undefined): Promise<void> => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** The row on a core whose saves fail as `update` does. */
const shown = async (update: () => Promise<Organization>) => {
  const core = { withSession: withSessionOn({ organization: { update } }) };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <TimeZoneField canChange timeZone="Europe/Amsterdam" />,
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
};

/** Chooses `name` from the time zones, as a person does. */
const choose = async (name: string): Promise<void> => {
  await press(
    document.querySelector('button[aria-label="Show the time zones"]')
  );
  await press(
    [...document.querySelectorAll('[role="option"]')].find(
      (option) => option.textContent.trim() === name
    )
  );
};

describe("the time zone's row", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("says only that a save may have gone through when its connection dropped, never also that it didn't save", async () => {
    await shown(async () => {
      await Promise.resolve();
      throw droppedUnder();
    });

    await choose("UTC");

    const text = document.body.textContent;
    expect({
      mayHaveGone:
        text.split(
          "The connection to Grasp dropped before this was confirmed. It may have gone through: check before you try again."
        ).length - 1,
      didNotSave: text.includes("Couldn't save"),
    }).toStrictEqual({ mayHaveGone: 1, didNotSave: false });
  });

  it("says its own words, and core's reason, when core refused the save", async () => {
    await shown(async () => {
      await Promise.resolve();
      throw Object.assign(new Error("Only admins change the time zone."), {
        code: "role.forbidden",
      });
    });

    await choose("UTC");

    const text = document.body.textContent;
    expect({
      ownWords: text.includes("Couldn't save. Your change is kept."),
      reason: text.includes("You don't have permission to do this."),
    }).toStrictEqual({ ownWords: true, reason: true });
  });
});
