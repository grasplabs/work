import type { Shape } from "./teammates.ts";

/**
 * Each silhouette a teammate can have, in a 100 by 100 box, and where
 * between its edges the eyes sit best. Drawn whole by teammate-avatar.tsx
 * and small, for a row of the sidebar, by teammate-icon.ts.
 */
export const silhouettes: Readonly<
  Record<Shape, { path: string; eyes: readonly [number, number] }>
> = {
  orb: {
    path: "M50 5A45 45 0 1 1 50 95A45 45 0 1 1 50 5Z",
    eyes: [50, 46],
  },
  oval: {
    path: "M54 16C78 16 96 31 95 53C94 73 75 85 48 85C22 85 5 72 5 51C5 30 28 16 54 16Z",
    eyes: [51, 47],
  },
  squircle: {
    path: "M50 7C84 7 93 16 93 50C93 84 84 93 50 93C16 93 7 84 7 50C7 16 16 7 50 7Z",
    eyes: [50, 46],
  },
  pill: {
    path: "M30 22H70A28 28 0 0 1 70 78H30A28 28 0 0 1 30 22Z",
    eyes: [50, 48],
  },
  triangle: {
    path: "M50 9C57.5 9 62.5 13 66.5 20L92 66.5C100 81 91.5 91 77 91H23C8.5 91 0 81 8 66.5L33.5 20C37.5 13 42.5 9 50 9Z",
    eyes: [50, 60],
  },
  hex: {
    path: "M38 10.9Q50 4 62 10.9L77.9 20.1Q89.8 27 89.8 40.8V59.2Q89.8 73 77.9 79.9L62 89.1Q50 96 38 89.1L22.1 79.9Q10.2 73 10.2 59.2V40.8Q10.2 27 22.1 20.1Z",
    eyes: [50, 47],
  },
  cloud: {
    path: "M35.6 79A20 20 0 1 1 16.9 43.7A18 18 0 0 1 38.2 20.5A22 22 0 0 1 79 32.3A18 18 0 0 1 91.1 59.9A18.5 18.5 0 0 1 62.5 81.5A17 17 0 0 1 35.6 79Z",
    eyes: [51, 53],
  },
  drop: {
    path: "M50 4C54 4 57 7 60 11.5C71 27 87 41 87 60A37 37 0 0 1 13 60C13 41 29 27 40 11.5C43 7 46 4 50 4Z",
    eyes: [50, 60],
  },
};
