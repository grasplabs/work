import { stephen as his } from "@grasp-os/souls/design";
import type { Doing, Feeling, Figure, Trick } from "@grasp-os/souls/draw";
import type { Place } from "@grasp-os/souls/loop";

import { loadDrawing } from "../../souls/drawing.ts";
import type { Drawing } from "../../souls/drawing.ts";
import { createGlass, passage } from "./glass.ts";
import type { Glass } from "./glass.ts";

// Stephen, across from whoever he talks with, and the room round them
// (glass.ts). One of him for the whole interview: the screens come and go
// over him, a new language draws the page anew, and he goes on where he was.
// A screen says where he sits and what he does; how he gets there is worked
// out here, every frame.

/**
 * Where he is: behind the glass before the talk, across from them in it,
 * beside the card he shows, behind all of them, and at the end, a little
 * further off when he throws his arms up.
 */
export type Seat = "across" | "behind" | "card" | "cards" | "cheer" | "end";

/** What he turns to: across and up, from -1 to 1, and how much. */
export interface Watched {
  x: number;
  y: number;
  on: number;
}

/** The room between what is asked over all the cards and the cards themselves, in px from the top. */
export interface Gap {
  top: number;
  bottom: number;
}

/** Narrower than this there is no room for the transcript beside him. */
export const NARROW = 760;
/** How wide the transcript is beside him, as its own styles say (talk.stylex.ts). */
export const paneWide = (width: number) =>
  Math.round(Math.min(470, width * 0.38));

/** How wide the card beside him is, where it isn't as wide as the transcript. */
let beside: number | null = null;
/** How wide what stands beside him is, in a window of `width`. */
export const cardWide = (width: number): number => beside ?? paneWide(width);

interface Box {
  x: number;
  y: number;
  /** The side of his box, in px. */
  size: number;
}

/** The talk's own things never wait longer than this for him to come through, in ms. */
const longestPassage = 5000;

/** What passes through him while he waits behind the glass: what he feels, what he does and for how long, in seconds. */
const moods: readonly (readonly [Feeling, Trick | null, number])[] = [
  ["happy", "wave", 3.6],
  ["curious", "closer", 4.3],
  ["surprised", null, 1.9],
  ["happy", "giggle", 3],
  ["shy", "peek", 4.2],
  ["proud", "show", 3.6],
];

// ------------------------------------------------------------ what the screens ask
let seat: Seat = "behind";
let doing: Doing = "idle";
let feeling: Feeling = "calm";
let resting = false;
let leans = false;
let day = 0;
let watched: Watched | null = null;
let voices = { his: () => 0, theirs: () => 0 };
/** The panel he stands over, behind the glass and at the end. */
let panel: HTMLElement | null = null;
/** The room for his head over all the cards; null before they lie there. */
let gap: Gap | null = null;
/** What he is to do at a time of the room's own. */
let later: { at: number; run: () => void }[] = [];
/** What he did last in answer to something chosen. */
let answered: Trick | null = null;
/** Which mood comes next while he waits; none while he doesn't. */
let waiting: number | null = null;

// ------------------------------------------------------------ the room itself
let clock = 0;
let figure: Figure | null = null;
let glass: Glass | null = null;
let place: Place | null = null;
let host: HTMLElement | null = null;
/** The window's size, in px. */
let spans = { width: 1, height: 1 };
/** Seconds since he set out through the glass; -1 while he doesn't. */
let passing = -1;
let from: Box = { x: 0, y: 0, size: 1 };
let at: Box = { x: 0, y: 0, size: 1 };
let to: Box = { x: 0, y: 0, size: 1 };
/** How fast he grows. */
let growing = 0;
let set = false;
/** He is drawn as large as he will ever be, and only scaled down. */
let near = 1;
/** Something changed since he last stood still. */
let stirred = 0;

/** Whether he is through: until then the talk's own things wait. */
let opened = false;
const heard = new Set<() => void>();
const told = () => {
  for (const tell of heard) {
    tell();
  }
};
const opens = (now: boolean) => {
  if (now !== opened) {
    opened = now;
    told();
  }
};

const reducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const wake = () => {
  stirred = clock;
  place?.wake();
};

