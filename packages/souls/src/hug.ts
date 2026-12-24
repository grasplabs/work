// Stephen hugs the others in his line. For as long as that lasts nobody is on
// a canvas of its own: they all stand on one floor, in one picture over the
// line (engine/film/together.js). It begins and ends with each as it stands
// there by itself, so nobody sees them go or come back.
import { readiness } from "#engine/film/rehearse.js";
import { prepareHug } from "#engine/film/together.js";
import type { Hugged, Hugger, Scene } from "#engine/film/together.js";
import { excuse, fine, takePlace } from "#engine/theatre.js";
import type { Brush, Seat } from "#engine/theatre.js";

import { lenders } from "./figure.ts";
import { grounds, nightAt } from "./ground.ts";
import { onStage } from "./loop.ts";

const { abs, max, min, round, sqrt } = Math;

/** Over so much of the largest figure's square the picture runs out at its ends. */
const EDGE = 0.07;
/** It is never larger than this, in pixels. */
const MOST = 3.4e6;
/** So many ms of a frame go into making it ready. */
const SPARE = 4;
/** So long before its end the page's own rings and names come back, in seconds. */
const HOME = 0.34;
/** How softly it goes where it is let go of early, in ms. */
const GOES = 220;

export interface Hug {
  /** Who is drawn at a point of the window, the foremost: its place among `figures`. */
  at: (x: number, y: number) => number | undefined;
  /** Lets everyone go, softly: they stand where they stood. */
  release: () => void;
  /** The same at once. */
  stop: () => void;
}

/** Where a point of the stage is in the window, as `who` is seen there. */
const seen = (
  { lens: { vp } }: Hugged,
  [x, y, z]: readonly [number, number, number],
  box: DOMRect
): { x: number; y: number } => {
  const row = (i: number) =>
    (vp[i] ?? 0) * x +
    (vp[i + 4] ?? 0) * y +
    (vp[i + 8] ?? 0) * z +
    (vp[i + 12] ?? 0);
  const w = row(3);
  return {
    x: box.left + (0.5 + row(0) / w / 2) * box.width,
    y: box.top + (0.5 - row(1) / w / 2) * box.height,
  };
};
/** Whether `who` is drawn at a point of the window. */
const isAt = (
  scene: Scene,
  who: Hugged,
  point: { x: number; y: number },
  box: DOMRect
): boolean => {
  const [side, front] = scene.stands(who, scene.time);
  const { broad, tall } = who.m;
  const foot = seen(who, [side, 0, front], box);
  const top = seen(who, [side, tall, front], box);
  const edge = seen(who, [side + broad, 0, front], box);
  return (
    abs(point.x - foot.x) < abs(edge.x - foot.x) &&
    point.y > top.y &&
    point.y < foot.y
  );
};

/** The place of the foremost who is drawn there. */
const foremostAt = (
  scene: Scene,
  canvas: HTMLCanvasElement,
  point: { x: number; y: number }
): number | undefined => {
  const box = canvas.getBoundingClientRect();
  const front = (who: Hugged) => scene.stands(who, scene.time)[1];
  const [foremost] = scene.all
    .filter((who) => isAt(scene, who, point, box))
    .toSorted((a, b) => front(b) - front(a));
  return foremost && scene.all.indexOf(foremost);
};

/** Who takes part, as they stand under `canvas` now, and how large their picture is; null where one of them isn't at ease. */
const lineUp = (
  canvas: HTMLCanvasElement,
  figures: readonly HTMLCanvasElement[],
  stephen: number
) => {
  const line = figures.flatMap((figure) => {
    const lender = lenders.get(figure);
    return lender?.ready === true ? [lender] : [];
  });
  if (line.length < 2 || line.length < figures.length) {
    return null;
  }
  const {
    left,
    top,
    width: wide,
    height: high,
  } = canvas.getBoundingClientRect();
  // As sharp as they are drawn by themselves.
  const { devicePixelRatio: dpr } = window;
  const sharp = min(
    min(2.5, dpr >= 1.5 ? dpr : 2) * fine(),
    sqrt(MOST / (wide * high))
  );
  const people = line.map((lender, i): Hugger => {
    const { soul, camera, side, x, y } = lender.stands();
    return {
      soul,
      big: i === stephen,
      at: [(x - left) * sharp, (y - top) * sharp],
      cam: camera,
      high: side * sharp,
    };
  });
  const edge = EDGE * max(...people.map(({ high: side }) => side));
  const like: Parameters<typeof prepareHug> = [
    people,
    // Their shadows and lights on the floor are theirs from the first moment to the last.
    {
      width: round(wide * sharp),
      height: round(high * sharp),
      seed: 1,
      floor: 1,
      brief: true,
    },
  ];
  return { line, like, edge };
};

