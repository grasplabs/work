// @vitest-environment happy-dom

import { describe, expect, it } from "vite-plus/test";

import { chatMentionsOf, mentionsOf, textOf, valueFor } from "./mentions.tsx";

describe("agent mentions", () => {
  it("keeps the words of a saved draft without sending an agent reference", () => {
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
    expect(valueFor(text, picks)).toStrictEqual([text]);
    expect(chatMentionsOf(picks)).toStrictEqual([]);
    expect(textOf(valueFor(text, draft))).toBe(text);
  });
});
