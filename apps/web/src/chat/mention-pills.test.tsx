// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { MentionRow, MentionText, partsOf } from "./mention-pills.tsx";
import { mentionsOf, textOf, valueFor } from "./mentions.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const ann = { kind: "person", id: "one", label: "Ann" } as const;

describe("mention pills", () => {
  it("matches whole names, leaving longer words and email addresses intact", () => {
    expect(partsOf("ask @Anna, then @Ann", [ann])).toStrictEqual([
      "ask @Anna, then ",
      ann,
    ]);
    expect(partsOf("me@Ann and @Année (@Ann)", [ann])).toStrictEqual([
      "me@Ann and @Année (",
      ann,
      ")",
    ]);
  });

  it("prefers the longest label and preserves the order of picks with the same name", () => {
    const lee = { ...ann, id: "two", label: "Ann Lee" };
    const other = { ...ann, id: "three" };
    expect(partsOf("@Ann Lee, @Ann, @Ann", [ann, lee, other])).toStrictEqual([
      lee,
      ", ",
      ann,
      ", ",
      other,
    ]);
  });

  it("renders every occurrence when history carries a single resolved ID", () => {
    expect(partsOf("@Ann and @Ann", [ann])).toStrictEqual([ann, " and ", ann]);
  });

  it("restores a slash skill draft as a token that serializes with one slash", () => {
    const skill = {
      kind: "skill",
      id: "person:take-notes",
      trigger: "/",
      label: "Take notes",
    };
    const draft = "/Take notes for @Ann";
    const picks = [skill, { ...ann, trigger: "@" }];
    const value = valueFor(draft, picks);
    expect(value[0]).toMatchObject({
      type: "skill",
      value: "skill:person:take-notes",
      label: "/Take notes",
      data: { trigger: "/" },
    });
    expect(mentionsOf(value)).toStrictEqual(picks);
    expect(textOf(value)).toBe(draft);
  });

  it("keeps picks beside pasted URLs and leaves names inside a URL alone", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    onTestFinished(() => {
      act(() => {
        root.unmount();
      });
    });
    const url = "https://ai-sdk.dev/docs/ai-sdk-core/decisions";
    act(() => {
      root.render(
        <MentionText
          text={`@Ann Check ${url}. /Review ${url}/@Ann`}
          mentions={[ann, { kind: "skill", id: "review", label: "Review" }]}
        />
      );
    });
    expect(
      [...host.querySelectorAll("a")].map((link) => link.textContent)
    ).toStrictEqual([url, `${url}/@Ann`]);
    expect(
      [...host.querySelectorAll(":scope > span")].map(
        (pill) => pill.textContent
      )
    ).toStrictEqual(["AAnn", "/Review"]);
  });

  it("uses the skill icon without a brand and replaces a failed catalog image with an initial", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    onTestFinished(() => {
      act(() => {
        root.unmount();
      });
    });
    act(() => {
      root.render(
        <>
          <MentionRow
            mention={{
              kind: "skill",
              id: "post",
              provider: "unbranded",
              label: "Post update",
            }}
            description={undefined}
          />
          <MentionText
            text="@Example"
            mentions={[
              {
                kind: "connector",
                id: "connector:example",
                label: "Example",
                hasLogo: true,
              },
            ]}
          />
        </>
      );
    });
    expect(host.textContent).toBe("Post updateExample");
    const logo = host.querySelector("img");
    expect(logo).toBeInstanceOf(HTMLImageElement);
    act(() => {
      logo?.dispatchEvent(new Event("error"));
    });
    expect(host.querySelector("svg text")?.textContent).toBe("E");
    expect(host.querySelector("img")).toBeNull();
  });
});