/** Where he stands in a room of `width` by `height`: his middle across, his top and the side of his box. */
interface Spot {
  x: number;
  top: number;
  size: number;
}
/** How large he is across from them, where the transcript leaves him room. */
const facingIn = (width: number, height: number) =>
  Math.min(height * 1.08, (width - cardWide(width)) * 0.87);
/** How much of him, from his top, is his head: that much is in sight over the cards. */
const headShare = 0.36;
/** Lower than this the room is too small for a head. */
export const leastGap = 40;
/** Where he stands behind all the cards: as `spot` says, as far as his head has room for that in `between`; gone where it has none. */
export const headIn = (spot: Spot, between: Gap | null): Spot => {
  if (between === null) {
    return spot;
  }
  const high = between.bottom - between.top - 8;
  if (high < leastGap) {
    return { ...spot, top: between.bottom, size: 0 };
  }
  const size = Math.min(spot.size, high / headShare);
  return {
    ...spot,
    size,
    top: Math.min(
      Math.max(spot.top, between.top + 4),
      between.bottom - size * headShare
    ),
  };
};
/** Beside the transcript, or in a window wide enough for it. */
const besidePane: Record<
  Seat,
  (width: number, height: number, over: number) => Spot
> = {
  behind: (width, height, over) => {
    const size = facingIn(width, height) * 0.95;
    return { x: width / 2, size, top: Math.max(70, over - size * 0.64) };
  },
  across: (width, height) => {
    const size = facingIn(width, height);
    const top = (height - 100 - size * 0.74) * 0.55;
    return {
      x: (width - cardWide(width)) / 2,
      size,
      top: Math.max(height * 0.15, top),
    };
  },
  card: (width, height) => ({
    x: width / 2,
    size: Math.min(height * 0.84, width * 0.57),
    top: height * 0.085,
  }),
  cards: (width, height) => ({
    x: width / 2,
    size: height * 0.7,
    top: Math.max(150, height * 0.215),
  }),
  // His head and shoulders stay clear of the panel, however high it is.
  end: (width, height, over) => {
    const size = Math.min(height * 0.9, over * 1.35);
    return { x: width / 2, size, top: Math.max(56, over - size * 0.62) };
  },
  // Room above him for his arms.
  cheer: (width, height, over) => {
    const size = Math.min(height * 0.7, over * 1.1);
    return { x: width / 2, size, top: Math.max(80, over - size * 0.6) };
  },
};
/** In a window without room for anything beside him, as on a phone. */
export const alone = (
  where: Seat,
  width: number,
  height: number,
  over: number
): Spot => {
  const x = width / 2;
  if (where === "across") {
    // All the room between the header and the pill is his.
    const room = Math.max(0, height - 62 - 84);
    const size = Math.min(width * 1.4, room * 1.1);
    return { x, size, top: 62 + Math.max(0, (room - size * 0.7) / 2) };
  }
  if (where === "card") {
    return { x, size: Math.min(width * 1.1, height * 0.52), top: 66 };
  }
  if (where === "cards") {
    return { x, size: Math.min(width * 0.8, height * 0.36), top: 176 };
  }
  const size =
    0.95 * Math.max(250, Math.min((height * 0.6 - 138) * 1.34, width * 1.12));
  return { x, size, top: Math.max(62, over - size * 0.72) };
};

/** Where he goes now, by the size of the window and what stands before him. */
const seated = () => {
  if (host === null) {
    return;
  }
  const { width, height } = spans;
  /** The top of the panel he stands over. */
  const over =
    panel === null
      ? height * 0.64
      : panel.getBoundingClientRect().top - host.getBoundingClientRect().top;
  const spot =
    width < NARROW
      ? alone(seat, width, height, over)
      : besidePane[seat](width, height, over);
  const { x, top, size } = seat === "cards" ? headIn(spot, gap) : spot;
  to = { x, y: top + size * 0.3, size };
  near = Math.round(
    width < NARROW ? Math.min(width * 1.5, 640) : height * 1.16
  );
  if (!set) {
    at = to;
    growing = 0;
    set = true;
  }
};

/** Sets off softly, and lands softer still. */
const comes = (share: number): number => {
  const u = Math.max(0, Math.min(1, share));
  return u * u * u * (u * (u * 6 - 15) + 10);
};

