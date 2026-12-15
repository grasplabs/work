import { describe, expect, it } from "vite-plus/test";

import { orbitPlace, spreadOf } from "./connector-orbit-path.ts";

describe("the connector marks' path round the Orb", () => {
  it("starts every mark in the Orb, lands it on the ring and draws it back in", () => {
    const spreads = [
      spreadOf(0, 0, 0),
      spreadOf(4, 0.02, 0),
      spreadOf(0, 1, 0),
      spreadOf(4, 1, 0),
      spreadOf(0, 1, 1),
    ];
    expect(spreads.map((spread) => Math.round(spread * 1000))).toStrictEqual([
      0, 0, 1000, 1000, 0,
    ]);
  });

  it("keeps the marks apart, and passes before the Orb only on the near side", () => {
    const places = [0, 1, 2, 3].map((index) => orbitPlace(index, 4, 0, 1));
    expect({
      apart: new Set(
        places.map(({ x, y }) => `${Math.round(x)},${Math.round(y)}`)
      ).size,
      farthest: places[0]?.front,
      nearest: places[2]?.front,
      nearLooksLarger: (places[2]?.scale ?? 0) > (places[0]?.scale ?? 0),
    }).toStrictEqual({
      apart: 4,
      farthest: false,
      nearest: true,
      nearLooksLarger: true,
    });
  });
});
