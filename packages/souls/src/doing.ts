// What a figure does of itself, by what it is busy with, and how it holds
// itself meanwhile, on top of what it feels. The small things in between are
// the engine's own (engine/film/idle.js).
import { acts, span } from "#engine/film/acts.js";
import type { Pose, Run } from "#engine/film/soul.js";

const { exp } = Math;

/** Nothing, its part in a conversation, or sleep. */
export type Doing = "idle" | "listening" | "sleeping" | "speaking" | "thinking";

// What the engine has no act for: its eyes down, and its hands folded before it.
const clasp: Run = (t, p) => {
  const on = span(t, 0, 0.5, 2, 2.6);
  p.nod = (p.nod ?? 0) + 0.1 * on;
  p.turn = (p.turn ?? 0) - 0.16 * on;
  p.gazeY = (p.gazeY ?? 0) - 0.5 * span(t, 0.1, 0.25, 0.9, 1.1);
  p.squash = (p.squash ?? 0) - 0.01 * on;
};
acts.clasp ??= { long: 2.9, feeling: "shy", run: clasp };
// The least it does, for one of many: it blinks, or something beside it catches its eye.
acts.blink ??= {
  long: 0.2,
  run: (_, __, me) => {
    me.at(0, me.blink);
  },
};
const glance: Run = (t, p, me) => {
  const eyes = span(t, 0, 0.06, 1.2, 1.26);
  const head = span(t, 0.05, 0.42, 1.24, 1.8);
  p.gazeX = (p.gazeX ?? 0) + 0.34 * me.side * eyes;
  p.yaw = (p.yaw ?? 0) + 0.32 * me.side * head;
  p.roll = (p.roll ?? 0) - 0.05 * me.side * head;
  me.at(0, me.blink);
  me.at(1.22, me.blink);
};
acts.glance ??= { long: 1.8, run: glance };
export type ActName =
  | "blink"
  | "clasp"
  | "glance"
  | "look"
  | "nod"
  | "show"
  | "shrug"
  | "think"
  | "wave";

/** What else it can be asked to do once. */
export type Trick =
  | ActName
  | "cheer"
  | "closer"
  | "dance"
  | "giggle"
  | "peek"
  | "sigh"
  | "thanks"
  | "wink";

/** What it does then, one after the other, and how long it waits between two, in seconds: at least, and how much longer at most. */
export const rounds: Record<
  Doing,
  { does: readonly ActName[]; least: number; more: number }
> = {
  // Seldom, and never a wave or a change of colour: several stand on one page.
  idle: { does: ["look", "nod"], least: 14, more: 16 },
  listening: { does: ["nod"], least: 3, more: 4 },
  thinking: { does: ["think"], least: 0.8, more: 2.4 },
  speaking: { does: ["show", "nod", "show", "shrug"], least: 1.6, more: 2.6 },
  sleeping: { does: [], least: 0, more: 0 },
};

const toward = (from: number | undefined, to: number, much: number): number =>
  (from ?? 0) + (to - (from ?? 0)) * much;

/** Each of these comes and goes softly. */
export const createBearing = () => {
  const much = { listening: 0, sleeping: 0, speaking: 0, thinking: 0 };
  /** How loud it speaks, a moment after it does. */
  let heard = 0;
  return {
    /** Bears itself so from this moment on. */
    begin: (doing: Doing) => {
      Object.assign(much, {
        listening: 0,
        sleeping: 0,
        speaking: 0,
        thinking: 0,
      });
      if (doing !== "idle") {
        much[doing] = 1;
      }
    },
    /** `seconds` on, on its way to that; `loud` from 0 to 1. */
    step: (seconds: number, doing: Doing, loud: number) => {
      const q = 1 - exp(-seconds * 3);
      for (const each of [
        "listening",
        "sleeping",
        "speaking",
        "thinking",
      ] as const) {
        much[each] += ((each === doing ? 1 : 0) - much[each]) * q;
      }
      heard += (loud - heard) * (1 - exp(-seconds * 14));
    },
    /** Whether it sleeps soundly. */
    get deep() {
      return much.sleeping > 0.995;
    },
    /** On a page that is `night` dark, from 0 to 1. */
    lead: (p: Pose, night: number) => {
      const { listening, sleeping, speaking, thinking } = much;
      p.leanZ = (p.leanZ ?? 0) + 0.08 * listening;
      p.roll = (p.roll ?? 0) + 0.08 * listening - 0.1 * thinking;
      p.eyeH = (p.eyeH ?? 1) + 0.12 * listening;
      p.eyeW = (p.eyeW ?? 1) + 0.06 * listening;
      p.gazeX = (p.gazeX ?? 0) + 0.5 * thinking;
      p.gazeY = (p.gazeY ?? 0) + 0.55 * thinking;
      p.yaw = (p.yaw ?? 0) + 0.12 * thinking;
      const voice = heard * speaking;
      p.nod = (p.nod ?? 0) + 0.12 * thinking + 0.14 * voice;
      p.squash = (p.squash ?? 1) + 0.03 * voice - 0.015 * sleeping;
      p.headUp = (p.headUp ?? 0) + 0.03 * voice;
      p.glow = (p.glow ?? 1) + 0.4 * voice;
      // Asleep its lids hang, its head is sunk a little to one side, and on a dark page its light is low.
      p.open = toward(p.open, 0.1, sleeping);
      p.bend = toward(p.bend, -1.3, sleeping);
      p.nod = toward(p.nod, -0.3, sleeping);
      p.roll = toward(p.roll, 0.09, sleeping);
      for (const turned of ["yaw", "gazeX", "gazeY"]) {
        p[turned] = toward(p[turned], 0, sleeping);
      }
      const low = 1 - 0.45 * night * sleeping;
      p.light = (p.light ?? 1) * low;
      p.aura = (p.aura ?? 1) * low;
    },
  };
};
