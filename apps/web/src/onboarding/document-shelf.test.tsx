// @vitest-environment happy-dom
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import * as stylex from "@stylexjs/stylex";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { DocumentShelf } from "./document-shelf.tsx";
import type { Sending } from "./document-shelf.tsx";

// The documents step's shelf: a document already in keeps its chip while
// a file by the same name is sent again, and once that one fails, both
// show, the one in and the one that failed; only while it is on its way
// is the one in left out, so it isn't there twice. The tick on a document
// in is rimmed in the card's own colour, never a white of its own.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

// The class StyleX gives a fill in the card's colour: atomic, so the same whichever file asks for it.
const card = stylex.props(
  stylex.create({ rim: { fill: colors.card } }).rim
).className;

const kept = [{ id: "plan", name: "plan.pdf" }];

/** The shelf, with plan.pdf in and `coming` on its way. */
const shown = async (coming: Sending[]): Promise<void> => {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <DocumentShelf
          busy={false}
          coming={coming}
          kept={kept}
          onDismiss={() => {}}
          onRemove={() => {}}
          onRetry={() => {}}
        />
      </I18nProvider>
    );
    await Promise.resolve();
  });
};

/** plan.pdf, sent again. */
const again = (problem: string | null): Sending => ({
  file: new File(["%PDF"], "plan.pdf", { type: "application/pdf" }),
  done: false,
  problem,
});

/** How many chips the shelf shows. */
const chips = (): number =>
  document.querySelectorAll('[aria-label="Documents you shared"] > li').length;

describe("the documents step's shelf", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("keeps a document in on the shelf when sending one by its name again fails", async () => {
    await shown([again("I could not read this file.")]);
    expect({
      chips: chips(),
      removes: document.querySelectorAll('[aria-label="Remove plan.pdf"]')
        .length,
    }).toStrictEqual({ chips: 2, removes: 2 });
  });

  it("shows it once while one by its name is on its way", async () => {
    await shown([again(null)]);
    expect(chips()).toBe(1);
  });

  it("rims a document's tick in the card's colour, never white", async () => {
    await shown([]);
    expect({
      rimmed: [...document.querySelectorAll("rect")].some(
        (each) => card !== undefined && each.classList.contains(card)
      ),
      white: document.querySelectorAll('rect[fill="white"]').length,
    }).toStrictEqual({ rimmed: true, white: 0 });
  });
});
