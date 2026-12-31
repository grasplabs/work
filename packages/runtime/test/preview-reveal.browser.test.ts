import { afterEach, describe, expect, it } from "vite-plus/test";

import { shown, watch } from "../src/app/page/preview-reveal.ts";

// A preview's update reveal (preview-reveal.ts) in a real page: what an
// update changes, as React leaves it in the DOM, is what fades in, and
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

/** What fades, once the update's mutations are seen: each animation's element and where it starts. */
const fading = async (): Promise<
  { target: Element | null; from: string }[]
> => {
  await Promise.resolve();
  return document.getAnimations().flatMap(({ effect }) => {
    if (!(effect instanceof KeyframeEffect)) {
      return [];
    }
    const [first] = effect.getKeyframes();
    return [
      {
        target: effect.target,
        from: String(first?.opacity ?? first?.translate),
      },
    ];
  });
};

/** What fades in for an element that is new: from faint, rising 4 px. */
const arrives = (target: Element) => [
  { target, from: "0.3" },
  { target, from: "0px 4px" },
];

/** `target`'s opacity at each fifth of its fade, the fade paused at each. */
const opacities = (target: Element): number[] => {
  const animations = target.getAnimations();
  for (const animation of animations) {
    animation.pause();
  }
  return [0, 0.25, 0.5, 0.75, 0.999].map((at) => {
    for (const animation of animations) {
      animation.currentTime =
        at * Number(animation.effect?.getTiming().duration ?? 0);
    }
    return Math.round(Number(getComputedStyle(target).opacity) * 100) / 100;
  });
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

describe("a preview's update reveal", () => {
  afterEach(() => {
    // A new update ends the running fade: nothing outlives the test.
    watch();
    shown("applied");
    document.body.replaceChildren();
  });

  it("fades in a card the update added, rising, and nothing else", async () => {
    const { main } = page();
    watch();
    const card = element(
      "section",
      { width: "300px", height: "100px" },
      "This week"
    );
    main.append(card);
    const fades = await fading();
    shown("applied");
    expect(fades).toStrictEqual(arrives(card));
  });

  it("fades the one list item whose text changed, from half", async () => {
    const { first } = page();
    watch();
    first.firstChild?.replaceWith("Call Anna back about the invoice");
    const fades = await fading();
    shown("applied");
    expect(fades).toStrictEqual([{ target: first, from: "0.5" }]);
  });

  it("fades in a table row the update added", async () => {
    const { body } = page();
    watch();
    const row = element("tr", {}, element("td", { width: "100px" }, "999"));
    body.prepend(row);
    const fades = await fading();
    shown("applied");
    expect(fades).toStrictEqual(arrives(row));
  });

  it("fades a small change deep in a large container, not the container", async () => {
    const deep = element("span", {}, "Refund");
    const container = element(
      "div",
      { width: "800px", height: "300px" },
      element("div", {}, element("p", {}, deep))
    );
    document.body.replaceChildren(container);
    watch();
    deep.textContent = "Refund approved";
    const fades = await fading();
    shown("applied");
    expect(fades).toStrictEqual([{ target: deep, from: "0.5" }]);
  });

  it("fades nothing for what React wrote back as it was", async () => {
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
    const fades = await fading();
    shown("applied");
    expect(fades).toStrictEqual([]);
  });

  it("fades nothing for what was only removed", async () => {
    const { second } = page();
    watch();
    second.remove();
    const fades = await fading();
    shown("applied");
    expect(fades).toStrictEqual([]);
  });

  it("fades nothing when the change is most of the frame, a new page", async () => {
    const { main } = page();
    watch();
    main.replaceChildren(
      element("div", { width: "100vw", height: "90vh" }, "A new page")
    );
    const fades = await fading();
    shown("applied");
    expect(fades).toStrictEqual([]);
  });

  it("fades what changed in an open modal dialog, in the top layer", async () => {
    page();
    const dialog = document.createElement("dialog");
    dialog.append("Details");
    document.body.append(dialog);
    dialog.showModal();
    watch();
    dialog.textContent = "More details";
    const fades = await fading();
    shown("applied");
    dialog.close();
    expect(fades).toStrictEqual([{ target: dialog, from: "0.5" }]);
  });

  it("ends a failed update's fade, and shows the update that restores it at once", async () => {
    const { main } = page();
    watch();
    main.append(
      element("section", { width: "300px", height: "100px" }, "Error")
    );
    const failing = await fading();
    shown("broken");
    const afterFailure = await fading();
    watch();
    main.append(
      element("section", { width: "300px", height: "100px" }, "Restored")
    );
    const restoring = await fading();
    shown("applied");
    watch();
    main.append(
      element("section", { width: "300px", height: "100px" }, "Next")
    );
    const next = await fading();
    shown("applied");
    expect({
      failing: failing.length,
      afterFailure,
      restoring,
      next: next.length,
    }).toStrictEqual({ failing: 2, afterFailure: [], restoring: [], next: 2 });
  });

  it("ends the fade of an update that threw: what the page does after it does not fade", async () => {
    const { main } = page();
    watch();
    main.append(
      element("section", { width: "300px", height: "100px" }, "Partial")
    );
    const during = await fading();
    // As the preview runtime ends an update whose receiver threw.
    shown("failed");
    const after = await fading();
    main.append(
      element("section", { width: "300px", height: "100px" }, "Later")
    );
    const later = await fading();
    watch();
    main.append(
      element("section", { width: "300px", height: "100px" }, "Next")
    );
    const next = await fading();
    shown("applied");
    expect({
      during: during.length,
      after,
      later,
      next: next.length,
    }).toStrictEqual({ during: 2, after: [], later: [], next: 2 });
  });

  it("takes no input: a pointer over a fading element reaches it", async () => {
    const { main } = page();
    watch();
    const card = element(
      "section",
      { width: "300px", height: "100px" },
      "This week"
    );
    main.append(card);
    const fades = await fading();
    const box = card.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2
    );
    shown("applied");
    expect({ fades: fades.length, hit: hit === card }).toStrictEqual({
      fades: 2,
      hit: true,
    });
  });

  it("keeps an element's own translate under its rise", async () => {
    const { main } = page();
    watch();
    const card = element(
      "section",
      { width: "300px", height: "100px", translate: "10px 0px" },
      "Moved"
    );
    main.append(card);
    await fading();
    for (const animation of card.getAnimations()) {
      animation.pause();
      animation.currentTime = 0;
    }
    const start = getComputedStyle(card).translate;
    shown("applied");
    expect(start).toBe("10px 4px");
  });

  it("fades a new element from faint to whole", async () => {
    const { main } = page();
    watch();
    const card = element(
      "section",
      { width: "300px", height: "100px" },
      "This week"
    );
    main.append(card);
    await fading();
    const seen = opacities(card);
    shown("applied");
    expect({ start: seen[0], end: seen.at(-1) }).toStrictEqual({
      start: 0.3,
      end: 1,
    });
  });

  it("never shows a new element hidden by its own opacity", async () => {
    const { main } = page();
    watch();
    const menu = element(
      "div",
      { width: "200px", height: "100px", opacity: "0" },
      "Menu"
    );
    main.append(menu);
    await fading();
    const seen = opacities(menu);
    shown("applied");
    expect(seen).toStrictEqual([0, 0, 0, 0, 0]);
  });

  it("never fades a dimmed element brighter than its own opacity", async () => {
    const button = element(
      "button",
      { width: "80px", height: "32px", opacity: "0.5" },
      "Send"
    );
    const { main } = page();
    main.append(button);
    watch();
    button.textContent = "Sending";
    await fading();
    const seen = opacities(button);
    shown("applied");
    expect({
      start: seen[0],
      brightest: Math.max(...seen),
    }).toStrictEqual({ start: 0.25, brightest: 0.5 });
  });

  it("fades nothing that isn't laid out", async () => {
    const { main } = page();
    watch();
    main.append(element("div", { display: "none" }, "Hidden"));
    const fades = await fading();
    shown("applied");
    expect(fades).toStrictEqual([]);
  });
});
