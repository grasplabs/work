// @vitest-environment happy-dom

import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { withSessionOn } from "../../testing/test-core.ts";
import { typeInPrompt } from "../test-typing.ts";
import { Composer } from "./composer.tsx";
import type { BoxMention } from "./mentions.tsx";

// Two boxes on one page, as an app's chat beside the chat docked next to it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const settled = async () => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 10);
    await promise;
  });
};

const Box = ({ label }: { label: string }) => {
  const [text, setText] = useState("");
  const [mentions, setMentions] = useState<readonly BoxMention[]>([]);
  return (
    <Composer
      busy={false}
      label={label}
      mentions={mentions}
      model="openai/gpt-5"
      models={["openai/gpt-5"]}
      onMentions={setMentions}
      onSend={() => {
        // Nothing is sent here.
      }}
      onText={setText}
      text={text}
    />
  );
};

/** A list core has nothing in. */
const nothing = async () => await Promise.resolve([]);

const shown = async (apps = [{ id: "app-1", name: "Invoices" }]) => {
  const core = {
    withSession: withSessionOn({
      apps: {
        list: async () => await Promise.resolve(apps),
      },
      workflowResources: { list: nothing },
      chats: { connectors: nothing, people: nothing },
    }),
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <>
          <Box label="App" />
          <Box label="Docked" />
        </>
      ),
    }),
    history: createMemoryHistory(),
    // SAFETY: the box reads nothing else of the connection.
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    document.body.replaceChildren();
  });
  await act(async () => {
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  await settled();
};

const boxOf = (label: string) => {
  const found = document.querySelector<HTMLElement>(
    `[role="textbox"][aria-label="${label}"]`
  );
  if (found === null) {
    throw new Error(`No box called ${label}`);
  }
  return found;
};

const panels = () => [
  ...document.querySelectorAll<HTMLElement>("[data-mention-panel]"),
];

/** The panel the box called `label` holds open, by the list its words name. */
const panelOf = (label: string) => {
  const list = boxOf(label).getAttribute("aria-controls");
  return panels().find((panel) =>
    [...panel.querySelectorAll("[id]")].some(({ id }) => id === list)
  );
};

/** Types in the box called `label`, at once: nothing waited for has run yet. */
const typeNow = (label: string, words: string) => {
  act(() => {
    typeInPrompt(boxOf(label), words);
  });
};

/** Presses Shift+Tab where the focus is, at once. */
const shiftTabNow = () => {
  act(() => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      })
    );
  });
};

describe("a long list", () => {
  it("draws the first of a section, says how many more there are, and finds them as words are typed", async () => {
    await shown(
      Array.from({ length: 120 }, (_, index) => ({
        id: `app-${index}`,
        name: `App ${index}`,
      }))
    );
    typeNow("App", "@");
    await settled();
    const rows = () =>
      [...(panelOf("App")?.querySelectorAll('[role="option"]') ?? [])].map(
        (row) => row.textContent
      );
    expect(rows()).toHaveLength(50);
    expect(panelOf("App")?.textContent).toContain("And 70 more.");
    expect(document.body.textContent).toContain(
      "120 results Type to find the ones not shown."
    );

    typeNow("App", "119");
    await settled();
    expect(rows()).toStrictEqual(["App 119"]);
    expect(panelOf("App")?.textContent).not.toContain("more.");
  });
});

describe("two boxes on a page", () => {
  it("goes with Shift+Tab into the box's own panel while the other's is still open, which then closes", async () => {
    await shown();
    typeNow("App", "@");
    await settled();
    const first = panelOf("App");
    shiftTabNow();
    await settled();
    const inFirst = first?.contains(document.activeElement);

    // Straight on in the other box, before the first has let go.
    typeNow("Docked", "@");
    const second = panelOf("Docked");
    const both = panels().length;
    shiftTabNow();
    const inSecond = second?.contains(document.activeElement);
    await settled();
    expect({
      inFirst,
      both,
      inSecond,
      stays: second?.contains(document.activeElement),
      firstOpen: panelOf("App") !== undefined,
      open: panels().length,
    }).toStrictEqual({
      inFirst: true,
      both: 2,
      inSecond: true,
      stays: true,
      firstOpen: false,
      open: 1,
    });
  });
});
