// @vitest-environment happy-dom
import { STARTING_ORG_RULES } from "@grasp-os/shared/admin/onboarding-admin";
import { describe, expect, it } from "vite-plus/test";

import {
  bothTalked,
  orders,
} from "../../../../packages/shared/test/admin/fixtures/bakkerij.ts";
import { act, companies, settle } from "../../test/app.tsx";

// An organization's Workflows once its list is longer than a glance: it is
// searched by name, and what it shows is counted against all of them; a
// search that finds nothing says so, with the way back to all. How each
// row reads is in test/admin-workflows.test.ts.

/** Sales's orders and five more pieces of its work, each its own. */
const sixWorks = [
  orders,
  ...[
    "Baking bread",
    "Delivering",
    "Invoicing",
    "Ordering flour",
    "Pricing",
  ].map((name, at) => ({ ...orders, id: `work-${String(at)}`, name })),
];

/** The workflows' names in the list, in its order. */
const names = (): string[] =>
  [
    ...document.querySelectorAll(
      'main table[aria-label="Workflows"] tbody tr > :first-child'
    ),
  ].map((cell) => cell.textContent?.trim() ?? "");

const main = () => document.querySelector("main")?.textContent ?? "";

/** Types `words` into the search, as a person does. */
const search = async (words: string) => {
  const input = document.querySelector<HTMLInputElement>(
    'input[aria-label="Search workflows"]'
  );
  await act(() => {
    if (input === null) {
      return;
    }
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, words);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
};

const pressClear = async () => {
  await act(() => {
    [...document.querySelectorAll("button")]
      .find((button) => button.textContent?.trim() === "Clear filters")
      ?.click();
  });
  await settle();
};

describe("an organization's workflows, searched", () => {
  it("finds a workflow by name, counts what it shows of all of them, and clears back to all when nothing matches", async () => {
    const shown = companies();
    const base = shown.add({
      ...bothTalked,
      works: { works: sixWorks, rules: STARTING_ORG_RULES, counted: [] },
    });
    await shown.open(`${base}/workflows`);
    const all = {
      count: names().length,
      says: main().includes("Showing 6 of 6 workflows"),
    };

    await search("bread");
    const found = {
      names: names(),
      says: main().includes("Showing 1 of 6 workflows"),
    };

    await search("nothing by this name");
    const none = {
      names: names(),
      says: main().includes("No matching workflows"),
    };

    await pressClear();

    expect({ all, found, none, cleared: names().length }).toStrictEqual({
      all: { count: 6, says: true },
      found: { names: ["Baking bread"], says: true },
      none: { names: [], says: true },
      cleared: 6,
    });
  });
});
