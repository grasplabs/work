// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { Words } from "./calm-screen.tsx";
import { Closed } from "./closed.tsx";

// The interview's last screens for a screen reader: each takes the stage's
// place without a move of focus, so its words are read out as it comes.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Puts `screen` on the page. */
const shown = (screen: ReactNode): void => {
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(<I18nProvider i18n={i18n}>{screen}</I18nProvider>);
  });
};

/** Once the page's polite live region says `words`. */
const heard = async (words: string): Promise<void> => {
  await vi.waitFor(
    () => {
      const region = document.querySelector('[data-ui-sdk-announcer=""]');
      if (region?.textContent !== words) {
        throw new Error(`Not read out: ${words}`);
      }
    },
    { timeout: 3000 }
  );
};

describe("the interview's last screens", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("reads out his thanks as it comes, with what still can and can't be done", async () => {
    shown(
      <Closed
        feedback={undefined}
        name="Oli"
        onAdd={vi.fn<() => void>()}
        onFeedback={async () => await Promise.resolve(true)}
        onRate={vi.fn<() => void>()}
        rating={undefined}
        readOnly
      />
    );

    await heard(
      "Thank you, Oli. What you approved is saved. The 7 days to add something or delete it have passed."
    );
    expect(document.querySelector("h1")?.textContent).toBe("Thank you, Oli.");
  });

  it("reads out a screen that answers what they did, its title and then its line", async () => {
    shown(
      <Words
        line="It stays here for you to read."
        live
        title="You withdrew. Nothing you said is used from now on."
      />
    );

    await heard("You withdrew. Nothing you said is used from now on.");
    await heard("It stays here for you to read.");
    expect(document.querySelectorAll("h1")).toHaveLength(1);
  });
});