/** On his way: through the glass in one movement, straight to his place; anywhere else he glides. */
const moves = (seconds: number) => {
  if (reducedMotion()) {
    at = to;
    return;
  }
  if (passing >= 0) {
    const share = comes((passing - 0.5) / 2.6);
    growing = 0;
    at = {
      x: from.x + (to.x - from.x) * share,
      y: from.y + (to.y - from.y) * share,
      size: from.size + (to.size - from.size) * share,
    };
    return;
  }
  const share = 1 - Math.exp(-seconds * 2.6);
  growing += ((to.size - at.size) * 9 - growing * 6) * seconds;
  at = {
    x: at.x + (to.x - at.x) * share,
    y: at.y + (to.y - at.y) * share,
    size: at.size + growing * seconds,
  };
};

const says = (what: Trick, hand?: "L" | "R") => {
  if (!reducedMotion()) {
    figure?.do(what, hand);
  }
};
const feels = (what: Feeling, quiet: boolean) => {
  feeling = what;
  figure?.feel(what, quiet || reducedMotion());
  glass?.feels(what);
  wake();
};
const after = (seconds: number, run: () => void) => {
  later.push({ at: clock + seconds, run });
};
const waitsOn = (seconds: number) => {
  after(seconds, () => {
    const [what, act, long] = moods[(waiting ?? 0) % moods.length] ?? [
      "calm",
      null,
      1,
    ];
    waiting = (waiting ?? 0) + 1;
    feels(what, false);
    if (act !== null) {
      after(0.26, () => {
        says(act);
      });
    }
    after(long, () => {
      feels("calm", false);
      waitsOn(0.9);
    });
  });
};

/** What he does by himself until someone asks for something else. */
const hush = () => {
  later = [];
  waiting = null;
};

/**
 * What a screen asks of Stephen. All of it may be asked before he is drawn,
 * or where he can't be: he does it as soon as he can.
 */
export const stephen = {
  sit: (where: Seat): void => {
    if (where === seat) {
      return;
    }
    const through = seat === "behind" && !reducedMotion() && glass !== null;
    seat = where;
    if (where === "behind") {
      passing = -1;
      opens(false);
    } else if (through) {
      from = at;
      passing = 0;
      // Where he is drawn slowly the talk doesn't wait for him.
      window.setTimeout(() => {
        opens(seat !== "behind");
      }, longestPassage);
    } else {
      opens(true);
    }
    told();
    seated();
    wake();
  },
  /** What he is busy with. */
  does: (what: Doing): void => {
    if (what !== doing) {
      doing = what;
      figure?.does(what, reducedMotion());
      wake();
    }
  },
  /** He feels that from now on. `quiet`: it only colours him and the room, without a jump. */
  feels: (what: Feeling, quiet = false): void => {
    hush();
    feels(what, quiet);
  },
  /** He does that once. */
  acts: (what: Trick, hand?: "L" | "R"): void => {
    says(what, hand);
  },
  /** He does that once, unless he is still doing something: whether he did. */
  answers: (what: Trick): boolean => {
    if (
      figure === null ||
      reducedMotion() ||
      (answered !== null && figure.act === answered)
    ) {
      return false;
    }
    answered = what;
    says(what);
    return true;
  },
  /** He does all of these, each so many seconds from now. */
  soon: (
    ...all: readonly (readonly [seconds: number, run: () => void])[]
  ): void => {
    for (const [seconds, run] of all) {
      after(seconds, run);
    }
  },
  /** He waits for whoever is on the other side of the glass, and all sorts pass through him. `greeting`: with a wave first. */
  waits: (greeting: boolean): void => {
    hush();
    waiting = greeting ? 1 : 0;
    if (reducedMotion()) {
      feels(greeting ? "happy" : "calm", true);
      return;
    }
    if (greeting) {
      feels("happy", false);
      after(0.3, () => {
        says("wave");
      });
      after(4.5, () => {
        feels("calm", false);
        waitsOn(1.5);
      });
    } else {
      waitsOn(0.9);
    }
  },
  /** He stands there, and nothing passes through him. */
  hushes: hush,
  /** They rest: the light is low. */
  rests: (on: boolean): void => {
    resting = on;
    wake();
  },
  /** He comes a little closer to listen, and sits back to speak. */
  leans: (on: boolean): void => {
    leans = on;
    wake();
  },
  /** How far the day has gone, from 0 to 1. */
  day: (far: number): void => {
    day = far;
    glass?.day(far);
    wake();
  },
  /** What he turns to; null, whoever sits across from him. */
  watches: (what: Watched | null): void => {
    watched = what;
    wake();
  },
  /** How loud each of them speaks, from 0 to 1, asked every frame. */
  hears: (how: { his: () => number; theirs: () => number }): void => {
    voices = how;
  },
  /** The panel he stands over. */
  over: (element: HTMLElement | null): void => {
    panel = element;
    seated();
    wake();
  },
  /** The room for his head over all the cards, from the top of the window. */
  between: ({ top, bottom }: Gap): void => {
    const above = host?.getBoundingClientRect().top ?? 0;
    gap = { top: top - above, bottom: bottom - above };
    told();
    seated();
    wake();
  },
  /** The card beside him is another size, or none stands there (null): he makes way for it. */
  besides: (wide: number | null): void => {
    beside = wide;
    seated();
    wake();
  },
};

