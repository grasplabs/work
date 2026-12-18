// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import path from "node:path";

import { AppWindowIcon, Icon, WorkflowIcon } from "@grasp-os/ui/lib/icons";
import { radius } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { orbColours } from "../agents/orb/palette.ts";
import { brands } from "../connections/brands.ts";
import { MentionRow, MentionText, partsOf } from "./mention-pills.tsx";
import { mentionsOf, textOf, valueFor } from "./mentions.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const shapes = stylex.create({
  round: { borderRadius: radius.full, cornerShape: "round" },
});

const ann = { kind: "person", id: "one", label: "Ann" } as const;

const render = (content: ReactNode) => {
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
  });
  act(() => {
    root.render(content);
  });
  return host;
};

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
    const url = "https://ai-sdk.dev/docs/ai-sdk-core/decisions";
    const host = render(
      <MentionText
        text={`@Ann Check ${url}. /Review ${url}/@Ann`}
        mentions={[ann, { kind: "skill", id: "review", label: "Review" }]}
      />
    );
    expect(
      [...host.querySelectorAll("a")].map((link) => link.textContent)
    ).toStrictEqual([url, `${url}/@Ann`]);
    expect(
      [...host.querySelectorAll(":scope > span")].map(
        (pill) => pill.textContent
      )
    ).toStrictEqual(["@Ann", "/Review"]);
  });

  it("keeps the slash in the sentence and shows a provider mark only for a known brand", () => {
    const text = "/Capture notes, then /Post update and /Archive";
    const host = render(
      <MentionText
        text={text}
        mentions={[
          {
            kind: "skill",
            id: "capture",
            label: "Capture notes",
            provider: "notion",
          },
          {
            kind: "skill",
            id: "post",
            label: "Post update",
            provider: "unbranded",
          },
          { kind: "skill", id: "archive", label: "Archive" },
        ]}
      />
    );
    expect(host.textContent).toBe(text);
    expect(host.querySelectorAll("img")).toHaveLength(1);
    expect(
      host.querySelector('[title="/Capture notes"] img')?.getAttribute("src")
    ).toContain("/connectors/notion/logo.png");
  });

  it("gives the stylesheet each palette's own Orb colour, for the wash of an agent's pill", () => {
    const sheet = readFileSync(
      path.join(import.meta.dirname, "../styles.css"),
      "utf-8"
    );
    const washes = [
      ...sheet.matchAll(
        /\[data-orb="(?<palette>\w+)"\]\s*\)\s*\{\s*--agent-colour: (?<colour>#\w+);/gu
      ),
    ].map(({ groups }) => [groups?.palette, groups?.colour?.toUpperCase()]);
    expect(Object.fromEntries(washes)).toStrictEqual(orbColours);
    const host = render(
      <MentionText
        mentions={[
          { kind: "agent", id: "a", label: "Scout", face: "orb-ember" },
        ]}
        text="@Scout"
      />
    );
    expect(
      host.querySelector('[data-slot="mention"] [data-orb="ember"]')
    ).not.toBeNull();
  });

  it("distinguishes connectors, apps and workflows without reading their icons aloud", () => {
    const text = "Send @Sales CRM to @Weekly Close via @Gmail.";
    const host = render(
      <MentionText
        text={text}
        mentions={[
          { kind: "connector", id: "connector:gmail", label: "Gmail" },
          { kind: "app", id: "sales", label: "Sales CRM" },
          { kind: "workflow", id: "close", label: "Weekly Close" },
        ]}
      />
    );
    expect(host.textContent).toBe(text);
    for (const [label, icon] of [
      ["Sales CRM", AppWindowIcon],
      ["Weekly Close", WorkflowIcon],
      ["Gmail", brands.gmail.logo],
    ] as const) {
      expect(
        host.querySelector(`[title="@${label}"] [aria-hidden="true"] svg`)
          ?.innerHTML
      ).toBe(render(<Icon icon={icon} />).firstElementChild?.innerHTML);
    }
  });

  it("rounds the ends of every kind of mention alike", () => {
    const kinds = ["app", "workflow", "connector", "agent", "person"] as const;
    const host = render(
      <MentionText
        mentions={kinds.map((kind) => ({ kind, id: kind, label: kind }))}
        text={kinds.map((kind) => `@${kind}`).join(" ")}
      />
    );
    // StyleX gives a declaration the same class wherever it is written.
    const round = stylex.props(shapes.round).className?.split(" ") ?? [];
    const chips = [...host.querySelectorAll('[data-slot="mention"]')];
    expect(round).not.toHaveLength(0);
    expect(
      chips
        .filter((chip) => round.every((each) => chip.classList.contains(each)))
        .map((chip) => chip.getAttribute("title"))
    ).toStrictEqual(kinds.map((kind) => `@${kind}`));
  });

  it("draws the recorded face of each agent even when names match", () => {
    const host = render(
      <MentionText
        text="@Notes and @Notes"
        mentions={[
          { kind: "agent", id: "one", label: "Notes", face: "orb-ember" },
          { kind: "agent", id: "two", label: "Notes", face: "orb-evergreen" },
        ]}
      />
    );
    expect(
      [...host.querySelectorAll("svg")].map((svg) => ({
        colour: svg.querySelector("circle")?.getAttribute("fill"),
        eyes: svg.querySelectorAll("rect").length,
      }))
    ).toStrictEqual([
      { colour: orbColours.ember, eyes: 2 },
      { colour: orbColours.evergreen, eyes: 2 },
    ]);
  });

  it("uses the skill icon without a brand and replaces a failed catalog image with an initial", () => {
    const host = render(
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
              id: `connector:mcp_${"0".repeat(32)}`,
              label: "Example",
              hasLogo: true,
            },
          ]}
        />
      </>
    );
    expect(host.textContent).toBe("Post update@Example");
    const logo = host.querySelector("img");
    expect(logo?.getAttribute("src")).toBe(
      `/api/catalog/logos/connector/mcp_${"0".repeat(32)}`
    );
    expect(logo?.alt).toBe("");
    act(() => {
      logo?.dispatchEvent(new Event("error"));
    });
    expect(host.querySelector("svg text")?.textContent).toBe("E");
    expect(host.querySelector("img")).toBeNull();
  });

  it("shows the logo the web app ships for a built-in that core has none for, and for a skill that needs it", () => {
    const host = render(
      <MentionText
        text="@Miro /Draw a board"
        mentions={[
          { kind: "connector", id: "connector:miro", label: "Miro" },
          {
            kind: "skill",
            id: "draw",
            label: "Draw a board",
            provider: "miro",
          },
        ]}
      />
    );
    const logos = [...host.querySelectorAll("img")].map((image) =>
      image.getAttribute("src")
    );
    expect(logos).toHaveLength(2);
    for (const logo of logos) {
      expect(logo).toMatch(/\/connectors\/miro\/logo\.png/u);
    }
  });
});
