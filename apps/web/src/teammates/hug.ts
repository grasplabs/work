import type { Entrance, SoulDesign } from "@grasp-os/souls/draw";
import { FOOT, armsReady, createHug } from "@grasp-os/souls/hug";
import type { Stands } from "@grasp-os/souls/hug";

// Stephen's hug on the line of the person's Souls (line-up.tsx): he opens his
// arms, sweeps all who are in view together and holds them, and they all go
// back to where they stood. Here is what goes with it on the page: his arms'
// own layers, the words that make way, and what ends it early. Loaded shortly
// before it plays (use-hug.ts).

/** Room over the line for his raised arms, in px. */
const TOP = 70;
/** Over so many px at the line's sides the glow of his arms fades, rather than end in a straight line. */
const FADE = 6;

const paperOf = (width: number, height: number) => {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d", { willReadFrequently: true });
};
const SIDE = 96;
/** How wide and high a figure is as it is drawn now, as shares of its box; null before it is. */
const drawnSize = (
  canvas: HTMLCanvasElement
): { w: number; h: number } | null => {
  const paper = paperOf(SIDE, SIDE);
  paper?.drawImage(canvas, 0, 0, SIDE, SIDE);
  const data = paper?.getImageData(0, 0, SIDE, SIDE).data ?? [];
  let left = SIDE;
  let right = -1;
  let top = SIDE;
  for (let at = 0; at < SIDE * Math.floor(SIDE * FOOT); at += 1) {
    if ((data[at * 4 + 3] ?? 0) > 150) {
      left = Math.min(left, at % SIDE);
      right = Math.max(right, at % SIDE);
      top = Math.min(top, Math.floor(at / SIDE));
    }
  }
  if (right < 0) {
    return null;
  }
  return {
    w: (right - left + 1) / SIDE,
    h: FOOT - top / SIDE,
  };
};
/** Whether it is drawn on at a point of the window. */
const drawnAt = (canvas: HTMLCanvasElement, x: number, y: number): boolean => {
  const box = canvas.getBoundingClientRect();
  const paper = paperOf(1, 1);
  paper?.drawImage(
    canvas,
    -Math.floor(((x - box.left) / box.width) * canvas.width),
    -Math.floor(((y - box.top) / box.height) * canvas.height)
  );
  return (paper?.getImageData(0, 0, 1, 1).data[3] ?? 0) > 60;
};

/** One who takes part: where it stands, and all there is of its place. */
interface Hugged {
  id: string;
  stands: Stands;
  link: HTMLElement;
  host: HTMLElement;
  canvas: HTMLCanvasElement;
  ground: HTMLElement;
  words: HTMLElement;
}

/** All of that at `place`, on a line whose box is `frame`; null before it is drawn. */
const huggedAt = (
  place: HTMLElement,
  { id, soul, frame }: { id: string; soul: SoulDesign["soul"]; frame: DOMRect }
): Hugged | null => {
  const link = place.querySelector("a");
  const canvas = place.querySelector("canvas");
  const host = place.querySelector<HTMLElement>("[data-part=figure]");
  const ground = place.querySelector<HTMLElement>("[data-part=ground]");
  const words = place.querySelector<HTMLElement>("[data-part=words]");
  const size = canvas && drawnSize(canvas);
  if (!(link && canvas && host && ground && words && size)) {
    return null;
  }
  const box = host.getBoundingClientRect();
  return {
    id,
    link,
    canvas,
    host,
    ground,
    words,
    stands: {
      soul,
      square: box.width,
      x: box.left + box.width / 2 - frame.left,
      y: box.top + box.height * FOOT - frame.top,
      w: size.w * box.width,
      h: size.h * box.width,
    },
  };
};

export interface Hug {
  /** What each figure takes part with, by its place. */
  entrances: ReadonlyMap<string, Entrance>;
  /** Takes it away with no more motion. */
  stop: () => void;
}

/**
 * Starts it on `scroller`, the box the line scrolls in, with those of `souls`, by their place, that show
 * whole there: the rest makes room. Tells `ended` when everyone is back. None where they can't all be
 * drawn yet, or Stephen has nobody to hug.
 */
