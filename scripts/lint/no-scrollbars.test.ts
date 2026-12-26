import { RuleTester } from "oxlint/plugins-dev";
import { describe, expect, it } from "vite-plus/test";

import grasp from "./grasp-plugin.ts";
import { findScrollbar } from "./no-scrollbars.ts";

describe(findScrollbar, () => {
  it.each([
    ["overflow-scroll", "overflow-scroll"],
    ["flex overflow-y-scroll p-2", "overflow-y-scroll"],
    ["md:overflow-x-scroll", "overflow-x-scroll"],
    ["scrollbar-thin", "scrollbar-thin"],
    ["[&::-webkit-scrollbar]:hidden", "::-webkit-scrollbar"],
  ])("finds the bar in %j", (text, found) => {
    expect(findScrollbar(text)).toBe(found);
  });

  it.each([
    "overflow-auto",
    "overflow-y-auto overflow-x-hidden",
    "scrollbar-none",
    "scroll-smooth scroll-mt-4",
    "No scrollbars here, just words about overflow.",
  ])("lets %j through", (text) => {
    expect(findScrollbar(text)).toBeUndefined();
  });
});

// The rule as oxlint runs it, over styles as StyleX takes them.
Object.assign(RuleTester, { describe, it });

/** Whether `value` is a rule as RuleTester takes it (no-slow-motion.test.ts). */
const isRule = (value: unknown): value is Parameters<RuleTester["run"]>[1] =>
  typeof value === "object" && value !== null && "create" in value;

const rule = grasp.rules["no-scrollbars"];
if (!isRule(rule)) {
  throw new Error("grasp/no-scrollbars isn't a rule");
}

/** A style object with `styles`, refused for `found`. */
const shown = (styles: string, found: string) => ({
  code: `stylex.create({ list: { ${styles} } });`,
  errors: [{ messageId: "className", data: { found } }],
});

new RuleTester().run("grasp/no-scrollbars", rule, {
  invalid: [
    shown('scrollbarWidth: "thin"', "scrollbarWidth: thin"),
    shown(
      'overflow: "scroll", scrollbarWidth: { default: null, ":hover": "none" }',
      "overflow: scroll"
    ),
    shown("scrollbarWidth: `thin`", "scrollbarWidth: thin"),
    shown('overflow: "scroll"', "overflow: scroll"),
    shown('overflow: "hidden scroll"', "overflow: hidden scroll"),
    shown(
      'overflowY: { default: "auto", ":hover": "scroll" }',
      "overflowY: scroll"
    ),
    shown('overflowX: wide ? "auto" : "scroll"', "overflowX: scroll"),
  ],
  valid: [
    'stylex.create({ list: { overflowY: "auto", scrollbarWidth: "none" } });',
    'stylex.create({ pane: { overflow: "scroll", scrollbarWidth: "none" } });',
    'const menu = { overflow: "hidden", label: "scroll", toString: "a" };',
  ],
});
