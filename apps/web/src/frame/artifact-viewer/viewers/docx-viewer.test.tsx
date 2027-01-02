// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { docxOf } from "../../../chat/documents/docx-file.ts";
import { DocxViewer } from "./docx-viewer.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const fileOf = async (markdown: string): Promise<ArrayBuffer> => {
  const file = await docxOf({
    title: "Plan",
    heading: false,
    markdown,
    language: "en",
  });
  return await file.arrayBuffer();
};

/** A file whose bytes come later: what opens it waits for `bytes`, as it takes a promise of them too. */
const readAs = (bytes: Promise<ArrayBuffer>): ArrayBuffer =>
  // oxlint-disable-next-line unicorn/no-thenable -- the one way to hold back a file the real reader opens
  Object.defineProperty(new ArrayBuffer(0), "then", {
    value: bytes.then.bind(bytes),
  });

/** Lets a draw that can go on end. */
const settled = async (): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  setTimeout(() => {
    resolve(true);
  }, 300);
  await promise;
};

describe("a Word file drawn while another still is", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
  });

  it("shows the newest alone, its links held, though the other takes longer", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const opened: string[] = [];
    const show = (bytes: ArrayBuffer) => {
      act(() => {
        root?.render(
          <I18nProvider i18n={i18n}>
            <DocxViewer
              bytes={bytes}
              onLink={(href) => {
                opened.push(href);
              }}
              title="Plan"
            />
          </I18nProvider>
        );
      });
    };
    const [older, newest] = await Promise.all([
      fileOf("An older line."),
      fileOf("The newest. [Terms](https://example.com/)"),
    ]);
    const { promise, resolve } = Promise.withResolvers<ArrayBuffer>();
    show(readAs(promise));
    show(newest);
    await act(async () => {
      await vi.waitFor(() => {
        expect(host.textContent).toContain("The newest.");
      });
      // Only now can the older one be read, and is drawn.
      resolve(older);
      await settled();
    });
    expect(host.textContent).not.toContain("An older line");
    const link = [...host.querySelectorAll<HTMLElement>("a")].find(
      ({ textContent }) => textContent === "Terms"
    );
    expect(link?.getAttribute("href")).toBeNull();
    act(() => {
      link?.click();
    });
    expect(opened).toHaveLength(1);
  });
});
