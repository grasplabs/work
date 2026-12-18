// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { Composer } from "./composer.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root;
const send = vi.fn<(text: string) => void>();

const show = (line: number, doing: "listening" | "speaking") => {
  act(() => {
    root.render(
      <I18nProvider i18n={i18n}>
        <Composer
          talking
          line={line}
          doing={doing}
          micTrouble={null}
          placeholder="Your answer"
          onSend={send}
          onTalk={vi.fn<() => void>()}
          onTyping={vi.fn<() => void>()}
        />
      </I18nProvider>
    );
  });
};

const button = (name: string) => {
  const found = [...document.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === name
  );
  if (!found) {
    throw new Error(`Missing button: ${name}`);
  }
  return found;
};

const click = (name: string) => {
  const target = button(name);
  // A pointer press moves focus before the click. DOM click() alone skips it.
  act(() => {
    target.focus();
  });
  act(() => {
    target.click();
  });
};

const answer = () => {
  const field = document.querySelector("textarea");
  if (!field) {
    throw new Error("Missing answer box");
  }
  return field;
};

describe("typing during a voice interview", () => {
  beforeEach(() => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    show(1, "listening");
    click("Type instead");
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    document.body.replaceChildren();
    send.mockClear();
  });

  it("keeps the answer focused through Stephen's next line after clicking Send", () => {
    const field = answer();
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )?.set?.call(field, "I check the invoices.");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    click("Send");
    expect(send).toHaveBeenCalledWith("I check the invoices.");
    expect(field.value).toBe("");
    show(2, "speaking");
    expect(answer()).toBe(field);
    expect(document.activeElement).toBe(field);
    click("Switch back to voice");
    expect(document.activeElement).toBe(button("Mute"));
  });

  it("hands focus to Mute on switching back to voice and to the answer on Escape", () => {
    click("Switch back to voice");
    const mute = button("Mute");
    expect(document.activeElement).toBe(mute);
    act(() => {
      mute.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });
    expect(document.activeElement).toBe(answer());
  });
});
