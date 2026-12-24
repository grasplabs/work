// @vitest-environment happy-dom

import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { wordsOf } from "../test-words.ts";
import { FrameFailure } from "./frame-failure.tsx";
import type { PageState } from "./page-host.ts";

// What an App's frame shows once its page failed: Grasp's card, headed
// under the App's own heading, saying why, with Try again and, for who
// builds the App, Fix with Grasp and the technical details; no way to Chat,
// as the App's bar stands around it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const shown = (
  state: Extract<PageState, { status: "failed" | "signed-out" }>,
  preview: boolean,
  onFix?: () => void,
  unavailable?: string,
  builds = onFix !== undefined
) => {
  const retries = { count: 0 };
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root?.render(
      <I18nProvider i18n={i18n}>
        <FrameFailure
          builds={builds}
          fix={onFix === undefined ? undefined : { onFix, unavailable }}
          onRetry={() => {
            retries.count += 1;
          }}
          preview={preview}
          state={state}
        />
      </I18nProvider>
    );
  });
  return { host, retries };
};

const button = (host: HTMLElement, name: string) =>
  [...host.querySelectorAll("button")].find(
    (element) => wordsOf(element) === name
  );

/** Whether the technical details are open, as their trigger says. */
const detailsOpen = (host: HTMLElement) =>
  button(host, "Technical details")?.getAttribute("aria-expanded");

