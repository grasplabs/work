/**
 * How a chat's preview shows an update it takes: Damsko's Skeleton wave
 * (mint into pine, slanted, on 2 px pixels on a 4 px grid) crosses each
 * element the update changed, which appears behind the wave's brightest
 * line. The frame has no Damsko stylesheet, so the colours are the values
 * of the tokens they name.
 *
 * What changed is what React touched while the update rendered: the
 * outermost elements added or changed, leaving out what React wrote back
 * as it was (a controlled input's `name`, a chart's redrawn groups) and an
 * input's `value`, which follows the person's typing. The wave starts in
 * the observer's callback, after React's commit and before the paint, so
 * new content never shows before it. Nothing is revealed where something
 * covers the change (an open dialog), when the changes are most of the
 * frame (a new page), or for an update that failed to render and the one
 * after it, which restores what was.
 *
 * A changed element is masked by the Web Animations API alone, so nothing
 * of its own styles is touched or left behind and nothing moves; the
 * light is an element of the wave's own that takes no input.
 */
import type { PreviewApplied } from "./page-bridge.ts";

/** The band's width (`--damsko-skeleton-band`), its slant across a height (tan 15°). */
const band = 420;
const lean = 0.268;
/** The room kept around an element for its shadow and focus ring. */
const room = 24;
/** One element's wave, in ms. */
const pass = 400;
/** The share of the frame past which a change is a new page, shown at once. */
const mostOfFrame = 0.5;
/** Past this many changed elements an update is a new page too, not worth measuring. */
const mostChanges = 200;
/** Up to how many nodes a parent lost are compared with what it gained. */
const fewNodes = 8;

const sheet = new CSSStyleSheet();
sheet.replaceSync(`
grasp-wave {
  position: absolute;
  z-index: 2147483647;
  pointer-events: none;
  overflow: hidden;
  background: no-repeat linear-gradient(105deg, transparent calc(50% - 203px), color-mix(in oklab, var(--mint) 70%, transparent) calc(50% - 81px), var(--mint) calc(50% - 8px), color-mix(in oklab, var(--pine) 80%, transparent) calc(50% + 65px), transparent calc(50% + 203px));
  mask: linear-gradient(90deg, transparent 1px, #000 1px 3px, transparent 3px) 0 0 / 4px 4px intersect, linear-gradient(transparent 1px, #000 1px 3px, transparent 3px) 0 0 / 4px 4px;
  --mint: oklch(0.8005 0.1625 165.25);
  --pine: oklch(0.4321 0.0778 175.187);
}
:root.dark grasp-wave { --pine: oklch(0.74 0.09 175); }
`);

let observer: MutationObserver | null = null;
let running: Animation[] = [];
/** Whether the last update failed to render: the next one shows at once. */
let failed = false;

/** Ends the running wave: its masks and light gone at once. */
const end = (): void => {
  for (const animation of running) {
    animation.cancel();
  }
  running = [];
  for (const light of document.querySelectorAll("grasp-wave")) {
    light.remove();
  }
};

/** The outermost elements `records` changed. */
const changedElements = (records: readonly MutationRecord[]): Element[] => {
  // Each attribute's and text's value before its first change here, and
  // what each parent lost, to tell a node added back as it was (a chart
  // redraws its groups on every render): compared only for a few.
  const before = new Map<Node, Map<string | null, string | null>>();
  const removed = new Map<Node, Node[]>();
  for (const {
    type,
    target,
    attributeName,
    oldValue,
    removedNodes,
  } of records) {
    if (type === "childList") {
      const gone = removed.get(target) ?? [];
      removed.set(target, gone);
      gone.push(...removedNodes);
    } else {
      const old = before.get(target) ?? new Map<string | null, string | null>();
      before.set(target, old);
      if (!old.has(attributeName)) {
        old.set(attributeName, oldValue);
      }
    }
  }
  const changed = new Set<Element>();
  const add = (node: Node): void => {
    const element = node instanceof Element ? node : node.parentElement;
    if (element?.isConnected === true) {
      changed.add(element);
    }
  };
  for (const { type, target, attributeName, addedNodes } of records) {
    const was = before.get(target)?.get(attributeName);
    if (type === "childList") {
      const gone = removed.get(target) ?? [];
      for (const node of addedNodes) {
        if (
          gone.length > fewNodes ||
          !gone.some((old) => old.isEqualNode(node))
        ) {
          add(node);
        }
      }
    } else if (
      type === "characterData"
        ? was !== target.textContent
        : target instanceof Element &&
          was !== target.getAttribute(attributeName ?? "") &&
          // A field's `value` follows what the person types.
          !(attributeName === "value" && target.matches("input, textarea"))
    ) {
      add(target);
    }
  }
  return [...changed].filter((element) => {
    for (
      let parent = element.parentElement;
      parent !== null;
      parent = parent.parentElement
    ) {
      if (changed.has(parent)) {
        return false;
      }
    }
    return true;
  });
};

