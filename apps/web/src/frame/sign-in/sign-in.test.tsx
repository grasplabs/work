// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { GoogleLogo, MicrosoftLogo } from "../../connections/brand-logos.ts";
import { lastUsedKey, readLastUsed, writeLastUsed } from "./last-used.ts";
import { SignIn } from "./sign-in.tsx";
import type { SignInProps } from "./sign-in.tsx";

// The sign-in page, drawn as a person sees it: its title names the page,
// a press chooses that way once and puts the others out of use, the way
// used last time comes first, and a guest's code is offered only where the
// page is given somewhere to send them.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const providers: SignInProps["providers"] = [
  { id: "microsoft", name: "Microsoft", icon: MicrosoftLogo },
  { id: "google", name: "Google", icon: GoogleLogo },
];

/** The page drawn with `given`; what it was told to leave for. */
const drawn = async (given: Partial<SignInProps> = {}) => {
  const chosen: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <I18nProvider i18n={i18n}>
        <SignIn
          language={null}
          onChoose={(id) => {
            chosen.push(id);
          }}
          providers={providers}
          {...given}
        />
      </I18nProvider>
    );
    await Promise.resolve();
  });
  const button = (words: string) =>
    [...host.querySelectorAll("button")].find((each) =>
      each.textContent.includes(words)
    );
  return { button, chosen, host, root };
};

describe("the sign-in page", () => {
  afterEach(() => {
    window.localStorage.clear();
    document.body.replaceChildren();
  });

  it("is the page's one main landmark, named by its title", async () => {
    const { host, root } = await drawn();
    const mains = host.querySelectorAll("main");
    expect(mains).toHaveLength(1);
    const title = mains[0]?.querySelector("h1");
    expect(title?.textContent).toBe("Log in to Grasp");
    expect(mains[0]?.getAttribute("aria-labelledby")).toBe(title?.id);
    act(() => {
      root.unmount();
    });
  });

  it("leaves for the way pressed, once, with the other ways out of use", async () => {
    const { button, chosen, root } = await drawn();
    act(() => {
      button("Continue with Google")?.click();
    });
    act(() => {
      button("Continue with Microsoft")?.click();
    });
    expect(chosen).toStrictEqual(["google"]);
    expect(button("Continue with Microsoft")?.disabled).toBeTruthy();
    act(() => {
      root.unmount();
    });
  });

  it("puts the way used last time in this browser first", async () => {
    writeLastUsed(lastUsedKey, "google");
    const { host, root } = await drawn();
    const ways = [...host.querySelectorAll<HTMLElement>("[data-way]")].map(
      (way) => way.dataset.way
    );
    expect(ways).toStrictEqual(["google", "microsoft"]);
    expect(host.textContent).toContain("Last used");
    act(() => {
      root.unmount();
    });
  });

  it("keeps the way pressed as this browser's last used, unless told not to", async () => {
    const kept = await drawn();
    act(() => {
      kept.button("Continue with Google")?.click();
    });
    expect(readLastUsed(lastUsedKey)).toBe("google");
    act(() => {
      kept.root.unmount();
    });
    const staffs = await drawn({
      providers: [{ id: "grasp-staff", name: "Grasp staff", icon: GoogleLogo }],
      remember: false,
    });
    act(() => {
      staffs.button("Continue with Grasp staff")?.click();
    });
    expect(readLastUsed(lastUsedKey)).toBe("google");
    act(() => {
      staffs.root.unmount();
    });
  });

  it("offers a guest's code only where it is given where to go", async () => {
    const without = await drawn();
    expect(
      without.host.querySelector("a[href^='/sign-in?by=code']")
    ).toBeNull();
    act(() => {
      without.root.unmount();
    });
    const withCode = await drawn({ codeHref: "/sign-in?by=code&returnTo=%2F" });
    const code = withCode.host.querySelector("a[href^='/sign-in?by=code']");
    expect(code?.textContent).toContain("Invited as a guest? Use a code");
    act(() => {
      withCode.root.unmount();
    });
  });
});
