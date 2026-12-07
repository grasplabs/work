// @vitest-environment happy-dom
import type { AppsAddressSettings } from "@grasp-os/shared/org-settings";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { AppsAddressView } from "./apps-address.tsx";

// Settings › Workspace › Address for Apps, on an install on its own
// premises: where its Apps open, read-only, and a warning where none is
// set up or where the Apps share Grasp's site.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** What the row shows an admin for `address`: its value and its warnings. */
const shown = (address: AppsAddressSettings) => {
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <AppsAddressView address={address} />
      </I18nProvider>
    );
  });
  const input = host.querySelector("input");
  return {
    value: input?.value,
    readOnly: input?.readOnly,
    warnings: [...host.querySelectorAll("[role=alert], [role=status]")].map(
      (each) => each.textContent?.trim() ?? ""
    ),
  };
};

describe("the Apps' address row", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("shows where Apps open, read-only, and warns of nothing on a domain of their own", () => {
    expect(
      shown({ origin: "https://*.apps-example.net", sharesSite: false })
    ).toStrictEqual({
      value: "*.apps-example.net",
      readOnly: true,
      warnings: [],
    });
  });

  it("says no address is set up, and that no App can open", () => {
    expect(shown({ origin: null, sharesSite: false })).toStrictEqual({
      value: "Not set up",
      readOnly: true,
      warnings: [
        "No address is set up for Apps yet, so no App can open. Whoever installed Grasp sets it up, with a DNS record and a certificate for it.",
      ],
    });
  });

  it("warns that Apps sharing Grasp's site are kept less apart from it", () => {
    expect(
      shown({ origin: "https://*.apps.example.com", sharesSite: true })
    ).toStrictEqual({
      value: "*.apps.example.com",
      readOnly: true,
      warnings: [
        "Apps share a domain with Grasp here, which keeps them less apart from it than a domain of their own would. Whoever installed Grasp can give them one.",
      ],
    });
  });
});
