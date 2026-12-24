// A Soul's head by itself: facing front, or alive, with a repertoire of short
// acts and rests between them. Each Soul has acts of its own
// (engine/film/working.js).
import { supported } from "#engine/theatre.js";
import { mountThinking } from "#engine/think.js";

import { goes, watchCard } from "./card.ts";
import { silver } from "./design.ts";
import type { HeadName, SoulDesign } from "./design.ts";

/** So long it is kept from an act of its own at a time, in seconds: longer than any frame takes. */
const HUSH = 0.5;

/** Where a head is drawn: `size` px big, on a canvas 2.5 times that, so its hops have room. */
interface HeadPaper {
  canvas: HTMLCanvasElement;
  size: number;
  /** Set once it has been drawn there. */
  drawn: boolean;
}

/** A head at work: `mountHead` makes one. */
export interface Head {
  /** The act under way. */
  readonly act: string | null;
  /** It faces front and nothing of it moves: it looks as its still does. */
  readonly front: boolean;
  /** It can be drawn: until then a step does nothing. */
  readonly ready: boolean;
  /** Someone points at it, or there is something new beside it: a glance, a small start. */
  notice: () => void;
  /** It turns into three dots and back, over a wait: under way it is never broken off. */
  dots: () => void;
  /** Starts no act of its own for so many seconds. */
  quiet: (seconds: number) => void;
  /** Whether it has its own small movement, which comes and goes gently, and whether it starts acts of its own. */
  live: (on: boolean, acts: boolean) => void;
  step: (seconds: number) => void;
  /** Pass the same paper for each frame of a moving head. */
  draw: (paper: HeadPaper) => void;
  stop: () => void;
}

/** `lids`: how far open its eyes are, 0 to 1; any less and it is asleep. It faces front and holds still until `live(true)`. */
export const mountHead = (
  design: SoulDesign & { soul: HeadName },
  { seed = 5, lids = 1 }: { seed?: number; lids?: number } = {}
): Head => {
  const outputs: HeadPaper[] = [];
  const { soul, colours } = design;
  const head = mountThinking(
    { soul, palette: lids < 1 ? silver : colours },
    { seed, front: true, lids, eyes: false, outputs }
  );
  watchCard();
  let performs = false;
  return {
    get act() {
      return head.act;
    },
    get front() {
      return head.front;
    },
    // Facing front it is one picture, always the same: there is nothing to wait for.
    ready: true,
    notice: () => {
      if (head.act !== "dots") {
        head.do("notice");
      }
    },
    dots: () => {
      head.do("dots");
    },
    quiet: head.quiet,
    live: (on, acts) => {
      performs = acts;
      head.live(on);
    },
    step: (seconds) => {
      if (!performs) {
        head.quiet(HUSH);
      }
      head.step(seconds);
    },
    draw: (paper) => {
      if (!supported()) {
        // The engine would draw a plain picture of it: the page has its own.
        goes();
        return;
      }
      if (outputs[0] !== paper) {
        outputs[0] = paper;
        delete head.src.box;
      }
      paper.drawn ||= head.src.box !== undefined;
      head.draw();
    },
    stop: head.stop,
  };
};