/** The part of `element` that shows: within the frame and every ancestor that clips it, and not covered. */
const visible = (element: Element): DOMRect | null => {
  const box = element.getBoundingClientRect();
  let [left, top, right, bottom] = [
    Math.max(0, box.left),
    Math.max(0, box.top),
    Math.min(innerWidth, box.right),
    Math.min(innerHeight, box.bottom),
  ];
  for (
    let parent = element.parentElement;
    parent !== null;
    parent = parent.parentElement
  ) {
    if (getComputedStyle(parent).overflow !== "visible") {
      const clip = parent.getBoundingClientRect();
      [left, top, right, bottom] = [
        Math.max(left, clip.left),
        Math.max(top, clip.top),
        Math.min(right, clip.right),
        Math.min(bottom, clip.bottom),
      ];
    }
  }
  if (right <= left || bottom <= top) {
    return null;
  }
  const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
  const covered =
    hit !== null && !element.contains(hit) && !hit.contains(element);
  return covered ? null : new DOMRect(left, top, right - left, bottom - top);
};

/** Starts the wave over what `records` changed, unless that is most of the frame. */
const sweep = (records: readonly MutationRecord[]): void => {
  // Every read before any write, so the page is laid out once.
  const changed = changedElements(records);
  if (changed.length > mostChanges) {
    return;
  }
  let area = 0;
  const waves = changed.flatMap((element) => {
    const part = visible(element);
    if (part === null) {
      return [];
    }
    area += part.width * part.height;
    const masked =
      element instanceof HTMLTableRowElement ? [...element.cells] : [element];
    return [
      {
        box: element.getBoundingClientRect(),
        part,
        // The light paints under the top layer: a change in a modal
        // dialog or a popover is wiped in without it.
        lit: element.closest(":modal, :popover-open") === null,
        radius: getComputedStyle(element).borderRadius,
        // WebKit masks no table row: its cells, each as its part of the row's wave.
        masked: masked.map((each) => ({
          each,
          origin: each.getBoundingClientRect(),
        })),
      },
    ];
  });
  if (area > mostOfFrame * innerWidth * innerHeight) {
    return;
  }
  for (const { box, part, lit, radius, masked } of waves) {
    // The edge at the element's middle row, from where the light is all
    // ahead of it to where it is all past it, on one image wide enough to
    // cover the element and its room the whole way.
    const from = -band / 2 - (lean * box.height) / 2;
    const to = box.width + band / 2 + (lean * box.height) / 2;
    const image = 2 * (to + room) + 2;
    const size = `${image}px ${box.height + 2 * room}px`;
    const at = (edge: number, origin: DOMRect): string =>
      `${edge - image / 2 - origin.left + box.left}px ${-room - origin.top + box.top}px`;
    const mask = {
      maskImage: "linear-gradient(105deg, #000 calc(50% - 8px), transparent 0)",
      maskSize: size,
      maskRepeat: "no-repeat",
      maskClip: "no-clip",
    };
    for (const { each, origin } of masked) {
      running.push(
        each.animate(
          [
            { ...mask, maskPosition: at(from, origin) },
            { ...mask, maskPosition: at(to, origin) },
          ],
          pass
        )
      );
    }
    if (lit) {
      const light = document.createElement("grasp-wave");
      Object.assign(light.style, {
        left: `${part.left + scrollX}px`,
        top: `${part.top + scrollY}px`,
        width: `${part.width}px`,
        height: `${part.height}px`,
        borderRadius: radius,
        backgroundSize: size,
      });
      document.documentElement.append(light);
      const glow = light.animate(
        [
          { backgroundPosition: at(from, part) },
          { backgroundPosition: at(to, part) },
        ],
        pass
      );
      glow.onfinish = () => {
        light.remove();
      };
      running.push(glow);
    }
  }
};

/**
 * An update starts to render: what it changes is revealed, unless it
 * restores a failed one. The wave is only a look: it never fails an update.
 */
export const watch = (): void => {
  try {
    end();
    observer?.disconnect();
    observer = null;
    if (failed || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      failed = false;
      return;
    }
    if (!document.adoptedStyleSheets.includes(sheet)) {
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }
    observer = new MutationObserver((records) => {
      try {
        sweep(records);
      } catch {
        // The update shows as it is.
      }
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      characterDataOldValue: true,
      attributes: true,
      attributeOldValue: true,
    });
  } catch {
    observer?.disconnect();
    observer = null;
  }
};

/** The update rendered as `answer` says: a wave of one that didn't is ended. */
export const shown = (answer: PreviewApplied): void => {
  observer?.disconnect();
  observer = null;
  if (answer !== "applied") {
    end();
  }
  failed = answer === "broken";
};
