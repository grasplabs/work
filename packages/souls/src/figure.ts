// A Soul as a whole figure: it breathes, shifts its weight, looks about, and
// now and then waves; it can take part in a conversation, sleep, and turn
// into another before one's eyes.
import { acts, span } from "#engine/film/acts.js";
import { createSoul } from "#engine/film/soul.js";
import type { Run, Shot, Soul } from "#engine/film/soul.js";
import { USUAL, lens } from "#engine/frame.js";
import type { Camera, Lens } from "#engine/frame.js";
import { nameOf, partsOf } from "#engine/mix.js";
import { fine, takePlace, warm } from "#engine/theatre.js";
import type { Brush } from "#engine/theatre.js";
import { hold, release } from "#engine/who.js";

import { cardGone, goes, watchCard } from "./card.ts";
import { silver } from "./design.ts";
import type { SoulDesign } from "./design.ts";
import { createBearing, rounds } from "./doing.ts";
import type { ActName, Doing } from "./doing.ts";
import { framingOf, grounds, nightAt, within } from "./ground.ts";
import type { Ground } from "./ground.ts";

const { abs, exp, max, min, round, trunc } = Math;

/** What a figure tells whoever brings it in of how it is seen. */
export interface Frame {
  /** Its name in the engine. */
  name: string;
  /** Its square's side, in px. */
  side: number;
  /** How many times as much as its square its picture shows, across and up. */
  more: readonly [number, number];
  /** The camera that sees it in that square. */
  lens: Lens;
}
/** How a figure comes in on a stage (arrival.ts), in place of its own acts. */
export interface Entrance {
  /** Whom it brings in, made for it; none before what it takes is there. */
  begin: (frame: Frame) => Soul | null;
  /** `seconds` go by: how many of them count for it, or null once it is over. */
  step: (seconds: number, frame: Frame) => number | null;
  /** How the camera sees it now. */
  shot: () => Required<Shot>;
  /** How far its picture goes on over its square, in px. */
  over: () => number;
}

/** One that stands on a page by itself, for a scene it goes to with others (hug.ts). */
export interface Lender {
  /** It is drawn, and nothing plays that has to come to its end first. */
  readonly ready: boolean;
  /** Who it is, how it is seen in its square, how large that is and where its middle is in the window, in px. */
  stands: () => {
    soul: Soul;
    camera: Camera;
    side: number;
    x: number;
    y: number;
  };
  /** It is out: until it is back nobody draws it here. */
  lend: () => void;
  /** It is back, and stands here as it stood. `drawn`: told once it can be seen here again, or where it can't be for now. */
  back: (drawn?: () => void) => void;
}
export const lenders = new WeakMap<HTMLCanvasElement, Lender>();

/** A figure at work: `mountFigure` makes one. */
export interface Figure {
  /** It has been drawn. */
  readonly drawn: boolean;
  /** The act under way. */
  readonly act: ActName | null;
  /** It is drawn, and at ease: nothing plays, it looks at nobody and its eyes are open, or it sleeps. */
  readonly settled: boolean;
  wave: () => void;
  /** Has it come in so; omitted or undefined: it stands there at once. */
  enter: (entrance?: Entrance) => void;
  /** Looks that way, from -1 to 1 each, as much as `on` says. */
  look: (x: number, y: number, on: number) => void;
  /** Turns into another, before one's eyes: new colours run over it, and in a new shape it springs up. `once`, it just is the other. */
  become: (design: SoulDesign, once: boolean) => void;
  /** Is busy with that now. It falls asleep and wakes before one's eyes, unless `once`. */
  does: (doing: Doing, once: boolean) => void;
  /** How loud it speaks, from 0 to 1. */
  speaks: (loud: number) => void;
  /** The page turned dark or light: it is drawn for that. */
  relight: () => void;
  step: (seconds: number) => void;
  stop: () => void;
}

/** Those that show a Soul already: another look takes the place of the one before it there, and need not come in softly. */
const painted = new WeakSet<HTMLCanvasElement>();
/** Who was drawn last where a figure went. On the page that follows it is still there, and doesn't come in again. */
let went: string | undefined;
/** How softly the first of them comes in, in ms. */
const COMES = 240;

