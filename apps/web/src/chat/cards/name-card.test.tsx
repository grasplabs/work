// @vitest-environment happy-dom
import { teammateErrors, teammateIdSchema } from "@grasp-os/shared/teammates";
import type { Input, NameProposal } from "@grasp-os/shared/teammates";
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

import { NameCard } from "./name-card.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};
const press = async (text: string) => {
  act(() => {
    [...document.querySelectorAll("button")]
      .find((each) => each.textContent?.trim() === text)
      ?.click();
  });
  await settled();
};
const shown = () => document.body.textContent;

const teammateId = teammateIdSchema.parse(
  "tm_00000000-0000-4000-8000-000000000001"
);
const proposal = {
  teammateId,
  name: "Bodien",
  called: "Lily",
} satisfies NameProposal;

/** Shows the card of a Soul that is `refused` a change or not; gives what was sent. */
const render = async (refused = false) => {
  const sent: Input<"update">[] = [];
  let teammate = {
    teammateId,
    generation: 1,
    name: "Bodien",
    role: "Answers mail",
    hue: 200,
    shape: "orb",
    variant: 7,
    management: { outsideMail: "review" },
  };
  const teammates = {
    get: async () => await Promise.resolve(teammate),
    update: async (input: Input<"update">) => {
      await Promise.resolve();
      if (refused) {
        throw teammateErrors.create("teammate.forbidden");
      }
      sent.push(input);
      if ("profile" in input) {
        teammate = {
          ...teammate,
          name: input.profile.name,
          generation: teammate.generation + 1,
        };
      }
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { teammates: typeof teammates }) => Promise<T>
    ): Promise<T> => await action({ teammates }),
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <NameCard proposal={proposal} />,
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
  return sent;
};

describe(NameCard, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("changes the name alone, only with a yes, and back again", async () => {
    const sent = await render();
    const before = [shown(), sent.length];
    await press("Yes, change it");
    const after = shown();
    await press("Undo");
    const profile = {
      role: "Answers mail",
      hue: 200,
      shape: "orb",
      variant: 7,
      outsideMail: "review",
    };

    expect(before[0]).toContain("Rename Bodien to Lily?");
    expect(before[1]).toBe(0);
    expect(after).toContain("Bodien is called Lily now.");
    expect(sent).toStrictEqual([
      { teammateId, generation: 1, profile: { ...profile, name: "Lily" } },
      { teammateId, generation: 2, profile: { ...profile, name: "Bodien" } },
    ]);
    expect(shown()).toContain("Yes, change it");
  });

  it("says why it didn't change, with the yes still there", async () => {
    await render(true);
    await press("Yes, change it");

    expect(document.querySelector("[role=alert]")?.textContent).toBeTruthy();
    expect(shown()).toContain("Yes, change it");
  });
});
