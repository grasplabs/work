// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { TalkOver } from "./talk-over.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const Talk = ({
  said,
  withSoul,
}: {
  said: { ids: number[]; words: string };
  withSoul: boolean;
}) => {
  const [expanded, setExpanded] = useState(false);
  return (
    <TalkOver
      box={<textarea />}
      expanded={expanded}
      onExpanded={setExpanded}
      said={said}
      soul={undefined}
      thread={
        <a data-thread href="/">
          The plan
        </a>
      }
      withSoul={withSoul}
      works={undefined}
    />
  );
};

const shows = (said: { ids: number[]; words: string }, withSoul = false) => {
  act(() => {
    const host = document.createElement("div");
    document.body.append(host);
    root ??= createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <Talk said={said} withSoul={withSoul} />
      </I18nProvider>
    );
  });
};

const head = () => document.querySelector("button");
const press = () => {
  act(() => {
    head()?.click();
  });
};

describe("the chat over a document", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("says how the answer that came while it was folded starts, and how many did, until the person has seen it", () => {
    shows({ ids: [1], words: "Here is the plan." });
    expect(head()?.textContent).toBe("Grasp");
    shows({ ids: [1, 2, 3], words: "It is a week later now." });
    expect(head()?.textContent).toBe("It is a week later now.2");
    expect(head()?.getAttribute("aria-label")).toBe(
      "Show the chat, 2 new answers"
    );
    press();
    press();
    expect(head()?.textContent).toBe("Grasp");
  });

  it("never says Grasp for a Soul that is still being read", () => {
    shows({ ids: [1], words: "Here is the plan." }, true);
    expect(head()?.textContent).toBe("");
  });

  it("draws its thread once it is opened, and keeps it out of reach while folded", () => {
    shows({ ids: [1], words: "Here is the plan." });
    expect(document.querySelector("[data-thread]")).toBeNull();
    press();
    const thread = document.querySelector("[data-thread]");
    expect(thread?.closest("[inert]")).toBeNull();
    press();
    expect(thread?.closest("[inert]")).not.toBeNull();
  });

  it("keeps the focus as it folds over it, and leaves it alone elsewhere", () => {
    shows({ ids: [1], words: "Here is the plan." });
    press();
    document.querySelector<HTMLElement>("[data-thread]")?.focus();
    press();
    expect(document.activeElement).toBe(head());
    press();
    const box = document.querySelector("textarea");
    box?.focus();
    press();
    expect(document.activeElement).toBe(box);
  });
});
