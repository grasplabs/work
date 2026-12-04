/**
 * How a chat's preview shows an update it takes: each element the update
 * changed fades in, and what is new rises a little as it comes.
 *
 * What changed is what React touched while the update rendered: the
 * outermost elements added or changed, less what React wrote back as it
 * was (a controlled input's `name`, a chart's redrawn groups) and a
 * field's `value`, which follows the person's typing. The fade starts in
 * the observer's callback, after React's commit and before the paint.
 * Nothing fades for a new page (most of the frame), nor for an update that
 * failed to render and the one after it, which restores what was. Only
 * Web Animations of `opacity` and `translate`: no styles of the page's are
 * touched or left behind, nothing is laid out again, nothing takes input.
 */
import type { PreviewApplied } from "./page-bridge.ts";

/** The fade, on Damsko's `--damsko-duration-open` and `--damsko-ease-in-out`. */
const fade = { duration: 300, easing: "cubic-bezier(0.45, 0, 0.25, 1)" };
/** Where it starts, as a share of its own opacity: what was there from half, what is new from faint and 4 px lower. */
const changedFrom = 0.5;
const addedFrom = 0.3;
const rise = "0 4px";
/** The share of the frame past which a change is a new page, shown at once. */
const mostOfFrame = 0.5;
/** Past this many changed elements an update is a new page too, not worth measuring. */
const mostChanges = 200;
/** Up to how many nodes a parent lost are compared with what it gained. */
const fewNodes = 8;

let observer: MutationObserver | null = null;
let running: Animation[] = [];
/** Whether the last update failed to render: the next one shows at once. */
let failed = false;

/** Ends the running fades at once. */
const end = (): void => {
  for (const animation of running) {
    animation.cancel();
  }
  running = [];
};

/** The outermost elements `records` changed, and which of them are new. */
const changedElements = (
  records: readonly MutationRecord[]
): { element: Element; added: boolean }[] => {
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
  const added = new Set<Node>();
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
          added.add(node);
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
  return [...changed]
    .filter((element) => {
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
    })
    .map((element) => ({ element, added: added.has(element) }));
};

/** Fades in what `records` changed, unless that is most of the frame. */
const reveal = (records: readonly MutationRecord[]): void => {
  const changed = changedElements(records);
  if (changed.length > mostChanges) {
    return;
  }
  // Reads before writes; what isn't laid out has nothing to see fade.
  let area = 0;
  const shown = changed.flatMap(({ element, added }) => {
    const box = element.getBoundingClientRect();
    area +=
      Math.max(0, Math.min(innerWidth, box.right) - Math.max(0, box.left)) *
      Math.max(0, Math.min(innerHeight, box.bottom) - Math.max(0, box.top));
    return box.width > 0 && box.height > 0
      ? [{ element, added, own: Number(getComputedStyle(element).opacity) }]
      : [];
  });
  if (area > mostOfFrame * innerWidth * innerHeight) {
    return;
  }
  // From a start keyframe to the element's own value: hidden stays hidden.
  for (const { element, added, own } of shown) {
    running.push(
      element.animate(
        [{ opacity: own * (added ? addedFrom : changedFrom), offset: 0 }],
        fade
      )
    );
    if (added) {
      running.push(
        element.animate([{ translate: rise, offset: 0 }], {
          ...fade,
          composite: "add",
        })
      );
    }
  }
};

/**
 * An update starts to render: what it changes fades in, unless it
 * restores a failed one. The fade is only a look: it never fails an update.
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
    observer = new MutationObserver((records) => {
      try {
        reveal(records);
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

/** The update rendered as `answer` says: the fade of one that didn't is ended. */
export const shown = (answer: PreviewApplied): void => {
  observer?.disconnect();
  observer = null;
  if (answer !== "applied") {
    end();
  }
  failed = answer === "broken";
};
