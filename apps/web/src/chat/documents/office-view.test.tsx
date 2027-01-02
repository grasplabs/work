// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { CatchBoundary } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { OfficeView } from "./office-view.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Loaded once up front so the viewer import started beside making the file is
// already settled before a test tears the document down.
await import("../../frame/artifact-viewer/viewers/docx-viewer.tsx");

let root: Root | undefined;

const goneModule = "Failed to fetch dynamically imported module: /viewer.js";

/** Lets pending microtasks and React commits settle inside `act`. */
const flush = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    queueMicrotask(() => {
      resolve(true);
    });
    await promise;
  });
};

/**
 * What opening a document shows, or throws to the route, once making it fails
 * with `error`: a viewer's own file gone after a new release fails it the same
 * way, which no test can make happen.
 */
const opened = async (
  error: Error
): Promise<{ shown: string; thrown: unknown }> => {
  const host = document.createElement("div");
  document.body.append(host);
  let thrown: unknown;
  const version = {
    document: {
      callId: "a",
      title: "Plan",
      get markdown(): string {
        throw error;
      },
      format: "word" as const,
    },
    found: { pages: new Map(), ids: new Map() },
  };
  act(() => {
    root = createRoot(host, { onCaughtError: () => {} });
    root.render(
      <I18nProvider i18n={i18n}>
        <CatchBoundary
          errorComponent={() => null}
          getResetKey={() => "reset"}
          onCatch={(caught) => {
            thrown = caught;
          }}
        >
          <OfficeView onTab={() => {}} tab={0} version={version} />
        </CatchBoundary>
      </I18nProvider>
    );
  });
  const loading = host.textContent;
  await vi.waitUntil(async () => {
    await flush();
    return thrown !== undefined || host.textContent !== loading;
  });
  return { shown: host.textContent, thrown };
};

describe("a document that couldn't be opened", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("leaves a file a new release took away to the route, which loads Grasp anew", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    const gone = new TypeError(goneModule);
    const result = await opened(gone);
    expect(result.thrown).toBe(gone);
  });

  it("says so in its place when the browser is offline", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const result = await opened(new TypeError(goneModule));
    expect(result.thrown).toBeUndefined();
    expect(result.shown).toContain("couldn't be shown here");
  });

  it("says so in its place for anything else", async () => {
    const result = await opened(new Error("No such font"));
    expect(result.thrown).toBeUndefined();
    expect(result.shown).toContain("couldn't be shown here");
  });
});
