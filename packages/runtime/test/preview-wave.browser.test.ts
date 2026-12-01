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
  const first = element("li", { height: "20px" }, "Call Anna");
  const second = element("li", { height: "20px" }, "Order two laptops");
  const body = element(
    "tbody",
    {},
    element("tr", {}, element("td", { width: "100px" }, "1000"))
  );
  const main = element(
    "main",
    { width: "600px" },
    element("h1", { height: "32px" }, "Team desk"),
    element("ul", {}, first, second),
    element("table", {}, body)
  );
  document.body.replaceChildren(main);
  return { main, first, second, body };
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
    const { first } = page();
    watch();
    first.firstChild?.replaceWith("Call Anna back about the invoice");
    const lights = await lit();
    shown("applied");
    expect(lights).toStrictEqual([boxOf(first)]);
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
    // A chart redraws its groups as they were.
    const group = main.querySelector("h1");
    group?.replaceWith(group.cloneNode(true));
    const lights = await lit();
    shown("applied");
    expect(lights).toStrictEqual([]);
  });

  it("crosses nothing for what was only removed", async () => {
    const { second } = page();
    watch();
    second.remove();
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

  it("crosses nothing behind an open modal dialog, and wipes in what changed in it without a light under the top layer", async () => {
    const { main } = page();
    const dialog = document.createElement("dialog");
    dialog.append("Details");
    document.body.append(dialog);
    dialog.showModal();
    watch();
    const behind = element(
      "section",
      { width: "300px", height: "100px" },
      "Behind"
    );
    main.append(behind);
    dialog.textContent = "More details";
    const lights = await lit();
    const wiped = {
      behind: behind.getAnimations().length,
      inside: dialog.getAnimations().length,
    };
    shown("applied");
    dialog.close();
    expect({ lights, wiped }).toStrictEqual({
      lights: [],
      wiped: { behind: 0, inside: 1 },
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

  it("takes no input: a pointer over the light and the masked element reaches the element", async () => {
    const { main } = page();
    watch();
    const card = element(
      "section",
      { width: "300px", height: "100px" },
      "This week"
    );
    main.append(card);
    const lights = await lit();
    const box = card.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2
    );
    const masked = card.getAnimations().length;
    shown("applied");
    expect({ lights: lights.length, masked, hit: hit === card }).toStrictEqual({
      lights: 1,
      masked: 1,
      hit: true,
    });
  });

  it("ends the wave of an update that threw: what the page does after it is not swept", async () => {
    const { main } = page();
    watch();
    main.append(
      element("section", { width: "300px", height: "100px" }, "Partial")
    );
    const during = await lit();
    // As the preview runtime ends an update whose receiver threw.
    shown("failed");
    const after = await lit();
    main.append(
      element("section", { width: "300px", height: "100px" }, "Later")
    );
    const later = await lit();
    watch();
    main.append(
      element("section", { width: "300px", height: "100px" }, "Next")
    );
    const next = await lit();
    shown("applied");
    expect({
      during: during.length,
      after,
      later,
      next: next.length,
    }).toStrictEqual({ during: 1, after: [], later: [], next: 1 });
  });
});