/** Whether he came through the glass, or there is none between them: until then the talk's own things wait. */
export const isThrough = (): boolean => opened;
/** Whether he sits across from them, the transcript beside him. */
export const isAcross = (): boolean => seat === "across";
/** The room for his head while all of them lie there; null while they don't. */
export const roomOverCards = (): Gap | null => (seat === "cards" ? gap : null);
/** Tells whenever he goes and sits elsewhere, or is through. */
export const onStephen = (tell: () => void): (() => void) => {
  heard.add(tell);
  return () => {
    heard.delete(tell);
  };
};

/** What the room is drawn in: its picture, and Stephen's box with his canvas in it. */
interface View {
  all: HTMLElement;
  room: HTMLCanvasElement;
  box: HTMLElement;
  skin: HTMLCanvasElement;
}

/** Fills the element it is in. */
const fills = (element: HTMLElement) => {
  Object.assign(element.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
  });
};
const viewOf = (): View => {
  const all = document.createElement("div");
  const room = document.createElement("canvas");
  const box = document.createElement("span");
  const skin = document.createElement("canvas");
  // Until the first picture of it, the soft light of the page itself is there.
  room.hidden = true;
  for (const each of [all, room, skin]) {
    fills(each);
  }
  Object.assign(box.style, { position: "absolute", left: "0", top: "0" });
  box.append(skin);
  all.append(room, box);
  return { all, room, box, skin };
};

/** What was due by now, done. */
const doesDue = () => {
  const due = later.filter((each) => each.at <= clock);
  later = later.filter((each) => each.at > clock);
  for (const { run } of due) {
    run();
  }
};
/** On his way through the glass; whether he just came out on this side. */
const passes = (seconds: number): boolean => {
  if (passing < 0) {
    return false;
  }
  passing += seconds;
  if (passing >= passage.open - 0.15) {
    opens(true);
  }
  if (passing <= passage.closed) {
    return false;
  }
  passing = -1;
  return true;
};

