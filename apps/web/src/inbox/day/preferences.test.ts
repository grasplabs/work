import { i18n } from "@lingui/core";
import { describe, expect, it } from "vite-plus/test";

import { dayIds } from "./day-lives.ts";
import { arrange, startingPreferences, topic } from "./preferences.ts";
import type { HomePreferences, Rule } from "./preferences.ts";

// What Home keeps of the day, and in which order, for each kind of
// preference: a source turned off, a topic Home starts with, words the
// person typed, a topic made from a card, and Show hidden.

const day = dayIds.map((id) => ({ id }));

const ids = (preferences: HomePreferences) => {
  const { shown, hidden } = arrange(day, preferences);
  return {
    shown: shown.map(({ id }) => id),
    hidden: hidden.map(({ id }) => id),
  };
};

const starting = (): HomePreferences => startingPreferences(i18n);

const rule = (fields: Omit<Rule, "id">): Rule => ({ id: "test", ...fields });

describe("Home's preferences", () => {
  it("keep the whole day in its own order as they start", () => {
    expect(ids(starting())).toStrictEqual({ shown: [...dayIds], hidden: [] });
  });

  it("leave out every card from a source turned off", () => {
    const tuned: HomePreferences = { ...starting(), off: ["slack", "zoom"] };
    expect(ids(tuned).hidden).toStrictEqual(["message", "zoom"]);
  });

  it("leave out what a topic names: the person's words, and a topic from a card", () => {
    const base = starting();
    const hiding = (...rules: Rule[]): string[] =>
      ids({ ...base, hide: [...base.hide, ...rules] }).hidden;
    expect({
      app: hiding(rule({ text: "Anything from Slack" })),
      kind: hiding(rule({ text: "Automated alerts" })),
      narrowed: hiding(rule({ text: "Client meetings" })),
      nothing: hiding(rule({ text: "Whatever feels dull" })),
      card: hiding(rule({ text: "", sourceKey: "notion", kind: "mention" })),
    }).toStrictEqual({
      app: ["message"],
      kind: ["linear"],
      narrowed: ["meeting"],
      nothing: [],
      card: ["notion"],
    });
  });

  it("put first what Show me names, the rest after, each in the day's order", () => {
    const base = starting();
    const tuned: HomePreferences = {
      ...base,
      show: [...base.show, rule({ text: "Linear issues" })],
    };
    expect(ids(tuned).shown.slice(0, 4)).toStrictEqual([
      "drafts",
      "meeting",
      "linear",
      "sharepoint",
    ]);
  });

  it("show what they leave out for now with Show hidden, and still say what it is", () => {
    const tuned: HomePreferences = {
      ...starting(),
      off: ["slack"],
      revealed: true,
    };
    expect(ids(tuned)).toStrictEqual({
      shown: [...dayIds],
      hidden: ["message"],
    });
  });

  it("make a topic of typed words, and none of blank ones", () => {
    expect({
      typed: topic("  Recruiting reminders ")?.text,
      blank: topic("   "),
    }).toStrictEqual({ typed: "Recruiting reminders", blank: undefined });
  });
});
