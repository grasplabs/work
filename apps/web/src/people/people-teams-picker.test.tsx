// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { PeopleTeamsPicker } from "./people-teams-picker.tsx";

// The list to pick from in a large organization: the first people alone,
// said in its heading, the teams and roles still after them, and typing
// finds anyone, also one whose whole name stands inside many others.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** What the list says it holds: its headings, and how many it draws under them. */
const listed = () => ({
  headings: [...document.querySelectorAll("[role='group']")].map(
    (group) =>
      document.querySelector(
        `[id="${group.getAttribute("aria-labelledby") ?? ""}"]`
      )?.textContent ?? group.getAttribute("aria-label")
  ),
  options: document.querySelectorAll("[role='option']").length,
});

/** The picker open on people of these `names`, one team and the roles. */
const open = async (names: readonly string[]): Promise<void> => {
  const people = names.map((name, index) => ({ id: `u_${index}`, name }));
  const holder = document.createElement("div");
  document.body.append(holder);
  const made = createRoot(holder);
  root = made;
  await act(async () => {
    made.render(
      <I18nProvider i18n={i18n}>
        <PeopleTeamsPicker
          candidates={{ people, teams: [{ id: "t_fin", name: "Finance" }] }}
          disabled={false}
          holding={new Set()}
          label="Add"
          onPick={() => {
            // Nobody is picked here.
          }}
        />
      </I18nProvider>
    );
    await Promise.resolve();
  });
  await act(async () => {
    document.querySelector("button")?.click();
    await Promise.resolve();
  });
};

/** Types `words` in the list's search. */
const type = async (words: string): Promise<void> => {
  const input = document.querySelector("input");
  if (input === null) {
    throw new Error("No search field");
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, words);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

describe("the people, teams and roles to pick from", () => {
  afterEach(async () => {
    await act(async () => {
      root?.unmount();
      await Promise.resolve();
    });
    document.body.replaceChildren();
  });

  it("draws the first fifty of many people, says so, and finds the rest by typing", async () => {
    await open(
      Array.from(
        { length: 3000 },
        (_, index) => `Person ${String(index).padStart(4, "0")}`
      )
    );
    const opened = listed();
    await type("2999");

    expect({ opened, typed: listed() }).toStrictEqual({
      opened: {
        headings: ["People, first 50 of 3,000", "Teams", "Roles"],
        options: 54,
      },
      typed: { headings: ["People"], options: 1 },
    });
  });

  it("offers everyone whose whole name is typed, first, however many other names hold it", async () => {
    await open([
      ...Array.from({ length: 80 }, (_, index) => `Alice ${index}`),
      ...Array.from({ length: 60 }, () => "Li"),
    ]);
    await type("li ");
    const options = [...document.querySelectorAll("[role='option']")];

    expect({
      ...listed(),
      first: options
        .slice(0, 60)
        .every((option) => !option.textContent.includes("Alice")),
    }).toStrictEqual({
      headings: ["People, first 110 of 140"],
      options: 110,
      first: true,
    });
  });
});