const frameOf = ({ box, skin }: View, him: Figure) => {
  let lean = 0;
  let loudHis = 0;
  let loudTheirs = 0;
  /** How much glass there is before him: it comes back softly when he goes behind it again. */
  let veil = 1;
  const sway = { x: 0, y: 0 };
  const look = { x: 0, y: 0, on: 0 };
  return (seconds: number, pointer: { x: number; y: number }) => {
    clock += seconds;
    doesDue();
    const share = (rate: number) => 1 - Math.exp(-seconds * rate);
    const { width, height } = spans;
    const still = reducedMotion();
    if (passes(seconds)) {
      veil = 0;
    }
    moves(seconds);
    lean += ((leans && !resting ? 1 : 0) - lean) * share(1.4);
    // Far off the page there is no pointer.
    const away = still || pointer.x < 0;
    sway.x += ((away ? 0 : (pointer.x / width) * 2 - 1) - sway.x) * share(2);
    sway.y += ((away ? 0 : (pointer.y / height) * 2 - 1) - sway.y) * share(2);
    const size = Math.max(0, at.size * (1 + (still ? 0 : 0.045 * lean)));
    const x = at.x - sway.x * 7;
    const y = at.y + size * 0.012 * lean - sway.y * 4;
    box.style.width = `${near}px`;
    box.style.height = `${near}px`;
    box.style.transform = `translate(${x - near / 2}px, ${y - near / 2}px) scale(${size / near})`;

    loudHis += (voices.his() - loudHis) * Math.min(1, seconds * 14);
    loudTheirs += (voices.theirs() - loudTheirs) * Math.min(1, seconds * 7);
    const { x: across, y: up, on } = watched ?? { ...look, on: 0 };
    look.x += (across - look.x) * share(3);
    look.y += (up - look.y) * share(3);
    look.on += (on - look.on) * share(3);
    him.look(look.x, look.y, look.on);
    him.speaks(resting || still ? 0 : loudHis);
    him.step(seconds);
    const behind = seat === "behind" || passing >= 0;
    if (behind && passing < 0) {
      veil = still ? 1 : veil + (1 - veil) * share(3);
    }
    // Behind the glass he is a part of the picture of the room.
    skin.style.opacity = behind && glass !== null ? "0" : "1";
    if (glass !== null) {
      glass.step(seconds, resting);
      glass.draw(
        clock,
        {
          his: loudHis,
          theirs: loudTheirs,
          x: at.x / width,
          y: (at.y - size * 0.1) / height,
        },
        behind
          ? {
              skin,
              more: him.more,
              x,
              y,
              size,
              through: passing,
              veil: passing < 0 ? veil : 1,
            }
          : null,
        sway.x
      );
    }
  };
};

/** The room as it stands on a page now, and how it is taken down. */
let standing: { view: View; fit: () => void; stop: () => void } | null = null;
/** Nobody shows it: it is taken down in a moment, unless another page does by then. */
let leaving: number | undefined;
/** Long enough for a page to be drawn anew in another language, in ms. */
const LEAVES = 1500;

const raise = () => {
  const view = viewOf();
  let gone = false;
  const fit = () => {
    const { clientWidth, clientHeight } = view.all;
    spans = {
      width: Math.max(1, clientWidth),
      height: Math.max(1, clientHeight),
    };
    glass?.resize(
      spans.width,
      spans.height,
      Math.min(window.devicePixelRatio, spans.width < NARROW ? 2 : 1.6)
    );
    set = false;
    seated();
    wake();
  };
  const sized = new ResizeObserver(fit);
  sized.observe(view.all);
  const start = (draw: Drawing) => {
    glass = createGlass(view.room);
    glass?.day(day);
    glass?.feels(feeling);
    view.room.hidden = glass === null;
    fit();
    const him = draw.mountFigure(view.skin, his, {
      seed: 3,
      doing,
      polite: true,
    });
    him.feel(feeling, true);
    figure = him;
    place = draw.onStage(view.all, frameOf(view, him), {
      // Whoever asked for less movement gets a still picture, drawn anew when something changed.
      rests: () => reducedMotion() && clock - stirred > 2,
    });
  };
  void (async () => {
    const draw = await loadDrawing();
    if (!gone && draw !== null) {
      start(draw);
    }
  })();
  return {
    view,
    fit,
    stop: () => {
      gone = true;
      sized.disconnect();
      place?.leave();
      figure?.stop();
      glass?.stop();
      view.all.remove();
      place = null;
      figure = null;
      glass = null;
    },
  };
};

/** Puts the room in `element`, until stopped. A page drawn anew takes it over as it stands. */
export const enterRoom = (
  element: HTMLElement | null
): (() => void) | undefined => {
  if (element === null) {
    return undefined;
  }
  window.clearTimeout(leaving);
  if (seat !== "behind" && standing === null) {
    passing = -1;
    opens(true);
  }
  standing ??= raise();
  const { view } = standing;
  host = element;
  element.append(view.all);
  standing.fit();
  return () => {
    if (host !== element) {
      return;
    }
    host = null;
    leaving = window.setTimeout(() => {
      standing?.stop();
      standing = null;
    }, LEAVES);
  };
};
