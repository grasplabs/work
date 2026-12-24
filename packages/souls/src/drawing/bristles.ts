// The seven hairs that stand up on the crown of one that is startled. Each is on springs of its own, so
// they shoot up past where they end, and shiver there.
// Adapted from Visi 0.2.0 (MIT, see LICENSE-visi.txt).
import type { Build } from "./build.ts";
import { smooth } from "./ease.ts";
import { mix } from "./numbers.ts";

const { PI, ceil, cos, floor, max, sin, sqrt } = Math;
/** So many of them (head.ts knows it too). */
export const BRISTLES = 7;
/** How far apart they stand round the head, how high, and how thick at the root. */
const APART = 0.2;
const TALL = 0.07;
const FAT = 0.024;
/** They stand in the head, on an oval: how wide that is, and how far in. */
const WIDE = 0.775;
const IN = 0.19;

const fract = (v: number): number => v - floor(v);
const hash = (a: number, b: number): number =>
  fract(sin(a * 127.1 + b * 311.7) * 43_758.5453);

/** One number on a spring, `hz` fast. */
const spring = (hz: number, damping: number) => {
  const w = 2 * PI * hz;
  let speed = 0;
  return (at: number, to: number, dt: number): number => {
    speed += (w * w * (to - at) - 2 * damping * w * speed) * dt;
    return at + speed * dt;
  };
};

const fresh = () =>
  Array.from({ length: BRISTLES }, (_, i) => {
    const own = 1 + 0.22 * sin(i * 2.4 + 1);
    return {
      n: i - (BRISTLES - 1) / 2,
      length: 0,
      aim: 0,
      grow: spring(3.8 * own, 0.32),
      turn: spring(3.4 * own, 0.35),
    };
  });
/** What the shader is told while they are in. */
const NONE = {
  uBristles: 0,
  uBristle: Array.from({ length: 4 * BRISTLES }, () => 0),
};

export const createBristles = ({ wide, half, pivot }: Build) => {
  const size = sqrt(wide * half) / 0.155;
  const inside = IN * half;
  /** None while they are in. */
  let hairs: ReturnType<typeof fresh> = [];
  return {
    /** `up`: whether they stand up. */
    step: (dt: number, clock: number, up: boolean): void => {
      if (up && hairs.length === 0) {
        hairs = fresh();
      }
      if (hairs.length === 0) {
        return;
      }
      const steps = max(1, ceil(dt * 120));
      for (const hair of hairs) {
        const { n } = hair;
        const tick = clock * 8.58 + n * 0.37 + 0.6 * sin(clock * 2.86 + n);
        const jerk = mix(
          hash(floor(tick), n + 9),
          hash(floor(tick) + 1, n + 9),
          smooth(0, 0.18, fract(tick))
        );
        const length = up
          ? TALL *
              size *
              (0.85 + 0.25 * sin(n * 4.1 + 1)) *
              (0.45 + 1.1 * jerk) +
            inside
          : 0;
        const aim = n * 0.05 + 0.5 * hash(floor(tick + 0.4), n + 31) - 0.25;
        if (hair.length === 0) {
          hair.aim = aim;
        }
        for (let i = 0; i < steps; i += 1) {
          hair.length = max(0, hair.grow(hair.length, length, dt / steps));
          hair.aim = hair.turn(hair.aim, aim, dt / steps);
        }
      }
      if (!up && hairs.every(({ length }) => length === 0)) {
        hairs = [];
      }
    },
    /** How thick they are, none at all where they are in, and from where to where each goes on a head so wide and tall. */
    numbers: (headWide: number, headTall: number) => {
      if (hairs.length === 0) {
        return NONE;
      }
      const high = half * headTall - inside;
      const middle = -pivot * headTall;
      return {
        uBristles: hairs.some(({ length }) => length > 0.004) ? FAT * size : 0,
        uBristle: hairs.flatMap(({ n, length, aim }) => {
          const place = n * APART;
          const x = sin(place) * WIDE * wide * headWide;
          const y = middle + cos(place) * high;
          return [
            x,
            y,
            x + sin(place + aim) * length,
            y + cos(place + aim) * length,
          ];
        }),
      };
    },
  };
};