/** Glad, without the light that gives. */
const smiling =
  (run: Run): Run =>
  (t, p, me) => {
    run(t, p, me);
    const on = span(t, 0.2, 0.5, 2.3, 2.8);
    p.bend = (p.bend ?? 0) + 1.4 * on;
    p.open = (p.open ?? 1) * (1 - 0.6 * on);
    p.cheek = (p.cheek ?? 0) + on;
  };

/** `doing`: what it is busy with from the first. `pure`: whatever it feels, it keeps its own colours. */
export const mountFigure = (
  canvas: HTMLCanvasElement,
  design: SoulDesign,
  {
    seed = 1,
    doing: first = "idle",
    pure = false,
    ground: under = "page",
    onDrawn,
  }: {
    seed?: number;
    doing?: Doing;
    pure?: boolean;
    ground?: Ground;
    /** Told once its first picture is there. */
    onDrawn?: () => void;
  } = {}
): Figure => {
  const host = canvas.parentElement ?? canvas;
  const staged = under === "stage";
  let doing = first;
  let its = design;
  /** What the engine calls it now. Asleep it has no colour of its own. */
  const nameNow = (): string => {
    const { soul: who, colours } = its;
    const palette = doing === "sleeping" ? silver : colours;
    return nameOf(partsOf({ soul: who, palette }));
  };
  /** Who it is, and who it is to be. */
  let name = nameNow();
  let wanted = name;
  /** Whom the engine has to know for it: while it turns into another there are two. */
  const names = [name];
  const ground = grounds[under];
  const seen = framingOf(name, under);
  let camera = lens(seen.view, ground.foot, seen.mid);
  let kept = within(name, seen.view, ground);
  let random = (seed * 48_271) % 2_147_483_647;
  const chance = () => {
    random = (random * 16_807) % 2_147_483_647;
    return random / 2_147_483_647;
  };

  /** How wide its box is, in px. */
  let wide = 0;
  let soul: Soul | undefined;
  /** Its own time, from its first picture on. */
  let t = 0;
  /** What has gone by since it was last drawn. */
  let owed = 0;
  let act: ActName | null = null;
  let from = 0;
  /** When it last did anything. */
  let eased = -1;
  let until = 0.8 + seed * 1.3;
  let count = trunc(seed);
  let night = 0;
  /** How much it looks at someone. */
  let watching = 0;
  let entrance: Entrance | undefined;
  /** It comes in: until then it only stands there, unseen. */
  let entering = false;
  /** How its canvas was made larger last. */
  let shown: string | undefined;
  /** It turns into another, or is about to. */
  let changing = false;
  let gone = false;
  /** It plays somewhere else (hug.ts). */
  let lent = false;
  /** Its first picture has been told. */
  let told = false;
  /** Who waits for it to be drawn here again. */
  let waits: (() => void) | undefined;
  /** Tells who waits. While it is painted, that is as soon as this round of pictures is there. */
  const answer = () => {
    if (waits !== undefined) {
      queueMicrotask(waits);
      waits = undefined;
    }
  };

  const bearing = createBearing();
  let loud = 0;
  const [across, up] = ground.more;
  const frame = (): Frame => ({
    name,
    side: wide,
    more: [across, up + (2 * (entrance?.over() ?? 0)) / wide],
    lens: camera,
  });
  /** Goes over to how the other one is seen, as it turns into that. */
  const reframe = (seconds: number) => {
    const to = framingOf(name, under);
    const far = to.view - seen.view;
    if (far === 0) {
      return;
    }
    const step = abs(far) < 0.001 ? 1 : 1 - exp(-seconds * 3.4);
    seen.view += far * step;
    seen.mid += (to.mid - seen.mid) * step;
    camera = lens(seen.view, ground.foot, seen.mid);
  };
  const paint = (brush: Brush) => {
    if (soul === undefined || lent) {
      return;
    }
    // As sharp as the screen, and a small one on a coarse screen as sharp as on a fine one.
    const { devicePixelRatio: dpr } = window;
    let sharp = dpr >= 1.5 || wide > 380 ? min(2.5, dpr) : 2;
    if (staged) {
      sharp = min(2, max(1, dpr));
    }
    sharp *= fine();
    const { more } = frame();
    const side = max(8, round(wide * sharp));
    const [width, height] = [round(side * more[0]), round(side * more[1])];
    const shot = entrance?.shot() ?? { zoom: 1, at: USUAL };
    reframe(owed);
    soul.stance.night = night;
    soul.step(owed, camera(1, { more, ...shot }), [width, height]);
    owed = 0;
    brush.paint(canvas, soul, {
      width,
      height,
      unit: (side / seen.view) * (shot.zoom ?? 1),
      night,
      reach: ground.reach,
      sides: ground.sides,
    });
    answer();
    if (!told) {
      told = true;
      queueMicrotask(() => {
        if (!gone) {
          onDrawn?.();
        }
      });
    }
    const larger = `scale(${more.join(",")})`;
    if (shown !== larger) {
      shown = larger;
      canvas.style.transform = larger;
    }
    if (!painted.has(canvas)) {
      painted.add(canvas);
      if (name !== went) {
        canvas.animate(
          { opacity: [0, 1] },
          { duration: COMES, easing: "ease-out" }
        );
      }
    }
  };
  const lead: Parameters<Soul["lead"]>[0] = (_, p) => {
    bearing.lead(p, night);
  };
  const make = () => {
    soul = createSoul(name, { seed });
    soul.lead(lead);
    bearing.begin(doing);
    // It slept already: nobody sees it close its eyes.
    owed = doing === "sleeping" ? 1 : 0;
  };
  const seat = takePlace({
    host,
    names: () => names,
    paint,
    first: staged,
    busy: () => entering,
    wake: () => {
      night = ground.night ?? nightAt(host);
      make();
    },
    sized: () => {
      wide = Number(getComputedStyle(host).width.replace("px", ""));
      if (seat.painted > 0) {
        seat.ask();
      }
    },
    shown: () => {
      if (seat.painted > 0) {
        seat.ask();
      }
    },
    rest: () => {
      soul = undefined;
      owed = 0;
      act = null;
      canvas.width = 1;
      canvas.height = 1;
      answer();
    },
    failed: () => {
      goes();
      answer();
    },
  });
  watchCard();

  /** Another one takes its place, which just stands there: whatever moved this one would go on for a while. */
  const again = () => {
    if (soul !== undefined) {
      seat.drop(soul);
      make();
    }
  };

  /** Whom it was the engine may forget, once it is the other one through and through. */
  const settle = () => {
    for (const past of names.splice(0, names.length - 1)) {
      release(past);
    }
    changing = false;
  };
  /** It is the other one from now on, whom the engine knows already. */
  const isNow = (next: string) => {
    names.push(next);
    name = next;
    kept = within(next, framingOf(next, under).view, ground);
  };
  /** Turns into whom it is to be, as soon as the engine has made that one ready, one after the other; `once`, it just is that one. */
  const turn = async (once: boolean) => {
    const next = wanted;
    if (changing || next === name) {
      return;
    }
    changing = true;
    hold(next);
    if (soul !== undefined) {
      await warm(next);
    }
    if (gone) {
      release(next);
      return;
    }
    isNow(next);
    if (once || soul === undefined) {
      again();
      reframe(Infinity);
      settle();
      seat.ask();
      if (wanted !== name) {
        void turn(once);
      }
      return;
    }
    if (entrance === undefined && soul.playing !== null) {
      soul.stop();
    }
    soul.become(next);
  };
  const start = (what: ActName) => {
    let run = acts[what]?.run;
    if (run !== undefined && !staged) {
      run = kept(run);
    }
    if (run !== undefined && pure && what === "wave") {
      run = smiling(run);
    }
    soul?.do(what, {
      hand: chance() < 0.7 ? "R" : "L",
      quiet: pure,
      ...(run === undefined ? {} : { run }),
    });
    act = what;
    from = t;
  };
  const ease = () => {
    act = null;
    eased = t;
    const { least, more } = rounds[doing];
    until = t + least + chance() * more;
  };
  /** What it does by itself. */
  const live = () => {
    if (soul === undefined) {
      return;
    }
    if (soul.acting.length > 0 || changing) {
      eased = t;
    }
    if (act !== null && t - from >= (acts[act]?.long ?? 0)) {
      ease();
    } else if (act === null && t > until) {
      const { does } = rounds[doing];
      const next = does[count % does.length];
      if (next !== undefined) {
        start(next);
      }
      count += 1;
    }
  };
  /** Comes in, for as long as that takes. Says how many of the seconds count for it. */
  const enters = (by: Entrance, seconds: number): number => {
    if (!entering) {
      const comer = by.begin(frame());
      if (comer === null) {
        return 0;
      }
      if (soul !== undefined) {
        seat.drop(soul);
      }
      soul = comer;
      soul.lead(lead);
      entering = true;
      owed = 0;
    }
    const on = by.step(seconds, frame());
    if (on !== null) {
      return on;
    }
    entrance = undefined;
    entering = false;
    ease();
    return seconds;
  };

  lenders.set(canvas, {
    get ready() {
      return (
        soul !== undefined &&
        seat.painted > 0 &&
        entrance === undefined &&
        act === null &&
        !changing &&
        doing !== "sleeping"
      );
    },
    stands: () => {
      const { left, top, width, height } = host.getBoundingClientRect();
      soul ??= createSoul(name, { seed });
      return {
        soul,
        camera: camera(1),
        side: width,
        x: left + width / 2,
        y: top + height / 2,
      };
    },
    lend: () => {
      lent = true;
      soul?.lead(null);
    },
    back: (drawn) => {
      lent = false;
      again();
      ease();
      waits = drawn;
      seat.ask();
      if (!seat.live || cardGone()) {
        answer();
      }
    },
  });

  return {
    get drawn() {
      return seat.painted > 0;
    },
    get act() {
      return act;
    },
    get settled() {
      if (
        soul === undefined ||
        seat.painted === 0 ||
        entrance !== undefined ||
        changing
      ) {
        return false;
      }
      if (doing === "sleeping") {
        return bearing.deep;
      }
      const { face, head, turning } = soul.stance;
      return (
        act === null &&
        watching < 0.03 &&
        t > 0.4 &&
        t - eased > 1.4 &&
        face.L.open > 0.97 &&
        abs(face.gazeX) < 0.25 &&
        abs(head.yaw) < 0.16 &&
        turning.skin > 4
      );
    },
    wave: () => {
      if (doing !== "sleeping" && entrance === undefined) {
        start("wave");
      }
    },
    enter: (next) => {
      const cut = entering && next !== entrance;
      entrance = next;
      entering = false;
      ease();
      if (cut) {
        again();
        seat.ask();
      }
    },
    become: (next, once) => {
      its = next;
      wanted = nameNow();
      void turn(once);
    },
    does: (next, once) => {
      doing = next;
      if (once) {
        bearing.begin(next);
      }
      ease();
      wanted = nameNow();
      void turn(once);
    },
    speaks: (now) => {
      loud = now;
    },
    look: (x, y, on) => {
      watching = on * (abs(x) + abs(y));
      if (entrance === undefined) {
        soul?.look(x, -y, on);
      }
    },
    relight: () => {
      night = ground.night ?? nightAt(host);
      if (doing === "sleeping") {
        owed = 1;
      }
      if (seat.painted > 0) {
        seat.ask();
      }
    },
    step: (seconds) => {
      if (!seat.live || lent) {
        return;
      }
      if (seat.painted > 0) {
        const on = entrance === undefined ? seconds : enters(entrance, seconds);
        t += on;
        owed += on;
        bearing.step(on, doing, loud);
        if (names.length > 1 && soul?.becoming === null) {
          settle();
          void turn(false);
        }
        if (entrance === undefined) {
          live();
        }
      }
      seat.ask();
    },
    stop: () => {
      gone = true;
      if (told) {
        went = name;
      }
      lenders.delete(canvas);
      seat.leave(soul);
      soul = undefined;
      answer();
    },
  };
};
