import { afterEach, describe, expect, it } from "vite-plus/test";

import { shown, watch } from "../src/app/preview-wave.ts";

// A preview's update wave (preview-wave.ts) in a real page: what an update
// changes, as React leaves it in the DOM, is what the wave crosses, and
// nothing else. The page here stands in for an App's: each test changes
// it as an update would, between `watch` and `shown`, as the preview
// runtime calls them around an update.

/** An element of `tag`, sized by `style`, holding `children`. */
const element = (
  tag: string,
  style: Partial<CSSStyleDeclaration>,
  ...children: (Node | string)[]
): HTMLElement => {
  const made = document.createElement(tag);
  Object.assign(made.style, style);
  made.append(...children);
  return made;
};

/** The boxes the wave lights, rounded, once the update's mutations are seen. */
const lit = async (): Promise<string[]> => {
  await Promise.resolve();
  return [...document.querySelectorAll("grasp-wave")].map((light) => {
    const box = light.getBoundingClientRect();
    return `${Math.round(box.width)}x${Math.round(box.height)}`;
  });
};

/** The box `target` has, rounded, as `lit` gives one. */
const boxOf = (target: Element): string => {
  const box = target.getBoundingClientRect();
  return `${Math.round(box.width)}x${Math.round(box.height)}`;
};

/** A page with a heading, a list and a table, each in view. */
const page = () => {
  const items = ["Call Anna", "Order two laptops"].map((text) =>
    element("li", { height: "20px" }, text)
  );
  const rows = ["1000", "1001"].map((id) =>
    element("tr", {}, element("td", { width: "100px" }, id))
  );
  const body = element("tbody", {}, ...rows);
  const main = element(
    "main",
    { width: "600px" },
    element("h1", { height: "32px" }, "Team desk"),
    element("ul", {}, ...items),
    element("table", {}, body)
  );
  document.body.replaceChildren(main);
  return { main, items, body };
};

describe("a preview's update wave", () => {
  afterEach(() => {
    // A new update ends the running wave: nothing outlives the test.
    watch();
    shown("applied");
    document.body.replaceChildren();
  });

  it("crosses a card the update added, and nothing else", async () => {
    const { main } = page();
    watch();
    const card = element(
      "section",
      { width: "300px", height: "100px" },
      "This week"
    );
    main.append(card);
    const lights = await lit();
    shown("applied");
    expect(lights).toStrictEqual([boxOf(card)]);
  });

  it("crosses the one list item whose text changed", async () => {
    const { items } = page();
    const [first] = items;
    watch();
    first?.firstChild?.replaceWith("Call Anna back about the invoice");
    const lights = await lit();
    shown("applied");
    expect(lights).toStrictEqual(first === undefined ? [] : [boxOf(first)]);
  });

  it("crosses a table row the update added", async () => {
    const { body } = page();
    watch();
    const row = element("tr", {}, element("td", { width: "100px" }, "999"));
    body.prepend(row);
    const lights = await lit();
    shown("applied");
    expect(lights).toStrictEqual([boxOf(row)]);
  });

  it("crosses a small change deep in a large container, not the container", async () => {
    const deep = element("span", {}, "Refund");
    const container = element(
      "div",
      { width: "800px", height: "300px" },
      element("div", {}, element("p", {}, deep))
    );
    document.body.replaceChildren(container);
    watch();
    deep.textContent = "Refund approved";
    const lights = await lit();
    shown("applied");
    expect(lights).toStrictEqual([boxOf(deep)]);
  });

  it("crosses nothing for what React wrote back as it was", async () => {
    const field = element("input", {});
    field.setAttribute("name", "note");
    const { main } = page();
    main.append(field);
    watch();
    field.removeAttribute("name");
    field.setAttribute("name", "note");
    field.setAttribute("value", "typed");
    const lights = await lit();
    shown("applied");
    expect(lights).toStrictEqual([]);
  });

  it("crosses nothing for what was only removed", async () => {
    const { items } = page();
    watch();
    items[1]?.remove();
    const lights = await lit();
    shown("applied");
    expect(lights).toStrictEqual([]);
  });

  it("crosses nothing when the change is most of the frame, a new page", async () => {
    const { main } = page();
    watch();
    main.replaceChildren(
      element("div", { width: "100vw", height: "90vh" }, "A new page")
    );
    const lights = await lit();
    shown("applied");
    expect(lights).toStrictEqual([]);
  });

  it("crosses nothing under what covers it, an open dialog's backdrop, but what changed in the dialog", async () => {
    const { main } = page();
    const dialog = element(
      "div",
      { width: "200px", height: "80px", background: "white" },
      "Details"
    );
    const backdrop = element(
      "div",
      { position: "fixed", inset: "0", display: "grid", placeItems: "center" },
      dialog
    );
    document.body.append(backdrop);
    watch();
    main.append(
      element("section", { width: "300px", height: "100px" }, "Behind")
    );
    const behind = await lit();
    dialog.textContent = "More details";
    const inside = await lit();
    shown("applied");
    expect({ behind, inside }).toStrictEqual({
      behind: [],
      inside: [boxOf(dialog)],
    });
  });

  it("lights only the part of a change its scrolled container shows", async () => {
    const tall = element("div", { width: "300px", height: "400px" }, "Tall");
    const scroller = element(
      "div",
      { width: "300px", height: "100px", overflow: "auto" },
      element("div", { height: "50px" }),
      tall
    );
    document.body.replaceChildren(scroller);
    watch();
    tall.textContent = "Taller";
    const lights = await lit();
    shown("applied");
    // 50 px of the container are above it: 50 of its 400 show.
    expect(lights).toStrictEqual([
      `${Math.round(tall.getBoundingClientRect().width)}x50`,
    ]);
  });

  it("ends a failed update's wave, and shows the update that restores it at once", async () => {
    const { main } = page();
    watch();
    main.append(
      element("section", { width: "300px", height: "100px" }, "Error")
    );
    const failing = await lit();
    shown("broken");
    const afterFailure = await lit();
    watch();
    main.append(
      element("section", { width: "300px", height: "100px" }, "Restored")
    );
    const restoring = await lit();
    shown("applied");
    watch();
    main.append(
      element("section", { width: "300px", height: "100px" }, "Next")
    );
    const next = await lit();
    shown("applied");
    expect({
      failing: failing.length,
      afterFailure,
      restoring,
      next: next.length,
    }).toStrictEqual({ failing: 1, afterFailure: [], restoring: [], next: 1 });
  });

  it("takes no input: its light lets every pointer through", async () => {
    const { main } = page();
    watch();
    main.append(
      element("section", { width: "300px", height: "100px" }, "This week")
    );
    await lit();
    const light = document.querySelector("grasp-wave");
    shown("applied");
    expect(light === null ? null : getComputedStyle(light).pointerEvents).toBe(
      "none"
    );
  });
});
