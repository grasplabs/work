// @vitest-environment happy-dom
import { I18nProvider } from "@grasp-os/ui/lib/i18n";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { TitleEdit } from "./title-edit.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

describe(TitleEdit, () => {
  let root: Root | undefined;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("keeps the initial draft and full selection when the title prop updates while editing", async () => {
    const onRename = vi.fn<(name: string) => void>();
    const onEditingChange = vi.fn<(editing: boolean) => void>();
    const render = (title: string) => (
      <I18nProvider locale="en">
        <TitleEdit
          editing
          onEditingChange={onEditingChange}
          onRename={onRename}
          value={title}
        >
          <span>{title}</span>
        </TitleEdit>
      </I18nProvider>
    );

    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      root?.render(render("Original title"));
    });

    const input = host.querySelector<HTMLInputElement>(
      '[data-slot="title-field"]'
    );
    const snapshot = () => ({
      value: input?.value,
      start: input?.selectionStart,
      end: input?.selectionEnd,
    });
    expect(snapshot()).toStrictEqual({
      value: "Original title",
      start: 0,
      end: "Original title".length,
    });

    act(() => {
      root?.render(render("Late invoices"));
    });

    expect(snapshot()).toStrictEqual({
      value: "Original title",
      start: 0,
      end: "Original title".length,
    });

    await act(async () => {
      Reflect.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(input, "New");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      input?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
      await Promise.resolve();
    });

    expect(onRename).toHaveBeenCalledWith("New");
  });
});
