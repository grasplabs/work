// @vitest-environment happy-dom
import type { Json } from "@grasp-os/shared/json";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { JsonFields } from "./json-fields.tsx";

// What a decision is about, as its reader hears it: each field's name with
// its value, short facts before longer ones, a list as its items.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const show = (value: Json): void => {
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <JsonFields value={value} />
      </I18nProvider>
    );
  });
};

/** What an element says: a list's items one by one, else its text. */
const said = (element: Element | null): string | string[] | undefined => {
  const items = [...(element?.querySelectorAll("li") ?? [])];
  return items.length > 0
    ? items.map((item) => item.textContent)
    : element?.textContent;
};

/** Every field shown, in order: its name and what it says. */
const fields = () =>
  [...document.querySelectorAll("dt")].map((name) => [
    name.textContent,
    said(name.nextElementSibling),
  ]);

describe("what a decision is about, as fields", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("puts short facts before longer text and lists, each list item on its own", () => {
    const summary = "Three checks failed, so the pack can't go out as it is.";
    show({
      summary,
      address: "Main St 1\nUtrecht",
      openBlockers: ["No signed contract", "Price is missing"],
      high: 5,
      owner: { name: "Anna", team: "Sales" },
      verdict: "Hold",
      final: false,
      signed: true,
      reviewer: null,
      notes: [],
    });

    expect(fields()).toStrictEqual([
      ["High", "5"],
      ["Verdict", "Hold"],
      ["Final", "No"],
      ["Signed", "Yes"],
      ["Reviewer", "–"],
      ["Notes", "–"],
      ["Summary", summary],
      ["Address", "Main St 1\nUtrecht"],
      ["Open blockers", ["No signed contract", "Price is missing"]],
      ["Owner", "Name: Anna; Team: Sales"],
    ]);
  });

  it("shows a dash for what is blank or empty, in a list and in a nested object too", () => {
    show({
      comment: "   ",
      items: ["", {}, [], "Globex"],
      owner: { note: "", tags: [] },
    });

    expect(fields()).toStrictEqual([
      ["Comment", "–"],
      ["Items", ["–", "–", "–", "Globex"]],
      ["Owner", "Note: –; Tags: –"],
    ]);
  });

  it("shows a dash where there are no fields at all", () => {
    show({});

    expect(said(document.body)).toBe("–");
  });

  it("shows a list that stands alone as its items", () => {
    show(["Globex", "Initech"]);

    expect(said(document.body)).toStrictEqual(["Globex", "Initech"]);
  });
});
