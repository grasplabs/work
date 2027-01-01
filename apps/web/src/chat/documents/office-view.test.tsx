// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { OfficeView } from "./office-view.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/**
 * What opening a document shows once making it fails with `error`: a
 * viewer's own file gone after a new release fails it the same way, which
 * no test can make happen. Rejects with what reaches the route.
 */
const opened = async (error: Error): Promise<string> => {
  const host = document.createElement("div");
  document.body.append(host);
  let asked = false;
  const version = {
    document: {
      callId: "a",
      title: "Plan",
      get markdown(): string {
        asked = true;
        throw error;
      },
      format: "word" as const,
    },
    found: { pages: new Map(), ids: new Map() },
  };
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <OfficeView onTab={() => {}} tab={0} version={version} />
      </I18nProvider>
    );
  });
  await act(async () => {
    await vi.waitUntil(() => asked);
  });
  return host.textContent;
};

describe("a document that couldn't be opened", () => {
  afterEach(() => {
    act(() => root?.unmount());
    document.body.replaceChildren();
  });

  it("leaves a file a new release took away to the route, which loads Grasp anew", async () => {
    const gone = new TypeError(
      "Failed to fetch dynamically imported module: /viewer.js"
    );
    await expect(opened(gone)).rejects.toBe(gone);
  });

  it("says so in its place for anything else", async () => {
    await expect(opened(new Error("No such font"))).resolves.toContain(
      "couldn't be shown here"
    );
  });
});