export const startHug = (
  scroller: HTMLElement,
  {
    souls,
    stephen,
    ended,
  }: {
    souls: ReadonlyMap<string, SoulDesign["soul"]>;
    stephen: string;
    ended: () => void;
  }
): Hug | null => {
  const frame = scroller.getBoundingClientRect();
  const whole = new Map<string, HTMLElement>();
  const rest: HTMLElement[] = [];
  for (const place of scroller.querySelectorAll<HTMLElement>("[data-place]")) {
    const id = place.dataset.place ?? "";
    const { left, right } = place.getBoundingClientRect();
    if (souls.has(id) && left >= frame.left - 1 && right <= frame.right + 1) {
      whole.set(id, place);
    } else {
      rest.push(place);
    }
  }
  if (!whole.has(stephen) || whole.size < 2 || !armsReady()) {
    return null;
  }
  const line = [...whole].flatMap(([id, place]) => {
    const soul = souls.get(id);
    return (soul && huggedAt(place, { id, soul, frame })) ?? [];
  });
  const his = line.find(({ id }) => id === stephen)?.stands;
  if (his === undefined || line.length < whole.size) {
    return null;
  }

  // Room for what rises over the line, without moving the page or being in the way of what is there.
  Object.assign(scroller.style, {
    paddingBlockStart: `${TOP}px`,
    marginBlockStart: `-${TOP}px`,
    pointerEvents: "none",
  });
  const list = scroller.querySelector("ul");
  list?.style.setProperty("pointer-events", "auto");
  const width = scroller.clientWidth;
  const height = frame.height + TOP;
  const sharp = Math.min(2, Math.max(1.5, devicePixelRatio));
  const layer = (order: number) => {
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    canvas.width = Math.round(width * sharp);
    canvas.height = Math.round(height * sharp);
    Object.assign(canvas.style, {
      position: "absolute",
      insetBlockStart: "0",
      left: `${scroller.scrollLeft}px`,
      width: `${width}px`,
      height: `${height}px`,
      zIndex: `${order}`,
      pointerEvents: "none",
      maskImage: `linear-gradient(to right, transparent, black ${FADE}px calc(100% - ${FADE}px), transparent)`,
    });
    scroller.append(canvas);
    return canvas;
  };
  const layers = [layer(10), layer(90)] as const;
  const makeWay = [...line.map(({ words }) => words), ...rest];
  // Each leaves its place: only its name there is still pressed as its link.
  for (const { link, words } of line) {
    link.style.pointerEvents = "none";
    words.style.pointerEvents = "auto";
  }

  const heard = new AbortController();
  const end = () => {
    heard.abort();
    for (const canvas of layers) {
      canvas.remove();
    }
    for (const property of [
      "padding-block-start",
      "margin-block-start",
      "pointer-events",
    ]) {
      scroller.style.removeProperty(property);
    }
    list?.style.removeProperty("pointer-events");
    for (const { host, ground, link, words } of line) {
      link.style.removeProperty("pointer-events");
      words.style.removeProperty("pointer-events");
      host.style.removeProperty("z-index");
      ground.style.removeProperty("transform");
      ground.style.removeProperty("opacity");
    }
    for (const each of makeWay) {
      each.style.removeProperty("opacity");
    }
    ended();
  };
  const { entrances, release, stop } = createHug({
    line: line.map(({ stands }) => stands),
    stephen: his,
    layers,
    top: TOP,
    sharp,
    show: (moves, gone) => {
      for (const [i, { host, ground, id }] of line.entries()) {
        const { x = 0, y = 0, depth = 0 } = moves[i] ?? {};
        host.style.zIndex = `${id === stephen ? 9 : 10 + depth}`;
        // What it stands on goes with it, and fades as it is lifted.
        ground.style.transform = `translateX(${x}px)`;
        ground.style.opacity = `${1 - Math.min(1, Math.max(0, -y / 60))}`;
      }
      for (const each of makeWay) {
        each.style.opacity = `${1 - gone}`;
      }
    },
    end,
  });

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
  for (const type of [
    "click",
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
  // A plain click that lands on no link goes to whom it is drawn on there, the foremost of them, or to
  // nobody. With a key held it only lets go: not every browser opens a new tab for a click passed on.
  list?.addEventListener(
    "click",
    ({ altKey, clientX, clientY, ctrlKey, metaKey, shiftKey, target }) => {
      if (
        target instanceof Element &&
        target.closest("a") === null &&
        !(altKey || ctrlKey || metaKey || shiftKey)
      ) {
        line
          .toSorted(
            (a, b) => Number(b.host.style.zIndex) - Number(a.host.style.zIndex)
          )
          .find(({ canvas }) => drawnAt(canvas, clientX, clientY))
          ?.link.click();
      }
    },
    { signal: heard.signal }
  );
  return {
    entrances: new Map(
      line.flatMap(({ id }, i) => {
        const entrance = entrances[i];
        return entrance === undefined ? [] : [[id, entrance] as const];
      })
    ),
    stop,
  };
};
