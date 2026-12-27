import { mountHug } from "@grasp-os/souls/hug";

// Stephen's hug on the line of the person's Souls (line-up.tsx): he opens his
// arms, all who are in view come to him, and they go back to where they stood.
// Here is what goes with it on the page: the picture they are all in, the
// words that make way, and what ends it early. Loaded shortly before it plays
// (use-hug.ts).

/** Room over the line for who comes in leaps, in px. */
const TOP = 90;
/** How the words and who doesn't take part make way, in ms. */
const WAY = 240;

/** One who takes part: its link, the canvas it stands on, and its words. */
interface Hugged {
  id: string;
  link: HTMLElement;
  canvas: HTMLCanvasElement;
  words: HTMLElement;
}

const huggedAt = (id: string, place: HTMLElement): Hugged | null => {
  const link = place.querySelector("a");
  const canvas = place.querySelector("canvas");
  const words = place.querySelector<HTMLElement>("[data-part=words]");
  return link && canvas && words ? { id, link, canvas, words } : null;
};

export interface Hug {
  /** Takes it away with no more motion. */
  stop: () => void;
}

/**
 * Starts it on `scroller`, the box the line scrolls in, with those of `awake`, by their place, that show
 * whole there; who is `asleep` sleeps on, and the rest makes room. Tells `ended` when everyone is back.
 * None where one of them isn't at ease yet, or Stephen has nobody to hug.
 */
export const startHug = (
  scroller: HTMLElement,
  {
    awake,
    asleep,
    stephen,
    ended,
  }: {
    awake: ReadonlySet<string>;
    asleep: ReadonlySet<string>;
    stephen: string;
    ended: () => void;
  }
): Hug | null => {
  const frame = scroller.getBoundingClientRect();
  const line: Hugged[] = [];
  const rest: HTMLElement[] = [];
  for (const place of scroller.querySelectorAll<HTMLElement>("[data-place]")) {
    const id = place.dataset.place ?? "";
    const { left, right } = place.getBoundingClientRect();
    const whole = left >= frame.left - 1 && right <= frame.right + 1;
    const one = awake.has(id) && whole ? huggedAt(id, place) : null;
    if (one !== null) {
      line.push(one);
    } else if (!asleep.has(id)) {
      rest.push(place);
    }
  }
  const his = line.findIndex(({ id }) => id === stephen);
  if (his === -1 || line.length < 2) {
    return null;
  }

  const width = scroller.clientWidth;
  const picture = document.createElement("canvas");
  picture.setAttribute("aria-hidden", "true");
  Object.assign(picture.style, {
    position: "absolute",
    insetBlockStart: "0",
    left: `${scroller.scrollLeft}px`,
    width: `${width}px`,
    height: `${frame.height + TOP}px`,
    maxWidth: "none",
    zIndex: "50",
    pointerEvents: "none",
  });
  // Room over the line, without moving the page or being in the way of what is there.
  Object.assign(scroller.style, {
    paddingBlockStart: `${TOP}px`,
    marginBlockStart: `-${TOP}px`,
    pointerEvents: "none",
  });
  const list = scroller.querySelector("ul");
  list?.style.setProperty("pointer-events", "auto");
  scroller.append(picture);

  const makeWay = [...line.map(({ words }) => words), ...rest];
  const way = (gone: boolean) => {
    for (const each of makeWay) {
      each.style.transition = `opacity ${WAY}ms`;
      each.style.opacity = gone ? "0" : "1";
    }
    // Each has left its place: only its name there is still pressed as its link.
    for (const { link, words } of line) {
      link.style.pointerEvents = gone ? "none" : "";
      words.style.pointerEvents = gone ? "auto" : "";
    }
  };
  const heard = new AbortController();
  const end = () => {
    heard.abort();
    picture.remove();
    for (const property of [
      "padding-block-start",
      "margin-block-start",
      "pointer-events",
    ]) {
      scroller.style.removeProperty(property);
    }
    list?.style.removeProperty("pointer-events");
    way(false);
    for (const each of makeWay) {
      each.style.removeProperty("opacity");
      each.style.removeProperty("transition");
    }
    ended();
  };
  const hug = mountHug(
    picture,
    line.map(({ canvas }) => canvas),
    { stephen: his, out: way, ended: end }
  );
  if (hug === null) {
    end();
    return null;
  }
  const { release, stop } = hug;

  // What it goes by changes: a place comes, goes or moves, there is more room or less, or nobody looks.
  const places = new MutationObserver(stop);
  const room = new ResizeObserver(() => {
    if (scroller.clientWidth !== width) {
      stop();
    }
  });
  if (list !== null) {
    places.observe(list, { childList: true });
  }
  room.observe(scroller);
  document.addEventListener("visibilitychange", stop, {
    signal: heard.signal,
  });
  // Scrolled away, a key or anything on the page pressed: everyone goes back.
  const watch = new IntersectionObserver(
    (seen) => {
      if ((seen.at(-1)?.intersectionRatio ?? 1) < 0.5) {
        release();
      }
    },
    { threshold: 0.5 }
  );
  watch.observe(scroller);
  heard.signal.addEventListener("abort", () => {
    places.disconnect();
    room.disconnect();
    watch.disconnect();
  });
  const from = scroller.scrollLeft;
  scroller.addEventListener(
    "scroll",
    () => {
      if (Math.abs(scroller.scrollLeft - from) > 8) {
        release();
      }
    },
    { signal: heard.signal }
  );
  // A plain click that lands on no link goes to whom it is drawn on there, the foremost of them, or to
  // nobody. With a key held it only lets go: not every browser opens a new tab for a click passed on.
  document.addEventListener(
    "click",
    ({ altKey, clientX, clientY, ctrlKey, metaKey, shiftKey, target }) => {
      const at =
        target instanceof Element &&
        list?.contains(target) === true &&
        target.closest("a") === null &&
        !(altKey || ctrlKey || metaKey || shiftKey)
          ? hug.at(clientX, clientY)
          : undefined;
      release();
      if (at !== undefined) {
        line[at]?.link.click();
      }
    },
    { capture: true, signal: heard.signal }
  );
  for (const type of [
    "auxclick",
    "contextmenu",
    "keydown",
    "pointercancel",
  ] as const) {
    document.addEventListener(type, release, {
      capture: true,
      signal: heard.signal,
    });
  }
  return { stop };
};
