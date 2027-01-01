import { stephen } from "./stephen.ts";

// The glass panel the calm screens write on (calm-screen.tsx), as one pane
// all along: a new screen's panel starts as large as the one before it and
// grows to its own size, and one nothing follows goes down and away. It
// tells Stephen where its top is, so he stands over it.

const settle = "cubic-bezier(0.2, 0.8, 0.2, 1)";
const GROWS = 700;
const LEAVES = 300;

/** The panel that just went, in the same go as the next one may come. */
let before: { width: number; height: number; copy: HTMLElement } | null = null;

const still = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The panel went, and no other came: a picture of it goes down where it stood. */
const goesAway = (room: HTMLElement, copy: HTMLElement) => {
  room.append(copy);
  const leaving = copy.animate(
    [
      { opacity: 1, transform: "none" },
      { opacity: 0, transform: "translateY(26px) scale(0.97)" },
    ],
    { duration: LEAVES, easing: settle, fill: "forwards" }
  );
  leaving.addEventListener("finish", () => {
    copy.remove();
  });
};

/** A picture of `panel` where it stands in `room`: nothing in it is pressed or read. */
const pictureOf = (panel: HTMLElement, room: HTMLElement): HTMLElement => {
  const copy = document.createElement("div");
  const at = panel.getBoundingClientRect();
  const within = room.getBoundingClientRect();
  Object.assign(copy.style, {
    position: "absolute",
    left: `${at.left - within.left}px`,
    top: `${at.top - within.top}px`,
    width: `${at.width}px`,
    height: `${at.height}px`,
    pointerEvents: "none",
  });
  copy.inert = true;
  copy.ariaHidden = "true";
  const drawn = panel.cloneNode(true);
  // Its names stay the page's own: a picture has none.
  if (drawn instanceof HTMLElement) {
    for (const named of [drawn, ...drawn.querySelectorAll("[id]")]) {
      named.removeAttribute("id");
    }
    drawn.style.width = "100%";
    drawn.style.height = "100%";
  }
  copy.append(drawn);
  return copy;
};

/** Stands `panel` before him, until it goes. `waiting`: it stays as large as the one before it. */
export const standPanel = (
  panel: HTMLElement,
  waiting: boolean
): (() => void) => {
  const was = before;
  before = null;
  if (waiting && was !== null) {
    panel.style.width = `${was.width}px`;
    panel.style.height = `${was.height}px`;
  }
  const { offsetWidth: width, offsetHeight: height } = panel;
  if (was !== null && !still() && was.height > 0) {
    panel.animate(
      [
        { width: `${was.width}px`, height: `${was.height}px` },
        { width: `${width}px`, height: `${height}px` },
      ],
      { duration: GROWS, easing: settle }
    );
  }
  stephen.over(panel);
  const sized = new ResizeObserver(stephen.settles);
  sized.observe(panel);
  return () => {
    sized.disconnect();
    stephen.over(null);
    const room = panel.closest("main");
    // One that was never drawn leaves nothing to see.
    if (room === null || still() || panel.offsetHeight === 0) {
      return;
    }
    const gone = {
      width: panel.offsetWidth,
      height: panel.offsetHeight,
      copy: pictureOf(panel, room),
    };
    before = gone;
    queueMicrotask(() => {
      if (before === gone) {
        before = null;
        if (room.isConnected) {
          goesAway(room, gone.copy);
        }
      }
    });
  };
};
