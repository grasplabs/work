// @vitest-environment happy-dom
import { GlobeIcon, MailIcon } from "@grasp-os/ui/lib/icons";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import {
  GoogleDocsLogo,
  GoogleLogo,
  NotionLogo,
} from "../../connections/brand-logos.ts";
import { BrandGitHub } from "../../frame/brands.ts";
import { MentionText } from "../composer/mention-pills.tsx";
import { domainMarkOf } from "./link-mark.tsx";

describe(domainMarkOf, () => {
  it("uses the most specific bundled mark for a host or its subdomains", () => {
    expect(domainMarkOf("https://notion.so")).toBe(NotionLogo);
    expect(domainMarkOf("http://sub.Notion.so:8080/a")).toBe(NotionLogo);
    expect(domainMarkOf("https://docs.google.com/document")).toBe(
      GoogleDocsLogo
    );
    expect(domainMarkOf("https://www.google.com")).toBe(GoogleLogo);
    expect(domainMarkOf("https://github.com./org")).toBe(BrandGitHub);
  });

  it("uses the mail mark regardless of the recipient’s domain", () => {
    expect(domainMarkOf("mailto:ann@notion.so")).toBe(MailIcon);
  });

  it("chooses the globe for other hosts even when the address names a brand", () => {
    for (const href of [
      "https://private.example",
      "https://notion.so.evil.com",
      "https://notnotion.so",
      "https://github.com@evil.com/notion.so",
    ]) {
      expect(domainMarkOf(href)).toBe(GlobeIcon);
    }
    expect(domainMarkOf("ftp://github.com")).toBeUndefined();
    expect(domainMarkOf("https://[")).toBeUndefined();
  });
});

const bubble = (text: string) => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <MentionText text={text} mentions={undefined} />
  );
  return host;
};

describe("pasted web addresses", () => {
  it("leaves sentence punctuation in place and opens the visible link in its own tab", () => {
    const url = "https://ai-sdk.dev/docs/ai-sdk-core/decisions";
    const host = bubble(`Check ${url}.`);
    const link = host.querySelector("a");
    expect(host.textContent).toBe(`Check ${url}.`);
    expect(link).toMatchObject({
      textContent: url,
      href: url,
      target: "_blank",
      rel: "noopener noreferrer",
    });
    expect(
      link?.querySelector('[aria-hidden="true"]:first-child svg')
    ).toBeTruthy();
    expect(host.querySelector("img")).toBeNull();
  });

  it("keeps balanced delimiters and ignores embedded or invalid addresses", () => {
    const text =
      "See (http://example.org/a_(b)), https://[::1]:8080/!?:; and [https://example.org]. Skip xhttps://example.org https://[bad https:///path https://github.com@evil.com mailto:a@example.org";
    const host = bubble(text);
    expect(host.textContent).toBe(text);
    expect(
      [...host.querySelectorAll("a")].map((link) => link.textContent)
    ).toStrictEqual([
      "http://example.org/a_(b)",
      "https://[::1]:8080/",
      "https://example.org",
    ]);
  });
});
