// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { Closed } from "./closed.tsx";

// The interview's last screen for a screen reader: it takes the stage's
// place without a move of focus, so his thanks are read out as it comes.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

describe("the interview's last screen", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("reads out his thanks as it comes, with what still can and can't be done", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    act(() => {
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <Closed
            feedback={undefined}
            name="Oli"
            onAdd={vi.fn<() => void>()}
            onFeedback={async () => await Promise.resolve(true)}
            onRate={vi.fn<() => void>()}
            rating={undefined}
            readOnly
          />
        </I18nProvider>
      );
    });

    await vi.waitFor(() => {
      expect(
        document.querySelector('[data-ui-sdk-announcer=""]')?.textContent
      ).toBe(
        "Thank you, Oli. What you approved is saved. The 7 days to add something or delete it have passed."
      );
    });
  });
});