describe("an App's frame whose page failed", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("says what happened under the App's heading, and tries again", () => {
    const { host, retries } = shown(
      { status: "failed", reason: "timed-out" },
      false
    );
    expect(host.querySelector("h2")?.textContent).toBe(
      "This page didn't start"
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "It took too long to open"
    );
    expect(button(host, "Go to Chat")).toBeUndefined();
    act(() => {
      button(host, "Try again")?.click();
    });
    expect(retries.count).toBe(1);
  });

  it.each([false, true])(
    "offers a new access check when a source can't be verified (preview %s)",
    (preview) => {
      const { host, retries } = shown(
        { status: "failed", reason: "unreadable" },
        preview
      );
      expect(host.textContent).toContain(
        "Try again or ask the owner for help."
      );
      act(() => {
        button(host, "Try again")?.click();
      });
      expect(retries.count).toBe(1);
    }
  );

  it("offers Fix with Grasp for a preview its draft broke, and the details folded", () => {
    const fixes = { count: 0 };
    const { host } = shown(
      { status: "failed", reason: "broken", detail: "SyntaxError" },
      true,
      () => {
        fixes.count += 1;
      }
    );
    expect(host.querySelector("h2")?.textContent).toBe(
      "The preview didn't start"
    );
    expect(host.textContent).toContain(
      "The draft has errors. Ask Grasp in the chat to fix them."
    );
    expect(button(host, "Technical details")).toBeDefined();
    act(() => {
      button(host, "Fix with Grasp")?.click();
    });
    expect(fixes.count).toBe(1);
  });

  it("says of a preview what happened as it appears, tries it again, and opens and folds its details", async () => {
    const { host, retries } = shown(
      { status: "failed", reason: "timed-out", detail: "page.timed_out: slow" },
      true,
      undefined,
      undefined,
      true
    );
    const said = host.querySelector('[role="alert"]')?.textContent;
    const folded = detailsOpen(host);
    await act(async () => {
      button(host, "Technical details")?.click();
      await Promise.resolve();
    });
    const opened = detailsOpen(host);
    const details = host.querySelector(
      '[role="region"][aria-label="Technical details"]'
    )?.textContent;
    await act(async () => {
      button(host, "Technical details")?.click();
      await Promise.resolve();
    });
    act(() => {
      button(host, "Try again")?.click();
    });

    expect(said).toContain("The preview didn't start");
    expect(said).toContain("It took too long to open");
    expect(details).toContain("page.timed_out: slow");
    expect({
      folded,
      opened,
      foldedAgain: detailsOpen(host),
      retries: retries.count,
    }).toStrictEqual({
      folded: "false",
      opened: "true",
      foldedAgain: "false",
      retries: 1,
    });
  });

  it("offers no Try again for a preview where trying again can't help", () => {
    const { host } = shown({ status: "failed", reason: "no-address" }, true);
    expect(host.querySelector("h2")?.textContent).toBe(
      "Apps aren't set up yet"
    );
    expect(button(host, "Try again")).toBeUndefined();
  });

  it("says nothing technical in a preview to whom core hasn't confirmed as its builder, nor to anyone of a refusal of their access", () => {
    const seen = (
      [
        ["broken", false],
        ["timed-out", false],
        ["broken", true],
        ["forbidden", true],
        ["unreadable", true],
        ["not-found", true],
        ["principal-changed", true],
      ] as const
    ).map(([reason, builds]) => {
      const { host } = shown(
        { status: "failed", reason, detail: "src/secret.ts:4" },
        true,
        undefined,
        undefined,
        builds
      );
      const details = button(host, "Technical details") !== undefined;
      act(() => {
        root?.unmount();
      });
      return [reason, builds, details];
    });
    expect(seen).toStrictEqual([
      ["broken", false, false],
      ["timed-out", false, false],
      ["broken", true, true],
      ["forbidden", true, false],
      ["unreadable", true, false],
      ["not-found", true, false],
      ["principal-changed", true, false],
    ]);
  });

  it("offers no fix where the draft did not cause it", () => {
    const { host } = shown(
      { status: "failed", reason: "forbidden" },
      true,
      () => {
        // Never offered here.
      }
    );
    expect(host.querySelector("h2")?.textContent).toBe(
      "You can't open this App"
    );
    expect(button(host, "Fix with Grasp")).toBeUndefined();
  });

  it.each(["disconnected", "not-running"] as const)(
    "offers no fix of the App where nothing is wrong with it (%s)",
    (reason) => {
      const { host } = shown({ status: "failed", reason }, false, () => {});
      expect(button(host, "Try again")).toBeDefined();
      expect(button(host, "Fix with Grasp")).toBeUndefined();
    }
  );

  it("tells who only uses the App that it doesn't load, with Try again alone, and who builds it why, with Fix with Grasp", () => {
    const failed = {
      status: "failed",
      reason: "broken",
      detail: "SyntaxError: secret",
    } as const;
    const seen = [undefined, () => {}].map((onFix) => {
      const { host } = shown(failed, false, onFix);
      const said = {
        title: host.querySelector("h2")?.textContent,
        why: host.querySelector("p")?.textContent,
        acts: ["Fix with Grasp", "Try again", "Technical details"].filter(
          (name) => button(host, name) !== undefined
        ),
        detailed: host.textContent.includes("secret"),
      };
      act(() => {
        root?.unmount();
      });
      return said;
    });
    expect(seen).toStrictEqual([
      {
        title: "This app couldn't load right now",
        why: "Someone who builds it can check its settings.",
        acts: ["Try again"],
        detailed: false,
      },
      {
        title: "This page couldn't load",
        why: "This page has errors. Grasp can find out why and fix them.",
        acts: ["Fix with Grasp", "Try again", "Technical details"],
        detailed: true,
      },
    ]);
  });

  it("keeps Fix with Grasp in its place, out of use, while no AI provider answers", () => {
    const fixes = { count: 0 };
    const { host } = shown(
      { status: "failed", reason: "broken" },
      true,
      () => {
        fixes.count += 1;
      },
      "Connect an AI provider to start asking"
    );
    const fix = button(host, "Fix with Grasp");
    act(() => {
      fix?.click();
    });
    expect({
      disabled: fix?.getAttribute("aria-disabled"),
      fixes: fixes.count,
    }).toStrictEqual({ disabled: "true", fixes: 0 });
  });

  it("says of a version turned off what happened and what to do, never who turned it off", () => {
    const { host } = shown({ status: "failed", reason: "revoked" }, false);
    expect(host.querySelector("h2")?.textContent).toBe(
      "This version was turned off"
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "This version of the App was turned off, so the page was stopped. Someone who builds it can publish another version from History."
    );
  });
});