/**
 * The hug of all who stand on `figures`, their own canvases, painted on
 * `canvas`, which lies over them and reaches past them. None where one of
 * them isn't at ease.
 */
export const mountHug = (
  canvas: HTMLCanvasElement,
  figures: readonly HTMLCanvasElement[],
  {
    stephen,
    out,
    ended,
  }: {
    /** Which of them opens his arms. */
    stephen: number;
    /** They have left their places, or are about to be back there. */
    out: (gone: boolean) => void;
    /** Everyone is back. */
    ended: () => void;
  }
): Hug | null => {
  const there = lineUp(canvas, figures, stephen);
  if (there === null) {
    return null;
  }
  const { line, like, edge } = there;
  const ready = readiness({ hug: prepareHug }, () => like);
  const night = nightAt(canvas);
  let scene: Scene | undefined;
  let seat: Seat | undefined;
  /** Their own canvases are empty. */
  let gone = false;
  /** They are on their way home. */
  let over = false;
  let done = false;

  const empty = (now: boolean) => {
    gone = now;
    for (const figure of figures) {
      figure.style.visibility = now ? "hidden" : "";
    }
  };
  const paint = (brush: Brush) => {
    if (scene === undefined) {
      return;
    }
    const [pictures, how] = scene.picture((soul) => brush.card(soul), {
      night,
      reach: grounds.page.reach,
    });
    const { smear, moments } = brush.shutter();
    brush.lay(canvas, pictures, {
      ...how,
      smear,
      // Of so many at once a few moments do.
      moments: min(4, moments),
      edge: [edge, edge, 2.4 * edge],
      // oxlint-disable-next-line unicorn/no-thenable -- the brush says with it that the picture is there
      then: () => {
        // Their picture is there: from now on their own canvases are empty.
        if (scene !== undefined && !gone) {
          empty(true);
          out(true);
        }
      },
    });
  };
  const finish = () => {
    if (done) {
      return;
    }
    done = true;
    seat?.leave();
    ended();
  };
  /** Ends the scene and gives all of them back: `drawn` is told by each. Whether there was one. */
  const part = (drawn?: () => void): boolean => {
    // oxlint-disable-next-line no-use-before-define -- the loop is there before anything can end it
    loop.leave();
    if (scene === undefined) {
      return false;
    }
    scene.end();
    scene = undefined;
    for (const lender of line) {
      lender.back(drawn);
    }
    return true;
  };
  /** Ends at once. It waits for nobody to be drawn: on its own canvas each still is as it was before. */
  const stop = () => {
    if (!done) {
      part();
      empty(false);
      out(false);
      finish();
    }
  };
  /** Everybody goes back. Only once all of them are drawn there does the picture of the scene go, over `ms`. */
  const home = (ms: number) => {
    if (done || over) {
      return;
    }
    over = true;
    let left = line.length;
    const back = () => {
      if (done) {
        return;
      }
      left -= 1;
      if (left > 0) {
        return;
      }
      empty(false);
      out(false);
      if (ms === 0) {
        finish();
      } else {
        canvas
          .animate({ opacity: [1, 0] }, { duration: ms, fill: "forwards" })
          .addEventListener("finish", finish);
      }
    };
    if (!part(back)) {
      finish();
    }
  };
  const begin = () => {
    for (const lender of line) {
      lender.lend();
    }
    scene = ready.begin("hug", like);
    seat = takePlace({
      names: () => like[0].map(({ soul }) => soul.name),
      paint,
      first: true,
      busy: () => scene !== undefined,
      failed: stop,
    });
    seat.ask();
  };
  const loop = onStage(canvas, (seconds) => {
    if (scene === undefined) {
      if (ready.go(SPARE)) {
        excuse();
      } else {
        begin();
      }
      return;
    }
    scene.step(seconds);
    if (scene.long - scene.time < HOME) {
      out(false);
    }
    if (scene.time < scene.long) {
      seat?.ask();
    } else {
      home(0);
    }
  });

  return {
    at: (x, y) =>
      scene === undefined ? undefined : foremostAt(scene, canvas, { x, y }),
    release: () => {
      home(GOES);
    },
    stop,
  };
};
