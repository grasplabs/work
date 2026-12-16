// @vitest-environment happy-dom

import { describe, expect, it } from "vite-plus/test";

import { orbColours } from "../agents/orb/palette.ts";
import { chatMentionsOf, mentionsOf, textOf, valueFor } from "./mentions.tsx";

describe("agent mentions", () => {
  it("restores each agent's own Orb from a draft and sends only the IDs to core", () => {
    const picks = [
      {
        kind: "agent",
        id: "one",
        label: "Minutes",
        trigger: "@",
        face: "orb-ember",
      },
      {
        kind: "agent",
        id: "two",
        label: "Triage",
        trigger: "@",
        face: "orb-evergreen",
      },
    ];
    const text = "@Minutes and @Triage";
    const draft = mentionsOf(valueFor(text, picks));
    expect(draft).toStrictEqual(picks);
    const restored = valueFor(text, draft);
    expect(textOf(restored)).toBe(text);
    expect(chatMentionsOf(draft)).toStrictEqual([
      { kind: "agent", id: "one" },
      { kind: "agent", id: "two" },
    ]);
    const icons = restored.flatMap((part) =>
      typeof part === "string" ? [] : [part.data?.icon]
    );
    expect(icons).toStrictEqual(
      [orbColours.ember, orbColours.evergreen].map((fill): unknown =>
        expect.arrayContaining([["circle", expect.objectContaining({ fill })]])
      )
    );
  });
});
