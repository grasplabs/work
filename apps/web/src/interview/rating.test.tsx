// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { Rating } from "./rating.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
i18n.load("en", {});
i18n.activate("en");

let root: Root | undefined;

const renderRating = (props: {
  value?: number;
  feedback?: string;
  onRate?: (rating: number) => void;
  onPreview?: (rating?: number) => void;
  onFeedback?: (feedback: string) => Promise<boolean>;
}) => {
  const host = document.createElement("div");
  document.body.append(host);
  const onRate = props.onRate ?? vi.fn<(rating: number) => void>();
  const onPreview = props.onPreview ?? vi.fn<(rating?: number) => void>();
  const onFeedback =
    props.onFeedback ??
    vi.fn<(feedback: string) => Promise<boolean>>(async () => {
      await Promise.resolve();
      return true;
    });
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <Rating
          feedback={props.feedback}
          onFeedback={onFeedback}
          onPreview={onPreview}
          onRate={onRate}
          value={props.value}
        />
      </I18nProvider>
    );
  });
  return { onRate, onPreview, onFeedback };
};

const button = (label: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) =>
      each.getAttribute("aria-label") === label || each.textContent === label
  );
  if (!found) {
    throw new Error(`Missing button: ${label}`);
  }
  return found;
};

describe(Rating, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("previews Stephen's expression on keyboard focus and clears it on blur", () => {
    const onPreview = vi.fn<(rating?: number) => void>();
    renderRating({ onPreview });

    const one = button("1: Bad");
    const five = button("5: Great");

    act(() => {
      one.focus();
    });
    expect(onPreview).toHaveBeenLastCalledWith(1);

    act(() => {
      one.blur();
      five.focus();
    });
    expect(onPreview).toHaveBeenCalledWith();
    expect(onPreview).toHaveBeenLastCalledWith(5);

    act(() => {
      five.blur();
    });
    expect(onPreview).toHaveBeenLastCalledWith();
  });

  it("scrolls the reason box into view when opened, thanks non-empty feedback and moves focus to the confirmation", async () => {
    const scrollIntoView = vi.fn<Element["scrollIntoView"]>();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderRating({});

    act(() => {
      button("5: Great").click();
    });
    expect(document.activeElement?.textContent).toBe(
      "Thanks for your feedback!"
    );
    expect(document.body.textContent).not.toContain("How was talking");
    expect(
      [...document.querySelectorAll("button")].map((item) => item.textContent)
    ).toStrictEqual(["Send"]);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });

    const field = document.querySelector<HTMLTextAreaElement>("textarea");
    if (!field) {
      throw new Error("Missing textarea");
    }
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )?.set?.call(field, "Clear and calm");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      button("Send").click();
      await Promise.resolve();
    });

    const live = document.querySelector<HTMLElement>(
      "[aria-live='polite'][aria-atomic='true']"
    );
    expect(document.activeElement).toBe(live);
  });

  it("has the box again for who rated but never sent why, taking no focus, and not for who did", () => {
    renderRating({ value: 2 });
    expect({
      asks: document.querySelector("textarea")?.placeholder,
      rates: document.body.textContent.includes("How was talking"),
      focus: document.activeElement,
    }).toStrictEqual({
      asks: "What went wrong? Every word helps.",
      rates: false,
      focus: document.body,
    });
    act(() => {
      root?.unmount();
    });
    renderRating({ value: 2, feedback: "Too fast." });
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("keeps the confirmation and focuses it after sending an empty comment", async () => {
    renderRating({});

    act(() => {
      button("4: Good").click();
    });

    await act(async () => {
      button("Send").click();
      await Promise.resolve();
    });

    const live = document.querySelector<HTMLElement>(
      "[aria-live='polite'][aria-atomic='true']"
    );
    expect(live?.textContent).toBe("Thanks for your feedback!");
    expect(document.activeElement).toBe(live);
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.querySelector("button")).toBeNull();
  });
});
